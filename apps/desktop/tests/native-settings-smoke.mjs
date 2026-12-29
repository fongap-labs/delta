import { spawn } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const work = realpathSync(fileURLToPath(new URL('../../../.work', import.meta.url)))
const stage = process.argv[2]
if (!stage || !/^[a-zA-Z0-9_-]+$/.test(stage)) throw new Error('Specify the staged package directory under .work')
const staged = join(work, stage, '.packaging')
const relocated = join(work, stage, 'relocated', 'Delta 测试')
const usingStaging = existsSync(join(staged, 'app', 'resources', 'app.asar'))
const application = usingStaging ? join(staged, 'app') : join(relocated, 'App')
if (!application.startsWith(work + sep) || !existsSync(join(application, 'resources', 'app.asar'))) {
  throw new Error('Expected a packaged desktop under .work staging or relocated candidate')
}
const env = { ...process.env, DELTA_LOCAL_MODEL_KEY: 'local-fixture-only' }
for (const key of Object.keys(env)) {
  if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_|API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(key)) delete env[key]
}

async function openApp() {
  const electron = spawn(join(application, 'electron.exe'), [
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    join(application, 'resources', 'app.asar'),
  ], { cwd: application, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  let port
  let stderr = ''
  electron.stderr.setEncoding('utf8')
  electron.stderr.on('data', chunk => {
    stderr = `${stderr}${chunk}`.slice(-1200)
    port ??= chunk.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1]
  })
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
  if (!target) {
    electron.kill()
    throw new Error(`Settings smoke target missing: exit=${electron.exitCode} ${stderr.slice(-200)}`)
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl)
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
      const timer = setTimeout(() => reject(new Error('Settings evaluation timed out')), 15000)
      function receive(event) {
        const message = JSON.parse(event.data)
        if (message.id !== key) return
        if (message.error?.message?.includes('context was destroyed') && retries++ < 3) {
          setTimeout(send, 200)
          return
        }
        socket.removeEventListener('message', receive)
        clearTimeout(timer)
        if (message.error || message.result?.exceptionDetails) {
          reject(new Error(`Settings evaluation failed: ${message.error?.message ?? message.result?.exceptionDetails?.exception?.description ?? message.result?.exceptionDetails?.text ?? 'unknown'}`))
        } else resolve(message.result?.result?.value)
      }
      let retries = 0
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
  if (!ready) throw new Error('Native Web UI did not become ready')
  for (let index = 0; index < 5; index++) {
    await inspect(`new Promise(resolve => {
      const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length
        && ['稍后配置', '继续'].includes(item.innerText.trim()))
      button?.click()
      setTimeout(resolve, 350)
    })`)
  }
  async function cdp(method, params = {}) {
    const key = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Settings CDP timed out: ${method}`)), 10000)
      function receive(event) {
        const message = JSON.parse(event.data)
        if (message.id !== key) return
        socket.removeEventListener('message', receive)
        clearTimeout(timer)
        if (message.error) reject(new Error(`Settings CDP failed: ${message.error.message}`))
        else resolve(message.result)
      }
      socket.addEventListener('message', receive)
      socket.send(JSON.stringify({ id: key, method, params }))
    })
  }
  async function openSettings() {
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
    if (!opened) throw new Error('Could not open settings')
    const panel = await inspect(`new Promise(resolve => {
      let attempts = 0
      const labels = ['浅色', '深色', '跟随系统', 'Light', 'Dark', 'System']
      const check = () => {
        const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length && labels.includes(item.innerText.trim()))
        if (button) resolve(true)
        else if (++attempts >= 60) resolve(false)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!panel) throw new Error('Settings appearance controls did not appear')
  }
  async function chooseTheme(text) {
    const chosen = await inspect(`(() => {
      const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length && item.innerText.trim() === ${JSON.stringify(text)})
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!chosen) throw new Error(`Theme option is missing: ${text}`)
  }
  async function themeSnapshot() {
    return inspect(`new Promise(resolve => {
      let attempts = 0
      const labels = ['浅色', '深色', '跟随系统', 'Light', 'Dark', 'System']
      const check = () => {
        const buttons = [...document.querySelectorAll('button')].filter(item => labels.includes(item.innerText.trim()))
        const selected = buttons.find(item => /selected/i.test(item.className))?.innerText.trim()
        const source = document.documentElement.dataset.dsThemeSource
        if ((source && selected) || ++attempts >= 60) resolve({ source, selected, buttons: buttons.map(item => item.innerText.trim()), lang: document.documentElement.lang })
        else setTimeout(check, 100)
      }
      check()
    })`)
  }
  async function openLanguageMenu() {
    const opened = await inspect(`(() => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const button = [...panel.querySelectorAll('button[aria-haspopup="menu"]')].find(item => item.getClientRects().length)
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!opened) throw new Error('Language selector is missing')
    await inspect('new Promise(resolve => setTimeout(resolve, 300))')
  }
  async function chooseLanguage(label) {
    const chosen = await inspect(`(() => {
      const candidates = [...document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],[role="option"],button')]
      const item = candidates.find(element => element.getClientRects().length && element.innerText?.trim() === ${JSON.stringify(label)})
      if (!item) return false
      item.click()
      return true
    })()`)
    if (!chosen) throw new Error(`Language option is missing: ${label}`)
  }
  async function languageSnapshot() {
    return inspect(`(() => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const button = [...panel.querySelectorAll('button[aria-haspopup="menu"]')].find(item => item.getClientRects().length)
      return { label: button?.innerText.trim(), lang: document.documentElement.lang }
    })()`)
  }
  async function openShortcuts() {
    const opened = await inspect(`(() => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const button = [...panel.querySelectorAll('button')].find(item => item.getClientRects().length
        && ['编辑快捷键', 'Edit shortcuts'].includes(item.innerText.trim()))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!opened) throw new Error('Shortcut editor trigger is missing')
    const ready = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const row = [...document.querySelectorAll('button[class*="_rowButton"]')].find(item => item.getClientRects().length)
        if (row) resolve(true)
        else if (++attempts >= 60) resolve(false)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!ready) throw new Error('Shortcut editor dialog did not open')
  }
  async function editFirstShortcut() {
    const before = await inspect(`(() => {
      const row = [...document.querySelectorAll('button[class*="_rowButton"]')].find(item => item.getClientRects().length)
      if (!row) return null
      row.click()
      return { label: row.getAttribute('aria-label'), text: row.closest('li')?.innerText.trim() }
    })()`)
    if (!before) throw new Error('Shortcut row is missing')
    const editorReady = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const recorder = document.querySelector('[data-shortcut-modal="shortcut-edit"] button[class*="_recorder"]')
        if (recorder && !recorder.disabled) resolve(true)
        else if (++attempts >= 60) resolve(false)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!editorReady) throw new Error('Shortcut recorder did not become ready')
    const key = { key: 'Y', code: 'KeyY', windowsVirtualKeyCode: 89, nativeVirtualKeyCode: 89, modifiers: 10 }
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
    const after = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const open = document.querySelector('[data-shortcut-modal="shortcut-edit"]')
        const row = [...document.querySelectorAll('button[class*="_rowButton"]')].find(item => item.getAttribute('aria-label') === ${JSON.stringify(before.label)})
        if (!open && row) resolve(row.closest('li')?.innerText.trim())
        else if (++attempts >= 80) resolve(null)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!after || after === before.text) throw new Error(`Shortcut did not save: ${JSON.stringify({ before, after })}`)
    return { label: before.label, before: before.text, after }
  }
  async function readShortcut(label) {
    return inspect(`(() => {
      const row = [...document.querySelectorAll('button[class*="_rowButton"]')].find(item => item.getAttribute('aria-label') === ${JSON.stringify(label)})
      return row?.closest('li')?.innerText.trim() ?? null
    })()`)
  }
  async function readShortcutRows() {
    return inspect(`[...document.querySelectorAll('button[class*="_rowButton"]')]
      .filter(item => item.getClientRects().length)
      .map(item => ({ label: item.getAttribute('aria-label'), text: item.closest('li')?.innerText.trim() ?? '' }))`)
  }
  async function attemptShortcutConflict(label) {
    const before = await inspect(`(() => {
      const row = [...document.querySelectorAll('button[class*="_rowButton"]')].find(item => item.getAttribute('aria-label') === ${JSON.stringify(label)})
      if (!row) return null
      row.click()
      return row.closest('li')?.innerText.trim()
    })()`)
    if (!before) throw new Error(`Shortcut row is missing: ${label}`)
    const ready = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const recorder = document.querySelector('[data-shortcut-modal="shortcut-edit"] button[class*="_recorder"]')
        if (recorder && !recorder.disabled) resolve(true)
        else if (++attempts >= 60) resolve(false)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!ready) throw new Error('Shortcut conflict recorder did not become ready')
    const key = { key: 'Y', code: 'KeyY', windowsVirtualKeyCode: 89, nativeVirtualKeyCode: 89, modifiers: 10 }
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
    const conflict = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const editor = document.querySelector('[data-shortcut-modal="shortcut-edit"]')
        const recorder = editor?.querySelector('button[class*="_recorder"]')
        if (editor && recorder?.getAttribute('aria-invalid') === 'true') {
          resolve({ editorOpen: true, invalid: true, message: recorder.closest('[class*="_inlineEditor"]')?.innerText.trim() ?? '' })
        } else if (!editor || ++attempts >= 60) resolve({ editorOpen: !!editor, invalid: false, message: '' })
        else setTimeout(check, 100)
      }
      check()
    })`)
    const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...escape })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...escape })
    const after = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const editor = document.querySelector('[data-shortcut-modal="shortcut-edit"]')
        const row = [...document.querySelectorAll('button[class*="_rowButton"]')].find(item => item.getAttribute('aria-label') === ${JSON.stringify(label)})
        if (!editor && row) resolve(row.closest('li')?.innerText.trim())
        else if (++attempts >= 60) resolve(null)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!conflict.invalid || !conflict.editorOpen || !after || after !== before) {
      throw new Error(`Shortcut conflict handling failed: ${JSON.stringify({ label, before, conflict, after })}`)
    }
    return { label, before, after, ...conflict }
  }
  async function adjustFontSize(label) {
    const clicked = await inspect(`(() => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const button = [...panel.querySelectorAll('button')].find(item => item.getClientRects().length && item.getAttribute('aria-label') === ${JSON.stringify(label)})
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!clicked) throw new Error(`Font size control is missing: ${label}`)
  }
  async function fontSnapshot() {
    return inspect(`new Promise(resolve => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const step = [...panel.querySelectorAll('[class*="_stepper"]')].find(item => item.getClientRects().length)
      const value = step?.querySelector('[class*="_value"]')?.innerText.trim()
      if (value) resolve({ value, buttons: [...step.querySelectorAll('button')].map(item => item.getAttribute('aria-label')).filter(Boolean) })
      else setTimeout(() => resolve({ value: null, buttons: [] }), 150)
    })`)
  }
  async function openShortcutsRaw() {
    const clicked = await inspect(`(() => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const button = [...panel.querySelectorAll('button')].find(item => item.getClientRects().length
        && ['编辑快捷键', 'Edit shortcuts'].includes(item.innerText.trim()))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!clicked) throw new Error('Shortcut editor trigger is missing')
    await inspect('new Promise(resolve => setTimeout(resolve, 800))')
    return inspect(`(() => {
      const text = document.body.innerText
      const dialog = [...document.querySelectorAll('[role="dialog"],[class*="_dialog"]')].find(item => item.getClientRects().length)
      return {
        corruptionText: /配置内容损坏|configuration.*corrupt/i.test(text),
        futureText: /更新版本|newer version|future version/i.test(text),
        reloadText: /刷新页面|重新启动|reload|restart/i.test(text),
        rows: document.querySelectorAll('button[class*="_rowButton"]').length,
        dialog: dialog?.innerText.slice(0, 500) ?? '',
      }
    })()`)
  }
  async function showAbout() {
    const opened = await inspect(`new Promise(resolve => {
      const clickLabel = labels => {
        const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length
          && (labels.includes(item.innerText.trim()) || labels.includes(item.title) || labels.includes(item.getAttribute('aria-label'))))
        if (button) { button.click(); return true }
        return false
      }
      const chinese = document.documentElement.lang.startsWith('zh')
      clickLabel(chinese ? ['菜单'] : ['Menu'])
      setTimeout(() => {
        clickLabel(chinese ? ['关于 Delta'] : ['About Delta'])
        resolve(true)
      }, 250)
    })`)
    if (!opened) throw new Error('Could not open About dialog')
    return inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const dialog = document.querySelector('.delta-about')
        const text = dialog?.querySelector('.delta-version')?.innerText.trim() ?? ''
        if (dialog?.open && text.startsWith('Delta · ')) resolve({ open: dialog.open, version: text })
        else if (++attempts >= 80) resolve({ open: !!dialog?.open, version: text })
        else setTimeout(check, 100)
      }
      check()
    })`)
  }
  async function closeAbout() {
    await inspect(`document.querySelector('.delta-about button')?.click()`)
    return inspect(`document.querySelector('.delta-about')?.open === false`)
  }
  async function resetShortcut(keyword) {
    const target = await inspect(`(() => {
      const row = [...document.querySelectorAll('button[class*="_rowButton"]')]
        .find(item => item.getClientRects().length && (item.getAttribute('aria-label') ?? '').includes(${JSON.stringify(keyword)}))
      if (!row) return null
      const label = row.getAttribute('aria-label')
      const before = row.closest('li')?.innerText.trim() ?? ''
      row.click()
      return { label, before }
    })()`)
    if (!target) throw new Error(`Shortcut row is missing for reset: ${keyword}`)
    const ready = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const editor = document.querySelector('[data-shortcut-modal="shortcut-edit"]')
        if (editor) resolve(true)
        else if (++attempts >= 60) resolve(false)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!ready) throw new Error('Shortcut editor did not open for reset')
    const clicked = await inspect(`(() => {
      const editor = document.querySelector('[data-shortcut-modal="shortcut-edit"]')
      const button = [...editor.querySelectorAll('button')].find(item => {
        const text = item.innerText.trim()
        const aria = item.getAttribute('aria-label')
        const resetLabels = ['重置', '恢复默认', 'Reset', 'Reset to default']
        return resetLabels.includes(text) || resetLabels.includes(aria)
      })
      if (!button || button.disabled) return false
      button.click()
      return true
    })()`)
    if (!clicked) throw new Error('Shortcut reset action is missing')
    const after = await inspect(`new Promise(resolve => {
      let attempts = 0
      const check = () => {
        const editor = document.querySelector('[data-shortcut-modal="shortcut-edit"]')
        const row = [...document.querySelectorAll('button[class*="_rowButton"]')]
          .find(item => item.getAttribute('aria-label') === ${JSON.stringify(target.label)})
        const text = row?.closest('li')?.innerText.trim() ?? ''
        if (!editor && text && text !== ${JSON.stringify(target.before)}) resolve(text)
        else if (++attempts >= 80) resolve(text)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!after || after === target.before) throw new Error(`Shortcut reset did not change binding: ${JSON.stringify({ target, after })}`)
    return { label: target.label, before: target.before, after }
  }
  async function shellLabels() {
    return inspect(`(() => {
      const texts = selector => [...document.querySelectorAll(selector)].map(item => (item.innerText || item.textContent || '').trim())
      return {
        barTitles: [...document.querySelectorAll('.delta-bar button')].map(item => item.title || item.getAttribute('aria-label') || ''),
        menuTexts: [...document.querySelectorAll('.delta-menu button')].map(item => (item.textContent || '').trim()),
        nativeNewSession: texts('.hHd-Xa_newSessionLabel')[0] ?? '',
        nativeHeading: texts('.pXSMma_titleGroup > span:first-child')[0] ?? '',
      }
    })()`)
  }
  async function close() {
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
    if (forced || electron.exitCode !== 0) throw new Error(`Settings desktop did not exit cleanly: ${stderr.slice(-240)}`)
  }
  return { rendererErrors: () => rendererErrors, inspect, openSettings, chooseTheme, themeSnapshot, openLanguageMenu, chooseLanguage, languageSnapshot, shellLabels, openShortcuts, openShortcutsRaw, editFirstShortcut, readShortcut, readShortcutRows, attemptShortcutConflict, resetShortcut, adjustFontSize, fontSnapshot, showAbout, closeAbout, close }
}

const missingShortcutOnly = process.argv.includes('--missing-shortcut-only')
const storageOnly = process.argv.includes('--ipc-storage-only')
const aboutOnly = process.argv.includes('--about-only')
const resetShortcutOnly = process.argv.includes('--reset-shortcut-only')
const corruptionOnly = process.argv.includes('--corruption-only')
const futureShortcutOnly = process.argv.includes('--future-shortcut-only')
const fontOnly = process.argv.includes('--font-only')
if (missingShortcutOnly) {
  const dataRoot = usingStaging ? join(staged, 'Data') : join(relocated, 'Data')
  const shortcutFile = join(dataRoot, 'Home', 'desktop-shortcuts.json')
  const backup = existsSync(shortcutFile) ? readFileSync(shortcutFile) : null
  let outcome
  try {
    rmSync(shortcutFile, { force: true })
    const missingFirst = await openApp()
    let editResult
    let defaultFastRow
    try {
      await missingFirst.openSettings()
      await missingFirst.openShortcuts()
      const rows = await missingFirst.readShortcutRows()
      if (!rows.length) throw new Error('Shortcut editor has no rows after missing shortcut file')
      defaultFastRow = rows.map(row => ({
        ...row,
        keys: row.text.split(/\r?\n/).map(part => part.trim()).filter(Boolean).slice(1),
      })).find(row => row.keys.length === 3 && row.keys[0] === 'Ctrl' && row.keys[1] === '+' && row.keys[2] === '/')
      if (!defaultFastRow) throw new Error(`Default shortcut fallback is missing Ctrl+/: ${JSON.stringify(rows)}`)
      const bodyText = await missingFirst.inspect('document.body.innerText')
      if (/配置内容损坏|configuration.*corrupt/i.test(bodyText)) {
        throw new Error('Missing shortcut file must fall back to defaults, not unreadable state')
      }
      if (existsSync(shortcutFile)) throw new Error('Reading defaults must not recreate the missing shortcut file')
      editResult = await missingFirst.editFirstShortcut()
      if (editResult.label !== defaultFastRow.label) {
        throw new Error(`Edited shortcut row did not match the Ctrl+/ target: ${JSON.stringify({ editResult, target: defaultFastRow.label })}`)
      }
      if (!existsSync(shortcutFile)) throw new Error('Editing a shortcut after a missing file did not create the file')
      const persistedRaw = readFileSync(shortcutFile, 'utf8')
      const persistedDocument = JSON.parse(persistedRaw)
      const profileOverrides = persistedDocument?.profiles?.['web:windows'] ?? {}
      const savedTarget = profileOverrides['shortcuts.open']
      const targetModifiers = savedTarget?.modifiers
      if (Object.keys(profileOverrides).length !== 1 || savedTarget?.code !== 'KeyY'
        || !Array.isArray(targetModifiers) || targetModifiers.length !== 2
        || !targetModifiers.includes('control') || !targetModifiers.includes('shift')) {
        throw new Error(`Recovered shortcut file does not contain web:windows shortcuts.open Ctrl+Shift+Y: ${persistedRaw.slice(0, 400)}`)
      }
      if (missingFirst.rendererErrors()) throw new Error('Renderer reported errors while recovering a missing shortcut file')
      await missingFirst.inspect('new Promise(resolve => setTimeout(resolve, 1800))')
    } finally {
      await missingFirst.close()
    }
    const missingSecond = await openApp()
    let persisted
    try {
      await missingSecond.openSettings()
      await missingSecond.openShortcuts()
      persisted = await missingSecond.readShortcut(editResult.label)
      if (persisted !== editResult.after) {
        throw new Error(`Recovered shortcut did not persist after restart: ${JSON.stringify({ editResult, persisted })}`)
      }
      if (missingSecond.rendererErrors()) throw new Error('Renderer reported errors after missing shortcut recovery restart')
    } finally {
      await missingSecond.close()
    }
    if (!existsSync(shortcutFile)) throw new Error('Recovered shortcut file disappeared after restart')
    outcome = { editResult, persisted, fileRecreated: true, defaultFastRow: defaultFastRow.text }
  } finally {
    if (backup === null) {
      rmSync(shortcutFile, { force: true })
      if (existsSync(shortcutFile)) throw new Error('Failed to remove test shortcut file during cleanup')
    } else {
      writeFileSync(shortcutFile, backup)
      if (!readFileSync(shortcutFile).equals(backup)) throw new Error('Failed to restore shortcut file backup')
    }
  }
  console.log({ status: 'PASS', ...outcome })
} else if (storageOnly) {
  const dataRoot = usingStaging ? join(staged, 'Data') : join(relocated, 'Data')
  const shortcutFile = join(dataRoot, 'Home', 'desktop-shortcuts.json')
  if (!existsSync(shortcutFile)) throw new Error('Expected existing shortcut file for IPC storage smoke')
  const backup = readFileSync(shortcutFile)
  const backupText = backup.toString('utf8')
  const storageApp = await openApp()
  try {
    const original = await storageApp.inspect('window.deltaDesktop.readShortcutConfig()')
    if (typeof original !== 'string' || original !== backupText) {
      throw new Error('Desktop shortcut IPC did not return persisted document')
    }
    const oversized = 'x'.repeat(100_001)
    const rejected = await storageApp.inspect(`window.deltaDesktop.writeShortcutConfig(${JSON.stringify(oversized)})`)
    if (rejected !== false) throw new Error(`Oversized shortcut document was not rejected: ${JSON.stringify(rejected)}`)
    if (readFileSync(shortcutFile, 'utf8') !== backupText) throw new Error('Oversized shortcut write changed persisted file')
    const afterOversized = await storageApp.inspect('window.deltaDesktop.readShortcutConfig()')
    if (afterOversized !== backupText) throw new Error('Shortcut read changed after rejected oversized write')
    rmSync(shortcutFile)
    const missing = await storageApp.inspect('window.deltaDesktop.readShortcutConfig()')
    if (missing !== null) throw new Error(`Missing shortcut file must read as null: ${JSON.stringify(missing)}`)
    writeFileSync(shortcutFile, backup)
    const restored = await storageApp.inspect('window.deltaDesktop.readShortcutConfig()')
    if (restored !== backupText) throw new Error('Shortcut document did not restore after missing-file check')
    chmodSync(shortcutFile, 0o444)
    let readOnlyRejected
    try {
      readOnlyRejected = await storageApp.inspect(`window.deltaDesktop.writeShortcutConfig(${JSON.stringify('{"schemaVersion":1,"profiles":{}}')})`)
    } finally {
      chmodSync(shortcutFile, 0o666)
    }
    if (readOnlyRejected !== false) throw new Error(`Read-only shortcut write was not rejected: ${JSON.stringify(readOnlyRejected)}`)
    if (readFileSync(shortcutFile, 'utf8') !== backupText) throw new Error('Read-only replacement changed previous shortcut file')
    const leftoverTemps = readdirSync(join(dataRoot, 'Home')).filter(name => name.startsWith('desktop-shortcuts.json.') && name.endsWith('.tmp'))
    if (leftoverTemps.length) throw new Error(`Failed shortcut write left temporary files: ${JSON.stringify(leftoverTemps)}`)
    if (storageApp.rendererErrors()) throw new Error('Renderer reported errors during shortcut IPC validation')
    console.log({
      status: 'PASS',
      persistedLength: original.length,
      oversizedRejected: rejected === false,
      oldFilePreservedOnRejectedWrite: true,
      missingFileReadsNull: missing === null,
      restoredAfterMissing: restored === backupText,
      readOnlyWriteRejected: readOnlyRejected === false,
      tempFileCleaned: leftoverTemps.length === 0,
    })
  } finally {
    if (!existsSync(shortcutFile)) writeFileSync(shortcutFile, backup)
    await storageApp.close().catch(() => {})
  }
} else if (aboutOnly) {
  const aboutApp = await openApp()
  try {
    const about = await aboutApp.showAbout()
    if (!about.open || !about.version.includes('0.4.0-rc.1')) {
      throw new Error(`About dialog did not show runtime version: ${JSON.stringify(about)}`)
    }
    const closed = await aboutApp.closeAbout()
    if (!closed) throw new Error('About dialog did not close')
    if (aboutApp.rendererErrors()) throw new Error('Renderer reported errors in About dialog')
    console.log({ status: 'PASS', about, closed })
  } finally {
    await aboutApp.close().catch(() => {})
  }
} else if (resetShortcutOnly) {
  const resetFirst = await openApp()
  let resetResult
  try {
    await resetFirst.openSettings()
    await resetFirst.openShortcuts()
    resetResult = await resetFirst.resetShortcut('快捷键速查')
    if (!resetResult.after.includes('/') || resetResult.after.includes('Y')) {
      throw new Error(`Shortcut did not reset to default: ${JSON.stringify(resetResult)}`)
    }
    if (resetFirst.rendererErrors()) throw new Error('Renderer reported errors while resetting shortcut')
    await resetFirst.inspect('new Promise(resolve => setTimeout(resolve, 1800))')
  } finally {
    await resetFirst.close().catch(() => {})
  }
  const resetSecond = await openApp()
  try {
    await resetSecond.openSettings()
    await resetSecond.openShortcuts()
    const resetPersisted = await resetSecond.readShortcut(resetResult.label)
    if (resetPersisted !== resetResult.after) {
      throw new Error(`Reset shortcut did not persist: ${JSON.stringify({ resetResult, resetPersisted })}`)
    }
    if (resetSecond.rendererErrors()) throw new Error('Renderer reported errors after reset restart')
    console.log({ status: 'PASS', resetResult, resetPersisted })
  } finally {
    await resetSecond.close().catch(() => {})
  }
} else if (corruptionOnly) {
  const dataRoot = usingStaging ? join(staged, 'Data') : join(relocated, 'Data')
  const shortcutFile = join(dataRoot, 'Home', 'desktop-shortcuts.json')
  const backup = readFileSync(shortcutFile)
  const backupText = backup.toString('utf8')
  if (!backupText.includes('KeyY')) throw new Error('Expected persisted custom shortcut before corruption smoke')
  const malformed = '{ this is not valid shortcut json'
  writeFileSync(shortcutFile, malformed)
  let restored = false
  let brokenApp
  try {
    brokenApp = await openApp()
    await brokenApp.openSettings()
    const corrupted = await brokenApp.openShortcutsRaw()
    if (!corrupted.corruptionText) throw new Error(`Corruption warning did not appear: ${JSON.stringify(corrupted)}`)
    if (readFileSync(shortcutFile, 'utf8') !== malformed) throw new Error('Corrupted shortcut file was silently overwritten')
    if (brokenApp.rendererErrors()) throw new Error('Renderer reported errors while loading corrupted shortcut configuration')
    await brokenApp.close()
    writeFileSync(shortcutFile, backup)
    restored = true
    const recoveredApp = await openApp()
    try {
      await recoveredApp.openSettings()
      await recoveredApp.openShortcuts()
      const rows = await recoveredApp.readShortcutRows()
      const row = rows.find(item => (item.label ?? '').includes('快捷键速查'))
      if (!row || !row.text.includes('Shift') || !row.text.includes('Y')) {
        throw new Error(`Shortcut did not recover after restoring backup: ${JSON.stringify(rows)}`)
      }
      if (recoveredApp.rendererErrors()) throw new Error('Renderer reported errors after shortcut recovery')
      console.log({
        status: 'PASS',
        corruptionWarning: corrupted.corruptionText,
        reloadHint: corrupted.reloadText,
        corruptedFilePreservedUntilRepair: true,
        recoveredShortcut: row.text,
      })
    } finally {
      await recoveredApp.close().catch(() => {})
    }
  } finally {
    try { await brokenApp?.close() } catch {}
    if (!restored) writeFileSync(shortcutFile, backup)
  }
} else if (futureShortcutOnly) {
  const dataRoot = usingStaging ? join(staged, 'Data') : join(relocated, 'Data')
  const shortcutFile = join(dataRoot, 'Home', 'desktop-shortcuts.json')
  const backup = readFileSync(shortcutFile)
  const backupText = backup.toString('utf8')
  if (!backupText.includes('KeyY')) throw new Error('Expected persisted custom shortcut before future-version smoke')
  const futureDocument = `${JSON.stringify({ schemaVersion: 99, profiles: {} }, null, 2)}\n`
  writeFileSync(shortcutFile, futureDocument)
  let failedApp
  let outcome
  try {
    failedApp = await openApp()
    await failedApp.openSettings()
    const future = await failedApp.openShortcutsRaw()
    if (!future.futureText) throw new Error(`Future-version warning did not appear: ${JSON.stringify(future)}`)
    if (readFileSync(shortcutFile, 'utf8') !== futureDocument) {
      throw new Error('Future-version shortcut file was silently overwritten')
    }
    if (failedApp.rendererErrors()) throw new Error('Renderer reported errors while loading future shortcut configuration')
    await failedApp.close()
    failedApp = undefined
    writeFileSync(shortcutFile, backup)
    const recoveredApp = await openApp()
    try {
      await recoveredApp.openSettings()
      await recoveredApp.openShortcuts()
      const rows = await recoveredApp.readShortcutRows()
      const row = rows.find(item => (item.label ?? '').includes('快捷键速查'))
      if (!row || !row.text.includes('Shift') || !row.text.includes('Y')) {
        throw new Error(`Shortcut did not recover after future-version backup restore: ${JSON.stringify(rows)}`)
      }
      if (recoveredApp.rendererErrors()) throw new Error('Renderer reported errors after future-version recovery')
      outcome = {
        futureWarning: future.futureText,
        reloadHint: future.reloadText,
        futureFilePreserved: true,
        recoveredShortcut: row.text,
      }
    } finally {
      await recoveredApp.close()
    }
  } finally {
    await failedApp?.close().catch(() => {})
    if (readFileSync(shortcutFile, 'utf8') !== backupText) writeFileSync(shortcutFile, backup)
  }
  console.log({ status: 'PASS', ...outcome })
} else if (fontOnly) {
  const firstFont = await openApp()
  await firstFont.openSettings()
  const initialFont = await firstFont.fontSnapshot()
  if (!initialFont.value) throw new Error('Initial font size value is missing')
  const increaseLabel = initialFont.buttons.find(label => ['增大字号', 'Increase font size'].includes(label))
  const decreaseLabel = initialFont.buttons.find(label => ['减小字号', 'Decrease font size'].includes(label))
  if (!increaseLabel || !decreaseLabel) throw new Error(`Font controls are missing: ${JSON.stringify(initialFont)}`)
  await firstFont.adjustFontSize(increaseLabel)
  const increasedFont = await firstFont.inspect(`new Promise(resolve => {
    let attempts = 0
    const check = () => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const step = [...panel.querySelectorAll('[class*="_stepper"]')].find(item => item.getClientRects().length)
      const value = step?.querySelector('[class*="_value"]')?.innerText.trim()
      if (value && value !== ${JSON.stringify(initialFont.value)}) resolve(value)
      else if (++attempts >= 40) resolve(value)
      else setTimeout(check, 50)
    }
    check()
  })`)
  if (increasedFont !== String(Number(initialFont.value) + 1)) throw new Error(`Font size did not increase: ${JSON.stringify({ initialFont, increasedFont })}`)
  if (firstFont.rendererErrors()) throw new Error('Renderer reported errors while changing font size')
  await firstFont.inspect('new Promise(resolve => setTimeout(resolve, 1800))')
  await firstFont.close()

  const secondFont = await openApp()
  await secondFont.openSettings()
  const persistedFont = await secondFont.fontSnapshot()
  if (persistedFont.value !== increasedFont) throw new Error(`Font size did not persist: ${JSON.stringify({ increasedFont, persistedFont })}`)
  await secondFont.adjustFontSize(decreaseLabel)
  const restoredFont = await secondFont.inspect(`new Promise(resolve => {
    let attempts = 0
    const check = () => {
      const panel = document.querySelector('.VOzbGW_panel') ?? document
      const step = [...panel.querySelectorAll('[class*="_stepper"]')].find(item => item.getClientRects().length)
      const value = step?.querySelector('[class*="_value"]')?.innerText.trim()
      if (value === ${JSON.stringify(initialFont.value)} || ++attempts >= 40) resolve(value)
      else setTimeout(check, 50)
    }
    check()
  })`)
  if (restoredFont !== initialFont.value) throw new Error(`Font size restore failed: ${JSON.stringify({ initialFont, restoredFont })}`)
  if (secondFont.rendererErrors()) throw new Error('Renderer reported errors after font size restore')
  await secondFont.inspect('new Promise(resolve => setTimeout(resolve, 1200))')
  await secondFont.close()
  console.log({ status: 'PASS', initialFont: initialFont.value, increasedFont, persistedFont: persistedFont.value, restoredFont })
} else {
const first = await openApp()
await first.openSettings()
await first.chooseTheme('深色')
const applied = await first.themeSnapshot()
if (applied.source !== 'dark' || applied.selected !== '深色') throw new Error(`Dark theme did not apply: ${JSON.stringify(applied)}`)
await first.openLanguageMenu()
await first.chooseLanguage('English')
await first.inspect('new Promise(resolve => setTimeout(resolve, 1800))')
const appliedLanguage = await first.languageSnapshot()
if (appliedLanguage.label !== 'English' || !appliedLanguage.lang.startsWith('en')) {
  throw new Error(`Language did not switch: ${JSON.stringify(appliedLanguage)}`)
}
const appliedShell = await first.shellLabels()
if (!appliedShell.barTitles.includes('Menu') || !appliedShell.menuTexts.includes('About Delta')
  || !appliedShell.menuTexts.includes('Settings') || !appliedShell.menuTexts.includes('Quit Delta')) {
  throw new Error(`Injected desktop labels did not switch to English: ${JSON.stringify(appliedShell)}`)
}
if (first.rendererErrors()) throw new Error('Renderer reported errors while changing settings')
await first.close()

const second = await openApp()
await second.openSettings()
const persisted = await second.themeSnapshot()
const persistedLanguage = await second.languageSnapshot()
if (persisted.source !== 'dark' || persisted.selected !== 'Dark') throw new Error(`Dark theme did not persist: ${JSON.stringify(persisted)}`)
if (persistedLanguage.label !== 'English' || !persistedLanguage.lang.startsWith('en')) {
  throw new Error(`Language did not persist: ${JSON.stringify(persistedLanguage)}`)
}
await second.openLanguageMenu()
await second.chooseLanguage('中文')
await second.inspect('new Promise(resolve => setTimeout(resolve, 1000))')
const restoredLanguage = await second.languageSnapshot()
if (restoredLanguage.label !== '中文' || !restoredLanguage.lang.startsWith('zh')) {
  throw new Error(`Language restore failed: ${JSON.stringify(restoredLanguage)}`)
}
const restoredShell = await second.shellLabels()
if (!restoredShell.barTitles.includes('菜单') || !restoredShell.menuTexts.includes('关于 Delta')
  || !restoredShell.menuTexts.includes('设置') || !restoredShell.menuTexts.includes('退出 Delta')) {
  throw new Error(`Injected desktop labels did not restore Chinese: ${JSON.stringify(restoredShell)}`)
}
await second.chooseTheme('跟随系统')
const restored = await second.themeSnapshot()
if (restored.selected !== '跟随系统') throw new Error(`Theme restore failed: ${JSON.stringify(restored)}`)
await second.openShortcuts()
const shortcut = await second.editFirstShortcut()
await second.inspect('new Promise(resolve => setTimeout(resolve, 1800))')
if (second.rendererErrors()) throw new Error('Renderer reported errors after restart')
await second.close()

const third = await openApp()
await third.openSettings()
await third.openShortcuts()
const shortcutPersisted = await third.readShortcut(shortcut.label)
if (shortcutPersisted !== shortcut.after || shortcutPersisted === shortcut.before) {
  throw new Error(`Shortcut did not persist: ${JSON.stringify({ shortcut, shortcutPersisted })}`)
}
const rows = await third.readShortcutRows()
const secondRow = rows.find(row => row.label && row.label !== shortcut.label)
if (!secondRow) throw new Error('No second editable shortcut row found')
const conflict = await third.attemptShortcutConflict(secondRow.label)
if (third.rendererErrors()) throw new Error('Renderer reported errors during shortcut conflict')
await third.close()

const fourth = await openApp()
await fourth.openSettings()
await fourth.openShortcuts()
const firstAfterConflict = await fourth.readShortcut(shortcut.label)
const secondAfterConflict = await fourth.readShortcut(secondRow.label)
if (firstAfterConflict !== shortcut.after || secondAfterConflict !== conflict.before) {
  throw new Error(`Shortcut conflict changed persisted bindings: ${JSON.stringify({ firstAfterConflict, secondAfterConflict, conflict })}`)
}
if (fourth.rendererErrors()) throw new Error('Renderer reported errors after conflict restart')
await fourth.close()
console.log({ applied, appliedLanguage, appliedShell, persisted, persistedLanguage, restoredLanguage, restoredShell, restored, shortcut, shortcutPersisted, conflict, firstAfterConflict, secondAfterConflict, status: 'PASS' })
}
