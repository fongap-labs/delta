import assert from 'node:assert/strict'
import test from 'node:test'
import { CapabilityError, ProductCore } from '../../delta-core/src/index.mjs'
import { DshAcpAdapter, buildCapabilities } from '../src/index.mjs'

test('ACP capability gaps are explicit and fail closed before kernel execution', async t => {
  const capabilities = Object.fromEntries(buildCapabilities({
    agentCapabilities: { sessionCapabilities: { list: {} }, mcpCapabilities: { http: false } },
  }).map(item => [item.id, item]))
  assert.equal(capabilities['session.liveDelta'].status, 'temporarily-unavailable')
  assert.match(capabilities['session.liveDelta'].reason, /committed semantic updates/)
  assert.equal(capabilities['tool.queueSteer'].status, 'unsupported')
  assert.equal(capabilities['session.queue'].status, 'supported')
  assert.equal(capabilities['session.queue'].limits.persistence, false)
  assert.equal(capabilities['session.steer'].status, 'unsupported')
  assert.equal(capabilities['approval.revoke'].status, 'unsupported')
  assert.equal(capabilities['approval.resolve'].limits.revocation, false)
  assert.equal(capabilities['session.history'].limits.persistedReplay, false)
  assert.equal(capabilities['workspace.terminal'].status, 'unsupported')
  assert.equal(capabilities['client.fs'].status, 'unsupported')

  let queued = 0
  const client = {
    initialize: async () => ({ agentCapabilities: { sessionCapabilities: { list: {} } } }),
    newSession: async () => ({ sessionId: 'gap-session' }),
    request: async () => { throw Object.assign(new Error('method missing'), { code: -32601 }) },
    start: () => {},
    prompt: async () => { queued++; return { stopReason: 'end_turn' } },
    close: async () => ({ code: 0, signal: null }),
  }
  const adapter = new DshAcpAdapter({ clientFactory: () => client })
  adapter.queuePrompt = async () => { queued++ }
  adapter.steerPrompt = async () => { queued++ }
  adapter.openRawDelta = () => { queued++; return (async function* () {})() }
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'gap-create', cwd: 'workspace' })
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'gap-steer', prompt: 'later', mode: 'steer' }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'session.steer',
  )
  await assert.rejects(core.revokeGrant('grant:never-issued'),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'approval.revoke')
  assert.throws(
    () => core.openRawDelta({ sessionId }),
    error => error instanceof CapabilityError && error.status === 'temporarily-unavailable' && error.capability === 'session.liveDelta',
  )
  assert.equal(queued, 0)
  assert.equal(core.security.verifyGrant({ grantId: 'grant:never-issued', requestId: 'none', runId: 'none', operationHash: 'none' }), false)
})
