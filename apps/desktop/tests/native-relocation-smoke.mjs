import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, renameSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const work = realpathSync(fileURLToPath(new URL('../../../.work', import.meta.url)))
const stage = process.argv[2]
if (!stage || !/^[a-zA-Z0-9_-]+$/.test(stage)) throw new Error('Specify the installed candidate directory under .work')
const original = join(work, stage, 'relocated', 'Delta 测试')
if (!existsSync(join(original, 'App', 'resources', 'app.asar'))) throw new Error('Expected relocated installed candidate')
if (!existsSync(join(original, 'Data', 'Home', 'desktop-shortcuts.json'))) {
  throw new Error('Expected persisted shortcut data before relocation')
}
const movedParent = join(work, stage, 'relocated-moved')
const moved = join(movedParent, 'Delta 迁移 测试')
if (existsSync(moved)) throw new Error('Refusing to overwrite existing moved test data')
mkdirSync(movedParent, { recursive: true })

let electron
let socket
let wasMoved = false
let succeeded = false
try {
  renameSync(original, moved)
  wasMoved = true
  if (existsSync(original)) throw new Error('Original path remained available after move')
  const application = join(moved, 'App')
  const env = { ...process.env, DELTA_LOCAL_MODEL_KEY: 'local-fixture-only' }
  for (const key of Object.keys(env)) {
    if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_|API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(key)) delete env[key]
  }
  electron = spawn(join(application, 'electron.exe'), [
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    join(application, 'resources', 'app.asar'),
  ], { cwd: application, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  let port
  electron.stderr.setEncoding('utf8')
  electron.stderr.on('data', chunk => { port ??= chunk.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1] })
  let target
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = port && await fetch(`http://127.0.0.1:${port}/json/list`)
      if (response?.ok) {
        target = (await response.json()).find(item => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))
        if (target) break
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (!target) throw new Error(`Moved desktop target missing: exit=${electron.exitCode}`)
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let id = 100
  let rendererErrors = 0
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown'
      || (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error')) rendererErrors++
  })
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }))
  async function inspect(expression) {
    const key = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Relocation evaluation timed out')), 15000)
      let retries = 0
      function receive(event) {
        const message = JSON.parse(event.data)
        if (message.id !== key) return
        if (message.error?.message?.includes('context was destroyed') && retries++ < 3) {
          setTimeout(send, 200)
          return
        }
        socket.removeEventListener('message', receive)
        clearTimeout(timer)
        if (message.error || message.result?.exceptionDetails) reject(new Error('Relocation evaluation failed'))
        else resolve(message.result?.result?.value)
      }
      const send = () => socket.send(JSON.stringify({ id: key, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
      socket.addEventListener('message', receive)
      send()
    })
  }
  const ready = await inspect(`new Promise(resolve => {
    let attempts = 0
    const check = () => {
      const complete = document.readyState === 'complete' && document.querySelectorAll('button').length > 0
        && !!document.querySelector('textarea,[contenteditable=true]')
      if (complete || ++attempts >= 80) resolve(complete)
      else setTimeout(check, 100)
    }
    check()
  })`)
  if (!ready) throw new Error('Moved native Web UI did not become ready')
  for (let index = 0; index < 5; index++) {
    await inspect(`new Promise(resolve => {
      const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length
        && ['稍后配置', '继续'].includes(item.innerText.trim()))
      button?.click()
      setTimeout(resolve, 350)
    })`)
  }
  const opened = await inspect(`new Promise(resolve => {
    const clickText = text => {
      const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length
        && (item.innerText.trim() === text || item.title === text || item.getAttribute('aria-label') === text))
      if (button) { button.click(); return true }
      return false
    }
    const chinese = document.documentElement.lang.startsWith('zh')
    clickText(chinese ? '菜单' : 'Menu')
    setTimeout(() => {
      clickText(chinese ? '设置' : 'Settings')
      resolve(true)
    }, 250)
  })`)
  if (!opened) throw new Error('Could not open relocated settings')
  const settings = await inspect(`new Promise(resolve => {
    let attempts = 0
    const labels = ['浅色', '深色', '跟随系统', 'Light', 'Dark', 'System']
    const check = () => {
      const buttons = [...document.querySelectorAll('button')].filter(item => labels.includes(item.innerText.trim()))
      const selected = buttons.find(item => /selected/i.test(item.className))?.innerText.trim()
      const language = [...(document.querySelector('.VOzbGW_panel') ?? document).querySelectorAll('button[aria-haspopup="menu"]')].find(item => item.getClientRects().length)?.innerText.trim()
      if (selected || ++attempts >= 60) resolve({ theme: selected, language, lang: document.documentElement.lang })
      else setTimeout(check, 100)
    }
    check()
  })`)
  if (settings.language !== '中文' || !settings.lang.startsWith('zh')) throw new Error(`Language did not survive relocation: ${JSON.stringify(settings)}`)
  const openedShortcuts = await inspect(`(() => {
    const button = [...(document.querySelector('.VOzbGW_panel') ?? document).querySelectorAll('button')]
      .find(item => item.getClientRects().length && ['编辑快捷键', 'Edit shortcuts'].includes(item.innerText.trim()))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (!openedShortcuts) throw new Error('Shortcut editor trigger is missing after relocation')
  const shortcut = await inspect(`new Promise(resolve => {
    let attempts = 0
    const check = () => {
      const row = [...document.querySelectorAll('button[class*="_rowButton"]')]
        .find(item => item.getClientRects().length && (item.getAttribute('aria-label') ?? '').includes('快捷键速查'))
      if (row) resolve(row.closest('li')?.innerText.trim() ?? '')
      else if (++attempts >= 60) resolve('')
      else setTimeout(check, 100)
    }
    check()
  })`)
  if (!shortcut.includes('Ctrl') || !shortcut.includes('Shift') || !shortcut.includes('Y')) {
    throw new Error(`Shortcut binding did not survive relocation: ${JSON.stringify(shortcut)}`)
  }
  if (rendererErrors) throw new Error('Relocated renderer reported errors')
  try { socket.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); socket.close() } catch {}
  let forced = false
  await new Promise(resolve => {
    if (electron.exitCode !== null || electron.signalCode !== null) return resolve()
    const timer = setTimeout(() => {
      forced = true
      const taskkill = spawn('taskkill', ['/pid', String(electron.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      taskkill.once('close', resolve)
      taskkill.once('error', resolve)
    }, 5000)
    electron.once('close', () => { clearTimeout(timer); resolve() })
  })
  if (forced || electron.exitCode !== 0) throw new Error('Relocated desktop did not exit cleanly')
  succeeded = true
  console.log(JSON.stringify({
    status: 'PASS',
    movedFrom: 'relocated/Delta 测试',
    movedTo: 'relocated-moved/Delta 迁移 测试',
    original_path_removed_after_move: true,
    theme: settings.theme,
    language: settings.language,
    lang: settings.lang,
    shortcut,
    rendererErrors,
  }, null, 2))
} finally {
  try { socket?.close() } catch {}
  if (electron && electron.exitCode === null && electron.signalCode === null) {
    try { electron.kill() } catch {}
  }
  if (wasMoved && existsSync(moved)) {
    renameSync(moved, original)
    if (!succeeded) console.error('Restored original relocated path after failed smoke.')
  }
}
