#!/usr/bin/env node
/**
 * Audit the real trusted DSH candidate integration evidence (G102-A02).
 *
 * Verifies the immutable GitHub Actions validation runs, their downloaded
 * machine-readable reports, and the central Action Worker consumption logs for
 * the reviewed RC5 candidate. Read-only; requires an authenticated gh CLI.
 *
 * Usage:
 *   node scripts/acceptance/dsh-upstream-integration-audit.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DELTA = 'fongap-labs/delta'
const ACTION_WORKER = 'fongap-labs/action-worker'
const WORKFLOW_PATH = '.github/workflows/dsh-upstream-validation.yml'
const UPSTREAM = {
  repository: 'deepseek-ai/deepseek-harness',
  tag: 'dsh-v0.3.0-rc.5',
  version: '0.3.0-rc.5',
}
const TARGET = { branch: 'custom', pr: 487 }
const FULL_SHA = /^[0-9a-f]{40}$/u
const SHA256 = /^sha256:[0-9a-f]{64}$/u

const VALIDATION_RUNS = [
  { tier: 'L1', runId: 51425892162, attempt: 1, expectedChecks: 5 },
  { tier: 'L2', runId: 51426608821, attempt: 1, expectedChecks: 10 },
  { tier: 'L3', runId: 51433435322, attempt: 2, expectedChecks: 17 },
]

const CONSUMPTION_RUNS = [
  {
    runId: 51437465115,
    markers: [
      `DSH L1 report for PR #${TARGET.pr} passed; continuing to the next validation tier.`,
      `DSH L2 report for PR #${TARGET.pr} passed; continuing to the next validation tier.`,
      `DSH L3 central decision for PR #${TARGET.pr}: PASS`,
    ],
  },
  {
    runId: 51437711948,
    markers: [
      `DSH candidate PR #${TARGET.pr} is merged; discovery will reconcile the new baseline next cycle.`,
      'DSH report consumption skipped: no active candidate PR is recorded.',
    ],
  },
]

function sha256(value) {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`
}

function gh(args, { raw = false } = {}) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().slice(-800)
    throw new Error(`gh ${args.slice(0, 4).join(' ')} failed (${String(result.status)}): ${detail}`)
  }
  return raw ? result.stdout ?? '' : (result.stdout ?? '').trim()
}

function ghJson(path) {
  return JSON.parse(gh(['api', path]))
}

function ghRaw(path) {
  return gh(['api', '-H', 'Accept: application/vnd.github.raw', path], { raw: true })
}

function parseEngineLock(raw, label) {
  let lock
  try { lock = JSON.parse(raw) } catch { throw new Error(`${label} is not valid JSON`) }
  assert.equal(lock?.schema_version, 1, `${label}: invalid schema version`)
  assert.equal(lock?.engine?.repository, `https://github.com/${UPSTREAM.repository}`, `${label}: unexpected repository`)
  assert.equal(lock?.source?.mode, 'fixed-commit', `${label}: lock is not fixed-commit`)
  assert.match(lock?.engine?.commit, FULL_SHA, `${label}: invalid commit SHA`)
  assert.match(lock?.engine?.ref, /^dsh-v/u, `${label}: invalid release tag`)
  assert.match(lock?.engine?.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u, `${label}: invalid version`)
  return lock
}

function verifyCandidateIdentity() {
  const pull = ghJson(`repos/${DELTA}/pulls/${TARGET.pr}`)
  assert.equal(pull.number, TARGET.pr, 'candidate PR number changed')
  assert.equal(pull.state, 'closed', 'candidate PR is not closed as merged')
  assert.equal(pull.merged, true, 'candidate PR was not merged')
  assert.equal(pull.base?.ref, TARGET.branch, 'candidate PR base branch changed')
  for (const side of [pull.base, pull.head]) {
    assert.equal(side?.repo?.full_name, DELTA, 'candidate PR repository changed')
    assert.match(side?.sha, FULL_SHA, 'candidate PR snapshot SHA is invalid')
  }
  const baseSha = pull.base.sha
  const headSha = pull.head.sha
  const baseRaw = ghRaw(`repos/${DELTA}/contents/engine/lock.json?ref=${baseSha}`)
  const headRaw = ghRaw(`repos/${DELTA}/contents/engine/lock.json?ref=${headSha}`)
  const baseline = parseEngineLock(baseRaw, 'baseline lock')
  const candidate = parseEngineLock(headRaw, 'candidate lock')
  assert.equal(candidate.engine.tag ?? candidate.engine.ref, UPSTREAM.tag, 'candidate lock release tag mismatch')
  assert.equal(candidate.engine.version, UPSTREAM.version, 'candidate lock version mismatch')
  assert.notEqual(baseline.engine.commit, candidate.engine.commit, 'candidate lock did not advance the baseline')
  const candidateDigest = sha256(JSON.stringify({
    repository: UPSTREAM.repository,
    tag: UPSTREAM.tag,
    version: UPSTREAM.version,
    commit_sha: candidate.engine.commit,
  }))
  return {
    baseSha,
    headSha,
    baselineCommit: baseline.engine.commit,
    baselineLockDigest: sha256(baseRaw),
    candidateCommit: candidate.engine.commit,
    candidateLockDigest: sha256(headRaw),
    candidateDigest,
  }
}

function expectedRunName(tier, identity) {
  return `DSH ${UPSTREAM.version} ${tier} PR #${TARGET.pr} base-${identity.baseSha} head-${identity.headSha}`
}

function verifyRun(spec, identity) {
  const run = ghJson(`repos/${DELTA}/actions/runs/${spec.runId}`)
  assert.equal(run.repository?.full_name, DELTA, `${spec.tier}: unexpected repository`)
  assert.equal(run.path, WORKFLOW_PATH, `${spec.tier}: unexpected workflow path`)
  assert.equal(run.event, 'workflow_dispatch', `${spec.tier}: unexpected event`)
  assert.equal(run.head_branch, TARGET.branch, `${spec.tier}: unexpected head branch`)
  assert.match(run.head_sha, FULL_SHA, `${spec.tier}: invalid verifier SHA`)
  assert.equal(run.name, expectedRunName(spec.tier, identity), `${spec.tier}: unexpected run name`)
  assert.equal(run.display_title, expectedRunName(spec.tier, identity), `${spec.tier}: unexpected run title`)
  assert.equal(run.status, 'completed', `${spec.tier}: run is not completed`)
  assert.equal(run.conclusion, 'success', `${spec.tier}: run did not succeed`)
  assert.equal(run.run_attempt, spec.attempt, `${spec.tier}: unexpected run attempt`)
  return run.head_sha
}

function downloadValidationReport(spec, identity) {
  const artifact = `dsh-validation-${TARGET.pr}-${identity.headSha}-${spec.tier}`
  const directory = mkdtempSync(join(tmpdir(), 'dsh-integration-audit-'))
  try {
    gh([
      'run', 'download', String(spec.runId),
      '--repo', DELTA,
      '--name', artifact,
      '--dir', directory,
    ])
    return JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8'))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function verifyReport(report, spec, identity, verifierSha) {
  assert.equal(report.schema_version, '1.0', `${spec.tier}: invalid report schema version`)
  assert.equal(report.overall_status, 'PASS', `${spec.tier}: report did not PASS`)
  assert.equal(report.tier, spec.tier, `${spec.tier}: report tier mismatch`)
  assert.deepEqual(report.target, {
    repository: DELTA,
    branch: TARGET.branch,
    pr_number: TARGET.pr,
    head_sha: identity.headSha,
    base_sha: identity.baseSha,
    tested_sha: identity.headSha,
  }, `${spec.tier}: target identity mismatch`)
  assert.equal(report.upstream.repository, UPSTREAM.repository, `${spec.tier}: upstream repository mismatch`)
  assert.equal(report.upstream.tag, UPSTREAM.tag, `${spec.tier}: upstream tag mismatch`)
  assert.equal(report.upstream.version, UPSTREAM.version, `${spec.tier}: upstream version mismatch`)
  assert.equal(report.upstream.commit_sha, identity.candidateCommit, `${spec.tier}: upstream commit mismatch`)
  assert.equal(report.baseline.commit_sha, identity.baselineCommit, `${spec.tier}: baseline commit mismatch`)
  assert.equal(report.baseline.lock_digest, identity.baselineLockDigest, `${spec.tier}: baseline lock digest mismatch`)
  assert.equal(report.candidate.tag, UPSTREAM.tag, `${spec.tier}: candidate tag mismatch`)
  assert.equal(report.candidate.version, UPSTREAM.version, `${spec.tier}: candidate version mismatch`)
  assert.equal(report.candidate.commit_sha, identity.candidateCommit, `${spec.tier}: candidate commit mismatch`)
  assert.equal(report.candidate.digest, identity.candidateDigest, `${spec.tier}: candidate digest mismatch`)
  assert.equal(report.candidate.lock_digest, identity.candidateLockDigest, `${spec.tier}: candidate lock digest mismatch`)
  assert.match(report.candidate.digest, SHA256, `${spec.tier}: candidate digest is not sha256`)
  assert.equal(report.execution.mode, 'ci', `${spec.tier}: execution mode is not ci`)
  assert.equal(report.execution.run_id, String(spec.runId), `${spec.tier}: execution run id mismatch`)
  assert.equal(report.execution.run_attempt, spec.attempt, `${spec.tier}: execution run attempt mismatch`)
  assert.equal(report.execution.verifier_sha, verifierSha, `${spec.tier}: execution verifier SHA mismatch`)
  assert.equal(
    report.execution.workflow_ref,
    `${DELTA}/${WORKFLOW_PATH}@refs/heads/${TARGET.branch}`,
    `${spec.tier}: workflow ref mismatch`,
  )
  assert.equal(report.checks.length, spec.expectedChecks, `${spec.tier}: unexpected check count`)
  assert.ok(report.checks.every(check => check.status === 'PASS'), `${spec.tier}: not every check passed`)
  assert.deepEqual(report.blocking_reasons, [], `${spec.tier}: report has blocking reasons`)
}

function verifyConsumption(spec) {
  const jobs = ghJson(`repos/${ACTION_WORKER}/actions/runs/${spec.runId}/jobs`).jobs ?? []
  const job = jobs.find(candidate => candidate.name === 'Recover persisted governance tasks')
  assert.ok(job, `Action Worker run ${spec.runId}: recovery job is missing`)
  assert.equal(job.conclusion, 'success', `Action Worker run ${spec.runId}: recovery job did not succeed`)
  const log = gh([
    'run', 'view', String(spec.runId),
    '--repo', ACTION_WORKER,
    '--log',
    '--job', String(job.id),
  ])
  for (const marker of spec.markers) {
    assert.ok(log.includes(marker), `Action Worker run ${spec.runId}: missing log marker: ${marker}`)
  }
}

function main() {
  const identity = verifyCandidateIdentity()
  for (const spec of VALIDATION_RUNS) {
    const verifierSha = verifyRun(spec, identity)
    const report = downloadValidationReport(spec, identity)
    verifyReport(report, spec, identity, verifierSha)
    console.log(`dsh-upstream-integration-audit: PASS ${spec.tier} run=${spec.runId} attempt=${spec.attempt} checks=${report.checks.length}/${report.checks.length}`)
  }
  for (const spec of CONSUMPTION_RUNS) {
    verifyConsumption(spec)
    console.log(`dsh-upstream-integration-audit: PASS Action Worker run=${spec.runId} markers=${spec.markers.length}`)
  }
  console.log('dsh-upstream-integration-audit: identity, L1-L3 trusted reports, and Action Worker consumption verified')
}

main()
