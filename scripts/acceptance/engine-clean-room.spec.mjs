import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withTransientDeployRetry } from './engine-clean-room.mjs'

test('clean-room deploy retries transient Windows symlink races and fails closed otherwise', () => {
  let calls = 0
  const recovered = withTransientDeployRetry(() => {
    calls += 1
    if (calls < 3) throw new Error('EPERM: operation not permitted, unlink symlink')
    return 'ready'
  })
  assert.equal(recovered, 'ready')
  assert.equal(calls, 3)

  calls = 0
  assert.throws(() => withTransientDeployRetry(() => {
    calls += 1
    throw new Error('MODULE_NOT_FOUND')
  }), /MODULE_NOT_FOUND/u)
  assert.equal(calls, 1)

  calls = 0
  assert.throws(() => withTransientDeployRetry(() => {
    calls += 1
    throw new Error('EBUSY: resource busy or locked, symlink')
  }, 2), /EBUSY/u)
  assert.equal(calls, 2)
})
