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
const CANDIDATE = {
  repository: 'deepseek-ai/deepseek-harness',
  tag: 'dsh-v0.3.0-rc.5',
  version: '0.3.0-rc.5',
  commit: '42235f1263a2e7bd2e07617d27f498dcbb77a261',
}
const TARGET = {
  branch: 'custom',
  pr: 487,
  base: '994803b59b7a70eb93d9f7ce308e97f7c1578737',
  head: '429673d68c5a4882398fdba9f92757ec083498bf',
}
const EXPECTED_CANDIDATE_LOCK_DIGEST = 'sha256:d1673d4f5633c9de2e610feb124aca8d6f7d9c9e7c607f419490585dfbe58876'
const SHA256 = /^sha256:[0-9a-f]{64}$/u

const VALIDATION_RUNS = [
  {
    tier: 'L1',
    runId: 51425892162,
    attempt: 1,
    verifierSha: '1a6d284266b337bf8c45701ab0c70dbc2fd22c66',
    artifact: `dsh-validation-${TARGET.pr}-${TARGET.head}-L1`,
    expectedChecks: 5,
  },
  {
    tier: 'L2',
    runId: 51426608821,
    attempt: 1,
    verifierSha: '1a6d284266b337bf8c45701ab0c70dbc2fd22c66',
    artifact: `dsh-validation-${TARGET.pr}-${TARGET.head}-L2`,
    expectedChecks: 10,
  },
  {
    tier: 'L3',
    runId: 51433435322,
    attempt: 2,
    verifierSha: '244fa562511f679dc1e851be04fd87fd82db9872',
    artifact: `dsh-validation-${TARGET.pr}-${TARGET.head}-L3`,
    expectedChecks: 17,
  },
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

function gh(args) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().slice(-800)
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed (${String(result.status)}): ${detail}`)
  }
  return (result.stdout ?? '').trim()
}

function ghJson(path) {
  return JSON.parse(gh(['api', path]))
}

function expectedRunName(tier) {
  return `DSH ${CANDIDATE.version} ${tier} PR #${TARGET.pr} base-${TARGET.base} head-${TARGET.head}`
}

function downloadValidationReport(spec) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-integration-audit-'))
  try {
    gh([
      'run', 'download', String(spec.runId),
      '--repo', DELTA,
      '--name', spec.artifact,
      '--dir', directory,
    ])
    return JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8'))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function verifyRun(spec) {
  const run = ghJson(`repos/${DELTA}/actions/runs/${spec.runId}`)
  assert.equal(run.repository?.full_name, DELTA, `${spec.tier}: unexpected repository`)
  assert.equal(run.path, WORKFLOW_PATH, `${spec.tier}: unexpected workflow path`)
  assert.equal(run.event, 'workflow_dispatch', `${spec.tier}: unexpected event`)
  assert.equal(run.head_branch, TARGET.branch, `${spec.tier}: unexpected head branch`)
  assert.equal(run.head_sha, spec.verifierSha, `${spec.tier}: unexpected verifier SHA`)
  assert.equal(run.name, expectedRunName(spec.tier), `${spec.tier}: unexpected run name`)
  assert.equal(run.display_title, expectedRunName(spec.tier), `${spec.tier}: unexpected run title`)
  assert.equal(run.status, 'completed', `${spec.tier}: run is not completed`)
  assert.equal(run.conclusion, 'success', `${spec.tier}: run did not succeed`)
  assert.equal(run.run_attempt, spec.attempt, `${spec.tier}: unexpected run attempt`)
}

function verifyReport(report, spec) {
  assert.equal(report.schema_version, '1.0', `${spec.tier}: invalid report schema version`)
  assert.equal(report.overall_status, 'PASS', `${spec.tier}: report did not PASS`)
  assert.equal(report.tier, spec.tier, `${spec.tier}: report tier mismatch`)
  assert.deepEqual(report.target, {
    repository: DELTA,
    branch: TARGET.branch,
    pr_number: TARGET.pr,
    head_sha: TARGET.head,
    base_sha: TARGET.base,
    tested_sha: TARGET.head,
  }, `${spec.tier}: target identity mismatch`)
  assert.equal(report.upstream.repository, CANDIDATE.repository, `${spec.tier}: upstream repository mismatch`)
  assert.equal(report.upstream.tag, CANDIDATE.tag, `${spec.tier}: upstream tag mismatch`)
  assert.equal(report.upstream.version, CANDIDATE.version, `${spec.tier}: upstream version mismatch`)
  assert.equal(report.upstream.commit_sha, CANDIDATE.commit, `${spec.tier}: upstream commit mismatch`)
  assert.equal(report.candidate.tag, CANDIDATE.tag, `${spec.tier}: candidate tag mismatch`)
  assert.equal(report.candidate.version, CANDIDATE.version, `${spec.tier}: candidate version mismatch`)
  assert.equal(report.candidate.commit_sha, CANDIDATE.commit, `${spec.tier}: candidate commit mismatch`)
  assert.match(report.candidate.digest, SHA256, `${spec.tier}: candidate digest is not sha256`)
  assert.equal(report.candidate.lock_digest, EXPECTED_CANDIDATE_LOCK_DIGEST, `${spec.tier}: candidate lock digest mismatch`)
  assert.equal(report.execution.mode, 'ci', `${spec.tier}: execution mode is not ci`)
  assert.equal(report.execution.run_id, String(spec.runId), `${spec.tier}: execution run id mismatch`)
  assert.equal(report.execution.run_attempt, spec.attempt, `${spec.tier}: execution run attempt mismatch`)
  assert.equal(report.execution.verifier_sha, spec.verifierSha, `${spec.tier}: execution verifier SHA mismatch`)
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

function verifyCandidateIdentity() {
  const digest = `sha256:${createHash('sha256').update(JSON.stringify({
    repository: CANDIDATE.repository,
    tag: CANDIDATE.tag,
    version: CANDIDATE.version,
    commit_sha: CANDIDATE.commit,
  })).digest('hex')}`
  const pull = ghJson(`repos/${DELTA}/pulls/${TARGET.pr}`)
  assert.equal(pull.state, 'closed', 'candidate PR is not closed as merged')
  assert.equal(pull.merged, true, 'candidate PR was not merged')
  assert.equal(pull.head?.sha, TARGET.head, 'candidate PR head changed')
  assert.equal(pull.base?.sha, TARGET.base, 'candidate PR base changed')
  return digest
}

function main() {
  const expectedCandidateDigest = verifyCandidateIdentity()
  for (const spec of VALIDATION_RUNS) {
    verifyRun(spec)
    const report = downloadValidationReport(spec)
    verifyReport(report, spec)
    assert.equal(report.candidate.digest, expectedCandidateDigest, `${spec.tier}: candidate digest mismatch`)
    console.log(`dsh-upstream-integration-audit: PASS ${spec.tier} run=${spec.runId} attempt=${spec.attempt} checks=${report.checks.length}/${report.checks.length}`)
  }
  for (const spec of CONSUMPTION_RUNS) {
    verifyConsumption(spec)
    console.log(`dsh-upstream-integration-audit: PASS Action Worker run=${spec.runId} markers=${spec.markers.length}`)
  }
  console.log('dsh-upstream-integration-audit: identity, L1-L3 trusted reports, and Action Worker consumption verified')
}

main()
