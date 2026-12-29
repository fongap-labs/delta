import assert from 'node:assert/strict'
import test from 'node:test'
import { validateProductEvent } from '../../delta-core/src/index.mjs'
import { mapPersistedHistory } from '../src/history.mjs'
import { projectWebHistoryPage } from '../src/web-events.mjs'

test('native Web projection and persisted ACP projection share identical product events', () => {
  const records = [
    { type: 'user/message', seq: 8, time: 1000, data: { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'same input' }] } },
    { type: 'turn/start', seq: 9, time: 1001, data: { turn: 1 } },
    { type: 'tool/call', seq: 10, time: 1002, data: { callId: 'call-1', name: 'write', arguments: '{"file_path":"a.txt"}' } },
    { type: 'tool/result', seq: 11, time: 1003, data: { message: { toolCallId: 'call-1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'assistant/message', seq: 12, time: 1004, data: { message: { id: 'a1', content: [{ type: 'text', text: 'same reply' }] } } },
    { type: 'turn/end', seq: 13, time: 1005, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const request = { address: { kind: 'session', sessionId: 'parity-session' } }
  const web = projectWebHistoryPage(request, {
    cursor: 13,
    hasMore: false,
    records: records.map(event => ({ type: 'event', event })),
  })
  const persisted = mapPersistedHistory('parity-session', records)
  assert.deepEqual(web.events, persisted)
  assert.equal(web.events.every(event => validateProductEvent(event) === event), true)
  assert.deepEqual(web.events.map(event => event.type), [
    'message.commit', 'run.state', 'tool.request', 'tool.finish', 'message.commit', 'run.state',
  ])
})
