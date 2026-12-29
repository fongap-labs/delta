import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FakeProductKernel } from '../../delta-core/test/fixtures/fake-engine.mjs'
import { startHeadlessProduct } from '../src/headless-product.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('EOF stops the kernel even with an unresolved prompt', { timeout: 3000 }, async () => {
  const input = new PassThrough()
  const adapter = new FakeProductKernel()
  const waiting = Promise.withResolvers()
  const finished = Promise.withResolvers()
  adapter.submitPrompt = () => {
    waiting.resolve()
    return finished.promise
  }
  adapter.stop = () => {
    finished.resolve({ stopReason: 'cancelled' })
    return { code: 0 }
  }
  const product = await startHeadlessProduct({ adapter, input, output: new PassThrough() })
  const { sessionId } = await product.core.createSession({ requestId: 'new' })
  input.write(`${JSON.stringify({ id: 1, method: 'submitPrompt', params: { sessionId, requestId: 'waiting', prompt: 'test' } })}\n`)
  await waiting.promise
  input.end()
  assert.equal((await product.closed).code, 0)
})

test('headless product API serves capabilities, subscriptions and approvals without UI', async t => {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const root = mkdtempSync(join(repoRoot, '.work', 'headless-product-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const input = new PassThrough()
  const output = new PassThrough()
  const notifications = []
  const pending = new Map()
  let nextId = 0
  output.setEncoding('utf8')
  output.on('data', chunk => {
    for (const line of chunk.split(/\r?\n/).filter(Boolean)) {
      const message = JSON.parse(line)
      if (message.notification) { notifications.push(message); continue }
      pending.get(message.id)?.(message)
      pending.delete(message.id)
    }
  })
  function request(method, params = {}) {
    const id = ++nextId
    return new Promise((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => rejectRequest(new Error(`headless request timed out: ${method}`)), 5000)
      pending.set(id, message => {
        clearTimeout(timer)
        if (message.error) rejectRequest(new Error(message.error.message))
        else resolveRequest(message.result)
      })
      input.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }
  async function waitFor(predicate) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const hit = notifications.find(item => predicate(item.event))
      if (hit) return hit
      await new Promise(resolveTick => setTimeout(resolveTick, 10))
    }
    throw new Error('Expected headless notification did not arrive')
  }

  const kernel = new FakeProductKernel({ sideEffectRoot: root })
  const product = await startHeadlessProduct({
    adapter: kernel,
    host: { checkRuntimeVersion: () => 'test' },
    input,
    output,
  })
  t.after(() => product.stop())

  assert.equal((await request('getCapabilities')).some(item => item.id === 'session.submit'), true)
  const { sessionId } = await request('createSession', { requestId: 'headless-create', cwd: root })
  const resumed = await request('resumeSession', { sessionId, cwd: root })
  assert.equal(resumed.sessionId, sessionId)
  assert.equal((await request('getConfigOptions', { sessionId })).configOptions[0].currentValue, 'fixture-a')
  assert.equal((await request('setConfigOption', { sessionId, configId: 'model', value: 'fixture-b' }))
    .configOptions[0].currentValue, 'fixture-b')
  await assert.rejects(request('resumeSession', { sessionId, cwd: `${root}-other` }), /does not match/)
  const snapshot = await request('getSession', { sessionId, afterSeq: 0 })
  assert.equal(snapshot.sessionId, sessionId)
  const { channel } = await request('subscribe', { sessionId, afterSeq: 0 })
  await request('submitPrompt', { sessionId, requestId: 'headless-prompt', prompt: 'write' })
  const approval = await waitFor(event => event.type === 'approval.request')
  assert.equal(existsSync(`${root}/side-effect.marker`), false)
  await request('resolveApproval', { requestId: approval.event.payload.requestId, decision: 'allow_once' })
  assert.equal(existsSync(`${root}/side-effect.marker`), true)
  assert.ok(notifications.some(item => item.channel === channel && item.event.type === 'run.state'))

  await request('submitPrompt', { sessionId, requestId: 'headless-queue-active', prompt: 'active' })
  await waitFor(event => event.type === 'approval.request'
    && event.payload.requestId === `${sessionId}:headless-queue-active`)
  kernel.failNextSubmit = 'kernel refused queued prompt'
  assert.deepEqual(await request('queuePrompt', {
    sessionId, requestId: 'headless-queue-fail', prompt: 'broken', mode: 'queue',
  }), { queued: true, requestId: 'headless-queue-fail', position: 1 })
  await request('resolveApproval', { requestId: `${sessionId}:headless-queue-active`, decision: 'deny' })
  const queueError = await waitFor(event => event.type === 'error' && event.payload.code === 'queue.dispatch_failed')
  assert.match(queueError.event.payload.message, /kernel refused queued prompt/)
  assert.equal(queueError.event.payload.retryable, false)
  const queuedAfterFailure = await request('queuePrompt', {
    sessionId, requestId: 'headless-queue-ok', prompt: 'recovered', mode: 'queue',
  })
  assert.equal(queuedAfterFailure.queued, false)
  assert.ok(queuedAfterFailure.runId)
  await request('resolveApproval', { requestId: `${sessionId}:headless-queue-ok`, decision: 'deny' })
  await waitFor(event => event.type === 'run.state' && event.runId === queuedAfterFailure.runId)

  const revokeRun = await request('submitPrompt', { sessionId, requestId: 'headless-revoke', prompt: 'revoke' })
  const revokeRequest = `${sessionId}:headless-revoke`
  await waitFor(event => event.type === 'approval.request' && event.payload.requestId === revokeRequest)
  const revokeGrant = product.core.security.decide(revokeRequest, 'allow_once')
  assert.deepEqual(await request('revokeGrant', { grantId: revokeGrant.grantId }), {
    revoked: true, grantId: revokeGrant.grantId,
  })
  assert.equal(kernel.revokedGrants.has(revokeGrant.grantId), true)
  await assert.rejects(
    request('resolveApproval', { requestId: revokeRequest, decision: 'allow_once' }),
    /no longer pending/,
  )
  await waitFor(event => event.type === 'run.state' && event.runId === revokeRun.runId
    && event.payload.state === 'cancelled')
  await request('unsubscribe', { channel })
  await assert.rejects(request('unknown.method'), /Unsupported product method/)
  const source = readFileSync(join(repoRoot, 'packages', 'delta-runtime', 'src', 'headless-product.mjs'), 'utf8')
  assert.equal(source.includes('@deepseek-ai/'), false)
  input.end()
  await product.closed
  await product.stop()
})
