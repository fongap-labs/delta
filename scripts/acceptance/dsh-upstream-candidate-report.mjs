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
 *     --candidate-tag dsh-v0.3.0-rc.4 --candidate-version 0.3.0-rc.4 \
 *     --candidate-sha <full-sha> \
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
const SOURCE_REVIEW_PATH = join(ROOT, 'scripts', 'acceptance', 'upstream-source-review.json')
const SOURCE_DECISIONS = new Set(['KEEP', 'UPDATE', 'RESTORE', 'ADOPT', 'ADAPT', 'REPLACE', 'DEFER', 'REJECT', 'REMOVE'])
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

/** Require a candidate PR's authoritative runtime lock to pin this exact identity. */
export function assertCandidateLock(lock, candidateVersion, candidateSha) {
  if (
    lock?.schema_version !== 1 ||
    lock.engine?.repository !== UPSTREAM_URL ||
    lock.engine?.version !== candidateVersion ||
    lock.engine?.commit !== candidateSha ||
    lock.source?.mode !== 'fixed-commit'
  ) {
    throw new Error('candidate engine lock does not match the requested DSH version and commit')
  }
}

function parseEngineLock(raw, label) {
  let lock
  try { lock = JSON.parse(raw) }
  catch { throw new Error(`${label} is not valid JSON`) }
  if (
    lock?.schema_version !== 1 ||
    lock.engine?.repository !== UPSTREAM_URL ||
    typeof lock.engine?.version !== 'string' ||
    !lock.engine.version ||
    !FULL_SHA.test(lock.engine?.commit ?? '') ||
    lock.source?.mode !== 'fixed-commit'
  ) {
    throw new Error(`${label} does not identify a fixed DSH upstream commit`)
  }
  return lock
}

function readBaselineLock(target) {
  if (target.base_sha === null) {
    if (target.head_sha !== null) throw new Error('target base SHA is required when a target head is supplied')
    return readFileSync(LOCK_PATH, 'utf8')
  }
  if (!FULL_SHA.test(target.base_sha)) throw new Error('target base SHA is invalid')
  return readTreeFile(target.base_sha, 'engine/lock.json', 'baseline engine lock')
}

function readTreeFile(commit, path, label) {
  if (!FULL_SHA.test(commit)) throw new Error(`${label} commit is invalid`)
  try {
    return execFileSync('git', ['show', `${commit}:${path}`], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    })
  } catch {
    throw new Error(`cannot read ${path} from ${label} commit ${commit}`)
  }
}

function candidateAuditChanges(target) {
  if (target.base_sha === null || target.head_sha === null) return []
  const sensitivePaths = ['.github/workflows/dsh-upstream-validation.yml', 'scripts/acceptance']
  try {
    return execFileSync('git', [
      'diff', '--name-only', '--no-renames', target.base_sha, target.head_sha, '--', ...sensitivePaths,
    ], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
  } catch {
    throw new Error('cannot inspect candidate changes to the trusted DSH audit and verifier files')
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

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validReviewDecision(entry) {
  return isRecord(entry)
    && typeof entry.decision === 'string'
    && SOURCE_DECISIONS.has(entry.decision)
    && typeof entry.reason === 'string'
    && entry.reason.trim().length > 0
}

/**
 * Audit whether the trusted source-diff review covers every changed upstream path.
 * The review record is bound to immutable baseline and candidate identities; a
 * mismatch requires a new review, while a malformed record fails closed.
 */
export function evaluateSourceReview(review, expected, changedPaths) {
  const invalid = reason => ({ status: 'FAIL', errorCode: 'INVALID_SOURCE_REVIEW', reason })
  if (!isRecord(review) || review.schemaVersion !== 1 || !isRecord(review.baseline) || !isRecord(review.candidate)
    || !isRecord(review.manifestRule) || !isRecord(review.paths) || typeof review.reviewedAt !== 'string'
    || Number.isNaN(Date.parse(review.reviewedAt))) {
    return invalid('Source review record is missing required identity, manifestRule, paths, or reviewedAt fields.')
  }
  if (review.baseline.tag !== expected.baselineTag || review.baseline.commit !== expected.baselineCommit
    || review.candidate.tag !== expected.candidateTag || review.candidate.version !== expected.candidateVersion
    || review.candidate.commit !== expected.candidateCommit) {
    return {
      status: 'REVIEW_REQUIRED',
      errorCode: 'UPSTREAM_SOURCE_REVIEW_IDENTITY',
      reason: 'Source review record does not match the reviewed baseline and candidate identity.',
    }
  }
  if (!validReviewDecision(review.manifestRule) || !Array.isArray(review.manifestRule.paths)
    || review.manifestRule.paths.some(path => typeof path !== 'string' || !path.endsWith('package.json'))) {
    return invalid('Source review manifest rule is invalid.')
  }
  const manifestPaths = new Set(review.manifestRule.paths)
  if (manifestPaths.size !== review.manifestRule.paths.length) {
    return invalid('Source review manifest paths contain duplicates.')
  }
  const explicitPaths = Object.entries(review.paths)
  if (explicitPaths.some(([path, entry]) => path.length === 0 || !validReviewDecision(entry))) {
    return invalid('Source review contains an invalid explicit path or decision.')
  }
  const prefixRules = review.prefixRules ?? []
  if (!Array.isArray(prefixRules) || prefixRules.some(rule => !validReviewDecision(rule)
    || typeof rule.prefix !== 'string' || rule.prefix.length === 0 || !rule.prefix.endsWith('/')
    || rule.prefix.startsWith('/') || rule.prefix.includes('..'))) {
    return invalid('Source review prefix rules are invalid.')
  }
  const reviewed = new Set([...manifestPaths, ...explicitPaths.map(([path]) => path)])
  if (reviewed.size !== manifestPaths.size + explicitPaths.length) {
    return invalid('Source review manifest and explicit path sets overlap.')
  }
  const prefixCovered = path => prefixRules.some(rule => path.startsWith(rule.prefix))
  const changed = new Set(changedPaths)
  const missing = changedPaths.filter(path => !reviewed.has(path) && !prefixCovered(path))
  if (missing.length > 0) {
    return {
      status: 'REVIEW_REQUIRED',
      errorCode: 'UPSTREAM_SOURCE_REVIEW_INCOMPLETE',
      reason: `${missing.length} changed source path(s) lack a review decision. First paths: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''}.`,
    }
  }
  const stale = [...reviewed].filter(path => !changed.has(path))
  if (stale.length > 0) {
    return invalid(`Source review contains paths outside the candidate diff: ${stale.slice(0, 10).join(', ')}${stale.length > 10 ? ', …' : ''}.`)
  }
  const unusedPrefixes = prefixRules.filter(rule => !changedPaths.some(path => path.startsWith(rule.prefix)))
  if (unusedPrefixes.length > 0) {
    return invalid(`Source review contains unused prefix rules: ${unusedPrefixes.map(rule => rule.prefix).join(', ')}.`)
  }
  return {
    status: 'PASS',
    errorCode: null,
    reason: `${changedPaths.length} changed source path(s) reviewed: ${manifestPaths.size} version-only manifest(s), ${explicitPaths.length} explicit path decision(s), ${prefixRules.length} path prefix rule(s).`,
  }
}

/** Deterministic SHA-256 digest binding the immutable upstream candidate identity. */
export function candidateDigest(tag, version, commit) {
  return sha256(JSON.stringify({ repository: UPSTREAM_NAME, tag, version, commit_sha: commit }))
}

const L2_CHECKS = [
  { id: 'runtime.candidate_build', layer: 'L2', platform: 'linux-x64', code: 'ISOLATED_CANDIDATE_BUILD_UNAVAILABLE', reason: 'No isolated candidate build was implemented; the stable engine lock was not changed.' },
  { id: 'runtime.start.linux', layer: 'L2', platform: 'linux-x64', code: 'RUNTIME_VALIDATION_NOT_RUN', reason: 'Candidate runtime start and shutdown were not tested.' },
  { id: 'runtime.start.windows', layer: 'L2', platform: 'windows-x64', code: 'RUNTIME_VALIDATION_NOT_RUN', reason: 'Candidate runtime start and shutdown were not tested.' },
  { id: 'runtime.connection.linux', layer: 'L2', platform: 'linux-x64', code: 'RUNTIME_VALIDATION_NOT_RUN', reason: 'Delta to DSH RPC and lifecycle behavior were not tested against the candidate.' },
  { id: 'runtime.connection.windows', layer: 'L2', platform: 'windows-x64', code: 'RUNTIME_VALIDATION_NOT_RUN', reason: 'Delta to DSH RPC and lifecycle behavior were not tested against the candidate.' },
]
const L3_CHECKS = [
  { id: 'security.permissions.linux', layer: 'L3', platform: 'linux-x64', code: 'CANDIDATE_SECURITY_VALIDATION_NOT_RUN', reason: 'Candidate permission and privacy checks were not run.' },
  { id: 'security.permissions.windows', layer: 'L3', platform: 'windows-x64', code: 'CANDIDATE_SECURITY_VALIDATION_NOT_RUN', reason: 'Candidate permission and privacy checks were not run.' },
  { id: 'product.regression.linux', layer: 'L3', platform: 'linux-x64', code: 'CANDIDATE_PRODUCT_VALIDATION_NOT_RUN', reason: 'Candidate product regression checks were not run.' },
  { id: 'product.regression.windows', layer: 'L3', platform: 'windows-x64', code: 'CANDIDATE_PRODUCT_VALIDATION_NOT_RUN', reason: 'Candidate product regression checks were not run.' },
  { id: 'performance.regression.linux', layer: 'L3', platform: 'linux-x64', code: 'CANDIDATE_PERFORMANCE_VALIDATION_NOT_RUN', reason: 'Candidate performance comparison was not run.' },
  { id: 'data.compatibility.linux', layer: 'L3', platform: 'linux-x64', code: 'CANDIDATE_DATA_VALIDATION_NOT_RUN', reason: 'Candidate persisted data compatibility was not run.' },
  { id: 'data.compatibility.windows', layer: 'L3', platform: 'windows-x64', code: 'CANDIDATE_DATA_VALIDATION_NOT_RUN', reason: 'Candidate persisted data compatibility was not run.' },
]
const ACCEPTANCE_STATUSES = new Set(['PASS', 'FAIL', 'BLOCKED', 'REVIEW_REQUIRED', 'SKIPPED'])

/**
 * Resolve L2/L3 report checks from trusted platform acceptance results.
 * Missing, duplicated, or malformed platform results remain blocking.
 */
export function resolveTierChecks(tier, suppliedChecks = [], acceptanceError = null) {
  const expected = [...L2_CHECKS, ...(tier === 'L3' ? L3_CHECKS : [])]
  return expected.map(check => {
    if (acceptanceError !== null) {
      return statusCheck(check.id, check.layer, 'BLOCKED', 'CANDIDATE_ACCEPTANCE_INVALID', acceptanceError, check.platform)
    }
    const matching = suppliedChecks.filter(item => isRecord(item)
      && item.id === check.id && item.layer === check.layer && item.platform === check.platform)
    if (matching.length === 0) {
      return statusCheck(check.id, check.layer, 'BLOCKED', check.code, `${check.reason} No trusted ${check.platform} acceptance result was recorded.`, check.platform)
    }
    if (matching.length > 1) {
      return statusCheck(check.id, check.layer, 'BLOCKED', 'CANDIDATE_ACCEPTANCE_INVALID', `Duplicate ${check.id} results for ${check.platform}.`, check.platform)
    }
    const supplied = matching[0]
    if (!ACCEPTANCE_STATUSES.has(supplied.status)) {
      return statusCheck(check.id, check.layer, 'BLOCKED', 'CANDIDATE_ACCEPTANCE_INVALID', `Invalid status for ${check.id}.`, check.platform)
    }
    const errorCode = typeof supplied.error_code === 'string' && supplied.error_code.length > 0 ? supplied.error_code : null
    const reason = typeof supplied.reason === 'string' && supplied.reason.length > 0 ? supplied.reason : null
    return statusCheck(check.id, check.layer, supplied.status, errorCode, reason, check.platform)
  })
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
    const head = process.env.DSH_TARGET_HEAD_SHA ?? null
    const base = process.env.DSH_TARGET_BASE_SHA ?? null
    const prText = process.env.DSH_TARGET_PR_NUMBER
    if ((head !== null && !FULL_SHA.test(head)) || (base !== null && !FULL_SHA.test(base))) {
      throw new Error('local target base/head identity must use full lowercase commit SHAs')
    }
    if (prText !== undefined && !/^[1-9][0-9]*$/u.test(prText)) {
      throw new Error('target PR number is invalid')
    }
    return {
      repository: process.env.DSH_TARGET_REPOSITORY ?? TARGET_NAME,
      branch: process.env.DSH_TARGET_BRANCH ?? currentBranch(),
      pr_number: process.env.DSH_TARGET_PR_NUMBER ? Number(process.env.DSH_TARGET_PR_NUMBER) : null,
      head_sha: head,
      base_sha: base,
      tested_sha: head,
    }
  }
  const { DSH_TARGET_HEAD_SHA: head, DSH_TARGET_BASE_SHA: base, DSH_TARGET_BRANCH: branch } = process.env
  const prText = process.env.DSH_TARGET_PR_NUMBER
  if (!FULL_SHA.test(head ?? '') || !FULL_SHA.test(base ?? '') || !branch) {
    throw new Error('CI must supply the exact target head and full base/head identities')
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
    if (!['--candidate-tag', '--candidate-version', '--candidate-sha', '--tier', '--report', '--acceptance-dir'].includes(name)) throw new Error(`unknown argument: ${name}`)
    const value = argv[++index]
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value`)
    if (values.has(name)) throw new Error(`${name} was supplied more than once`)
    values.set(name, value)
  }
  const tag = values.get('--candidate-tag')
  const version = values.get('--candidate-version')
  const sha = values.get('--candidate-sha')
  const tier = values.get('--tier') ?? 'L1'
  const reportPath = values.get('--report')
  if (typeof tag !== 'string' || typeof version !== 'string' || typeof sha !== 'string' || typeof reportPath !== 'string') {
    throw new Error('--candidate-tag, --candidate-version, --candidate-sha, and --report are required')
  }
  if (!version || version.length > 128 || /[\r\n\0]/u.test(version)) throw new Error('--candidate-version is invalid')
  if (!FULL_SHA.test(sha)) throw new Error('--candidate-sha must be a full lowercase commit SHA')
  if (!TIERS.includes(tier)) throw new Error('--tier must be L1, L2, or L3')
  return {
    tag,
    version,
    sha,
    tier,
    reportPath: resolve(reportPath),
    acceptanceDir: values.has('--acceptance-dir') ? resolve(values.get('--acceptance-dir')) : undefined,
  }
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
    const review = {
      schemaVersion: 1,
      baseline: { tag: 'dsh-v0.3.0-rc.4', commit: 'b'.repeat(40) },
      candidate: { tag: 'dsh-v0.3.0-rc.5', version: '0.3.0-rc.5', commit: 'c'.repeat(40) },
      reviewedAt: '2026-12-23',
      manifestRule: { decision: 'UPDATE', reason: 'version only', paths: ['packages/a/package.json'] },
      paths: { 'packages/a/src/index.ts': { decision: 'ADOPT', reason: 'reviewed' } },
    }
    const reviewExpected = {
      baselineTag: review.baseline.tag,
      baselineCommit: review.baseline.commit,
      candidateTag: review.candidate.tag,
      candidateVersion: review.candidate.version,
      candidateCommit: review.candidate.commit,
    }
    if (evaluateSourceReview(review, reviewExpected, ['packages/a/package.json', 'packages/a/src/index.ts']).status !== 'PASS') throw new Error('complete source review did not pass')
    if (evaluateSourceReview(review, reviewExpected, ['packages/a/package.json', 'packages/a/src/index.ts', 'packages/a/src/new.ts']).status !== 'REVIEW_REQUIRED') throw new Error('incomplete source review did not require review')
    if (evaluateSourceReview({ ...review, paths: { 'packages/a/src/index.ts': { decision: 'UNKNOWN', reason: 'bad' } } }, reviewExpected, ['packages/a/package.json', 'packages/a/src/index.ts']).status !== 'FAIL') throw new Error('invalid source review decision did not fail')
    assertCandidateLock({
      schema_version: 1,
      engine: { repository: UPSTREAM_URL, version: '0.3.0-rc.4', commit: baseline.commit },
      source: { mode: 'fixed-commit' },
    }, '0.3.0-rc.4', baseline.commit)
    try {
      assertCandidateLock({
        schema_version: 1,
        engine: { repository: UPSTREAM_URL, version: '0.3.0-rc.3', commit: baseline.commit },
        source: { mode: 'fixed-commit' },
      }, '0.3.0-rc.4', baseline.commit)
      throw new Error('mismatched candidate lock unexpectedly accepted')
    } catch (error) {
      if (!(error instanceof Error) || !/candidate engine lock/u.test(error.message)) throw error
    }
    if (!/^sha256:[0-9a-f]{64}$/u.test(candidateDigest(baseline.tag, '0.3.0-rc.4', baseline.commit))) throw new Error('candidate digest is not a sha256 value')
    console.log('dsh-upstream-candidate-report: identity and status self-test passed')
    return 0
  }

  const started = Date.now()
  const args = parseArgs(argv)
  const target = targetIdentity()
  const candidateLockRaw = target.head_sha === null
    ? readFileSync(LOCK_PATH, 'utf8')
    : readTreeFile(target.head_sha, 'engine/lock.json', 'candidate')
  let candidateLock
  let candidateLockError
  try { candidateLock = parseEngineLock(candidateLockRaw, 'candidate engine lock') }
  catch (error) { candidateLockError = error instanceof Error ? error.message : String(error) }
  let baselineLockRaw = null
  let baselineLock
  let baselineLockError
  try {
    baselineLockRaw = readBaselineLock(target)
    baselineLock = parseEngineLock(baselineLockRaw, 'baseline engine lock')
  } catch (error) {
    baselineLockError = error instanceof Error ? error.message : String(error)
  }
  const reviewedSurface = readJson(SURFACE_PATH)
  const decisions = readJson(DECISIONS_PATH)
  let sourceReview
  let sourceReviewError
  try { sourceReview = readJson(SOURCE_REVIEW_PATH) }
  catch (error) { sourceReviewError = error instanceof Error ? error.message : String(error) }
  initializeCache()
  const actualCandidateSha = fetchTag(args.tag)
  assertCandidateIdentity(args.tag, args.sha, actualCandidateSha, reviewedSurface)
  let acceptanceChecks = []
  let acceptanceError = null
  if (args.acceptanceDir !== undefined) {
    try {
      if (!existsSync(args.acceptanceDir)) throw new Error(`acceptance directory not found: ${args.acceptanceDir}`)
      const files = readdirSync(args.acceptanceDir).filter(name => name.endsWith('.json')).sort()
      if (files.length === 0) throw new Error('acceptance directory contains no JSON reports')
      for (const file of files) {
        const parsed = readJson(join(args.acceptanceDir, file))
        if (parsed?.schema_version !== '1.0' || !isRecord(parsed.candidate)
          || parsed.candidate.tag !== args.tag || parsed.candidate.version !== args.version
          || parsed.candidate.commit_sha !== actualCandidateSha) {
          throw new Error(`${file} candidate identity does not match the requested candidate`)
        }
        if (!['L2', 'L3'].includes(parsed.tier) || (parsed.tier === 'L2' && args.tier === 'L3')) {
          throw new Error(`${file} tier ${String(parsed.tier)} does not cover requested tier ${args.tier}`)
        }
        if (!Array.isArray(parsed.checks)) throw new Error(`${file} has no checks array`)
        acceptanceChecks.push(...parsed.checks)
      }
    } catch (error) {
      acceptanceChecks = []
      acceptanceError = error instanceof Error ? error.message : String(error)
    }
  }
  const candidatePackages = packageNames(actualCandidateSha)
  const localPackages = localPackageNames()
  const addedPackages = candidatePackages.filter(name => !reviewedSurface.upstreamPackages.includes(name))
  const removedPackages = reviewedSurface.upstreamPackages.filter(name => !candidatePackages.includes(name))
  const surfaceMatches = args.tag === reviewedSurface.tag
    && actualCandidateSha === reviewedSurface.commit
    && JSON.stringify(candidatePackages) === JSON.stringify(reviewedSurface.upstreamPackages)
  let changedPaths = []
  let sourceDiffError
  try {
    if (!baselineLock) throw new Error(baselineLockError ?? 'baseline engine lock is unavailable')
    changedPaths = sourceChangedPaths(baselineLock.engine.commit, actualCandidateSha)
  }
  catch (error) { sourceDiffError = error instanceof Error ? error.message : String(error) }
  let auditChanges = []
  let auditChangesError
  try { auditChanges = candidateAuditChanges(target) }
  catch (error) { auditChangesError = error instanceof Error ? error.message : String(error) }

  let candidateLockCheck = 'PASS'
  if (target.head_sha !== null) {
    try {
      if (!candidateLock) throw new Error(candidateLockError ?? 'candidate engine lock is unavailable')
      assertCandidateLock(candidateLock, args.version, actualCandidateSha)
    }
    catch (error) {
      candidateLockCheck = 'FAIL'
      candidateLockError = error instanceof Error ? error.message : String(error)
    }
  }
  const checks = [
    candidateLockCheck === 'PASS'
      ? statusCheck('candidate.identity', 'L1', 'PASS')
      : statusCheck('candidate.identity', 'L1', 'FAIL', 'CANDIDATE_LOCK_MISMATCH', candidateLockError),
  ]
  const lockValid = baselineLock?.schema_version === 1
    && baselineLock.engine?.repository === UPSTREAM_URL
    && FULL_SHA.test(baselineLock.engine?.commit ?? '')
    && typeof baselineLock.engine?.version === 'string'
    && baselineLock.source?.mode === 'fixed-commit'
  checks.push(lockValid
    ? statusCheck('baseline.lock', 'L1', 'PASS')
    : statusCheck(
      'baseline.lock',
      'L1',
      baselineLockRaw === null ? 'BLOCKED' : 'FAIL',
      baselineLockRaw === null ? 'BASELINE_LOCK_UNAVAILABLE' : 'INVALID_BASELINE_LOCK',
      baselineLockError ?? 'The authoritative engine lock is invalid.'
    ))
  checks.push(surfaceMatches
    ? statusCheck('upstream.surface', 'L1', 'PASS')
    : statusCheck('upstream.surface', 'L1', 'REVIEW_REQUIRED', 'UPSTREAM_SURFACE_UNREVIEWED', `Candidate package surface is unreviewed: ${addedPackages.length} added and ${removedPackages.length} removed package(s).`))
  if (sourceDiffError !== undefined) {
    checks.push(statusCheck('upstream.source_diff', 'L1', 'BLOCKED', 'BASELINE_SOURCE_UNAVAILABLE', sourceDiffError.slice(0, 500)))
  } else if (changedPaths.length === 0) {
    checks.push(statusCheck('upstream.source_diff', 'L1', 'PASS'))
  } else if (sourceReviewError !== undefined) {
    checks.push(statusCheck('upstream.source_diff', 'L1', 'REVIEW_REQUIRED', 'UPSTREAM_SOURCE_REVIEW_REQUIRED', `Source review record is unavailable: ${sourceReviewError}`))
  } else {
    const sourceReviewResult = evaluateSourceReview(sourceReview, {
      baselineTag: baselineLock?.engine?.ref,
      baselineCommit: baselineLock?.engine?.commit,
      candidateTag: args.tag,
      candidateVersion: args.version,
      candidateCommit: actualCandidateSha,
    }, changedPaths)
    checks.push(statusCheck('upstream.source_diff', 'L1', sourceReviewResult.status, sourceReviewResult.errorCode, sourceReviewResult.reason))
  }

  if (auditChangesError !== undefined) {
    checks.push(statusCheck('upstream.decisions', 'L1', 'BLOCKED', 'TRUSTED_AUDIT_DIFF_UNAVAILABLE', auditChangesError))
  } else if (auditChanges.length > 0) {
    checks.push(statusCheck('upstream.decisions', 'L1', 'REVIEW_REQUIRED', 'TRUSTED_AUDIT_CHANGED', `Candidate changes trusted audit or verifier files: ${auditChanges.join(', ')}.`))
  } else if (surfaceMatches && decisions.upstreamTag === args.tag) {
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
    checks.push(...resolveTierChecks(args.tier, acceptanceChecks, acceptanceError))
  }

  const policyDigest = sha256(JSON.stringify({
      baselineLock: baselineLockRaw,
    candidateLock: candidateLockRaw,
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
    upstream: { repository: UPSTREAM_NAME, version: args.version, tag: args.tag, commit_sha: actualCandidateSha },
    baseline: {
      version: baselineLock?.engine?.version ?? null,
      commit_sha: baselineLock?.engine?.commit ?? null,
      lock_digest: baselineLockRaw === null ? null : sha256(baselineLockRaw),
      cache_key: null,
      cached: false,
    },
    candidate: {
      version: args.version,
      tag: args.tag,
      commit_sha: actualCandidateSha,
      digest: candidateDigest(args.tag, args.version, actualCandidateSha),
      lock_digest:
        candidateLock?.engine?.commit === actualCandidateSha && candidateLock.engine.version === args.version
          ? sha256(candidateLockRaw)
          : null,
    },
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
  if (auditChanges.length > 0) console.log(`dsh-upstream-candidate-report: ${auditChanges.length} trusted audit file(s) changed in target PR`)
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
