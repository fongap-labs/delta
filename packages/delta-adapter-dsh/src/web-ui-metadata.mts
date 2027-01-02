import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { WEB_PRODUCT_PROTOCOL } from '../../delta-core/src/web-contract.mjs'
import type { UiModuleDescriptor, WebProductBootstrap } from '../../delta-core/src/web-contract.mjs'

type Entry = { options: { name: string }; parent?: { tree: { ctx: { baseUrl?: string } } }; disabled?: boolean; fiber?: unknown }
type Peer = { principal?: unknown; signal: AbortSignal }
type NativeRow = UiModuleDescriptor & { rev: string; url: string }
type NativeGraph = { rev: string; entries: NativeRow[]; batches: never[] }
type Projector = {
  apply(rows: NativeRow[], records: ReadonlyMap<string, { loaderName: string }>): NativeRow[]
  graphFor(graph: NativeGraph, principal: unknown): NativeGraph
}
type ExtensionRegistry = { graphFor(principal: unknown): { entries: (UiModuleDescriptor & { url: string; rev: string })[] } }
type ProjectionModule = { ClientModuleRegistry: new (ctx: unknown, options: { excludePackage(path: string): boolean }) => ExtensionRegistry; SyncedConfigPublisher: new (ctx: unknown, entries: Iterable<Entry>, changed: () => void) => Projector }
type Server = {
  register(route: { kind: 'exact'; path: string; auth: 'required'; resource(request: Request, peer?: Peer): Promise<Response> }): () => void
  collectIndexInjections(peer: Peer): { kind: string; name?: string; value?: unknown }[]
  getOrigin(): string
}
type Context = {
  get(name: string): unknown
  loader: { entries(): Iterable<Entry>; await(): Promise<void> }
  effect(setup: () => unknown, label: string): unknown
  emit(service: unknown, event: string, ...args: unknown[]): unknown
}

export async function registerExternalUiMetadata(context: unknown, runtimeRoot: string) {
  const ctx = context as Context
  const server = ctx.get('webServer') as Server | undefined
  if (!server || typeof server.register !== 'function') throw new Error('Product Web transport is not available.')
  const require = createRequire(pathToFileURL(join(runtimeRoot, 'package.json')))
  const module = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-client-modules')).href) as ProjectionModule
  if (typeof module.SyncedConfigPublisher !== 'function') throw new Error('Product UI configuration projection is unavailable.')
  const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href) as { auditStartupEntries(root: unknown, label: string, report: () => void): Promise<void> }
  const cordis = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href) as { Context: { root: symbol } }
  if (typeof boot.auditStartupEntries !== 'function') throw new Error('Product startup audit is unavailable.')
  // Bundled browser assets belong to the UI artifact. Only installed plugins use the native extension carrier.
  const dependencies = resolve(dirname(require.resolve('@deepseek-ai/dsh-client-modules/package.json')), '../..')
  const bundled = (path: string) => {
    const rel = relative(dependencies, resolve(path))
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\')
  }
  const extensions = new module.ClientModuleRegistry(ctx, { excludePackage: bundled })
  const projector = new module.SyncedConfigPublisher(ctx, ctx.loader.entries(), () => {})
  const describe = (peer: Peer): WebProductBootstrap => {
    const rows: NativeRow[] = []
    const records = new Map<string, { loaderName: string }>()
    for (const entry of ctx.loader.entries()) {
      if (!entry.fiber || entry.disabled) continue
      const match = /^(@[^/]+\/[^/]+|[^@/][^/]*)/.exec(entry.options.name)
      if (!match) continue
      let pkg: { name?: string; dsh?: { client?: Record<string, unknown> } }
      try {
        const base = entry.parent?.tree.ctx.baseUrl
        const resolver = base ? createRequire(base) : require
        pkg = JSON.parse(readFileSync(resolver.resolve(`${match[1]}/package.json`), 'utf8'))
      } catch { continue }
      const metadata = pkg.dsh?.client
      if (!metadata || typeof metadata !== 'object' || typeof pkg.name !== 'string') continue
      if (records.has(pkg.name)) throw new Error('Multiple UI configuration owners are not supported.')
      const row: NativeRow = { id: pkg.name, rev: '', url: '' }
      for (const key of ['inject', 'external'] as const) {
        const value = metadata[key]
        if (value !== undefined) {
          if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new Error('Invalid UI module metadata.')
          row[key] = [...value]
        }
      }
      if (metadata.immediately === true) row.immediately = true
      rows.push(row)
      records.set(pkg.name, { loaderName: entry.options.name })
    }
    const graph = projector.graphFor({ rev: '', entries: projector.apply(rows, records), batches: [] }, peer.principal)
    const globals = server.collectIndexInjections(peer)
    return {
      protocol: WEB_PRODUCT_PROTOCOL,
      extensions: extensions.graphFor(peer.principal).entries,
      modules: graph.entries.map(({ rev: _rev, url: _url, ...row }) => row),
      directoryPicker: globals.find(row => row.kind === 'global' && row.name === '__DSH_DIRECTORY_PICKER_BACKEND__')?.value,
      access: globals.find(row => row.kind === 'global' && row.name === '__DSH_REMOTE_ACCESS__')?.value,
    }
  }
  ctx.effect(() => server.register({
    kind: 'exact', path: '/', auth: 'required',
    async resource() { return Response.json({ protocol: WEB_PRODUCT_PROTOCOL }, { headers: { 'cache-control': 'no-store' } }) },
  }), 'delta: backend protocol entry')
  ctx.effect(() => server.register({
    kind: 'exact', path: '/delta/ui/bootstrap', auth: 'required',
    async resource(request, peer) {
      if (!peer) return new Response(null, { status: 401 })
      request.signal.throwIfAborted()
      peer.signal.throwIfAborted()
      return Response.json(describe(peer), { headers: { 'cache-control': 'no-store' } })
    },
  }), 'delta: external UI metadata')
  void ctx.loader.await().then(async () => {
    await boot.auditStartupEntries(Reflect.get(ctx, cordis.Context.root), 'delta backend', () => {})
    const entries: { label: string; url: string; open?: boolean }[] = []
    ctx.emit(server, 'webserver/entry-url', server.getOrigin(), entries)
    const entry = entries.find(entry => entry.open)
    if (!entry) throw new Error('Authenticated product entry is unavailable.')
    console.log(`delta kernel: ${entry.url}`)
  }).catch(() => { console.error('Product backend failed to initialize.'); process.exitCode = 1 })
}
