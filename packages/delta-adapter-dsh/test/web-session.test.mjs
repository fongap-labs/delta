import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bindSessionOperations, WEB_SESSION_METHODS } from '../../delta-core/src/session-operations.mjs'
import { bindWebSession } from '../src/web-session.mjs'
import { createDshWebProductRuntime } from '../src/web-product-runtime.mjs'

const root = process.env.DELTA_DSH_CANDIDATE_ROOT
test('the shipped Remote accepts a replacement backend while retaining access checks and aborts', {
  skip: root ? false : 'Set DELTA_DSH_CANDIDATE_ROOT to the prepared runtime package',
}, async () => {
  const entry = resolve(root, '../node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js')
  const { SessionController } = await import(pathToFileURL(entry))
  const remote = SessionController.prototype
  const rows = [{ sessionId: 'visible' }, { sessionId: 'private' }]
  const allowed = ({ kind, id }) => kind === 'session' && id === 'visible'
  const { signal } = new AbortController()
  for (const backend of ['first', 'second']) {
    const host = {
      ctx: { remoteAccess: { allows: allowed } },
      sessionOperations: {
        createSession: () => ({ sessionId: backend }),
        listSessions: input => { assert.equal(input, signal); return rows },
        async *searchSessions() { yield { type: 'matches', items: rows }; yield { type: 'done' } },
        async *control() {
          yield { type: 'baseline', value: { projections: { visible: 1, private: 2 } } }
          yield { type: 'projection', sessionId: 'private' }
        },
        submitPrompt: () => assert.fail('Aborted prompts must not reach a backend'),
        cancel: request => request.sessionId,
        selectModel(request) {
          if (request.model === 'missing') throw Object.assign(new Error('Unavailable'), { code: 'session/model-unavailable' })
          return { selected: { provider: request.provider, model: request.model } }
        },
        historyPage: (request, input) => { assert.equal(input, signal); return { records: [], cursor: 0, hasMore: false } },
        async *follow(request, input) {
          assert.equal(input, signal)
          yield { sessionId: request.sessionId, backend }
        },
      },
    }
    assert.deepEqual(await remote.create.call(host, {}), { sessionId: backend })
    assert.deepEqual(await remote.list.call(host, {}, signal), { items: [rows[0]] })
    const search = await Array.fromAsync(remote.searchStream.call(host, {}, signal))
    assert.deepEqual(search, [{ type: 'matches', items: [rows[0]] }, { type: 'done' }])
    const control = await Array.fromAsync(remote.control.call(host, signal))
    assert.deepEqual(control, [{ type: 'baseline', value: { projections: { visible: 1 } } }])
    const request = { sessionId: 'visible' }
    assert.deepEqual(await Array.fromAsync(remote.follow.call(host, request, signal)), [{ ...request, backend }])
    assert.equal(await remote.cancel.call(host, request), request.sessionId)
    const selection = { provider: 'delta-local', model: 'delta-alternate' }
    assert.deepEqual(await remote.selectModel.call(host, { ...request, ...selection }), { selected: selection })
    await assert.rejects(async () => remote.selectModel.call(host, { ...request, ...selection, model: 'missing' }),
      { code: 'session/model-unavailable' })
    await assert.rejects(remote.prompt.call(host, request, AbortSignal.abort()), { name: 'AbortError' })
    assert.deepEqual(await remote.events.call(host, { address: { kind: 'session', sessionId: 'visible' } }, signal), {
      records: [], cursor: 0, hasMore: false,
    })
    host.sessionOperations.historyPage = () => {
      const error = new Error('history read aborted')
      error.name = 'AbortError'
      throw error
    }
    await assert.rejects(
      async () => remote.events.call(host, { address: { kind: 'session', sessionId: 'visible' } }, signal),
      { name: 'AbortError' },
    )
  }
})

test('native session operations preserve caller scope, cancellation and stream lifetime', async () => {
  const request = { sessionId: 'local', requestId: 'a', content: [{ text: 'hello' }] }
  const source = { principal: { id: 'user' } }
  const abort = new AbortController()
  let released = false
  const commands = {
    prompt(input, origin) {
      assert.equal(this, commands)
      assert.equal(input, request)
      assert.equal(origin, source)
      return { accepted: true }
    },
    cancel(input) { return input.sessionId },
  }
  const webController = {
    async *follow(input, signal) {
      assert.equal(input, request)
      try {
        yield { seq: 1 }
        signal.throwIfAborted()
      } finally { released = true }
    },
  }
  const operations = bindWebSession({ commands, webController })
  assert.ok(Object.isFrozen(operations))
  assert.equal(operations.constructor, undefined)
  assert.equal(operations.forkSessionInternal, undefined)
  assert.equal(operations.submitPrompt(request, source).accepted, true)
  assert.equal(operations.cancel(request), 'local')
  const stream = operations.follow(request, abort.signal)
  assert.deepEqual((await stream.next()).value, { seq: 1 })
  abort.abort()
  await assert.rejects(stream.next(), { name: 'AbortError' })
  assert.equal(released, true)
  assert.throws(() => bindSessionOperations({}), /Missing session operation/)
})

test('native session controller uses injected product operations without reading DSH controllers', () => {
  const calls = []
  const productSessionOperations = Object.fromEntries(WEB_SESSION_METHODS.map(name => [
    name,
    function (...args) {
      calls.push({ name, receiver: this, args })
      return name
    },
  ]))
  const controller = { ctx: { get: name => name === 'deltaProductSessionOperations' ? productSessionOperations : undefined } }
  for (const property of ['commands', 'listState', 'historyController', 'stateController', 'webController', 'controlState']) {
    Object.defineProperty(controller, property, {
      get() { throw new Error(`Read DSH controller while product operations were injected: ${property}`) },
    })
  }

  const operations = bindWebSession(controller)
  assert.deepEqual(Object.keys(operations), WEB_SESSION_METHODS)
  for (const name of WEB_SESSION_METHODS) assert.equal(operations[name](name), name)
  assert.equal(calls.length, WEB_SESSION_METHODS.length)
  assert.ok(calls.every(call => call.receiver === productSessionOperations && call.args.length === 1))
  assert.equal(operations.projectHistoryPage, undefined)
  assert.throws(
    () => bindWebSession({ ctx: { get: () => ({}) } }),
    /Missing session operation: listSessions/,
  )
  for (const emptyOperations of [undefined, null]) {
    const controllerWithoutNativeFallback = {
      get commands() { throw new Error('Unexpected native fallback') },
    }
    assert.throws(
      () => bindWebSession(controllerWithoutNativeFallback, emptyOperations),
      /ProductCore session operations are required/,
    )
  }
})

test('DSH Web product runtime routes all native operations through ProductCore and preserves history projection', async () => {
  const calls = []
  const controller = Object.fromEntries([
    ['commands', {
      create(request) { calls.push(['createSession', request]); return { sessionId: 'created' } },
      prompt(request, source) { calls.push(['submitPrompt', request, source]); return { accepted: true } },
      cancel(request) { calls.push(['cancel', request]); return { cancelled: true } },
      selectModel(request) { calls.push(['selectModel', request]); return { selected: true } },
      rename(request) { calls.push(['renameSession', request]); return { renamed: true } },
      fork(request) { calls.push(['forkSession', request]); return { sessionId: 'forked' } },
      attachment(request) { calls.push(['getAttachment', request]); return { data: 'attachment' } },
      updateQueue(request) { calls.push(['updateQueue', request]); return { updated: true } },
      resumeQueue(request) { calls.push(['resumeQueue', request]); return { resumed: true } },
    }],
    ['listState', {
      list(signal) { calls.push(['listSessions', signal]); return [{ sessionId: 'native' }] },
      searchStream(request, signal) {
        calls.push(['searchSessions', request, signal])
        return (async function* () { yield { type: 'done' } })()
      },
    }],
    ['historyController', {
      events(request, signal) {
        calls.push(['historyPage', request, signal])
        return Promise.resolve({
          cursor: 1,
          hasMore: false,
          records: [{
            type: 'event',
            event: {
              type: 'user/message',
              seq: 1,
              time: 1000,
              data: { id: 'user-1', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] },
            },
          }],
        })
      },
      observeEvent(request, signal) { calls.push(['observeEvent', request, signal]); return 'event-stream' },
      observeProjections(request, signal) { calls.push(['observeProjections', request, signal]); return 'projection-stream' },
      projections(request, signal) { calls.push(['projections', request, signal]); return { sessionStats: {} } },
    }],
    ['stateController', {
      state(request, signal) { calls.push(['getSession', request, signal]); return { state: 'idle' } },
      observeState(request, signal) { calls.push(['observeState', request, signal]); return 'state-stream' },
      wait(request, signal) { calls.push(['wait', request, signal]); return { done: true } },
    }],
    ['webController', {
      follow(request, signal) { calls.push(['follow', request, signal]); return 'follow-stream' },
    }],
    ['controlState', {
      control(signal) { calls.push(['control', signal]); return 'control-stream' },
    }],
  ])
  const runtime = await createDshWebProductRuntime(controller)
  try {
    const operations = bindWebSession({ ctx: {} }, runtime.operations)
    assert.deepEqual(await operations.listSessions('signal'), [{ sessionId: 'native' }])
    const request = { address: { kind: 'session', sessionId: 'native' } }
    const projected = await operations.projectHistoryPage(request, 'signal')
    assert.deepEqual(projected.events.map(event => event.type), ['message.commit'])
    assert.equal(calls.some(([method]) => method === 'historyPage'), true)
    for (const method of WEB_SESSION_METHODS) {
      if (method === 'listSessions' || method === 'historyPage') continue
      await operations[method]({ sessionId: 'native' }, 'signal')
    }
    assert.equal(new Set(calls.map(([method]) => method)).size, WEB_SESSION_METHODS.length)
  } finally {
    await runtime.stop()
  }
})

test('native Web history projects into validated shared product events and rejects malformed frames', async () => {
  const controller = new AbortController()
  const signal = controller.signal
  const nativePage = {
    cursor: 10,
    hasMore: false,
    records: [
      { type: 'event', event: { type: 'user/message', seq: 8, time: 1000, data: { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello web' }] } } },
      { type: 'event', event: { type: 'approval/asked', seq: 9, time: 1001, data: { id: 'private-approval' } } },
      { type: 'event', event: { type: 'assistant/message', seq: 10, time: 1002, data: { message: { id: 'a1', content: [{ type: 'text', text: 'web reply' }] } } } },
    ],
  }
  let page = nativePage
  const operations = bindWebSession({
    commands: {}, listState: {}, stateController: {}, webController: {}, controlState: {},
    historyController: {
      events: async (request, input) => {
        assert.equal(request.address.sessionId, 'web-session')
        assert.equal(input, signal)
        if (input.aborted) {
          const error = new Error('native history aborted')
          error.name = 'AbortError'
          throw error
        }
        return page
      },
    },
  })
  const projected = await operations.projectHistoryPage({ sessionId: 'web-session', address: { kind: 'session', sessionId: 'web-session' } }, signal)
  assert.equal(projected.sessionId, 'web-session')
  assert.deepEqual(projected.events.map(event => [event.type, event.seq]), [['message.commit', 1], ['message.commit', 2]])
  assert.equal(projected.events[0].payload.content[0].text, 'hello web')
  assert.equal(projected.events.every(event => event.contractVersion === '0.1.0'), true)
  assert.equal(JSON.stringify(projected).includes('private-approval'), false)
  assert.equal((await operations.historyPage({ sessionId: 'web-session', address: { kind: 'session', sessionId: 'web-session' } }, signal)).records.length, 3)

  const request = { address: { kind: 'session', sessionId: 'web-session' } }
  await assert.rejects(
    operations.projectHistoryPage({ address: { kind: 'subagent', parentSessionId: 'p', childSessionId: 'c', mode: 'one-shot' } }, signal),
    /ordinary session addresses/,
  )
  page = { ...nativePage, records: [{ type: 'assistant-stream' }] }
  await assert.rejects(operations.projectHistoryPage(request, signal), /Malformed native Web history record/)
  page = { ...nativePage, records: [nativePage.records[2], nativePage.records[0]] }
  await assert.rejects(operations.projectHistoryPage(request, signal), /strictly increasing/)
  page = { ...nativePage, records: [nativePage.records[0], nativePage.records[0]] }
  await assert.rejects(operations.projectHistoryPage(request, signal), /strictly increasing/)
  page = { records: 'bad' }
  await assert.rejects(operations.projectHistoryPage(request, signal), /Malformed native Web history page/)
  page = { ...nativePage, cursor: 'invalid' }
  await assert.rejects(operations.projectHistoryPage(request, signal), /Malformed native Web history page/)
  page = { ...nativePage, cursor: -1 }
  await assert.rejects(operations.projectHistoryPage(request, signal), /Malformed native Web history page/)
  controller.abort()
  await assert.rejects(operations.projectHistoryPage(request, signal), { name: 'AbortError' })
})
