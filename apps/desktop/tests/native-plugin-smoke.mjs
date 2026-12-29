import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const work = realpathSync(fileURLToPath(new URL('../../../.work', import.meta.url)))
const stage = process.argv[2]
const productRootArgument = process.argv.indexOf('--product-root')
const productRootOption = productRootArgument >= 0 ? process.argv[productRootArgument + 1] : undefined
const reuseData = process.argv.includes('--reuse-data')
if (!stage || !/^[a-zA-Z0-9_-]+$/.test(stage)) throw new Error('Specify a fresh staging directory name under .work')
if (productRootArgument >= 0 && (!productRootOption || productRootOption.startsWith('--'))) {
  throw new Error('--product-root requires a path')
}
const productRoot = realpathSync(productRootOption ? resolve(productRootOption) : join(work, stage, '.packaging'))
const applicationDirectory = existsSync(join(productRoot, 'app', 'resources', 'app.asar')) ? 'app' : 'App'
if (!productRoot.startsWith(work + sep) || !existsSync(join(productRoot, applicationDirectory, 'resources', 'app.asar'))) {
  throw new Error('Expected a packaged desktop under .work')
}

const home = join(productRoot, 'Data', 'Home')
if (existsSync(join(productRoot, 'Data')) && !reuseData) throw new Error('Refusing to overwrite existing portable data')
mkdirSync(home, { recursive: true })
const artifactRoot = join(work, stage)
mkdirSync(artifactRoot, { recursive: true })
let modelRequests = 0
let browserRequests = 0
const modelServer = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/browser-smoke') {
    browserRequests++
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' })
    response.end('<!doctype html><html><head><title>Delta Browser Smoke</title></head><body>Local browser smoke passed</body></html>')
    return
  }
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404)
    response.end()
    return
  }
  request.on('data', () => {})
  request.on('end', () => {
    modelRequests++
    response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
    response.end([
      `data: ${JSON.stringify({ id: 'chatcmpl-plugin-smoke', object: 'chat.completion.chunk', created: 1, model: 'delta-test', choices: [{ index: 0, delta: { role: 'assistant', content: 'Local fixture reply' }, finish_reason: null }] })}`,
      `data: ${JSON.stringify({ id: 'chatcmpl-plugin-smoke', object: 'chat.completion.chunk', created: 1, model: 'delta-test', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}`,
      'data: [DONE]',
      '',
    ].join('\n\n'))
  })
})
await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
modelServer.unref()
const modelConfigPath = join(home, 'cordis.patch.yml')
if (!existsSync(modelConfigPath)) writeFileSync(modelConfigPath, `- id: llm-pi-ai
  config:
    providers:
      delta-local:
        apiKeyEnv: DELTA_LOCAL_MODEL_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${modelServer.address().port}/v1
        models:
          - id: delta-test
            contextWindow: 32768
            maxTokens: 1024
            input: [text]
            reasoningEfforts: false
- id: agent-default-model
  config:
    provider: delta-local
    model: delta-test
`, { flag: 'wx' })

const env = { ...process.env, DELTA_LOCAL_MODEL_KEY: 'local-fixture-only' }
for (const key of Object.keys(env)) {
  if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_|API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(key)) delete env[key]
}
const application = join(productRoot, applicationDirectory)
const electron = spawn(join(application, 'electron.exe'), [
  '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',
  join(application, 'resources', 'app.asar'),
], { cwd: application, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
let port
let stderrTail = ''
electron.stderr.setEncoding('utf8')
electron.stderr.on('data', chunk => {
  stderrTail = `${stderrTail}${chunk}`.slice(-2000)
  port ??= chunk.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1]
})

let socket
let closedCleanly = false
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
    if (electron.exitCode !== null) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (!target) throw new Error(`DSH Web UI target missing: exit=${electron.exitCode}; ${stderrTail}`)

  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  const networkRequests = []
  let rendererErrors = 0
  let messageId = 0
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown'
      || (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error')) rendererErrors++
    if (message.method === 'Network.requestWillBeSent') networkRequests.push(message.params.request.url)
    if (message.method === 'Network.webSocketCreated') networkRequests.push(message.params.url)
  })
  socket.send(JSON.stringify({ id: ++messageId, method: 'Runtime.enable' }))
  socket.send(JSON.stringify({ id: ++messageId, method: 'Network.enable' }))

  async function inspect(expression, timeoutMs = 30000) {
    const id = ++messageId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Desktop evaluation timed out: ${expression.slice(0, 120)}`)), timeoutMs)
      const receive = event => {
        const message = JSON.parse(event.data)
        if (message.id !== id) return
        socket.removeEventListener('message', receive)
        clearTimeout(timer)
        if (message.error || message.result?.exceptionDetails) {
          reject(new Error(`Desktop evaluation failed for ${expression.slice(0, 180)}: ${message.error?.message ?? message.result?.exceptionDetails?.exception?.description ?? message.result?.exceptionDetails?.text ?? 'unknown error'}`))
        } else {
          resolve(message.result?.result?.value)
        }
      }
      socket.addEventListener('message', receive)
      socket.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true },
      }))
    })
  }
  async function inspectAfterRuntimeReload(expression) {
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        return await inspect(expression)
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('Execution context was destroyed') || attempt === 7) throw error
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
  }
  async function setMoreOpen(open) {
    const state = await inspect(`new Promise(resolve=>{let attempts=0,clicked=false;const check=()=>{const button=[...document.querySelectorAll('nav button[aria-haspopup="menu"]')].find(item=>item.getAttribute('aria-label')==='更多'&&item.getClientRects().length);if(!button)return resolve({found:false});const expanded=button.getAttribute('aria-expanded')==='true';if(expanded===${open})return resolve({found:true,expanded});if(!clicked){clicked=true;button.click()}if(++attempts>=60)return resolve({found:true,expanded});setTimeout(check,100)};check()})`)
    if (!state?.found || state.expanded !== open) throw new Error(`Sidebar More menu state mismatch: ${JSON.stringify(state)}`)
  }
  async function waitForSidebarPin(label, pinned) {
    return inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const exists=[...document.querySelectorAll('nav button[aria-label]')].some(button=>button.getAttribute('aria-label')===${JSON.stringify(label)});if(exists===${pinned})resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
  }
  async function clickSidebarButton(label) {
    return inspect(`(()=>{const button=[...document.querySelectorAll('nav button[aria-label]')].find(item=>item.getAttribute('aria-label')===${JSON.stringify(label)}&&item.getClientRects().length);button?.click();return!!button})()`)
  }
  async function clickMenuItem(label) {
    return inspect(`(()=>{const item=[...document.querySelectorAll('[role="menuitem"]')].find(candidate=>candidate.getClientRects().length&&(candidate.innerText.trim()===${JSON.stringify(label)}||candidate.getAttribute('aria-label')===${JSON.stringify(label)}));item?.click();return!!item})()`)
  }
  async function capture(name) {
    const result = await inspect(`({overflow:document.documentElement.scrollWidth>innerWidth,broken:[...document.images].some(image=>!image.naturalWidth)})`)
    if (result.overflow || result.broken) throw new Error(`Invalid plugin page layout: ${JSON.stringify(result)}`)
    const id = ++messageId
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Plugin smoke screenshot timed out')), 10000)
      const receive = event => {
        const message = JSON.parse(event.data)
        if (message.id !== id) return
        socket.removeEventListener('message', receive)
        clearTimeout(timer)
        try {
          writeFileSync(join(artifactRoot, `${name}-${process.pid}.png`), Buffer.from(message.result.data, 'base64'), { flag: 'wx' })
          resolve()
        } catch (error) {
          reject(error)
        }
      }
      socket.addEventListener('message', receive)
      socket.send(JSON.stringify({ id, method: 'Page.captureScreenshot', params: { format: 'png' } }))
    })
  }

  // DSH can replace its renderer context while the initial Cordis profile mounts; this poll has no side effects.
  const ready = await inspectAfterRuntimeReload(`new Promise(resolve=>{let attempts=0;const check=()=>{const ready=document.readyState==='complete'&&document.querySelectorAll('button').length>0&&!!document.querySelector('textarea,[contenteditable=true]');if(ready||++attempts>=100)resolve({ready,buttons:document.querySelectorAll('button').length});else setTimeout(check,100)};check()})`)
  if (!ready?.ready) throw new Error(`Native DSH UI did not become ready: ${JSON.stringify(ready)}`)
  console.log({ uiReady: ready })
  await inspect(`document.querySelector('.t1T8VW_primary')?.click()`)
  console.log({ onboardingPrimaryClicked: true })
  for (let attempt = 0; attempt < 4; attempt++) {
    await inspect(`new Promise(resolve=>{const button=[...document.querySelectorAll('button,[role="button"]')].find(item=>item.getClientRects().length&&item.innerText.trim()==='稍后配置');button?.click();setTimeout(()=>resolve(!!button),300)})`)
  }
  console.log({ onboardingDismissed: true })

  await inspect(`document.querySelector('[data-sidebar-right-expand]')?.click()`)
  const browserGuide = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const entry=document.querySelector('[data-sidebar-right-guide-entry="browser"]');if(entry?.getClientRects().length)resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
  if (!browserGuide) throw new Error('Native Browser guide entry did not open')
  await inspect(`document.querySelector('[data-sidebar-right-guide-entry="browser"]')?.click()`)
  const browserReady = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const input=document.querySelector('input[placeholder="输入 HTTP(S) 地址"]');if(input?.getClientRects().length)resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
  if (!browserReady) throw new Error('Native Browser tab did not open')
  const browserUrl = `http://127.0.0.1:${modelServer.address().port}/browser-smoke`
  await inspect(`(()=>{const input=document.querySelector('input[placeholder="输入 HTTP(S) 地址"]');input?.focus();input?.setSelectionRange(0,input.value.length);return!!input})()`)
  socket.send(JSON.stringify({ id: ++messageId, method: 'Input.insertText', params: { text: browserUrl } }))
  const browserSubmit = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const input=document.querySelector('input[placeholder="输入 HTTP(S) 地址"]');const button=input?.closest('form')?.querySelector('button[type="submit"]');if(input?.value===${JSON.stringify(browserUrl)}&&button){button.click();resolve(true)}else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
  if (!browserSubmit) throw new Error('Native Browser address was not submitted')
  for (let attempt = 0; attempt < 100 && browserRequests === 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const browserFrame = await inspect(`(()=>{const frame=document.querySelector('[data-sidebar-browser-frame]');return frame?{type:frame.tagName.toLowerCase(),sandbox:frame.getAttribute('sandbox'),src:frame.src}:null})()`)
  console.log({ browserRequests, browserFrame })
  if (browserRequests === 0 || browserFrame?.src !== browserUrl) throw new Error('Native Browser did not load the loopback smoke page')
  if (browserFrame.type === 'iframe' && !browserFrame.sandbox?.includes('allow-scripts')) {
    throw new Error(`Native Browser iframe sandbox is missing: ${JSON.stringify(browserFrame)}`)
  }
  await capture('browser')

  const terminalTab = await inspect(`(()=>{const button=[...document.querySelectorAll('button')].find(item=>item.getClientRects().length&&item.getAttribute('aria-label')==='新标签页');button?.click();return!!button})()`)
  if (!terminalTab) throw new Error('Native right sidebar could not open a new tab')
  const terminalGuide = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const entry=document.querySelector('[data-sidebar-right-guide-entry="terminal"]');if(entry?.getClientRects().length)resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
  if (!terminalGuide) throw new Error('Native Terminal guide entry did not open')
  const terminalLaunch = await inspect(`(()=>{const entry=document.querySelector('[data-sidebar-right-guide-entry="terminal"]');const button=entry?.querySelector('button');button?.click();return!!button})()`)
  if (!terminalLaunch) throw new Error('Native Terminal tab could not be launched')
  let terminalState = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const root=document.querySelector('[data-sidebar-terminal]');const input=root?.querySelector('textarea[data-terminal-input]');if(input?.getClientRects().length)resolve({ready:true,readOnly:root.innerText.includes('此页面当前只读')});else if(++attempts>=120)resolve({ready:false,readOnly:true});else setTimeout(check,100)};check()})`)
  if (!terminalState?.ready) throw new Error(`Native Terminal UI did not become ready: ${JSON.stringify(terminalState)}`)
  if (terminalState.readOnly) {
    const takeControl = await inspect(`(()=>{const button=[...document.querySelectorAll('[data-sidebar-terminal] button')].find(item=>item.getClientRects().length&&item.innerText.trim()==='接管输入');button?.click();return!!button})()`)
    if (!takeControl) throw new Error('Native Terminal input handoff action was unavailable')
    const writable = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const root=document.querySelector('[data-sidebar-terminal]');if(root&&!root.innerText.includes('此页面当前只读'))resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
    if (!writable) throw new Error('Native Terminal did not grant interactive input control')
    terminalState = { ...terminalState, readOnly: false }
  }
  console.log({ terminalState, commandExecution: 'SKIPPED' })
  await capture('terminal')

  await setMoreOpen(true)
  const entryMenu = await inspect(`({
    pluginNavigation: [...document.querySelectorAll('[role="menuitem"]')].some(item=>item.innerText.trim()==='浏览更多插件'),
    creator: [...document.querySelectorAll('[role="menuitem"]')].some(item=>item.innerText.trim()==='创建你的插件'),
    pinButtons: [...document.querySelectorAll('[role="menuitem"][aria-label^="将"]')].map(button=>button.getAttribute('aria-label')),
    unpinButtons: [...document.querySelectorAll('nav button[aria-label^="从侧边栏取消固定"]')].map(button=>button.getAttribute('aria-label')),
  })`)
  console.log({ entryMenu })
  if (!entryMenu.pluginNavigation || !entryMenu.creator) throw new Error(`Entry customization menu is incomplete: ${JSON.stringify(entryMenu)}`)
  if (entryMenu.pinButtons.length > 0) {
    const pinLabel = entryMenu.pinButtons[0]
    const name = pinLabel.replace(/^将/, '').replace(/固定到侧边栏$/, '')
    if (!await clickMenuItem(pinLabel)) throw new Error('Unpinned sidebar entry did not expose its pin action')
    const unpinLabel = `从侧边栏取消固定${name}`
    if (!await waitForSidebarPin(unpinLabel, true)) throw new Error('Entry customization did not pin the selected sidebar entry')
    await setMoreOpen(true)
    if (!await clickSidebarButton(unpinLabel)) throw new Error('Pinned sidebar entry did not expose its unpin action')
    if (!await waitForSidebarPin(unpinLabel, false)) throw new Error('Entry customization did not unpin the selected sidebar entry')
  } else {
    const unpinLabel = entryMenu.unpinButtons[0]
    if (!unpinLabel) throw new Error('Sidebar exposes neither a pin nor an unpin action')
    const name = unpinLabel.replace(/^从侧边栏取消固定/, '')
    await setMoreOpen(false)
    if (!await clickSidebarButton(unpinLabel)) throw new Error('Existing sidebar entry did not expose its unpin action')
    if (!await waitForSidebarPin(unpinLabel, false)) throw new Error('Could not make a sidebar entry available for the pin check')
    await setMoreOpen(true)
    const pinLabel = `将${name}固定到侧边栏`
    const available = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const found=[...document.querySelectorAll('[role="menuitem"][aria-label]')].some(item=>item.getAttribute('aria-label')===${JSON.stringify(pinLabel)});if(found)resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
    if (!available) throw new Error(`Unpinned entry was not offered for pinning: ${pinLabel}`)
    if (!await clickMenuItem(pinLabel)) throw new Error('Unpinned sidebar entry did not expose its pin action')
    if (!await waitForSidebarPin(unpinLabel, true)) throw new Error('Entry customization did not pin the selected sidebar entry')
  }

  await setMoreOpen(true)
  if (!await clickMenuItem('浏览更多插件')) throw new Error('Local Plugins navigation action could not be clicked')
  const pluginsPage = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const panel=document.querySelector('[data-plugin-panel]');const title=panel?.querySelector('[data-plugin-header-part="title"]')?.innerText;if(panel&&title&&panel.getAttribute('aria-busy')==='false')resolve({ready:true,title});else if(++attempts>=180)resolve({ready:false,title:title??null});else setTimeout(check,100)};check()})`)
  console.log({ pluginsPage })
  if (!pluginsPage?.ready || !pluginsPage.title.includes('插件')) throw new Error(`Local Plugins page did not load: ${JSON.stringify(pluginsPage)}`)
  await capture('plugins')

  await setMoreOpen(true)
  const beforeCreate = modelRequests
  if (!await clickMenuItem('创建你的插件')) throw new Error('Local plugin creator action could not be clicked')
  const createState = await inspect(`new Promise(resolve=>setTimeout(()=>resolve({
    page:document.body.innerText.slice(-1600),
    fields:[...document.querySelectorAll('[contenteditable="true"],textarea')].map(element=>(element.innerText||element.value||'').slice(0,220)),
    selectedPanel:document.querySelector('nav [aria-current="page"]')?.innerText??null,
  }),1000))`)
  console.log({ createState })
  await capture('entry-create-after-click')
  const draft = await inspect(`new Promise(resolve=>{let attempts=0;const prompt='创建一个带左侧栏入口的 DSH 插件。';const check=()=>{const editor=[...document.querySelectorAll('[contenteditable="true"],textarea')].some(element=>(element.innerText||element.value||'').includes(prompt));if(document.body.innerText.includes(prompt)||editor)resolve({ready:true,editor});else if(++attempts>=180)resolve({ready:false,editor});else setTimeout(check,100)};check()})`)
  console.log({ entryDraft: draft })
  if (!draft?.ready || modelRequests !== beforeCreate) throw new Error(`Entry customization did not create a local draft: ${JSON.stringify({ ...draft, modelRequests, beforeCreate })}`)
  await capture('entry-draft')

  const externalHosts = [...new Set(networkRequests.flatMap(address => {
    try {
      const url = new URL(address)
      return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
        && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        ? [url.hostname]
        : []
    } catch {
      return []
    }
  }))]
  console.log({ externalHosts, rendererErrors, modelRequests, browserRequests })
  if (externalHosts.length > 0) throw new Error(`Plugin smoke made unexpected external requests: ${externalHosts.join(', ')}`)
  if (rendererErrors > 0) throw new Error(`Plugin smoke reported renderer errors: ${rendererErrors}`)
  console.log({ smokeStatus: 'PASS_PLUGIN_UI', terminalCommand: 'SKIPPED' })
} finally {
  modelServer.close()
  try {
    socket?.send(JSON.stringify({ id: 999999, method: 'Browser.close' }))
    socket?.close()
  } catch {}
  await new Promise(resolve => {
    if (electron.exitCode !== null || electron.signalCode !== null) return resolve()
    const timer = setTimeout(() => {
      const child = spawn('taskkill', ['/pid', String(electron.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      child.once('close', resolve)
      child.once('error', resolve)
    }, 5000)
    electron.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  if (electron.exitCode !== 0) throw new Error(`Unclean plugin smoke shutdown: exit=${electron.exitCode}; ${stderrTail}`)
  closedCleanly = true
  console.log({ cleanShutdown: closedCleanly })
}
