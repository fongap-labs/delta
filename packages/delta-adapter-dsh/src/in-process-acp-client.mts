import { ReadableStream } from 'node:stream/web'
import type { ReadableStreamDefaultController } from 'node:stream/web'
import type { AcpParams } from '../../delta-runtime/src/acp-client.mjs'

interface StreamWriter {
  readonly closed: Promise<void>
  readonly ready: Promise<void>
  write(chunk: unknown): Promise<void>
  close(): Promise<void>
  abort(reason?: unknown): Promise<void>
  releaseLock(): void
}
interface AcpStream {
  readable: ReadableStream<unknown>
  writable: { readonly locked: boolean; getWriter(): StreamWriter; close(): Promise<void>; abort(reason?: unknown): Promise<void> }
  close(error?: unknown): void
}
type MethodTable = {
  client: { session: { requestPermission: string; update: string } }
  agent: { initialize: string; session: { new: string; close: string; prompt: string; cancel: string } }
}
type Handler = (method: string, params: AcpParams | undefined) => unknown
type HandlerOptions = { onServerRequest?: Handler; onNotification?: Handler }
type SdkApp = {
  onRequest(method: string, handler: (event: { params?: AcpParams }) => unknown): SdkApp
  onNotification(method: string, handler: (event: { params?: AcpParams }) => unknown): SdkApp
  connect(stream: AcpStream): { agent: { request(method: string, params: AcpParams): Promise<unknown>; notify(method: string, params: AcpParams): unknown }; close(): void; closed: Promise<unknown> }
}
interface AcpSdk { client(info: { name: string }): SdkApp; methods: MethodTable }


const CLIENT_INFO = { name: 'delta-runtime', version: '0.1.0' }
const DEFAULT_STREAM_QUEUE_LIMIT = 64

export function createAcpStreamPair({ maxQueuedMessages = DEFAULT_STREAM_QUEUE_LIMIT }: { maxQueuedMessages?: number } = {}): [AcpStream, AcpStream] {
  if (!Number.isSafeInteger(maxQueuedMessages) || maxQueuedMessages < 1) {
    throw new RangeError('maxQueuedMessages must be a positive safe integer')
  }
  const clientToAgent = createDirection(maxQueuedMessages)
  const agentToClient = createDirection(maxQueuedMessages)
  const close = (error?: unknown) => {
    clientToAgent.close(error)
    agentToClient.close(error)
  }
  return [
    { readable: agentToClient.readable, writable: clientToAgent.writable, close },
    { readable: clientToAgent.readable, writable: agentToClient.writable, close },
  ]
}

function normalizeError(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason : new Error(reason === undefined ? fallback : String(reason))
}

function createDirection(maxQueuedMessages: number): AcpStream {
  const queue: unknown[] = []
  let readableController: ReadableStreamDefaultController<unknown>
  let readWaiter: PromiseWithResolvers<void> | undefined
  let spaceWaiter: PromiseWithResolvers<void> | undefined
  let readableClosed = false
  let gracefulRequested = false
  let forced = false
  let failure: Error | undefined
  let writeTail = Promise.resolve()
  let locked = false
  let activeWriter: { settleClosed(error?: Error): void } | undefined

  const wakeRead = () => {
    const waiter = readWaiter
    readWaiter = undefined
    waiter?.resolve()
  }

  const wakeSpace = () => {
    const waiter = spaceWaiter
    spaceWaiter = undefined
    waiter?.resolve()
  }

  const closeReadable = () => {
    if (readableClosed || forced) return
    readableClosed = true
    try { readableController.close() } catch {}
  }

  const forceClose = (error: unknown) => {
    if (forced || readableClosed) return
    forced = true
    failure = normalizeError(error, 'ACP stream closed')
    queue.length = 0
    wakeSpace()
    wakeRead()
    readableClosed = true
    try { readableController.error(failure) } catch {}
    activeWriter?.settleClosed(failure)
  }

  const requestGracefulClose = () => {
    if (forced || gracefulRequested) return
    gracefulRequested = true
    if (queue.length === 0) closeReadable()
    else wakeRead()
  }

  const readable = new ReadableStream<unknown>({
    start(controller) {
      readableController = controller
    },
    async pull(controller) {
      for (;;) {
        if (forced) return
        if (queue.length > 0) {
          controller.enqueue(queue.shift())
          wakeSpace()
          if (gracefulRequested && queue.length === 0) closeReadable()
          return
        }
        if (gracefulRequested) {
          closeReadable()
          return
        }
        const waiter = readWaiter ??= Promise.withResolvers<void>()
        await waiter.promise
        if (readWaiter === waiter) readWaiter = undefined
      }
    },
    cancel(reason) {
      forceClose(reason ?? new Error('ACP stream reader closed'))
    },
  }, { highWaterMark: 0 })

  const writable = Object.freeze({
    get locked() {
      return locked
    },
    getWriter() {
      if (locked) throw new TypeError('WritableStream is locked')
      locked = true
      let released = false
      let pending = 0
      let closedSettled = false
      let closedError: Error | undefined
      let closedDeferred: PromiseWithResolvers<void> | undefined
      const settleClosed = (error?: Error) => {
        if (closedSettled) return
        closedSettled = true
        closedError = error
        if (!closedDeferred) return
        if (error) closedDeferred.reject(error)
        else closedDeferred.resolve()
      }
      const writerRecord = { settleClosed }
      activeWriter = writerRecord
      if (forced) settleClosed(failure)
      else if (gracefulRequested) settleClosed()

      const assertUsable = () => {
        if (released) throw new TypeError('Writer has been released')
        if (forced) throw failure
        if (gracefulRequested) throw new Error('ACP stream is closed')
      }

      return {
        get closed() {
          if (!closedDeferred) {
            closedDeferred = Promise.withResolvers<void>()
            closedDeferred.promise.catch(() => {})
            if (closedSettled) {
              if (closedError) closedDeferred.reject(closedError)
              else closedDeferred.resolve()
            }
          }
          return closedDeferred.promise
        },
        get ready() {
          return Promise.resolve()
        },
        write(chunk: unknown) {
          try { assertUsable() } catch (error) { return Promise.reject(error) }
          pending += 1
          const step = writeTail.then(async () => {
            if (forced) throw failure
            if (gracefulRequested) throw new Error('ACP stream is closed')
            while (queue.length >= maxQueuedMessages && !forced && !gracefulRequested) {
              const waiter = spaceWaiter ??= Promise.withResolvers<void>()
              await waiter.promise
              if (spaceWaiter === waiter) spaceWaiter = undefined
            }
            if (forced) throw failure
            if (gracefulRequested) throw new Error('ACP stream is closed')
            queue.push(chunk)
            wakeRead()
          })
          writeTail = step.then(() => undefined, () => undefined)
          return step.finally(() => { pending -= 1 })
        },
        close() {
          if (released) return Promise.reject(new TypeError('Writer has been released'))
          if (forced) return Promise.reject(failure)
          if (gracefulRequested) return Promise.resolve()
          pending += 1
          const step = writeTail.then(() => {
            if (forced) throw failure
            requestGracefulClose()
            settleClosed()
          })
          writeTail = step.then(() => undefined, () => undefined)
          return step.finally(() => { pending -= 1 })
        },
        abort(reason?: unknown) {
          if (released) return Promise.reject(new TypeError('Writer has been released'))
          forceClose(normalizeError(reason, 'ACP stream aborted'))
          return Promise.resolve()
        },
        releaseLock() {
          if (released) throw new TypeError('Writer has already been released')
          if (pending > 0) throw new TypeError('Writer has pending writes')
          settleClosed(new TypeError('Writer has been released'))
          released = true
          if (activeWriter === writerRecord) activeWriter = undefined
          locked = false
        },
      }
    },
    close() {
      if (locked) return Promise.reject(new TypeError('WritableStream is locked'))
      if (forced) return Promise.reject(failure)
      requestGracefulClose()
      return Promise.resolve()
    },
    abort(reason?: unknown) {
      forceClose(normalizeError(reason, 'ACP stream aborted'))
      return Promise.resolve()
    },
  })

  return {
    readable,
    writable,
    close(error?: unknown) {
      forceClose(normalizeError(error, 'ACP stream closed'))
    },
  }
}

export function createInProcessAcpClientFactory({ sdk, stream }: { sdk: AcpSdk; stream: AcpStream }) {
  if (typeof sdk?.client !== 'function' || !sdk.methods?.agent || !sdk.methods?.client) {
    throw new TypeError('An ACP SDK client module is required')
  }
  if (!(stream?.readable instanceof ReadableStream) || !stream?.writable) {
    throw new TypeError('An ACP client stream is required')
  }

  let connected = false
  return ({ onServerRequest, onNotification }: HandlerOptions = {}) => {
    if (connected) throw new Error('In-process ACP client stream is already connected')
    connected = true
    let notificationHandler = onNotification
    const methods = sdk.methods
    const app = sdk.client({ name: CLIENT_INFO.name })
      .onRequest(methods.client.session.requestPermission, ({ params }) =>
        onServerRequest?.(methods.client.session.requestPermission, params))
      .onNotification(methods.client.session.update, ({ params }) =>
        notificationHandler?.(methods.client.session.update, params))
    const connection = app.connect(stream)
    const agent = connection.agent
    let closeTask: Promise<{ code: null; signal: null }> | undefined

    return Object.freeze({
      initialize() {
        return agent.request(methods.agent.initialize, {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: CLIENT_INFO,
        })
      },
      request(method: string, params: AcpParams) {
        return agent.request(method, params)
      },
      newSession({ cwd, mcpServers = [], meta }: { cwd?: string; mcpServers?: unknown[]; meta?: unknown }) {
        const params: AcpParams = { cwd, mcpServers }
        if (meta && typeof meta === 'object' && Object.keys(meta).length > 0) params._meta = meta
        return agent.request(methods.agent.session.new, params)
      },
      closeSession(sessionId: string) {
        return agent.request(methods.agent.session.close, { sessionId })
      },
      prompt(sessionId: string, prompt: unknown) {
        const blocks = typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : prompt
        return agent.request(methods.agent.session.prompt, { sessionId, prompt: blocks })
      },
      cancel(sessionId: string) {
        return agent.notify(methods.agent.session.cancel, { sessionId })
      },
      setNotificationHandler(handler: Handler | undefined) {
        notificationHandler = handler
      },
      close() {
        return closeTask ??= (async () => {
          connection.close()
          stream.close?.()
          await connection.closed
          return { code: null, signal: null }
        })()
      },
    })
  }
}
