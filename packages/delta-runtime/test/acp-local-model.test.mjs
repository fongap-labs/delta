import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AcpRuntimeClient, cancelPermissionOutcome, rejectPermissionOutcome } from '../src/index.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const runtimeRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
const skip = runtimeRoot
  ? false
  : 'DELTA_DSH_CANDIDATE_ROOT must point to a verified DSH candidate package root'
const MODEL_ID = 'delta-deterministic'
const PROVIDER_ID = 'delta-local'

function testWorkspace() {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const root = mkdtempSync(join(repoRoot, '.work', 'dsh-local-model-test-'))
  for (const name of ['home', 'appdata', 'localappdata', 'tmp', 'cache', 'workspace', 'dsh-home']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  return root
}

function isolatedEnv(root) {
  const env = { ...process.env }
  for (const name of ['USERPROFILE', 'HOME']) env[name] = join(root, 'home')
  env.APPDATA = join(root, 'appdata')
  env.LOCALAPPDATA = join(root, 'localappdata')
  env.TEMP = join(root, 'tmp')
  env.TMP = join(root, 'tmp')
  env.XDG_CONFIG_HOME = join(root, 'home', '.config')
  env.XDG_CACHE_HOME = join(root, 'cache')
  env.XDG_DATA_HOME = join(root, 'home', '.local', 'share')
  env.NODE_DISABLE_COMPILE_CACHE = '1'
  env.DELTA_HOME = env.DSH_HOME = join(root, 'dsh-home')
  env.DSH_PERMISSION_MODE = 'workspace-write'
  env.DELTA_LOCAL_MODEL_KEY = 'local-fixture-only'
  for (const name of Object.keys(env)) {
    if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_/i.test(name) || /API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(name)) {
      if (name !== 'DELTA_LOCAL_MODEL_KEY') delete env[name]
    }
  }
  return env
}

function writeProfilePatch(home, baseURL) {
  writeFileSync(join(home, 'cordis.patch.yml'), `- id: llm-pi-ai
  config:
    providers:
      ${PROVIDER_ID}:
        apiKeyEnv: DELTA_LOCAL_MODEL_KEY
        api: openai-completions
        baseURL: ${baseURL}
        models:
          - id: ${MODEL_ID}
            contextWindow: 8192
            maxTokens: 512
            input: [text]
            reasoningEfforts: false
- id: agent-default-model
  config:
    provider: ${PROVIDER_ID}
    model: ${MODEL_ID}
- id: acp
  config:
    provider: ${PROVIDER_ID}
    model: ${MODEL_ID}
`)
}

function sendStream(response, model, chunks) {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'close',
  })
  for (const choice of chunks) {
    response.write(`data: ${JSON.stringify({
      id: 'chatcmpl-delta-local-fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model,
      choices: [choice],
    })}\n\n`)
  }
  response.end('data: [DONE]\n\n')
}

function toolCallChunks(callId, args) {
  return [
    {
      index: 0,
      delta: {
        role: 'assistant',
        tool_calls: [{
          index: 0,
          id: callId,
          type: 'function',
          function: { name: 'write', arguments: '' },
        }],
      },
      finish_reason: null,
    },
    {
      index: 0,
      delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] },
      finish_reason: null,
    },
    { index: 0, delta: {}, finish_reason: 'tool_calls' },
  ]
}

function textChunks(text) {
  return [
    { index: 0, delta: { role: 'assistant', content: text }, finish_reason: null },
    { index: 0, delta: {}, finish_reason: 'stop' },
  ]
}

async function closeServer(server) {
  await new Promise(resolveClose => {
    server.close(resolveClose)
    server.closeAllConnections?.()
  })
}

test('real DSH denies, allows once, re-prompts on overwrite, cancels and exits cleanly', { skip }, async () => {
  // Test the shipped host boundary under a common permissive parent mask; never mask the regression inside the probe.
  if (process.platform === 'win32') return runTurn()
  const previous = process.umask(0o022)
  try { await runTurn() } finally { process.umask(previous) }
})

async function runTurn(portable) {
  const runtimeRoot = portable?.runtimeRoot ?? process.env.DELTA_DSH_CANDIDATE_ROOT
  assert.equal(existsSync(join(runtimeRoot, 'lib', 'bin.js')), true)
  const Client = portable
    ? (await import(pathToFileURL(join(portable.product, 'App/resources/dsh/product/delta-runtime/src/index.mjs')))).AcpRuntimeClient
    : AcpRuntimeClient
  const root = testWorkspace()
  const dshHome = portable?.home ?? join(root, 'dsh-home')
  const approved = portable?.name ?? 'approved once'
  const workspace = join(root, 'workspace')
  const marker = join(root, 'permission-write.txt')
  let content = 'denied'
  const modelRequests = []
  const serverErrors = []
  let nextResponseIsToolCall = false

  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      try {
        assert.equal(request.method, 'POST')
        assert.equal(request.url, '/v1/chat/completions')
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        modelRequests.push({ payload, authorization: request.headers.authorization })
        assert.equal(payload.model, MODEL_ID)
        assert.equal(payload.stream, true)
        const writeTool = payload.tools?.find(tool => tool.function?.name === 'write')
        assert(writeTool, 'DSH request did not include the real write tool')
        const shouldCallTool = nextResponseIsToolCall
        nextResponseIsToolCall = false
        if (shouldCallTool) {
          sendStream(response, MODEL_ID, toolCallChunks(`local-write-${modelRequests.length}`, {
            file_path: '../permission-write.txt',
            content,
            sandbox_permissions: 'danger-full-access',
            justification: 'Exercise ACP permissions in an isolated test workspace.',
          }))
          return
        }
        sendStream(response, MODEL_ID, textChunks('The tool turn is complete.'))
      } catch (error) {
        serverErrors.push(error)
        if (!response.headersSent) response.writeHead(500)
        response.end()
      }
    })
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  writeProfilePatch(dshHome, `http://127.0.0.1:${address.port}/v1`)

  let client
  const permissionRequests = []
  const delayedApproval = Promise.withResolvers()
  client = new Client({
    command: portable ? join(portable.product, 'Delta.exe') : process.execPath,
    args: portable ? ['--profile', 'acp'] : [join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'acp'],
    cwd: portable?.product ?? runtimeRoot,
    env: { ...isolatedEnv(root), ...portable?.overrides },
    requestTimeoutMs: 30_000,
    onServerRequest: async (method, params) => {
      assert.equal(method, 'session/request_permission')
      permissionRequests.push(params)
      if ([1, 3].includes(permissionRequests.length)) return rejectPermissionOutcome(params)
      if (permissionRequests.length === 2) {
        const once = params.options.find(option => option.kind === 'allow_once')
        assert.ok(once)
        return { outcome: { outcome: 'selected', optionId: once.optionId } }
      }
      if (permissionRequests.length === 4) {
        client.cancel(params.sessionId)
        return cancelPermissionOutcome()
      }
      if (permissionRequests.length === 5) return delayedApproval.promise
      throw new Error('unexpected additional permission request')
    },
  })

  try {
    await client.start()
    const init = await client.initialize()
    assert.equal(init.agentInfo.name, 'deepseek-harness-acp')
    const session = await client.newSession({ cwd: workspace, mcpServers: [] })
    assert.equal(typeof session.sessionId, 'string')
    if (portable) await portable.ready(session.sessionId, portable.name, workspace)

    nextResponseIsToolCall = true
    const denied = await client.prompt(session.sessionId, 'Attempt the test file write through the write tool.')
    assert.equal(denied.stopReason, 'end_turn')
    assert.equal(permissionRequests.length, 1)
    assert.equal(permissionRequests[0].options.some(option => option.optionId === 'reject-once'), true)
    assert.equal(existsSync(marker), false)
    assert.equal(modelRequests.length, 2)

    content = approved
    nextResponseIsToolCall = true
    assert.equal((await client.prompt(session.sessionId, 'Allow the test write once.')).stopReason, 'end_turn')
    assert.equal(permissionRequests.length, 2)
    assert.equal(readFileSync(marker, 'utf8'), content)
    if (process.platform !== 'win32') assert.equal(statSync(marker).mode & 0o777, 0o600, 'Approved new text files must retain owner-only permissions')

    content = 'unapproved overwrite'
    nextResponseIsToolCall = true
    assert.equal((await client.prompt(session.sessionId, 'Request another write to the same file.')).stopReason, 'end_turn')
    assert.equal(permissionRequests.length, 3)
    assert.equal(readFileSync(marker, 'utf8'), approved)

    nextResponseIsToolCall = true
    const cancelled = await client.prompt(session.sessionId, 'Repeat the test file write, then cancel it.')
    assert.equal(cancelled.stopReason, 'cancelled')
    assert.equal(permissionRequests.length, 4)
    assert.equal(readFileSync(marker, 'utf8'), approved)
    assert.equal(modelRequests.length, 7)
    nextResponseIsToolCall = true
    await assert.rejects(client.request('session/prompt', {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: 'Request the write and wait for authorization.' }],
    }, { timeoutMs: 5000 }), /timed out/)
    assert.equal(permissionRequests.length, 5)
    const once = permissionRequests[4].options.find(option => option.kind === 'allow_once')
    delayedApproval.resolve({ outcome: { outcome: 'selected', optionId: once.optionId } })
    assert.equal(readFileSync(marker, 'utf8'), approved)
    assert.deepEqual(serverErrors, [])
    assert(modelRequests.every(entry => entry.authorization === 'Bearer local-fixture-only'))

    const closedSession = await client.closeSession(session.sessionId)
    assert.deepEqual(closedSession, {})
    const exit = await client.close()
    assert.deepEqual(exit, { code: 0, signal: null })
    assert.equal(readFileSync(marker, 'utf8'), approved)
    if (portable) console.log(`${approved}: permissions=${permissionRequests.length} exit=${exit.code} content=preserved`)
  } finally {
    await client.close().catch(() => {})
    await closeServer(server)
    rmSync(root, { recursive: true, force: true })
  }
}

const stage = process.env.DELTA_TEST_PORTABLE_PAIR
if (stage) test('two portable launchers isolate concurrent ACP sessions', async () => {
  const source = resolve(repoRoot, '.work', stage)
  const packageRoot = join(source, '.packaging')
  const packageAssets = existsSync(join(packageRoot, 'app'))
    ? { app: join(packageRoot, 'app'), other: join(packageRoot, 'other'), launcher: join(packageRoot, 'Delta.exe') }
    : null
  const base = mkdtempSync(join(repoRoot, '.work', 'portable-pair-'))
  const shared = join(base, 'inherited')
  mkdirSync(shared)
  const overrides = Object.fromEntries(['DELTA_PORTABLE_ROOT', 'DELTA_HOME', 'DSH_HOME', 'DSH_DESKTOP_USER_DATA_DIR',
    'DELTA_NODE_EXECUTABLE', 'DELTA_DSH_ENTRYPOINT', 'TEMP', 'TMP'].map(key => [key, shared]))
  const barrier = Promise.withResolvers()
  const sessions = new Set()
  const sessionsByProduct = new Map()
  const workspacesByProduct = new Map()
  const ready = (id, product, workspace) => {
    assert.ok(!sessions.has(id))
    sessions.add(id)
    sessionsByProduct.set(product, id)
    workspacesByProduct.set(product, workspace)
    if (sessions.size === 2) barrier.resolve()
    return barrier.promise
  }
  function clone(from, to) {
    mkdirSync(to, { recursive: true })
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const input = join(from, entry.name)
      const output = join(to, entry.name)
      if (entry.isDirectory()) clone(input, output)
      else {
        try { linkSync(input, output) } catch { copyFileSync(input, output) }
      }
    }
  }
  try {
    const products = ['Delta A', 'Delta B'].map(name => {
      const product = join(base, name)
      const staged = join(source, name)
      clone(packageAssets?.app ?? join(staged, 'App'), join(product, 'App'))
      clone(packageAssets?.other ?? join(staged, 'Other'), join(product, 'Other'))
      copyFileSync(packageAssets?.launcher ?? join(staged, 'Delta.exe'), join(product, 'Delta.exe'))
      const home = join(product, 'Data', 'Home')
      mkdirSync(join(product, 'Data'))
      mkdirSync(home)
      return { name, product, home, runtimeRoot: join(product, 'App/resources/dsh'), overrides, ready }
    })
    const results = await Promise.allSettled(products.map(async product => {
      try { await runTurn(product) } catch (error) {
        barrier.resolve()
        throw error
      }
    }))
    for (const result of results) if (result.status === 'rejected') throw result.reason
    assert.equal(sessions.size, 2)
    assert.equal(sessionsByProduct.size, 2)
    const profiles = products.map(({ home }) => readFileSync(join(home, 'cordis.patch.yml'), 'utf8'))
    assert.notEqual(profiles[0], profiles[1])
    for (const { name, product, home } of products) {
      for (const dir of ['Temp', 'UserData', 'Session', 'Logs']) assert.ok(existsSync(join(product, 'Data', dir)))
      const sessionDirectory = join(home, 'storages', 'session_projcache', 'sessions')
      const persistedSessions = readdirSync(sessionDirectory).filter(file => file.endsWith('.json'))
      const sessionId = sessionsByProduct.get(name)
      assert.deepEqual(persistedSessions, [`${sessionId}.json`])
      const persisted = JSON.parse(readFileSync(join(sessionDirectory, `${sessionId}.json`), 'utf8'))
      assert.equal(persisted.record.rows.agentTeam.val.id, sessionId)
      assert.equal(persisted.record.rows.workingDirectory.val, workspacesByProduct.get(name))
    }
    assert.deepEqual(readdirSync(shared), [])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
