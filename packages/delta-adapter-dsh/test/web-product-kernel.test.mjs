import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const fixturePath = resolve(repoRoot, 'packages', 'delta-adapter-dsh', 'test', 'fixtures', 'web-product-kernel-probe.mjs')
const mcpFixturePath = resolve(repoRoot, 'packages', 'delta-adapter-dsh', 'test', 'fixtures', 'mcp-stdio-fixture.mjs')
const runtimeEntry = resolve(repoRoot, 'packages', 'delta-adapter-dsh', 'src', 'web-product-runtime.mjs')
const configuredRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
const runtimeRoot = configuredRoot ? resolve(configuredRoot) : undefined
const skip = runtimeRoot
  ? false
  : 'DELTA_DSH_CANDIDATE_ROOT must point to a verified DSH candidate package root'

function workspaceRoot() {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const root = mkdtempSync(join(repoRoot, '.work', 'dsh-web-product-kernel-'))
  for (const name of ['home', 'appdata', 'localappdata', 'tmp', 'cache', 'workspace', 'dsh-home']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  return root
}

function isolatedEnv(root, resultPath) {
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
  env.DSH_TELEMETRY_DISABLED = '1'
  env.DSH_TELEMETRY_MODE = 'DISABLED'
  env.DELTA_LOCAL_MODEL_KEY = 'local-fixture-only'
  env.DELTA_DESKTOP_NATIVE = '1'
  env.DELTA_WEB_PRODUCT_ENTRYPOINT = runtimeEntry
  env.DELTA_WEB_KERNEL_PROBE_RESULT = resultPath
  env.DELTA_WEB_KERNEL_PROBE_CWD = join(root, 'workspace')
  env.DELTA_WEB_KERNEL_PROBE_IMAGE_PATH = join(repoRoot, 'resources', 'brand', 'delta-32.png')
  for (const name of Object.keys(env)) {
    if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_/i.test(name) || /API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(name)) {
      if (name !== 'DELTA_LOCAL_MODEL_KEY') delete env[name]
    }
  }
  return env
}

function writeModelPatch(home, baseURL) {
  writeFileSync(join(home, 'cordis.patch.yml'), `- id: llm-pi-ai
  config:
    providers:
      delta-local:
        apiKeyEnv: DELTA_LOCAL_MODEL_KEY
        api: openai-completions
        baseURL: ${baseURL}
        models:
          - id: delta-deterministic
            contextWindow: 8192
            maxTokens: 512
            input: [text, image]
            reasoningEfforts: false
          - id: delta-alternate
            contextWindow: 8192
            maxTokens: 512
            input: [text, image]
            reasoningEfforts: false
- id: agent-default-model
  config:
    provider: delta-local
    model: delta-deterministic
- id: session-title-llm
  disabled: true
`)
}

function writeProbeOverlay(root) {
  const overlay = join(root, 'probe-overlay.yml')
  writeFileSync(overlay, `- insert:
    - id: delta-web-product-kernel-probe
      name: ${JSON.stringify(fixturePath)}
`)
  return overlay
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise(resolveClose => child.once('close', resolveClose))
  try { child.kill() } catch { /* already exited */ }
  await Promise.race([closed, delay(2_000)])
}

test('locked web profile runs productive session operations through the in-process ACP kernel', { skip }, async t => {
  const root = workspaceRoot()
  const resultPath = join(root, 'probe-result.json')
  const requests = []
  const mcpCalls = join(root, 'mcp-calls.jsonl')
  const held = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const payload = JSON.parse(body)
      const messages = Array.isArray(payload.messages) ? payload.messages : []
      const userEntries = messages.map((item, index) => ({ item, index })).filter(({ item }) => {
        if (item.role !== 'user') return false
        const text = Array.isArray(item.content) ? item.content.map(part => part.text ?? '').join('') : String(item.content ?? '')
        return !text.trim().startsWith('<system-reminder>')
      })
      const userTexts = userEntries.map(({ item }) => Array.isArray(item.content)
        ? item.content.map(part => part.text ?? '').join('')
        : String(item.content ?? ''))
      const promptText = [...userTexts].reverse().find(text => /(Probe prompt|Image prompt|Second session|Queue edited final|Approval allow prompt|Approval deny prompt|Preset session prompt|Blank reused prompt|Restored session prompt|MCP preset prompt|MCP default prompt|Hold for)/.test(text)) ?? ''
      const lastUserIndex = userEntries.at(-1)?.index ?? -1
      const hasToolResult = messages.slice(lastUserIndex + 1).some(item => item.role === 'tool')
      const mcpVisible = payload.tools?.some(tool => tool.function?.name === 'mcp__fixture__echo') === true
      const mcpResult = messages.slice(lastUserIndex + 1).some(item => item.role === 'tool'
        && JSON.stringify(item.content).includes('MCP echo: delta-proof'))
      requests.push({ model: payload.model, userText: promptText, mcpVisible, mcpResult })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close' })
      const base = { id: `chatcmpl-${requests.length}`, object: 'chat.completion.chunk', created: 1, model: payload.model ?? 'delta-deterministic' }
      if (promptText.includes('Hold for')) {
        held.push(res)
        return
      }
      // The default Agent is deliberately challenged with the same unlisted tool.
      const mcpCall = promptText.includes('MCP preset prompt') || promptText.includes('MCP default prompt')
      const toolName = mcpCall ? 'mcp__fixture__echo' : 'delta_probe_approval'
      const toolArgs = mcpCall ? { text: 'delta-proof' } : promptText.includes('Approval allow prompt')
        ? { marker: 'probe-approval-allow.marker' }
        : promptText.includes('Approval deny prompt')
          ? { marker: 'probe-approval-deny.marker', mode: 'deny' }
          : undefined
      if (toolArgs && !hasToolResult) {
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: toolName, arguments: '' } }] }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(toolArgs) } }] }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`)
        res.end('data: [DONE]\n\n')
        return
      }
      const reply = promptText.includes('MCP preset prompt') ? 'MCP preset reply'
        : promptText.includes('MCP default prompt') ? 'MCP default reply'
        : promptText.includes('Queue edited final')
          ? 'Queued reply'
        : promptText.includes('Image prompt')
          ? 'Image reply'
          : promptText.includes('Approval allow prompt')
            ? 'Approval allow reply'
            : promptText.includes('Approval deny prompt')
              ? 'Approval deny reply'
              : promptText.includes('Preset session prompt')
                ? 'Preset session reply'
                : promptText.includes('Blank reused prompt')
                  ? 'Blank reused reply'
                  : promptText.includes('Restored session prompt')
                    ? 'Restored session reply'
                    : promptText.includes('Second session') ? 'Alternate session reply' : 'Probe reply'
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))

  writeModelPatch(join(root, 'dsh-home'), `http://127.0.0.1:${server.address().port}/v1`)
  const profilePatch = join(root, 'dsh-home', 'cordis.patch.yml')
  // A fixture-only official preset declaration: a default Agent receives no MCP server.
  writeFileSync(profilePatch, readFileSync(profilePatch, 'utf8') + [
    '',
    '- insert:',
    '    - id: preset-mcp-fixture',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: mcp-fixture',
    '        name: MCP Fixture',
    '        order: 1000',
    '        plugins:',
    '          - id: mcp-fixture',
    "            name: '@deepseek-ai/dsh-mcp-client'",
    '            config:',
    '              serverName: fixture',
    '              transport: stdio',
    `              command: ${JSON.stringify(process.execPath)}`,
    `              args: ${JSON.stringify([mcpFixturePath, mcpCalls])}`,
    `              cwd: ${JSON.stringify(join(root, 'workspace'))}`,
    '              startupTimeoutMs: 10000',
    '              toolCallTimeoutMs: 10000',
    '              failOnStartupError: true',
    '',
  ].join('\n'))
  const overlay = writeProbeOverlay(root)
  const child = spawn(process.execPath, [
    join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'web', '--patch', overlay, '--no-open',
    '--host', '127.0.0.1', '--port', '0',
  ], {
    cwd: runtimeRoot,
    env: isolatedEnv(root, resultPath),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  const webReady = Promise.withResolvers()
  void webReady.promise.catch(() => {})
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    stdout += chunk
    if (stdout.includes('dsh web: http://127.0.0.1:')) webReady.resolve()
  })
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4096) })
  child.once('error', error => webReady.reject(error))
  t.after(async () => {
    try {
      await stopChild(child)
      if (existsSync(`${mcpCalls}.pids`)) {
        const pids = readFileSync(`${mcpCalls}.pids`, 'utf8').trim().split(/\r?\n/).map(Number)
        const exited = pid => {
          try { process.kill(pid, 0); return false } catch (error) {
            if (error?.code === 'ESRCH') return true
            throw error
          }
        }
        for (let attempt = 0; attempt < 40 && pids.some(pid => !exited(pid)); attempt++) await delay(100)
        assert.ok(pids.length > 0 && pids.every(exited), 'MCP fixture children were not cleaned up')
      }
    } finally {
      for (const response of held) response.destroy()
      server.close()
      server.closeAllConnections()
      rmSync(root, { recursive: true, force: true })
    }
  })

  let result
  for (let attempt = 0; attempt < 800; attempt++) {
    if (existsSync(resultPath)) {
      result = JSON.parse(readFileSync(resultPath, 'utf8'))
      break
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`DSH web profile exited before the probe completed: code=${child.exitCode} signal=${child.signalCode} ${stderr}`)
    }
    await delay(50)
  }
  assert.ok(result, `DSH web product kernel probe did not produce a result. stdout=${stdout.slice(-2000)} stderr=${stderr}`)
  assert.equal(result.ok, true, result.error)
  assert.equal(result.pid, child.pid)
  assert.equal(result.created.sessionId.startsWith('session-'), false, 'ACP session identities are minted by the locked ACP server')
  assert.equal(result.inList, true)
  assert.equal(result.stateAfterCreate.active, true)
  assert.equal(result.historyPageParity.length, 4)
  assert.equal(result.rawHistoryReads >= 1, true)
  assert.equal(result.accepted.accepted, true)
  assert.equal(result.userRpcId, 'probe-prompt-1')
  assert.equal(result.assistantText, 'Probe reply')
  assert.ok(result.followFrames.some(frame => frame.rpcId === 'probe-prompt-1'))
  assert.ok(result.followFrames.some(frame => frame.eventType === 'turn/end'))
  assert.ok(result.followFrames.some(frame => frame.assistantDelta && String(frame.assistantDelta).includes('Probe reply')))
  assert.ok(result.projected.some(event => event.type === 'message.commit' && event.text === 'Probe reply'))
  assert.equal(result.image.accepted, true)
  assert.equal(result.image.userHasImage, true)
  assert.equal(result.image.hasAttachmentRef, true)
  assert.equal(result.image.readOk, true)
  assert.equal(result.image.storedRefMatches, true)
  assert.equal(result.image.storedDataMatches, true)
  assert.equal(result.image.storedBytes > 0, true)
  assert.deepEqual(result.selected, { selected: { provider: 'delta-local', model: 'delta-alternate' } })
  assert.equal(result.defaultAfterSelect.model, 'delta-alternate')
  assert.equal(result.cancel.ack.accepted, true)
  assert.equal(result.cancel.state.running, false)
  assert.ok(['aborted', 'interrupted', 'cancelled', 'completed', 'error'].includes(result.cancel.turnEndReason))
  assert.equal(result.rename.result.title, 'Renamed ACP session')
  assert.equal(typeof result.rename.result.seq, 'number')
  assert.equal(result.rename.invalidCode, 'session/title-invalid')
  assert.equal(result.rename.projectionTitle, 'Renamed ACP session')
  assert.equal(result.queue.removeAck.accepted, true)
  assert.equal(result.queue.editAck.accepted, true)
  assert.equal(result.queue.queueCancelAck.accepted, true)
  if (result.queue.cancelledPromptRemoveAck !== null) {
    assert.equal(result.queue.cancelledPromptRemoveAck.accepted, true)
  }
  assert.equal(result.queue.stateAfterCancelRunning, false)
  assert.deepEqual(result.queue.stateBeforeCancelQueue, [
    { rpcId: 'queue-edit-1', placement: 'queued', text: 'Queue edited final' },
  ])
  const queueDiagnostic = JSON.stringify({ queue: result.queue, requests })
  assert.equal(result.queue.outcome.userId !== null, true, queueDiagnostic)
  assert.equal(result.queue.outcome.userText, 'Queue edited final', queueDiagnostic)
  assert.equal(result.queue.outcome.assistantText, 'Queued reply', queueDiagnostic)
  assert.equal(result.queue.autoResumed || result.queue.resumeQueueAck?.accepted === true, true)
  assert.ok(requests.some(request => request.userText.includes('Probe prompt') && request.model === 'delta-deterministic'))
  assert.ok(requests.some(request => request.userText.includes('Image prompt') && request.model === 'delta-deterministic'))
  assert.ok(requests.some(request => request.userText.includes('Second session prompt') && request.model === 'delta-alternate'))
  assert.ok(requests.some(request => request.userText.includes('Queue edited final') && request.model === 'delta-alternate'))
  assert.equal(requests.some(request => request.userText.includes('Queue remove target')), false)
  assert.equal(requests.some(request => request.userText.includes('Queue edit target')), false)
  const mcpRequests = requests.filter(request => request.userText.includes('MCP preset prompt'))
  const defaultRequests = requests.filter(request => request.userText.includes('MCP default prompt'))
  assert.equal(result.mcp.preset, 'mcp-fixture')
  assert.equal(result.mcp.accepted, true)
  assert.equal(result.mcp.defaultAccepted, true)
  assert.ok(result.mcp.historyHasToolResult)
  assert.ok(mcpRequests.length >= 2 && mcpRequests.every(request => request.mcpVisible))
  assert.ok(mcpRequests.some(request => request.mcpResult))
  assert.ok(defaultRequests.length >= 2 && defaultRequests.every(request => !request.mcpVisible && !request.mcpResult))
  assert.ok(requests.filter(request => request.userText.includes('Probe prompt')).every(request => !request.mcpVisible))
  assert.deepEqual(readFileSync(mcpCalls, 'utf8').trim().split(/\r?\n/).map(JSON.parse), [
    { name: 'echo', text: 'delta-proof' },
  ])
  assert.equal(result.approval.allowMarkerExists, true)
  assert.equal(result.approval.denyMarkerExists, false)
  assert.equal(result.approval.toolCalls >= 2, true)
  assert.equal(result.approval.toolResults >= 2, true)
  assert.ok(result.createExtended.defaultPreset === null || typeof result.createExtended.defaultPreset === 'string')
  assert.equal(result.createExtended.preset.returned, result.createExtended.preset.requested)
  assert.equal(result.createExtended.preset.sessionId.startsWith('session-'), false)
  assert.equal(result.createExtended.preset.invalidPresetCode, 'agent-preset/not-found')
  assert.equal(result.createExtended.blank.returnedId, result.createExtended.blank.originalId)
  assert.equal(result.createExtended.blank.reusedSameId, true)
  assert.equal(result.createExtended.blank.originalId.startsWith('session-'), false)
  assert.equal(result.createExtended.busyReuse.rejectedReuse, true)
  assert.equal(result.createExtended.concurrent.bothSucceeded, true)
  assert.equal(result.createExtended.concurrent.keptNamedId, true)
  assert.deepEqual(result.approval.presented.map(item => ({
    toolName: item.toolName,
    reason: item.reason,
    hasCallId: item.hasCallId,
    hasAgent: item.hasAgent,
  })), [
    { toolName: 'delta_probe_approval', reason: 'allow probe approval', hasCallId: false, hasAgent: true },
    { toolName: 'delta_probe_approval', reason: 'deny probe approval', hasCallId: false, hasAgent: true },
  ])
})
