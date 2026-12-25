/**
 * Host-side launch and mediation for process-isolated profile plugin hosts.
 * Profile-installed plugin packages run in a Node child process with a
 * permission-model file/process/network boundary and sanitized environment;
 * Cordis services, events, callbacks, and provided values cross a narrow RPC
 * bridge that keeps the Host process authoritative.
 */
import { spawn, type ChildProcess, type Serializable } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, parse, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'
import type { RuntimeResolution } from '../profile.ts'
import { barePackageName } from '../profile-resolution/resolver.ts'
import { RpcPeer } from './rpc.ts'

interface LoaderEntrySnapshot {
  id: string
  options: unknown
  moduleNamespace: unknown
  fiber: unknown
}

interface HostSnapshot {
  profileContext: unknown
  loaderEntries: LoaderEntrySnapshot[]
  pluginManagerExemptions: unknown
  services: string[]
}

interface ServiceCallPayload {
  service: string
  method: string
  args: unknown[]
}

interface ProvidePayload {
  name: string
  value: unknown
}

interface SubscriptionPayload {
  event: string
  listenerId: string
  once?: boolean
}

interface WaitServicesPayload {
  names: string[]
  timeoutMs?: number
}

interface IsolatedPluginInitPayload {
  specifier: string
  modulePath: string
  config: unknown
  resolution: RuntimeResolution
  snapshot: HostSnapshot
}

function delay(ms: number): Promise<void> {
  return new Promise(resolveDelay => setTimeout(resolveDelay, ms))
}

function safePlain(value: unknown, seen: WeakSet<object> = new WeakSet<object>(), depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (depth > 8) return undefined
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  if (typeof value !== 'object') return undefined
  if (seen.has(value)) return undefined
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map(item => safePlain(item, seen, depth + 1))
    }
    if (value instanceof Set) {
      return [...value].map(item => safePlain(item, seen, depth + 1))
    }
    if (value instanceof Map) {
      const result: Record<string, unknown> = {}
      for (const [key, item] of value) {
        if (typeof key !== 'string') continue
        Object.defineProperty(result, key, {
          value: safePlain(item, seen, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      return result
    }
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor === undefined || !('value' in descriptor)) continue
      const item = safePlain(descriptor.value, seen, depth + 1)
      if (item === undefined && descriptor.value !== undefined) continue
      Object.defineProperty(result, key, {
        value: item,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    return result
  } finally {
    seen.delete(value)
  }
}

function activeServiceNames(hostCtx: Context): string[] {
  const names = new Set<string>()
  try {
    const reflect = (hostCtx as { reflect?: { store?: Record<PropertyKey, unknown> } }).reflect
    const store = reflect?.store
    if (store !== undefined) {
      for (const key of Reflect.ownKeys(store)) {
        const impl = store[key] as { name?: unknown; ctx?: { fiber?: { state?: unknown } } } | undefined
        if (impl === undefined || typeof impl.name !== 'string') continue
        if (impl.ctx?.fiber?.state === 2) names.add(impl.name)
      }
    }
  } catch (error) {
    void error
  }
  try {
    if (hostCtx.get('profileContext') !== undefined) names.add('profileContext')
  } catch (error) {
    void error
  }
  try {
    const fiber = (hostCtx as { fiber?: { inject?: Record<string, unknown> } }).fiber
    for (const name of Object.keys(fiber?.inject ?? {})) {
      try {
        if (hostCtx.get(name) !== undefined) names.add(name)
      } catch (error) {
        void error
      }
    }
  } catch (error) {
    void error
  }
  return [...names].sort()
}

function snapshotModuleExports(namespace: unknown): unknown {
  if (namespace === null || namespace === undefined) return {}
  if (typeof namespace !== 'object' && typeof namespace !== 'function') return {}
  const record = namespace as Record<string, unknown>
  const result: Record<string, unknown> = {}
  if (typeof record.name === 'string') result.name = record.name
  if (record.inject !== undefined) result.inject = safePlain(record.inject)
  if (record.provide !== undefined) result.provide = safePlain(record.provide)
  if (record.default !== undefined && record.default !== record && typeof record.default === 'object' && record.default !== null) {
    const fallback = record.default as Record<string, unknown>
    const fallbackSnapshot: Record<string, unknown> = {}
    if (typeof fallback.name === 'string') fallbackSnapshot.name = fallback.name
    if (fallback.inject !== undefined) fallbackSnapshot.inject = safePlain(fallback.inject)
    if (fallback.provide !== undefined) fallbackSnapshot.provide = safePlain(fallback.provide)
    result.default = fallbackSnapshot
  }
  return result
}

function snapshotLoaderEntries(hostCtx: Context): LoaderEntrySnapshot[] {
  let loader: { entries(): Iterable<Entry> } | undefined
  try {
    loader = hostCtx.get('loader')
  } catch (error) {
    void error
  }
  if (loader === undefined) return []
  const entries: LoaderEntrySnapshot[] = []
  try {
    for (const entry of loader.entries()) {
      const options = safePlain(entry.options) ?? {}
      let fiber: unknown = null
      if (entry.fiber !== undefined) {
        const provisions: Array<{ name?: unknown }> = []
        try {
          for (const provision of entry.fiber.provisions) {
            provisions.push({ name: provision.name })
          }
        } catch (error) {
          void error
        }
        fiber = {
          state: entry.fiber.state,
          inject: safePlain(Object.keys(entry.fiber.inject)) ?? [],
          provisions,
        }
      }
      entries.push({
        id: entry.id,
        options,
        moduleNamespace: snapshotModuleExports(entry.moduleNamespace),
        fiber,
      })
    }
  } catch (error) {
    void error
  }
  return entries
}

function snapshotExemptions(hostCtx: Context): unknown {
  try {
    const manager = hostCtx.get('pluginManager') as { listVersionExemptions?: () => unknown } | undefined
    if (manager !== undefined && typeof manager.listVersionExemptions === 'function') {
      return safePlain(manager.listVersionExemptions()) ?? { exemptions: {} }
    }
  } catch (error) {
    void error
  }
  return { exemptions: {} }
}

function snapshotProfileContext(hostCtx: Context): unknown {
  try {
    return safePlain(hostCtx.get('profileContext'))
  } catch (error) {
    void error
    return undefined
  }
}

function buildHostSnapshot(hostCtx: Context): HostSnapshot {
  return {
    profileContext: snapshotProfileContext(hostCtx),
    loaderEntries: snapshotLoaderEntries(hostCtx),
    pluginManagerExemptions: snapshotExemptions(hostCtx),
    services: activeServiceNames(hostCtx),
  }
}

function isProfilePluginSpecifier(hostCtx: Context, specifier: string): boolean {
  if (specifier.startsWith('cordis:') || specifier.startsWith('node:')) return false
  const runtime = hostCtx.get('pluginPackages') as { resolution?: RuntimeResolution } | undefined
  const resolution = runtime?.resolution
  if (resolution === undefined) return false
  const profileDir = resolution.profileDir
    ?? (hostCtx.get('profileContext') as { dir?: unknown } | undefined)?.dir
  if (typeof profileDir !== 'string' || profileDir.length === 0) return false
  const packageName = barePackageName(specifier)
  if (packageName === undefined) return false
  if (resolution.localPackageNames.includes(packageName)) return true
  if (resolution.entries.some(entry => entry.scope === 'installation' && entry.name === packageName)) return false
  if (resolution.entries.some(entry => entry.scope === 'profile' && entry.name === packageName)) return true
  return existsSync(join(profileDir, 'node_modules', packageName, 'package.json'))
}

function resolvePluginModulePath(specifier: string, profileDir: string): string {
  const packageName = barePackageName(specifier)
  try {
    const req = createRequire(join(profileDir, 'package.json'))
    return req.resolve(specifier)
  } catch (error) {
    if (packageName === undefined) throw error
    const packageDir = join(profileDir, 'node_modules', packageName)
    const manifestPath = join(packageDir, 'package.json')
    if (!existsSync(manifestPath)) throw error
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { main?: unknown; module?: unknown }
    const relative = typeof manifest.main === 'string'
      ? manifest.main
      : typeof manifest.module === 'string' ? manifest.module : 'index.js'
    return resolve(packageDir, relative)
  }
}

function commonAncestor(paths: readonly string[]): string | undefined {
  const [firstPath] = paths
  if (firstPath === undefined) return undefined
  const roots = new Set(paths.map(value => parse(value).root.toLowerCase()))
  if (roots.size !== 1) return undefined
  const root = parse(firstPath).root
  const segments = paths.map(value => value.slice(root.length).split(/[\\/]+/u).filter(Boolean))
  const common: string[] = []
  const first = segments[0] ?? []
  for (let index = 0; index < first.length; index++) {
    const part = first[index]
    if (part === undefined) break
    const lower = part.toLowerCase()
    if (!segments.every(parts => parts[index]?.toLowerCase() === lower)) break
    common.push(part)
  }
  if (common.length === 0) return undefined
  return root + common.join(sep)
}

function findPackageRoot(start: string): string | undefined {
  let current = start
  while (true) {
    const manifestPath = join(current, 'package.json')
    if (existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown }
        if (manifest.name === '@deepseek-ai/dsh-app-boot') return current
      } catch (error) {
        void error
      }
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

function findWorkspaceRoot(start: string): string | undefined {
  let current = start
  for (let depth = 0; depth < 6; depth++) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

function canonicalDir(path: string): string {
  try {
    return realpathSync.native(path)
  } catch (error) {
    void error
    return resolve(path)
  }
}

function collectReadRoots(profileDir: string, resolution: RuntimeResolution, modulePath: string): string[] {
  const paths = new Set<string>()
  const add = (path: string | undefined): void => {
    if (typeof path !== 'string' || path.length === 0) return
    paths.add(canonicalDir(path))
  }
  add(profileDir)
  add(dirname(modulePath))
  let workspaceRoot: string | undefined
  const packageRoot = findPackageRoot(dirname(fileURLToPath(import.meta.url)))
  if (packageRoot !== undefined) {
    add(packageRoot)
    const found = findWorkspaceRoot(packageRoot)
    if (found !== undefined) workspaceRoot = canonicalDir(found)
    if (workspaceRoot !== undefined) add(workspaceRoot)
  }
  for (const entry of resolution.entries) add(entry.packageDir)
  for (const root of resolution.linkedRoots) add(root.realPath)
  const canonicalProfile = canonicalDir(profileDir)
  const roots = new Set<string>()
  const outside: string[] = []
  for (const path of paths) {
    if (workspaceRoot !== undefined && (path === workspaceRoot || path.startsWith(workspaceRoot + sep))) {
      roots.add(workspaceRoot)
    } else if (path === canonicalProfile || path.startsWith(canonicalProfile + sep)) {
      roots.add(canonicalProfile)
    } else {
      outside.push(path)
    }
  }
  const byDrive = new Map<string, string[]>()
  for (const path of outside) {
    const root = parse(path).root.toLowerCase()
    const list = byDrive.get(root) ?? []
    list.push(path)
    byDrive.set(root, list)
  }
  for (const group of byDrive.values()) {
    const ancestor = commonAncestor(group)
    const crossesBoundary = ancestor !== undefined && (
      (workspaceRoot !== undefined && workspaceRoot.startsWith(ancestor + sep))
      || canonicalProfile.startsWith(ancestor + sep)
    )
    if (ancestor !== undefined && ancestor !== parse(ancestor).root && !crossesBoundary) {
      roots.add(ancestor)
    } else {
      for (const path of group) roots.add(path)
    }
  }
  return [...roots]
}

function errorText(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

function buildIsolatedEnvironment(sandboxRoot: string, sandboxHome: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const allow = [
    'PATH', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'windir', 'ComSpec', 'COMSPEC',
    'PATHEXT', 'Pathext', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  ]
  for (const key of allow) {
    const value = process.env[key]
    if (value !== undefined && env[key] === undefined) env[key] = value
  }
  // The child runs process.execPath: under Electron that is the GUI binary, so
  // select Node mode explicitly; the sanitized allow list drops the selector
  // the parent process inherited.
  if (process.versions.electron !== undefined) env.ELECTRON_RUN_AS_NODE = '1'
  env.HOME = sandboxHome
  env.USERPROFILE = sandboxHome
  env.TEMP = sandboxRoot
  env.TMP = sandboxRoot
  env.DELTA_HOME = sandboxHome
  env.DSH_HOME = sandboxHome
  env.DSH_AGENTS_HOME = join(sandboxHome, '.agents')
  return env
}

function childBootstrapCode(moduleUrl: string): string {
  return [
    `import(${JSON.stringify(moduleUrl)}).then((module) => {`,
    '  if (typeof module.runPluginHostChild !== "function") throw new Error("isolated plugin host entry is unavailable");',
    '  return module.runPluginHostChild();',
    '}).catch((error) => {',
    '  const payload = { name: error?.name ?? "Error", message: String(error?.message ?? error), stack: error?.stack };',
    '  if (typeof process.send === "function") { try { process.send({ rpc: "fatal", error: payload }); } catch {} }',
    '  process.stderr.write(`plugin-host-child fatal: ${payload.stack ?? payload.message}\\n`);',
    '  process.exitCode = 1;',
    '});',
  ].join('\n')
}

class IsolatedPluginHost {
  private readonly hostCtx: Context
  private readonly peer: RpcPeer
  private readonly child: ChildProcess
  private readonly sandboxRoot: string
  private readonly exitPromise: Promise<void>
  private readonly readDiagnostics: () => string
  private readonly cleanups: Array<() => unknown> = []
  private readonly provided = new Map<string, () => unknown>()
  private readonly subscriptions = new Map<string, () => unknown>()
  private disposed = false
  private disposal: Promise<void> | undefined
  private exited = false

  constructor(
    hostCtx: Context,
    child: ChildProcess,
    peer: RpcPeer,
    sandboxRoot: string,
    exitPromise: Promise<void>,
    readDiagnostics: () => string,
  ) {
    this.hostCtx = hostCtx
    this.child = child
    this.peer = peer
    this.sandboxRoot = sandboxRoot
    this.exitPromise = exitPromise
    this.readDiagnostics = readDiagnostics
    this.child.once('exit', () => {
      this.exited = true
    })
    this.installHandlers()
  }

  get diagnostics(): string {
    return this.readDiagnostics()
  }

  private installHandlers(): void {
    this.peer.beforeInvoke = () => {
      if (this.disposed) return
      this.peer.notify('snapshot', buildHostSnapshot(this.hostCtx))
    }
    this.peer.registerHandler('callService', async (raw) => {
      return await this.callService(raw as ServiceCallPayload)
    })
    this.peer.registerHandler('provide', (raw) => {
      const payload = raw as ProvidePayload
      const name = payload.name
      if (typeof name !== 'string' || name.length === 0) throw new Error('plugin host service name must be non-empty')
      const dispose = this.hostCtx.provide(name, payload.value)
      this.provided.set(name, dispose)
      return { name }
    })
    this.peer.registerHandler('unprovide', (raw) => {
      const payload = raw as { name?: unknown }
      if (typeof payload.name !== 'string') return { ok: false }
      const dispose = this.provided.get(payload.name)
      if (dispose !== undefined) {
        this.provided.delete(payload.name)
        try {
          dispose()
        } catch (error) {
          void error
        }
      }
      return { ok: true }
    })
    this.peer.registerHandler('subscribe', (raw) => {
      const payload = raw as SubscriptionPayload
      const { event, listenerId } = payload
      if (typeof event !== 'string' || typeof listenerId !== 'string') throw new Error('plugin host subscription requires event and listener id')
      const listener = (...args: unknown[]): void => {
        if (this.disposed) return
        this.peer.notify('event', { listenerId, args })
      }
      const register: unknown = Reflect.get(this.hostCtx, payload.once === true ? 'once' : 'on')
      if (typeof register !== 'function') throw new Error('plugin host event registration is unavailable')
      const dispose: unknown = Reflect.apply(register, this.hostCtx, [event, listener])
      const cleanup: () => unknown = () => {
        if (typeof dispose === 'function') Reflect.apply(dispose, undefined, [])
        return undefined
      }
      this.subscriptions.set(listenerId, cleanup)
      return { ok: true }
    })
    this.peer.registerHandler('unsubscribe', (raw) => {
      const payload = raw as { listenerId?: unknown }
      if (typeof payload.listenerId !== 'string') return { ok: false }
      const dispose = this.subscriptions.get(payload.listenerId)
      if (dispose !== undefined) {
        this.subscriptions.delete(payload.listenerId)
        try {
          dispose()
        } catch (error) {
          void error
        }
      }
      return { ok: true }
    })
    this.peer.registerHandler('emit', (raw) => {
      const payload = raw as { event?: unknown; args?: unknown }
      if (typeof payload.event !== 'string' || !Array.isArray(payload.args)) return { ok: false }
      const emit: unknown = Reflect.get(this.hostCtx, 'emit')
      if (typeof emit !== 'function') return { ok: false }
      const args = payload.args as unknown[]
      Reflect.apply(emit, this.hostCtx, [payload.event, ...args])
      return { ok: true }
    })
    this.peer.registerHandler('setService', (raw) => {
      const payload = raw as { name?: unknown; value?: unknown }
      if (typeof payload.name !== 'string') return { ok: false }
      this.hostCtx.set(payload.name, payload.value)
      return { ok: true }
    })
    this.peer.registerHandler('checkServices', (raw) => {
      const payload = raw as { names?: unknown }
      const names = Array.isArray(payload.names) ? payload.names.filter((name): name is string => typeof name === 'string') : []
      const available = names.filter(name => this.serviceAvailable(name))
      return { available, snapshot: buildHostSnapshot(this.hostCtx) }
    })
    this.peer.registerHandler('waitServices', async (raw) => {
      const payload = raw as WaitServicesPayload
      const names = Array.isArray(payload.names) ? payload.names.filter((name): name is string => typeof name === 'string') : []
      const timeoutMs = typeof payload.timeoutMs === 'number' && payload.timeoutMs > 0 ? payload.timeoutMs : 30_000
      const deadline = Date.now() + timeoutMs
      while (true) {
        if (names.every(name => this.serviceAvailable(name))) {
          return { snapshot: buildHostSnapshot(this.hostCtx) }
        }
        if (this.disposed) throw new Error('isolated plugin host was disposed while waiting for services')
        if (Date.now() >= deadline) {
          const missing = names.filter(name => !this.serviceAvailable(name))
          throw new Error(`isolated plugin waited for unavailable services: ${missing.join(', ')}`)
        }
        await delay(15)
      }
    })
  }

  private serviceAvailable(name: string): boolean {
    try {
      return this.hostCtx.get(name) !== undefined
    } catch (error) {
      void error
      return false
    }
  }

  private async callService(payload: ServiceCallPayload): Promise<unknown> {
    const serviceName = payload.service
    const methodName = payload.method
    if (typeof serviceName !== 'string' || typeof methodName !== 'string') {
      throw new Error('plugin host service call requires service and method names')
    }
    const service = this.hostCtx.get(serviceName) as Record<string, unknown> | undefined
    if (service === undefined) {
      throw new Error(`isolated plugin requested unavailable service "${serviceName}"`)
    }
    const method = Reflect.get(service, methodName)
    if (typeof method !== 'function') {
      throw new Error(`service "${serviceName}" has no method "${methodName}"`)
    }
    const args = Array.isArray(payload.args) ? payload.args : []
    const result: unknown = await Reflect.apply(method as (...args: unknown[]) => unknown, service, args)
    if (typeof result === 'function' && /^(register|provide|section|context|on|once|effect|watch|subscribe|mount|use)/u.test(methodName)) {
      const disposer = result as () => unknown
      this.cleanups.push(disposer)
    }
    return result
  }

  async dispose(): Promise<void> {
    if (this.disposal !== undefined) {
      await this.disposal
      return
    }
    this.disposed = true
    this.disposal = (async () => {
      try {
        await Promise.race([
          this.peer.request('shutdown', {}),
          delay(2_000).then(() => {
            throw new Error('isolated plugin host shutdown timed out')
          }),
        ])
      } catch (error) {
        void error
      }
      try {
        this.child.disconnect()
      } catch (error) {
        void error
      }
      await Promise.race([this.exitPromise, delay(2_000)])
      if (!this.exited) {
        try {
          this.child.kill('SIGKILL')
        } catch (error) {
          void error
        }
        await Promise.race([this.exitPromise, delay(1_000)])
      }
      this.peer.close(new Error('isolated plugin host disposed'))
      for (const dispose of [...this.cleanups].reverse()) {
        try {
          await dispose()
        } catch (error) {
          void error
        }
      }
      this.cleanups.length = 0
      this.provided.clear()
      this.subscriptions.clear()
      try {
        rmSync(this.sandboxRoot, { recursive: true, force: true })
      } catch (error) {
        void error
      }
    })()
    await this.disposal
  }
}

async function startIsolatedPluginHost(hostCtx: Context, entry: Entry, config: unknown): Promise<void> {
  const runtime = hostCtx.get('pluginPackages') as { resolution?: RuntimeResolution } | undefined
  const resolution = runtime?.resolution
  if (resolution === undefined) {
    throw new Error(`isolated plugin "${entry.options.name}" requires profile runtime resolution`)
  }
  const profileDir = resolution.profileDir
    ?? (hostCtx.get('profileContext') as { dir?: unknown } | undefined)?.dir
  if (typeof profileDir !== 'string' || profileDir.length === 0) {
    throw new Error(`isolated plugin "${entry.options.name}" requires a profile directory`)
  }
  const modulePath = resolvePluginModulePath(entry.options.name, profileDir)
  const sandboxRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'delta-plugin-host-')))
  const sandboxHome = join(sandboxRoot, 'home')
  mkdirSync(sandboxHome, { recursive: true })
  const readRoots = collectReadRoots(profileDir, resolution, modulePath)
  const args = ['--permission']
  for (const root of [...new Set([...readRoots, sandboxRoot])]) args.push(`--allow-fs-read=${root}`)
  args.push(`--allow-fs-write=${sandboxRoot}`, '--max-old-space-size=256')
  args.push('--input-type=module', '-e', childBootstrapCode(import.meta.url))
  const child = spawn(process.execPath, args, {
    cwd: sandboxHome,
    env: buildIsolatedEnvironment(sandboxRoot, sandboxHome),
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true,
  })
  let stderrTail = ''
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderrTail = `${stderrTail}${String(chunk)}`.slice(-16_384)
  })
  let markExited: (() => void) | undefined
  const exitPromise = new Promise<void>((resolveExit) => {
    markExited = resolveExit
  })
  let spawnedResolve: (() => void) | undefined
  let spawnedReject: ((error: Error) => void) | undefined
  const spawned = new Promise<void>((resolveSpawn, rejectSpawn) => {
    spawnedResolve = resolveSpawn
    spawnedReject = rejectSpawn
  })
  child.once('spawn', () => spawnedResolve?.())
  child.once('error', (error) => {
    spawnedReject?.(error)
    markExited?.()
  })
  child.once('exit', () => {
    markExited?.()
  })
  const peer = new RpcPeer({
    send(message) {
      if (!child.connected) throw new Error('isolated plugin host IPC channel is closed')
      child.send(message as Serializable)
    },
    onMessage(listener) {
      child.on('message', listener)
    },
    onClose(listener) {
      child.once('exit', () => {
        listener(new Error('isolated plugin host exited'))
      })
      child.once('error', (error) => {
        listener(error)
      })
    },
  })
  child.on('message', (message: unknown) => {
    const record = message as { rpc?: unknown; error?: { message?: unknown; stack?: unknown } } | null
    if (record !== null && typeof record === 'object' && record.rpc === 'fatal') {
      const detail = errorText(record.error?.stack, errorText(record.error?.message, 'isolated plugin host fatal error'))
      stderrTail = `${stderrTail}\n${detail}`.slice(-16_384)
    }
  })
  const host = new IsolatedPluginHost(hostCtx, child, peer, sandboxRoot, exitPromise, () => stderrTail)
  hostCtx.effect(() => () => host.dispose(), 'isolated plugin host process')
  try {
    await spawned
    const initPayload: IsolatedPluginInitPayload = {
      specifier: entry.options.name,
      modulePath,
      config: safePlain(config),
      resolution: {
        profilesDir: resolution.profilesDir,
        profileDir: resolution.profileDir,
        localPackageNames: [...resolution.localPackageNames],
        entries: resolution.entries.map(item => ({ ...item })),
        linkedRoots: resolution.linkedRoots.map(item => ({ ...item })),
      },
      snapshot: buildHostSnapshot(hostCtx),
    }
    await peer.request('init', initPayload)
  } catch (error) {
    await host.dispose()
    const detail = host.diagnostics.trim()
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`isolated plugin "${entry.options.name}" failed to start: ${message}${detail.length > 0 ? `\n${detail}` : ''}`, { cause: error })
  }
}

/**
 * Install the Loader entry import hook that routes profile-local plugin
 * packages through isolated child processes while installation packages stay
 * in the trusted Host runtime.
 * @param hostCtx - booted Host root context carrying ProfilePackages.
 */
export function installIsolatedPluginHost(hostCtx: Context): void {
  const loader = hostCtx.get('loader') as { importEntry?: (entry: Entry, next: () => Promise<unknown>) => Promise<unknown> } | undefined
  if (loader === undefined) return
  loader.importEntry = async (entry, next) => {
    if (!isProfilePluginSpecifier(hostCtx, entry.options.name)) return await next()
    return {
      name: entry.options.name,
      apply: (pluginCtx: Context, config: unknown) => startIsolatedPluginHost(pluginCtx, entry, config),
    }
  }
}
