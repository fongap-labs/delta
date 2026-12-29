import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AcpRuntimeClient } from '../src/index.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const runtimeRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
const skip = runtimeRoot
  ? false
  : 'DELTA_DSH_CANDIDATE_ROOT must point to a verified DSH candidate package root'

function isolatedEnv(base) {
  const env = { ...process.env }
  env.DELTA_HOME = env.DSH_HOME = join(base, 'dsh-home')
  for (const name of ['USERPROFILE', 'HOME']) env[name] = join(base, 'home')
  for (const name of ['APPDATA']) env[name] = join(base, 'appdata')
  for (const name of ['LOCALAPPDATA']) env[name] = join(base, 'localappdata')
  for (const name of ['TEMP', 'TMP']) env[name] = join(base, 'tmp')
  env.XDG_CONFIG_HOME = join(base, 'home', '.config')
  env.XDG_CACHE_HOME = join(base, 'cache')
  env.XDG_DATA_HOME = join(base, 'home', '.local', 'share')
  // A disposable cache adds shutdown writes without a subsequent warm start.
  env.NODE_DISABLE_COMPILE_CACHE = '1'
  for (const name of ['DSH_TELEMETRY_DISABLED', 'DSH_TELEMETRY_MODE']) delete env[name]
  for (const name of Object.keys(env)) {
    if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_/i.test(name) || /API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(name)) {
      delete env[name]
    }
  }
  return env
}

function testWorkspace() {
  const root = mkdtempSync(join(repoRoot, '.work', 'delta-runtime-test-'))
  for (const name of ['home', 'appdata', 'localappdata', 'tmp', 'cache', 'workspace']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  return root
}

function createClient(root) {
  return new AcpRuntimeClient({
    command: process.execPath,
    args: [join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'acp'],
    cwd: runtimeRoot,
    env: isolatedEnv(root),
    requestTimeoutMs: 15_000,
  })
}

test('real DSH ACP handshake, session lifecycle and clean shutdown', { skip }, async () => {
  assert.equal(existsSync(join(runtimeRoot, 'lib', 'bin.js')), true)
  const root = testWorkspace()
  const client = createClient(root)
  try {
    await client.start()
    const init = await client.initialize()
    assert.equal(init.protocolVersion, 1)
    assert.equal(init.agentInfo.name, 'deepseek-harness-acp')
    const session = await client.newSession({ cwd: join(root, 'workspace'), mcpServers: [] })
    assert.equal(typeof session.sessionId, 'string')
    assert(session.sessionId.length > 0)
    assert(Array.isArray(session.configOptions))
    const closed = await client.closeSession(session.sessionId)
    assert.deepEqual(closed, {})
    const exit = await client.close()
    assert.deepEqual(exit, { code: 0, signal: null })
  } finally {
    await client.close().catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
})

test('real DSH rejects prompt for an unknown session, accepts cancel notification and exits cleanly', { skip }, async () => {
  const root = testWorkspace()
  const client = createClient(root)
  try {
    await client.start()
    await client.initialize()
    await assert.rejects(
      client.prompt('00000000-0000-4000-8000-000000000000', 'hello'),
      error => error instanceof Error && Number.isInteger(error.code),
    )
    assert.doesNotThrow(() => client.cancel('00000000-0000-4000-8000-000000000000'))
    const listed = await client.request('session/list', {})
    assert(Array.isArray(listed.sessions))
    const exit = await client.close()
    assert.equal(exit.code, 0)
    assert.equal(exit.signal, null)
  } finally {
    await client.close().catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
})

test('real DSH rejects invalid session/new and still exits cleanly', { skip }, async () => {
  const root = testWorkspace()
  const client = createClient(root)
  try {
    await client.start()
    await client.initialize()
    await assert.rejects(
      client.newSession({ cwd: 'relative/workspace', mcpServers: [] }),
      error => error instanceof Error && Number.isInteger(error.code),
    )
    const exit = await client.close()
    assert.equal(exit.code, 0)
    assert.equal(exit.signal, null)
  } finally {
    await client.close().catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
})
