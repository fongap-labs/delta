/**
 * Isolated DSH upstream candidate acceptance runner (G102-A02).
 *
 * Clones the reviewed upstream candidate tag into an isolated work directory,
 * installs its dependencies, builds the candidate artifacts, and executes the
 * platform-applicable L2/L3 checks against that build. Platform-specific checks
 * are emitted only for the current runner platform so a Linux and a Windows
 * runner can contribute a complete combined result to the trusted report.
 *
 * Usage:
 *   node scripts/acceptance/dsh-upstream-candidate-acceptance.mjs --tier L3 \
 *     [--work-dir <dir>] [--report <file>] \
 *     [--candidate-tag <tag> --candidate-version <version> --candidate-sha <sha>]
 *
 * Environment: DSH_CANDIDATE_ACCEPTANCE_DIR overrides the default work directory.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SOURCE_REVIEW_PATH = join(ROOT, 'scripts', 'acceptance', 'upstream-source-review.json')
const UPSTREAM_URL = 'https://github.com/deepseek-ai/deepseek-harness'
const DEFAULT_WORK_DIR = process.env.DSH_CANDIDATE_ACCEPTANCE_DIR ?? join(ROOT, '..', '..', 'outputs', 'dsh-candidate-acceptance')
const FULL_SHA = /^[0-9a-f]{40}$/u
const TIERS = ['L2', 'L3']

export const CANDIDATE_CHECKS = Object.freeze({
  L2: [
    { id: 'runtime.candidate_build', layer: 'L2', platform: 'linux-x64' },
    { id: 'runtime.start.linux', layer: 'L2', platform: 'linux-x64' },
    { id: 'runtime.start.windows', layer: 'L2', platform: 'windows-x64' },
    { id: 'runtime.connection.linux', layer: 'L2', platform: 'linux-x64' },
    { id: 'runtime.connection.windows', layer: 'L2', platform: 'windows-x64' },
  ],
  L3: [
    { id: 'security.permissions.linux', layer: 'L3', platform: 'linux-x64' },
    { id: 'security.permissions.windows', layer: 'L3', platform: 'windows-x64' },
    { id: 'product.regression.linux', layer: 'L3', platform: 'linux-x64' },
    { id: 'product.regression.windows', layer: 'L3', platform: 'windows-x64' },
    { id: 'performance.regression.linux', layer: 'L3', platform: 'linux-x64' },
    { id: 'data.compatibility.linux', layer: 'L3', platform: 'linux-x64' },
    { id: 'data.compatibility.windows', layer: 'L3', platform: 'windows-x64' },
  ],
})

export function runnerPlatform() {
  if (process.platform === 'win32' && process.arch === 'x64') return 'windows-x64'
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64'
  return null
}

export function checksForPlatform(tier, platform) {
  if (!TIERS.includes(tier)) throw new Error(`unsupported acceptance tier: ${tier}`)
  const checks = [...CANDIDATE_CHECKS.L2, ...(tier === 'L3' ? CANDIDATE_CHECKS.L3 : [])]
  return checks.filter(check => check.platform === platform)
}

function parseArgs(argv) {
  const values = new Map()
  const allowed = new Set(['--tier', '--work-dir', '--report', '--candidate-tag', '--candidate-version', '--candidate-sha'])
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index]
    if (name === '--self-test') continue
    if (!allowed.has(name)) throw new Error(`unknown argument: ${name}`)
    const value = argv[++index]
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value`)
    if (values.has(name)) throw new Error(`${name} was supplied more than once`)
    values.set(name, value)
  }
  return {
    tier: values.get('--tier') ?? 'L2',
    workDir: resolve(values.get('--work-dir') ?? DEFAULT_WORK_DIR),
    report: values.has('--report') ? resolve(values.get('--report')) : undefined,
    candidateTag: values.get('--candidate-tag'),
    candidateVersion: values.get('--candidate-version'),
    candidateSha: values.get('--candidate-sha'),
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
}

export function scrubbedEnv(extra = {}) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/iu.test(name)) continue
    if (/^(?:DSH|DELTA)_/iu.test(name)) continue
    env[name] = value
  }
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined || /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/iu.test(name)) continue
    env[name] = value
  }
  return env
}

function runCommand(command, args, cwd, env, timeout) {
  const started = Date.now()
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    windowsHide: true,
    shell: process.platform === 'win32' && command === 'pnpm',
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const lines = output.split(/\r?\n/u).map(line => line.trimEnd()).filter(Boolean)
  return {
    ok: result.error === undefined && result.status === 0,
    status: result.status ?? 1,
    output,
    tail: lines.slice(-6),
    durationMs: Date.now() - started,
  }
}

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`)
  return result.stdout.trim()
}

function loadCandidate(options) {
  const review = readJson(SOURCE_REVIEW_PATH)
  const candidate = {
    tag: review?.candidate?.tag,
    version: review?.candidate?.version,
    commit: review?.candidate?.commit,
  }
  if (typeof candidate.tag !== 'string' || typeof candidate.version !== 'string' || !FULL_SHA.test(candidate.commit ?? '')) {
    throw new Error('upstream-source-review.json does not identify a valid candidate')
  }
  const baselineTag = review?.baseline?.tag
  const baselineCommit = review?.baseline?.commit
  if (typeof baselineTag !== 'string' || !baselineTag.startsWith('dsh-v') || !FULL_SHA.test(baselineCommit ?? '')) {
    throw new Error('upstream-source-review.json does not identify a valid baseline')
  }
  if (options.candidateTag !== undefined || options.candidateVersion !== undefined || options.candidateSha !== undefined) {
    if (options.candidateTag !== candidate.tag || options.candidateVersion !== candidate.version || options.candidateSha !== candidate.commit) {
      throw new Error('candidate arguments do not match the reviewed upstream-source-review.json candidate')
    }
  }
  return {
    ...candidate,
    baseline: {
      tag: baselineTag,
      version: baselineTag.slice('dsh-v'.length),
      commit: baselineCommit,
    },
  }
}

function prepareSource(workDir, candidate, directoryName = 'source') {
  mkdirSync(workDir, { recursive: true })
  const sourceDir = join(workDir, directoryName)
  if (!existsSync(join(sourceDir, '.git'))) {
    const clone = runCommand('git', [
      'clone', '--depth', '1', '--branch', candidate.tag, '--single-branch', UPSTREAM_URL, sourceDir,
    ], workDir, scrubbedEnv(), 600_000)
    if (!clone.ok) throw new Error(`isolated ${candidate.tag} clone failed: ${clone.tail.join(' | ').slice(-1200)}`)
  }
  const head = git(['rev-parse', 'HEAD'], sourceDir)
  if (head !== candidate.commit) throw new Error(`isolated source HEAD ${head} does not match ${candidate.tag} ${candidate.commit}`)
  const status = git(['status', '--porcelain'], sourceDir)
  if (status !== '') throw new Error(`isolated ${candidate.tag} source is not clean: ${status.slice(0, 400)}`)
  return sourceDir
}

function buildCandidate(sourceDir, workDir, candidate) {
  const env = scrubbedEnv({ CI: 'true' })
  const install = runCommand('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], sourceDir, env, 1_500_000)
  if (!install.ok) {
    return { ok: false, detail: `pnpm install failed (${String(install.status)}): ${install.tail.join(' | ').slice(-1200)}` }
  }
  const build = runCommand('pnpm', ['run', 'build:artifacts'], sourceDir, env, 1_800_000)
  if (!build.ok) {
    return { ok: false, detail: `candidate build failed (${String(build.status)}): ${build.tail.join(' | ').slice(-1200)}` }
  }
  const cli = join(sourceDir, 'apps', 'cli', 'lib', 'bin.js')
  if (!existsSync(cli)) return { ok: false, detail: `candidate build did not emit ${cli}` }
  const version = runCommand(process.execPath, [cli, '--version'], sourceDir, scrubbedEnv({ DELTA_HOME: join(workDir, 'home-build'), DSH_HOME: join(workDir, 'home-build') }), 120_000)
  if (!version.ok || version.output.trim() !== candidate.version) {
    return { ok: false, detail: `built candidate version mismatch: expected ${candidate.version}, received ${JSON.stringify(version.output.trim().slice(0, 200))}` }
  }
  return {
    ok: true,
    detail: `isolated checkout ${candidate.tag}@${candidate.commit.slice(0, 12)} installed and built (${Math.round((install.durationMs + build.durationMs) / 1000)}s)`,
  }
}

function freshHome(workDir, name) {
  const home = join(workDir, name)
  rmSync(home, { recursive: true, force: true })
  mkdirSync(home, { recursive: true })
  return home
}

function runStartCheck(sourceDir, workDir, candidate) {
  const cli = join(sourceDir, 'apps', 'cli', 'lib', 'bin.js')
  const home = freshHome(workDir, 'home-runtime-start')
  const env = scrubbedEnv({ DELTA_HOME: home, DSH_HOME: home })
  const version = runCommand(process.execPath, [cli, '--version'], sourceDir, env, 120_000)
  if (!version.ok || version.output.trim() !== candidate.version) {
    return { ok: false, detail: `candidate CLI --version failed: ${version.tail.join(' | ').slice(-600)}` }
  }
  const config = runCommand(process.execPath, [cli, '--profile', 'sdk', '--dump-default-config'], sourceDir, env, 180_000)
  if (!config.ok || !config.output.includes('- id:')) {
    return { ok: false, detail: `candidate SDK profile configuration failed: ${config.tail.join(' | ').slice(-600)}` }
  }
  return { ok: true, detail: `candidate CLI ${candidate.version} starts and loads the SDK default profile` }
}

async function runConnectionCheck(sourceDir, workDir, candidate) {
  const clientEntry = join(ROOT, 'packages', 'sdk', 'client', 'lib', 'index.js')
  if (!existsSync(clientEntry)) throw new Error(`missing Delta SDK client ${clientEntry}; run pnpm run build first`)
  const { HarnessClient, JsonRpcResponseError, TransportClosedError } = await import(pathToFileURL(clientEntry).href)
  const cli = join(sourceDir, 'apps', 'cli', 'lib', 'bin.js')
  const home = freshHome(workDir, 'home-runtime-connection')
  const env = scrubbedEnv()
  const options = {
    dshBin: cli,
    profile: 'sdk',
    processCwd: sourceDir,
    initializeTimeoutMs: 120_000,
    requestTimeoutMs: 60_000,
    env,
  }
  const init = { cwd: workDir, provider: 'deepseek-official', model: 'deepseek-v4-flash' }
  const isClosed = error => {
    const parts = Array.isArray(error?.errors) ? error.errors : [error]
    return parts.some(part => part instanceof TransportClosedError)
  }
  const live = new HarnessClient({ ...options, dshHome: join(home, 'live') })
  try {
    const initialized = await live.initialize(init)
    if (initialized?.serverInfo?.name !== 'deepseek-harness-sdk-runtime') {
      throw new Error(`unexpected initialize result: ${JSON.stringify(initialized ?? null).slice(0, 200)}`)
    }
    await assert.rejects(live.request('contract/unknown-method', {}), error => error instanceof JsonRpcResponseError)
    await live.close()
    await live.close()
  } finally {
    try { await live.close() } catch {}
  }
  const crashing = new HarnessClient({
    ...options,
    dshHome: join(home, 'crash'),
    env: { ...env, NODE_OPTIONS: '--import=data:text/javascript,process.exit(41)' },
  })
  try {
    await assert.rejects(crashing.initialize(init), isClosed)
    await crashing.close()
  } finally {
    try { await crashing.close() } catch {}
  }
  return { ok: true, detail: `Delta SDK client initialized ${candidate.tag} over JSON-RPC, enforced structured denials, closed idempotently and reported abnormal exit` }
}

function runVitestCheck(sourceDir, workDir, args) {
  const vitest = join(sourceDir, 'node_modules', 'vitest', 'vitest.mjs')
  const home = freshHome(workDir, 'home-vitest')
  const result = runCommand(
    process.execPath,
    [vitest, 'run', ...args, '--reporter=dot'],
    sourceDir,
    scrubbedEnv({ CI: 'true', DELTA_HOME: home, DSH_HOME: home }),
    900_000,
  )
  if (!result.ok) return { ok: false, detail: `vitest failed (${String(result.status)}): ${result.tail.join(' | ').slice(-1200)}` }
  const summary = result.output.split(/\r?\n/u).filter(line => /Tests?\s+\d+|Test Files?\s+\d+/u.test(line)).slice(-2).map(line => line.trim()).join('; ')
  return { ok: true, detail: summary || 'vitest passed' }
}

function measureCliStartup(cli, env) {
  const run = () => {
    const started = performance.now()
    const result = runCommand(process.execPath, [cli, '--version'], ROOT, env, 120_000)
    if (!result.ok) throw new Error(`CLI startup failed (${String(result.status)}): ${result.tail.join(' | ').slice(-600)}`)
    return Math.round(performance.now() - started)
  }
  run()
  const samples = Array.from({ length: 5 }, run).sort((one, other) => one - other)
  return samples[Math.floor(samples.length / 2)]
}

function runPerformanceCheck(sourceDir, baselineDir, workDir, candidate, baseline) {
  const candidateCli = join(sourceDir, 'apps', 'cli', 'lib', 'bin.js')
  const baselineCli = join(baselineDir, 'apps', 'cli', 'lib', 'bin.js')
  if (!existsSync(candidateCli)) return { ok: false, detail: `missing candidate CLI ${candidateCli}` }
  if (!existsSync(baselineCli)) return { ok: false, detail: `missing baseline CLI ${baselineCli}` }
  const candidateHome = freshHome(workDir, 'home-performance-candidate')
  const baselineHome = freshHome(workDir, 'home-performance-baseline')
  const candidateMedian = measureCliStartup(candidateCli, scrubbedEnv({
    DELTA_HOME: candidateHome, DSH_HOME: candidateHome,
  }))
  const baselineMedian = measureCliStartup(baselineCli, scrubbedEnv({
    DELTA_HOME: baselineHome, DSH_HOME: baselineHome,
  }))
  const ratio = candidateMedian / baselineMedian
  if (candidateMedian > baselineMedian * 1.25) {
    return {
      ok: false,
      detail: `candidate CLI startup median ${candidateMedian}ms exceeds 1.25x ${baseline.tag} baseline ${baselineMedian}ms (${ratio.toFixed(2)}x; ${candidate.tag} vs ${baseline.tag})`,
    }
  }
  return {
    ok: true,
    detail: `candidate CLI startup median ${candidateMedian}ms vs ${baseline.tag} baseline ${baselineMedian}ms (${ratio.toFixed(2)}x)`,
  }
}

function statusCheck(check, status, reason = null) {
  return {
    id: check.id,
    layer: check.layer,
    platform: check.platform,
    required: true,
    status,
    error_code: status === 'PASS' ? null : `CANDIDATE_${check.id.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, '_')}_${status === 'FAIL' ? 'FAILED' : 'BLOCKED'}`,
    reason,
  }
}

async function evaluateCheck(check, context) {
  const { candidate, sourceDir, workDir, build } = context
  if (!build.ok) return statusCheck(check, 'FAIL', build.detail)
  try {
    const suffix = check.platform === 'windows-x64' ? 'windows' : 'linux'
    if (check.id === 'runtime.candidate_build') {
      return statusCheck(check, 'PASS', build.detail)
    }
    if (check.id === `runtime.start.${suffix}`) {
      const result = runStartCheck(sourceDir, workDir, candidate)
      return statusCheck(check, result.ok ? 'PASS' : 'FAIL', result.detail)
    }
    if (check.id === `runtime.connection.${suffix}`) {
      const result = await runConnectionCheck(sourceDir, workDir, candidate)
      return statusCheck(check, result.ok ? 'PASS' : 'FAIL', result.detail)
    }
    if (check.id === `security.permissions.${suffix}`) {
      const result = runVitestCheck(sourceDir, workDir, [
        'packages/sandbox/sandbox-policy/tests',
        'packages/interaction/permission-presets/tests',
      ])
      return statusCheck(check, result.ok ? 'PASS' : 'FAIL', result.detail)
    }
    if (check.id === `product.regression.${suffix}`) {
      const result = runVitestCheck(sourceDir, workDir, [
        '--config', 'vitest.e2e.config.ts',
        'apps/cli/tests/profiles/headless/tests/keyless-smoke.e2e.ts',
      ])
      return statusCheck(check, result.ok ? 'PASS' : 'FAIL', result.detail)
    }
    if (check.id === 'performance.regression.linux') {
      const baseline = candidate.baseline
      const baselineDir = prepareSource(workDir, baseline, 'baseline-source')
      const baselineBuild = buildCandidate(baselineDir, workDir, baseline)
      if (!baselineBuild.ok) {
        return statusCheck(check, 'FAIL', `upstream baseline ${baseline.tag} build failed: ${baselineBuild.detail}`)
      }
      const result = runPerformanceCheck(sourceDir, baselineDir, workDir, candidate, baseline)
      return statusCheck(check, result.ok ? 'PASS' : 'FAIL', result.detail)
    }
    if (check.id === `data.compatibility.${suffix}`) {
      const result = runVitestCheck(sourceDir, workDir, [
        'packages/session/session-format-v0-to-v1/tests',
        'packages/session/session-format-v1-to-v2/tests',
        'packages/session/session-format-v2-to-v3/tests',
        'packages/session/session-format-v3-to-v4/tests',
      ])
      return statusCheck(check, result.ok ? 'PASS' : 'FAIL', result.detail)
    }
    return statusCheck(check, 'BLOCKED', `No executor is implemented for ${check.id}.`)
  } catch (error) {
    return statusCheck(check, 'FAIL', error instanceof Error ? error.message : String(error))
  }
}

function selfTest() {
  const windows = checksForPlatform('L2', 'windows-x64').map(check => check.id)
  assert.deepEqual(windows, ['runtime.start.windows', 'runtime.connection.windows'])
  const linuxL3 = checksForPlatform('L3', 'linux-x64').map(check => check.id)
  assert.ok(linuxL3.includes('runtime.candidate_build'))
  assert.ok(linuxL3.includes('performance.regression.linux'))
  assert.ok(!linuxL3.includes('runtime.start.windows'))
  const env = scrubbedEnv({ DELTA_HOME: 'x', DSH_HOME: 'y', DEEPSEEK_API_KEY: 'secret', SAFE_VALUE: 'ok' })
  assert.equal(env.DEEPSEEK_API_KEY, undefined)
  assert.equal(env.DELTA_HOME, 'x')
  assert.equal(env.SAFE_VALUE, 'ok')
  console.log('dsh-upstream-candidate-acceptance: self-test passed')
}

async function main() {
  if (process.argv.includes('--self-test')) {
    selfTest()
    return
  }
  const options = parseArgs(process.argv.slice(2))
  if (!TIERS.includes(options.tier)) throw new Error(`--tier must be L2 or L3, got ${options.tier}`)
  const platform = runnerPlatform()
  if (platform === null) throw new Error(`unsupported acceptance platform: ${process.platform}-${process.arch}`)
  const candidate = loadCandidate(options)
  const sourceDir = prepareSource(options.workDir, candidate)
  const build = buildCandidate(sourceDir, options.workDir, candidate)
  const checks = []
  for (const check of checksForPlatform(options.tier, platform)) {
    checks.push(await evaluateCheck(check, { candidate, sourceDir, workDir: options.workDir, build }))
  }
  const overall = checks.every(check => check.status === 'PASS') ? 'PASS' : 'FAIL'
  const reportPath = options.report ?? join(options.workDir, 'reports', `acceptance-${platform}.json`)
  mkdirSync(join(reportPath, '..'), { recursive: true })
  const report = {
    schema_version: '1.0',
    runner: 'dsh-upstream-candidate-acceptance',
    tier: options.tier,
    platform,
    candidate: {
      tag: candidate.tag,
      version: candidate.version,
      commit_sha: candidate.commit,
    },
    checks,
    generated_at: new Date().toISOString(),
  }
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
  for (const check of checks) {
    console.log(`dsh-upstream-candidate-acceptance: ${check.id} ${check.status}: ${check.reason ?? ''}`)
  }
  console.log(`dsh-upstream-candidate-acceptance: ${overall} tier=${options.tier} platform=${platform} checks=${checks.filter(check => check.status === 'PASS').length}/${checks.length}; report=${reportPath}`)
  process.exitCode = overall === 'PASS' ? 0 : 1
}

try {
  await main()
} catch (error) {
  console.error(`dsh-upstream-candidate-acceptance: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
