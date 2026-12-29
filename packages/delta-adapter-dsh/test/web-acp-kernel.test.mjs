import assert from 'node:assert/strict'
import test from 'node:test'
import { createWebAcpHost, DshWebAcpKernel } from '../src/web-acp-kernel.mjs'
import { createDshWebProductRuntime } from '../src/web-product-runtime.mjs'

function createFakeAcp(overrides = {}) {
  const calls = {
    create: [], submit: [], close: [], config: [], cancel: [], enqueue: [], queueUpdate: [], queueResume: [], rename: [], attachment: [], approvals: [], resume: [],
    webHistory: [], initialize: 0, start: 0, stop: 0,
  }
  const pendingApprovals = new Map()
  let emit = () => {}
  const acp = {
    calls,
    pendingApprovals,
    getPendingApproval(requestId) { return pendingApprovals.get(requestId) },
    async resolveApproval(request) {
      calls.approvals.push(request)
      return { accepted: request.decision === 'allow_once', decision: request.decision }
    },
    acpClient: {
      async cancel(sessionId) {
        calls.cancel.push(sessionId)
        if (overrides.cancelError) throw overrides.cancelError
      },
    },
    async initialize() {
      calls.initialize += 1
      return { kernelId: 'dsh-acp', capabilities: [] }
    },
    start(listener) {
      calls.start += 1
      emit = listener
    },
    emit(event) { emit(event) },
    async stop() {
      calls.stop += 1
      return { code: null, signal: null }
    },
    async createSession(params) {
      calls.create.push(params)
      if (overrides.createError) throw overrides.createError
      return { sessionId: overrides.sessionId ?? `acp-session-${calls.create.length}`, capabilities: [] }
    },
    async closeSession(sessionId) {
      calls.close.push(sessionId)
      return {}
    },
    async resumeSession(params) {
      calls.resume.push(params)
      if (overrides.resumeError) throw overrides.resumeError
      return { sessionId: params.sessionId, capabilities: [] }
    },
    historyPage(sessionId, afterSeq = 0, limit = 100) {
      return (overrides.history?.[sessionId] ?? []).filter(event => event.seq > afterSeq).slice(0, limit)
    },
    async readWebHistory(sessionId, options) {
      calls.webHistory.push({ sessionId, options })
      if (overrides.webHistoryError) throw overrides.webHistoryError
      return overrides.webHistory ?? { events: [], cursor: -1 }
    },
    submitPrompt(params) {
      calls.submit.push(params)
      if (overrides.submitError) throw overrides.submitError
      return { acceptedSeq: 0 }
    },
    async enqueueWebPrompt(params) {
      calls.enqueue.push(params)
      if (overrides.enqueueError) throw overrides.enqueueError
      return { accepted: true, itemId: `item-${calls.enqueue.length}` }
    },
    async updateWebQueue(params) {
      calls.queueUpdate.push(params)
      if (overrides.queueUpdateError) throw overrides.queueUpdateError
      return { accepted: true }
    },
    async resumeWebQueue(params) {
      calls.queueResume.push(params)
      if (overrides.queueResumeError) throw overrides.queueResumeError
      return { accepted: true }
    },
    async renameWebSession(params) {
      calls.rename.push(params)
      if (overrides.renameError) throw overrides.renameError
      return { title: params.title.trim(), seq: 7 }
    },
    async getWebAttachment(params) {
      if (!params?.attachment || typeof params.attachment !== 'object') throw new TypeError('attachment is required')
      calls.attachment.push(params)
      if (overrides.attachmentError) throw overrides.attachmentError
      return { attachment: { ...params.attachment, id: 'stored-image' }, data: 'aW1hZ2U=' }
    },
    async setConfigOption(params) {
      calls.config.push(params)
      if (overrides.configError) throw overrides.configError
      if (params.configId === 'reasoning_effort') {
        return {
          sessionId: params.sessionId,
          configOptions: [
            { id: 'model', currentValue: JSON.stringify(['delta-local', 'delta-alternate']) },
            { id: 'reasoning_effort', currentValue: params.value },
          ],
        }
      }
      const parsed = JSON.parse(params.value)
      return {
        sessionId: params.sessionId,
        configOptions: [{ id: 'model', currentValue: JSON.stringify(parsed) }],
      }
    },
    ...overrides,
  }
  return acp
}

function createFakeHost(overrides = {}) {
  const calls = { workspace: [], attach: [], errors: [], presets: [], reuse: [], history: [] }
  return {
    calls,
    defaultCwd: () => '/workspace/default',
    workspaceCwd(workspaceId) {
      calls.workspace.push(workspaceId)
      if (workspaceId === 'missing') {
        const error = new Error(`workspace "${workspaceId}" not found`)
        error.code = 'workspace/not-found'
        throw error
      }
      if (overrides.workspaceError) throw overrides.workspaceError
      return `/workspace/${workspaceId}`
    },
    async attachWorkspaceSession(workspaceId, sessionId) {
      calls.attach.push({ workspaceId, sessionId })
      if (overrides.attachError) throw overrides.attachError
    },
    publishSessionError(sessionId, message) {
      calls.errors.push({ sessionId, message })
    },
    async resolveAgentPreset(presetId) {
      calls.presets.push(presetId)
      if (presetId === 'missing') {
        const error = new Error(`Unknown agent preset: ${presetId}`)
        error.code = 'agent-preset/not-found'
        error.data = { agentPreset: presetId }
        throw error
      }
      return presetId
    },
    canReuseBlankSession(request) {
      calls.reuse.push(request)
      return overrides.reusable !== false
    },
    canReadPersistedHistory(sessionId) {
      calls.history.push(sessionId)
      if (overrides.historyError) throw overrides.historyError
      return overrides.historyStable !== false
    },
  }
}

async function startedKernel(options = {}) {
  const acp = createFakeAcp(options.acp)
  const host = createFakeHost(options.host)
  const kernel = new DshWebAcpKernel({ acp, host })
  await kernel.start()
  return { acp, host, kernel }
}

test('Web ACP history pages match native message, cursor and turn-window cuts and fall back when unsafe', async t => {
  const events = [
    { type: 'user/message', seq: 0, time: 1, surfaceOp: 'append', data: { id: 'u1' } },
    { type: 'turn/start', seq: 1, time: 2, data: { turn: 1 } },
    { type: 'assistant/message', seq: 2, time: 3, surfaceOp: 'append', sourceEventSeqs: [0], data: { message: { id: 'a1' } } },
    { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'user/message', seq: 4, time: 5, surfaceOp: 'append', data: { id: 'u2' } },
    { type: 'turn/start', seq: 5, time: 6, data: { turn: 2 } },
    { type: 'assistant/message', seq: 6, time: 7, surfaceOp: 'append', sourceEventSeqs: [4], data: { message: { id: 'a2' } } },
    { type: 'turn/end', seq: 7, time: 8, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  const { acp, host, kernel } = await startedKernel({ acp: { webHistory: { events, cursor: 7 } } })
  t.after(() => kernel.stop())
  await kernel.createSession({})
  let nativeCalls = 0
  const fallback = () => {
    nativeCalls += 1
    return { records: [], cursor: 0, hasMore: false, native: true }
  }
  const address = { kind: 'session', sessionId: 'acp-session-1' }

  const latest = await kernel.historyPage({ address, maxMessages: 1 }, undefined, fallback)
  assert.deepEqual(latest, {
    cursor: 7,
    records: events.slice(4).map(event => ({ type: 'event', event })),
    hasMore: true,
  })
  const turnWindow = await kernel.historyPage({
    address,
    maxMessages: 10,
    turnWindow: { minMessages: 1, minTurns: 1 },
  }, undefined, fallback)
  assert.deepEqual(turnWindow, {
    cursor: 7,
    records: events.slice(5).map(event => ({ type: 'event', event })),
    hasMore: true,
  })
  const pinned = await kernel.historyPage({ address, throughSeq: 3, maxMessages: 10 }, undefined, fallback)
  assert.deepEqual(pinned, {
    cursor: 3,
    records: events.slice(0, 4).map(event => ({ type: 'event', event })),
    hasMore: false,
  })
  assert.equal(nativeCalls, 0)
  assert.equal(acp.calls.webHistory.length, 3)

  await kernel.historyPage({ address, throughSeq: 8 }, undefined, fallback)
  host.canReadPersistedHistory = () => false
  await kernel.historyPage({ address }, undefined, fallback)
  host.canReadPersistedHistory = () => true
  const readWebHistory = acp.readWebHistory.bind(acp)
  acp.readWebHistory = async (...args) => {
    const snapshot = await readWebHistory(...args)
    host.canReadPersistedHistory = () => false
    return snapshot
  }
  await kernel.historyPage({ address }, undefined, fallback)
  host.canReadPersistedHistory = () => true
  acp.readWebHistory = readWebHistory
  let stableChecks = 0
  host.canReadPersistedHistory = async sessionId => {
    stableChecks += 1
    if (stableChecks === 2) {
      await kernel.submitPrompt({
        sessionId,
        requestId: 'prompt-during-history-check',
        content: [{ type: 'text', text: 'starts during history check' }],
      })
    }
    return true
  }
  await kernel.historyPage({ address }, undefined, fallback)
  assert.equal(stableChecks, 2)
  host.canReadPersistedHistory = () => true
  await kernel.submitPrompt({ sessionId: address.sessionId, requestId: 'active', content: [{ type: 'text', text: 'active' }] })
  await kernel.historyPage({ address }, undefined, fallback)
  assert.equal(nativeCalls, 5)
  assert.equal(acp.calls.webHistory.length, 6)
})

test('Web ACP kernel routes session creation, workspace resolution and attachment failures', async t => {
  const { acp, host, kernel } = await startedKernel()
  t.after(() => kernel.stop())
  assert.equal(kernel.canCreate({}), true)
  assert.equal(kernel.canCreate({ cwd: '/workspace' }), true)
  assert.equal(kernel.canCreate({ sessionId: 'reuse' }), true)
  assert.equal(kernel.canCreate({ agentPreset: 'standard' }), true)
  assert.equal(kernel.canCreate([]), false)

  await assert.rejects(kernel.createSession({ workspaceId: 'ws-1', cwd: '/both' }),
    error => error.code === 'gateway/bad-request')
  assert.equal(acp.calls.create.length, 0)

  const created = await kernel.createSession({ workspaceId: 'ws-1' })
  assert.deepEqual(created, { sessionId: 'acp-session-1' })
  assert.deepEqual(acp.calls.create.at(-1).cwd, '/workspace/ws-1')
  assert.deepEqual(host.calls.workspace, ['ws-1'])
  assert.deepEqual(host.calls.attach, [{ workspaceId: 'ws-1', sessionId: 'acp-session-1' }])
  assert.equal(kernel.ownsSession('acp-session-1'), true)

  const withDefault = await kernel.createSession({})
  assert.deepEqual(withDefault, { sessionId: 'acp-session-2' })
  assert.equal(acp.calls.create.at(-1).cwd, '/workspace/default')

  const withPreset = await kernel.createSession({ workspaceId: 'ws-1', agentPreset: 'standard' })
  assert.deepEqual(withPreset, { sessionId: 'acp-session-3', agentPreset: 'standard' })
  assert.equal(acp.calls.create.at(-1).agentPreset, 'standard')
  assert.deepEqual(host.calls.presets, ['standard'])
  await assert.rejects(kernel.createSession({ cwd: '/workspace', agentPreset: 'missing' }),
    error => error.code === 'agent-preset/not-found')
  await assert.rejects(kernel.createSession({ cwd: '/workspace', agentPreset: '' }),
    error => error.code === 'gateway/bad-request')
  await assert.rejects(kernel.createSession({ cwd: '/workspace', sessionId: '' }),
    error => error.code === 'gateway/bad-request')

  const withNamedBlank = await kernel.createSession({ sessionId: 'blank-1', workspaceId: 'ws-1' })
  assert.deepEqual(withNamedBlank, { sessionId: 'acp-session-4' })
  assert.equal(acp.calls.create.at(-1).blankSessionId, 'blank-1')
  assert.equal(acp.calls.create.at(-1).blankReusable, true)
  assert.deepEqual(host.calls.reuse.at(-1), { sessionId: 'blank-1', workspaceId: 'ws-1' })
  const declinedReuse = await startedKernel({ host: { reusable: false } })
  t.after(() => declinedReuse.kernel.stop())
  await declinedReuse.kernel.createSession({ sessionId: 'blank-2', cwd: '/workspace' })
  assert.equal(declinedReuse.acp.calls.create.at(-1).blankSessionId, 'blank-2')
  assert.equal(declinedReuse.acp.calls.create.at(-1).blankReusable, false)

  await assert.rejects(kernel.createSession({ workspaceId: 'missing' }), error => error.code === 'workspace/not-found')

  const attachFailure = await startedKernel({ host: { attachError: new Error('attach failed') } })
  t.after(() => attachFailure.kernel.stop())
  await assert.rejects(attachFailure.kernel.createSession({ workspaceId: 'ws-2' }),
    error => error.code === 'session/workspace-attach-failed')
  assert.deepEqual(attachFailure.acp.calls.close, ['acp-session-1'])
  assert.equal(attachFailure.kernel.ownsSession('acp-session-1'), false)
})

test('Web ACP kernel adopts persisted sessions through ACP and falls back when adoption is unavailable', async t => {
  const historyEvent = { seq: 1, type: 'message.commit', sessionId: 'restored-1' }
  const { acp, host, kernel } = await startedKernel({ acp: { history: { 'restored-1': [historyEvent] } } })
  t.after(() => kernel.stop())
  host.getPersistedSessionInfo = async sessionId => sessionId === 'restored-1' ? { cwd: '/workspace/restored' } : undefined
  const delivered = []
  kernel.setEventSink(event => delivered.push(event))
  const fallbackCalls = []
  const fallback = (...args) => { fallbackCalls.push(args); return { fallback: true } }

  const adopted = await kernel.invokeWithAdoption('submitPrompt', [{
    sessionId: 'restored-1',
    requestId: 'restored-prompt-1',
    mode: 'queue',
    content: [{ type: 'text', text: 'continue restored session' }],
  }, { kind: 'user', rpcId: 'restored-prompt-1' }], fallback)
  assert.deepEqual(adopted, { accepted: true })
  assert.deepEqual(acp.calls.resume, [{ sessionId: 'restored-1', cwd: '/workspace/restored' }])
  assert.equal(kernel.ownsSession('restored-1'), true)
  assert.equal(acp.calls.submit.at(-1).prompt, 'continue restored session')
  assert.deepEqual(delivered, [historyEvent])
  assert.equal(fallbackCalls.length, 0)
  assert.deepEqual(await kernel.invokeWithAdoption('renameSession', [{ sessionId: 'restored-1', title: 'Restored rename' }], fallback),
    { title: 'Restored rename', seq: 7 })
  assert.equal(acp.calls.resume.length, 1)

  const legacy = await kernel.invokeWithAdoption('submitPrompt', [{ sessionId: 'legacy-1' }], fallback)
  assert.deepEqual(legacy, { fallback: true })
  assert.equal(fallbackCalls.length, 1)

  const failing = await startedKernel({ acp: { resumeError: new Error('session is already active') } })
  t.after(() => failing.kernel.stop())
  failing.host.getPersistedSessionInfo = async () => ({ cwd: '/workspace' })
  const failedAdoption = await failing.kernel.invokeWithAdoption('submitPrompt', [{ sessionId: 'legacy-2' }], fallback)
  assert.deepEqual(failedAdoption, { fallback: true })
  assert.equal(fallbackCalls.length, 2)
  assert.equal(failing.kernel.ownsSession('legacy-2'), false)
})

test('Web ACP kernel sends text prompts with durable Web source and routes active prompts to the ACP inbox', async t => {
  const { acp, kernel } = await startedKernel()
  t.after(() => kernel.stop())
  const { sessionId } = await kernel.createSession({ cwd: '/workspace' })
  await assert.rejects(kernel.submitPrompt({ sessionId: 'missing', content: [{ type: 'text', text: 'x' }] }, {}),
    error => error.code === 'session/not-found')
  await assert.rejects(kernel.submitPrompt({ sessionId, requestId: 'a', content: [{ type: 'file', receiptId: 'r' }] }, {}),
    error => error.code === 'session/attachment-invalid')
  await assert.rejects(kernel.submitPrompt({ sessionId, requestId: 'a', content: [{ type: 'text', text: '  ' }] }, {}),
    error => error.code === 'gateway/bad-request')
  assert.equal(acp.calls.submit.length, 0)

  const first = await kernel.submitPrompt({
    sessionId,
    requestId: 'first',
    mode: 'queue',
    clientTimeZone: 'UTC',
    content: [{ type: 'text', text: 'first prompt' }],
  }, { kind: 'user', rpcId: 'first', clientTimeZone: 'UTC', principal: { id: 'local' } })
  assert.deepEqual(first, { accepted: true })
  assert.equal(acp.calls.submit.length, 1)
  assert.equal(acp.calls.submit[0].prompt, 'first prompt')
  assert.deepEqual(acp.calls.submit[0].blocks, [{ type: 'text', text: 'first prompt' }])
  assert.equal(acp.calls.submit[0].runId, `web-run:${sessionId}:first`)
  assert.equal(acp.calls.submit[0].verifyGrant({ grantId: 'g' }), false)
  assert.deepEqual(acp.calls.submit[0].webPrompt, {
    requestId: 'first',
    clientTimeZone: 'UTC',
    principal: { id: 'local' },
  })
  assert.deepEqual(await kernel.submitPrompt({
    sessionId,
    requestId: 'first',
    mode: 'queue',
    content: [{ type: 'text', text: 'first prompt' }],
  }, { kind: 'user', rpcId: 'first' }), { accepted: true })
  assert.equal(acp.calls.submit.length, 1)
  await assert.rejects(kernel.submitPrompt({
    sessionId,
    requestId: 'first',
    mode: 'queue',
    content: [{ type: 'text', text: 'changed prompt' }],
  }, { kind: 'user', rpcId: 'first' }), /Request ID payload changed/)

  assert.deepEqual(await kernel.submitPrompt({
    sessionId,
    requestId: 'second',
    mode: 'queue',
    clientTimeZone: 'Asia/Shanghai',
    content: [{ type: 'text', text: 'second prompt' }],
  }, { kind: 'user', rpcId: 'second', clientTimeZone: 'Asia/Shanghai' }), { accepted: true })
  assert.equal(acp.calls.submit.length, 1)
  assert.deepEqual(acp.calls.enqueue.at(-1), {
    sessionId,
    requestId: 'second',
    text: 'second prompt',
    mode: 'queue',
    webPrompt: { requestId: 'second', clientTimeZone: 'Asia/Shanghai' },
  })
  assert.deepEqual(await kernel.submitPrompt({
    sessionId,
    requestId: 'steer',
    mode: 'steer',
    content: [{ type: 'text', text: 'steer' }],
  }, { kind: 'user', rpcId: 'steer' }), { accepted: true })
  assert.equal(acp.calls.enqueue.at(-1).mode, 'steer')
  await assert.rejects(kernel.submitPrompt({
    sessionId,
    requestId: 'queued-image',
    mode: 'queue',
    content: [{ type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' }],
  }, { kind: 'user', rpcId: 'queued-image' }), error => error.code === 'session/attachment-invalid')

  acp.emit({
    type: 'run.state',
    sessionId,
    runId: `web-run:${sessionId}:first`,
    payload: { runId: `web-run:${sessionId}:first`, state: 'idle' },
  })
  assert.deepEqual(await kernel.submitPrompt({
    sessionId,
    requestId: 'image-prompt',
    mode: 'queue',
    content: [
      { type: 'text', text: 'describe image' },
      { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'sample.png' },
    ],
  }, { kind: 'user', rpcId: 'image-prompt' }), { accepted: true })
  assert.deepEqual(acp.calls.submit.at(-1).blocks, [
    { type: 'text', text: 'describe image' },
    { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
  ])
  assert.equal(acp.calls.submit.at(-1).runId, `web-run:${sessionId}:image-prompt`)
  assert.deepEqual(await kernel.getAttachment({ attachment: { id: 'image-1', mediaType: 'image/png' } }), {
    attachment: { id: 'stored-image', mediaType: 'image/png' },
    data: 'aW1hZ2U=',
  })
  await assert.rejects(kernel.getAttachment({}), /attachment is required/)

  acp.emit({
    type: 'run.state',
    sessionId,
    runId: `web-run:${sessionId}:image-prompt`,
    payload: { runId: `web-run:${sessionId}:image-prompt`, state: 'idle' },
  })
  assert.deepEqual(await kernel.submitPrompt({
    sessionId,
    requestId: 'third',
    mode: 'queue',
    content: [{ type: 'text', text: 'third prompt' }],
  }, { kind: 'user', rpcId: 'third' }), { accepted: true })
  assert.equal(acp.calls.submit.length, 3)
  assert.equal(acp.calls.submit.at(-1).prompt, 'third prompt')
  assert.equal(acp.calls.submit.at(-1).runId, `web-run:${sessionId}:third`)
})

test('Web ACP kernel routes active steer, queue update/resume and rename through ACP extensions', async t => {
  const { acp, kernel } = await startedKernel()
  t.after(() => kernel.stop())
  const { sessionId } = await kernel.createSession({ cwd: '/workspace' })
  const action = { kind: 'edit', content: [{ type: 'text', text: 'edited' }] }
  assert.deepEqual(await kernel.updateQueue({ sessionId, itemId: 'item-1', action }), { accepted: true })
  assert.deepEqual(acp.calls.queueUpdate.at(-1), { sessionId, itemId: 'item-1', action })
  assert.deepEqual(await kernel.resumeQueue({ sessionId }), { accepted: true })
  assert.deepEqual(acp.calls.queueResume.at(-1), { sessionId })
  assert.deepEqual(await kernel.renameSession({ sessionId, title: '  Renamed session  ' }), { title: 'Renamed session', seq: 7 })
  assert.deepEqual(acp.calls.rename.at(-1), { sessionId, title: '  Renamed session  ' })

  await assert.rejects(kernel.updateQueue({ sessionId: 'missing', itemId: 'i', action }), error => error.code === 'session/not-found')
  await assert.rejects(kernel.resumeQueue({ sessionId: 'missing' }), error => error.code === 'session/not-found')
  await assert.rejects(kernel.renameSession({ sessionId: 'missing', title: 'x' }), error => error.code === 'session/not-found')

  const serviceError = Object.assign(new Error('current turn no longer accepts steering'), { code: 'session/steer-unavailable' })
  const failing = await startedKernel({ acp: { queueUpdateError: serviceError } })
  t.after(() => failing.kernel.stop())
  const owned = await failing.kernel.createSession({ cwd: '/workspace' })
  await assert.rejects(failing.kernel.updateQueue({ sessionId: owned.sessionId, itemId: 'i', action: { kind: 'steer' } }),
    error => error.code === 'session/steer-unavailable')
})

test('Web ACP kernel cancel and model selection map to standard ACP semantics', async t => {
  const { acp, kernel } = await startedKernel()
  t.after(() => kernel.stop())
  const { sessionId } = await kernel.createSession({ cwd: '/workspace' })
  await assert.rejects(kernel.cancel({ sessionId: 'missing' }), error => error.code === 'session/not-found')
  assert.deepEqual(await kernel.cancel({ sessionId }), { accepted: true })
  assert.deepEqual(acp.calls.cancel, [sessionId])

  const selected = await kernel.selectModel({ sessionId, provider: 'delta-local', model: 'delta-alternate' })
  assert.deepEqual(selected, { selected: { provider: 'delta-local', model: 'delta-alternate' } })
  assert.deepEqual(acp.calls.config.at(-1), {
    sessionId,
    configId: 'model',
    value: JSON.stringify(['delta-local', 'delta-alternate']),
  })
  const effort = await kernel.selectModel({
    sessionId,
    provider: 'delta-local',
    model: 'delta-alternate',
    reasoningEffort: 'high',
  })
  assert.deepEqual(effort, { selected: { provider: 'delta-local', model: 'delta-alternate', reasoningEffort: 'high' } })
  assert.deepEqual(acp.calls.config.at(-1), { sessionId, configId: 'reasoning_effort', value: 'high' })

  acp.setConfigOption = async () => { throw new Error('unknown model option') }
  await assert.rejects(kernel.selectModel({ sessionId, provider: 'delta-local', model: 'missing' }),
    error => error.code === 'session/model-unavailable' && /unknown model option/.test(error.message))
  await assert.rejects(kernel.selectModel({ sessionId, provider: '', model: 'x' }),
    error => error.code === 'session/model-unavailable')
})

test('Web ACP kernel propagates cancel failures and stops cleanly', async t => {
  const { acp, kernel } = await startedKernel({ acp: { cancelError: new Error('cancel transport failed') } })
  const { sessionId } = await kernel.createSession({ cwd: '/workspace' })
  await assert.rejects(kernel.cancel({ sessionId }), /cancel transport failed/)
  await kernel.stop()
  assert.equal(acp.calls.stop, 1)
  await kernel.stop()
  assert.equal(acp.calls.stop, 1)
  await assert.rejects(kernel.createSession({ cwd: '/workspace' }), /not running/)
  assert.equal(kernel.ownsSession(sessionId), false)
})

test('Web ACP kernel presents ACP approvals to the Web host and resolves them through ProductCore', async t => {
  const presented = []
  const decisions = []
  const host = createFakeHost()
  host.presentApproval = async request => {
    presented.push(request)
    return request.reason === 'deny me' ? 'rejected'
      : request.reason === 'cancel me' ? 'unavailable'
        : request.reason === 'throw me' ? Promise.reject(new Error('presentation failed'))
          : 'allowed-once'
  }
  const acp = createFakeAcp()
  const kernel = new DshWebAcpKernel({ acp, host })
  await kernel.start()
  t.after(() => kernel.stop())
  const events = []
  kernel.setEventSink(event => events.push(event))
  kernel.bindProductApproval({
    resolveApproval: async request => {
      decisions.push(request)
      return acp.resolveApproval({ ...request, decision: request.decision === 'allow_once' ? 'allow_once' : request.decision === 'deny' ? 'denied' : 'cancel' })
    },
    verifyGrant: options => options.grantId === 'grant:ok',
  })
  const { sessionId } = await kernel.createSession({ cwd: '/workspace' })
  await kernel.submitPrompt({
    sessionId,
    requestId: 'approval-turn',
    mode: 'queue',
    content: [{ type: 'text', text: 'tool prompt' }],
  }, { kind: 'user', rpcId: 'approval-turn' })
  const submit = acp.calls.submit.at(-1)
  assert.equal(submit.verifyGrant({ grantId: 'grant:ok' }), true)
  assert.equal(submit.verifyGrant({ grantId: 'grant:no' }), false)
  assert.deepEqual(await kernel.resolveApproval({ requestId: 'direct', decision: 'cancel' }), { accepted: false, decision: 'cancel' })

  const emitApproval = (requestId, reason, expiresAt = Date.now() + 60_000) => {
    acp.pendingApprovals.set(requestId, {
      requestId, approvalId: `approval-${requestId}`, sessionId, runId: submit.runId, toolName: 'delta_probe_approval', reason,
    })
    acp.emit({
      type: 'approval.request',
      sessionId,
      runId: submit.runId,
      payload: {
        approvalId: `approval-${requestId}`, requestId, toolCallId: `call-${requestId}`,
        scope: 'tool.invocation', operationHash: 'hash', expiresAt,
      },
    })
  }
  const flush = () => new Promise(resolveTick => setImmediate(resolveTick))

  emitApproval('approval-allow', 'allow me')
  await flush()
  assert.deepEqual(presented.at(-1), {
    sessionId, requestId: 'approval-allow', approvalId: 'approval-approval-allow',
    toolName: 'delta_probe_approval', reason: 'allow me',
  })
  assert.equal(Object.hasOwn(presented.at(-1), 'callId'), false)
  assert.deepEqual(decisions.at(-1), { requestId: 'approval-allow', decision: 'allow_once' })
  assert.deepEqual(events.at(-1), {
    type: 'approval.request',
    sessionId,
    runId: submit.runId,
    payload: {
      approvalId: 'approval-approval-allow', requestId: 'approval-allow', toolCallId: 'call-approval-allow',
      scope: 'tool.invocation', operationHash: 'hash', expiresAt: events.at(-1).payload.expiresAt,
    },
  })
  assert.equal(acp.calls.approvals.at(-1).decision, 'allow_once')

  emitApproval('approval-deny', 'deny me')
  await flush()
  assert.deepEqual(decisions.at(-1), { requestId: 'approval-deny', decision: 'deny' })
  assert.equal(acp.calls.approvals.at(-1).decision, 'denied')

  emitApproval('approval-cancel', 'cancel me')
  await flush()
  assert.deepEqual(decisions.at(-1), { requestId: 'approval-cancel', decision: 'cancel' })

  emitApproval('approval-throw', 'throw me')
  await flush()
  assert.deepEqual(decisions.at(-1), { requestId: 'approval-throw', decision: 'cancel' })

  const fallbackAcp = createFakeAcp()
  const fallbackKernel = new DshWebAcpKernel({
    acp: fallbackAcp,
    host: { ...createFakeHost(), presentApproval: async () => 'allowed-once' },
  })
  await fallbackKernel.start()
  t.after(() => fallbackKernel.stop())
  const fallback = await fallbackKernel.createSession({ cwd: '/workspace' })
  await fallbackKernel.submitPrompt({
    sessionId: fallback.sessionId, requestId: 'fallback', mode: 'queue',
    content: [{ type: 'text', text: 'tool prompt' }],
  }, { kind: 'user', rpcId: 'fallback' })
  fallbackAcp.pendingApprovals.set('approval-fallback', {
    requestId: 'approval-fallback', approvalId: 'approval-fallback', sessionId: fallback.sessionId,
    runId: fallbackAcp.calls.submit.at(-1).runId, toolName: 'delta_probe_approval',
  })
  fallbackAcp.emit({
    type: 'approval.request',
    sessionId: fallback.sessionId,
    runId: fallbackAcp.calls.submit.at(-1).runId,
    payload: {
      approvalId: 'approval-fallback', requestId: 'approval-fallback', toolCallId: 'call-fallback',
      scope: 'tool.invocation', operationHash: 'hash', expiresAt: Date.now() + 60_000,
    },
  })
  await flush()
  assert.equal(fallbackAcp.calls.approvals.at(-1).requestId, 'approval-fallback')
  assert.equal(fallbackAcp.calls.approvals.at(-1).decision, 'cancel')

  const timed = createFakeAcp()
  const timedKernel = new DshWebAcpKernel({
    acp: timed,
    host: { ...createFakeHost(), presentApproval: () => new Promise(() => {}) },
    now: () => 1_000,
  })
  await timedKernel.start()
  t.after(() => timedKernel.stop())
  const timedDecisions = []
  timedKernel.bindProductApproval({
    resolveApproval: async request => {
      timedDecisions.push(request)
      return timed.resolveApproval({ ...request, decision: 'cancel' })
    },
    verifyGrant: () => true,
  })
  const timedSession = await timedKernel.createSession({ cwd: '/workspace' })
  await timedKernel.submitPrompt({
    sessionId: timedSession.sessionId, requestId: 'timeout', mode: 'queue',
    content: [{ type: 'text', text: 'tool prompt' }],
  }, { kind: 'user', rpcId: 'timeout' })
  timed.pendingApprovals.set('approval-timeout', {
    requestId: 'approval-timeout', approvalId: 'approval-timeout', sessionId: timedSession.sessionId,
    runId: timed.calls.submit.at(-1).runId, toolName: 'delta_probe_approval',
  })
  timed.emit({
    type: 'approval.request',
    sessionId: timedSession.sessionId,
    runId: timed.calls.submit.at(-1).runId,
    payload: {
      approvalId: 'approval-timeout', requestId: 'approval-timeout', toolCallId: 'call-timeout',
      scope: 'tool.invocation', operationHash: 'hash', expiresAt: 1_010,
    },
  })
  await new Promise(resolveTick => setTimeout(resolveTick, 40))
  assert.deepEqual(timedDecisions, [{ requestId: 'approval-timeout', decision: 'cancel' }])
  assert.equal(timed.calls.approvals.at(-1).requestId, 'approval-timeout')
  assert.equal(timed.calls.approvals.at(-1).decision, 'cancel')
})

test('DshWebKernelAdapter routes kernel-capable operations and keeps host projection fallbacks', async t => {
  const calls = []
  const controller = {
    commands: {
      create(request) { calls.push(['legacy.create', request]); return { sessionId: 'legacy-created' } },
      prompt(request, source) { calls.push(['legacy.prompt', request, source]); return { accepted: true, legacy: true } },
      cancel(request) { calls.push(['legacy.cancel', request]); return { accepted: true, legacy: true } },
      selectModel(request) { calls.push(['legacy.selectModel', request]); return { selected: { legacy: true } } },
      rename(request) { calls.push(['legacy.rename', request]); return { title: request.title, seq: 1 } },
      fork(request) { calls.push(['legacy.fork', request]); return { sessionId: 'forked' } },
      attachment(request) { calls.push(['legacy.attachment', request]); return { attachment: request.attachment, data: '' } },
      updateQueue(request) { calls.push(['legacy.updateQueue', request]); return { accepted: true, legacy: true } },
      resumeQueue(request) { calls.push(['legacy.resumeQueue', request]); return { accepted: true, legacy: true } },
    },
    listState: {
      list(signal) { calls.push(['legacy.list', signal]); return [{ sessionId: 'native' }] },
      searchStream(request, signal) { calls.push(['legacy.search', request, signal]); return (async function* () { yield { type: 'done' } })() },
    },
    historyController: {
      events(request, signal) { calls.push(['legacy.history', request, signal]); return { address: request.address, cursor: 0, hasMore: false, records: [] } },
      observeEvent(request, signal) { calls.push(['legacy.observeEvent', request, signal]); return ['observeEvent', request, signal] },
      observeProjections(request, signal) { calls.push(['legacy.observeProjections', request, signal]); return ['observeProjections', request, signal] },
      projections(request, signal) { calls.push(['legacy.projections', request, signal]); return ['projections', request, signal] },
    },
    stateController: {
      state(request, signal) { calls.push(['legacy.state', request, signal]); return ['state', request, signal] },
      observeState(request, signal) { calls.push(['legacy.observeState', request, signal]); return ['observeState', request, signal] },
      wait(request, signal) { calls.push(['legacy.wait', request, signal]); return ['wait', request, signal] },
    },
    webController: {
      follow(request, signal) { calls.push(['legacy.follow', request, signal]); return ['follow', request, signal] },
    },
    controlState: {
      control(signal) {
        calls.push(['legacy.control', signal])
        return (async function* () {})()
      },
    },
  }
  const kernelCalls = { start: 0, stop: 0 }
  const kernel = {
    async start() { kernelCalls.start += 1 },
    async stop() { kernelCalls.stop += 1 },
    canCreate(request) { return request.sessionId === undefined && request.agentPreset === undefined },
    ownsSession(sessionId) { return sessionId === 'acp-created' },
    createSession(request) { calls.push(['kernel.create', request]); return { sessionId: 'acp-created' } },
    submitPrompt(request, source) { calls.push(['kernel.prompt', request, source]); return { accepted: true } },
    cancel(request) { calls.push(['kernel.cancel', request]); return { accepted: true } },
    selectModel(request) { calls.push(['kernel.selectModel', request]); return { selected: { provider: request.provider, model: request.model } } },
    updateQueue(request) { calls.push(['kernel.updateQueue', request]); return { accepted: true } },
    resumeQueue(request) { calls.push(['kernel.resumeQueue', request]); return { accepted: true } },
    renameSession(request) { calls.push(['kernel.renameSession', request]); return { title: request.title, seq: 2 } },
    getAttachment(request) { calls.push(['kernel.getAttachment', request]); return { attachment: request.attachment, data: 'data' } },
    historyPage(request, signal, fallback) {
      calls.push(['kernel.historyPage', request, signal])
      return { records: [], cursor: 0, hasMore: false, kernel: true }
    },
    listSessions() { calls.push(['kernel.unsupported.listSessions']) },
    searchSessions() { calls.push(['kernel.unsupported.searchSessions']) },
    forkSession(request) { calls.push(['kernel.unsupported.forkSession', request]) },
    observeEvent(request) { calls.push(['kernel.unsupported.observeEvent', request]) },
    observeProjections(request) { calls.push(['kernel.unsupported.observeProjections', request]) },
    projections(request) { calls.push(['kernel.unsupported.projections', request]) },
    getSession(request) { calls.push(['kernel.unsupported.getSession', request]) },
    observeState(request) { calls.push(['kernel.unsupported.observeState', request]) },
    wait(request) { calls.push(['kernel.unsupported.wait', request]) },
    follow(request) { calls.push(['kernel.unsupported.follow', request]) },
    control() { calls.push(['kernel.unsupported.control']); return (async function* () {})() },
  }
  const runtime = await createDshWebProductRuntime(controller, { kernel })
  t.after(() => runtime.stop())
  assert.equal(kernelCalls.start, 1)
  const operations = runtime.operations

  assert.deepEqual(await operations.createSession({ cwd: '/workspace' }), { sessionId: 'acp-created' })
  assert.deepEqual(await operations.createSession({ sessionId: 'blank', workspaceId: 'ws' }), { sessionId: 'legacy-created' })
  assert.deepEqual(await operations.submitPrompt({ sessionId: 'acp-created', requestId: 'a' }, { kind: 'user' }), { accepted: true })
  assert.deepEqual(await operations.cancel({ sessionId: 'acp-created' }), { accepted: true })
  assert.deepEqual(await operations.selectModel({ sessionId: 'acp-created', provider: 'p', model: 'm' }), { selected: { provider: 'p', model: 'm' } })
  const action = { kind: 'remove' }
  assert.deepEqual(await operations.updateQueue({ sessionId: 'acp-created', itemId: 'i', action }), { accepted: true })
  assert.deepEqual(await operations.resumeQueue({ sessionId: 'acp-created' }), { accepted: true })
  assert.deepEqual(await operations.renameSession({ sessionId: 'acp-created', title: 'Renamed' }), { title: 'Renamed', seq: 2 })
  assert.deepEqual(await operations.submitPrompt({ sessionId: 'legacy-created', requestId: 'b' }, { kind: 'user' }), { accepted: true, legacy: true })
  assert.deepEqual(await operations.cancel({ sessionId: 'legacy-created' }), { accepted: true, legacy: true })
  assert.deepEqual(await operations.selectModel({ sessionId: 'legacy-created', provider: 'p', model: 'm' }), { selected: { legacy: true } })
  assert.deepEqual(await operations.updateQueue({ sessionId: 'legacy-created', itemId: 'i', action }), { accepted: true, legacy: true })
  assert.deepEqual(await operations.resumeQueue({ sessionId: 'legacy-created' }), { accepted: true, legacy: true })
  assert.deepEqual(await operations.renameSession({ sessionId: 'legacy-created', title: 'Legacy renamed' }), { title: 'Legacy renamed', seq: 1 })
  assert.deepEqual(await operations.getAttachment({ sessionId: 'legacy-created', attachment: { id: 'a' } }), { attachment: { id: 'a' }, data: 'data' })
  assert.deepEqual(await operations.historyPage({ address: { kind: 'session', sessionId: 'acp-created' } }, 'signal'), {
    records: [], cursor: 0, hasMore: false, kernel: true,
  })
  assert.deepEqual(await operations.listSessions('signal'), [{ sessionId: 'native' }])
  const methods = [
    ['searchSessions', { query: 'x' }, 'signal'],
    ['forkSession', { sessionId: 'native' }],
    ['observeEvent', { address: { kind: 'session', sessionId: 'native' } }, 'signal'],
    ['observeProjections', { sessionId: 'native' }, 'signal'],
    ['projections', { sessionId: 'native' }, 'signal'],
    ['getSession', { sessionId: 'native' }, 'signal'],
    ['observeState', { sessionId: 'native' }, 'signal'],
    ['wait', { sessionId: 'native' }, 'signal'],
    ['follow', { address: { kind: 'session', sessionId: 'native' } }, 'signal'],
  ]
  for (const [method, ...args] of methods) await operations[method](...args)
  const acpOwnedMethods = [
    ['forkSession', { sessionId: 'acp-created' }],
    ['observeEvent', { address: { kind: 'session', sessionId: 'acp-created' } }, 'signal'],
    ['observeProjections', { sessionId: 'acp-created' }, 'signal'],
    ['projections', { sessionId: 'acp-created' }, 'signal'],
    ['getSession', { sessionId: 'acp-created' }, 'signal'],
    ['observeState', { sessionId: 'acp-created' }, 'signal'],
    ['wait', { sessionId: 'acp-created' }, 'signal'],
    ['follow', { address: { kind: 'session', sessionId: 'acp-created' } }, 'signal'],
  ]
  for (const [method, ...args] of acpOwnedMethods) await operations[method](...args)
  assert.deepEqual(await Array.fromAsync(operations.control('signal')), [])

  assert.equal(calls.filter(([name]) => name.startsWith('kernel.')).length, 9)
  assert.equal(calls.filter(([name]) => name.startsWith('kernel.unsupported.')).length, 0)
  assert.equal(calls.filter(([name]) => name.startsWith('legacy.')).length, 26)
  for (const method of ['fork', 'observeEvent', 'observeProjections', 'projections', 'state', 'observeState', 'wait', 'follow']) {
    assert.equal(calls.filter(([name]) => name === `legacy.${method}`).length, 2)
  }
  await runtime.stop()
  assert.equal(kernelCalls.stop, 1)
})

test('Cordis workspace directory resolution never falls back to the default for an invalid workspace', () => {
  let registry = { get: () => ({ defaultEnvironmentId: 'env:1' }) }
  const host = createWebAcpHost({ ctx: { get: key => key === 'workspaceRegistry' ? registry : undefined } })
  assert.throws(() => host.workspaceCwd('workspace:1'), /Workspace directory resolution is unavailable/)
  registry = { archivedSessionIds: ['session:1'] }
  assert.equal(host.canReuseBlankSession({ sessionId: 'session:1', workspaceId: 'workspace:1' }), false)
  registry = {
    get: () => ({ defaultEnvironmentId: 'env:1', sessionIds: ['session:1'] }),
    environments: { mainDirectory: id => id === 'env:1' ? '/workspace/one' : undefined },
  }
  assert.equal(host.workspaceCwd('workspace:1'), '/workspace/one')
  assert.equal(host.canReuseBlankSession({ sessionId: 'session:1', workspaceId: 'workspace:1' }), true)
})
