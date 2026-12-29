import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CapabilityError, CONTRACT_VERSION, ProductCore, ProductSecurity, createProductEvent, operationHashOf } from '../src/index.mjs'
import { FakeProductKernel } from './fixtures/fake-engine.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const workRoot = join(repoRoot, '.work')

function makeCore(t, options = {}) {
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'product-core-test-'))
  const kernel = new FakeProductKernel({ sideEffectRoot: root })
  const host = options.host ?? {
    openDataDirectory: () => {},
    checkRuntimeVersion: () => '0.4.0-rc.1',
    getLocale: () => 'zh-CN',
  }
  const core = new ProductCore({ adapter: kernel, host, security: options.security })
  t.after(async () => {
    await core.stop()
    rmSync(root, { recursive: true, force: true })
  })
  return { core, kernel, root }
}

test('concurrent startup reserves the kernel until shutdown or failed initialization cleanup', async t => {
  const { core, kernel } = makeCore(t)
  const other = makeCore(t).core
  const init = kernel.initialize.bind(kernel)
  let calls = 0
  kernel.initialize = async () => { calls++; return init() }
  const first = core.start()
  assert.equal(core.start(), first)
  await assert.rejects(other.start(), /Single execution kernel/)
  await first
  assert.equal(calls, 1)
  const closing = core.stop()
  assert.equal(core.stop(), closing)
  await closing
  kernel.initialize = async () => { throw new Error('Initialization failed') }
  await assert.rejects(core.start(), /Initialization failed/)
  await other.start()
})

test('native Web compatibility operations use one replaceable ProductCore adapter', async () => {
  const calls = []
  const createAdapter = label => ({
    kernelId: label,
    webSessionSurface: true,
    async initialize() {
      return { kernelId: label, capabilities: [{ id: 'web.session.operations', status: 'supported' }] }
    },
    start() {},
    stop() {},
    invokeWebSessionOperation(method, args) {
      calls.push({ label, method, args })
      if (method === 'follow') return (async function* () { yield { label } })()
      return { label, method }
    },
  })

  const first = new ProductCore({ adapter: createAdapter('first') })
  try {
    await first.start()
    assert.deepEqual(first.invokeWebSessionOperation('listSessions', { cursor: 'next' }), {
      label: 'first',
      method: 'listSessions',
    })
    assert.deepEqual(calls[0], {
      label: 'first',
      method: 'listSessions',
      args: [{ cursor: 'next' }],
    })
    assert.deepEqual(await Array.fromAsync(first.invokeWebSessionOperation('follow', { sessionId: 's1' })), [
      { label: 'first' },
    ])
    assert.throws(
      () => first.invokeWebSessionOperation('executeCommand', 'not allowed'),
      /Undeclared native Web session operation/,
    )
  } finally {
    await first.stop()
  }

  const replacement = new ProductCore({ adapter: createAdapter('replacement') })
  try {
    await replacement.start()
    assert.deepEqual(replacement.invokeWebSessionOperation('listSessions'), {
      label: 'replacement',
      method: 'listSessions',
    })
    assert.equal(calls.at(-1).label, 'replacement')
  } finally {
    await replacement.stop()
  }
})

test('request idempotency is scoped, payload bound, and concurrent safe', async t => {
  const { core, kernel } = makeCore(t)
  let created = 0
  let submitted = 0
  const create = kernel.createSession.bind(kernel)
  const submit = kernel.submitPrompt.bind(kernel)
  kernel.createSession = async request => {
    created++
    await Promise.resolve()
    return create(request)
  }
  kernel.submitPrompt = async request => {
    submitted++
    return submit(request)
  }
  await core.start()
  const [first, duplicate] = await Promise.all([
    core.createSession({ cwd: 'a', requestId: 'same-create' }),
    core.createSession({ cwd: 'a', requestId: 'same-create' }),
  ])
  assert.equal(first, duplicate)
  assert.equal(created, 1)
  await assert.rejects(core.createSession({ cwd: 'b', requestId: 'same-create' }), /payload changed/)
  const another = await core.createSession({ cwd: 'a', requestId: 'other-create' })
  assert.notEqual(another.sessionId, first.sessionId)

  const [one, two] = await Promise.all([
    core.submitPrompt({ sessionId: first.sessionId, requestId: 'prompt', prompt: 'first' }),
    core.submitPrompt({ sessionId: first.sessionId, requestId: 'prompt', prompt: 'first' }),
  ])
  assert.equal(one, two)
  assert.equal(submitted, 1)
  await assert.rejects(core.submitPrompt({ sessionId: first.sessionId, requestId: 'prompt', prompt: 'changed' }), /payload changed/)
  const sibling = await core.submitPrompt({ sessionId: another.sessionId, requestId: 'prompt', prompt: 'first' })
  assert.equal(submitted, 2)
  assert.notEqual(sibling.runId, one.runId)
  await core.cancel(one.runId)
  await core.cancel(sibling.runId)
})

test('session queue drains FIFO after terminal states with idempotency and bounds', async t => {
  const { core } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'queue-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  async function waitFor(predicate, label) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const match = events.find(predicate)
      if (match) return match
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error(`Timed out waiting for ${label}`)
  }

  const first = await core.submitPrompt({ sessionId, requestId: 'q-first', prompt: 'first' })
  const second = await core.queuePrompt({ sessionId, requestId: 'q-second', prompt: 'second', mode: 'queue' })
  assert.deepEqual(second, { queued: true, requestId: 'q-second', position: 1 })
  assert.deepEqual(await core.queuePrompt({ sessionId, requestId: 'q-second', prompt: 'second', mode: 'queue' }), second)
  await assert.rejects(core.queuePrompt({ sessionId, requestId: 'q-second', prompt: 'changed' }), /payload changed/)
  await assert.rejects(core.submitPrompt({ sessionId, requestId: 'q-second', prompt: 'second' }), /already queued/)
  assert.deepEqual(await core.queuePrompt({ sessionId, requestId: 'q-third', prompt: 'third' }), {
    queued: true, requestId: 'q-third', position: 2,
  })

  await core.resolveApproval({ requestId: `${sessionId}:q-first`, decision: 'allow_once' })
  const secondApproval = await waitFor(event => event.type === 'approval.request'
    && event.payload.requestId === `${sessionId}:q-second`, 'second queued run')
  assert.equal(events.some(event => event.type === 'approval.request'
    && event.payload.requestId === `${sessionId}:q-third`), false)
  const firstTerminal = events.find(event => event.type === 'run.state' && event.runId === first.runId)
  assert.equal(firstTerminal.payload.state, 'idle')
  assert.ok(events.indexOf(firstTerminal) < events.indexOf(secondApproval))

  await core.resolveApproval({ requestId: secondApproval.payload.requestId, decision: 'deny' })
  const thirdApproval = await waitFor(event => event.type === 'approval.request'
    && event.payload.requestId === `${sessionId}:q-third`, 'third queued run')
  await core.resolveApproval({ requestId: thirdApproval.payload.requestId, decision: 'allow_once' })
  await waitFor(event => event.type === 'run.state' && event.payload.state === 'idle'
    && event.seq > thirdApproval.seq, 'third terminal state')

  const idle = await core.queuePrompt({ sessionId, requestId: 'q-idle', prompt: 'immediate' })
  assert.equal(idle.queued, false)
  assert.ok(idle.runId)
  await core.resolveApproval({ requestId: `${sessionId}:q-idle`, decision: 'deny' })
  await waitFor(event => event.type === 'run.state' && event.runId === idle.runId, 'immediate terminal state')

  const active = await core.submitPrompt({ sessionId, requestId: 'q-bound', prompt: 'bound' })
  assert.ok(active.runId)
  for (let index = 0; index < 16; index++) {
    const ack = await core.queuePrompt({ sessionId, requestId: `q-fill-${index}`, prompt: `fill-${index}` })
    assert.equal(ack.position, index + 1)
  }
  await assert.rejects(core.queuePrompt({ sessionId, requestId: 'q-overflow', prompt: 'overflow' }), /queue is full/)
  await core.resolveApproval({ requestId: `${sessionId}:q-bound`, decision: 'deny' })
  await waitFor(event => event.type === 'approval.request' && event.payload.requestId === `${sessionId}:q-fill-0`, 'fill queue drain')
})

test('declared steer capability routes only to an explicit adapter operation', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'steer-create' })
  const calls = []
  kernel.steerPrompt = async payload => {
    calls.push(payload)
    return { accepted: true, mode: 'steer' }
  }
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'steer-unsupported', prompt: 'pivot', mode: 'steer' }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'session.steer',
  )
  assert.equal(calls.length, 0)
  kernel.capabilities.push({ id: 'session.steer', status: 'supported', limits: { midTurn: true, adapterOperation: 'steerPrompt' } })
  await core.refreshCapabilities()
  assert.deepEqual(await core.queuePrompt({
    sessionId, requestId: 'steer-supported', prompt: 'pivot', mode: 'steer',
  }), { accepted: true, mode: 'steer' })
  assert.deepEqual(calls, [{ sessionId, requestId: 'steer-supported', prompt: 'pivot' }])
  kernel.steerPrompt = undefined
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'steer-missing-method', prompt: 'pivot', mode: 'steer' }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'session.steer',
  )
})

test('declared raw delta capability streams validated raw frames only', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'raw-create' })
  assert.throws(
    () => core.openRawDelta({ sessionId }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'session.liveDelta',
  )
  let calls = 0
  const rawEvent = proposed => createProductEvent({
    sessionId, eventId: 'raw-1', seq: 1, type: 'message.delta',
    payload: { messageId: 'm1', role: 'assistant', delta: 'chunk', raw: true, ...proposed },
    occurredAt: new Date().toISOString(),
  })
  kernel.openRawDelta = ({ afterSeq, signal }) => {
    calls++
    assert.equal(afterSeq, 0)
    assert.equal(signal, undefined)
    return (async function* rawStream() {
      yield rawEvent({})
    })()
  }
  kernel.capabilities.push({ id: 'session.liveDelta', status: 'supported' })
  await core.refreshCapabilities()
  const frames = []
  for await (const frame of core.openRawDelta({ sessionId })) frames.push(frame)
  assert.equal(calls, 1)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].payload.delta, 'chunk')
  assert.equal(frames[0].payload.raw, true)
  const aborted = new AbortController()
  aborted.abort()
  assert.throws(() => core.openRawDelta({ sessionId, signal: aborted.signal }),
    error => error.name === 'AbortError')
  assert.equal(calls, 1)

  kernel.openRawDelta = async function* malformedStream() {
    yield rawEvent({ raw: false })
  }
  await assert.rejects((async () => {
    for await (const _ of core.openRawDelta({ sessionId })) { /* consume */ }
  })(), /Malformed raw delta event/)

  kernel.openRawDelta = async function* duplicateSequence() {
    yield rawEvent({})
    yield createProductEvent({
      sessionId, eventId: 'raw-2', seq: 1, type: 'message.delta',
      payload: { messageId: 'm1', role: 'assistant', delta: 'duplicate-seq', raw: true },
      occurredAt: new Date().toISOString(),
    })
  }
  await assert.rejects((async () => {
    for await (const _ of core.openRawDelta({ sessionId })) { /* consume */ }
  })(), /Raw delta sequence must increase/)

  kernel.openRawDelta = async function* duplicateEventId() {
    yield rawEvent({})
    yield createProductEvent({
      sessionId, eventId: 'raw-1', seq: 2, type: 'message.delta',
      payload: { messageId: 'm1', role: 'assistant', delta: 'duplicate-id', raw: true },
      occurredAt: new Date().toISOString(),
    })
  }
  await assert.rejects((async () => {
    for await (const _ of core.openRawDelta({ sessionId })) { /* consume */ }
  })(), /Raw delta sequence must increase/)

  kernel.capabilities.find(item => item.id === 'session.liveDelta').status = 'temporarily-unavailable'
  kernel.capabilities.find(item => item.id === 'session.liveDelta').reason = 'provider raw deltas disabled'
  await core.refreshCapabilities()
  assert.throws(
    () => core.openRawDelta({ sessionId }),
    error => error instanceof CapabilityError && error.status === 'temporarily-unavailable' && error.capability === 'session.liveDelta',
  )
})

test('queued dispatch failure emits error event and leaves the session usable', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'queue-failure-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  async function waitFor(predicate, label) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const match = events.find(predicate)
      if (match) return match
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error(`Timed out waiting for ${label}`)
  }
  await core.submitPrompt({ sessionId, requestId: 'q-first', prompt: 'first' })
  kernel.failNextSubmit = 'kernel refused queued prompt'
  assert.deepEqual(await core.queuePrompt({ sessionId, requestId: 'q-fail', prompt: 'broken' }), {
    queued: true, requestId: 'q-fail', position: 1,
  })
  await core.resolveApproval({ requestId: `${sessionId}:q-first`, decision: 'deny' })
  const failure = await waitFor(event => event.type === 'error', 'queue dispatch error')
  assert.equal(failure.payload.code, 'queue.dispatch_failed')
  assert.equal(failure.payload.retryable, false)
  assert.match(failure.payload.message, /kernel refused queued prompt/)
  const after = await core.queuePrompt({ sessionId, requestId: 'q-after-fail', prompt: 'ok' })
  assert.equal(after.queued, false)
  assert.ok(after.runId)
  await core.resolveApproval({ requestId: `${sessionId}:q-after-fail`, decision: 'deny' })
  await waitFor(event => event.type === 'run.state' && event.runId === after.runId, 'recovered terminal state')
})

test('queued dispatch failure continues with later queued prompts', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'queue-continue-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  async function waitFor(predicate, label) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const match = events.find(predicate)
      if (match) return match
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error(`Timed out waiting for ${label}`)
  }
  const first = await core.submitPrompt({ sessionId, requestId: 'q-continue-first', prompt: 'first' })
  kernel.failNextSubmit = 'first queued prompt failed'
  assert.deepEqual(await core.queuePrompt({ sessionId, requestId: 'q-continue-fail', prompt: 'broken' }), {
    queued: true, requestId: 'q-continue-fail', position: 1,
  })
  assert.deepEqual(await core.queuePrompt({ sessionId, requestId: 'q-continue-second', prompt: 'second' }), {
    queued: true, requestId: 'q-continue-second', position: 2,
  })
  await core.resolveApproval({ requestId: `${sessionId}:q-continue-first`, decision: 'deny' })
  const failure = await waitFor(event => event.type === 'error' && event.payload.code === 'queue.dispatch_failed',
    'queue dispatch error')
  assert.match(failure.payload.message, /first queued prompt failed/)
  const nextApproval = await waitFor(event => event.type === 'approval.request'
    && event.payload.requestId === `${sessionId}:q-continue-second`, 'next queued prompt dispatch')
  assert.ok(nextApproval.runId !== first.runId)
  await core.resolveApproval({ requestId: nextApproval.payload.requestId, decision: 'deny' })
  const nextTerminal = await waitFor(event => event.type === 'run.state' && event.runId === nextApproval.runId,
    'next queued prompt terminal')
  assert.equal(nextTerminal.payload.state, 'cancelled')
})

test('queue dispatch failures keep kernel sequence aligned across later queued prompts', async t => {
  const { core, kernel } = makeCore(t)
  let submits = 0
  const originalSubmit = kernel.submitPrompt.bind(kernel)
  kernel.submitPrompt = async params => {
    submits++
    if (submits >= 2 && submits <= 5) throw new Error(`queued failure ${submits - 1}`)
    return originalSubmit(params)
  }
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'queue-seq-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  async function waitFor(predicate, label) {
    for (let attempt = 0; attempt < 500; attempt++) {
      const match = events.find(predicate)
      if (match) return match
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error(`Timed out waiting for ${label}`)
  }
  const first = await core.submitPrompt({ sessionId, requestId: 'queue-seq-first', prompt: 'first' })
  await core.queuePrompt({ sessionId, requestId: 'queue-seq-fail-1', prompt: 'fail-1' })
  await core.queuePrompt({ sessionId, requestId: 'queue-seq-fail-2', prompt: 'fail-2' })
  await core.queuePrompt({ sessionId, requestId: 'queue-seq-fail-3', prompt: 'fail-3' })
  await core.queuePrompt({ sessionId, requestId: 'queue-seq-fail-4', prompt: 'fail-4' })
  await core.queuePrompt({ sessionId, requestId: 'queue-seq-ok', prompt: 'ok' })
  await core.resolveApproval({ requestId: `${sessionId}:queue-seq-first`, decision: 'deny' })
  const failures = []
  for (let attempt = 0; attempt < 500; attempt++) {
    const found = events.filter(event => event.type === 'error' && event.payload.code === 'queue.dispatch_failed')
    if (found.length >= 4) { failures.push(...found.slice(0, 4)); break }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(failures.length, 4)
  assert.deepEqual(failures.map(event => event.payload.message), [
    'queued failure 1', 'queued failure 2', 'queued failure 3', 'queued failure 4',
  ])
  const nextApproval = await waitFor(event => event.type === 'approval.request'
    && event.payload.requestId === `${sessionId}:queue-seq-ok`, 'fifth queued prompt after four failures')
  assert.notEqual(nextApproval.runId, first.runId)
  await core.resolveApproval({ requestId: nextApproval.payload.requestId, decision: 'deny' })
  const nextTerminal = await waitFor(event => event.type === 'run.state' && event.runId === nextApproval.runId,
    'terminal after four failed dispatches')
  assert.equal(nextTerminal.payload.state, 'cancelled')
  for (let index = 1; index < events.length; index++) {
    assert.equal(events[index].seq, events[index - 1].seq + 1, `event sequence gap at ${index}`)
  }
})

function collect(core, sessionId, afterSeq = 0) {
  const events = []
  const unsubscribe = core.subscribe(sessionId, afterSeq, event => events.push(event))
  return { events, unsubscribe }
}

test('first slice: create, submit, stream, approve and terminal state', async t => {
  const { core, root } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'create-1' })
  const received = collect(core, sessionId)
  t.after(received.unsubscribe)
  const { runId } = await core.submitPrompt({ sessionId, requestId: 'prompt-1', prompt: 'write a file' })
  assert.ok(runId)
  const approval = received.events.find(event => event.type === 'approval.request')
  assert.ok(approval, 'approval request must be emitted before tool result')
  assert.equal(approval.payload.requestId, `${sessionId}:prompt-1`)
  assert.equal(received.events.findIndex(event => event.type === 'tool.request')
    < received.events.findIndex(event => event.type === 'approval.request'), true)
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  const decision = await core.resolveApproval({ requestId: approval.payload.requestId, decision: 'allow_once' })
  assert.equal(decision.accepted, true)
  assert.equal(existsSync(`${root}/side-effect.marker`), true)
  assert.deepEqual(received.events.map(event => event.type), [
    'message.delta', 'message.commit', 'tool.request', 'approval.request',
    'tool.finish', 'run.state',
  ])
  for (let index = 1; index < received.events.length; index++) {
    assert.equal(received.events[index].seq, received.events[index - 1].seq + 1)
    assert.equal(received.events[index].contractVersion, CONTRACT_VERSION)
  }
})

test('deny, cancel and revoked grant leave zero side effects', async t => {
  const { core, kernel, root } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'create-2' })
  const approvalIdOf = requestId => `${sessionId}:${requestId}`
  await core.submitPrompt({ sessionId, requestId: 'deny-1', prompt: 'denied write' })
  const denied = await core.resolveApproval({ requestId: approvalIdOf('deny-1'), decision: 'deny' })
  assert.equal(denied.accepted, false)
  assert.equal(existsSync(`${root}/side-effect.marker`), false)

  const { runId } = await core.submitPrompt({ sessionId, requestId: 'cancel-1', prompt: 'cancelled write' })
  const cancelled = await core.cancel(runId)
  assert.equal(cancelled.terminalState, 'cancelled')
  assert.equal(existsSync(`${root}/side-effect.marker`), false)

  const cancelApprovalRun = await core.submitPrompt({ sessionId, requestId: 'cancel-approval-1', prompt: 'cancel approval write' })
  const cancelledApproval = await core.resolveApproval({
    requestId: approvalIdOf('cancel-approval-1'), decision: 'cancel',
  })
  assert.deepEqual(cancelledApproval, { accepted: false, decision: 'cancelled' })
  const cancelledApprovalTerminal = core.historyPage(sessionId, 0, 1000)
    .find(event => event.type === 'run.state' && event.runId === cancelApprovalRun.runId)
  assert.equal(cancelledApprovalTerminal?.payload.state, 'cancelled')
  await assert.rejects(
    core.resolveApproval({ requestId: approvalIdOf('cancel-approval-1'), decision: 'allow_once' }),
    /no longer pending/,
  )
  assert.equal(existsSync(`${root}/side-effect.marker`), false)

  const revokedRun = await core.submitPrompt({ sessionId, requestId: 'revoke-1', prompt: 'revoked write' })
  const revokedRequest = approvalIdOf('revoke-1')
  const revokedApproval = core.security.pendingApproval(revokedRequest)
  const granted = core.security.decide(revokedRequest, 'allow_once')
  assert.deepEqual(core.security.grantFor(granted.grantId), {
    requestId: revokedRequest,
    approvalId: revokedApproval.approvalId,
    sessionId,
    runId: revokedRun.runId,
    status: 'granted',
  })
  assert.deepEqual(await core.revokeGrant(granted.grantId), { revoked: true, grantId: granted.grantId })
  assert.equal(kernel.revokedGrants.has(granted.grantId), true)
  assert.equal(core.security.verifyGrant({
    grantId: granted.grantId, requestId: revokedRequest,
    runId: revokedRun.runId, operationHash: revokedApproval.operationHash,
  }), false)
  await assert.rejects(
    core.resolveApproval({ requestId: revokedRequest, decision: 'allow_once' }),
    /no longer pending/,
  )
  const revokedTerminal = core.historyPage(sessionId, 0, 1000)
    .find(event => event.type === 'run.state' && event.runId === revokedRun.runId)
  assert.equal(revokedTerminal?.payload.state, 'cancelled')
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
})

test('grant revocation fails closed without an adapter operation and keeps local grants revoked on kernel errors', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'revoke-boundary-create' })
  const terminalFor = runId => core.historyPage(sessionId, 0, 1000)
    .find(event => event.type === 'run.state' && event.runId === runId)

  const first = await core.submitPrompt({ sessionId, requestId: 'revoke-boundary-1', prompt: 'one' })
  const firstRequest = `${sessionId}:revoke-boundary-1`
  const firstApproval = core.security.pendingApproval(firstRequest)
  const firstGrant = core.security.decide(firstRequest, 'allow_once')
  await assert.rejects(core.revokeGrant({ grantId: '' }), /grantId is required/)
  kernel.revokeGrant = undefined
  await assert.rejects(
    core.revokeGrant(firstGrant.grantId),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'approval.revoke',
  )
  assert.equal(core.security.verifyGrant({
    grantId: firstGrant.grantId, requestId: firstRequest,
    runId: first.runId, operationHash: firstApproval.operationHash,
  }), true)
  assert.equal(terminalFor(first.runId), undefined)
  await core.cancel(first.runId)

  const second = await core.submitPrompt({ sessionId, requestId: 'revoke-boundary-2', prompt: 'two' })
  const secondRequest = `${sessionId}:revoke-boundary-2`
  const secondApproval = core.security.pendingApproval(secondRequest)
  const secondGrant = core.security.decide(secondRequest, 'allow_once')
  kernel.revokeGrant = FakeProductKernel.prototype.revokeGrant.bind(kernel)
  kernel.failRevoke = 'kernel refused revocation'
  await assert.rejects(core.revokeGrant(secondGrant.grantId), /kernel refused revocation/)
  assert.equal(core.security.verifyGrant({
    grantId: secondGrant.grantId, requestId: secondRequest,
    runId: second.runId, operationHash: secondApproval.operationHash,
  }), false)
  assert.equal(terminalFor(second.runId)?.payload.state, 'cancelled')

  const third = await core.submitPrompt({ sessionId, requestId: 'revoke-boundary-3', prompt: 'three' })
  const thirdRequest = `${sessionId}:revoke-boundary-3`
  const thirdApproval = core.security.pendingApproval(thirdRequest)
  const thirdGrant = core.security.decide(thirdRequest, 'allow_once')
  kernel.revokeGrant = async ({ grantId }) => ({ revoked: false, grantId })
  await assert.rejects(core.revokeGrant(thirdGrant.grantId), /not acknowledged/)
  assert.equal(core.security.verifyGrant({
    grantId: thirdGrant.grantId, requestId: thirdRequest,
    runId: third.runId, operationHash: thirdApproval.operationHash,
  }), false)
  assert.equal(terminalFor(third.runId)?.payload.state, 'cancelled')

  const fourth = await core.submitPrompt({ sessionId, requestId: 'revoke-boundary-4', prompt: 'four' })
  const fourthRequest = `${sessionId}:revoke-boundary-4`
  const fourthApproval = core.security.pendingApproval(fourthRequest)
  const fourthGrant = core.security.decide(fourthRequest, 'allow_once')
  kernel.revokeGrant = async ({ grantId }) => ({ revoked: true, grantId: `${grantId}:other` })
  await assert.rejects(core.revokeGrant(fourthGrant.grantId), /not acknowledged/)
  assert.equal(core.security.verifyGrant({
    grantId: fourthGrant.grantId, requestId: fourthRequest,
    runId: fourth.runId, operationHash: fourthApproval.operationHash,
  }), false)
  assert.equal(terminalFor(fourth.runId)?.payload.state, 'cancelled')

  const fifth = await core.submitPrompt({ sessionId, requestId: 'revoke-boundary-5', prompt: 'five' })
  const fifthRequest = `${sessionId}:revoke-boundary-5`
  const fifthApproval = core.security.pendingApproval(fifthRequest)
  const fifthGrant = core.security.decide(fifthRequest, 'allow_once')
  let removedCapabilityCalls = 0
  kernel.revokeGrant = async ({ grantId }) => {
    removedCapabilityCalls++
    return { revoked: true, grantId }
  }
  kernel.capabilities = kernel.capabilities.filter(item => item.id !== 'approval.revoke')
  await core.refreshCapabilities()
  await assert.rejects(
    core.revokeGrant(fifthGrant.grantId),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'approval.revoke',
  )
  assert.equal(removedCapabilityCalls, 0)
  assert.equal(core.security.verifyGrant({
    grantId: fifthGrant.grantId, requestId: fifthRequest,
    runId: fifth.runId, operationHash: fifthApproval.operationHash,
  }), true)
  assert.equal(terminalFor(fifth.runId), undefined)
  await core.cancel(fifth.runId)

  const sixth = await core.submitPrompt({ sessionId, requestId: 'revoke-boundary-6', prompt: 'six' })
  const sixthRequest = `${sessionId}:revoke-boundary-6`
  const sixthApproval = core.security.pendingApproval(sixthRequest)
  const sixthGrant = core.security.decide(sixthRequest, 'allow_once')
  kernel.capabilities.push({ id: 'approval.revoke', status: 'supported' })
  kernel.setCapability('run.cancel', 'unsupported', 'cancel disabled')
  await core.refreshCapabilities()
  kernel.revokeGrant = FakeProductKernel.prototype.revokeGrant.bind(kernel)
  await assert.rejects(core.revokeGrant(sixthGrant.grantId), /Revocation cleanup failed: Capability run.cancel is unsupported/)
  assert.equal(kernel.revokedGrants.has(sixthGrant.grantId), true)
  assert.equal(core.security.verifyGrant({
    grantId: sixthGrant.grantId, requestId: sixthRequest,
    runId: sixth.runId, operationHash: sixthApproval.operationHash,
  }), false)
  assert.equal(terminalFor(sixth.runId), undefined)
  kernel.setCapability('run.cancel', 'supported')
  await core.refreshCapabilities()
  assert.equal((await core.cancel(sixth.runId)).terminalState, 'cancelled')
  assert.equal(terminalFor(sixth.runId)?.payload.state, 'cancelled')

  const seventh = await core.submitPrompt({ sessionId, requestId: 'revoke-boundary-7', prompt: 'seven' })
  const seventhRequest = `${sessionId}:revoke-boundary-7`
  const seventhApproval = core.security.pendingApproval(seventhRequest)
  const seventhGrant = core.security.decide(seventhRequest, 'allow_once')
  kernel.setCapability('run.cancel', 'unsupported', 'cleanup disabled')
  await core.refreshCapabilities()
  kernel.failRevoke = 'ack failed'
  await assert.rejects(
    core.revokeGrant(seventhGrant.grantId),
    error => /ack failed/.test(error.message) && /Revocation cleanup failed: Capability run.cancel is unsupported/.test(error.message),
  )
  assert.equal(core.security.verifyGrant({
    grantId: seventhGrant.grantId, requestId: seventhRequest,
    runId: seventh.runId, operationHash: seventhApproval.operationHash,
  }), false)
  assert.equal(terminalFor(seventh.runId), undefined)
  kernel.setCapability('run.cancel', 'supported')
  await core.refreshCapabilities()
  assert.equal((await core.cancel(seventh.runId)).terminalState, 'cancelled')
})

test('stop revokes pending approvals and grants and rejects operations after shutdown', async t => {
  const { core, kernel, root } = makeCore(t)
  await core.start()
  const first = await core.createSession({ requestId: 'stop-first-create' })
  const second = await core.createSession({ requestId: 'stop-second-create' })
  const active = await core.submitPrompt({
    sessionId: first.sessionId, requestId: 'stop-active', prompt: 'pending approval',
  })
  assert.ok(active.runId)
  assert.deepEqual(await core.queuePrompt({
    sessionId: first.sessionId, requestId: 'stop-queued', prompt: 'must not drain after stop',
  }), { queued: true, requestId: 'stop-queued', position: 1 })
  const pendingRequest = `${first.sessionId}:stop-active`
  const pendingApproval = core.security.pendingApproval(pendingRequest)
  assert.ok(pendingApproval)

  const grantedRun = await core.submitPrompt({
    sessionId: second.sessionId, requestId: 'stop-granted', prompt: 'unconsumed grant',
  })
  const grantedRequest = `${second.sessionId}:stop-granted`
  const grantedApproval = core.security.pendingApproval(grantedRequest)
  const grant = core.security.decide(grantedRequest, 'allow_once')

  await core.stop()
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  assert.equal(core.security.pendingApproval(pendingRequest), undefined)
  assert.throws(() => core.security.decide(pendingRequest, 'allow_once'), /no longer pending/)
  assert.equal(core.security.verifyGrant({
    grantId: grant.grantId, requestId: grantedRequest,
    runId: grantedRun.runId, operationHash: grantedApproval.operationHash,
  }), false)
  await assert.rejects(
    core.resolveApproval({ requestId: pendingRequest, decision: 'allow_once' }),
    /ProductCore is not started/,
  )
  await assert.rejects(
    core.submitPrompt({ sessionId: first.sessionId, requestId: 'after-stop', prompt: 'blocked' }),
    /ProductCore is not started/,
  )
  await assert.rejects(core.queuePrompt({ sessionId: first.sessionId, requestId: 'after-stop-q', prompt: 'blocked' }),
    /ProductCore is not started/)
  await assert.rejects(core.revokeGrant(grant.grantId), /ProductCore is not started/)
  assert.throws(() => core.openRawDelta({ sessionId: first.sessionId }), /ProductCore is not started/)
  assert.equal(kernel.revokedGrants.has(grant.grantId), false)
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
})

test('stop blocks late approvals and rejects concurrent operations during cleanup', async t => {
  const { core, kernel, root } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'stop-race-create' })
  const active = await core.submitPrompt({ sessionId, requestId: 'stop-race-active', prompt: 'active' })
  await core.queuePrompt({ sessionId, requestId: 'stop-race-queued', prompt: 'queued' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  const lateRequestId = 'late-approval-during-stop'
  const originalStop = kernel.stop.bind(kernel)
  let releaseStop
  const stopGate = new Promise(resolve => { releaseStop = resolve })
  kernel.stop = async () => {
    kernel.emitDurable(sessionId, 'approval.request', {
      approvalId: 'approval:late',
      requestId: lateRequestId,
      toolCallId: 'tool:late',
      scope: 'fs.write',
      target: 'late-target',
      operationHash: 'late-operation-hash',
      expiresAt: Date.now() + 60_000,
    }, 'late-run')
    kernel.emitDurable(sessionId, 'run.state', { runId: active.runId, state: 'idle' }, active.runId)
    await stopGate
    return originalStop()
  }
  const stopping = core.stop()
  assert.throws(() => core.subscribe(sessionId, 0, () => {}), /ProductCore is stopping/)
  await assert.rejects(
    core.submitPrompt({ sessionId, requestId: 'stop-race-blocked', prompt: 'blocked' }),
    /ProductCore is stopping/,
  )
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'stop-race-blocked-q', prompt: 'blocked' }),
    /ProductCore is stopping/,
  )
  await assert.rejects(
    core.resolveApproval({ requestId: lateRequestId, decision: 'allow_once' }),
    /ProductCore is stopping/,
  )
  releaseStop()
  await stopping
  assert.equal(core.security.pendingApproval(lateRequestId), undefined)
  assert.throws(() => core.security.decide(lateRequestId, 'allow_once'), /Unknown approval request/)
  assert.equal(events.some(event => event.type === 'approval.request' && event.payload.requestId === lateRequestId), false)
  assert.equal(events.some(event => event.type === 'approval.request' && event.payload.requestId === `${sessionId}:stop-race-queued`), false)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(events.some(event => event.type === 'run.state' && event.runId === active.runId), false)
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  await assert.rejects(
    core.submitPrompt({ sessionId, requestId: 'stop-race-after', prompt: 'after' }),
    /ProductCore is not started/,
  )
})

test('stop cleanup failure still revokes approvals and blocks late registration', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'stop-fail-create' })
  const active = await core.submitPrompt({ sessionId, requestId: 'stop-fail-active', prompt: 'active' })
  const activeRequest = `${sessionId}:stop-fail-active`
  assert.ok(core.security.pendingApproval(activeRequest))
  const lateRequestId = 'late-approval-on-stop-failure'
  const originalStop = kernel.stop.bind(kernel)
  kernel.stop = async () => {
    kernel.emitDurable(sessionId, 'approval.request', {
      approvalId: 'approval:late-fail',
      requestId: lateRequestId,
      toolCallId: 'tool:late-fail',
      scope: 'fs.write',
      target: 'late-fail-target',
      operationHash: 'late-fail-operation-hash',
      expiresAt: Date.now() + 60_000,
    }, active.runId)
    throw new Error('adapter stop failed')
  }
  await assert.rejects(core.stop(), /adapter stop failed/)
  assert.equal(core.security.pendingApproval(activeRequest), undefined)
  assert.equal(core.security.pendingApproval(lateRequestId), undefined)
  await assert.rejects(core.submitPrompt({ sessionId, requestId: 'stop-fail-blocked', prompt: 'blocked' }),
    /ProductCore is not started/)
  kernel.stop = originalStop
  await core.stop()
})

test('pending revoke from an old lifecycle cannot cancel a restarted run', async t => {
  const { core, kernel, root } = makeCore(t)
  let submits = 0
  const originalSubmit = kernel.submitPrompt.bind(kernel)
  kernel.submitPrompt = async params => {
    submits++
    if (submits === 1) {
      const approvalRequestId = `${params.sessionId}:${params.requestId}`
      const target = `${root}/side-effect.marker`
      kernel.emitDurable(params.sessionId, 'approval.request', {
        approvalId: `approval:${approvalRequestId}`,
        requestId: approvalRequestId,
        toolCallId: `tool:${params.requestId}`,
        scope: 'fs.write',
        target,
        operationHash: operationHashOf({ toolName: 'fs.write', target, arguments: { prompt: params.prompt } }),
        expiresAt: Date.now() + 60_000,
      }, params.runId)
      throw new Error('old submit failed after approval')
    }
    return originalSubmit(params)
  }
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'restart-revoke-create' })
  const requestId = `${sessionId}:restart-revoke`
  await assert.rejects(
    core.submitPrompt({ sessionId, requestId: 'restart-revoke', prompt: 'same' }),
    /old submit failed after approval/,
  )
  const approval = core.security.pendingApproval(requestId)
  assert.ok(approval)
  const grant = core.security.decide(requestId, 'allow_once')
  const deferred = Promise.withResolvers()
  kernel.revokeGrant = () => deferred.promise
  const revoking = core.revokeGrant(grant.grantId)
  await core.stop()
  await core.start()
  const restarted = await core.submitPrompt({ sessionId, requestId: 'restart-revoke', prompt: 'same' })
  deferred.resolve({ revoked: true, grantId: grant.grantId })
  await assert.rejects(revoking, /ProductCore lifecycle changed/)
  const terminal = core.historyPage(sessionId, 0, 1000)
    .find(event => event.type === 'run.state' && event.runId === restarted.runId)
  assert.equal(terminal, undefined)
  assert.equal((await core.cancel(restarted.runId)).terminalState, 'cancelled')
})

test('queued microtask dispatch is blocked once stop begins', async t => {
  const { core, kernel, root } = makeCore(t)
  const dispatched = []
  const originalSubmit = kernel.submitPrompt.bind(kernel)
  kernel.submitPrompt = async params => {
    dispatched.push(params.requestId)
    return originalSubmit(params)
  }
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'queue-race-create' })
  const active = await core.submitPrompt({ sessionId, requestId: 'queue-race-active', prompt: 'active' })
  await core.queuePrompt({ sessionId, requestId: 'queue-race-queued', prompt: 'queued' })
  kernel.emitDurable(sessionId, 'run.state', { runId: active.runId, state: 'cancelled' }, active.runId)
  await Promise.resolve()
  const stopping = core.stop()
  await stopping
  assert.deepEqual(dispatched, ['queue-race-active'])
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  await assert.rejects(
    core.submitPrompt({ sessionId, requestId: 'queue-race-after', prompt: 'after' }),
    /ProductCore is not started/,
  )
})

test('late history replay after stop cannot register approvals', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'late-history-create' })
  const deferred = Promise.withResolvers()
  kernel.getSession = () => deferred.promise
  const reading = core.getSession(sessionId, 0)
  const stopping = core.stop()
  const lateRequestId = 'late-history-approval'
  const event = createProductEvent({
    sessionId,
    runId: 'late-history-run',
    eventId: `${sessionId}:late-history`,
    seq: 1,
    type: 'approval.request',
    payload: {
      approvalId: 'approval:late-history',
      requestId: lateRequestId,
      toolCallId: 'tool:late-history',
      scope: 'fs.write',
      target: 'late-history-target',
      operationHash: 'late-history-hash',
      expiresAt: Date.now() + 60_000,
    },
    occurredAt: new Date().toISOString(),
  })
  deferred.resolve({ sessionId, events: [event] })
  await stopping
  await assert.rejects(reading, /ProductCore is (stopping|not started)|ProductCore lifecycle changed/)
  assert.equal(core.security.pendingApproval(lateRequestId), undefined)
})

test('terminal run state revokes pending approvals and unconsumed grants', async t => {
  const { core, kernel, root } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'terminal-approval-create' })

  const first = await core.submitPrompt({ sessionId, requestId: 'terminal-approval-1', prompt: 'pending' })
  const firstRequest = `${sessionId}:terminal-approval-1`
  assert.ok(core.security.pendingApproval(firstRequest))
  kernel.emitDurable(sessionId, 'run.state', { runId: first.runId, state: 'cancelled' }, first.runId)
  assert.equal(core.security.pendingApproval(firstRequest), undefined)
  await assert.rejects(
    core.resolveApproval({ requestId: firstRequest, decision: 'allow_once' }),
    /no longer pending/,
  )
  assert.equal(existsSync(`${root}/side-effect.marker`), false)

  const second = await core.submitPrompt({ sessionId, requestId: 'terminal-approval-2', prompt: 'granted' })
  const secondRequest = `${sessionId}:terminal-approval-2`
  const secondApproval = core.security.pendingApproval(secondRequest)
  const grant = core.security.decide(secondRequest, 'allow_once')
  kernel.emitDurable(sessionId, 'run.state', { runId: second.runId, state: 'failed' }, second.runId)
  assert.equal(core.security.verifyGrant({
    grantId: grant.grantId,
    requestId: secondRequest,
    runId: second.runId,
    operationHash: secondApproval.operationHash,
  }), false)
  assert.equal(existsSync(`${root}/side-effect.marker`), false)

  const healthy = await core.submitPrompt({ sessionId, requestId: 'terminal-approval-3', prompt: 'healthy' })
  assert.ok(healthy.runId)
  await core.resolveApproval({ requestId: `${sessionId}:terminal-approval-3`, decision: 'deny' })
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
})

test('terminal revocation happens before subscribers and survives subscriber errors', async t => {
  const { core, kernel, root } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'terminal-order-create' })

  const first = await core.submitPrompt({ sessionId, requestId: 'terminal-order-1', prompt: 'pending' })
  const firstRequest = `${sessionId}:terminal-order-1`
  assert.ok(core.security.pendingApproval(firstRequest))
  let observedPending
  let decideError
  const unsubscribeFirst = core.subscribe(sessionId, 0, event => {
    if (event.type !== 'run.state' || event.runId !== first.runId) return
    observedPending = core.security.pendingApproval(firstRequest)
    try {
      core.security.decide(firstRequest, 'allow_once')
    } catch (error) {
      decideError = error
    }
    throw new Error('subscriber failed on terminal')
  })
  try {
    assert.throws(
      () => kernel.emitDurable(sessionId, 'run.state', { runId: first.runId, state: 'cancelled' }, first.runId),
      /subscriber failed on terminal/,
    )
  } finally {
    unsubscribeFirst()
  }
  assert.equal(observedPending, undefined)
  assert.match(decideError?.message ?? '', /no longer pending/)

  const second = await core.submitPrompt({ sessionId, requestId: 'terminal-order-2', prompt: 'granted' })
  const secondRequest = `${sessionId}:terminal-order-2`
  const secondApproval = core.security.pendingApproval(secondRequest)
  const grant = core.security.decide(secondRequest, 'allow_once')
  let grantResultDuringCallback
  const unsubscribeSecond = core.subscribe(sessionId, 0, event => {
    if (event.type !== 'run.state' || event.runId !== second.runId) return
    grantResultDuringCallback = core.security.verifyGrant({
      grantId: grant.grantId,
      requestId: secondRequest,
      runId: second.runId,
      operationHash: secondApproval.operationHash,
    })
  })
  try {
    kernel.emitDurable(sessionId, 'run.state', { runId: second.runId, state: 'failed' }, second.runId)
  } finally {
    unsubscribeSecond()
  }
  assert.equal(grantResultDuringCallback, false)
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
})

test('payload-only terminal releases the active run and drains queued prompts', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'payload-terminal-create' })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  const active = await core.submitPrompt({ sessionId, requestId: 'payload-terminal-active', prompt: 'active' })
  await core.queuePrompt({ sessionId, requestId: 'payload-terminal-queued', prompt: 'queued' })
  kernel.emitDurable(sessionId, 'run.state', { runId: active.runId, state: 'cancelled' })
  let queuedApproval
  for (let attempt = 0; attempt < 200; attempt++) {
    queuedApproval = events.find(event => event.type === 'approval.request'
      && event.payload.requestId === `${sessionId}:payload-terminal-queued`)
    if (queuedApproval) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(queuedApproval, 'payload-only terminal must release active run and drain queue')
  await core.resolveApproval({ requestId: queuedApproval.payload.requestId, decision: 'deny' })
})

test('model config operations are capability-gated, validated and fail closed', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'config-create' })
  const initial = await core.getConfigOptions({ sessionId })
  assert.equal(initial.configOptions[0].currentValue, 'fixture-a')
  const updated = await core.setConfigOption({ sessionId, configId: 'model', value: 'fixture-b' })
  assert.equal(updated.configOptions[0].currentValue, 'fixture-b')
  assert.equal((await core.getConfigOptions({ sessionId })).configOptions[0].currentValue, 'fixture-b')
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: 'model', value: 'missing' }),
    /Unsupported model option/,
  )
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: 'unknown', value: 'fixture-a' }),
    /Unknown config option/,
  )
  await assert.rejects(core.getConfigOptions({ sessionId: 'missing-session' }), /Unknown session/)
  kernel.getConfigOptions = () => ({ sessionId, configOptions: 'malformed' })
  await assert.rejects(core.getConfigOptions({ sessionId }), /Malformed config options result/)
  kernel.getConfigOptions = () => ({ sessionId: 'other-session', configOptions: [] })
  await assert.rejects(core.getConfigOptions({ sessionId }), /Malformed config options result/)
  kernel.getConfigOptions = () => ({ configOptions: [] })
  await assert.rejects(core.getConfigOptions({ sessionId }), /Malformed config options result/)
  kernel.getConfigOptions = undefined
  await assert.rejects(
    core.getConfigOptions({ sessionId }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'model.config',
  )
  kernel.setConfigOption = async () => ({ sessionId: 'other-session', configOptions: [] })
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: 'model', value: 'fixture-a' }),
    /Malformed config options result/,
  )
  kernel.setConfigOption = async () => ({ configOptions: [] })
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: 'model', value: 'fixture-a' }),
    /Malformed config options result/,
  )
  let setCalls = 0
  kernel.setConfigOption = async payload => { setCalls++; return { sessionId, configOptions: [] } }
  kernel.setCapability('model.config', 'unsupported', 'model configuration disabled')
  await core.refreshCapabilities()
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: 'model', value: 'fixture-a' }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'model.config',
  )
  assert.equal(setCalls, 0)
})

test('session.queue is unavailable when the adapter cannot emit kernel-sequenced errors', async t => {
  const { core, kernel } = makeCore(t)
  kernel.emitSessionError = undefined
  await core.start()
  const capabilities = Object.fromEntries(core.getCapabilities().map(item => [item.id, item]))
  assert.equal(capabilities['session.queue'].status, 'unsupported')
  assert.match(capabilities['session.queue'].reason, /queue failures/)
  const { sessionId } = await core.createSession({ requestId: 'queue-capability-create' })
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'queue-capability', prompt: 'blocked' }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'session.queue',
  )
})

test('duplicate active prompt is rejected without clobbering active run revocation cleanup', async t => {
  const { core } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'active-cleanup-create' })
  const first = await core.submitPrompt({ sessionId, requestId: 'active-cleanup-1', prompt: 'first' })
  const requestId = `${sessionId}:active-cleanup-1`
  const approval = core.security.pendingApproval(requestId)
  const grant = core.security.decide(requestId, 'allow_once')
  await assert.rejects(
    core.submitPrompt({ sessionId, requestId: 'active-cleanup-2', prompt: 'second' }),
    /already has an active run/,
  )
  assert.deepEqual(await core.revokeGrant(grant.grantId), { revoked: true, grantId: grant.grantId })
  const terminal = core.historyPage(sessionId, 0, 1000)
    .find(event => event.type === 'run.state' && event.runId === first.runId)
  assert.equal(terminal?.payload.state, 'cancelled')
  assert.equal(core.security.verifyGrant({
    grantId: grant.grantId, requestId, runId: first.runId, operationHash: approval.operationHash,
  }), false)
})

test('security binds grants to operation hash, expiry and pending state', async t => {
  const now = { value: 1_000_000 }
  const security = new ProductSecurity({ now: () => now.value })
  security.registerApproval({ requestId: 'a1', approvalId: 'ap1', runId: 'r1', operationHash: 'hash1', expiresAt: 2_000_000 })
  assert.throws(() => security.decide('a1', 'allow_once', { operationHash: 'hash2' }), /hash changed/)
  assert.equal(security.pendingApproval('a1'), undefined)
  assert.throws(() => security.decide('a1', 'allow_once'), /no longer pending/)

  security.registerApproval({ requestId: 'a2', approvalId: 'ap2', runId: 'r2', operationHash: 'hash2', expiresAt: 1_500_000 })
  const grant = security.decide('a2', 'allow_once')
  assert.equal(security.verifyGrant({ grantId: grant.grantId, requestId: 'a2' }), false)
  assert.equal(security.verifyGrant({ grantId: grant.grantId, requestId: 'a2', runId: 'r2', operationHash: 'hash2' }), true)
  assert.equal(security.verifyGrant({ grantId: grant.grantId, requestId: 'a2', runId: 'r2', operationHash: 'hash2' }), false)
  assert.equal(security.verifyGrant({ grantId: grant.grantId, requestId: 'a2', runId: 'other', operationHash: 'hash2' }), false)
  now.value = 1_500_001
  assert.equal(security.verifyGrant({ grantId: grant.grantId, requestId: 'a2', runId: 'r2', operationHash: 'hash2' }), false)
  assert.throws(() => security.registerApproval({
    requestId: 'a2', approvalId: 'ap2', runId: 'r2', operationHash: 'different', expiresAt: 3_000_000,
  }), /identity changed/)
})

test('capability status gates adapter calls and UI host capabilities are derived', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'create-3', cwd: 'a' })
  let adapterCalls = 0
  const originalSubmit = kernel.submitPrompt.bind(kernel)
  kernel.submitPrompt = async params => { adapterCalls++; return originalSubmit(params) }
  kernel.setCapability('session.submit', 'unsupported', 'disabled by product policy')
  await core.refreshCapabilities()
  await assert.rejects(
    core.submitPrompt({ sessionId, requestId: 'blocked', prompt: 'terminal' }),
    error => error instanceof CapabilityError && error.status === 'unsupported',
  )
  assert.equal(adapterCalls, 0)
  kernel.setCapability('session.submit', 'temporarily-unavailable', 'model not configured')
  await core.refreshCapabilities()
  await assert.rejects(
    core.submitPrompt({ sessionId, requestId: 'blocked-2', prompt: 'terminal' }),
    error => error instanceof CapabilityError && error.status === 'temporarily-unavailable',
  )
  assert.equal(adapterCalls, 0)
  const capabilities = Object.fromEntries(core.getCapabilities().map(item => [item.id, item]))
  const resumed = await core.resumeSession({ sessionId, cwd: 'a' })
  assert.equal(resumed.sessionId, sessionId)
  await assert.rejects(core.resumeSession({ sessionId, cwd: 'b' }), /does not match/)
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'steer-1', prompt: 'interrupt', mode: 'steer' }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'session.steer',
  )
  kernel.setCapability('session.queue', 'unsupported', 'queue disabled')
  kernel.setCapability('approval.revoke', 'unsupported', 'kernel cannot revoke')
  await core.refreshCapabilities()
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'queue-1', prompt: 'deferred' }),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'session.queue',
  )
  await assert.rejects(core.revokeGrant('grant:x'),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'approval.revoke')
  assert.equal(capabilities['workspace.terminal'].status, 'unsupported')
  assert.equal(capabilities['office.preview'].status, 'temporarily-unavailable')
  assert.equal(capabilities['host.pickDirectory'].status, 'unsupported')
  assert.equal(capabilities['host.openDataDirectory'].status, 'supported')
})

test('history recovery reads only missing events and rejects another session before delivery', async t => {
  const { core, kernel } = makeCore(t)
  let gap = []
  kernel.historyPage = (_, after, count) => gap.slice(0, count)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'recover' })
  const other = await core.createSession({ requestId: 'other' })
  const received = collect(core, sessionId)
  t.after(received.unsubscribe)
  const first = {
    contractVersion: CONTRACT_VERSION, sessionId, seq: 1, eventId: 'one', type: 'run.state',
    payload: { runId: 'replay', state: 'idle' }, occurredAt: new Date().toISOString(),
  }
  const second = { ...first, seq: 2, eventId: 'two' }
  gap = [{ ...first, sessionId: other.sessionId }]
  assert.throws(() => kernel.emitRaw(second), /Unrecoverable event gap/)
  assert.equal(received.events.length, 0)
  gap = [first, second]
  kernel.emitRaw(second)
  assert.deepEqual(received.events.map(event => event.seq), [1, 2])
})

test('event ordering: dedupe, post-commit delta, gap repair and cross-session rejection', async t => {
  const { core, kernel } = makeCore(t)
  await core.start()
  const { sessionId } = await core.createSession({ requestId: 'create-4' })
  const received = collect(core, sessionId)
  t.after(received.unsubscribe)

  const first = kernel.emitDurable(sessionId, 'message.commit', { messageId: 'm1', role: 'assistant', content: [] })
  kernel.emitRaw(first)
  kernel.emitRaw(first)
  assert.equal(received.events.length, 1)

  kernel.emitRaw({
    contractVersion: CONTRACT_VERSION,
    sessionId,
    eventId: 'late-delta',
    seq: 2,
    type: 'message.delta',
    payload: { messageId: 'm1', role: 'assistant', delta: 'late' },
    occurredAt: new Date().toISOString(),
  })
  assert.equal(received.events.length, 1, 'delta after commit must be ignored')

  const second = kernel.emitDurable(sessionId, 'run.state', { runId: 'r-late', state: 'idle' })
  const third = kernel.emitDurable(sessionId, 'run.state', { runId: 'r-late', state: 'idle' })
  assert.equal(third.seq, second.seq + 1)
  kernel.emitRaw(third)
  assert.equal(received.events.at(-1).seq, third.seq, 'seq gap must be repaired from historyPage')

  const futureEvents = []
  const cursor = core.historyPage(sessionId, 0, 100).at(-1)?.seq ?? 0
  const futureUnsubscribe = core.subscribe(sessionId, cursor, event => futureEvents.push(event))
  t.after(futureUnsubscribe)
  assert.equal(futureEvents.length, 0, 'subscribe must not replay events at or before afterSeq')
  kernel.emitDurable(sessionId, 'run.state', { runId: 'r-future', state: 'idle' })
  assert.equal(futureEvents.length, 1)

  assert.throws(() => kernel.emitRaw({
    contractVersion: CONTRACT_VERSION,
    sessionId: 'foreign-session',
    eventId: 'foreign-1',
    seq: 1,
    type: 'run.state',
    payload: { runId: 'foreign-run', state: 'idle' },
    occurredAt: new Date().toISOString(),
  }), /unknown session/)
})

test('single execution kernel enforcement', async t => {
  const first = makeCore(t)
  await first.core.start()
  const secondKernel = new FakeProductKernel()
  const secondCore = new ProductCore({ adapter: secondKernel })
  await assert.rejects(secondCore.start(), /Single execution kernel violation/)
  await first.core.stop()
  await secondCore.start()
  t.after(() => secondCore.stop())
  assert.equal(secondCore.kernelId, 'fake-product-kernel')
})
