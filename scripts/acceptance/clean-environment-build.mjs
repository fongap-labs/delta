/**
 * Clean-environment acceptance for independent install, build, run, test, and
 * package. Exports HEAD into a fresh directory outside the repository, removes
 * Delta/DSH and model credential environment data, installs declared public
 * dependencies through pnpm, builds artifacts, verifies constraints and release
 * metadata, starts the built CLI, runs the headless product entry, and packs the
 * release family with outbound proxies pointed at an unreachable loopback port.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DEAD_PROXY = 'http://127.0.0.1:9'
const CREDENTIAL_KEYS = ['DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'AZURE_OPENAI_API_KEY']
const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']

function baseEnv(tempRoot) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('DSH_') || key.startsWith('DELTA_')) delete env[key]
  }
  for (const key of CREDENTIAL_KEYS) delete env[key]
  env.CI = 'true'
  env.DELTA_HOME = join(tempRoot, 'home')
  env.DSH_HOME = join(tempRoot, 'home')
  return env
}

function offlineEnv(tempRoot) {
  const env = baseEnv(tempRoot)
  for (const key of PROXY_KEYS) env[key] = DEAD_PROXY
  env.NO_PROXY = '127.0.0.1,localhost'
  env.no_proxy = env.NO_PROXY
  return env
}

function runStep(name, command, args, cwd, env, timeoutMs = 900_000) {
  const started = Date.now()
  const run = spawnSync(command, args, {
    cwd,
    env,
    shell: process.platform === 'win32' && command === 'pnpm',
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const exitStatus = run.status ?? 1
  const lines = output.split(/\r?\n/u).map(line => line.trimEnd()).filter(Boolean)
  const result = {
    name,
    command: [command, ...args].join(' '),
    exitStatus,
    durationMs: Date.now() - started,
    tail: lines.slice(-5),
  }
  if (exitStatus !== 0) {
    process.stderr.write(`clean-environment-build: ${name} failed (exit ${exitStatus})\n${output.slice(-16000)}\n`)
    throw new Error(`${name} failed with exit ${exitStatus}`)
  }
  return result
}

async function main() {
  const tempRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'delta-clean-env-')))
  const checkout = join(tempRoot, 'checkout')
  mkdirSync(checkout)
  const results = []
  try {
    const gitInit = spawnSync('git', ['init', '-q'], { cwd: checkout, encoding: 'utf8' })
    if (gitInit.status !== 0) throw new Error(`git init failed: ${gitInit.stderr}`)
    const gitFetch = spawnSync('git', ['fetch', '--depth', '1', '--no-tags', REPO_ROOT, 'HEAD'], { cwd: checkout, encoding: 'utf8' })
    if (gitFetch.status !== 0) throw new Error(`git fetch failed: ${gitFetch.stderr}`)
    const gitCheckout = spawnSync('git', ['checkout', '--detach', 'FETCH_HEAD'], { cwd: checkout, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    if (gitCheckout.status !== 0) throw new Error(`git checkout failed: ${gitCheckout.stderr}`)
    const checkoutHead = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).stdout.trim()

    const installEnv = baseEnv(tempRoot)
    results.push(runStep('install', 'pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], checkout, installEnv, 900_000))
    const offline = offlineEnv(tempRoot)
    results.push(runStep('build-official', 'pnpm', ['run', 'build:official'], checkout, offline, 900_000))
    results.push(runStep('constraints', 'pnpm', ['run', 'constraints'], checkout, offline, 300_000))
    results.push(runStep('release-verify', 'pnpm', ['exec', 'tsx', 'scripts/release/verify.ts', '--family', 'dsh'], checkout, offline, 300_000))
    results.push(runStep('built-cli-version', process.execPath, ['apps/cli/lib/bin.js', '--version'], checkout, offline, 60_000))
    results.push(runStep(
      'headless-product-entry-test', process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.e2e.config.ts', 'apps/cli/tests/profiles/headless/tests/keyless-smoke.e2e.ts', '--reporter=dot'],
      checkout, offline, 300_000,
    ))
    results.push(runStep('release-pack', 'pnpm', ['exec', 'tsx', 'scripts/release/pack.ts', '--family', 'dsh', '--out', 'dist/npm', '--concurrency', '4'], checkout, offline, 900_000))

    const tarballDirectory = join(checkout, 'dist', 'npm')
    const tarballCount = existsSync(tarballDirectory)
      ? readdirSync(tarballDirectory).filter(name => name.endsWith('.tgz')).length
      : 0
    if (tarballCount === 0) throw new Error('release pack produced no tarballs')
    const builtCli = statSync(join(checkout, 'apps', 'cli', 'lib', 'bin.js')).size
    if (builtCli === 0) throw new Error('built CLI entry is empty')

    process.stdout.write(`${JSON.stringify({
      status: 'passed',
      isolatedCheckout: true,
      checkoutHead,
      dshEnvironmentRemoved: true,
      modelCredentialsRemoved: true,
      offlineProxy: DEAD_PROXY,
      tarballCount,
      checks: results,
    }, null, 2)}\n`)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

await main()
