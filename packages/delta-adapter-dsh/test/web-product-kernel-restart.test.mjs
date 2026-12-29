import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const fixtureRoot = resolve(repoRoot, 'packages', 'delta-adapter-dsh', 'test', 'fixtures')
const seedFixture = join(fixtureRoot, 'web-kernel-restart-seed-probe.mjs')
const resumeFixture = join(fixtureRoot, 'web-kernel-restart-resume-probe.mjs')
const runtimeEntry = resolve(repoRoot, 'packages', 'delta-adapter-dsh', 'src', 'web-product-runtime.mjs')
const configuredRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
const runtimeRoot = configuredRoot ? resolve(configuredRoot) : undefined
const skip = runtimeRoot
  ? false
  : 'DELTA_DSH_CANDIDATE_ROOT must point to a verified DSH candidate package root'

function workspaceRoot() {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const root = mkdtempSync(join(repoRoot, '.work', 'dsh-web-kernel-restart-'))
  for (const name of ['home', 'appdata', 'localappdata', 'tmp', 'cache', 'workspace', 'dsh-home']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  return root
}

function isolatedEnv(root, extra) {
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
  env.DELTA_WEB_KERNEL_SEED_RESULT = join(root, 'seed-result.json')
  env.DELTA_WEB_KERNEL_RESUME_RESULT = join(root, 'resume-result.json')
  env.DELTA_WEB_KERNEL_SEED_CWD = env.DELTA_WEB_KERNEL_RESUME_CWD = join(root, 'workspace')
  env.DELTA_WEB_KERNEL_PROBE_IMAGE_PATH = join(repoRoot, 'resources', 'brand', 'delta-32.png')
  Object.assign(env, extra)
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
- id: agent-default-model
  config:
    provider: delta-local
    model: delta-deterministic
- id: session-title-llm
  disabled: true
`)
}

function writeProbeOverlay(root, name, fixture) {
  const overlay = join(root, `${name}-overlay.yml`)
  writeFileSync(overlay, `- insert:
    - id: ${name}
      name: ${JSON.stringify(fixture)}
`)
  return overlay
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise(resolveClose => child.once('close', resolveClose))
  try { child.kill() } catch { /* already exited */ }
  await Promise.race([closed, delay(2_000)])
}

async function runProfile(t, root, overlay, probeEnv, resultPath, selectedRuntime = runtimeRoot) {
  const child = spawn(process.execPath, [
    join(selectedRuntime, 'lib', 'bin.js'), '--profile', 'web', '--patch', overlay, '--no-open',
    '--host', '127.0.0.1', '--port', '0',
  ], {
    cwd: selectedRuntime,
    env: isolatedEnv(root, probeEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4096) })
  let result
  try {
    for (let attempt = 0; attempt < 1200; attempt++) {
      if (existsSync(resultPath)) {
        result = JSON.parse(readFileSync(resultPath, 'utf8'))
        break
      }
      if (child.exitCode !== null || child.signalCode !== null) break
      await delay(50)
    }
    assert.ok(result, `Web kernel restart probe produced no result. stdout=${stdout.slice(-1500)} stderr=${stderr}`)
    return result
  } finally {
    await stopChild(child)
  }
}

test('locked web profile reuses persisted blank sessions and adopts restored sessions through ACP', { skip }, async t => {
  const root = workspaceRoot()
  const requests = []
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
      const promptText = [...userTexts].reverse().find(text => /(Restored seed prompt|Blank persisted prompt|Restored approval prompt)/.test(text)) ?? ''
      const lastUserIndex = userEntries.at(-1)?.index ?? -1
      const hasToolResult = messages.slice(lastUserIndex + 1).some(item => item.role === 'tool')
      requests.push({ model: payload.model, userText: promptText })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close' })
      const base = { id: `chatcmpl-${requests.length}`, object: 'chat.completion.chunk', created: 1, model: payload.model ?? 'delta-deterministic' }
      if (promptText.includes('Restored approval prompt') && !hasToolResult) {
        const toolArgs = { marker: 'probe-restored-approval.marker' }
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: 'delta_probe_approval', arguments: '' } }] }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(toolArgs) } }] }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`)
        res.end('data: [DONE]\n\n')
        return
      }
      const reply = promptText.includes('Restored seed prompt')
        ? 'Restored seed reply'
        : promptText.includes('Blank persisted prompt')
          ? 'Blank persisted reply'
          : 'Restored approval reply'
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))

  writeModelPatch(join(root, 'dsh-home'), `http://127.0.0.1:${server.address().port}/v1`)
  const seedOverlay = writeProbeOverlay(root, 'delta-web-kernel-restart-seed', seedFixture)
  const resumeOverlay = writeProbeOverlay(root, 'delta-web-kernel-restart-resume', resumeFixture)
  const seedResultPath = join(root, 'seed-result.json')
  const resumeResultPath = join(root, 'resume-result.json')
  t.after(async () => {
    try {
      server.close()
      server.closeAllConnections()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const seed = await runProfile(t, root, seedOverlay, {}, seedResultPath, process.env.DELTA_DSH_BASELINE_ROOT || runtimeRoot)
  assert.equal(seed.ok, true, seed.error)
  assert.equal(seed.blankPersisted, true)
  await delay(300)
  const resume = await runProfile(t, root, resumeOverlay, {}, resumeResultPath)
  assert.equal(resume.ok, true, resume.error)
  assert.equal(resume.seedReplyRestored, true)
  assert.equal(resume.blankReusedSameId, true)
  assert.deepEqual(resume.uiRequests.map(item => ({
    toolName: item.toolName,
    reason: item.reason,
    hasCallId: item.hasCallId,
  })), [{ toolName: 'delta_probe_approval', reason: 'allow probe approval', hasCallId: false }])
  assert.equal(resume.restoredMarkerExists, true)
  assert.ok(resume.assistantTexts.includes('Restored seed reply'))
  assert.ok(resume.assistantTexts.includes('Restored approval reply'))
  assert.ok(requests.some(request => request.userText.includes('Restored seed prompt')))
  assert.ok(requests.some(request => request.userText.includes('Blank persisted prompt')))
  assert.ok(requests.some(request => request.userText.includes('Restored approval prompt')))
})
