import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CapabilityError, ProductCore } from '../../delta-core/src/index.mjs'
import { DshAcpAdapter } from '../src/index.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const runtimeRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
const skip = runtimeRoot
  ? false
  : 'DELTA_DSH_CANDIDATE_ROOT must point to a verified DSH candidate package root'
const MODEL_ID = 'delta-deterministic'
const SECOND_MODEL_ID = `${MODEL_ID}-alternate`
const PROVIDER_ID = 'delta-local'

function workspaceRoot() {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const root = mkdtempSync(join(repoRoot, '.work', 'dsh-adapter-integration-'))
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
  env.TEMP = env.TMP = join(root, 'tmp')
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

function writeProfilePatch(home, baseURL, primary = MODEL_ID, alternate = SECOND_MODEL_ID) {
  writeFileSync(join(home, 'cordis.patch.yml'), `- id: llm-pi-ai
  config:
    providers:
      ${PROVIDER_ID}:
        apiKeyEnv: DELTA_LOCAL_MODEL_KEY
        api: openai-completions
        baseURL: ${baseURL}
        models:
          - id: ${primary}
            contextWindow: 8192
            maxTokens: 512
            input: [text]
            reasoningEfforts: false
          - id: ${alternate}
            contextWindow: 8192
            maxTokens: 512
            input: [text]
            reasoningEfforts: false
- id: agent-default-model
  config:
    provider: ${PROVIDER_ID}
    model: ${primary}
- id: acp
  config:
    provider: ${PROVIDER_ID}
    model: ${primary}
`)
}

function sendChunks(response, model, chunks) {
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
    { index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: 'write', arguments: '' } }] }, finish_reason: null },
    { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, finish_reason: null },
    { index: 0, delta: {}, finish_reason: 'tool_calls' },
  ]
}

function textChunks(text) {
  return [
    { index: 0, delta: { role: 'assistant', content: text }, finish_reason: null },
    { index: 0, delta: {}, finish_reason: 'stop' },
  ]
}

async function waitFor(events, predicate) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const match = events.find(predicate)
    if (match) return match
    await new Promise(resolveTick => setTimeout(resolveTick, 25))
  }
  throw new Error('Expected product event did not arrive from DSH')
}

test('locked ACP delivers isolated live text, steers the next step and cancels pending input', { skip }, async t => {
  const root = workspaceRoot()
  const responses = []
  const inputs = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      inputs.push(JSON.parse(body).messages)
      res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
      responses.push(res)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  writeProfilePatch(join(root, 'dsh-home'), `http://127.0.0.1:${server.address().port}/v1`)
  const adapter = new DshAcpAdapter({
    command: process.execPath, args: [join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'acp'],
    cwd: runtimeRoot, env: isolatedEnv(root), requestTimeoutMs: 30_000,
  })
  const core = new ProductCore({ adapter })
  const controller = new AbortController()
  const frames = [], events = [], tasks = []
  t.after(async () => {
    controller.abort()
    server.close()
    server.closeAllConnections()
    await core.stop()
    await Promise.all(tasks)
    rmSync(root, { recursive: true, force: true })
  })
  try {
    await core.start()
  } catch (error) {
    // The real fixture uses a disposable home and local-only model. Preserve
    // bounded startup error codes without forwarding raw runtime logs.
    const diagnostics = String(adapter.acpClient.stderrTail ?? '').split(/\r?\n/)
      .filter(line => /(?:\berror\b|\bfatal\b|\bE[A-Z]{3,}\b|not found|denied|cannot|failed|unsupported)/i.test(line))
      .map(line => line.replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
        .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
        .replace(/\b(?:authorization|bearer|api[-_ ]?key|token|secret|password|credential)\b.*$/i, '[redacted]')
        .replace(/[^\x20-\x7e]/g, '?').slice(0, 180))
      .slice(-4).join('; ')
    throw new Error(`${error.message}; startup diagnostic: ${diagnostics || 'no classified stderr'}`)
  }
  const idle = await core.createSession({ cwd: join(root, 'workspace'), requestId: 'idle' })
  for (const requestId of ['first', 'second']) {
    const { sessionId } = await core.createSession({ cwd: join(root, 'workspace'), requestId })
    core.subscribe(sessionId, 0, event => events.push(event))
    const stream = core.openRawDelta({ sessionId, signal: controller.signal })
    tasks.push((async () => {
      try {
        for await (const event of stream) frames.push({ sessionId, event })
      } catch (error) {
        if (error.name !== 'AbortError') throw error
      }
    })())
    const { runId } = await core.submitPrompt({ sessionId, requestId: `live-${requestId}`, prompt: requestId })
    const res = await waitFor(responses, item => !item.writableEnded && !item.destroyed)
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: 'chatcmpl-live', object: 'chat.completion.chunk', created: 1, model: MODEL_ID,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`)
    send({ role: 'assistant', content: requestId })
    const first = await waitFor(frames, item => item.event.runId === runId)
    assert.equal(first.sessionId, sessionId)
    assert.equal(first.event.payload.delta, requestId)
    assert.equal(events.some(event => event.runId === runId && event.type === 'message.commit'), false)
    const steer = { sessionId, requestId: `steer-${requestId}`, mode: 'steer', prompt: `Redirect ${requestId}` }
    const wire = { version: 1, sessionId, runId, requestId: steer.requestId, text: steer.prompt }
    await assert.rejects(adapter.acpClient.request('delta/session/steer', { ...wire, sessionId: idle.sessionId }),
      /No matching active Delta turn/)
    await assert.rejects(adapter.acpClient.request('delta/session/steer', { ...wire, runId: 'stale' }),
      /No matching active Delta turn/)
    await assert.rejects(core.queuePrompt({ ...steer, prompt: ' ' }), /non-empty text/)
    const ack = await core.queuePrompt(steer)
    assert.deepEqual(ack, { accepted: true, mode: 'steer', sessionId, runId, requestId: steer.requestId })
    assert.deepEqual(await core.queuePrompt(steer), ack)
    await assert.rejects(core.queuePrompt({ ...steer, prompt: 'changed' }), /Steer request payload changed/)
    if (requestId === 'first') {
      send({ content: ' fragment' })
      await waitFor(frames, item => item.event.payload.delta === ' fragment')
      send({}, 'stop')
      res.end('data: [DONE]\n\n')
      const follow = await waitFor(responses, item => item !== res && !item.writableEnded && !item.destroyed)
      const injected = inputs.at(-1).filter(item => item.role === 'user' && JSON.stringify(item.content).includes(steer.prompt))
      assert.equal(injected.length, 1)
      assert.equal(events.some(event => event.runId === runId && event.type === 'run.state'), false)
      for (const choice of textChunks('redirected')) {
        follow.write(`data: ${JSON.stringify({ id: 'chatcmpl-steer', object: 'chat.completion.chunk',
          created: 1, model: MODEL_ID, choices: [choice] })}\n\n`)
      }
      follow.end('data: [DONE]\n\n')
      await waitFor(events, event => event.runId === runId && event.type === 'run.state')
      const commits = events.filter(event => event.runId === runId && event.type === 'message.commit')
      assert.deepEqual(commits.map(event => event.payload.content[0].text), ['first fragment', 'redirected'])
    } else {
      assert.equal(JSON.stringify(inputs.at(-1)).includes('Redirect first'), false)
      assert.equal((await core.cancel(runId)).terminalState, 'cancelled')
    }
    await assert.rejects(core.queuePrompt(steer), /No matching active Delta turn/)
    await assert.rejects(adapter.acpClient.request('delta/session/steer', wire), /No matching active Delta turn/)
    assert.deepEqual(events.filter(event => event.runId === runId && event.type === 'run.state')
      .map(event => event.payload.state), [requestId === 'first' ? 'idle' : 'cancelled'])
    if (requestId === 'second') {
      const next = await core.submitPrompt({ sessionId, requestId: 'after-cancel', prompt: 'Clean restart' })
      const fresh = await waitFor(responses, item => item !== res && !item.writableEnded && !item.destroyed)
      assert.ok(JSON.stringify(inputs.at(-1)).includes('Clean restart'))
      assert.equal(JSON.stringify(inputs.at(-1)).includes(steer.prompt), false)
      await assert.rejects(adapter.acpClient.request('delta/session/steer', wire), /No matching active Delta turn/)
      assert.equal((await core.cancel(next.runId)).terminalState, 'cancelled')
      assert.ok(fresh.headersSent)
    }
  }
  assert.equal(inputs.length, 4)
  assert.deepEqual(frames.map(item => item.event.payload.delta).join(''), 'first fragmentredirectedsecond')
  assert.ok(frames.every(item => item.sessionId === item.event.sessionId && item.event.payload.raw === true))
  assert.ok(events.every(event => !event.payload.raw))
})

const webStage = process.env.DELTA_NATIVE_SMOKE_STAGE
if (webStage) test('locked ACP resumes the native Web smoke session and continues its history', async t => {
  assert.match(webStage, /^[a-zA-Z0-9_-]+$/)
  const source = join(repoRoot, '.work', webStage, '.packaging', 'Data', 'Home', 'sessions')
  assert.equal(realpathSync(source), source)
  const root = workspaceRoot()
  const home = join(root, 'dsh-home')
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const { model, messages } = JSON.parse(Buffer.concat(chunks))
      const findAfter = (start, role, text) => messages.findIndex((item, index) =>
        index > start && item.role === role && (item.content === text ||
          (Array.isArray(item.content) && item.content.some(part => part.text === text))))
      const original = findAfter(-1, 'user', 'Verify the active session.')
      const reply = findAfter(original, 'assistant', 'Native session verified.')
      const continuation = findAfter(reply, 'user', 'Continue in ACP.')
      if (model !== 'delta-alternate' || original < 0 || reply < 0 || continuation < 0) {
        res.writeHead(400).end()
        return
      }
      sendChunks(res, model, textChunks('ACP continuation verified.'))
    })
  })
  const core = new ProductCore({ adapter: new DshAcpAdapter({
    command: process.execPath, args: [join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'acp'],
    cwd: runtimeRoot, env: isolatedEnv(root), requestTimeoutMs: 30_000,
  }) })
  t.after(async () => {
    await core.stop()
    server.close()
    rmSync(root, { recursive: true, force: true })
  })
  cpSync(source, join(home, 'sessions'), { recursive: true, filter(path) {
    assert.equal(lstatSync(path).isSymbolicLink(), false)
    return true
  } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  writeProfilePatch(home, `http://127.0.0.1:${server.address().port}/v1`, 'delta-test', 'delta-alternate')
  await core.start()
  const matches = []
  for (const { sessionId } of (await core.listSessions()).sessions) {
    const { events } = await core.getSession(sessionId, 0)
    if (events.some(event => event.type === 'message.commit' && event.payload.role === 'assistant'
      && event.payload.content[0].text === 'Native session verified.')) matches.push(sessionId)
  }
  assert.equal(matches.length, 1)
  const [sessionId] = matches
  await assert.rejects(core.resumeSession({ sessionId, cwd: join(root, 'workspace') }), /session cwd does not match/)
  const cwd = join(source, '..', '..', 'Workspaces', 'deepseek-harness', 'default-workspace')
  assert.equal(realpathSync(cwd), cwd)
  await core.resumeSession({ sessionId, cwd })
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  const { runId } = await core.submitPrompt({ sessionId, requestId: 'web-continuation', prompt: 'Continue in ACP.' })
  const terminal = await waitFor(events, event => event.runId === runId && event.type === 'run.state')
  unsubscribe()
  assert.equal(terminal.payload.state, 'idle')
  assert.ok(events.some(event => event.type === 'message.commit' && event.payload.role === 'assistant'
    && event.payload.content[0].text === 'ACP continuation verified.'))
  if (process.env.DELTA_EXPORT_SMOKE_HISTORY === '1') {
    await core.stop()
    const snapshot = join(repoRoot, '.work', webStage, `acp-return-${process.pid}`)
    mkdirSync(snapshot)
    cpSync(join(home, 'sessions'), join(snapshot, 'sessions'), { recursive: true })
  }
})

test('locked DSH runs through the Delta product API with deterministic local model', { skip }, async t => {
  assert.equal(existsSync(join(runtimeRoot, 'lib', 'bin.js')), true)
  const root = workspaceRoot()
  const workspace = join(root, 'workspace')
  const marker = join(root, 'permission-write.txt')
  const serverErrors = []
  let nextResponseIsToolCall = false
  let content = 'denied'
  let callCounter = 0

  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      try {
        assert.equal(request.method, 'POST')
        assert.equal(request.url, '/v1/chat/completions')
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        assert.equal(payload.model, SECOND_MODEL_ID)
        assert.equal(payload.stream, true)
        assert.equal(request.headers.authorization, 'Bearer local-fixture-only')
        if (nextResponseIsToolCall) {
          nextResponseIsToolCall = false
          sendChunks(response, SECOND_MODEL_ID, toolCallChunks(`local-write-${++callCounter}`, {
            file_path: '../permission-write.txt',
            content,
            sandbox_permissions: 'danger-full-access',
            justification: 'Exercise Delta product API permissions in an isolated workspace.',
          }))
        } else {
          sendChunks(response, SECOND_MODEL_ID, textChunks('The tool turn is complete.'))
        }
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
  writeProfilePatch(join(root, 'dsh-home'), `http://127.0.0.1:${address.port}/v1`)

  const adapter = new DshAcpAdapter({
    command: process.execPath,
    args: [join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'acp'],
    cwd: runtimeRoot,
    env: isolatedEnv(root),
    requestTimeoutMs: 30_000,
  })
  const core = new ProductCore({ adapter })
  t.after(async () => {
    await core.stop().catch(() => {})
    await new Promise(resolveClose => {
      server.close(resolveClose)
      server.closeAllConnections?.()
    })
    rmSync(root, { recursive: true, force: true })
  })
  await core.start()

  const initCapabilities = Object.fromEntries(core.getCapabilities().map(item => [item.id, item]))
  assert.equal(initCapabilities['session.liveDelta'].status, 'supported')
  assert.equal(initCapabilities['tool.queueSteer'].status, 'unsupported')
  assert.equal(initCapabilities['session.queue'].status, 'supported')
  assert.equal(initCapabilities['session.steer'].status, 'supported')
  assert.equal(initCapabilities['session.persistedReplay'].status, 'supported')

  const { sessionId } = await core.createSession({ cwd: workspace, requestId: 'dsh-create' })
  const initialConfig = await core.getConfigOptions({ sessionId })
  assert.equal(Array.isArray(initialConfig.configOptions), true)
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: '__delta_unknown_config__', value: '__delta_unknown_value__' }),
    /unknown session config option: __delta_unknown_config__/,
  )
  assert.deepEqual((await core.getConfigOptions({ sessionId })).configOptions, initialConfig.configOptions)
  const modelOption = result => result.configOptions.find(option => option.id === 'model')
  const model = modelOption(initialConfig)
  const alternate = model.options.find(group => group.group === PROVIDER_ID)
    .options.find(option => option.value !== model.currentValue)
  assert.ok(alternate?.value)
  const selected = await core.setConfigOption({ sessionId, configId: model.id, value: alternate.value })
  assert.equal(modelOption(selected).currentValue, alternate.value)
  await assert.rejects(
    core.setConfigOption({ sessionId, configId: model.id, value: '__delta_unknown_model__' }),
    /unknown model option: __delta_unknown_model__/,
  )
  assert.deepEqual(await core.getConfigOptions({ sessionId }), selected)
  await assert.rejects(
    core.queuePrompt({ sessionId, requestId: 'dsh-steer', prompt: 'interrupt', mode: 'steer' }),
    /No matching active Delta turn/,
  )
  await assert.rejects(core.revokeGrant('dsh-grant-not-issued'),
    error => error instanceof CapabilityError && error.status === 'unsupported' && error.capability === 'approval.revoke')
  await assert.rejects(
    core.resolveApproval({ requestId: 'dsh-unknown-approval', decision: 'allow_once' }),
    /Unknown approval request/,
  )
  const events = []
  const unsubscribe = core.subscribe(sessionId, 0, event => events.push(event))
  t.after(unsubscribe)

  nextResponseIsToolCall = true
  const deniedPrompt = core.submitPrompt({ sessionId, requestId: 'dsh-deny', prompt: 'Attempt the test file write.' })
  const deniedApproval = await waitFor(events, event => event.type === 'approval.request')
  assert.equal(existsSync(marker), false)
  const deniedRun = await deniedPrompt
  await core.resolveApproval({ requestId: deniedApproval.payload.requestId, decision: 'deny' })
  await assert.rejects(
    core.resolveApproval({ requestId: deniedApproval.payload.requestId, decision: 'allow_once' }),
    /no longer pending/,
  )
  const deniedTerminal = await waitFor(events, event => event.type === 'run.state' && event.runId === deniedRun.runId)
  assert.equal(deniedTerminal.payload.state, 'idle')
  assert.equal(existsSync(marker), false)

  content = 'approved once'
  nextResponseIsToolCall = true
  const allowedRun = await core.submitPrompt({ sessionId, requestId: 'dsh-allow', prompt: 'Allow the test write once.' })
  const allowedApproval = await waitFor(events, event => event.type === 'approval.request'
    && event.runId === allowedRun.runId)
  const allowed = await core.resolveApproval({ requestId: allowedApproval.payload.requestId, decision: 'allow_once' })
  assert.equal(allowed.accepted, true)
  await assert.rejects(
    core.resolveApproval({ requestId: allowedApproval.payload.requestId, decision: 'allow_once' }),
    /no longer pending/,
  )
  const allowedTerminal = await waitFor(events, event => event.type === 'run.state' && event.runId === allowedRun.runId)
  assert.equal(allowedTerminal.payload.state, 'idle')
  assert.equal(readFileSync(marker, 'utf8'), content)

  nextResponseIsToolCall = true
  const cancelSubmission = core.submitPrompt({ sessionId, requestId: 'dsh-cancel', prompt: 'Repeat and cancel the write.' })
  const cancelRun = await cancelSubmission
  const cancelPendingApproval = await waitFor(events, event => event.type === 'approval.request' && event.runId === cancelRun.runId)
  assert.equal((await core.cancel(cancelRun.runId)).terminalState, 'cancelled')
  assert.deepEqual(await cancelSubmission, cancelRun)
  assert.equal((await core.cancel(cancelRun.runId)).terminalState, 'cancelled')
  await assert.rejects(
    core.resolveApproval({ requestId: cancelPendingApproval.payload.requestId, decision: 'allow_once' }),
    /no longer pending/,
  )
  assert.equal(readFileSync(marker, 'utf8'), content)
  await assert.rejects(core.cancel('run:does-not-exist'), /Unknown ACP run/)

  nextResponseIsToolCall = true
  const approvalCancelRun = await core.submitPrompt({
    sessionId, requestId: 'dsh-approval-cancel', prompt: 'Request the write and cancel approval.',
  })
  const cancelApproval = await waitFor(events, event => event.type === 'approval.request'
    && event.runId === approvalCancelRun.runId)
  const cancelledApproval = await core.resolveApproval({
    requestId: cancelApproval.payload.requestId, decision: 'cancel',
  })
  assert.deepEqual(cancelledApproval, { accepted: false, decision: 'cancelled' })
  await assert.rejects(
    core.resolveApproval({ requestId: cancelApproval.payload.requestId, decision: 'allow_once' }),
    /no longer pending/,
  )
  const approvalCancelTerminal = await waitFor(events,
    event => event.type === 'run.state' && event.runId === approvalCancelRun.runId)
  assert.equal(approvalCancelTerminal.payload.state, 'idle')
  assert.equal(readFileSync(marker, 'utf8'), content)

  const tools = events.filter(event => event.type === 'tool.request')
  assert.equal(new Set(tools.map(event => `${event.runId}:${event.payload.toolCallId}`)).size, tools.length)
  assert.equal(readFileSync(marker, 'utf8'), content)
  assert.deepEqual(serverErrors, [])

  await adapter.closeSession(sessionId)
  const exit = await core.stop()
  assert.equal(exit.code, 0)
  assert.equal(exit.signal, null)

  unsubscribe()
  const restartedAdapter = new DshAcpAdapter({
    command: process.execPath,
    args: [join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'acp'],
    cwd: runtimeRoot,
    env: isolatedEnv(root),
    requestTimeoutMs: 30_000,
  })
  const restarted = new ProductCore({ adapter: restartedAdapter })
  t.after(() => restarted.stop().catch(() => {}))
  await restarted.start()
  const listed = await restarted.listSessions()
  assert.equal(listed.sessions.some(item => item.sessionId === sessionId && item.active === false), true)
  const persisted = await restarted.getSession(sessionId, 0)
  assert.ok(persisted.events.length >= 8)
  assert.equal(persisted.events.every((event, index) => event.seq === index + 1), true)
  assert.ok(persisted.events.some(event => event.type === 'message.commit'
    && event.payload.role === 'user' && event.payload.content[0].text === 'Attempt the test file write.'))
  assert.ok(persisted.events.some(event => event.type === 'message.commit' && event.payload.role === 'assistant'))
  assert.ok(persisted.events.some(event => event.type === 'tool.request' && event.payload.toolName === 'write'))
  assert.ok(persisted.events.some(event => event.type === 'tool.finish'))
  assert.equal(persisted.events.some(event => event.type === 'approval.request'), false)
  const cursor = persisted.events[Math.floor(persisted.events.length / 2)].seq
  const suffix = await restarted.getSession(sessionId, cursor)
  assert.deepEqual(suffix.events, persisted.events.filter(event => event.seq > cursor))
  assert.deepEqual((await restarted.getSession(sessionId, persisted.events.at(-1).seq)).events, [])
  await assert.rejects(
    restarted.submitPrompt({ sessionId, requestId: 'dsh-before-resume', prompt: 'not yet' }),
    /resume before prompting/,
  )
  const resumed = await restarted.resumeSession({ sessionId, cwd: workspace })
  assert.equal(resumed.sessionId, sessionId)
  assert.equal(modelOption(await restarted.getConfigOptions({ sessionId })).currentValue, alternate.value)
  const afterRestartEvents = []
  const stopAfterRestart = restarted.subscribe(sessionId, 0, event => afterRestartEvents.push(event))
  nextResponseIsToolCall = false
  const afterRestart = await restarted.submitPrompt({
    sessionId, requestId: 'dsh-after-restart', prompt: 'Continue after restart.',
  })
  const afterRestartTerminal = await waitFor(afterRestartEvents,
    event => event.type === 'run.state' && event.runId === afterRestart.runId)
  assert.equal(afterRestartTerminal.payload.state, 'idle')
  assert.ok(afterRestartEvents.some(event => event.type === 'message.commit' && event.payload.role === 'assistant'))

  nextResponseIsToolCall = true
  const stopPendingRun = await restarted.submitPrompt({
    sessionId, requestId: 'dsh-stop-pending', prompt: 'Request the write, then stop without approval.',
  })
  const stopPendingApproval = await waitFor(afterRestartEvents,
    event => event.type === 'approval.request' && event.runId === stopPendingRun.runId)
  assert.equal(readFileSync(marker, 'utf8'), content)
  stopAfterRestart()
  const stopExit = await restarted.stop()
  assert.equal(stopExit.code, 0)
  assert.equal(stopExit.signal, null)
  assert.equal(readFileSync(marker, 'utf8'), content)
  await assert.rejects(
    restarted.resolveApproval({ requestId: stopPendingApproval.payload.requestId, decision: 'allow_once' }),
    /ProductCore is not started/,
  )
  assert.equal(readFileSync(marker, 'utf8'), content)
})

test('locked DSH works through the standalone Headless JSON-lines entry and recovers history', { skip, timeout: 80_000 }, async t => {
  const root = workspaceRoot()
  const workspace = join(root, 'workspace')
  const marker = join(root, 'headless-write.txt')
  const serverErrors = []
  const unexpectedOutput = []
  const stops = new Set()
  let calls = 0
  let toolTurn = false
  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      try {
        assert.equal(request.url, '/v1/chat/completions')
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        assert.equal(payload.model, MODEL_ID)
        assert.equal(payload.stream, true)
        assert.equal(request.headers.authorization, 'Bearer local-fixture-only')
        calls++
        if (toolTurn) {
          toolTurn = false
          sendChunks(response, MODEL_ID, toolCallChunks('headless-denied-write', {
            file_path: '../headless-write.txt', content: 'must not be written',
            sandbox_permissions: 'danger-full-access', justification: 'Test denied Headless access.',
          }))
        } else sendChunks(response, MODEL_ID, textChunks('Headless verified.'))
      } catch (error) {
        serverErrors.push(error)
        if (!response.headersSent) response.writeHead(500)
        response.end()
      }
    })
  })
  t.after(async () => {
    await Promise.allSettled([...stops].map(stop => stop()))
    await new Promise(resolveClose => {
      server.close(resolveClose)
      server.closeAllConnections?.()
    })
    rmSync(root, { recursive: true, force: true })
  })
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', done)
  })
  writeProfilePatch(join(root, 'dsh-home'), `http://127.0.0.1:${server.address().port}/v1`)
  function launch() {
    const child = spawn(process.execPath, [join(repoRoot, 'packages/delta-adapter-dsh/src/headless-main.mjs')], {
      cwd: repoRoot, env: { ...isolatedEnv(root), DELTA_PORTABLE_ROOT: root,
        DELTA_DSH_ENTRYPOINT: join(runtimeRoot, 'lib', 'bin.js') }, windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let nextId = 0
    const pending = new Map()
    const events = []
    let stderr = ''
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000) })
    const lines = createInterface({ input: child.stdout })
    lines.on('line', line => {
      let message
      try { message = JSON.parse(line) } catch { unexpectedOutput.push(line.slice(0, 200)); return }
      if (message.notification === 'product.event') events.push(message.event)
      else pending.get(message.id)?.(message)
    })
    const failPending = message => {
      for (const done of pending.values()) done({ error: { message } })
    }
    child.on('error', error => failPending(error.message))
    child.stdin.on('error', error => failPending(error.message))
    const closed = new Promise(resolve => child.once('close', (code, signal) => {
      failPending(`Headless exited: ${code ?? signal} ${stderr}`)
      resolve({ code, signal })
    }))
    let stopping
    const stop = () => stopping ??= (async () => {
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 5000)
      try { return await closed } finally { clearTimeout(timer); lines.close(); stops.delete(stop) }
    })()
    stops.add(stop)
    function call(method, params = {}) {
      const id = ++nextId
      return new Promise((done, fail) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          fail(new Error(`Headless request timed out: ${method} ${stderr}`))
        }, 30_000)
        pending.set(id, message => {
          pending.delete(id)
          clearTimeout(timer)
          if (message.error) fail(new Error(message.error.message))
          else done(message.result)
        })
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
      })
    }
    return { call, events, stop }
  }
  const first = launch()
  assert.ok((await first.call('getCapabilities')).some(item => item.id === 'session.submit'))
  await assert.rejects(first.call('unknown.method'), /Unsupported product method/)
  const { sessionId } = await first.call('createSession', { cwd: workspace, requestId: 'headless-real-create' })
  await first.call('subscribe', { sessionId, afterSeq: 0 })
  const sent = await first.call('submitPrompt', { sessionId, requestId: 'headless-real-send', prompt: 'Verify standalone Headless.' })
  const answer = await waitFor(first.events, event => event.runId === sent.runId &&
    event.type === 'message.commit' && event.payload.role === 'assistant')
  assert.equal(answer.payload.content[0].text, 'Headless verified.')
  await waitFor(first.events, event => event.runId === sent.runId && event.type === 'run.state' && event.payload.state === 'idle')
  toolTurn = true
  const denied = await first.call('submitPrompt', { sessionId, requestId: 'headless-real-deny', prompt: 'Attempt test write.' })
  const approval = await waitFor(first.events, event => event.runId === denied.runId && event.type === 'approval.request')
  assert.equal(existsSync(marker), false)
  assert.equal((await first.call('cancel', { runId: denied.runId })).terminalState, 'cancelled')
  await assert.rejects(first.call('resolveApproval', { requestId: approval.payload.requestId, decision: 'allow_once' }), /no longer pending/)
  assert.equal(existsSync(marker), false)
  assert.deepEqual(await first.stop(), { code: 0, signal: null })
  const second = launch()
  assert.equal((await second.call('listSessions')).sessions.some(item => item.sessionId === sessionId), true)
  const history = await second.call('getSession', { sessionId, afterSeq: 0 })
  assert.ok(history.events.some(event => event.type === 'message.commit' && event.payload.role === 'assistant'
    && event.payload.content[0].text === 'Headless verified.'))
  assert.ok(history.events.some(event => event.type === 'message.commit' && event.payload.role === 'user'
    && event.payload.content[0].text === 'Verify standalone Headless.'))
  await second.call('resumeSession', { sessionId, cwd: workspace })
  await second.call('subscribe', { sessionId, afterSeq: 0 })
  const again = await second.call('submitPrompt', { sessionId, requestId: 'headless-real-continue', prompt: 'Continue after restart.' })
  await waitFor(second.events, event => event.runId === again.runId && event.type === 'message.commit'
    && event.payload.role === 'assistant')
  await waitFor(second.events, event => event.runId === again.runId && event.type === 'run.state' && event.payload.state === 'idle')
  assert.deepEqual(await second.stop(), { code: 0, signal: null })
  assert.ok(calls >= 3)
  assert.deepEqual(serverErrors, [])
  assert.deepEqual(unexpectedOutput, [])
  assert.equal(existsSync(marker), false)
})
