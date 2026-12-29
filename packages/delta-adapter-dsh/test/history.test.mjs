import assert from 'node:assert/strict'
import test from 'node:test'
import { mapPersistedHistory } from '../src/history.mjs'

test('persisted DSH records map to a dense non-actionable product history', () => {
  const events = mapPersistedHistory('session-a', [
    { type: 'user/message', seq: 8, time: 1000, data: { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'build' }] } },
    { type: 'user/message', seq: 9, time: 1001, data: { source: { kind: 'system' }, content: [{ type: 'text', text: 'private reminder' }] } },
    { type: 'approval/asked', seq: 10, time: 1002, data: { id: 'approval-secret' } },
    { type: 'turn/start', seq: 11, time: 1003, data: { turn: 1 } },
    { type: 'assistant/message', seq: 12, time: 1004, data: { message: { content: [{ type: 'tool-call', arguments: '{}', name: 'write' }] } } },
    { type: 'tool/call', seq: 13, time: 1005, data: { callId: 'call-1', name: 'write', arguments: '{"file_path":"a.txt"}' } },
    { type: 'tool/result', seq: 14, time: 1006, data: { message: { toolCallId: 'call-1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'assistant/message', seq: 15, time: 1007, data: { message: { id: 'a1', content: [{ type: 'text', text: 'done' }] } } },
    { type: 'turn/end', seq: 16, time: 1008, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 17, time: 1009, data: { title: 'private title' } },
  ])
  assert.deepEqual(events.map(event => event.type), [
    'message.commit', 'run.state', 'tool.request', 'tool.finish', 'message.commit', 'run.state',
  ])
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3, 4, 5, 6])
  assert.equal(events.every(event => event.sessionId === 'session-a'), true)
  assert.equal(events[0].payload.role, 'user')
  assert.equal(events[0].payload.content[0].text, 'build')
  assert.equal(events[2].payload.arguments.file_path, 'a.txt')
  assert.equal(typeof events[2].payload.operationHash, 'string')
  assert.equal(events[5].payload.state, 'idle')
  assert.equal(JSON.stringify(events).includes('approval-secret'), false)
  assert.equal(JSON.stringify(events).includes('private reminder'), false)
  assert.equal(JSON.stringify(events).includes('private title'), false)
  assert.throws(() => mapPersistedHistory('session-a', [{ type: 'bad', seq: -1 }]), /Malformed persisted/)
})
