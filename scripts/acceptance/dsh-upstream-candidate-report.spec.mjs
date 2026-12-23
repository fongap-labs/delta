import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  assertCandidateIdentity,
  assertCandidateLock,
  deriveOverallStatus,
} from './dsh-upstream-candidate-report.mjs'

const reviewed = { tag: 'dsh-v0.3.0-rc.4', commit: 'a'.repeat(40) }

test('candidate tag must resolve to the supplied immutable commit', () => {
  assert.doesNotThrow(() => assertCandidateIdentity(reviewed.tag, reviewed.commit, reviewed.commit, reviewed))
  assert.throws(() => assertCandidateIdentity('candidate', 'a'.repeat(40), 'b'.repeat(40)), /expected/u)
  assert.throws(() => assertCandidateIdentity(reviewed.tag, 'b'.repeat(40), 'b'.repeat(40), reviewed), /moved from reviewed commit/u)
  assert.throws(() => assertCandidateIdentity('bad..tag', 'a'.repeat(40), 'a'.repeat(40)), /invalid/u)
})

test('candidate lock must pin the same DSH version and immutable commit', () => {
  const sha = 'b'.repeat(40)
  const lock = {
    schema_version: 1,
    engine: {
      repository: 'https://github.com/deepseek-ai/deepseek-harness',
      version: '0.3.0-rc.4',
      commit: sha,
    },
    source: { mode: 'fixed-commit' },
  }
  assert.doesNotThrow(() => assertCandidateLock(lock, '0.3.0-rc.4', sha))
  assert.throws(() => assertCandidateLock(lock, '0.3.0-rc.3', sha), /candidate engine lock/u)
  assert.throws(() => assertCandidateLock(lock, '0.3.0-rc.4', 'c'.repeat(40)), /candidate engine lock/u)
})

test('only clean checks derive PASS; blocked and review states stay blocking', () => {
  assert.equal(deriveOverallStatus([{ status: 'PASS' }, { status: 'PASS' }]), 'PASS')
  assert.equal(deriveOverallStatus([{ status: 'PASS' }, { status: 'BLOCKED' }]), 'BLOCKED')
  assert.equal(deriveOverallStatus([{ status: 'BLOCKED' }, { status: 'REVIEW_REQUIRED' }]), 'REVIEW_REQUIRED')
  assert.equal(deriveOverallStatus([{ status: 'REVIEW_REQUIRED' }, { status: 'FAIL' }]), 'FAIL')
})

test('candidate validation runs the trusted custom workflow without candidate-write permissions', () => {
  const workflow = readFileSync('.github/workflows/dsh-upstream-validation.yml', 'utf8')
  assert.match(workflow, /^on:\n  workflow_dispatch:/mu)
  assert.match(workflow, /^run-name: "DSH \$\{\{ inputs\.candidate_version \}\} \$\{\{ inputs\.tier \}\} PR #\$\{\{ inputs\.target_pr_number \}\} base-\$\{\{ inputs\.target_base_sha \}\} head-\$\{\{ inputs\.target_head_sha \}\}"$/mu)
  assert.match(workflow, /permissions:\n  contents: read/u)
  assert.match(workflow, /ref: \$\{\{ github\.workflow_sha \}\}\n          fetch-depth: 0\n          persist-credentials: false/u)
  assert.match(workflow, /if: always\(\)[\s\S]*actions\/upload-artifact@/u)
  assert.doesNotMatch(workflow, /pull_request_target|pull_request:/u)
  assert.doesNotMatch(workflow, /secrets\./u)
})
