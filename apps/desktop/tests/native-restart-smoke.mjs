import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const work = realpathSync(fileURLToPath(new URL('../../../.work', import.meta.url)))
const stage = process.argv[2]
const fromAcp = process.argv.includes('--from-acp')
if (!stage || !/^[a-zA-Z0-9_-]+$/.test(stage)) throw new Error('Specify the staged package directory under .work')
const productRoot = realpathSync(join(work, stage, '.packaging'))
if (!productRoot.startsWith(work + sep) || !existsSync(join(productRoot, 'app', 'resources', 'app.asar'))) {
  throw new Error('Expected a packaged desktop under .work')
}
if (!existsSync(join(productRoot, 'Data', 'Home', 'cordis.patch.yml'))) {
  throw new Error('Expected persisted local-model data from the initial native smoke run')
}
const application = join(productRoot, 'app')
const env = { ...process.env, DELTA_LOCAL_MODEL_KEY: 'local-fixture-only' }
for (const key of Object.keys(env)) {
  if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_|API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(key)) delete env[key]
}
const electron = spawn(join(application, 'electron.exe'), [
  '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',
  join(application, 'resources', 'app.asar'),
], { cwd: application, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
let port
let stderr = ''
electron.stderr.setEncoding('utf8')
electron.stderr.on('data', chunk => {
  stderr = `${stderr}${chunk}`.slice(-1500)
  port ??= chunk.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1]
})
let socket
let id = 100
let succeeded = false
try {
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
  if (!target) throw new Error(`Restarted native Web UI target missing: exit=${electron.exitCode}`)
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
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
      const timer = setTimeout(() => reject(new Error('Restart desktop evaluation timed out')), 15000)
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
        if (message.error || message.result?.exceptionDetails) {
          reject(new Error(`Restart desktop evaluation failed: ${message.error?.message ?? message.result?.exceptionDetails?.exception?.description ?? message.result?.exceptionDetails?.text ?? 'unknown'}`))
        } else resolve(message.result?.result?.value)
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
      if (complete || ++attempts >= 80) resolve(complete)
      else setTimeout(check, 100)
    }
    check()
  })`)
  if (!ready) throw new Error('Restarted native Web UI did not become ready')
  for (let index = 0; index < 5; index++) {
    await inspect(`new Promise(resolve => {
      const button = [...document.querySelectorAll('button')].find(item => item.getClientRects().length
        && ['稍后配置', '继续'].includes(item.innerText.trim()))
      button?.click()
      setTimeout(resolve, 350)
    })`)
  }
  const titleVisible = await inspect(`new Promise(resolve => {
    let attempts = 0
    const check = () => {
      const present = /Verify the active session|Native session verified/.test(document.body.innerText)
      if (present || ++attempts >= 40) resolve(present)
      else setTimeout(check, 100)
    }
    check()
  })`)
  if (!titleVisible) throw new Error('Persisted session listing did not load after restart')
  const clicked = await inspect(`(() => {
    const rows = [...document.querySelectorAll('[class*="_sessionRow"]')]
    const row = rows.find(item => /Verify the active session|Native session verified/.test(item.innerText))
    if (!row) return false
    row.click()
    return true
  })()`)
  if (!clicked) throw new Error('Persisted session row is missing')
  const restored = await inspect(`new Promise(resolve => {
    let attempts = 0
    const check = () => {
      const text = document.body.innerText
      const selected = document.querySelector('._7KE1Ra_trigger')?.innerText.includes('delta-alternate')
      const history = ['Verify the active session', 'Native session verified.']
      if (${fromAcp}) history.push('Continue in ACP.', 'ACP continuation verified.')
      let position = -1
      if (selected && history.every(part => (position = text.indexOf(part, position + 1)) >= 0)) resolve({ restored: true })
      else if (++attempts >= 100) resolve({ restored: false, sample: text.slice(0, 240) })
      else setTimeout(check, 100)
    }
    check()
  })`)
  if (!restored?.restored) throw new Error(`Persisted history did not restore: ${restored?.sample}`)
  if (rendererErrors) throw new Error('Restarted renderer reported errors')
  console.log({ restored: true, modelRestored: true, fromAcp, rendererErrors })
  succeeded = true
} finally {
  try { socket?.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); socket?.close() } catch {}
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
  if (succeeded && (forced || electron.exitCode !== 0)) throw new Error(`Restart desktop did not exit cleanly: ${stderr.slice(-300)}`)
  if (succeeded) console.log('Clean restart shutdown')
}
