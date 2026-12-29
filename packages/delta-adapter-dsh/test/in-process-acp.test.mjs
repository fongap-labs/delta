import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { ProductCore } from '../../delta-core/src/index.mjs'
import { DshAcpAdapter } from '../src/index.mjs'
import { createAcpStreamPair, createInProcessAcpClientFactory } from '../src/in-process-acp-client.mjs'

const runtimeRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
const skip = runtimeRoot
  ? false
  : 'DELTA_DSH_CANDIDATE_ROOT must point to a verified DSH candidate package root'

async function rejectsWithin(promise, label, pattern) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 500)
  })
  try {
    await assert.rejects(Promise.race([promise, timeout]), pattern)
  } finally {
    clearTimeout(timer)
  }
}

async function resolvesWithin(promise, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 500)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function waitFor(events, predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const match = events.find(predicate)
    if (match) return match
    await new Promise(resolveTick => setTimeout(resolveTick, 10))
  }
  throw new Error('Expected in-process ACP event did not arrive')
}

test('in-process stream close terminates blocked writes and reads in both directions', async () => {
  const [client, agent] = createAcpStreamPair({ maxQueuedMessages: 1 })
  const clientWriter = client.writable.getWriter()
  const agentWriter = agent.writable.getWriter()
  await clientWriter.write('client-queued')
  await agentWriter.write('agent-queued')
  const blockedClientWrite = clientWriter.write('client-blocked')
  const blockedAgentWrite = agentWriter.write('agent-blocked')
  await Promise.resolve()

  client.close()
  client.close()
  client.close(new Error('repeated close'))

  await rejectsWithin(blockedClientWrite, 'blocked client write', /ACP stream closed/)
  await rejectsWithin(blockedAgentWrite, 'blocked agent write', /ACP stream closed/)
  await rejectsWithin(client.readable.getReader().read(), 'client read after close', /ACP stream closed/)
  await rejectsWithin(agent.readable.getReader().read(), 'agent read after close', /ACP stream closed/)

  await rejectsWithin(clientWriter.write('late'), 'client write after close', /ACP stream closed/)
  await rejectsWithin(agentWriter.write('late'), 'agent write after close', /ACP stream closed/)
  await rejectsWithin(clientWriter.closed, 'client writer close after close', /ACP stream closed/)
  await rejectsWithin(agentWriter.closed, 'agent writer close after close', /ACP stream closed/)

  assert.throws(() => createAcpStreamPair({ maxQueuedMessages: 0 }), RangeError)
})

test('connection close overrides a graceful close that still has unconsumed messages', async () => {
  const [client, agent] = createAcpStreamPair({ maxQueuedMessages: 1 })
  const writer = client.writable.getWriter()
  await writer.write('still queued')
  await writer.close()
  client.close()

  const reader = agent.readable.getReader()
  await rejectsWithin(reader.closed, 'reader closed after overriding connection close', /ACP stream closed/)
  await rejectsWithin(reader.read(), 'read after overriding connection close', /ACP stream closed/)
  await resolvesWithin(writer.closed, 'writer closed after graceful close')
})

test('writer abort terminates blocked writes and readers without a reader consuming', async () => {
  const [client, agent] = createAcpStreamPair({ maxQueuedMessages: 1 })
  const writer = client.writable.getWriter()
  await writer.write('first')
  const blockedWrite = writer.write('blocked')
  await Promise.resolve()
  const writerClosed = writer.closed
  const reader = agent.readable.getReader()
  const readerClosed = reader.closed

  await resolvesWithin(writer.abort(new Error('writer cancelled')), 'writer abort')
  await rejectsWithin(blockedWrite, 'blocked write after writer abort', /writer cancelled/)
  await rejectsWithin(writerClosed, 'writer closed after writer abort', /writer cancelled/)
  await rejectsWithin(readerClosed, 'reader closed after writer abort', /writer cancelled/)
  await rejectsWithin(reader.read(), 'read after writer abort', /writer cancelled/)
})

test('released writer closed settles and direct writable close rejects while locked', async () => {
  const [client] = createAcpStreamPair()
  const writer = client.writable.getWriter()
  const closed = writer.closed
  writer.releaseLock()
  await rejectsWithin(closed, 'released writer closed', /Writer has been released/)
  await rejectsWithin(writer.write('late'), 'write after release', /Writer has been released/)
  client.close()

  const [lockedClient, lockedAgent] = createAcpStreamPair({ maxQueuedMessages: 1 })
  const lockedWriter = lockedClient.writable.getWriter()
  await lockedWriter.write('first')
  const blockedWrite = lockedWriter.write('blocked')
  await Promise.resolve()
  await rejectsWithin(lockedClient.writable.close(), 'direct writable close while locked', /WritableStream is locked/)
  await resolvesWithin(lockedWriter.abort(new Error('cleanup')), 'writer abort cleanup')
  await rejectsWithin(blockedWrite, 'blocked write cleanup', /cleanup/)
  lockedAgent.readable.cancel().catch(() => {})
})

test('released writer closed can be consumed after an event-loop turn without an unhandled rejection', async () => {
  const [client] = createAcpStreamPair()
  const writer = client.writable.getWriter()
  const closed = writer.closed
  writer.releaseLock()
  await new Promise(resolveTick => setImmediate(resolveTick))
  await rejectsWithin(closed, 'delayed released writer closed', /Writer has been released/)
  client.close()
})

test('in-process stream preserves queued messages across a graceful close', async () => {
  const [client, agent] = createAcpStreamPair({ maxQueuedMessages: 2 })
  const writer = client.writable.getWriter()
  await writer.write('first')
  await writer.write('second')
  await writer.close()
  const reader = agent.readable.getReader()
  assert.deepEqual(await reader.read(), { value: 'first', done: false })
  assert.deepEqual(await reader.read(), { value: 'second', done: false })
  assert.deepEqual(await reader.read(), { value: undefined, done: true })
})

test('DshAcpAdapter accepts a bidirectional ACP SDK stream without spawning a runtime', { skip }, async t => {
  const runtimeRequire = createRequire(resolve(runtimeRoot, 'lib', 'bin.js'))
  const sdkPath = runtimeRequire.resolve('@agentclientprotocol/sdk')
  const sdk = await import(pathToFileURL(sdkPath).href)
  const [clientStream, serverStream] = createAcpStreamPair()
  const sessions = new Set()
  const cancelWaiter = Promise.withResolvers()
  const cancelPromptStarted = Promise.withResolvers()
  const cancelNotifications = []
  let serverConnection
  serverConnection = sdk.agent({ name: 'in-process-acp-test' })
    .onRequest(sdk.methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentInfo: { name: 'in-process-acp-test', version: '1' },
      agentCapabilities: { sessionCapabilities: { list: {} } },
      authMethods: [],
    }))
    .onRequest(sdk.methods.agent.session.new, ({ params }) => {
      const sessionId = `session-${sessions.size + 1}`
      sessions.add(sessionId)
      return { sessionId, configOptions: [], cwd: params.cwd }
    })
    .onRequest(sdk.methods.agent.session.prompt, async ({ params }) => {
      assert.equal(sessions.has(params.sessionId), true)
      if (params.prompt.some(block => block.text === 'Cancel this in-process turn')) {
        cancelPromptStarted.resolve()
        await cancelWaiter.promise
        return { stopReason: 'cancelled' }
      }
      await serverConnection.client.notify(sdk.methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'in-process-tool',
          title: 'fixture tool',
          rawInput: { path: 'fixture' },
        },
      })
      const permission = await serverConnection.client.request(sdk.methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 'in-process-tool', title: 'fixture tool', rawInput: { path: 'fixture' } },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      })
      assert.deepEqual(permission, { outcome: { outcome: 'selected', optionId: 'reject-once' } })
      await serverConnection.client.notify(sdk.methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'in-process-message',
          content: { type: 'text', text: 'ACP stream reached the agent' },
        },
      })
      return { stopReason: 'end_turn' }
    })
    .onRequest(sdk.methods.agent.session.close, ({ params }) => {
      sessions.delete(params.sessionId)
      return {}
    })
    .onNotification(sdk.methods.agent.session.cancel, ({ params }) => {
      cancelNotifications.push(params.sessionId)
      cancelWaiter.resolve()
    })
    .connect(serverStream)
  serverConnection.closed.then(() => sessions.clear())
  t.after(() => serverConnection.close())

  const adapter = new DshAcpAdapter({
    clientFactory: createInProcessAcpClientFactory({ sdk, stream: clientStream }),
  })
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const { sessionId } = await core.createSession({ cwd: runtimeRoot, requestId: 'in-process-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)

  const accepted = await core.submitPrompt({
    sessionId,
    requestId: 'in-process-prompt',
    prompt: 'Test the in-process ACP transport.',
  })
  const approval = await waitFor(events, event => event.type === 'approval.request' && event.runId === accepted.runId)
  const denied = await core.resolveApproval({ requestId: approval.payload.requestId, decision: 'deny' })
  assert.deepEqual(denied, { accepted: false, decision: 'denied' })
  const terminal = await waitFor(events, event => event.type === 'run.state' && event.runId === accepted.runId)
  assert.equal(terminal.payload.state, 'idle')
  assert.ok(events.some(event => event.type === 'message.commit'
    && event.payload.content[0].text === 'ACP stream reached the agent'))

  const cancelling = await core.submitPrompt({
    sessionId,
    requestId: 'in-process-cancel',
    prompt: 'Cancel this in-process turn',
  })
  await cancelPromptStarted.promise
  assert.deepEqual(await core.cancel(cancelling.runId), { terminalState: 'cancelled' })
  assert.deepEqual(cancelNotifications, [sessionId])
  assert.equal(events.find(event => event.runId === cancelling.runId && event.type === 'run.state')?.payload.state, 'cancelled')

  const exit = await core.stop()
  assert.deepEqual(exit, { code: null, signal: null })
  await serverConnection.closed
  assert.equal(sessions.size, 0)
})

test('DshAcpAdapter propagates a cancel failure without discarding the running turn', async t => {
  let notify
  const adapter = new DshAcpAdapter({ clientFactory: ({ onNotification }) => {
    notify = onNotification
    return {
      initialize: async () => ({ agentCapabilities: {} }),
      request: async (method, params) => {
        if (method === 'delta/session/history') return { sessionId: params.sessionId, events: [], nextSeq: null }
        if (method === 'delta/session/live') return { version: 1, steerVersion: 1 }
        if (method === 'session/prompt') return new Promise(() => {})
        if (method === 'delta/session/steer') {
          return { accepted: true, sessionId: params.sessionId, runId: params.runId, requestId: params.requestId }
        }
        return {}
      },
      newSession: async () => ({ sessionId: 'cancel-failure', configOptions: [] }),
      prompt: () => new Promise(() => {}),
      cancel: async () => { throw new Error('cancel transport failed') },
      close: async () => ({ code: null, signal: null }),
    }
  } })
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const capabilities = Object.fromEntries(core.getCapabilities().map(item => [item.id, item.status]))
  assert.equal(capabilities['session.liveDelta'], 'supported')
  assert.equal(capabilities['session.steer'], 'supported')
  const { sessionId } = await core.createSession({ cwd: resolve('.'), requestId: 'cancel-failure-create' })
  const accepted = await core.submitPrompt({ sessionId, requestId: 'cancel-failure-prompt', prompt: 'wait' })
  const stream = core.openRawDelta({ sessionId })
  const nextFrame = stream.next()

  await assert.rejects(core.cancel(accepted.runId), /cancel transport failed/)
  notify('delta/session/text', { sessionId, seq: 1, text: 'still live' })
  const frame = await resolvesWithin(nextFrame, 'live frame after failed cancel')
  assert.equal(frame.value.payload.delta, 'still live')
  const steer = await core.queuePrompt({
    sessionId,
    requestId: 'steer-after-failure',
    mode: 'steer',
    prompt: 'keep steering',
  })
  assert.deepEqual(steer, {
    accepted: true,
    mode: 'steer',
    sessionId,
    runId: accepted.runId,
    requestId: 'steer-after-failure',
  })
  await stream.return()
})

test('locked DSH ACP apply accepts the in-process stream in an existing host context', { skip }, async t => {
  const runtimeRequire = createRequire(resolve(runtimeRoot, 'lib', 'bin.js'))
  const sdkPath = runtimeRequire.resolve('@agentclientprotocol/sdk')
  const pluginPath = runtimeRequire.resolve('@deepseek-ai/dsh-acp')
  const [sdk, plugin] = await Promise.all([
    import(pathToFileURL(sdkPath).href),
    import(pathToFileURL(pluginPath).href),
  ])
  const [clientStream, serverStream] = createAcpStreamPair()
  const context = {
    logger: { warn() {} },
    sessionPersistence: { stat: async () => undefined },
    get() { return undefined },
    on() {},
    effect() {},
  }
  plugin.apply(context, {
    provider: 'delta-local',
    model: 'delta-deterministic',
    stream: serverStream,
  })

  const adapter = new DshAcpAdapter({
    clientFactory: createInProcessAcpClientFactory({ sdk, stream: clientStream }),
  })
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const capabilities = Object.fromEntries(core.getCapabilities().map(item => [item.id, item]))
  assert.equal(capabilities['session.list'].status, 'supported')
  assert.equal(capabilities['session.persistedReplay'].status, 'supported')
  assert.equal(capabilities['session.steer'].status, 'supported')
  await core.stop()
})
