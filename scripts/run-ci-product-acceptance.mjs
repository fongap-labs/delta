#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readRuntimeInputs } from './runtime-inputs.mjs'
import { runDockerProduct } from '../engine/validation/dsh-docker-runtime.mjs'
import { assertRealTests } from '../engine/validation/dsh-candidate-runtime.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log('Usage: node scripts/run-ci-product-acceptance.mjs --ci [--source <verified install root>]')
  process.exit(0)
}
if (args[0] !== '--ci' || (args.length !== 1 && !(args.length === 3 && args[1] === '--source' && args[2] && !args[2].startsWith('--')))) {
  console.error('Usage: node scripts/run-ci-product-acceptance.mjs --ci [--source <verified install root>]')
  process.exit(64)
}
const sourceInstall = args.length === 3 ? resolve(args[2]) : undefined
if (process.platform !== 'linux') throw new Error('This CI product acceptance command requires Linux.')

const pinnedNode = readFileSync(join(repoRoot, '.node-version'), 'utf8').trim()
const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
const pnpmVersion = /^pnpm@([^+]+)$/.exec(packageJson.packageManager ?? '')?.[1]
if (process.versions.node !== pinnedNode) {
  throw new Error(`Node version mismatch: expected ${pinnedNode}, received ${process.versions.node}.`)
}
if (!pnpmVersion) throw new Error('The project must declare an exact pnpm version in package.json.')

const lock = readRuntimeInputs(join(repoRoot, 'engine/lock.json'))
const workRoot = join(repoRoot, '.work')
mkdirSync(workRoot, { recursive: true })
const scratch = mkdtempSync(join(workRoot, 'ci-product-acceptance-'))
const npmConfig = join(scratch, 'npmrc')
const artifactDir = join(scratch, 'artifacts')
const runtimeRoot = join(scratch, 'runtime')
const runtimeCache = join(scratch, 'runtime-cache')
const safeEnv = { ...process.env }
for (const name of Object.keys(safeEnv)) {
  if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_/i.test(name) ||
      /TOKEN|API_KEY|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION|_AUTH$/i.test(name) ||
      /^(AWS_|AZURE_|GOOGLE_)/i.test(name)) {
    delete safeEnv[name]
  }
}
delete safeEnv.NODE_AUTH_TOKEN
delete safeEnv.npm_config_userconfig
delete safeEnv.NPM_CONFIG_USERCONFIG
safeEnv.npm_config_userconfig = npmConfig
safeEnv.npm_config_registry = 'https://registry.npmjs.org/'
safeEnv.npm_config_cache = join(scratch, 'npm-cache')
safeEnv.XDG_CONFIG_HOME = join(scratch, 'xdg-config')
safeEnv.XDG_DATA_HOME = join(scratch, 'xdg-data')

writeFileSync(npmConfig, 'registry=https://registry.npmjs.org/\naudit=false\nfund=false\n')
mkdirSync(artifactDir, { recursive: true })

let activeChild = null
let receivedSignal = null
const signalNames = ['SIGINT', 'SIGTERM']
function stopChild(signal) {
  if (!activeChild?.pid) return
  try {
    if (process.platform === 'linux') process.kill(-activeChild.pid, signal)
    else activeChild.kill(signal)
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error
  }
}
const signalHandlers = new Map(signalNames.map(signal => [signal, () => {
  receivedSignal = signal
  stopChild('SIGTERM')
  const escalation = setTimeout(() => stopChild('SIGKILL'), 2_000)
  escalation.unref()
}]))
for (const [signal, handler] of signalHandlers) process.on(signal, handler)

function run(command, commandArgs, { label, cwd = repoRoot, env = safeEnv, timeoutMs, forward = true } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, commandArgs, {
      cwd,
      env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    activeChild = child
    const stdout = []
    const stderr = []
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { stopChild('SIGTERM') } catch {}
      const escalation = setTimeout(() => {
        try { stopChild('SIGKILL') } catch {}
      }, 2_000)
      escalation.unref()
    }, timeoutMs)
    timer.unref()
    const collect = (chunks, stream) => chunk => {
      chunks.push(chunk)
      if (forward) stream.write(chunk)
    }
    child.stdout.on('data', collect(stdout, process.stdout))
    child.stderr.on('data', collect(stderr, process.stderr))
    child.once('error', error => {
      clearTimeout(timer)
      activeChild = null
      rejectRun(new Error(`${label} could not start: ${error.message}`))
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      activeChild = null
      const out = Buffer.concat(stdout).toString('utf8')
      const err = Buffer.concat(stderr).toString('utf8')
      if (receivedSignal) return rejectRun(new Error(`${label} was cancelled by ${receivedSignal}.`))
      if (timedOut) return rejectRun(new Error(`${label} timed out after ${timeoutMs} ms.`))
      if (code !== 0) {
        const detail = [err.trim(), out.trim()].filter(Boolean).join('\n').slice(-2_000)
        return rejectRun(new Error(`${label} failed with exit code ${code ?? signal ?? 'unknown'}.${detail ? `\n${detail}` : ''}`))
      }
      resolveRun({ stdout: out, stderr: err })
    })
  })
}

function parseTestSummary(output) {
  const readCount = name => {
    const match = new RegExp(`(?:^|\\n)ℹ ${name} (\\d+)(?:\\n|$)`).exec(output)
    return match ? Number(match[1]) : null
  }
  return {
    tests: readCount('tests'),
    passed: readCount('pass'),
    failed: readCount('fail'),
    cancelled: readCount('cancelled'),
    skipped: readCount('skipped'),
  }
}

const started = performance.now()
let failure = null
try {
  const pnpm = await run('pnpm', ['--version'], { label: 'pnpm version check', timeoutMs: 30_000, forward: false })
  if (pnpm.stdout.trim() !== pnpmVersion) {
    throw new Error(`pnpm version mismatch: expected ${pnpmVersion}, received ${pnpm.stdout.trim() || 'no output'}.`)
  }

  console.log(`Preparing locked DSH ${lock.engine.version} for product acceptance.`)
  const preparationInput = []
  if (sourceInstall) {
    // prepare-dsh-runtime verifies the full locked install-tree digest before use.
    preparationInput.push('--source', sourceInstall)
  } else {
    const packed = await run('npm', [
      'pack', `@deepseek-ai/dsh@${lock.engine.version}`, '--ignore-scripts', '--no-audit', '--no-fund', '--silent',
      `--pack-destination=${artifactDir}`, '--registry=https://registry.npmjs.org/',
    ], { label: 'locked DSH package download', timeoutMs: 10 * 60_000, forward: false })
    const archiveName = packed.stdout.trim().split(/\r?\n/).at(-1)
    if (!archiveName || archiveName.includes('/') || archiveName.includes('\\')) {
      throw new Error('npm pack did not return a safe DSH archive filename.')
    }
    const archive = join(artifactDir, archiveName)
    preparationInput.push('--tarball', archive, '--cache-dir', runtimeCache)
  }
  const preparation = await run(process.execPath, [
    join(repoRoot, 'scripts/prepare-dsh-runtime.mjs'), '--output', runtimeRoot,
    ...preparationInput,
  ], { label: 'verified DSH runtime preparation', timeoutMs: 25 * 60_000 })
  const preparationMarker = '{\n  "status": "PASS",'
  const preparationStart = preparation.stdout.lastIndexOf(preparationMarker)
  if (preparationStart < 0) throw new Error('DSH preparation did not produce its structured PASS report.')
  const preparationReport = JSON.parse(preparation.stdout.slice(preparationStart))
  if (preparationReport.engine_commit !== lock.engine.commit ||
      preparationReport.tarball_integrity !== lock.source.tarball_integrity) {
    throw new Error('Prepared DSH runtime did not match engine/lock.json.')
  }

  const runtimePackage = join(runtimeRoot, 'package')
  const verification = await run(process.execPath, [
    join(repoRoot, 'scripts/delta-verify.mjs'), '--ci', '--manifest', join(runtimePackage, 'package.json'),
  ], { label: 'Delta deterministic verification', timeoutMs: 2 * 60_000 })
  const verificationReport = JSON.parse(verification.stdout)
  if (verificationReport.overall_status !== 'PASS') {
    throw new Error(`Delta deterministic verification returned ${verificationReport.overall_status}.`)
  }

  await run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], {
    label: 'root dependency installation', timeoutMs: 15 * 60_000,
  })
  await run('pnpm', ['--dir', 'apps/desktop', 'install', '--frozen-lockfile', '--ignore-scripts'], {
    label: 'desktop dependency installation', timeoutMs: 15 * 60_000,
  })

  const testEnv = { ...safeEnv, DELTA_DSH_CANDIDATE_ROOT: runtimePackage }
  const tests = await run('pnpm', ['test'], {
    label: 'Delta product test suite', timeoutMs: 10 * 60_000, env: testEnv,
  })
  const summary = parseTestSummary(tests.stdout)
  if (!summary.tests || summary.failed !== 0 || summary.cancelled !== 0 || summary.skipped !== 0 || summary.passed !== summary.tests) {
    throw new Error(`Product test summary was incomplete or had skips: ${JSON.stringify(summary)}.`)
  }

  const dockerTests = assertRealTests(runDockerProduct(repoRoot, runtimePackage), 5)
  console.log(`Docker product compatibility: ${dockerTests} real tests passed (no skips).`)

  const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()
  console.log(JSON.stringify({
    schema_version: 1,
    status: 'PASS',
    source_sha: sourceSha,
    engine_version: lock.engine.version,
    engine_commit: lock.engine.commit,
    tarball_integrity: lock.source.tarball_integrity,
    tests: summary,
    docker_compatibility: { platform: 'linux-x64', tests: dockerTests },
    elapsed_ms: Math.round(performance.now() - started),
  }))
} catch (error) {
  failure = error
  console.error(`CI product acceptance failed: ${String(error?.message ?? error)}`)
  process.exitCode = receivedSignal === 'SIGINT' ? 130 : receivedSignal === 'SIGTERM' ? 143 : 1
} finally {
  for (const [signal, handler] of signalHandlers) process.off(signal, handler)
  try {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  } catch (error) {
    console.error(`CI acceptance temporary cleanup failed: ${String(error?.message ?? error)}`)
    process.exitCode = 1
  }
}

if (failure && !process.exitCode) process.exitCode = 1
