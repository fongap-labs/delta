import { CONTRACT_VERSION, invokeProductMethod } from '../../delta-core/src/index.mjs'
import type { ProductCore } from '../../delta-core/src/index.mjs'
import type { ProductEvent } from '../../delta-core/src/events.mjs'

type ProductParams = NonNullable<Parameters<typeof invokeProductMethod>[2]>
type EventListener = (event: ProductEvent) => void
type SerializedError = { name?: string; message?: string; status?: unknown; capability?: unknown }
type WireParams = ProductParams & { subscriptionId?: string; channel?: string }
type Message = { id?: number; method?: string; params?: WireParams; notification?: string; subscriptionId?: string; event?: ProductEvent; result?: unknown; error?: SerializedError }
export interface ProductChannel {
  onMessage(listener: (message: Message) => void): unknown
  post(message: Message): void
}
type PendingRequest = { resolve: (value: unknown) => void; reject: (reason: unknown) => void; timer: ReturnType<typeof setTimeout> }


const PRODUCT_METHODS = [
  'listSessions',
  'getSession',
  'historyPage',
  'createSession',
  'resumeSession',
  'submitPrompt',
  'queuePrompt',
  'cancel',
  'resolveApproval',
  'revokeGrant',
  'getConfigOptions',
  'setConfigOption',
  'getCapabilities',
]

export function serializeError(error: unknown): SerializedError {
  const details = error && typeof error === 'object' ? error as SerializedError : undefined
  return {
    name: details?.name ?? 'Error',
    message: details?.message ?? 'Product request failed',
    status: details?.status,
    capability: details?.capability,
  }
}

function reviveError(serialized: SerializedError) {
  const error: Error & { status?: unknown; capability?: unknown } = new Error(serialized?.message ?? 'Product request failed')
  error.name = serialized?.name ?? 'Error'
  if (serialized?.status) error.status = serialized.status
  if (serialized?.capability) error.capability = serialized.capability
  return error
}

export function createInProcessProductClient(core: ProductCore) {
  const client = {
    contractVersion: CONTRACT_VERSION,
    getHost: () => core.host,
    subscribe: (sessionId: string, afterSeq: number, listener: EventListener) => core.subscribe(sessionId, afterSeq, listener),
    listSessions: (...args: Parameters<ProductCore['listSessions']>) => core.listSessions(...args),
    getSession: (...args: Parameters<ProductCore['getSession']>) => core.getSession(...args),
    historyPage: (...args: Parameters<ProductCore['historyPage']>) => core.historyPage(...args),
    createSession: (...args: Parameters<ProductCore['createSession']>) => core.createSession(...args),
    resumeSession: (...args: Parameters<ProductCore['resumeSession']>) => core.resumeSession(...args),
    submitPrompt: (...args: Parameters<ProductCore['submitPrompt']>) => core.submitPrompt(...args),
    queuePrompt: (...args: Parameters<ProductCore['queuePrompt']>) => core.queuePrompt(...args),
    cancel: (...args: Parameters<ProductCore['cancel']>) => core.cancel(...args),
    resolveApproval: (...args: Parameters<ProductCore['resolveApproval']>) => core.resolveApproval(...args),
    revokeGrant: (...args: Parameters<ProductCore['revokeGrant']>) => core.revokeGrant(...args),
    getConfigOptions: (...args: Parameters<ProductCore['getConfigOptions']>) => core.getConfigOptions(...args),
    setConfigOption: (...args: Parameters<ProductCore['setConfigOption']>) => core.setConfigOption(...args),
    getCapabilities: (...args: Parameters<ProductCore['getCapabilities']>) => core.getCapabilities(...args),
  }
  return Object.freeze(client)
}

/**
 * Attach a logical product API to any bidirectional message channel.
 * Desktop IPC and Docker HTTP+SSE can supply their own channel implementation.
 */
export function attachChannelProductHost(core: ProductCore, channel: ProductChannel) {
  const subscriptions = new Map<string | undefined, { unsubscribe: () => unknown }>()
  channel.onMessage(message => {
    if (!message || typeof message !== 'object') return
    const { id, method, params = {} } = message
    if (method === 'unsubscribe') {
      const entry = subscriptions.get(params.subscriptionId)
      entry?.unsubscribe()
      subscriptions.delete(params.subscriptionId)
      if (id !== undefined) channel.post({ id, result: true })
      return
    }
    if (method === 'subscribe') {
      const subscriptionId = params.subscriptionId
      const entry: { unsubscribe: () => unknown } = { unsubscribe: () => {} }
      subscriptions.set(subscriptionId, entry)
      try {
        entry.unsubscribe = core.subscribe(params.sessionId!, params.afterSeq!, event => {
          if (subscriptions.has(subscriptionId)) {
            channel.post({ notification: 'product.event', subscriptionId, event })
          }
        })
        if (id !== undefined) channel.post({ id, result: true })
      } catch (error) {
        subscriptions.delete(subscriptionId)
        if (id !== undefined) channel.post({ id, error: serializeError(error) })
      }
      return
    }
    if (!PRODUCT_METHODS.includes(method ?? '')) {
      if (id !== undefined) channel.post({ id, error: serializeError(new Error(`Unknown product method: ${method}`)) })
      return
    }
    Promise.resolve().then<unknown>(() => invokeProductMethod(core, method!, params))
      .then(result => { if (id !== undefined) channel.post({ id, result }) })
      .catch(error => { if (id !== undefined) channel.post({ id, error: serializeError(error) }) })
  })
  return () => {
    for (const entry of subscriptions.values()) entry.unsubscribe()
    subscriptions.clear()
  }
}

export function createChannelProductClient(channel: ProductChannel, { requestTimeoutMs = 10_000 } = {}) {
  const pending = new Map<number | undefined, PendingRequest>()
  const listeners = new Map<string | undefined, EventListener>()
  let nextId = 0
  let nextSubscription = 0

  channel.onMessage(message => {
    if (!message || typeof message !== 'object') return
    if (message.notification === 'product.event') {
      if (message.event !== undefined) listeners.get(message.subscriptionId)?.(message.event)
      return
    }
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    clearTimeout(waiter.timer)
    if (message.error) waiter.reject(reviveError(message.error))
    else waiter.resolve(message.result)
  })

  function request(method: string, params: WireParams = {}) {
    const id = ++nextId
    return new Promise<unknown>((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectRequest(new Error(`Product request timed out: ${method}`))
      }, requestTimeoutMs)
      pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer })
      channel.post({ id, method, params })
    })
  }

  const client = {
    contractVersion: CONTRACT_VERSION,
    subscribe: async (sessionId: string, afterSeq: number, listener: EventListener) => {
      const subscriptionId = `sub:${++nextSubscription}`
      listeners.set(subscriptionId, listener)
      try {
        await request('subscribe', { subscriptionId, sessionId, afterSeq })
      } catch (error) {
        listeners.delete(subscriptionId)
        throw error
      }
      return () => {
        listeners.delete(subscriptionId)
        void request('unsubscribe', { subscriptionId }).catch(() => {})
      }
    },
    listSessions: (params?: WireParams) => request('listSessions', params),
    getSession: (params?: WireParams) => request('getSession', params),
    historyPage: (params?: WireParams) => request('historyPage', params),
    createSession: (params?: WireParams) => request('createSession', params),
    resumeSession: (params?: WireParams) => request('resumeSession', params),
    submitPrompt: (params?: WireParams) => request('submitPrompt', params),
    queuePrompt: (params?: WireParams) => request('queuePrompt', params),
    cancel: (params?: WireParams) => request('cancel', params),
    resolveApproval: (params?: WireParams) => request('resolveApproval', params),
    revokeGrant: (params?: WireParams) => request('revokeGrant', params),
    getConfigOptions: (params?: WireParams) => request('getConfigOptions', params),
    setConfigOption: (params?: WireParams) => request('setConfigOption', params),
    getCapabilities: (params?: WireParams) => request('getCapabilities', params),
  }
  return Object.freeze(client)
}

export function createMemoryChannelPair(): [ProductChannel, ProductChannel] {
  const leftListeners = new Set<(message: Message) => void>()
  const rightListeners = new Set<(message: Message) => void>()
  return [
    {
      onMessage: listener => { leftListeners.add(listener); return () => leftListeners.delete(listener) },
      post: message => { for (const listener of rightListeners) listener(message) },
    },
    {
      onMessage: listener => { rightListeners.add(listener); return () => rightListeners.delete(listener) },
      post: message => { for (const listener of leftListeners) listener(message) },
    },
  ]
}
