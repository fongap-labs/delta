import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, request } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { startUiHost } from '../src/index.mjs'
import { composeUiGraph, renderUiIndex } from '../src/bootstrap.mjs'

const protocol = 'delta-web-v1'
function artifact(t) {
  const root = mkdtempSync(join(process.cwd(), '.work/ui-host-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entries = ['@deepseek-ai/dsh-client-modules', 'sample-ui']
  const content = { 'dist/index.html': '<html><head></head><body>Delta</body></html>', 'dist/app.js': 'window.loaded=true', 'modules/sample-ui/client.js': 'window.sample=true', 'modules/sample-ui/lib/assets/icon-2x.png': 'image-bytes', 'modules/@deepseek-ai/dsh-client-modules/client.js': 'window.loader=true' }
  const manifest = { schema_version: 1, protocol, revision: 'a'.repeat(64), entries, loader: entries[0], globals: { registration: '__ModuleLoader__', graph: '__DSH_BOOT__', directoryPicker: '__DIRECTORY__', access: '__ACCESS__', ready: '__READY__' }, packages: entries.map(name => ({ name, version: '1', client: 'client.js', assets: 'lib/assets', client_metadata: {} })), files: [] }
  for (const [path, bytes] of Object.entries(content)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), bytes)
    manifest.files.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  writeFileSync(join(root, 'ui-manifest.json'), JSON.stringify(manifest))
  return { root, manifest }
}
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}
function raw(url, headers) {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers }, response => { response.resume(); response.once('end', () => resolve(response.statusCode)) })
    req.once('error', reject); req.end()
  })
}
test('UI composition owns its modules and keeps backend data inert', t => {
  const { manifest } = artifact(t)
  const bootstrap = { protocol, modules: [{ id: 'sample-ui', config: { value: '</script><script>bad()</script>' } }, { id: 'future-kernel-component' }] }
  assert.deepEqual(composeUiGraph(manifest, bootstrap).entries.map(row => row.id), manifest.entries)
  const html = renderUiIndex('<head></head>', manifest, bootstrap)
  assert.equal(html.includes('</script><script>bad()'), false)
  const value = /globalThis\["__DSH_BOOT__"\]=(.*?);globalThis\["__DIRECTORY__"\]/.exec(html)[1]
  assert.equal(JSON.parse(value).entries.find(row => row.id === 'sample-ui').config.value, bootstrap.modules[0].config.value)
  assert.throws(() => composeUiGraph(manifest, { ...bootstrap, protocol: 'incompatible' }), /protocol mismatch/)
})

test('independent UI proxies authentication, binary RPC and WebSocket while rejecting foreign origins', async t => {
  const { root, manifest } = artifact(t)
  const backend = createServer(async (req, res) => {
    if (req.url === '/?launch=one') { res.writeHead(303, { location: '/', 'set-cookie': 'session=owner; HttpOnly; SameSite=Strict; Path=/' }).end(); return }
    if (req.headers.cookie !== 'session=owner') { res.writeHead(401).end(); return }
    if (req.url === '/delta/ui/bootstrap') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ protocol, modules: [] })); return }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-origin-valid': String(req.headers.origin === backendOrigin) })
    res.end(Buffer.concat(chunks))
  })
  backend.on('upgrade', (req, socket) => {
    if (req.headers.cookie !== 'session=owner' || req.headers.origin !== backendOrigin) { socket.destroy(); return }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.write(Buffer.from([0x81, 2, 0x6f, 0x6b]))
    socket.on('error', () => {})
  })
  const backendOrigin = await listen(backend)
  t.after(() => { backend.closeAllConnections(); backend.close() })
  const ui = await startUiHost({ assetsRoot: root, kernel: { url: `${backendOrigin}/?launch=one`, origin: backendOrigin, closed: new Promise(() => {}), stop: async () => {} } })
  t.after(() => ui.stop())
  assert.notEqual(ui.origin, backendOrigin)
  const login = await fetch(ui.url, { redirect: 'manual' })
  assert.equal(login.status, 303)
  assert.equal(new URL(login.headers.get('location'), ui.origin).origin, ui.origin)
  assert.match(login.headers.get('set-cookie'), /HttpOnly/)
  assert.equal((await fetch(ui.origin)).status, 401)
  assert.equal((await fetch(ui.origin, { headers: { cookie: 'session=owner' } })).status, 200)
  const bytes = new Uint8Array([0, 255, 18, 0, 99])
  const response = await fetch(`${ui.origin}/rpc`, { method: 'POST', headers: { cookie: 'session=owner', origin: ui.origin }, body: bytes })
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
  assert.equal(response.headers.get('x-origin-valid'), 'true')
  assert.equal(await raw(ui.origin, { host: 'attacker.invalid' }), 403)
  assert.equal(await raw(ui.origin, { origin: 'https://attacker.invalid' }), 403)
  assert.equal(await raw(ui.origin, { 'sec-fetch-site': 'cross-site' }), 403)
  const js = await fetch(`${ui.origin}/plugins/??sample-ui/client.js&rev=${manifest.revision}`)
  assert.equal(js.status, 200)
  assert.match(await js.text(), /window.sample/)
  const image = await fetch(`${ui.origin}/plugins/sample-ui/assets/icon%402x.png`)
  assert.equal(image.status, 200)
  assert.equal(await image.text(), 'image-bytes')
  // A WebSocket peer receives the kernel stream through the independent origin.
  // Node's browser WebSocket deliberately cannot set Cookie/Origin; exercise the wire upgrade directly.
  await new Promise((resolve, reject) => {
    const req = request(`${ui.origin}/stream`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'), origin: ui.origin, cookie: 'session=owner' } })
    req.once('upgrade', (_res, socket, head) => {
      const finish = bytes => { assert.deepEqual([...bytes], [0x81, 2, 0x6f, 0x6b]); socket.destroy(); resolve() }
      if (head.length) finish(head); else socket.once('data', finish)
    })
    req.once('error', reject); req.end()
  })
  await Promise.all([ui.stop(), ui.stop()])
  assert.equal(await ui.closed, 0)
})

test('UI refuses altered assets and non-loopback kernel endpoints', async t => {
  const { root } = artifact(t)
  const kernel = { url: 'http://127.0.0.1:4321/', origin: 'http://127.0.0.1:4321', stop: async () => {}, closed: new Promise(() => {}) }
  await assert.rejects(startUiHost({ assetsRoot: root, kernel: { ...kernel, url: 'https://example.com/', origin: 'https://example.com' } }), /local kernel endpoint/)
  writeFileSync(join(root, 'dist/app.js'), 'tampered')
  await assert.rejects(startUiHost({ assetsRoot: root, kernel }), /integrity mismatch/)
})

test('UI builds without the engine, adapter, desktop source or Electron', async t => {
  const { cpSync, existsSync, readFileSync, symlinkSync } = await import('node:fs')
  const { spawnSync } = await import('node:child_process')
  const repo = process.cwd()
  const root = mkdtempSync(join(repo, '.work/ui-independent-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of ['package.json', 'tsconfig.product.json', 'tsconfig.ui.json', 'tsconfig.ui-host.json', 'apps/web', 'packages/delta-ui-host/src', 'packages/delta-core/src/web-contract.mts', 'resources/brand']) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    cpSync(join(repo, file), join(root, file), { recursive: true, filter: path => !/\.(?:mjs|d\.mts)$/.test(path) || !path.includes('/src/') })
  }
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const output = join(root, 'output')
  const build = () => spawnSync(process.execPath, [join(root, 'apps/web/scripts/build-ui.mjs'), '--output', output, '--cache', join(repo, '.work/ui-cache')], { cwd: root, encoding: 'utf8', timeout: 180_000, windowsHide: true })
  const result = build()
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  assert.equal(existsSync(join(root, 'engine')), false)
  assert.equal(existsSync(join(root, 'apps/desktop')), false)
  assert.equal(existsSync(join(root, 'packages/delta-adapter-dsh')), false)
  assert.equal(existsSync(join(root, 'node_modules/electron')), false)
  const receipt = JSON.parse(readFileSync(join(output, 'ui-manifest.json'), 'utf8'))
  assert.equal(receipt.entries.length, 55)
  assert.equal(receipt.files.some(file => file.path === 'host/delta-ui-host/src/index.mjs'), true)
  const lockPath = join(root, 'apps/web/ui.lock.json')
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  lock.packages[0].files[0].sha256 = '0'.repeat(64)
  writeFileSync(lockPath, JSON.stringify(lock))
  const tampered = build()
  assert.notEqual(tampered.status, 0)
  assert.match(`${tampered.stdout}${tampered.stderr}`, /digest mismatch/)
  assert.deepEqual(JSON.parse(readFileSync(join(output, 'ui-manifest.json'), 'utf8')), receipt)
})
