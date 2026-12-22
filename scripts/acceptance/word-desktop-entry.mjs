/**
 * W1 Desktop entry acceptance.
 *
 * Launches the portable Delta desktop application with a CDP debugging port,
 * drives the real composer through CDP input events, and asserts that a real
 * Word revision is produced in a temporary workspace while the source document
 * stays unchanged. The deterministic fixture model and the Office plugin set
 * are mounted through the desktop profile patch; no credentials or model
 * service are used.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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

const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')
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
    '# W1 gate: deterministic keyless model route plus the Office plugin set.',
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
  const workspace = mkdtempSync(join(tmpdir(), 'delta-w1-workspace-'))
  writeFileSync(join(workspace, 'sample.docx'), buildDocx(['alpha beta', 'gamma delta']))
  const storagePath = join(DATA_HOME, 'storages', 'workspace.json')
  const storage = JSON.parse(readFileSync(storagePath, 'utf8'))
  const id = storage.global.defaultWorkspaceId
  storage.tables.workspaces[id].path = workspace
  writeFileSync(storagePath, `${JSON.stringify(storage, null, 2)}\n`)
  return workspace
}

if (!existsSync(join(APP, 'Delta.exe'))) {
  console.error(`word-desktop-entry: portable App not found at ${APP}; run pnpm run package:desktop:portable or pass --app`)
  process.exit(1)
}

// First launch lets the application initialize its own profile and storage.
if (!existsSync(join(PROFILE, 'cordis.patch.yml'))) {
  const child = launchApp()
  try {
    await waitPage()
  } finally {
    stopApp(child)
    await sleep(2000)
  }
}
patchProfile()
const workspace = prepareWorkspace()
const sampleDigest = sha256(join(workspace, 'sample.docx'))

let child = launchApp()
let client
try {
  client = await connect(await waitPage())
  // The CDP page exists before the React composer mounts; wait for it.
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
  // Start a fresh session so no restored session keeps an older working directory.
  await client.evaluate(`(() => {
    const fresh = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === '\u65b0\u5efa\u4f1a\u8bdd')
    if (fresh) fresh.click()
    return 'new session step done'
  })()`)
  await sleep(1000)
  // Select the default workspace when the new-session screen asks for one.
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
  console.log('word-desktop-entry: task sent through the desktop composer')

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
  if (!answer.includes('"matched":true') || !answer.includes('"kind":"insertion"')) {
    throw new Error(`unexpected revision report: ${answer.slice(0, 500)}`)
  }

  const destination = join(workspace, 'revised.docx')
  if (!existsSync(destination)) throw new Error('the desktop turn produced no output document')
  if (sha256(join(workspace, 'sample.docx')) !== sampleDigest) throw new Error('the source document changed')
  const python = join(APP, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'python', 'python.exe')
  const document = spawnSync(python, ['-c', 'import sys, zipfile; sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode())', destination], { encoding: 'utf8' })
  if (document.status !== 0) throw new Error(`output is not a readable DOCX archive: ${(document.stderr ?? '').slice(0, 500)}`)
  if (!document.stdout.includes('w:ins') || !document.stdout.includes('w:del')) throw new Error('output carries no tracked revisions')
  console.log(`word-desktop-entry: tracked revision committed (${answer.length} chars), source unchanged`)
  console.log('word-desktop-entry ok')
} finally {
  client?.close()
  stopApp(child)
  rmSync(workspace, { recursive: true, force: true })
}
