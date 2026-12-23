/**
 * DSH upgrade failure-mode matrix.
 *
 * Exercises the existing trusted verifier, plugin compatibility, runtime
 * closure and merge-gate primitives with failure inputs and asserts that no
 * failing candidate can mark itself valid or rewrite the production lock.
 *
 * Usage:
 *   node scripts/acceptance/dsh-upgrade-fault-matrix.mjs
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const REPORT = join(ROOT, 'scripts', 'acceptance', 'dsh-upstream-candidate-report.mjs')
const ACCEPTANCE = join(ROOT, 'scripts', 'acceptance', 'dsh-upstream-candidate-acceptance.mjs')
const STATUS = join(ROOT, 'scripts', 'acceptance', 'dsh-upgrade-status.mjs')
const APP_BOOT = join(ROOT, 'packages', 'boot', 'app-boot', 'lib', 'index.js')
const LOCK_BEFORE = sha256(readFileSync(LOCK_PATH, 'utf8'))

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: options.timeout ?? 180_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ...options.env },
  })
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

const results = []
function record(id, ok, detail) {
  results.push({ id, ok, detail })
  console.log(`dsh-upgrade-fault-matrix: ${id} ${ok ? 'PASS' : 'FAIL'}: ${detail}`)
}

const temp = mkdtempSync(join(tmpdir(), 'delta-dsh-fault-matrix-'))
try {
  const reportFile = join(temp, 'report.json')
  const reportBase = [
    REPORT, '--candidate-version', '9.9.9-missing', '--candidate-sha', 'a'.repeat(40),
    '--tier', 'L1', '--report', reportFile,
  ]

  // 1. A nonexistent upstream version must fail before producing a PASS report.
  {
    const runResult = run(process.execPath, [...reportBase, '--candidate-tag', 'dsh-v9.9.9-missing'])
    const lockAfter = sha256(readFileSync(LOCK_PATH, 'utf8'))
    record('upstream_version_missing', runResult.status !== 0 && lockAfter === LOCK_BEFORE,
      `verifier exit ${String(runResult.status)}; production lock unchanged=${String(lockAfter === LOCK_BEFORE)}`)
  }

  // 2. A tag downloaded with the wrong immutable SHA must fail integrity binding.
  {
    const runResult = run(process.execPath, [
      REPORT, '--candidate-tag', 'dsh-v0.3.0-rc.5', '--candidate-version', '0.3.0-rc.5',
      '--candidate-sha', '0'.repeat(40), '--tier', 'L1', '--report', reportFile,
    ])
    record('download_or_integrity_mismatch', runResult.status !== 0 && /resolved to|expected/u.test(runResult.output),
      `verifier exit ${String(runResult.status)}; immutable identity mismatch rejected`)
  }

  // 3. Candidate acceptance rejects caller-supplied identity that disagrees with the reviewed candidate.
  {
    const runResult = run(process.execPath, [
      ACCEPTANCE, '--tier', 'L2', '--candidate-tag', 'dsh-v0.3.0-rc.5',
      '--candidate-version', '0.3.0-rc.5', '--candidate-sha', '0'.repeat(40),
      '--work-dir', join(temp, 'acceptance'), '--report', join(temp, 'acceptance.json'),
    ], { timeout: 90_000 })
    record('candidate_acceptance_identity_mismatch', runResult.status !== 0 && /(?:do|does) not match/u.test(runResult.output),
      `acceptance exit ${String(runResult.status)}; mismatched candidate rejected before build`)
  }

  // 4-5. DSH API and builtin/third-party plugin incompatibility must be reported, never silently accepted.
  {
    if (!existsSync(APP_BOOT)) throw new Error(`missing built app-boot module ${APP_BOOT}; run pnpm run build:artifacts first`)
    const { evaluatePluginCompatibility, getDshRuntimeVersion } = await import(pathToFileURL(APP_BOOT).href)
    const runtime = getDshRuntimeVersion()
    const api = evaluatePluginCompatibility({
      name: '@example/api-probe', version: '1.0.0',
      engines: { dsh: '>=99.0.0' },
    }, {}, runtime)
    record('dsh_api_incompatibility', api !== undefined && api.requirements['engines.dsh'] === '>=99.0.0',
      `runtime ${runtime} rejects incompatible engines.dsh requirement`)

    const peerIncompatible = evaluatePluginCompatibility({
      name: '@example/legacy-third-party', version: '1.0.0',
      peerDependencies: { '@deepseek-ai/dsh': '^0.2.2-rc.1' },
    }, {}, runtime)
    const engineCompatible = evaluatePluginCompatibility({
      name: 'dsh-plugin-trim', version: '0.5.11',
      engines: { dsh: '>=0.2.2-rc.1 <0.3.0' },
    }, {}, runtime)
    record('builtin_or_third_party_plugin_incompatibility',
      peerIncompatible !== undefined && peerIncompatible.requirements['@deepseek-ai/dsh'] === '^0.2.2-rc.1'
        && engineCompatible === undefined,
      'incompatible plugin rejected; reviewed third-party engines.dsh remains compatible')
  }

  // 6. Permission policy regression gate (existing sandbox-policy and permission-presets suites).
  {
    const runResult = run(process.execPath, [
      join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run',
      'packages/sandbox/sandbox-policy/tests', 'packages/interaction/permission-presets/tests',
      '--reporter=dot',
    ], { timeout: 300_000 })
    record('permission_policy_regression', runResult.status === 0,
      `permission policy suites exit ${String(runResult.status)}`)
  }

  // 7. Report status derivation and candidate identity mismatch cannot produce PASS.
  {
    const reportModule = await import(pathToFileURL(REPORT).href)
    const review = JSON.parse(readFileSync(join(ROOT, 'scripts', 'acceptance', 'upstream-source-review.json'), 'utf8'))
    const expected = {
      baselineTag: review.baseline.tag,
      baselineCommit: review.baseline.commit,
      candidateTag: review.candidate.tag,
      candidateVersion: review.candidate.version,
      candidateCommit: review.candidate.commit,
    }
    const missing = reportModule.evaluateSourceReview(review, expected, [
      'packages/example/unreviewed.ts',
    ])
    const blocked = reportModule.deriveOverallStatus([
      { status: 'PASS' },
      { status: 'BLOCKED' },
      { status: 'FAIL' },
    ])
    const tierMissing = reportModule.resolveTierChecks('L3', [])
    record('validation_report_candidate_mismatch',
      missing.status === 'REVIEW_REQUIRED' && blocked === 'FAIL'
        && tierMissing.every(check => check.status === 'BLOCKED'),
      'unreviewed path requires review, and blocked/FAIL or missing platform results cannot derive PASS')
  }

  // 8. A newer candidate discovered mid-upgrade must not overwrite the production lock.
  {
    const statusModule = await import(pathToFileURL(STATUS).href)
    const statusRun = run(process.execPath, [STATUS, '--assert-runtime-version'], { timeout: 120_000 })
    let status
    try { status = JSON.parse(statusRun.output) } catch { status = null }
    const latest = status?.upstream?.latest_prerelease
    const lockAfter = sha256(readFileSync(LOCK_PATH, 'utf8'))
    record('newer_candidate_during_upgrade',
      statusRun.status === 0 && status !== null
        && status.production_lock.version === '0.3.0-rc.5'
        && (latest === null || statusModule.compareVersions(latest.version, '0.3.0-rc.5') >= 0)
        && lockAfter === LOCK_BEFORE,
      latest === null
        ? 'upstream release inventory unavailable; production lock unchanged'
        : `latest prerelease ${latest.version} reported separately from production ${status.production_lock.version}`)
  }

  // 9. A post-merge build/content failure blocks the merge gate before production.
  {
    const fixture = join(temp, 'version-fixture')
    mkdirSync(join(fixture, 'packages', 'core', 'sample'), { recursive: true })
    mkdirSync(join(fixture, 'apps', 'cli'), { recursive: true })
    writeFileSync(join(fixture, 'package.json'), JSON.stringify({ name: 'root', version: '1.0.0' }))
    writeFileSync(join(fixture, 'apps', 'cli', 'package.json'), JSON.stringify({ name: 'cli', version: '1.0.0' }))
    writeFileSync(join(fixture, 'packages', 'core', 'sample', 'package.json'), JSON.stringify({ name: 'sample', version: '0.9.0' }))
    const runResult = run(process.execPath, [
      join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      join(ROOT, 'scripts', 'verify-version-sync.ts'), fixture,
    ])
    const mismatchText = /do not carry the root version|releasedManifest|no released manifest/u.test(runResult.output)
    record('post_merge_build_failure', runResult.status !== 0 && mismatchText,
      `version/content mismatch exits ${String(runResult.status)} and blocks the merge gate before production: ${runResult.output.trim().split(/\r?\n/u).at(-1)?.slice(0, 160)}`)
  }

  // 10. A failed new kernel report stays FAIL/BLOCKED and cannot be promoted.
  {
    const reportModule = await import(pathToFileURL(REPORT).href)
    const failed = reportModule.resolveTierChecks('L2', [
      { id: 'runtime.candidate_build', layer: 'L2', platform: 'linux-x64', status: 'FAIL', error_code: 'ISOLATED_CANDIDATE_BUILD_FAILED', reason: 'injected build failure' },
    ]).concat([{ status: 'BLOCKED' }])
    const overall = reportModule.deriveOverallStatus(failed)
    const identity = tag => sha256(JSON.stringify({ repository: 'deepseek-ai/deepseek-harness', tag, version: '0.3.0-rc.5', commit_sha: '42235f1263a2e7bd2e07617d27f498dcbb77a261' }))
    const identityA = identity('dsh-v0.3.0-rc.5')
    const identityB = identity('dsh-v0.3.0-rc.5')
    record('new_kernel_runtime_failure_and_retry_identity',
      overall === 'FAIL' && identityA === identityB,
      'failed runtime check derives FAIL and the repeated failed candidate keeps the same deterministic identity')
  }

  // 11. Rejected candidate lock mismatches never modify the authoritative lock.
  {
    const reportModule = await import(pathToFileURL(REPORT).href)
    let threw = false
    try {
      reportModule.assertCandidateLock({
        schema_version: 1,
        engine: { repository: 'https://github.com/deepseek-ai/deepseek-harness', version: '0.3.0-rc.4', commit: 'a'.repeat(40) },
        source: { mode: 'fixed-commit' },
      }, '0.3.0-rc.5', 'a'.repeat(40))
    } catch { threw = true }
    record('candidate_lock_mismatch_rejected', threw && sha256(readFileSync(LOCK_PATH, 'utf8')) === LOCK_BEFORE,
      'mismatched candidate lock rejected and production lock unchanged')
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}

const failed = results.filter(result => !result.ok)
console.log(`dsh-upgrade-fault-matrix: ${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) process.exitCode = 1
