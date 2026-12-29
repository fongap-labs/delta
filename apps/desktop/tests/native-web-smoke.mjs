import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'

import { writeFileSync, mkdirSync, existsSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const work = realpathSync(fileURLToPath(new URL('../../../.work', import.meta.url)))
const stage = process.argv[2]
const skipTerminalInput = process.argv.includes('--skip-terminal-input')
if (!stage || !/^[a-zA-Z0-9_-]+$/.test(stage)) throw new Error('Specify a fresh staging directory name under .work')
const productRoot = realpathSync(join(work, stage, '.packaging'))
if (!productRoot.startsWith(work + sep) || !existsSync(join(productRoot, 'app', 'resources', 'app.asar'))) {
  throw new Error('Expected a packaged desktop under .work')
}
if (existsSync(join(productRoot, 'Data'))) throw new Error('Refusing to overwrite existing portable data')
const home = `${productRoot}/Data/Home`
mkdirSync(home,{recursive:true})
let requests = 0
const alternate = 'delta-alternate'
const unavailable = 'delta-unavailable'
const prompt = 'Verify the active session.'
const routedModels = []
const fragments = ['Native', ' session', ' verified.']
const gates = fragments.map(() => Promise.withResolvers())
let streaming = false
let browserRequests = 0
const server = createServer((req,res)=>{
  let body = ''
  req.setEncoding('utf8')
  req.on('data', chunk => { body += chunk })
  req.on('end',async ()=>{
    if (req.method === 'GET' && req.url === '/browser-smoke') {
      browserRequests++
      res.writeHead(200, {'content-type':'text/html; charset=utf-8','connection':'close'})
      res.end('<!doctype html><html><head><title>Delta Browser Smoke</title></head><body>Delta local browser smoke passed</body></html>')
      return
    }
    if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer local-fixture-only') {
      res.writeHead(400); res.end(); return
    }
    const { model, messages, stream } = JSON.parse(body)
    const active = messages.some(({role, content}) => role === 'user' && (content === prompt ||
      (Array.isArray(content) && content.some(part => part.text === prompt))))
    if (active) routedModels.push(model)
    requests++
    console.log({ fixtureRequest: requests, model, active, stream: !!stream })
    res.writeHead(200, {'content-type':'text/event-stream','connection':'close'})
    const send = choice => {
      res.write(`data: ${JSON.stringify({id:'chatcmpl-delta',object:'chat.completion.chunk',created:1,model,choices:[choice]})}\n\n`)
    }
    if (active && stream && !streaming) {
      streaming = true
      for (const [index, content] of fragments.entries()) {
        send({index:0,delta:{...(index === 0 ? {role:'assistant'} : {}),content},finish_reason:null})
        await gates[index].promise
        if (res.destroyed) return
      }
    } else send({index:0,delta:{role:'assistant',content:'Verify the active session'},finish_reason:null})
    send({index:0,delta:{},finish_reason:'stop'})
    res.end('data: [DONE]\n\n')
  })
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
server.unref()
writeFileSync(`${home}/cordis.patch.yml`, `- id: llm-pi-ai
  config:
    providers:
      delta-local:
        apiKeyEnv: DELTA_LOCAL_MODEL_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${server.address().port}/v1
        models:
          - id: delta-test
            contextWindow: 32768
            maxTokens: 1024
            input: [text]
            reasoningEfforts: false
          - id: ${alternate}
            contextWindow: 32768
            maxTokens: 1024
            input: [text]
            reasoningEfforts: false
      delta-unconfigured:
        apiKeyEnv: DELTA_MISSING_FIXTURE_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${server.address().port}/v1
        models:
          - id: ${unavailable}
            contextWindow: 32768
            maxTokens: 1024
            input: [text]
            reasoningEfforts: false
- id: agent-default-model
  config:
    provider: delta-local
    model: delta-test
`, { flag: 'wx' })
const env = {...process.env, DELTA_LOCAL_MODEL_KEY:'local-fixture-only'}
delete env.DELTA_MISSING_FIXTURE_KEY
for(const key of Object.keys(env)) if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_|API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(key)) delete env[key]
const application = `${productRoot}/app`
const electron = spawn(`${application}/electron.exe`, [
  '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',
  `${application}/resources/app.asar`,
], { cwd: application, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
let port
electron.stderr.setEncoding('utf8')
electron.stderr.on('data', chunk => { port ??= chunk.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1] })
let socket
try {
  let target
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = port && await fetch(`http://127.0.0.1:${port}/json/list`)
      if (response?.ok) {
        const targets = await response.json()
        target = targets.find(item => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))
        if (target) break
      }
    } catch {}
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250))
  }
  if (!target) throw new Error(`DSH Web UI target missing: exit=${electron.exitCode}`)
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true })
    socket.addEventListener('error', rejectOpen, { once: true })
  })
  const networkRequests = []
  const cdpLifecycle = []
  let rendererErrors = 0
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown'
      || (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error')) rendererErrors++
    if (message.method === 'Network.requestWillBeSent') networkRequests.push(message.params.request.url)
    if (message.method === 'Network.webSocketCreated') networkRequests.push(message.params.url)
    if ([
      'Runtime.executionContextCreated',
      'Runtime.executionContextDestroyed',
      'Runtime.executionContextsCleared',
      'Page.frameNavigated',
      'Inspector.detached',
    ].includes(message.method)) {
      cdpLifecycle.push({
        method: message.method,
        contextId: message.params?.context?.id ?? message.params?.executionContextId,
        url: message.params?.frame?.url,
        reason: message.params?.reason,
      })
      if (cdpLifecycle.length > 12) cdpLifecycle.shift()
    }
  })
  socket.send(JSON.stringify({ id: 2, method: 'Runtime.enable' }))
  socket.send(JSON.stringify({ id: 3, method: 'Network.enable' }))
  const result = await new Promise((resolveResult, rejectResult) => {
    const timer = setTimeout(() => rejectResult(new Error('CDP evaluate timed out')), 10000)
    let retries = 0
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id === 1) {
        if (message.error?.message.includes('context was destroyed') && retries++ < 3) return evaluate()
        clearTimeout(timer)
        if (message.error) rejectResult(new Error(message.error.message))
        else resolveResult(message.result.result.value)
      }
    })
    const evaluate = () => socket.send(JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { awaitPromise: true, expression: `new Promise(resolve => {
        let attempts = 0
        const check = () => {
          const buttons = document.querySelectorAll('button').length
          const editor = !!document.querySelector('textarea,[contenteditable=true]')
          const ready = document.readyState === 'complete' && buttons > 0 && editor
          if (ready || ++attempts >= 80) resolve({ ready, buttons, editor, productBridge: !!window.deltaProduct, desktopBridge: !!window.deltaDesktop })
          else setTimeout(check, 100)
        }
        check()
      })`, returnByValue: true },
    }))
    evaluate()
  })
  if (!result?.ready || result.productBridge || !result.desktopBridge) throw new Error(JSON.stringify(result))
  console.log(JSON.stringify(result))
  const networkObservationScope = 'selected renderer after CDP attach'
  const processQuery = [
    `$rootPid = [int]${electron.pid}`,
    '$processes = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine)',
    '$known = @{}',
    '$known[$rootPid] = $true',
    'do {',
    '  $added = $false',
    '  foreach ($process in $processes) {',
    '    $parent = [int]$process.ParentProcessId',
    '    $child = [int]$process.ProcessId',
    '    if ($known.ContainsKey($parent) -and -not $known.ContainsKey($child)) { $known[$child] = $true; $added = $true }',
    '  }',
    '} while ($added)',
    '$processes | Where-Object { $known.ContainsKey([int]$_.ProcessId) -and $_.CommandLine -match "--profile\\s+(web|acp)" } | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress',
  ].join('; ')
  function assertSingleWebKernel(phase) {
    const processResult = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', processQuery,
    ], { encoding: 'utf8', timeout: 10000, windowsHide: true })
    if (processResult.error || processResult.status !== 0) {
      throw new Error(`Could not verify the native kernel process tree at ${phase}: ${processResult.error?.message ?? processResult.stderr.trim()}`)
    }
    const processJson = processResult.stdout.trim()
    const kernelProcesses = processJson ? JSON.parse(processJson) : []
    const normalizedKernelProcesses = Array.isArray(kernelProcesses) ? kernelProcesses : [kernelProcesses]
    const kernelProfiles = normalizedKernelProcesses.map(item => item.CommandLine.match(/--profile\s+(web|acp)/)?.[1])
    console.log({ kernelProcessPhase: phase, kernelProcessCount: kernelProfiles.length, kernelProfiles })
    if (kernelProfiles.length !== 1 || kernelProfiles[0] !== 'web') {
      throw new Error(`Expected exactly one DSH Web kernel process at ${phase}: ${JSON.stringify(kernelProfiles)}`)
    }
  }
  assertSingleWebKernel('ui-ready')
  let id = 50
  async function inspect(expression, timeoutMs = 30000) {
    const key = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Desktop evaluation timed out: ${JSON.stringify({
        id: key,
        socketState: socket.readyState,
        expression: expression.slice(0, 180),
        lifecycle: cdpLifecycle,
      })}`)), timeoutMs)
      function receive(e) {
        const m = JSON.parse(e.data)
        if (m.id !== key) return
        socket.removeEventListener('message',receive)
        clearTimeout(timer)
        if (m.error || m.result?.exceptionDetails) reject(new Error('Desktop evaluation failed'))
        else resolve(m.result?.result.value)
      }
      socket.addEventListener('message',receive)
      socket.send(JSON.stringify({id:key,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}))
    })
  }
  async function sendWindowsKeys(text, windowTitle) {
    if (!/^[a-z ]+$/.test(text) || !/^[A-Za-z0-9 ]+$/.test(windowTitle)) {
      throw new Error('Windows terminal smoke input is invalid')
    }
    const script = [
      '$shell = New-Object -ComObject WScript.Shell',
      `if (-not $shell.AppActivate('${windowTitle}')) { exit 2 }`,
      'Start-Sleep -Milliseconds 200',
      `$shell.SendKeys('${text}{ENTER}')`,
    ].join('; ')
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script,
    ], { windowsHide: true, stdio: 'ignore' })
    const result = await new Promise(resolveResult => {
      let settled = false
      const finish = result => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveResult(result)
      }
      const timer = setTimeout(() => {
        child.kill()
        finish({ timedOut: true })
      }, 5000)
      child.once('error', () => finish({ failed: true }))
      child.once('close', code => finish({ code }))
    })
    if (result.code !== 0) throw new Error(`Windows terminal input failed: ${JSON.stringify(result)}`)
  }
  const branding = await inspect(`({
    title: document.title,
    titleNode: document.querySelector('title')?.textContent ?? null,
    url: location.href,
    icon: document.querySelector('link[rel~="icon"]')?.href ?? null,
  })`)
  console.log(JSON.stringify({ branding }))
  if (branding?.title !== 'Delta' || branding.titleNode !== 'Delta'
    || !branding.icon?.endsWith('/delta-favicon.ico')) {
    throw new Error(`Delta Web branding is missing: ${JSON.stringify(branding)}`)
  }
  const faviconResponse = await fetch(branding.icon)
  const favicon = Buffer.from(await faviconResponse.arrayBuffer())
  if (!faviconResponse.ok || favicon.length < 6
    || favicon[0] !== 0 || favicon[1] !== 0 || favicon[2] !== 1 || favicon[3] !== 0) {
    throw new Error('The bundled Delta favicon is not a valid ICO response.')
  }
  console.log(JSON.stringify({ webTitle: branding.title, favicon: 'PASS', faviconBytes: favicon.length }))
  const duplicate = spawn(`${application}/electron.exe`,[`${application}/resources/app.asar`],{cwd: application,env,stdio:'ignore',windowsHide:true})
  const code = await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{duplicate.kill();reject(new Error('Duplicate launch did not exit'))},10000)
    duplicate.once('close',code=>{clearTimeout(timer);resolve(code)})
  })
  if(code!==0||electron.exitCode!==null) throw new Error('Primary window not retained')
  console.log('Duplicate exited; primary retained')
  const click = text => inspect(`new Promise(r=>{[...document.querySelectorAll('button,[role=tab],[role=button]')].find(b=>b.getClientRects().length&&(b.innerText.trim()==='${text}'||b.title==='${text}'))?.click();setTimeout(()=>r(true),500)})`)
  async function setSidebarMoreOpen(open) {
    const state = await inspect(`new Promise(resolve=>{let attempts=0,clicked=false;const check=()=>{const button=[...document.querySelectorAll('nav button[aria-haspopup="menu"]')].find(item=>item.getAttribute('aria-label')==='更多'&&item.getClientRects().length);if(!button)return resolve({found:false});const expanded=button.getAttribute('aria-expanded')==='true';if(expanded===${open})return resolve({found:true,expanded});if(!clicked){clicked=true;button.click()}if(++attempts>=60)return resolve({found:true,expanded});setTimeout(check,100)};check()})`)
    if (!state?.found || state.expanded !== open) throw new Error(`Sidebar More menu state mismatch: ${JSON.stringify(state)}`)
    return state
  }
  async function waitForSidebarPin(label, pinned) {
    return inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const exists=[...document.querySelectorAll('nav button[aria-label]')].some(button=>button.getAttribute('aria-label')===${JSON.stringify(label)});if(exists===${pinned})resolve(true);else if(++attempts>=60)resolve(false);else setTimeout(check,100)};check()})`)
  }
  async function clickSidebarButton(label) {
    return inspect(`(()=>{const button=[...document.querySelectorAll('nav button[aria-label]')].find(item=>item.getAttribute('aria-label')===${JSON.stringify(label)}&&item.getClientRects().length);button?.click();return!!button})()`)
  }
  await inspect(`document.querySelector('.t1T8VW_primary')?.click()`)
  for(let i=0;i<4;i++) await click('稍后配置')
  async function capture(name, selector) {
    const info = await inspect(`new Promise(r=>setTimeout(()=>r({visible:!!document.querySelector('${selector}')?.getClientRects().length,overflow:document.documentElement.scrollWidth>innerWidth,broken:[...document.images].some(i=>!i.naturalWidth),modal:!!document.querySelector('.t1T8VW_primary')}),750))`)
    console.log(name,info)
    if(!info?.visible||info.overflow||info.broken||info.modal)throw new Error('Invalid desktop layout')
    const key = ++id
    await new Promise((resolve,reject)=>{
      const timer = setTimeout(() => reject(new Error('Screenshot timed out')), 10000)
      function receive(e){
        const m = JSON.parse(e.data)
        if(m.id !== key)return
        socket.removeEventListener('message',receive)
        clearTimeout(timer)
        try {
          writeFileSync(join(productRoot, '..', `${name}.png`), Buffer.from(m.result.data, 'base64'), { flag: 'wx' })
          resolve()
        } catch (error) { reject(error) }
      }
      socket.addEventListener('message',receive)
      socket.send(JSON.stringify({id:key,method:'Page.captureScreenshot',params:{format:'png'}}))
    })
  }
  await capture('home','.delta-files')
  await inspect(`new Promise((r)=>setTimeout(r,600))`)
  const localWorkspace = join(productRoot, 'Data', 'Workspaces', 'deepseek-harness', 'default-workspace')
  console.log({ portableWorkspace: existsSync(localWorkspace) })
  if (!existsSync(localWorkspace)) throw new Error('Default workspace was not created inside portable data')
  await click('菜单')
  await capture('menu','.delta-menu:popover-open')
  await click('设置')
  await capture('general','.VOzbGW_panel')
  await click('模型配置')
  await capture('models','.zGbnIq_addButton')
  await inspect(`document.querySelector('.VOzbGW_close').click()`)
  await inspect(`new Promise(r=>setTimeout(r,500))`)
  async function selectModel(target) {
    await inspect(`document.querySelector('._7KE1Ra_trigger').click()`)
    const selected = await inspect(`new Promise(resolve => {
      let drilled = false, clicked = false, attempts = 0
      const check = () => {
        const cell = document.querySelector('._7KE1Ra_cell[role=menuitem]')
        if (!drilled && cell) { drilled = true; cell.click() }
        const options = [...document.querySelectorAll('._7KE1Ra_modelOption')]
        if (options.some(item => item.title === '${unavailable}' || item.innerText.includes('${unavailable}'))) return resolve(false)
        const option = options
          .find(item => !item.disabled && item.getClientRects().length && (item.title === '${target}' || item.innerText.includes('${target}')))
        if (!clicked && option) { clicked = true; option.click() }
        const label = document.querySelector('._7KE1Ra_trigger')?.innerText
        if (clicked && label?.includes('${target}')) resolve(true)
        else if (++attempts >= 80) resolve({clicked, options: [...document.querySelectorAll('._7KE1Ra_modelOption')].map(item=>item.title), trigger:document.querySelector('._7KE1Ra_trigger')?.innerText})
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (selected !== true) throw new Error(`Native model selection failed: ${target} ${JSON.stringify(selected)}`)
    return selected
  }
  if(await inspect(`document.querySelector('._7KE1Ra_trigger')?.innerText.includes('delta-test')`)){
    const selected = await selectModel(alternate)
    console.log({ unconfiguredModelHidden: true, selected, cdpLifecycle: cdpLifecycle.slice(-4) })
    const promptEditorReady = await inspect(`new Promise(resolve => {
      let attempts = 0, stable = 0
      const check = () => {
        const editor = [...document.querySelectorAll('[contenteditable=true],textarea')]
          .find(item => item.getClientRects().length)
        const modelSelected = document.querySelector('._7KE1Ra_trigger')?.innerText.includes('${alternate}')
        if (editor && modelSelected) stable++
        else stable = 0
        if (stable >= 3) resolve(true)
        else if (++attempts >= 100) resolve(false)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!promptEditorReady) throw new Error('Prompt editor did not stabilize after model selection')
    await inspect(`document.querySelector('[contenteditable=true],textarea').focus()`)
    socket.send(JSON.stringify({id:++id,method:'Input.insertText',params:{text:prompt}}))
    await inspect(`new Promise(r=>setTimeout(()=>{document.querySelector('.uV2eYG_primary')?.click();r(true)},400))`)
    // Avoid keeping one in-page Runtime.evaluate Promise pending across streamed UI updates.
    for (const [index, gate] of gates.entries()) {
      const prefix = fragments.slice(0, index + 1).join('')
      let visible = false
      for (let attempt = 0; attempt < 100; attempt++) {
        visible = await inspect(`document.body.innerText.includes(${JSON.stringify(prefix)})`, 5000)
        if (visible) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (!visible || !streaming) {
        throw new Error(`Missing live provider fragment ${index}: visible=${visible}, streaming=${streaming}, requests=${requests}, routedModels=${JSON.stringify(routedModels)}`)
      }
      gate.resolve()
    }
    console.log({ visibleBeforeFinish: gates.length })
    const received = await inspect(`document.body.innerText.includes('Native session verified.')`)
    console.log({requests,received,selected,alternateRequests:routedModels.filter(model => model === alternate).length})
    if (!routedModels.includes(alternate)) throw new Error('Selected model did not receive the prompt')
    if(!received||!requests) throw new Error('Missing native reply')
    assertSingleWebKernel('model-stream-complete')
    await inspect(`document.querySelector('.hHd-Xa_newSessionLabel')?.click()`)
    const blank = await inspect(`new Promise(resolve => {
      let n = 0
      const check = () => {
        if (!document.body.innerText.includes('${prompt}') && document.querySelector('._7KE1Ra_trigger')?.innerText.includes('${alternate}')) resolve(true)
        else if (++n >= 60) resolve(false)
        else setTimeout(check, 100)
      }
      check()
    })`)
    if (!blank) throw new Error('New session did not inherit the selected model')
    await selectModel('delta-test')
    console.log({ secondSessionDefaultReset: true })
  } else throw new Error('Local model not selected')

  await inspect(`document.querySelector('[data-sidebar-right-expand]')?.click()`)
  const guideEntries = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const entries=Array.from(document.querySelectorAll('[data-sidebar-right-guide-entry]')).filter(entry=>entry.getClientRects().length).map(entry=>entry.getAttribute('data-sidebar-right-guide-entry'));if(entries.length||++attempts>=80)resolve(entries);else setTimeout(check,100)};check()})`)
  console.log({ rightGuideEntries: guideEntries })
  if (!guideEntries?.includes('browser') || !guideEntries.includes('terminal')) {
    throw new Error(`Native Browser or Terminal guide entry is missing: ${JSON.stringify(guideEntries)}`)
  }
  await inspect(`document.querySelector('[data-sidebar-right-guide-entry="browser"]')?.click()`)
  const browserReady = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const input=document.querySelector('input[placeholder="输入 HTTP(S) 地址"]');if(input?.getClientRects().length)resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
  if (!browserReady) throw new Error('Native Browser tab did not open')
  const browserUrl = `http://127.0.0.1:${server.address().port}/browser-smoke`
  await inspect(`(()=>{const input=document.querySelector('input[placeholder="输入 HTTP(S) 地址"]');input?.focus();input?.setSelectionRange(0,input.value.length);return input?.value})()`)
  socket.send(JSON.stringify({id:++id,method:'Input.insertText',params:{text:browserUrl}}))
  const browserSubmit = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const input=document.querySelector('input[placeholder="输入 HTTP(S) 地址"]');const button=input?.closest('form')?.querySelector('button[type="submit"]');if(input?.value===${JSON.stringify(browserUrl)}&&button){button.click();resolve({submitted:true,value:input.value})}else if(++attempts>=80)resolve({submitted:false,value:input?.value??null,button:!!button});else setTimeout(check,100)};check()})`)
  console.log({ browserSubmit })
  if (!browserSubmit?.submitted) throw new Error(`Native Browser address was not submitted: ${JSON.stringify(browserSubmit)}`)
  for (let attempt = 0; attempt < 100 && browserRequests === 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const browserAddress = await inspect(`document.querySelector('input[placeholder="输入 HTTP(S) 地址"]')?.value`)
  const browserFrame = await inspect(`(()=>{const frame=document.querySelector('[data-sidebar-browser-frame]');return frame?{type:frame.tagName.toLowerCase(),sandbox:frame.getAttribute('sandbox'),src:frame.src}:null})()`)
  console.log({ browserAddress, browserRequests, browserFrame })
  if (browserRequests === 0 || browserAddress !== browserUrl) throw new Error('Native Browser did not load the loopback smoke page')
  if (browserFrame?.type === 'iframe' && !browserFrame.sandbox?.includes('allow-scripts')) {
    throw new Error(`Native Browser iframe sandbox is missing: ${JSON.stringify(browserFrame)}`)
  }

  const addTab = await inspect(`(()=>{const button=[...document.querySelectorAll('button')].find(item=>item.getClientRects().length&&item.getAttribute('aria-label')==='新标签页');const panel=document.querySelector('[data-sidebar-right-panel]');button?.click();return{clicked:!!button,panelExpanded:panel?.hasAttribute('data-sidebar-right-open')??false,visibleButtons:[...document.querySelectorAll('button')].filter(item=>item.getClientRects().length).map(item=>item.getAttribute('aria-label')||item.title||item.innerText.trim()).filter(Boolean).slice(-20)}})()`)
  console.log({ rightAddTab: addTab })
  const terminalGuideState = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const entry=document.querySelector('[data-sidebar-right-guide-entry="terminal"]');if(entry?.getClientRects().length)resolve({ready:true,text:entry.innerText,buttons:[...entry.querySelectorAll('button')].map(button=>button.getAttribute('aria-label')||button.title||button.innerText.trim())});else if(++attempts>=80)resolve({ready:false,panelOpen:!!document.querySelector('[data-sidebar-right-open]'),visibleButtons:[...document.querySelectorAll('button')].filter(item=>item.getClientRects().length).map(item=>item.getAttribute('aria-label')||item.title||item.innerText.trim()).filter(Boolean).slice(-20)});else setTimeout(check,100)};check()})`)
  console.log({ terminalGuideState })
  if (!terminalGuideState?.ready) throw new Error(`Native Terminal guide did not reopen: ${JSON.stringify(terminalGuideState)}`)
  const terminalLaunch = await inspect(`(()=>{const entry=document.querySelector('[data-sidebar-right-guide-entry="terminal"]');const button=entry?.querySelector('button');button?.click();return{clicked:!!button,label:button?.getAttribute('aria-label')??null}})()`)
  const terminalState = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const root=document.querySelector('[data-sidebar-terminal]');const input=root?.querySelector('textarea[data-terminal-input]');if(input?.getClientRects().length)resolve({ready:true,readOnly:root.innerText.includes('此页面当前只读'),buttons:[...root.querySelectorAll('button')].map(button=>button.innerText.trim()).filter(Boolean)});else if(++attempts>=120)resolve({ready:false,root:!!root,text:root?.innerText??null,buttons:[...(root?.querySelectorAll('button')??[])].map(button=>button.innerText.trim()),visibleTerminalInputs:[...document.querySelectorAll('[data-sidebar-terminal] textarea')].map(input=>({visible:!!input.getClientRects().length,label:input.getAttribute('aria-label')}))});else setTimeout(check,100)};check()})`)
  console.log({ terminalLaunch, terminalState })
  if (!terminalState?.ready) throw new Error(`Native interactive terminal did not become ready: ${JSON.stringify(terminalState)}`)
  if (terminalState.readOnly) {
    await click('接管输入')
    const writable = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const root=document.querySelector('[data-sidebar-terminal]');if(root&&!root.innerText.includes('此页面当前只读'))resolve(true);else if(++attempts>=80)resolve(false);else setTimeout(check,100)};check()})`)
    if (!writable) throw new Error('Native terminal did not grant user input control')
  }
  let terminalInputFailure
  let terminalOutput = ''
  try {
    if (skipTerminalInput) throw new Error('Terminal command was not attempted in partial smoke mode')
    const terminalFocus = await inspect(`(()=>{const input=document.querySelector('[data-sidebar-terminal] textarea[data-terminal-input]');input?.focus();return{focused:document.activeElement===input,readOnly:document.querySelector('[data-sidebar-terminal]')?.innerText.includes('此页面当前只读')??true}})()`)
    if (!terminalFocus?.focused || terminalFocus.readOnly) throw new Error(`Native terminal input is not writable: ${JSON.stringify(terminalFocus)}`)
    await sendWindowsKeys('echo delta terminal smoke', branding.title)
    for (let attempt = 0; attempt < 80; attempt++) {
      terminalOutput = await inspect(`document.querySelector('[data-sidebar-terminal] .xterm-rows')?.innerText??''`)
      if ((terminalOutput.match(/delta terminal smoke/g) ?? []).length >= 2) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  } catch (error) {
    terminalInputFailure = error instanceof Error ? error.message : String(error)
  }
  const terminalCommandCompleted = (terminalOutput.match(/delta terminal smoke/g) ?? []).length >= 2
  console.log({ terminalCommandCompleted, terminalInputFailure, terminalText: terminalOutput.slice(-180) })
  assertSingleWebKernel('terminal-ui-ready')

  await setSidebarMoreOpen(true)
  const entryMenu = await inspect(`({
    pluginNavigation: document.body.innerText.includes('浏览更多插件'),
    creator: document.body.innerText.includes('创建你的插件'),
    pinButtons: [...document.querySelectorAll('[role="menuitem"][aria-label^="将"]')].map(button=>button.getAttribute('aria-label')),
    unpinButtons: [...document.querySelectorAll('nav button[aria-label^="从侧边栏取消固定"]')].map(button=>button.getAttribute('aria-label')),
  })`)
  console.log({ entryMenu })
  if (!entryMenu?.pluginNavigation || !entryMenu.creator) throw new Error(`Entry customization menu is incomplete: ${JSON.stringify(entryMenu)}`)
  if (entryMenu.pinButtons.length > 0) {
    const pinLabel = entryMenu.pinButtons[0]
    const name = pinLabel.replace(/^将/, '').replace(/固定到侧边栏$/, '')
    await inspect(`([...document.querySelectorAll('[role="menuitem"][aria-label]')].find(button=>button.getAttribute('aria-label')===${JSON.stringify(pinLabel)})?.click())`)
    const pinned = await waitForSidebarPin(`从侧边栏取消固定${name}`, true)
    if (!pinned) throw new Error('Entry customization did not pin the selected sidebar entry')
    await setSidebarMoreOpen(true)
    const unpinLabel = `从侧边栏取消固定${name}`
    if (!await clickSidebarButton(unpinLabel)) throw new Error('Pinned sidebar entry did not expose its unpin action')
    if (!await waitForSidebarPin(unpinLabel, false)) throw new Error('Entry customization did not unpin the selected sidebar entry')
  } else {
    const unpinLabel = entryMenu.unpinButtons[0]
    if (!unpinLabel) throw new Error('Sidebar exposes neither a pin nor an unpin action')
    const name = unpinLabel.replace(/^从侧边栏取消固定/, '')
    await setSidebarMoreOpen(false)
    if (!await clickSidebarButton(unpinLabel)) throw new Error('Existing sidebar entry did not expose its unpin action')
    if (!await waitForSidebarPin(unpinLabel, false)) throw new Error('Could not make a sidebar entry available for the pin check')
    await setSidebarMoreOpen(true)
    const pinLabel = `将${name}固定到侧边栏`
    const available = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const found=[...document.querySelectorAll('[role="menuitem"][aria-label]')].some(button=>button.getAttribute('aria-label')===${JSON.stringify(pinLabel)});if(found)resolve(true);else if(++attempts>=60)resolve(false);else setTimeout(check,100)};check()})`)
    if (!available) throw new Error(`Unpinned entry was not offered for pinning: ${pinLabel}`)
    await inspect(`([...document.querySelectorAll('[role="menuitem"][aria-label]')].find(button=>button.getAttribute('aria-label')===${JSON.stringify(pinLabel)})?.click())`)
    if (!await waitForSidebarPin(unpinLabel, true)) throw new Error('Entry customization did not pin the selected sidebar entry')
  }
  await setSidebarMoreOpen(true)
  await click('浏览更多插件')
  const pluginsPage = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const panel=document.querySelector('[data-plugin-panel]');const title=panel?.querySelector('[data-plugin-header-part="title"]')?.innerText;if(panel&&title&&panel.getAttribute('aria-busy')==='false')resolve({title,ready:true});else if(++attempts>=120)resolve({title:title??null,ready:false});else setTimeout(check,100)};check()})`)
  console.log({ pluginsPage })
  if (!pluginsPage?.ready || !pluginsPage.title.includes('插件')) throw new Error(`Local Plugins page did not load: ${JSON.stringify(pluginsPage)}`)
  await capture('plugins', '[data-plugin-panel]')
  const requestsBeforeCreate = requests
  await setSidebarMoreOpen(true)
  const createAction = await inspect(`([...document.querySelectorAll('[role="menuitem"]')].some(item=>item.getClientRects().length&&item.innerText.trim()==='创建你的插件'))`)
  if (!createAction) throw new Error('Local plugin creator action is missing from the sidebar More menu')
  const createActionClicked = await inspect(`(()=>{const item=[...document.querySelectorAll('[role="menuitem"]')].find(candidate=>candidate.getClientRects().length&&candidate.innerText.trim()==='创建你的插件');item?.click();return!!item})()`)
  if (!createActionClicked) throw new Error('Local plugin creator action could not be clicked')
  await capture('entry-draft', 'body')
  const entryDraft = await inspect(`new Promise(resolve=>{let attempts=0;const check=()=>{const prompt='创建一个带左侧栏入口的 DSH 插件。';const editor=[...document.querySelectorAll('[contenteditable="true"],textarea')].some(element=>(element.innerText||element.value||'').includes(prompt));if(document.body.innerText.includes(prompt)||editor)resolve({ready:true,editor});else if(++attempts>=100)resolve({ready:false,editor});else setTimeout(check,100)};check()})`)
  console.log({ entryDraft })
  if (!entryDraft?.ready || requests !== requestsBeforeCreate) throw new Error(`Entry customization did not create a local draft: ${JSON.stringify(entryDraft)}`)

  const externalHosts = [...new Set(networkRequests.flatMap(address => {
    try {
      const url = new URL(address)
      return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
        && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        ? [url.hostname]
        : []
    } catch { return [] }
  }))]
  assertSingleWebKernel('smoke-complete')
  console.log({ networkObservationScope, externalHosts })
  if (externalHosts.length > 0) throw new Error(`Native UI smoke made unexpected external requests: ${externalHosts.join(', ')}`)
  console.log({ rendererErrors })
  if (rendererErrors) throw new Error('Renderer reported errors')
  if (!terminalCommandCompleted && !skipTerminalInput) {
    throw new Error(`Native terminal command was not verified: ${terminalInputFailure ?? 'command output missing'}`)
  }
  if (skipTerminalInput) console.log({ smokeStatus: 'PARTIAL_TERMINAL_INPUT_SKIPPED' })
  else console.log({ smokeStatus: 'PASS' })
} finally {
  for (const gate of gates) gate.resolve()
  server.close()
  try { socket?.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); socket?.close() } catch {}
  let forced = false
  await new Promise(resolveExit => {
    if (electron.exitCode !== null || electron.signalCode !== null) return resolveExit()
    const timer = setTimeout(() => {
      forced = true
      const taskkill = spawn('taskkill', ['/pid', String(electron.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      taskkill.once('close', resolveExit)
      taskkill.once('error', resolveExit)
    }, 5000)
    electron.once('close', () => { clearTimeout(timer); resolveExit() })
  })
  if (forced || electron.exitCode !== 0) throw new Error('Unclean desktop shutdown')
  console.log('Clean shutdown')
}
