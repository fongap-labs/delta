import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CONTRACT_VERSION, ProductCore, operationHashOf } from '../../delta-core/src/index.mjs'
import { DshAcpAdapter } from '../src/index.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..', '..')
const fixture = join(here, 'fixtures', 'fake-acp-server.mjs')

function makeAdapter() {
  return new DshAcpAdapter({
    command: process.execPath,
    args: [fixture],
    cwd: repoRoot,
    env: { ...process.env },
    requestTimeoutMs: 10_000,
  })
}

async function waitFor(events, predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const match = events.find(predicate)
    if (match) return match
    await new Promise(resolveTick => setTimeout(resolveTick, 10))
  }
  throw new Error('Expected product event did not arrive')
}

test('DSH ACP adapter maps commitments, approvals and capabilities through ProductCore', async t => {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const adapter = makeAdapter()
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()

  const capabilities = Object.fromEntries(core.getCapabilities().map(item => [item.id, item]))
  assert.equal(capabilities['session.history'].status, 'supported')
  assert.equal(capabilities['session.history'].limits.persistedReplay, false)
  assert.equal(capabilities['session.liveDelta'].status, 'temporarily-unavailable')
  assert.equal(capabilities['tool.queueSteer'].status, 'unsupported')
  assert.equal(capabilities['device.pairing'].status, 'unsupported')
  assert.equal(capabilities['mcp.http'].status, 'supported')

  const { sessionId } = await core.createSession({ cwd: repoRoot, requestId: 'acp-create-1' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)

  const prompt = await core.submitPrompt({ sessionId, requestId: 'acp-prompt-1', prompt: 'deny tool' })
  assert.ok(prompt.runId)
  const approval = await waitFor(events, event => event.type === 'approval.request')
  assert.equal(approval.contractVersion, CONTRACT_VERSION)
  assert.equal(approval.payload.operationHash, operationHashOf({
    toolName: 'write', target: 'fake-target.txt', arguments: { file_path: 'fake-target.txt' },
  }))
  assert.equal(existsSync(join(repoRoot, 'fake-target.txt')), false)
  await core.resolveApproval({ requestId: approval.payload.requestId, decision: 'deny' })
  const denied = await waitFor(events, event => event.type === 'run.state' && event.runId === prompt.runId)
  assert.equal(denied.payload.state, 'cancelled')
  assert.equal(events.find(event => event.type === 'message.commit')?.payload.content[0].text, 'working')
  assert.ok(events.some(event => event.type === 'tool.finish' && event.payload.status === 'failed'))
  assert.equal(events.at(-1).type, 'run.state')
  assert.equal(events.at(-1).payload.state, 'cancelled')
  for (let index = 1; index < events.length; index++) {
    assert.equal(events[index].seq, events[index - 1].seq + 1)
  }
  const exit = await core.stop()
  assert.equal(exit.code, 0)
})

test('accepted ACP turn reports provider failures as error and terminal events', async t => {
  let started = true
  let terminal = false
  const client = {
    initialize: async () => ({ agentCapabilities: {} }),
    newSession: async () => ({ sessionId: 'failure-session' }),
    start: () => {},
    prompt: async () => {
      started = true
      await Promise.resolve()
      throw new Error('provider unavailable')
    },
    close: async () => ({ code: 0, signal: null }),
  }
  const adapter = new DshAcpAdapter({ clientFactory: () => client })
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const { sessionId } = await core.createSession({ cwd: repoRoot, requestId: 'acp-fail-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => {
    events.push(event)
    if (event.type === 'run.state') terminal = true
  })
  t.after(unsubscribe)
  const accepted = await core.submitPrompt({ sessionId, requestId: 'acp-fail', prompt: 'fail' })
  assert.ok(started)
  await waitFor(events, event => event.type === 'error' && event.runId === accepted.runId)
  await waitFor(events, event => event.type === 'run.state' && event.runId === accepted.runId)
  assert.equal(terminal, true)
  assert.equal(events.find(event => event.type === 'error').payload.code, 'acp.prompt_failed')
  assert.equal(events.find(event => event.type === 'error').payload.message, 'provider unavailable')
  assert.equal(events.at(-1).payload.state, 'failed')
  assert.equal((await core.cancel(accepted.runId)).terminalState, 'failed')
})

test('throwing terminal observer cannot replace an ACP cancellation or duplicate its terminal', async t => {
  const pending = Promise.withResolvers()
  const adapter = new DshAcpAdapter({ clientFactory: () => ({
    initialize: async () => ({}),
    request: async () => ({}),
    newSession: async () => ({ sessionId: 'terminal' }),
    prompt: () => pending.promise,
    cancel: () => pending.resolve({ stopReason: 'cancelled' }),
    close: async () => {},
  }) })
  t.after(() => adapter.stop())
  await adapter.initialize()
  const events = []
  adapter.start(event => {
    events.push(event)
    if (event.type === 'run.state') throw new Error('Observer failure')
  })
  const { sessionId } = await adapter.createSession({ cwd: repoRoot })
  const runId = 'terminal-run'
  adapter.submitPrompt({ sessionId, runId, prompt: 'test' })
  assert.equal((await adapter.cancel(runId)).terminalState, 'cancelled')
  assert.equal((await adapter.cancel(runId)).terminalState, 'cancelled')
  assert.deepEqual(events.filter(event => event.type === 'run.state').map(event => event.payload.state), ['cancelled'])
  assert.equal(events.some(event => event.type === 'error'), false)
})

test('live revisions reject duplicates, stale frames, foreign sessions and late cancellation output', async t => {
  let notify
  let pending = Promise.withResolvers()
  const adapter = new DshAcpAdapter({ clientFactory: ({ onNotification }) => {
    notify = onNotification
    return {
      initialize: async () => ({}),
      request: async method => method === 'delta/session/live' ? { version: 1 } : {},
      newSession: async () => ({ sessionId: 'live' }),
      prompt: () => pending.promise,
      cancel: () => pending.resolve({ stopReason: 'cancelled' }),
      close: async () => {},
    }
  } })
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const { sessionId } = await core.createSession({ cwd: repoRoot, requestId: 'create-live' })
  const controller = new AbortController()
  const stream = core.openRawDelta({ sessionId, afterSeq: 1, signal: controller.signal })
  const first = stream.next()
  const { runId } = await core.submitPrompt({ sessionId, requestId: 'live-turn', prompt: 'test' })
  const emit = (seq, text, id = sessionId) => notify('delta/session/text', { sessionId: id, seq, text })
  emit(1, 'old')
  emit(2, 'first')
  emit(2, 'duplicate')
  emit(1, 'stale')
  emit(3, 'other', 'foreign')
  emit(3, {})
  emit(4, 'second')
  assert.equal((await first).value.payload.delta, 'first')
  assert.equal((await stream.next()).value.payload.delta, 'second')
  emit(5, 'buffered')
  await core.cancel(runId)
  emit(6, 'late')
  pending = Promise.withResolvers()
  const resumed = await core.submitPrompt({ sessionId, requestId: 'live-next', prompt: 'again' })
  emit(7, 'next turn')
  const following = await stream.next()
  assert.equal(following.value.runId, resumed.runId)
  assert.equal(following.value.payload.delta, 'next turn')
  await core.cancel(resumed.runId)
  const next = stream.next()
  controller.abort()
  await assert.rejects(next, { name: 'AbortError' })
})

test('reusing a blank ACP session preserves ProductCore state and active-run ownership', async t => {
  let notify
  let createCount = 0
  const prompt = Promise.withResolvers()
  const options = value => [{
    id: 'model',
    name: 'Model',
    currentValue: value,
    options: [{ value, name: value }],
  }]
  const adapter = new DshAcpAdapter({ clientFactory: handlers => {
    notify = handlers.onNotification
    return {
      initialize: async () => ({}),
      newSession: async () => ({
        sessionId: 'blank-state-preserved',
        configOptions: options(++createCount === 1 ? 'first' : 'second'),
      }),
      prompt: () => prompt.promise,
      cancel: () => prompt.resolve({ stopReason: 'cancelled' }),
      close: async () => {},
    }
  } })
  t.after(() => adapter.stop())
  await adapter.initialize()
  adapter.start(() => {})

  const created = await adapter.createSession({ cwd: repoRoot })
  notify('session/update', {
    sessionId: created.sessionId,
    update: { sessionUpdate: 'config_option_update', configOptions: options('updated') },
  })
  const beforeReuse = adapter.historyPage(created.sessionId, 0, 10)
  assert.equal(beforeReuse.length, 1)
  assert.equal(beforeReuse[0].seq, 1)

  const runId = 'blank-reuse-active-run'
  adapter.submitPrompt({ sessionId: created.sessionId, runId, prompt: 'hold' })
  const reused = await adapter.createSession({
    cwd: repoRoot,
    blankSessionId: created.sessionId,
    blankReusable: true,
  })
  assert.equal(reused.sessionId, created.sessionId)
  assert.deepEqual(adapter.getConfigOptions(created.sessionId).configOptions, options('updated'))
  assert.deepEqual(adapter.historyPage(created.sessionId, 0, 10).map(event => event.seq), [1])
  assert.throws(() => adapter.submitPrompt({
    sessionId: created.sessionId,
    runId: 'unexpected-second-run',
    prompt: 'must not replace the active run',
  }), /Session already has an active run/)

  assert.equal((await adapter.cancel(runId)).terminalState, 'cancelled')
})

test('DSH ACP adapter exposes cached config options and fails closed on malformed updates', async t => {
  let notify
  let malformed = false
  const calls = []
  let configOptions = [{
    id: 'model', name: 'Model', currentValue: 'fixture-a',
    apiKey: 'must-not-leak',
    options: [
      { value: 'fixture-a', name: 'Fixture A', secret: 'nested-secret' },
      { value: 'fixture-b', name: 'Fixture B' },
    ],
  }]
  const client = {
    initialize: async () => ({ agentCapabilities: {} }),
    newSession: async () => ({ sessionId: 'config-session', configOptions }),
    request: async (method, params) => {
      calls.push({ method, params })
      if (method !== 'session/set_config_option') throw Object.assign(new Error(`missing ${method}`), { code: -32601 })
      if (params.configId !== 'model') throw new Error(`Unknown config option: ${params.configId}`)
      if (malformed) return { configOptions: 'malformed' }
      configOptions = [{ ...configOptions[0], currentValue: params.value }]
      return { configOptions }
    },
    start: () => {},
    close: async () => ({ code: 0, signal: null }),
  }
  const adapter = new DshAcpAdapter({
    clientFactory: handlers => {
      notify = handlers.onNotification
      return client
    },
  })
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const { sessionId } = await core.createSession({ cwd: repoRoot, requestId: 'config-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  const initialOptions = await core.getConfigOptions({ sessionId })
  assert.equal(initialOptions.sessionId, sessionId)
  assert.equal(JSON.stringify(initialOptions).includes('must-not-leak'), false)
  assert.equal(JSON.stringify(initialOptions).includes('nested-secret'), false)
  assert.equal(JSON.stringify(initialOptions).includes('apiKey'), false)
  const updated = await core.setConfigOption({ sessionId, configId: 'model', value: 'fixture-b' })
  assert.equal(updated.configOptions[0].currentValue, 'fixture-b')
  const setCalls = calls.filter(call => call.method === 'session/set_config_option')
  assert.equal(setCalls.length, 1)
  assert.equal(setCalls[0].method, 'session/set_config_option')
  assert.deepEqual(setCalls[0].params, { sessionId, configId: 'model', value: 'fixture-b' })
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: 'unknown', value: 'x' }),
    /Unknown config option/,
  )
  notify('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'config_option_update',
      configOptions: [{ ...configOptions[0], currentValue: 'notified' }],
    },
  })
  assert.equal((await core.getConfigOptions({ sessionId })).configOptions[0].currentValue, 'notified')
  const configEvents = events.filter(event => event.type === 'config.changed')
  assert.equal(configEvents.length, 1)
  assert.equal(configEvents[0].payload.configOptions[0].currentValue, 'notified')
  assert.equal(JSON.stringify(configEvents[0]).includes('must-not-leak'), false)
  assert.equal(JSON.stringify(configEvents[0]).includes('nested-secret'), false)
  const reorderedSame = [{
    currentValue: 'notified',
    name: 'Model',
    id: 'model',
    options: [
      { value: 'fixture-a', name: 'Fixture A' },
      { value: 'fixture-b', name: 'Fixture B' },
    ],
  }]
  notify('session/update', { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: reorderedSame } })
  assert.equal(events.filter(event => event.type === 'config.changed').length, 1)
  notify('session/update', {
    sessionId,
    update: { sessionUpdate: 'config_option_update', configOptions: 'malformed' },
  })
  let deeplyNested = { value: 'too-deep' }
  for (let index = 0; index < 12; index++) deeplyNested = { nested: [deeplyNested] }
  notify('session/update', {
    sessionId,
    update: { sessionUpdate: 'config_option_update', configOptions: [deeplyNested] },
  })
  assert.equal(events.filter(event => event.type === 'config.changed').length, 1)
  assert.equal((await core.getConfigOptions({ sessionId })).configOptions[0].currentValue, 'notified')
  const beforeMalformed = await core.getConfigOptions({ sessionId })
  malformed = true
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: 'model', value: 'fixture-a' }),
    /Invalid ACP config option response/,
  )
  assert.deepEqual(await core.getConfigOptions({ sessionId }), beforeMalformed)
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: '', value: 'x' }),
    /configId is required/,
  )
  const originalNewSession = client.newSession
  client.newSession = async () => ({ sessionId: 'bad-config-session', configOptions: 'malformed' })
  await assert.rejects(
    core.createSession({ cwd: repoRoot, requestId: 'bad-config-create' }),
    /Invalid ACP config option response/,
  )
  client.newSession = originalNewSession
})

test('DSH ACP adapter approves one-shot grants and bounds them to operation hash', async t => {
  const adapter = makeAdapter()
  const core = new ProductCore({ adapter })
  t.after(() => core.stop())
  await core.start()
  const { sessionId } = await core.createSession({ cwd: repoRoot, requestId: 'acp-create-2' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)

  const prompt = await core.submitPrompt({ sessionId, requestId: 'acp-prompt-2', prompt: 'allow tool' })
  const approval = await waitFor(events, event => event.type === 'approval.request')
  assert.equal(core.security.verifyGrant({
    grantId: 'unbound', requestId: approval.payload.requestId,
  }), false)
  const decision = await core.resolveApproval({ requestId: approval.payload.requestId, decision: 'allow_once' })
  assert.equal(decision.accepted, true)
  const idle = await waitFor(events, event => event.type === 'run.state' && event.runId === prompt.runId)
  assert.equal(idle.payload.state, 'idle')
  assert.ok(events.some(event => event.type === 'tool.finish' && event.payload.status === 'completed'))
  assert.equal(events.at(-1).payload.state, 'idle')
  assert.equal((await core.stop()).code, 0)
})

test('DSH ACP adapter binds approval hashes to recorded tool input and settles verification failures as cancelled', async t => {
  const triggers = {}
  let resolvePrompt
  const client = {
    initialize: async () => ({ agentCapabilities: {} }),
    request: async () => { throw Object.assign(new Error('unknown method'), { code: -32601 }) },
    newSession: async () => ({ sessionId: 'approval-binding-session', configOptions: [] }),
    prompt: () => new Promise(resolve => { resolvePrompt = resolve }),
    close: async () => ({ code: null, signal: null }),
  }
  const adapter = new DshAcpAdapter({
    clientFactory: handlers => {
      triggers.onServerRequest = handlers.onServerRequest
      triggers.onNotification = handlers.onNotification
      return client
    },
  })
  await adapter.initialize()
  const events = []
  adapter.start(event => events.push(event))
  const { sessionId } = await adapter.createSession({ cwd: repoRoot, requestId: 'approval-binding-create' })
  let verifyGrantImpl = () => true
  let grantCalls = 0
  adapter.submitPrompt({
    sessionId,
    requestId: 'approval-binding-1',
    runId: 'run-binding-1',
    prompt: 'tool prompt',
    verifyGrant: options => {
      grantCalls += 1
      return verifyGrantImpl(options)
    },
  })
  const requestPermission = (toolCallId, toolCallExtra = {}) => triggers.onServerRequest('session/request_permission', {
    sessionId,
    toolCall: { toolCallId, ...toolCallExtra },
    options: [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ],
  })
  const recordToolCall = (toolCallId, filePath) => triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call', toolCallId, title: 'write', kind: 'other',
      rawInput: { file_path: filePath },
    },
  })
  const recordToolCallWithoutTitle = (toolCallId, filePath) => triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call', toolCallId, kind: 'other',
      rawInput: { file_path: filePath },
    },
  })
  const recordToolCallUpdate = (toolCallId, filePath) => triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update', toolCallId, title: 'write',
      status: 'running', rawInput: { file_path: filePath },
    },
  })

  recordToolCall('tool:1', 'collision.txt')
  assert.deepEqual(await requestPermission(undefined, { rawInput: { file_path: 'collision.txt' } }),
    { outcome: { outcome: 'cancelled' } })
  recordToolCallUpdate('update-before-call', 'unbound.txt')
  assert.deepEqual(await requestPermission('update-before-call', { rawInput: { file_path: 'unbound.txt' } }),
    { outcome: { outcome: 'cancelled' } })
  recordToolCallWithoutTitle('call-without-title', 'untitled.txt')
  assert.deepEqual(await requestPermission('call-without-title', {
    title: 'write',
    rawInput: { file_path: 'untitled.txt' },
  }), { outcome: { outcome: 'cancelled' } })
  triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-null-binding',
      title: 'write',
      rawInput: null,
    },
  })
  assert.deepEqual(await requestPermission('call-null-binding'), { outcome: { outcome: 'cancelled' } })
  triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-empty-binding',
      title: 'write',
      rawInput: {},
    },
  })
  assert.deepEqual(await requestPermission('call-empty-binding'), { outcome: { outcome: 'cancelled' } })
  recordToolCall('call-request-alias-conflict', 'request-bound.txt')
  assert.deepEqual(await requestPermission('call-request-alias-conflict', {
    rawInput: { file_path: 'request-bound.txt' },
    raw_input: { file_path: 'request-bound.txt' },
    arguments: { file_path: 'request-conflict.txt' },
  }), { outcome: { outcome: 'cancelled' } })
  triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-initial-alias-conflict',
      title: 'write',
      rawInput: { file_path: 'initial-bound.txt' },
      raw_input: { file_path: 'initial-bound.txt' },
      arguments: { file_path: 'initial-conflict.txt' },
    },
  })
  assert.deepEqual(await requestPermission('call-initial-alias-conflict'), { outcome: { outcome: 'cancelled' } })
  assert.deepEqual(await requestPermission('call-missing'), { outcome: { outcome: 'cancelled' } })
  assert.deepEqual(await requestPermission('permission-only-input', { rawInput: { file_path: 'unbound.txt' } }),
    { outcome: { outcome: 'cancelled' } })
  assert.equal(events.filter(event => event.type === 'approval.request').length, 0)

  recordToolCall('call-a', 'a.txt')
  const outcomeA = requestPermission('call-a')
  const approvalA = events.find(event => event.type === 'approval.request')
  assert.equal(approvalA.payload.operationHash, operationHashOf({
    toolName: 'write', target: 'a.txt', arguments: { file_path: 'a.txt' },
  }))

  recordToolCall('call-b', 'b.txt')
  const outcomeB = requestPermission('call-b')
  const approvals = events.filter(event => event.type === 'approval.request')
  assert.equal(approvals.length, 2)
  assert.notEqual(approvals[0].payload.operationHash, approvals[1].payload.operationHash)
  assert.equal(approvals[1].payload.operationHash, operationHashOf({
    toolName: 'write', target: 'b.txt', arguments: { file_path: 'b.txt' },
  }))

  recordToolCall('call-conflict', 'c.txt')
  assert.deepEqual(await requestPermission('call-conflict', { rawInput: { file_path: 'other.txt' } }),
    { outcome: { outcome: 'cancelled' } })
  assert.equal(events.filter(event => event.type === 'approval.request').length, 2)

  recordToolCall('call-null-input', 'null-input.txt')
  assert.deepEqual(await requestPermission('call-null-input', { rawInput: null }),
    { outcome: { outcome: 'cancelled' } })
  assert.equal(events.filter(event => event.type === 'approval.request').length, 2)

  recordToolCall('call-name-conflict', 'name-conflict.txt')
  assert.deepEqual(await requestPermission('call-name-conflict', {
    title: 'delete',
    rawInput: { file_path: 'name-conflict.txt' },
  }), { outcome: { outcome: 'cancelled' } })
  assert.equal(events.filter(event => event.type === 'approval.request').length, 2)

  recordToolCall('call-update-conflict', 'first.txt')
  recordToolCall('call-update-conflict', 'second.txt')
  assert.deepEqual(await requestPermission('call-update-conflict', { rawInput: { file_path: 'second.txt' } }),
    { outcome: { outcome: 'cancelled' } })
  assert.equal(events.filter(event => event.type === 'approval.request').length, 2)

  recordToolCall('call-match', 'm.txt')
  const outcomeMatch = requestPermission('call-match', { rawInput: { file_path: 'm.txt' } })
  const approvalMatch = events.filter(event => event.type === 'approval.request').at(-1)
  assert.equal(events.filter(event => event.type === 'approval.request').length, 3)
  assert.equal(approvalMatch.payload.operationHash, operationHashOf({
    toolName: 'write', target: 'm.txt', arguments: { file_path: 'm.txt' },
  }))
  recordToolCall('call-pending-conflict', 'before-change.txt')
  const pendingConflictOutcome = requestPermission('call-pending-conflict')
  const pendingConflictApproval = events.filter(event => event.type === 'approval.request').at(-1)
  recordToolCallUpdate('call-pending-conflict', 'changed-after-request.txt')
  assert.deepEqual(await pendingConflictOutcome, { outcome: { outcome: 'cancelled' } })
  assert.deepEqual(await adapter.resolveApproval({
    requestId: pendingConflictApproval.payload.requestId,
    decision: 'allow_once',
    grantId: 'grant:conflicted',
  }), { accepted: false, decision: 'cancelled' })
  assert.equal(grantCalls, 0)
  recordToolCall('call-pending-null-conflict', 'before-null.txt')
  const pendingNullConflictOutcome = requestPermission('call-pending-null-conflict')
  const pendingNullConflictApproval = events.filter(event => event.type === 'approval.request').at(-1)
  triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-pending-null-conflict',
      title: 'write',
      status: 'running',
      rawInput: null,
    },
  })
  assert.deepEqual(await pendingNullConflictOutcome, { outcome: { outcome: 'cancelled' } })
  assert.deepEqual(await adapter.resolveApproval({
    requestId: pendingNullConflictApproval.payload.requestId,
    decision: 'allow_once',
    grantId: 'grant:null-conflicted',
  }), { accepted: false, decision: 'cancelled' })
  assert.equal(grantCalls, 0)
  recordToolCall('call-pending-alias-conflict', 'alias-bound.txt')
  const pendingAliasConflictOutcome = requestPermission('call-pending-alias-conflict')
  const pendingAliasConflictApproval = events.filter(event => event.type === 'approval.request').at(-1)
  triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-pending-alias-conflict',
      status: 'running',
      rawInput: { file_path: 'alias-bound.txt' },
      raw_input: { file_path: 'alias-bound.txt' },
      arguments: { file_path: 'alias-conflict.txt' },
    },
  })
  assert.deepEqual(await pendingAliasConflictOutcome, { outcome: { outcome: 'cancelled' } })
  assert.deepEqual(await adapter.resolveApproval({
    requestId: pendingAliasConflictApproval.payload.requestId,
    decision: 'allow_once',
    grantId: 'grant:alias-conflicted',
  }), { accepted: false, decision: 'cancelled' })
  assert.equal(grantCalls, 0)
  recordToolCall('call-pending-name-conflict', 'stable-name.txt')
  const pendingNameConflictOutcome = requestPermission('call-pending-name-conflict')
  const pendingNameConflictApproval = events.filter(event => event.type === 'approval.request').at(-1)
  triggers.onNotification('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-pending-name-conflict',
      title: 'delete',
      status: 'running',
      rawInput: { file_path: 'stable-name.txt' },
    },
  })
  assert.deepEqual(await pendingNameConflictOutcome, { outcome: { outcome: 'cancelled' } })
  assert.deepEqual(await adapter.resolveApproval({
    requestId: pendingNameConflictApproval.payload.requestId,
    decision: 'allow_once',
    grantId: 'grant:name-conflicted',
  }), { accepted: false, decision: 'cancelled' })
  assert.equal(grantCalls, 0)
  const reused = await adapter.createSession({
    cwd: repoRoot, requestId: 'approval-binding-reuse', blankSessionId: sessionId, blankReusable: true,
  })
  assert.equal(reused.sessionId, sessionId)
  assert.equal(adapter.historyPage(sessionId, 0, 100).filter(event => event.type === 'approval.request').length, 7)
  assert.deepEqual(await adapter.resolveApproval({
    requestId: approvalMatch.payload.requestId, decision: 'cancel',
  }), { accepted: false, decision: 'cancelled' })
  assert.deepEqual(await outcomeMatch, { outcome: { outcome: 'cancelled' } })

  assert.deepEqual(await adapter.resolveApproval({ requestId: approvals[0].payload.requestId, decision: 'denied' }),
    { accepted: false, decision: 'denied' })
  assert.deepEqual(await outcomeA, { outcome: { outcome: 'selected', optionId: 'reject-once' } })

  verifyGrantImpl = () => { throw new Error('grant verifier exploded') }
  assert.deepEqual(await adapter.resolveApproval({
    requestId: approvals[1].payload.requestId, decision: 'allow_once', grantId: 'grant:1',
  }), { accepted: false, decision: 'cancelled' })
  assert.equal(grantCalls, 1)
  assert.deepEqual(await outcomeB, { outcome: { outcome: 'cancelled' } })
  assert.equal(events.filter(event => event.type === 'approval.resolved').at(-1).payload.decision, 'cancelled')
  await assert.rejects(adapter.resolveApproval({ requestId: approvals[1].payload.requestId, decision: 'cancel' }),
    /Unknown ACP approval request/)

  // A valid grant must never select a persistent option or an incomplete one-shot option.
  verifyGrantImpl = () => true
  for (const [index, options] of [
    [{ kind: 'allow_once' }, { kind: 'allow_always', optionId: 'persistent' }],
    [{ kind: 'allow_once', optionId: '' }],
    { kind: 'allow_once', optionId: 'not-an-array' },
  ].entries()) {
    const toolCallId = `malformed-option:${index}`
    recordToolCall(toolCallId, 'malformed-option.txt')
    const outcome = triggers.onServerRequest('session/request_permission', {
      sessionId, toolCall: { toolCallId }, options,
    })
    const approval = events.filter(event => event.type === 'approval.request').at(-1)
    assert.deepEqual(await adapter.resolveApproval({
      requestId: approval.payload.requestId, decision: 'allow_once', grantId: 'valid-grant',
    }), { accepted: false, decision: 'cancelled' })
    assert.deepEqual(await outcome, { outcome: { outcome: 'cancelled' } })
  }

  resolvePrompt({ stopReason: 'end_turn' })
  await new Promise(resolveTick => setImmediate(resolveTick))
  const exit = await adapter.stop()
  assert.equal(exit.code, null)
})
