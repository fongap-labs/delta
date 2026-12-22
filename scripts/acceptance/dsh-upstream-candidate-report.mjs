/**
 * Build an identity-bound L1 report for a DSH candidate tag.
 *
 * This command audits immutable upstream identity and the reviewed package
 * surface. Higher tiers are reported BLOCKED until candidate runtime and
 * product checks run against an isolated candidate build; the stable
 * engine/lock.json is never changed by this command.
 *
 * Usage:
 *   node scripts/acceptance/dsh-upstream-candidate-report.mjs \
 *     --candidate-tag dsh-v0.3.0-rc.4 --candidate-sha <full-sha> \
 *     --tier L1 --report /tmp/dsh-validation.json
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const UPSTREAM_URL = 'https://github.com/deepseek-ai/deepseek-harness'
const UPSTREAM_NAME = 'deepseek-ai/deepseek-harness'
const TARGET_NAME = 'fongap-labs/delta'
const FULL_SHA = /^[0-9a-f]{40}$/u
const TIERS = ['L1', 'L2', 'L3']
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const SURFACE_PATH = join(ROOT, 'scripts', 'acceptance', 'upstream-surface.json')
const DECISIONS_PATH = join(ROOT, 'scripts', 'acceptance', 'upstream-decisions.json')
const CACHE = process.env.DSH_CANDIDATE_UPSTREAM_DIR ?? join(tmpdir(), 'delta-dsh-candidate-audit')

function sha256(value) {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
}

function git(args, options = {}) {
  return execFileSync('git', ['-C', CACHE, ...args], { encoding: 'utf8', ...options }).trim()
}

/** Require an exact immutable tag identity, including the reviewed baseline. */
export function assertCandidateIdentity(tag, expectedSha, actualSha, reviewed = undefined) {
  let validTag = typeof tag === 'string' && tag.length > 0 && !tag.startsWith('-')
  if (validTag) {
    try { execFileSync('git', ['check-ref-format', `refs/tags/${tag}`], { stdio: 'ignore' }) }
    catch { validTag = false }
  }
  if (!validTag) {
    throw new Error('candidate tag is invalid')
  }
  if (!FULL_SHA.test(expectedSha ?? '') || !FULL_SHA.test(actualSha ?? '')) {
    throw new Error(`${tag} must resolve to the supplied full lowercase commit SHA`)
  }
  if (actualSha !== expectedSha) {
    throw new Error(`${tag} resolved to ${actualSha}, expected ${expectedSha}`)
  }
  if (reviewed !== undefined && tag === reviewed.tag && actualSha !== reviewed.commit) {
    throw new Error(`${tag} moved from reviewed commit ${reviewed.commit} to ${actualSha}`)
  }
}

function initializeCache() {
  if (!existsSync(join(CACHE, '.git'))) {
    execFileSync('git', ['init', CACHE], { stdio: 'ignore' })
    execFileSync('git', ['-C', CACHE, 'remote', 'add', 'origin', UPSTREAM_URL], { stdio: 'ignore' })
  }
  const remote = git(['remote', 'get-url', 'origin'])
  if (remote !== UPSTREAM_URL) throw new Error(`candidate cache has unexpected origin ${remote}`)
}

function fetchTag(tag) {
  execFileSync('git', [
    '-C', CACHE, 'fetch', '--depth=1', '--filter=blob:none', '--no-tags', 'origin',
    `+refs/tags/${tag}:refs/tags/${tag}`,
  ], { stdio: 'ignore' })
  return git(['rev-parse', `refs/tags/${tag}^{commit}`])
}

/** Read package names directly from package.json blobs in one immutable tree. */
function packageNames(commit) {
  const listing = git(['ls-tree', '-r', '--name-only', commit], { maxBuffer: 64 * 1024 * 1024 })
  const paths = listing.split('\n').filter(path => path.endsWith('package.json'))
  const batch = execFileSync('git', ['-C', CACHE, 'cat-file', '--batch'], {
    input: `${paths.map(path => `${commit}:${path}`).join('\n')}\n`,
    maxBuffer: 256 * 1024 * 1024,
  })
  const names = []
  let offset = 0
  for (const path of paths) {
    const headerEnd = batch.indexOf(0x0a, offset)
    if (headerEnd < 0) throw new Error(`cannot read package metadata for ${path}`)
    const header = batch.subarray(offset, headerEnd).toString('utf8')
    if (header.endsWith(' missing')) throw new Error(`upstream package metadata is missing: ${path}`)
    const size = Number(header.split(' ')[2])
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`upstream package metadata has an invalid blob size: ${path}`)
    const content = batch.subarray(headerEnd + 1, headerEnd + 1 + size).toString('utf8')
    offset = headerEnd + 1 + size + 1
    const parsed = JSON.parse(content)
    if (typeof parsed.name === 'string' && parsed.name.length > 0) names.push(parsed.name)
  }
  return [...new Set(names)].sort()
}

function localPackageNames() {
  const found = []
  const walk = path => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = join(path, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name === 'package.json') {
        const parsed = readJson(full)
        if (typeof parsed.name === 'string' && parsed.name.length > 0) found.push(parsed.name)
      }
    }
  }
  for (const area of ['packages', 'apps', 'vendor']) {
    const path = join(ROOT, area)
    if (existsSync(path)) walk(path)
  }
  return [...new Set(found)].sort()
}

function sourceChangedPaths(baseSha, candidateSha) {
  if (baseSha === candidateSha) return []
  try {
    execFileSync('git', ['-C', CACHE, 'fetch', '--depth=1', '--filter=blob:none', '--no-tags', 'origin', baseSha], { stdio: 'ignore' })
  } catch (error) {
    throw new Error(`cannot fetch locked stable source ${baseSha}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return git(['diff', '--name-only', '--no-renames', baseSha, candidateSha, '--', 'packages', 'apps', 'vendor'])
    .split('\n').filter(Boolean)
}

function statusCheck(id, layer, status, errorCode = null, reason = null, platform = null) {
  return { id, layer, platform, required: true, status, error_code: errorCode, reason }
}

/** Derive the report status from observed checks; never accept a caller PASS. */
export function deriveOverallStatus(checks) {
  if (checks.some(check => check.status === 'FAIL')) return 'FAIL'
  if (checks.some(check => check.status === 'REVIEW_REQUIRED')) return 'REVIEW_REQUIRED'
  if (checks.some(check => check.status === 'BLOCKED')) return 'BLOCKED'
  return 'PASS'
}

function currentBranch() {
  return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
}

function createExecution(checksDigest, policyDigest) {
  const ci = process.env.GITHUB_ACTIONS === 'true'
  const environmentDigest = sha256(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version }))
  const execution = {
    mode: ci ? 'ci' : 'local',
    run_id: ci ? process.env.GITHUB_RUN_ID ?? null : null,
    run_attempt: ci ? Number(process.env.GITHUB_RUN_ATTEMPT) || null : null,
    workflow_ref: ci ? process.env.GITHUB_WORKFLOW_REF ?? null : null,
    verifier_sha: ci ? process.env.GITHUB_WORKFLOW_SHA ?? null : null,
    policy_digest: policyDigest,
    test_digest: checksDigest,
    environment_digest: environmentDigest,
  }
  if (ci && (execution.run_id === null || execution.run_attempt === null || execution.workflow_ref === null || !FULL_SHA.test(execution.verifier_sha ?? ''))) {
    throw new Error('CI report is missing its GitHub Actions run or verifier identity')
  }
  return execution
}

function targetIdentity() {
  const ci = process.env.GITHUB_ACTIONS === 'true'
  if (!ci) {
    return {
      repository: process.env.DSH_TARGET_REPOSITORY ?? TARGET_NAME,
      branch: process.env.DSH_TARGET_BRANCH ?? currentBranch(),
      pr_number: process.env.DSH_TARGET_PR_NUMBER ? Number(process.env.DSH_TARGET_PR_NUMBER) : null,
      head_sha: process.env.DSH_TARGET_HEAD_SHA ?? null,
      base_sha: process.env.DSH_TARGET_BASE_SHA ?? null,
      tested_sha: process.env.DSH_TARGET_HEAD_SHA ?? null,
    }
  }
  const { DSH_TARGET_HEAD_SHA: head, DSH_TARGET_BASE_SHA: base, DSH_TARGET_BRANCH: branch } = process.env
  const prText = process.env.DSH_TARGET_PR_NUMBER
  if (!FULL_SHA.test(head ?? '') || !FULL_SHA.test(base ?? '') || !branch || process.env.GITHUB_SHA !== head) {
    throw new Error('CI must run the exact target head and supply its full base/head identities')
  }
  if (prText !== undefined && !/^[1-9][0-9]*$/u.test(prText)) throw new Error('target PR number is invalid')
  return {
    repository: process.env.GITHUB_REPOSITORY ?? TARGET_NAME,
    branch,
    pr_number: prText === undefined ? null : Number(prText),
    head_sha: head,
    base_sha: base,
    tested_sha: head,
  }
}

function parseArgs(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index]
    if (!['--candidate-tag', '--candidate-sha', '--tier', '--report'].includes(name)) throw new Error(`unknown argument: ${name}`)
    const value = argv[++index]
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value`)
    if (values.has(name)) throw new Error(`${name} was supplied more than once`)
    values.set(name, value)
  }
  const tag = values.get('--candidate-tag')
  const sha = values.get('--candidate-sha')
  const tier = values.get('--tier') ?? 'L1'
  const reportPath = values.get('--report')
  if (typeof tag !== 'string' || typeof sha !== 'string' || typeof reportPath !== 'string') {
    throw new Error('--candidate-tag, --candidate-sha, and --report are required')
  }
  if (!FULL_SHA.test(sha)) throw new Error('--candidate-sha must be a full lowercase commit SHA')
  if (!TIERS.includes(tier)) throw new Error('--tier must be L1, L2, or L3')
  return { tag, sha, tier, reportPath: resolve(reportPath) }
}

async function main(argv) {
  if (argv.includes('--self-test')) {
    const baseline = { tag: 'dsh-v0.3.0-rc.4', commit: 'a'.repeat(40) }
    assertCandidateIdentity(baseline.tag, baseline.commit, baseline.commit, baseline)
    try { assertCandidateIdentity(baseline.tag, 'b'.repeat(40), 'b'.repeat(40), baseline); throw new Error('moved baseline unexpectedly accepted') }
    catch (error) { if (!(error instanceof Error) || !/moved from reviewed commit/u.test(error.message)) throw error }
    try { assertCandidateIdentity('candidate', 'a'.repeat(40), 'b'.repeat(40)); throw new Error('mismatched candidate unexpectedly accepted') }
    catch (error) { if (!(error instanceof Error) || !/expected/u.test(error.message)) throw error }
    if (deriveOverallStatus([{ status: 'PASS' }, { status: 'REVIEW_REQUIRED' }]) !== 'REVIEW_REQUIRED') throw new Error('review status did not block PASS')
    console.log('dsh-upstream-candidate-report: identity and status self-test passed')
    return 0
  }

  const started = Date.now()
  const args = parseArgs(argv)
  const lock = readJson(LOCK_PATH)
  const reviewedSurface = readJson(SURFACE_PATH)
  const decisions = readJson(DECISIONS_PATH)
  initializeCache()
  const actualCandidateSha = fetchTag(args.tag)
  assertCandidateIdentity(args.tag, args.sha, actualCandidateSha, reviewedSurface)
  const candidatePackages = packageNames(actualCandidateSha)
  const localPackages = localPackageNames()
  const addedPackages = candidatePackages.filter(name => !reviewedSurface.upstreamPackages.includes(name))
  const removedPackages = reviewedSurface.upstreamPackages.filter(name => !candidatePackages.includes(name))
  const surfaceMatches = args.tag === reviewedSurface.tag
    && actualCandidateSha === reviewedSurface.commit
    && JSON.stringify(candidatePackages) === JSON.stringify(reviewedSurface.upstreamPackages)
  let changedPaths = []
  let sourceDiffError
  try { changedPaths = sourceChangedPaths(lock.engine.commit, actualCandidateSha) }
  catch (error) { sourceDiffError = error instanceof Error ? error.message : String(error) }

  const checks = [statusCheck('candidate.identity', 'L1', 'PASS')]
  const lockValid = lock.schema_version === 1
    && lock.engine?.repository === UPSTREAM_URL
    && FULL_SHA.test(lock.engine?.commit ?? '')
    && typeof lock.engine?.version === 'string'
    && lock.source?.mode === 'fixed-commit'
  checks.push(lockValid
    ? statusCheck('baseline.lock', 'L1', 'PASS')
    : statusCheck('baseline.lock', 'L1', 'FAIL', 'INVALID_BASELINE_LOCK', 'The authoritative engine lock is invalid.'))
  checks.push(surfaceMatches
    ? statusCheck('upstream.surface', 'L1', 'PASS')
    : statusCheck('upstream.surface', 'L1', 'REVIEW_REQUIRED', 'UPSTREAM_SURFACE_UNREVIEWED', `Candidate package surface is unreviewed: ${addedPackages.length} added and ${removedPackages.length} removed package(s).`))
  checks.push(sourceDiffError !== undefined
    ? statusCheck('upstream.source_diff', 'L1', 'BLOCKED', 'BASELINE_SOURCE_UNAVAILABLE', sourceDiffError.slice(0, 500))
    : changedPaths.length === 0
      ? statusCheck('upstream.source_diff', 'L1', 'PASS')
      : statusCheck('upstream.source_diff', 'L1', 'REVIEW_REQUIRED', 'UPSTREAM_SOURCE_CHANGED', `${changedPaths.length} source path(s) differ from the locked stable baseline. First paths: ${changedPaths.slice(0, 10).join(', ')}${changedPaths.length > 10 ? ', …' : ''}.`))

  if (surfaceMatches && decisions.upstreamTag === args.tag) {
    try {
      execFileSync(process.execPath, ['scripts/acceptance/upstream-decisions.mjs'], { cwd: ROOT, stdio: 'ignore' })
      checks.push(statusCheck('upstream.decisions', 'L1', 'PASS'))
    } catch {
      checks.push(statusCheck('upstream.decisions', 'L1', 'FAIL', 'DECISION_AUDIT_FAILED', 'The reviewed upstream capability decision audit failed.'))
    }
  } else {
    checks.push(statusCheck('upstream.decisions', 'L1', 'REVIEW_REQUIRED', 'CANDIDATE_DECISIONS_UNREVIEWED', 'The candidate does not have a reviewed capability decision set.'))
  }

  if (TIERS.indexOf(args.tier) >= TIERS.indexOf('L2')) {
    checks.push(statusCheck('runtime.candidate_build', 'L2', 'BLOCKED', 'ISOLATED_CANDIDATE_BUILD_UNAVAILABLE', 'No isolated candidate build is implemented; the stable engine lock was not changed.', 'linux-x64'))
    checks.push(statusCheck('runtime.start.linux', 'L2', 'BLOCKED', 'RUNTIME_VALIDATION_NOT_RUN', 'Candidate runtime start and shutdown were not tested.', 'linux-x64'))
    checks.push(statusCheck('runtime.start.windows', 'L2', 'BLOCKED', 'RUNTIME_VALIDATION_NOT_RUN', 'Candidate runtime start and shutdown were not tested.', 'windows-x64'))
    checks.push(statusCheck('runtime.connection.linux', 'L2', 'BLOCKED', 'RUNTIME_VALIDATION_NOT_RUN', 'Delta to DSH RPC and lifecycle behavior were not tested against the candidate.', 'linux-x64'))
    checks.push(statusCheck('runtime.connection.windows', 'L2', 'BLOCKED', 'RUNTIME_VALIDATION_NOT_RUN', 'Delta to DSH RPC and lifecycle behavior were not tested against the candidate.', 'windows-x64'))
  }
  if (args.tier === 'L3') {
    checks.push(statusCheck('security.permissions.linux', 'L3', 'BLOCKED', 'CANDIDATE_SECURITY_VALIDATION_NOT_RUN', 'Candidate permission and privacy checks were not run.', 'linux-x64'))
    checks.push(statusCheck('security.permissions.windows', 'L3', 'BLOCKED', 'CANDIDATE_SECURITY_VALIDATION_NOT_RUN', 'Candidate permission and privacy checks were not run.', 'windows-x64'))
    checks.push(statusCheck('product.regression.linux', 'L3', 'BLOCKED', 'CANDIDATE_PRODUCT_VALIDATION_NOT_RUN', 'Candidate product regression checks were not run.', 'linux-x64'))
    checks.push(statusCheck('product.regression.windows', 'L3', 'BLOCKED', 'CANDIDATE_PRODUCT_VALIDATION_NOT_RUN', 'Candidate product regression checks were not run.', 'windows-x64'))
    checks.push(statusCheck('performance.regression.linux', 'L3', 'BLOCKED', 'CANDIDATE_PERFORMANCE_VALIDATION_NOT_RUN', 'Candidate performance comparison was not run.', 'linux-x64'))
    checks.push(statusCheck('data.compatibility.linux', 'L3', 'BLOCKED', 'CANDIDATE_DATA_VALIDATION_NOT_RUN', 'Candidate persisted data compatibility was not run.', 'linux-x64'))
    checks.push(statusCheck('data.compatibility.windows', 'L3', 'BLOCKED', 'CANDIDATE_DATA_VALIDATION_NOT_RUN', 'Candidate persisted data compatibility was not run.', 'windows-x64'))
  }

  const target = targetIdentity()
  const policyDigest = sha256(JSON.stringify({
    engineLock: readFileSync(LOCK_PATH, 'utf8'),
    reviewedSurface: readFileSync(SURFACE_PATH, 'utf8'),
    capabilityDecisions: readFileSync(DECISIONS_PATH, 'utf8'),
  }))
  const testDigest = sha256(JSON.stringify({
    verifier: readFileSync(fileURLToPath(import.meta.url), 'utf8'),
    upstreamSurfaceAudit: readFileSync(join(ROOT, 'scripts', 'acceptance', 'upstream-surface.mjs'), 'utf8'),
    capabilityDecisionAudit: readFileSync(join(ROOT, 'scripts', 'acceptance', 'upstream-decisions.mjs'), 'utf8'),
  }))
  const status = deriveOverallStatus(checks)
  const report = {
    schema_version: '1.0',
    overall_status: status,
    tier: args.tier,
    target,
    upstream: { repository: UPSTREAM_NAME, version: null, tag: args.tag, commit_sha: actualCandidateSha },
    baseline: {
      version: lock.engine.version,
      commit_sha: lock.engine.commit,
      lock_digest: sha256(readFileSync(LOCK_PATH)),
      cache_key: null,
      cached: false,
    },
    candidate: { version: null, tag: args.tag, commit_sha: actualCandidateSha, digest: null, lock_digest: null },
    execution: createExecution(testDigest, policyDigest),
    checks,
    blocking_reasons: [...new Set(checks.filter(check => check.status !== 'PASS').map(check => check.error_code).filter(Boolean))],
    resource_usage: {
      os_matrix: [`${process.platform}-${process.arch}`],
      duration_seconds: Math.max(0, (Date.now() - started) / 1000),
      runner_minutes: null,
    },
    artifacts: [],
    generated_at: new Date().toISOString(),
  }
  writeFileSync(args.reportPath, `${JSON.stringify(report, null, 2)}\n`)
  console.log(`dsh-upstream-candidate-report: ${status} tier=${args.tier} candidate=${args.tag}@${actualCandidateSha}`)
  console.log(`dsh-upstream-candidate-report: ${candidatePackages.length} upstream packages, ${localPackages.length} local packages, ${changedPaths.length} changed source paths`)
  console.log(`dsh-upstream-candidate-report: wrote ${args.reportPath}`)
  return status === 'PASS' ? 0 : 1
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    console.error(`dsh-upstream-candidate-report: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
