/**
 * P8 runtime connection audit (R8.07 slice).
 *
 * Launches the portable Delta desktop application with a CDP debugging port,
 * drives one deterministic keyless Word turn through the real composer, and
 * samples the TCP connection table of the whole process tree from launch to
 * turn completion. Fails when any endpoint owned by the tree is outside
 * loopback. The fixture model keeps the turn offline, so a non-loopback
 * endpoint is an unexpected egress attempt rather than a model call.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildDocx } from './fixtures/word-sample.mjs'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]
const PORT = 9223
const DATA_HOME = join(APP, '..', 'Data', 'Home')
const PROFILE = join(DATA_HOME, 'profiles', 'desktop')
const TASK = 'WORD_FIXTURE:input=sample.docx;output=revised.docx;find=alpha;replace=omega'
const SAMPLER = join(REPO_ROOT, 'scripts', 'acceptance', 'fixtures', 'connection-sampler.mjs')

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

/** Launch the desktop application with the CDP port; the caller owns the child. */
function launchApp() {
  return spawn(join(APP, 'Delta.exe'), [`--remote-debugging-port=${PORT}`], { stdio: 'ignore', windowsHide: true })
}

/** Stop the launched application and its descendants. */
function stopApp(child) {
  if (child.pid === undefined) return
  spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
}

/** Wait for the CDP page target URL of the running application. */
async function waitPage(deadlineMs = 60_000) {
  const deadline = Date.now() + deadlineMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const target = list.find(entry => entry.type === 'page')
      if (target !== undefined) return target.webSocketDebuggerUrl
    } catch {}
    await sleep(1000)
  }
  throw new Error('the desktop CDP page target did not appear')
}

/** One CDP connection with evaluate and input helpers. */
async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl)
  let nextId = 0
  const pending = new Map()
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  })
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  const send = (method, params = {}) => {
    const id = ++nextId
    socket.send(JSON.stringify({ id, method, params }))
    return new Promise(resolve => pending.set(id, resolve))
  }
  await send('Runtime.enable')
  return {
    send,
    async evaluate(expression) {
      const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (reply.result?.exceptionDetails !== undefined) throw new Error(`evaluate failed: ${JSON.stringify(reply.result.exceptionDetails).slice(0, 500)}`)
      return reply.result?.result?.value
    },
    close: () => socket.close(),
  }
}

/** Mount the fixture model and the Office plugin set in the desktop profile. */
function patchProfile() {
  const fixture = join(PROFILE, 'word-fixture-llm.mjs')
  writeFileSync(fixture, readFileSync(join(REPO_ROOT, 'scripts', 'acceptance', 'fixtures', 'word-fixture-llm.mjs')))
  const lines = [
    '# P8 connection audit: deterministic keyless model route plus the Office plugin set.',
    '- id: llm-deepseek',
    '  disabled: true',
    '- insert:',
    '    - id: office-kit',
    "      name: '@deepseek-ai/dsh-office-kit'",
    '    - id: tool-office',
    "      name: '@deepseek-ai/dsh-tool-office'",
    '    - id: skill-office',
    "      name: '@deepseek-ai/dsh-skill-office'",
    '    - id: word-fixture-llm',
    `      name: '${pathToFileURL(fixture).href}'`,
    '',
  ]
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), lines.join('\n'))
}

/** Point the default workspace at a fresh temporary directory holding the sample. */
function prepareWorkspace() {
  const workspace = mkdtempSync(join(tmpdir(), 'delta-p8-audit-'))
  writeFileSync(join(workspace, 'sample.docx'), buildDocx(['alpha beta', 'gamma delta']))
  const storagePath = join(DATA_HOME, 'storages', 'workspace.json')
  const storage = JSON.parse(readFileSync(storagePath, 'utf8'))
  const id = storage.global.defaultWorkspaceId
  storage.tables.workspaces[id].path = workspace
  writeFileSync(storagePath, `${JSON.stringify(storage, null, 2)}\n`)
  return workspace
}

/** Parse the sampler JSONL into endpoint observations and the final tree. */
function readSamplerEvidence(path) {
  if (!existsSync(path)) return { endpoints: [], treeSize: 1 }
  const entries = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const endpoints = entries.filter(entry => entry.kind === 'endpoint')
  const trees = entries.filter(entry => entry.kind === 'tree')
  return { endpoints, treeSize: trees.at(-1)?.size ?? 1, entries }
}

if (!existsSync(join(APP, 'Delta.exe'))) {
  console.error(`runtime-connection-audit: portable App not found at ${APP}; run pnpm run package:desktop:portable or pass --app`)
  process.exit(1)
}
const packaged = JSON.parse(readFileSync(join(APP, '..', 'Other', 'VERSION.json'), 'utf8'))
console.log(`runtime-connection-audit: auditing packaged build ${String(packaged.sourceCommit)} dirty=${String(packaged.sourceDirty)}`)

// First launch lets the application initialize its own profile and storage.
if (!existsSync(join(PROFILE, 'cordis.patch.yml')) || !existsSync(join(DATA_HOME, 'storages', 'workspace.json'))) {
  const child = launchApp()
  try {
    await waitPage()
    const storagePath = join(DATA_HOME, 'storages', 'workspace.json')
    const initialized = () => {
      if (!existsSync(storagePath)) return false
      const state = JSON.parse(readFileSync(storagePath, 'utf8'))
      const id = state.global?.defaultWorkspaceId
      return typeof id === 'string' && state.tables?.workspaces?.[id] !== undefined
    }
    const deadline = Date.now() + 120_000
    while (!initialized() && Date.now() < deadline) await sleep(1000)
    if (!initialized()) throw new Error('the desktop app did not initialize its workspace storage')
  } finally {
    stopApp(child)
    await sleep(2000)
  }
}
patchProfile()
const workspace = prepareWorkspace()
const evidencePath = join(workspace, 'connections.jsonl')

const child = launchApp()
let client
let sampler
let turnError
try {
  sampler = spawn(process.execPath, [SAMPLER, String(child.pid), evidencePath], { stdio: 'inherit', windowsHide: true })
  client = await connect(await waitPage())
  const readyDeadline = Date.now() + 60_000
  let ready = false
  while (!ready && Date.now() < readyDeadline) {
    const state = JSON.parse(await client.evaluate(`JSON.stringify({
      composer: Boolean(document.querySelector('[contenteditable]')),
      send: Boolean([...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === '\u53d1\u9001\u6d88\u606f')),
    })`))
    ready = state.composer && state.send
    if (!ready) await sleep(1000)
  }
  if (!ready) throw new Error('the desktop composer did not become ready')
  await client.evaluate(`(() => {
    const fresh = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === '\u65b0\u5efa\u4f1a\u8bdd')
    if (fresh) fresh.click()
    return 'new session step done'
  })()`)
  await sleep(1000)
  await client.evaluate(`(() => {
    const select = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === '\u9009\u62e9\u5de5\u4f5c\u533a')
    if (select) select.click()
    const item = [...document.querySelectorAll('button, [role="menuitem"]')].filter(element => (element.textContent ?? '').trim() === '\u9ed8\u8ba4\u5de5\u4f5c\u533a').pop()
    if (item) item.click()
    return 'workspace step done'
  })()`)
  await sleep(1000)
  await client.evaluate("document.querySelector('[contenteditable]')?.focus()")
  await client.send('Input.insertText', { text: TASK })
  const disabled = await client.evaluate(`(() => {
    const send = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === '\u53d1\u9001\u6d88\u606f')
    return send?.disabled ?? null
  })()`)
  if (disabled !== false) throw new Error(`the send button is not enabled after typing (disabled=${String(disabled)})`)
  await client.evaluate(`[...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === '\u53d1\u9001\u6d88\u606f').click()`)
  console.log('runtime-connection-audit: task sent through the desktop composer')

  const deadline = Date.now() + 240_000
  let answer
  while (Date.now() < deadline) {
    await sleep(2000)
    answer = await client.evaluate(`(() => {
      const nodes = [...document.querySelectorAll('*')].filter(element => element.children.length === 0 && /WORD_FIXTURE_RESULT/.test(element.textContent ?? ''))
      return nodes.map(node => node.textContent).join('\\n') || null
    })()`)
    if (answer) break
  }
  if (!answer) throw new Error('the desktop turn produced no WORD_FIXTURE_RESULT within 240s')
  console.log('runtime-connection-audit: deterministic turn completed')
} catch (error) {
  turnError = error
} finally {
  client?.close()
  sampler?.kill()
  stopApp(child)
  await sleep(1000)
}

const { endpoints, treeSize } = readSamplerEvidence(evidencePath)
const findings = endpoints.filter(endpoint => endpoint.loopback !== true)
console.log(`runtime-connection-audit: sampled ${endpoints.length} endpoint(s) across a ${treeSize}-process tree`)
for (const endpoint of endpoints) {
  console.log(`  ${endpoint.loopback === true ? 'loopback' : 'EXTERNAL'} pid=${endpoint.pid} ${endpoint.local} -> ${endpoint.remote} ${endpoint.state}`)
}
rmSync(workspace, { recursive: true, force: true })
if (turnError !== undefined) throw turnError
if (findings.length > 0) {
  console.error(`runtime-connection-audit: ${findings.length} non-loopback endpoint(s) observed`)
  process.exitCode = 1
} else {
  console.log('runtime-connection-audit ok: no connection outside loopback')
}
