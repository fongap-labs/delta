import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createServer, request as requestHttp } from 'node:http'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { WEB_PRODUCT_PROTOCOL, parseLocalProductUrl } from '../../delta-core/src/web-contract.mjs'
import type { ProductEndpoint, WebProductBootstrap } from '../../delta-core/src/web-contract.mjs'
import { renderUiIndex } from './bootstrap.mjs'
import type { UiManifest } from './bootstrap.mjs'

export type KernelWebEndpoint = ProductEndpoint

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const mime: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
function loadUi(root: string) {
  const physical = realpathSync(root)
  const manifest = JSON.parse(readFileSync(join(physical, 'ui-manifest.json'), 'utf8')) as UiManifest
  if (manifest.schema_version !== 1 || manifest.protocol !== WEB_PRODUCT_PROTOCOL || !/^[a-f0-9]{64}$/.test(manifest.revision)) throw new Error('Invalid UI artifact manifest.')
  const assets = new Map<string, Buffer>()
  for (const file of manifest.files) {
    const path = realpathSync(join(physical, file.path))
    const rel = relative(physical, path)
    if (isAbsolute(rel) || rel.startsWith('..')) throw new Error('UI artifact path leaves its boundary.')
    const data = readFileSync(path)
    if (digest(data) !== file.sha256 || assets.has(file.path)) throw new Error('UI artifact integrity mismatch.')
    assets.set(file.path, data)
  }
  if (!assets.has('dist/index.html')) throw new Error('UI entry is missing.')
  return { manifest, assets }
}
function backendUrl(endpoint: KernelWebEndpoint) {
  const url = new URL(endpoint.url)
  if (!parseLocalProductUrl(endpoint.url) || url.origin !== endpoint.origin) throw new Error('Invalid local kernel endpoint.')
  return url
}
function trusted(request: IncomingMessage, origin: string) {
  const url = new URL(origin)
  return request.headers.host === url.host && request.headers['sec-fetch-site'] !== 'cross-site'
    && (request.headers.origin === undefined || request.headers.origin === origin)
}
function forwardedHeaders(headers: IncomingHttpHeaders, target: URL) {
  const result: IncomingHttpHeaders = { ...headers, host: target.host }
  if (headers.origin !== undefined) result.origin = target.origin
  delete result['proxy-authorization']
  delete result['proxy-connection']
  return result
}
function staticAsset(path: string, query: string, manifest: UiManifest, assets: Map<string, Buffer>) {
  if (!path.startsWith('/plugins/')) return assets.has(`dist${path}`) ? { data: assets.get(`dist${path}`)!, type: mime[extname(path)] } : undefined
  const rest = path.slice('/plugins/'.length)
  if (query.startsWith('??')) {
    const match = /^\?\?([^&]+)&rev=([a-f0-9]{64})$/.exec(query)
    if (!match || match[2] !== manifest.revision) return undefined
    const parts = match[1].split(',').map(name => {
      const pkg = manifest.packages.find(pkg => `${pkg.name}/client.js` === name)
      return pkg?.client ? assets.get(`modules/${pkg.name}/${pkg.client}`) : undefined
    })
    if (parts.some(part => !part)) return undefined
    return { data: Buffer.concat(parts.flatMap(part => [part!, Buffer.from('\n;\n')])), type: mime['.js'] }
  }
  const pkg = manifest.packages.find(pkg => rest.startsWith(`${pkg.name}/`))
  if (!pkg) return undefined
  const name = rest.slice(pkg.name.length + 1)
  if (name.includes('..') || name.includes('\\')) return undefined
  if (name.startsWith('assets/') && !pkg.assets) return undefined
  const file = name.startsWith('assets/') ? `${pkg.assets}/${name.slice('assets/'.length)}` : `lib/${name}`
  const key = `modules/${pkg.name}/${file}`
  // Preserve existing exported URLs when UI-owned density-marked filenames are normalized.
  const data = assets.get(key) ?? assets.get(key.replace(/@([1-9]\d*)x(?=[-.])/g, '-$1x'))
  return data ? { data, type: mime[extname(file)] } : undefined
}

export async function startUiHost({ assetsRoot, kernel }: { assetsRoot: string; kernel: KernelWebEndpoint }) {
  const { manifest, assets } = loadUi(resolve(assetsRoot))
  const backend = backendUrl(kernel)
  let origin = ''
  let stopping: Promise<void> | undefined
  const sockets = new Set<Socket>()
  const pending = new Set<ReturnType<typeof requestHttp>>()
  const bootstraps = new Set<AbortController>()
  const forward = (req: IncomingMessage, res: ServerResponse, path = req.url ?? '/') => {
    const upstream = requestHttp({ hostname: backend.hostname, port: backend.port, method: req.method, path, headers: forwardedHeaders(req.headers, backend) }, response => {
      const headers = { ...response.headers }
      if (headers.location) {
        const redirect = new URL(headers.location, backend.origin)
        if (redirect.origin === backend.origin) headers.location = `${origin}${redirect.pathname}${redirect.search}${redirect.hash}`
      }
      res.writeHead(response.statusCode ?? 502, headers)
      response.pipe(res)
    })
    pending.add(upstream)
    upstream.once('close', () => pending.delete(upstream))
    upstream.once('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.once('aborted', () => upstream.destroy())
    res.once('close', () => { if (!res.writableFinished) upstream.destroy() })
    req.pipe(upstream)
  }
  const server = createServer(async (req, res) => {
    if (!trusted(req, origin)) { res.writeHead(403).end(); return }
    try {
      const target = new URL(req.url ?? '/', origin)
      if (target.pathname === '/' && target.search) { forward(req, res); return }
      if (target.pathname === '/' || target.pathname === '/index.html') {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
        const controller = new AbortController()
        bootstraps.add(controller)
        res.once('close', () => { controller.abort(); bootstraps.delete(controller) })
        const response = await fetch(new URL('/delta/ui/bootstrap', backend.origin), { headers: { cookie: req.headers.cookie ?? '', origin: backend.origin }, redirect: 'manual', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) })
        if (!response.ok) { res.writeHead(response.status).end(); return }
        const bootstrap = await response.json() as WebProductBootstrap
        const page = renderUiIndex(assets.get('dist/index.html')!.toString('utf8'), manifest, bootstrap)
        res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        res.end(req.method === 'HEAD' ? undefined : page)
        return
      }
      const asset = staticAsset(decodeURIComponent(target.pathname), target.search, manifest, assets)
      if (asset) {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
        res.writeHead(200, { 'content-type': asset.type ?? 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
        res.end(req.method === 'HEAD' ? undefined : asset.data)
        return
      }
      if (target.pathname.startsWith('/assets/')) { res.writeHead(404).end(); return }
      // Installed plugins retain the native exported-asset and revision checks.
      // Bundled assets are always resolved above from the UI-owned manifest.
      if (target.pathname.startsWith('/plugins/')) { forward(req, res); return }
      forward(req, res)
    } catch { if (!res.headersSent) res.writeHead(502); res.end() }
  })
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  server.on('upgrade', (req, socket, head) => {
    if (!trusted(req, origin)) { socket.destroy(); return }
    const upstream = connect({ host: backend.hostname, port: Number(backend.port || 80) })
    sockets.add(upstream)
    upstream.once('close', () => sockets.delete(upstream))
    upstream.once('error', () => socket.destroy())
    socket.once('error', () => upstream.destroy())
    socket.once('close', () => upstream.destroy())
    upstream.once('close', () => socket.destroy())
    upstream.once('connect', () => {
      const headers = forwardedHeaders(req.headers, backend)
      const lines = Object.entries(headers).flatMap(([name, value]) => value === undefined ? [] : Array.isArray(value) ? value.map(value => `${name}: ${value}`) : [`${name}: ${value}`])
      upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${lines.join('\r\n')}\r\n\r\n`)
      if (head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('UI listener is unavailable.')
  origin = `http://127.0.0.1:${address.port}`
  const closed = new Promise<number | null>(resolve => server.once('close', () => resolve(0)))
  return {
    origin, url: `${origin}/${backend.search}`, closed,
    stop() {
      return stopping ??= new Promise<void>((resolve, reject) => {
        for (const controller of bootstraps) controller.abort()
        for (const request of pending) request.destroy()
        for (const socket of sockets) socket.destroy()
        server.close(error => error ? reject(error) : resolve())
      })
    },
  }
}
