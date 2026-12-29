import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntimeClient, cancelPermissionOutcome, rejectPermissionOutcome } from '../src/index.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..', '..')
const fakeRuntime = join(here, 'fixtures', 'fake-acp-runtime.mjs')

function createWorkspace() {
  return mkdtempSync(join(repoRoot, '.work', 'acp-contract-test-'))
}
function createClient(root, options = {}) {
  return new AcpRuntimeClient({
    command: process.execPath,
    args: [fakeRuntime],
    cwd: repoRoot,
    env: {
      ...process.env,
      FAKE_ACP_MODE: options.mode ?? 'permission',
      FAKE_ACP_MARKER: join(root, 'side-effect.marker'),
    },
    requestTimeoutMs: 5_000,
    onServerRequest: options.onServerRequest,
  })
}

test('stalled EOF reports forced termination consistently across close calls', async t => {
  const root = createWorkspace()
  const client = createClient(root, { mode: 'stall-on-eof' })
  t.after(async () => {
    await client.close()
    rmSync(root, { recursive: true, force: true })
  })
  await client.initialize()
  const exit = await client.close({ timeoutMs: 100 })
  assert.deepEqual(exit, { code: null, signal: 'SIGTERM' })
  assert.deepEqual(await client.close(), exit)
})

test('single rejection never selects a persistent decision', () => {
  assert.deepEqual(rejectPermissionOutcome({ options: [{ kind: 'reject_always', optionId: 'always' }] }), cancelPermissionOutcome())
})

test('malformed rejection option fails closed without selecting a persistent or missing option', () => {
  assert.deepEqual(rejectPermissionOutcome({ options: [
    { kind: 'reject_once' },
    { kind: 'allow_always', optionId: 'always' },
  ] }), cancelPermissionOutcome())
  assert.deepEqual(rejectPermissionOutcome({ options: [
    { kind: 'reject_once', optionId: 0 },
    { kind: 'reject_once', optionId: 'deny-once' },
  ] }), { outcome: { outcome: 'selected', optionId: 'deny-once' } })
})

test('prompt timeout cancels pending approval and discards a late allow', async t => {
  const root = createWorkspace()
  const decision = Promise.withResolvers()
  let requested = false
  const client = createClient(root, { onServerRequest: () => {
    requested = true
    return decision.promise
  } })
  t.after(async () => {
    await client.close()
    rmSync(root, { recursive: true, force: true })
  })
  await client.initialize()
  const { sessionId } = await client.newSession({ cwd: root })
  await assert.rejects(client.request('session/prompt', { sessionId, prompt: [] }, { timeoutMs: 500 }), /timed out/)
  assert.ok(requested)
  decision.resolve({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  await client.closeSession(sessionId)
  assert.equal((await client.close()).code, 0)
  assert.equal(existsSync(join(root, 'side-effect.marker')), false)
})

test('permission rejection returns reject_once and leaves no side-effect marker', async () => {
  const root = createWorkspace()
  const marker = join(root, 'side-effect.marker')
  const seen = []
  const client = createClient(root, {
    onServerRequest: async (method, params) => {
      seen.push({ method, params })
      return rejectPermissionOutcome(params)
    },
  })
  try {
    await client.start()
    const init = await client.initialize()
    assert.equal(init.agentInfo.name, 'delta-fake-acp')
    const session = await client.newSession({ cwd: root, mcpServers: [] })
    assert.equal(session.sessionId, 'fake-session-1')
    const result = await client.prompt(session.sessionId, 'run tool')
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result._meta.receivedPermission.outcome.outcome, 'selected')
    assert.equal(result._meta.receivedPermission.outcome.optionId, 'reject-once')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].method, 'session/request_permission')
    assert.equal(seen[0].params.options.length, 2)
    assert.equal(existsSync(marker), false)
    const exit = await client.close()
    assert.equal(exit.code, 0)
    assert.equal(exit.signal, null)
  } finally {
    await client.close().catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
})

test('cancel notification resolves a pending permission request as cancelled', async () => {
  const root = createWorkspace()
  const marker = join(root, 'side-effect.marker')
  let client
  client = createClient(root, {
    mode: 'cancel',
    onServerRequest: async () => {
      client.cancel('fake-session-1')
      return cancelPermissionOutcome()
    },
  })
  try {
    await client.start()
    await client.initialize()
    const session = await client.newSession({ cwd: root, mcpServers: [] })
    const result = await client.prompt(session.sessionId, 'run tool')
    assert.equal(result.stopReason, 'cancelled')
    assert.equal(result._meta.receivedPermission.outcome.outcome, 'cancelled')
    assert.equal(existsSync(marker), false)
    const exit = await client.close()
    assert.equal(exit.code, 0)
  } finally {
    await client.close().catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
})

test('abnormal runtime exit rejects in-flight requests and reports the exit code', async () => {
  const root = createWorkspace()
  const client = createClient(root, { mode: 'crash' })
  try {
    await client.start()
    await client.initialize()
    const session = await client.newSession({ cwd: root, mcpServers: [] })
    await assert.rejects(client.prompt(session.sessionId, 'crash'), /runtime exited before response: code=7/)
    assert.equal(client.exitInfo.code, 7)
    assert.equal(client.exitInfo.signal, null)
    await assert.rejects(client.request('session/list', {}), /runtime exited before request/)
    const exit = await client.close()
    assert.equal(exit.code, 7)
  } finally {
    await client.close().catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
})
