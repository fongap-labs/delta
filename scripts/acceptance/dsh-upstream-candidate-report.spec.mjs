import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertCandidateIdentity, deriveOverallStatus } from './dsh-upstream-candidate-report.mjs'

const reviewed = { tag: 'dsh-v0.3.0-rc.4', commit: 'a'.repeat(40) }

test('candidate tag must resolve to the supplied immutable commit', () => {
  assert.doesNotThrow(() => assertCandidateIdentity(reviewed.tag, reviewed.commit, reviewed.commit, reviewed))
  assert.throws(() => assertCandidateIdentity('candidate', 'a'.repeat(40), 'b'.repeat(40)), /expected/u)
  assert.throws(() => assertCandidateIdentity(reviewed.tag, 'b'.repeat(40), 'b'.repeat(40), reviewed), /moved from reviewed commit/u)
  assert.throws(() => assertCandidateIdentity('bad..tag', 'a'.repeat(40), 'a'.repeat(40)), /invalid/u)
})

test('only clean checks derive PASS; blocked and review states stay blocking', () => {
  assert.equal(deriveOverallStatus([{ status: 'PASS' }, { status: 'PASS' }]), 'PASS')
  assert.equal(deriveOverallStatus([{ status: 'PASS' }, { status: 'BLOCKED' }]), 'BLOCKED')
  assert.equal(deriveOverallStatus([{ status: 'BLOCKED' }, { status: 'REVIEW_REQUIRED' }]), 'REVIEW_REQUIRED')
  assert.equal(deriveOverallStatus([{ status: 'REVIEW_REQUIRED' }, { status: 'FAIL' }]), 'FAIL')
})
