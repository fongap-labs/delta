import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CONTRACT_VERSION, ProductCore } from '../../delta-core/src/index.mjs'
import { FakeProductKernel } from '../../delta-core/test/fixtures/fake-engine.mjs'
import {
  attachChannelProductHost,
  createChannelProductClient,
  createInProcessProductClient,
  createMemoryChannelPair,
} from '../src/product-transport.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const workRoot = join(repoRoot, '.work')

async function setup(t) {
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'product-transport-test-'))
  const kernel = new FakeProductKernel({ sideEffectRoot: root })
  const core = new ProductCore({ adapter: kernel, host: { checkRuntimeVersion: () => 'test' } })
  await core.start()
  t.after(async () => {
    await core.stop()
    rmSync(root, { recursive: true, force: true })
  })
  return { core, root, kernel }
}

test('in-process product client completes first slice without importing DSH', async t => {
  const { core, root } = await setup(t)
  const client = createInProcessProductClient(core)
  assert.equal(client.contractVersion, CONTRACT_VERSION)
  assert.equal(await client.getHost().checkRuntimeVersion(), 'test')
  const { sessionId } = await client.createSession({ requestId: 'transport-create' })
  const events = []
  const unsubscribe = client.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  await client.submitPrompt({ sessionId, requestId: 'transport-prompt', prompt: 'hello' })
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  const decision = await client.resolveApproval({ requestId: `${sessionId}:transport-prompt`, decision: 'allow_once' })
  assert.equal(decision.accepted, true)
  assert.equal(existsSync(`${root}/side-effect.marker`), true)
  assert.ok(events.some(event => event.type === 'run.state'))
  const resumed = await client.resumeSession({ sessionId, cwd: root })
  assert.equal(resumed.sessionId, sessionId)
  const queued = await client.queuePrompt({ sessionId, requestId: 'transport-queue', prompt: 'next' })
  assert.equal(queued.queued, false)
  assert.ok(queued.runId)
  await client.resolveApproval({ requestId: `${sessionId}:transport-queue`, decision: 'deny' })
  assert.ok(events.some(event => event.type === 'run.state' && event.runId === queued.runId))
})

test('channel product transport preserves streaming, approvals and capability errors', async t => {
  const { core, root, kernel } = await setup(t)
  const [hostChannel, clientChannel] = createMemoryChannelPair()
  const detach = attachChannelProductHost(core, hostChannel)
  t.after(detach)
  const client = createChannelProductClient(clientChannel)

  assert.equal((await client.getCapabilities()).some(item => item.id === 'session.submit'), true)
  const beforeCreate = await client.listSessions({})
  assert.deepEqual(beforeCreate.sessions, [])
  const { sessionId } = await client.createSession({ requestId: 'channel-create' })
  assert.equal((await client.listSessions({})).sessions.length, 1)
  assert.equal((await client.getConfigOptions({ sessionId })).configOptions[0].currentValue, 'fixture-a')
  assert.equal((await client.setConfigOption({ sessionId, configId: 'model', value: 'fixture-b' }))
    .configOptions[0].currentValue, 'fixture-b')
  const events = []
  const unsubscribe = await client.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)
  await client.submitPrompt({ sessionId, requestId: 'channel-prompt', prompt: 'channel write' })
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  const queued = await client.queuePrompt({ sessionId, requestId: 'channel-queue', prompt: 'channel queued', mode: 'queue' })
  assert.deepEqual(queued, { queued: true, requestId: 'channel-queue', position: 1 })
  assert.deepEqual(await client.queuePrompt({ sessionId, requestId: 'channel-queue', prompt: 'channel queued', mode: 'queue' }), queued)
  const queuedResume = await client.resumeSession({ sessionId, cwd: root })
  assert.equal(queuedResume.sessionId, sessionId)
  await client.resolveApproval({ requestId: `${sessionId}:channel-prompt`, decision: 'deny' })
  let queuedApproval
  for (let attempt = 0; attempt < 400; attempt++) {
    queuedApproval = events.find(event => event.type === 'approval.request'
      && event.payload.requestId === `${sessionId}:channel-queue`)
    if (queuedApproval) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(queuedApproval, 'queued prompt must be dispatched after terminal state')
  await client.resolveApproval({ requestId: queuedApproval.payload.requestId, decision: 'deny' })
  for (let attempt = 0; attempt < 200; attempt++) {
    if (events.some(event => event.type === 'run.state' && event.runId === queued.runId)) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok((await client.historyPage({ sessionId, afterSeq: 0, limit: 100 })).length >= 6)
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  assert.equal(events.find(event => event.type === 'run.state' && event.runId !== queued.runId)?.payload.state, 'cancelled')
  assert.equal(events.filter(event => event.type === 'run.state').at(-1).payload.state, 'cancelled')

  await client.submitPrompt({ sessionId, requestId: 'channel-fail-active', prompt: 'active before failure' })
  let activeApproval
  for (let attempt = 0; attempt < 200; attempt++) {
    activeApproval = events.find(event => event.type === 'approval.request'
      && event.payload.requestId === `${sessionId}:channel-fail-active`)
    if (activeApproval) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(activeApproval, 'active approval must arrive before queue failure scenario')
  kernel.failNextSubmit = 'channel refused queued prompt'
  assert.deepEqual(await client.queuePrompt({
    sessionId, requestId: 'channel-fail-queued', prompt: 'broken', mode: 'queue',
  }), { queued: true, requestId: 'channel-fail-queued', position: 1 })
  await client.resolveApproval({ requestId: activeApproval.payload.requestId, decision: 'deny' })
  let queueError
  for (let attempt = 0; attempt < 400; attempt++) {
    queueError = events.find(event => event.type === 'error' && event.payload.code === 'queue.dispatch_failed')
    if (queueError) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(queueError, 'channel transport must deliver queue dispatch failure')
  assert.equal(queueError.payload.retryable, false)
  assert.match(queueError.payload.message, /channel refused queued prompt/)
  const recovered = await client.queuePrompt({
    sessionId, requestId: 'channel-after-failure', prompt: 'recover', mode: 'queue',
  })
  assert.equal(recovered.queued, false)
  assert.ok(recovered.runId)
  await client.resolveApproval({ requestId: `${sessionId}:channel-after-failure`, decision: 'deny' })
  await assert.rejects(
    client.queuePrompt({ sessionId, requestId: 'channel-invalid-mode', prompt: 'x', mode: 'invalid' }),
    /Queue mode must be queue or steer/,
  )
  await assert.rejects(
    client.queuePrompt({ sessionId, requestId: 'channel-steer', prompt: 'x', mode: 'steer' }),
    error => error.name === 'CapabilityError' && error.status === 'unsupported' && error.capability === 'session.steer',
  )
  await assert.rejects(
    client.resolveApproval({ requestId: 'channel-unknown-approval', decision: 'allow_once' }),
    /Unknown approval request/,
  )

  const revokeRun = await client.submitPrompt({ sessionId, requestId: 'channel-revoke', prompt: 'revoke' })
  const revokeRequest = `${sessionId}:channel-revoke`
  let revokeApproval
  for (let attempt = 0; attempt < 200; attempt++) {
    revokeApproval = events.find(event => event.type === 'approval.request'
      && event.payload.requestId === revokeRequest)
    if (revokeApproval) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(revokeApproval, 'approval must arrive before revoke scenario')
  const revokeGrant = core.security.decide(revokeRequest, 'allow_once')
  assert.deepEqual(await client.revokeGrant({ grantId: revokeGrant.grantId }), {
    revoked: true, grantId: revokeGrant.grantId,
  })
  assert.equal(kernel.revokedGrants.has(revokeGrant.grantId), true)
  await assert.rejects(client.resolveApproval({ requestId: revokeRequest, decision: 'allow_once' }), /no longer pending/)
  assert.equal(events.find(event => event.type === 'run.state' && event.runId === revokeRun.runId)?.payload.state, 'cancelled')
  kernel.setCapability('approval.revoke', 'unsupported', 'kernel cannot revoke')
  await core.refreshCapabilities()
  await assert.rejects(
    client.revokeGrant({ grantId: revokeGrant.grantId }),
    error => error.name === 'CapabilityError' && error.status === 'unsupported' && error.capability === 'approval.revoke',
  )
})

test('product core and transport sources contain no engine imports', () => {
  const sources = [
    'packages/delta-core/src/index.mjs',
    'packages/delta-core/src/security.mjs',
    'packages/delta-runtime/src/product-transport.mjs',
  ]
  for (const relative of sources) {
    const content = readFileSync(join(repoRoot, ...relative.split('/')), 'utf8')
    assert.equal(content.includes('@deepseek-ai/'), false, `${relative} imports an engine package`)
    assert.equal(content.includes('__DSH_BOOT__'), false, `${relative} references an engine global`)
  }
})
