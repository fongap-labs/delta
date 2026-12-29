import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { KernelAdapter } from '../../delta-core/src/index.mjs'
import { serializeError } from './product-transport.mjs'

type HeadlessOptions = { adapter: KernelAdapter; host?: Readonly<Record<string, unknown>>; input?: Readable; output?: Writable }
type RequestParams = NonNullable<Parameters<typeof invokeProductMethod>[2]> & { channel?: string }
type Request = { id?: unknown; method?: string; params?: RequestParams }

import { CONTRACT_VERSION, ProductCore, invokeProductMethod } from '../../delta-core/src/index.mjs'

const METHODS = new Set([
  'listSessions', 'getSession', 'historyPage', 'createSession', 'resumeSession',
  'submitPrompt', 'queuePrompt', 'cancel', 'resolveApproval', 'revokeGrant',
  'getConfigOptions', 'setConfigOption', 'getCapabilities', 'subscribe', 'unsubscribe',
])

/**
 * Headless JSON-lines adapter over the unified product API.
 * It loads no UI assets and never imports an execution engine directly.
 */
export async function startHeadlessProduct({ adapter, host = {}, input = process.stdin, output = process.stdout }: HeadlessOptions) {
  const core = new ProductCore({ adapter, host })
  await core.start()
  const subscriptions = new Map<string | undefined, () => unknown>()
  let nextSubscription = 0
  const write = (message: unknown) => output.write(`${JSON.stringify(message)}\n`)

  const lines = createInterface({ input, crlfDelay: Infinity })
  const pending = new Set<Promise<void>>()
  lines.on('line', line => {
    if (!line.trim()) return
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      write({ id: null, error: { message: 'Invalid JSON request' } })
      return
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      write({ id: null, error: { message: 'Invalid product request' } })
      return
    }
    const { id, method, params = {} } = message as Request
    const task = (async () => {
      try {
        if (!METHODS.has(method ?? '')) throw new Error(`Unsupported product method: ${method}`)
        if (method === 'subscribe') {
          const channel = `sub:${++nextSubscription}`
          const unsubscribe = core.subscribe(params.sessionId!, params.afterSeq!, event => {
            write({ notification: 'product.event', channel, event })
          })
          subscriptions.set(channel, unsubscribe)
          write({ id, result: { channel } })
          return
        }
        if (method === 'unsubscribe') {
          subscriptions.get(params.channel)?.()
          subscriptions.delete(params.channel)
          write({ id, result: true })
          return
        }
        write({ id, result: await invokeProductMethod(core, method!, params) })
      } catch (error) {
        const { name, message, status } = serializeError(error)
        write({ id, error: { name, message, status } })
      }
    })()
    pending.add(task)
    void task.finally(() => pending.delete(task))
  })

  let stopping: Promise<unknown> | undefined
  function stop() {
    return stopping ??= Promise.resolve().then(async () => {
      lines.close()
      for (const unsubscribe of subscriptions.values()) unsubscribe()
      subscriptions.clear()
      return core.stop()
    })
  }
  const closed = new Promise<unknown>((resolve, reject) => {
    lines.once('close', () => {
      // EOF removes the only approval responder. Cancel before draining pending prompts.
      void stop().then(async exit => {
        await Promise.allSettled([...pending])
        return exit
      }).then(resolve, reject)
    })
  })
  return {
    core,
    contractVersion: CONTRACT_VERSION,
    closed,
    stop,
  }
}
