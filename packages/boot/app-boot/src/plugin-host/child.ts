/**
 * Child-side runtime for isolated profile plugin host processes. It runs the
 * plugin module under Node's permission model and exposes a narrow RPC facade
 * of the parent Cordis context and its services.
 */
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { exports as resolvePackageExports } from 'resolve.exports'
import type { RuntimeResolution } from '../profile.ts'
import { RpcPeer } from './rpc.ts'

interface ChildRuntimeResolution {
  dispose(): void
}

type Callable = (...args: unknown[]) => unknown
type Disposer = () => unknown

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function asCallable(value: unknown): Callable {
  if (typeof value !== 'function') throw new TypeError('expected a callable plugin hook')
  return (...args: unknown[]): unknown => Reflect.apply(value, undefined, args)
}

function asDisposer(value: unknown): Disposer {
  if (typeof value !== 'function') throw new TypeError('expected a callable plugin disposer')
  return (): unknown => Reflect.apply(value, undefined, [])
}

function barePackageNameFromSpecifier(specifier: string): string | undefined {
  if (specifier.length === 0 || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('\\')) return undefined
  if (specifier.startsWith('#') || specifier.includes(':') || specifier.startsWith('node:')) return undefined
  const first = specifier.indexOf('/')
  if (specifier.startsWith('@')) {
    if (first < 0) return undefined
    const second = specifier.indexOf('/', first + 1)
    return second < 0 ? specifier : specifier.slice(0, second)
  }
  return first < 0 ? specifier : specifier.slice(0, first)
}

function installChildResolution(resolution: RuntimeResolution | undefined): ChildRuntimeResolution | undefined {
  if (resolution === undefined) return undefined
  const entries = new Map(resolution.entries.map(entry => [entry.name, entry]))
  const manifests = new Map<string, Record<string, unknown>>()
  const resolveBare = (specifier: string, packageName: string, packageDir: string, isRequire: boolean): string | undefined => {
    let manifest = manifests.get(packageName)
    if (manifest === undefined) {
      const manifestPath = join(packageDir, 'package.json')
      if (!existsSync(manifestPath)) return undefined
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      manifests.set(packageName, manifest)
    }
    const subpath = specifier === packageName ? '.' : `./${specifier.slice(packageName.length + 1)}`
    if (manifest.exports !== undefined && manifest.exports !== null) {
      const targets = resolvePackageExports(manifest, subpath, { require: isRequire, conditions: ['node'] })
      if (targets !== undefined && targets.length > 0) {
        const target = targets[0]
        if (typeof target === 'string') return resolve(packageDir, target)
      }
      return undefined
    }
    if (subpath !== '.') return resolve(packageDir, subpath)
    const entry = typeof manifest.main === 'string'
      ? manifest.main
      : typeof manifest.module === 'string' ? manifest.module : 'index.js'
    return resolve(packageDir, entry)
  }
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const packageName = barePackageNameFromSpecifier(specifier)
      if (packageName !== undefined) {
        const entry = entries.get(packageName)
        if (entry !== undefined) {
          const isRequire = context.conditions.includes('require')
          const target = resolveBare(specifier, packageName, entry.packageDir, isRequire)
          if (target !== undefined) {
            return { url: pathToFileURL(target).href, shortCircuit: true }
          }
        }
      }
      return nextResolve(specifier, context)
    },
  })
  return {
    dispose() {
      hooks.deregister()
    },
  }
}

interface LoaderEntrySnapshot {
  id: string
  options: unknown
  moduleNamespace: unknown
  fiber: unknown
}

/** Snapshot of host-side state forwarded to the isolated child at init. */
interface HostSnapshot {
  profileContext: unknown
  loaderEntries: LoaderEntrySnapshot[]
  pluginManagerExemptions: unknown
  services: string[]
}

/** Mutable bookkeeping for one running plugin host child. */
interface PluginHostState {
  snapshot: HostSnapshot
  services: Set<string>
  cleanups: Disposer[]
  pending: Promise<unknown>[]
  initialized: boolean
  disposed: boolean
  listeners: Map<string, Callable>
  nextListener: number
  disposal: Promise<void> | undefined
}

interface ChildInitPayload {
  snapshot?: Partial<HostSnapshot>
  resolution?: RuntimeResolution
  modulePath?: unknown
  config?: unknown
  specifier?: unknown
}

function emptySnapshot(): HostSnapshot {
  return { profileContext: undefined, loaderEntries: [], pluginManagerExemptions: { exemptions: {} }, services: [] }
}

function applySnapshot(state: PluginHostState, snapshot: Partial<HostSnapshot> | undefined): void {
  if (snapshot === undefined) return
  state.snapshot = {
    profileContext: snapshot.profileContext ?? state.snapshot.profileContext,
    loaderEntries: Array.isArray(snapshot.loaderEntries) ? snapshot.loaderEntries : state.snapshot.loaderEntries,
    pluginManagerExemptions: snapshot.pluginManagerExemptions ?? state.snapshot.pluginManagerExemptions,
    services: Array.isArray(snapshot.services) ? snapshot.services : state.snapshot.services,
  }
  state.services = new Set(state.snapshot.services)
}

function unwrapExports(namespace: unknown): unknown {
  if (namespace === null || namespace === undefined) return namespace
  let value: unknown = isRecord(namespace) && namespace.default !== undefined ? namespace.default : namespace
  if (isRecord(value) && value.__esModule === true) {
    value = value.default !== undefined ? value.default : value
  }
  return value
}

function normalizeInject(inject: unknown): string[] {
  if (Array.isArray(inject)) return inject.filter((name): name is string => typeof name === 'string')
  if (isRecord(inject)) return Object.keys(inject)
  return []
}

function isConstructor(fn: unknown): boolean {
  if (typeof fn !== 'function') return false
  const prototype: unknown = (fn as { prototype?: unknown }).prototype
  if (prototype === undefined || prototype === null) return false
  const text = Function.prototype.toString.call(fn)
  return /^class\s/u.test(text)
}

function track(state: PluginHostState, promise: Promise<unknown>): Promise<unknown> {
  if (!state.initialized) {
    state.pending.push(promise)
    promise.catch((error: unknown) => {
      void error
    })
  }
  return promise
}

function validateConfig(plugin: Record<string, unknown> | undefined, config: unknown): unknown {
  const schema = plugin?.Config
  if (schema === undefined || schema === null) return config
  const standard = isRecord(schema) || typeof schema === 'function'
    ? (schema as { '~standard'?: unknown })['~standard']
    : undefined
  if (!isRecord(standard) || typeof standard.validate !== 'function') return config
  const result: unknown = Reflect.apply(standard.validate as Callable, standard, [config])
  if (result !== null && typeof result === 'object' && 'then' in result && typeof result.then === 'function') {
    throw new TypeError('async config validation is not supported')
  }
  if (isRecord(result) && result.issues !== undefined) {
    const issues = result.issues
    const messages = Array.isArray(issues)
      ? issues.map((issue: unknown) => {
        if (isRecord(issue) && typeof issue.message === 'string') return issue.message
        return JSON.stringify(issue)
      }).join('; ')
      : JSON.stringify(issues)
    throw new TypeError(`invalid config: ${messages}`)
  }
  if (isRecord(result) && 'value' in result) return result.value
  return config
}

const CORDIS_CONTEXT_BRAND = Symbol.for('cordis.is')

async function loadContextPrototype(): Promise<object> {
  const module = await import('@deepseek-ai/cordis') as { Context?: { prototype?: object } }
  const prototype = module.Context?.prototype
  if (prototype === undefined) {
    throw new Error('isolated plugin host could not resolve the Cordis Context prototype')
  }
  return prototype
}

function createPluginContext(
  peer: RpcPeer, state: PluginHostState, pluginName: string, contextPrototype: object,
): Record<string, unknown> {
  const serviceCache = new Map<string, Record<string, unknown>>()
  const logger = {
    debug: (): void => {},
    info: (): void => {},
    warn: (): void => {},
    error: (): void => {},
    fatal: (): void => {},
    trace: (): void => {},
  }

  const callService = (service: string, method: string, args: unknown[]): Promise<unknown> => (
    track(state, peer.request('callService', { service, method, args }))
  )

  const genericMethod = (service: string, method: string): Callable => (...args: unknown[]): Promise<unknown> => (
    callService(service, method, args)
  )

  const serviceProxy = (name: string): Record<string, unknown> => {
    const cached = serviceCache.get(name)
    if (cached !== undefined) return cached
    const proxy = new Proxy<Record<string, unknown>>({}, {
      get: (_target, prop) => {
        if (typeof prop !== 'string' || prop === 'then' || prop === 'toJSON' || prop === 'constructor') return undefined
        if (name === 'loader' && prop === 'entries') {
          return () => state.snapshot.loaderEntries.map(entry => ({
            id: entry.id,
            options: entry.options,
            moduleNamespace: entry.moduleNamespace,
            fiber: entry.fiber,
          }))
        }
        if (name === 'pluginManager' && prop === 'listVersionExemptions') {
          return () => state.snapshot.pluginManagerExemptions ?? { exemptions: {} }
        }
        if (name === 'tools' && prop === 'register') {
          return (definition: unknown) => {
            const registration = callService('tools', 'register', [definition])
            registration.catch((error: unknown) => {
              void error
            })
            return (): void => {}
          }
        }
        if (name === 'subagents' && prop === 'registerProvider') {
          return (provider: unknown) => {
            const registration = callService('subagents', 'registerProvider', [provider])
            registration.catch((error: unknown) => {
              void error
            })
            return (): void => {}
          }
        }
        return genericMethod(name, prop)
      },
      has: (_target, prop) => typeof prop === 'string' && prop !== 'then' && prop !== 'constructor',
    })
    serviceCache.set(name, proxy)
    return proxy
  }

  const subscribe = (event: string, listener: Callable, once = false): (() => void) => {
    const listenerId = `${pluginName}:${String(++state.nextListener)}`
    const wrapped: Callable = (...args: unknown[]): unknown => {
      if (once) unsubscribe()
      return listener(...args)
    }
    state.listeners.set(listenerId, wrapped)
    const registration = track(state, peer.request('subscribe', { event, listenerId, once }))
    registration.catch((error: unknown) => {
      void error
    })
    const unsubscribe = (): void => {
      if (!state.listeners.delete(listenerId)) return
      const request = peer.request('unsubscribe', { listenerId })
      request.catch((error: unknown) => {
        void error
      })
      if (!state.initialized) void track(state, request)
    }
    return unsubscribe
  }

  const provide = (name: string, value: unknown): (() => void) => {
    const provided = track(state, peer.request('provide', { name, value }))
    provided.catch((error: unknown) => {
      void error
    })
    return (): void => {
      const request = peer.request('unprovide', { name })
      request.catch((error: unknown) => {
        void error
      })
      if (!state.initialized) void track(state, request)
    }
  }

  const effect = (callback: () => unknown, _label?: string): Disposer => {
    const result = callback()
    let disposed = false
    const disposers: Disposer[] = []
    const add = (candidate: unknown): void => {
      if (typeof candidate === 'function') {
        const disposer = asDisposer(candidate)
        disposers.push(disposer)
        state.cleanups.push(disposer)
      } else if (isRecord(candidate) && Symbol.iterator in candidate) {
        for (const item of candidate as Iterable<unknown>) add(item)
      } else if (isRecord(candidate) && 'then' in candidate && typeof candidate.then === 'function') {
        void Promise.resolve(candidate).then(add)
      }
    }
    add(result)
    return (): void => {
      if (disposed) return
      disposed = true
      for (const disposer of disposers.reverse()) void disposer()
    }
  }

  const inject = (dependencies: unknown, callback: Callable): undefined => {
    const names = normalizeInject(dependencies)
    if (!names.every(name => state.services.has(name))) return undefined
    const result = callback(ctx)
    if (typeof result === 'function') state.cleanups.push(asDisposer(result))
    return undefined
  }

  const emit = (event: string, ...args: unknown[]): void => {
    const request = peer.request('emit', { event, args })
    request.catch((error: unknown) => {
      void error
    })
    if (!state.initialized) void track(state, request)
  }

  const core: Record<string, unknown> = {
    get(name: string) {
      if (name === 'profileContext') return state.snapshot.profileContext
      if (name === 'logger') return logger
      if (!state.services.has(name)) return undefined
      return serviceProxy(name)
    },
    set(name: string, value: unknown) {
      const request = peer.request('setService', { name, value })
      request.catch((error: unknown) => {
        void error
      })
      if (!state.initialized) void track(state, request)
      return true
    },
    provide,
    on(event: string, listener: Callable) {
      return subscribe(event, listener)
    },
    once(event: string, listener: Callable) {
      return subscribe(event, listener, true)
    },
    emit,
    effect,
    inject,
    plugin() {
      throw new Error('isolated plugin host does not support nested local ctx.plugin() calls')
    },
    logger,
    baseUrl: pathToFileURL(process.cwd()).href + '/',
    fiber: {
      state: 2,
      uid: 0,
      name: pluginName,
      effect,
    },
  }
  Object.setPrototypeOf(core, contextPrototype)
  const ctx: Record<string, unknown> = new Proxy(core, {
    get(target, prop, receiver) {
      if (prop === CORDIS_CONTEXT_BRAND) return true
      if (Object.hasOwn(target, prop)) {
        const value: unknown = Reflect.get(target, prop, receiver)
        return value
      }
      if (typeof prop === 'symbol') return undefined
      if (prop === 'then') return undefined
      if (prop === 'profileContext') return state.snapshot.profileContext
      if (prop === 'logger') return logger
      if (state.services.has(prop)) return serviceProxy(prop)
      return undefined
    },
    has(target, prop) {
      if (prop === CORDIS_CONTEXT_BRAND) return true
      if (Object.hasOwn(target, prop)) return true
      return typeof prop === 'string' && state.services.has(prop)
    },
  })
  return ctx
}

async function disposePluginState(state: PluginHostState): Promise<void> {
  if (state.disposal !== undefined) {
    await state.disposal
    return
  }
  state.disposal = (async () => {
    state.disposed = true
    for (const cleanup of [...state.cleanups].reverse()) {
      try {
        await cleanup()
      } catch (error) {
        // Teardown continues through later plugin effects.
        void error
      }
    }
    state.cleanups.length = 0
    state.listeners.clear()
  })()
  await state.disposal
}

function createChildPeer(): RpcPeer {
  return new RpcPeer({
    send(message) {
      if (typeof process.send !== 'function' || !process.connected) throw new Error('plugin host IPC channel is closed')
      process.send(message)
    },
    onMessage(listener) {
      process.on('message', listener)
    },
    onClose(listener) {
      process.on('disconnect', () => {
        listener(new Error('plugin host IPC channel disconnected'))
      })
    },
  })
}

/**
 * Run the isolated plugin host child protocol over the inherited Node IPC channel.
 */
export function runPluginHostChild(): Promise<void> {
  if (typeof process.send !== 'function') throw new Error('runPluginHostChild requires a Node IPC channel')
  const peer = createChildPeer()
  const state: PluginHostState = {
    snapshot: emptySnapshot(),
    services: new Set<string>(),
    cleanups: [],
    pending: [],
    initialized: false,
    disposed: false,
    listeners: new Map(),
    nextListener: 0,
    disposal: undefined,
  }
  let interception: ChildRuntimeResolution | undefined

  peer.registerNotifyHandler('snapshot', (raw) => {
    applySnapshot(state, raw as Partial<HostSnapshot>)
  })
  peer.registerNotifyHandler('event', (raw) => {
    const payload = raw as { listenerId?: unknown; args?: unknown }
    if (typeof payload.listenerId !== 'string' || !Array.isArray(payload.args)) return
    const listener = state.listeners.get(payload.listenerId)
    if (listener === undefined) return
    const args = payload.args as unknown[]
    try {
      const returned = listener(...args)
      void Promise.resolve(returned).catch((error: unknown) => {
        void error
      })
    } catch (error) {
      // Event listener failures stay inside the isolated plugin host.
      void error
    }
  })

  peer.registerHandler('init', async (raw) => {
    const payload = raw as ChildInitPayload
    applySnapshot(state, payload.snapshot)
    interception = installChildResolution(payload.resolution)
    if (typeof payload.modulePath !== 'string') throw new Error('isolated plugin module path is missing')
    const namespace: unknown = await import(pathToFileURL(payload.modulePath).href)
    const plugin = unwrapExports(namespace)
    const pluginRecord = typeof plugin === 'object' || typeof plugin === 'function'
      ? plugin as Record<string, unknown>
      : undefined
    const applyMethod = pluginRecord?.apply
    if (pluginRecord === undefined || (typeof plugin !== 'function' && typeof applyMethod !== 'function')) {
      throw new Error(`isolated plugin "${String(payload.specifier)}" exports no apply function`)
    }
    const injectNames = normalizeInject(pluginRecord.inject)
    if (injectNames.length > 0) {
      const waited = await peer.request<{ snapshot?: Partial<HostSnapshot> }>('waitServices', { names: injectNames, timeoutMs: 30_000 })
      if (waited.snapshot !== undefined) applySnapshot(state, waited.snapshot)
    }
    const effectiveConfig = validateConfig(pluginRecord, payload.config)
    const pluginName = typeof pluginRecord.name === 'string' ? pluginRecord.name : String(payload.specifier)
    const contextPrototype = await loadContextPrototype()
    const facade = createPluginContext(peer, state, pluginName, contextPrototype)
    let returned: unknown
    if (typeof plugin === 'function') {
      if (isConstructor(plugin)) returned = Reflect.construct(plugin, [facade, effectiveConfig])
      else returned = Reflect.apply(plugin, undefined, [facade, effectiveConfig])
    } else {
      const applyCallable = asCallable(applyMethod)
      returned = Reflect.apply(applyCallable, plugin, [facade, effectiveConfig])
    }
    returned = await Promise.resolve(returned)
    if (typeof returned === 'function') state.cleanups.push(asDisposer(returned))
    else if (isRecord(returned) && Symbol.iterator in returned) {
      for (const item of returned as Iterable<unknown>) {
        if (typeof item === 'function') state.cleanups.push(asDisposer(item))
      }
    }
    const pending = state.pending
    state.pending = []
    const settled = await Promise.allSettled(pending)
    const rejected = settled.find(result => result.status === 'rejected')
    if (rejected !== undefined) throw rejected.reason
    state.initialized = true
    return { name: pluginName, pid: process.pid, inject: injectNames }
  })

  peer.registerHandler('shutdown', async () => {
    await disposePluginState(state)
    interception?.dispose()
    interception = undefined
    return { ok: true }
  })

  return Promise.resolve()
}

// Re-exported only for focused unit tests of the child state machine.
export type { HostSnapshot, PluginHostState }
