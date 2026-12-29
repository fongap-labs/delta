import { CONTRACT_VERSION, invokeProductMethod } from '../../delta-core/src/index.mjs'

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

function serializeError(error) {
  return {
    name: error?.name ?? 'Error',
    message: error?.message ?? 'Product request failed',
    status: error?.status,
    capability: error?.capability,
  }
}

function reviveError(serialized) {
  const error = new Error(serialized?.message ?? 'Product request failed')
  error.name = serialized?.name ?? 'Error'
  if (serialized?.status) error.status = serialized.status
  if (serialized?.capability) error.capability = serialized.capability
  return error
}

export function createInProcessProductClient(core) {
  const client = {
    contractVersion: CONTRACT_VERSION,
    getHost: () => core.host,
    subscribe: (sessionId, afterSeq, listener) => core.subscribe(sessionId, afterSeq, listener),
  }
  for (const method of PRODUCT_METHODS) {
    client[method] = (...args) => core[method](...args)
  }
  return Object.freeze(client)
}

/**
 * Attach a logical product API to any bidirectional message channel.
 * Desktop IPC and Docker HTTP+SSE can supply their own channel implementation.
 */
export function attachChannelProductHost(core, channel) {
  const subscriptions = new Map()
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
      const entry = { unsubscribe: () => {} }
      subscriptions.set(subscriptionId, entry)
      try {
        entry.unsubscribe = core.subscribe(params.sessionId, params.afterSeq, event => {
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
    if (!PRODUCT_METHODS.includes(method)) {
      if (id !== undefined) channel.post({ id, error: serializeError(new Error(`Unknown product method: ${method}`)) })
      return
    }
    Promise.resolve().then(() => invokeProductMethod(core, method, params))
      .then(result => { if (id !== undefined) channel.post({ id, result }) })
      .catch(error => { if (id !== undefined) channel.post({ id, error: serializeError(error) }) })
  })
  return () => {
    for (const entry of subscriptions.values()) entry.unsubscribe()
    subscriptions.clear()
  }
}

export function createChannelProductClient(channel, { requestTimeoutMs = 10_000 } = {}) {
  const pending = new Map()
  const listeners = new Map()
  let nextId = 0
  let nextSubscription = 0

  channel.onMessage(message => {
    if (!message || typeof message !== 'object') return
    if (message.notification === 'product.event') {
      listeners.get(message.subscriptionId)?.(message.event)
      return
    }
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    clearTimeout(waiter.timer)
    if (message.error) waiter.reject(reviveError(message.error))
    else waiter.resolve(message.result)
  })

  function request(method, params = {}) {
    const id = ++nextId
    return new Promise((resolveRequest, rejectRequest) => {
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
    subscribe: async (sessionId, afterSeq, listener) => {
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
  }
  for (const method of PRODUCT_METHODS) {
    client[method] = params => request(method, params)
  }
  return Object.freeze(client)
}

export function createMemoryChannelPair() {
  const leftListeners = new Set()
  const rightListeners = new Set()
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
