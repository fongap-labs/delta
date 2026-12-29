import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CONTRACT_VERSION, ProductCore, createProductEvent, validateProductEvent,
} from '../src/index.mjs'
import { FakeProductKernel } from './fixtures/fake-engine.mjs'

const base = () => ({
  sessionId: 'session-a', eventId: 'event-1', seq: 1, occurredAt: new Date(1_700_000_000_000).toISOString(),
})

test('shared Web/ACP event contract validates envelopes and known payloads fail closed', () => {
  const valid = createProductEvent({ ...base(), type: 'run.state', runId: 'run-1', payload: { runId: 'run-1', state: 'idle' } })
  assert.equal(valid.contractVersion, CONTRACT_VERSION)
  assert.equal(Object.isFrozen(valid), true)
  assert.equal(validateProductEvent(createProductEvent({
    ...base(), eventId: 'event-2', type: 'tool.finish',
    payload: { toolCallId: 'call-1', status: 'completed', result: { content: [] } },
  })).type, 'tool.finish')
  assert.equal(validateProductEvent({ ...valid, type: 'future.optional', payload: {} }).type, 'future.optional')
  assert.throws(() => validateProductEvent({ ...valid, contractVersion: '9.0.0' }), /Malformed product event/)
  assert.throws(() => validateProductEvent({ ...valid, occurredAt: 'not-a-date' }), /Malformed product event/)
  assert.throws(() => validateProductEvent({ ...valid, payload: {} }), /run.state/)
  assert.throws(() => validateProductEvent({ ...valid, payload: { runId: 'run-1', state: 'unknown-terminal' } }), /run.state/)
  assert.throws(() => validateProductEvent({ ...valid, type: 'tool.finish', payload: { status: 'completed' } }), /tool.finish/)
  assert.throws(() => validateProductEvent({ ...valid, type: 'error', payload: { code: 'x', message: 'failed' } }), /error/)
  assert.throws(() => validateProductEvent({ ...valid, type: 'config.changed', payload: {} }), /config.changed/)
  assert.equal(validateProductEvent(createProductEvent({
    ...base(), eventId: 'event-config', type: 'config.changed',
    payload: { configOptions: [{ id: 'model', currentValue: 'fixture-a' }] },
  })).payload.configOptions[0].currentValue, 'fixture-a')
  assert.throws(() => validateProductEvent({ ...valid, type: 'approval.request', payload: { requestId: 'r' } }), /approval.request/)
})

test('ProductCore rejects malformed shared events before state mutation or subscriber delivery', async t => {
  const kernel = new FakeProductKernel()
  const core = new ProductCore({ adapter: kernel })
  t.after(() => core.stop())
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'events-create' })
  let delivered = 0
  core.subscribe(sessionId, 0, () => { delivered++ })
  assert.throws(() => kernel.emitRaw({
    contractVersion: CONTRACT_VERSION, sessionId, eventId: 'bad', seq: 1, type: 'tool.finish',
    payload: { toolCallId: 'missing-status' }, occurredAt: new Date().toISOString(),
  }), /Malformed product event payload/)
  assert.equal(delivered, 0)
  assert.deepEqual(core.historyPage(sessionId, 0, 10), [])
})
