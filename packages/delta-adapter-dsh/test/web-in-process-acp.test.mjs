import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const fixturePath = resolve(repoRoot, 'packages', 'delta-adapter-dsh', 'test', 'fixtures', 'in-process-web-probe.mjs')
const configuredRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
const runtimeRoot = configuredRoot ? resolve(configuredRoot) : undefined
const skip = runtimeRoot
  ? false
  : 'DELTA_DSH_CANDIDATE_ROOT must point to a verified DSH candidate package root'

function workspaceRoot() {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const root = mkdtempSync(join(repoRoot, '.work', 'dsh-web-in-process-acp-'))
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
  env.DELTA_DSH_CANDIDATE_ROOT = runtimeRoot
  env.DELTA_WEB_ACP_PROBE_RESULT = resultPath
  env.DELTA_WEB_ACP_PROBE_CWD = join(root, 'workspace')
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
            input: [text]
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
    - id: delta-in-process-acp-probe
      name: ${JSON.stringify(fixturePath)}
`)
  return overlay
}

async function waitAtMost(promise, ms, message) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise(resolveClose => child.once('close', resolveClose))
  try { child.kill() } catch { /* already exited */ }
  try {
    await waitAtMost(closed, 2_000, 'DSH web profile child did not stop')
  } catch (error) {
    try { child.kill('SIGKILL') } catch { /* already exited */ }
    throw error
  }
}

test('locked DSH web profile hosts the ACP bridge and a product prompt in the same process', { skip }, async t => {
  const root = workspaceRoot()
  const resultPath = join(root, 'probe-result.json')
  const requests = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const payload = JSON.parse(body)
      requests.push(payload)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close' })
      const base = {
        id: 'chatcmpl-web-in-process',
        object: 'chat.completion.chunk',
        created: 1,
        model: payload.model ?? 'delta-deterministic',
      }
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'In-process web reply' }, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))

  writeModelPatch(join(root, 'dsh-home'), `http://127.0.0.1:${server.address().port}/v1`)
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
  let startupError
  const webReady = Promise.withResolvers()
  void webReady.promise.catch(() => {})
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    stdout += chunk
    if (stdout.includes('dsh web: http://127.0.0.1:')) webReady.resolve()
  })
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4096) })
  child.once('error', error => {
    startupError = error
    webReady.reject(error)
  })
  t.after(async () => {
    try {
      await stopChild(child)
    } finally {
      server.close()
      server.closeAllConnections()
      rmSync(root, { recursive: true, force: true })
    }
  })

  let result
  for (let attempt = 0; attempt < 600; attempt++) {
    if (startupError) throw new Error(`DSH web profile failed to start: ${startupError.message}`)
    if (existsSync(resultPath)) {
      result = JSON.parse(readFileSync(resultPath, 'utf8'))
      break
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`DSH web profile exited before the probe completed: code=${child.exitCode} signal=${child.signalCode} ${stderr}`)
    }
    await delay(50)
  }
  assert.ok(result, `DSH web profile probe did not produce a result. stdout=${stdout.slice(-2000)} stderr=${stderr}`)
  assert.equal(result.ok, true, result.error)
  await waitAtMost(
    webReady.promise,
    10_000,
    `DSH web profile did not become ready. stdout=${stdout.slice(-2000)} stderr=${stderr}`,
  )

  assert.equal(result.pid, child.pid)
  assert.equal(result.terminal, 'idle')
  assert.equal(result.stopReason, 'end_turn')
  assert.equal(result.messages.some(message => message.role === 'assistant' && message.text === 'In-process web reply'), true)
  const capabilities = Object.fromEntries(result.capabilities.map(item => [item.id, item.status]))
  assert.equal(capabilities['session.list'], 'supported')
  assert.equal(capabilities['session.persistedReplay'], 'supported')
  assert.equal(capabilities['session.steer'], 'supported')
  assert.equal(requests.length >= 1, true)
  assert.equal(requests.some(request => JSON.stringify(request.messages ?? []).includes('In-process web probe prompt')), true)
})
