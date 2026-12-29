import assert from 'node:assert/strict'
import test from 'node:test'
import { ProductCore } from '../../delta-core/src/index.mjs'
import { DshAcpAdapter } from '../src/index.mjs'

function persistedClient(historyEvents) {
  const state = { resumes: 0 }
  return {
    state,
    client: {
      initialize: async () => ({ agentCapabilities: { sessionCapabilities: { list: {} } } }),
      start: () => {},
      close: async () => ({ code: 0, signal: null }),
      request: async (method, params) => {
        if (method === 'delta/session/history') {
          if (params.sessionId === '__delta_capability_probe__') throw Object.assign(new Error('unknown session'), { code: -32602 })
          return {
            sessionId: params.sessionId,
            header: { id: params.sessionId, cwd: 'ws', createdAt: 1 },
            events: historyEvents,
            nextSeq: null,
          }
        }
        if (method === 'session/list') return { sessions: [{ sessionId: 'persisted', cwd: 'ws' }] }
        if (method === 'session/resume') { state.resumes++; return {} }
        throw Object.assign(new Error(`missing ${method}`), { code: -32601 })
      },
    },
  }
}

test('read-only persisted sessions stay inactive until resume succeeds', async t => {
  const { client, state } = persistedClient([
    { type: 'user/message', seq: 0, time: 1, data: { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] } },
  ])
  const core = new ProductCore({ adapter: new DshAcpAdapter({ clientFactory: () => client }) })
  t.after(() => core.stop())
  await core.start()
  const snapshot = await core.getSession('persisted', 0)
  assert.equal(snapshot.events.length, 1)
  const listed = await core.listSessions()
  assert.equal(listed.sessions.find(item => item.sessionId === 'persisted').active, false)
  await assert.rejects(core.submitPrompt({ sessionId: 'persisted', requestId: 'inactive', prompt: 'go' }), /resume before prompting/)
  await assert.rejects(
    core.getConfigOptions({ sessionId: 'persisted' }),
    /resume before reading config/,
  )
  await assert.rejects(
    core.setConfigOption({ sessionId: 'persisted', configId: 'model', value: 'x' }),
    /resume before updating config/,
  )
  assert.equal(state.resumes, 0)
  await core.resumeSession({ sessionId: 'persisted', cwd: 'ws' })
  assert.equal(state.resumes, 1)
  assert.deepEqual(await core.getConfigOptions({ sessionId: 'persisted' }), { sessionId: 'persisted', configOptions: [] })
  assert.equal((await core.listSessions()).sessions.find(item => item.sessionId === 'persisted').active, true)
})

test('oversized persisted history rejects resume before activating the ACP session', async t => {
  const large = Array.from({ length: 10001 }, (_, seq) => ({
    type: 'session/title', seq, time: seq, data: { title: `entry-${seq}` },
  }))
  const { client, state } = persistedClient(large)
  const core = new ProductCore({ adapter: new DshAcpAdapter({ clientFactory: () => client }) })
  t.after(() => core.stop())
  await core.start()
  await assert.rejects(core.resumeSession({ sessionId: 'large', cwd: 'ws' }), /projection limit/)
  assert.equal(state.resumes, 0)
})

test('Web persisted-history reads preserve complete event fields in one bounded ACP snapshot', async t => {
  const source = Array.from({ length: 1001 }, (_, seq) => ({
    type: seq === 0 ? 'user/message' : 'session/title',
    seq,
    time: seq + 10,
    data: { seq },
    ...(seq === 0 ? { surfaceOp: 'append', sourceEventSeqs: [0] } : {}),
  }))
  const requests = []
  let webOverflow = false
  const client = {
    initialize: async () => ({ agentCapabilities: {} }),
    start: () => {},
    close: async () => ({ code: 0, signal: null }),
    request: async (method, params) => {
      if (method !== 'delta/session/history') throw new Error(`Unexpected request: ${method}`)
      requests.push(params)
      if (params.sessionId === '__delta_capability_probe__') {
        throw Object.assign(new Error('unknown session'), { code: -32602 })
      }
      return {
        sessionId: params.sessionId,
        webEvents: params.webHistory === true ? source : undefined,
        webCursor: source.at(-1)?.seq ?? -1,
        webOverflow: params.webHistory === true ? webOverflow : undefined,
        events: [],
        nextSeq: null,
      }
    },
  }
  const adapter = new DshAcpAdapter({ clientFactory: () => client })
  t.after(() => adapter.stop())
  await adapter.initialize()
  const history = await adapter.readWebHistory('web-session')
  assert.deepEqual(history, { events: source, cursor: 1000 })
  assert.deepEqual(requests.slice(1).map(request => [request.afterSeq, request.limit, request.webHistory]), [[0, 1000, true]])
  webOverflow = true
  await assert.rejects(adapter.readWebHistory('web-session'), /exceeds the local page limit/)
  await assert.rejects(adapter.readWebHistory('web-session', { signal: AbortSignal.abort() }), { name: 'AbortError' })
})
