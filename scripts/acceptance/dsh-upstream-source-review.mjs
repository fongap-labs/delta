/**
 * Audit the reviewed DSH source-diff record against the immutable upstream tags.
 *
 * The checked-in review record binds the locked baseline tag and commit to one
 * candidate tag and commit and classifies every changed path under packages,
 * apps, and vendor. This command resolves both tags from the official upstream
 * repository and fails when any changed path lacks a review decision or when the
 * record does not match the pinned identities.
 *
 * Environment: DSH_CANDIDATE_UPSTREAM_DIR overrides the upstream clone cache.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertCandidateIdentity, evaluateSourceReview } from './dsh-upstream-candidate-report.mjs'

const REPOSITORY = 'https://github.com/deepseek-ai/deepseek-harness'
const REVIEW_PATH = new URL('./upstream-source-review.json', import.meta.url)
const CACHE = process.env.DSH_CANDIDATE_UPSTREAM_DIR ?? join(tmpdir(), 'delta-dsh-candidate-audit')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
}

function git(args) {
  return execFileSync('git', ['-C', CACHE, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
}

function initializeCache() {
  if (!existsSync(join(CACHE, '.git'))) {
    execFileSync('git', ['init', CACHE], { stdio: 'ignore' })
    execFileSync('git', ['-C', CACHE, 'remote', 'add', 'origin', REPOSITORY], { stdio: 'ignore' })
  }
  const remote = git(['remote', 'get-url', 'origin'])
  if (remote !== REPOSITORY) throw new Error(`source review cache has unexpected origin ${remote}`)
}

function fetchTag(tag) {
  if (typeof tag !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(tag)) throw new Error('source review tag is invalid')
  execFileSync('git', [
    '-C', CACHE, 'fetch', '--depth=1', '--filter=blob:none', '--no-tags', 'origin',
    `+refs/tags/${tag}:refs/tags/${tag}`,
  ], { stdio: 'ignore' })
  return git(['rev-parse', `refs/tags/${tag}^{commit}`])
}

function selfTest() {
  const review = {
    schemaVersion: 1,
    baseline: { tag: 'dsh-v0.3.0-rc.4', commit: 'a'.repeat(40) },
    candidate: { tag: 'dsh-v0.3.0-rc.5', version: '0.3.0-rc.5', commit: 'b'.repeat(40) },
    reviewedAt: '2026-12-23',
    manifestRule: { decision: 'UPDATE', reason: 'version only', paths: ['packages/a/package.json'] },
    paths: { 'packages/a/src/index.ts': { decision: 'ADOPT', reason: 'reviewed' } },
  }
  const expected = {
    baselineTag: review.baseline.tag,
    baselineCommit: review.baseline.commit,
    candidateTag: review.candidate.tag,
    candidateVersion: review.candidate.version,
    candidateCommit: review.candidate.commit,
  }
  const changed = ['packages/a/package.json', 'packages/a/src/index.ts']
  if (evaluateSourceReview(review, expected, changed).status !== 'PASS') throw new Error('complete review did not pass')
  if (evaluateSourceReview(review, expected, [...changed, 'packages/a/src/new.ts']).status !== 'REVIEW_REQUIRED') throw new Error('unreviewed path did not require review')
  if (evaluateSourceReview({ ...review, candidate: { ...review.candidate, commit: 'c'.repeat(40) } }, expected, changed).status !== 'REVIEW_REQUIRED') throw new Error('identity mismatch did not require review')
  console.log('dsh-upstream-source-review: self-test passed')
}

async function main() {
  if (process.argv.includes('--self-test')) {
    selfTest()
    return
  }
  const review = readJson(REVIEW_PATH)
  if (
    typeof review?.baseline?.tag !== 'string' || typeof review?.candidate?.tag !== 'string'
    || typeof review?.candidate?.version !== 'string'
    || review.candidate.tag !== `dsh-v${review.candidate.version}`
  ) {
    throw new Error('source review record does not identify a DSH candidate tag and version')
  }
  initializeCache()
  const baselineCommit = fetchTag(review.baseline.tag)
  const candidateCommit = fetchTag(review.candidate.tag)
  assertCandidateIdentity(review.baseline.tag, review.baseline.commit, baselineCommit)
  assertCandidateIdentity(review.candidate.tag, review.candidate.commit, candidateCommit)
  const changedPaths = git([
    'diff', '--name-only', '--no-renames', baselineCommit, candidateCommit, '--', 'packages', 'apps', 'vendor',
  ]).split('\n').filter(Boolean)
  const result = evaluateSourceReview(review, {
    baselineTag: review.baseline.tag,
    baselineCommit: review.baseline.commit,
    candidateTag: review.candidate.tag,
    candidateVersion: review.candidate.version,
    candidateCommit: review.candidate.commit,
  }, changedPaths)
  if (result.status !== 'PASS') {
    console.error(`dsh-upstream-source-review: ${result.status} ${result.errorCode}: ${result.reason}`)
    process.exitCode = 1
    return
  }
  console.log(`dsh-upstream-source-review: ${review.candidate.tag}@${candidateCommit} PASS: ${result.reason}`)
}

try {
  await main()
} catch (error) {
  console.error(`dsh-upstream-source-review: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
