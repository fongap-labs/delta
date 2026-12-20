/**
 * JSON-safe value and request bridge between the Host process and isolated
 * plugin host processes. Functions, promises, and class instances cross the
 * process boundary as handles; primitives and plain data are copied.
 */

export interface RpcErrorPayload {
  name: string
  message: string
  stack?: string
  code?: string
}

/** JSON-safe wire form of one bridged value or handle reference. */
export type EncodedValue =
  | { t: 'undefined' }
  | { t: 'prim'; v: string | number | boolean | null }
  | { t: 'number'; v: 'nan' | 'inf' | '-inf' | '-0' }
  | { t: 'date'; v: string }
  | { t: 'binary'; kind: string; v: string }
  | { t: 'array'; items: EncodedValue[] }
  | { t: 'object'; entries: [string, EncodedValue][] }
  | { t: 'fn'; id: string }
  | { t: 'promise'; id: string }
  | { t: 'class'; id: string; props: [string, EncodedValue][]; methods: string[] }
  | { t: 'error'; name: string; message: string; stack?: string; code?: string }
  | { t: 'signal'; aborted: boolean }

/** Transport surface of one RPC connection. */
export interface RpcChannel {
  send(message: unknown): void
  onMessage(listener: (message: unknown) => void): void
  onClose?(listener: (error: Error) => void): void
}

type Callable = (...args: unknown[]) => unknown

/**
 * Serialize a thrown value into the structured RPC error payload.
 * @param error - thrown value, usually an Error instance
 * @returns the wire payload carrying name, message, stack, and code
 */
export function encodeRpcError(error: unknown): RpcErrorPayload {
  if (error instanceof Error) {
    const payload: RpcErrorPayload = { name: error.name, message: error.message }
    if (typeof error.stack === 'string') payload.stack = error.stack
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') payload.code = code
    return payload
  }
  return { name: 'Error', message: String(error) }
}

/**
 * Rebuild an Error from the structured RPC error payload.
 * @param payload - wire payload produced by encodeRpcError
 * @returns the reconstructed Error with stack and code restored
 */
export function decodeRpcError(payload: RpcErrorPayload): Error {
  const error = new Error(payload.message) as Error & { code?: string }
  error.name = payload.name
  if (payload.stack !== undefined) error.stack = payload.stack
  if (payload.code !== undefined) error.code = payload.code
  return error
}

function isContextLike(value: object): boolean {
  try {
    const record = value as Record<PropertyKey, unknown>
    return record[Symbol.for('cordis.is')] === true
      || (record['fiber'] !== undefined && typeof record['fiber'] === 'object')
  } catch (error) {
    void error
    return true
  }
}

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isAbortSignal(value: object): value is AbortSignal {
  return typeof (value as AbortSignal).aborted === 'boolean'
    && typeof (value as AbortSignal).addEventListener === 'function'
    && typeof (value as AbortSignal).removeEventListener === 'function'
}

const TYPED_ARRAY_CONSTRUCTORS: Record<string, new (buffer: ArrayBuffer) => unknown> = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
}

function isBinary(value: object): value is ArrayBuffer | ArrayBufferView {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value)
}

function encodeBinary(object: ArrayBuffer | ArrayBufferView): EncodedValue {
  const constructorName = object instanceof ArrayBuffer ? '' : object.constructor.name
  const kind = object instanceof ArrayBuffer
    ? 'ArrayBuffer'
    : Buffer.isBuffer(object)
      ? 'Buffer'
      : constructorName in TYPED_ARRAY_CONSTRUCTORS ? constructorName : 'Uint8Array'
  const bytes = object instanceof ArrayBuffer
    ? Buffer.from(object)
    : Buffer.from(object.buffer, object.byteOffset, object.byteLength)
  return { t: 'binary', kind, v: bytes.toString('base64') }
}

function decodeBinary(kind: string, value: string): unknown {
  const bytes = Buffer.from(value, 'base64')
  if (kind === 'Buffer') return bytes
  const copy = Uint8Array.from(bytes)
  if (kind === 'ArrayBuffer') return copy.buffer
  const Constructor = TYPED_ARRAY_CONSTRUCTORS[kind]
  return Constructor === undefined ? copy : new Constructor(copy.buffer)
}

function defineData(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

type HandleRecord =
  | { kind: 'function'; value: Callable }
  | { kind: 'promise'; value: Promise<unknown> }
  | { kind: 'object'; value: object }

/** Remote half of the value bridge: invokes handles owned by the peer process. */
export interface ValueBridgeRemote {
  invokeRemoteHandle(kind: 'function' | 'promise' | 'method', handleId: string, method: string | undefined, args: unknown[]): Promise<unknown>
}

/** Encodes local values into handle references and decodes peer references back. */
export class ValueBridge {
  private readonly handles = new Map<string, HandleRecord>()
  private nextHandle = 1
  private readonly remote: ValueBridgeRemote

  constructor(remote: ValueBridgeRemote) {
    this.remote = remote
  }

  private allocate(record: HandleRecord): string {
    const id = `h${String(this.nextHandle++)}`
    this.handles.set(id, record)
    return id
  }

  private encodeFunction(value: Callable, receiver: unknown): EncodedValue {
    const bound: Callable = receiver === undefined
      ? value
      : (...args: unknown[]): unknown => Reflect.apply(value, receiver, args)
    return { t: 'fn', id: this.allocate({ kind: 'function', value: bound }) }
  }

  /**
   * Encode one local value for transport.
   * @param value - value to encode
   * @returns the JSON-safe wire form
   */
  encode(value: unknown): EncodedValue {
    return this.encodeValue(value, new WeakSet<object>(), true)
  }

  private encodeValue(value: unknown, path: WeakSet<object>, allowClassProps: boolean): EncodedValue {
    if (value === undefined) return { t: 'undefined' }
    if (value === null) return { t: 'prim', v: null }
    if (typeof value === 'string' || typeof value === 'boolean') return { t: 'prim', v: value }
    if (typeof value === 'number') {
      if (Number.isNaN(value)) return { t: 'number', v: 'nan' }
      if (value === Infinity) return { t: 'number', v: 'inf' }
      if (value === -Infinity) return { t: 'number', v: '-inf' }
      if (Object.is(value, -0)) return { t: 'number', v: '-0' }
      return { t: 'prim', v: value }
    }
    if (typeof value === 'bigint') return { t: 'prim', v: value.toString() }
    if (typeof value === 'symbol') return { t: 'undefined' }
    if (typeof value === 'function') return this.encodeFunction(value as Callable, undefined)

    const object = value
    if (isBinary(object)) return encodeBinary(object)
    if (object instanceof Promise) {
      return { t: 'promise', id: this.allocate({ kind: 'promise', value: object }) }
    }
    if (isAbortSignal(object)) return { t: 'signal', aborted: object.aborted }
    if (object instanceof Error) {
      return { t: 'error', ...encodeRpcError(object) }
    }
    if (object instanceof Date) {
      return { t: 'date', v: Number.isNaN(object.getTime()) ? '' : object.toISOString() }
    }
    if (object instanceof RegExp) return { t: 'prim', v: object.toString() }

    if (path.has(object)) return { t: 'undefined' }
    path.add(object)
    try {
      if (Array.isArray(object)) {
        return { t: 'array', items: object.map(item => this.encodeValue(item, path, allowClassProps)) }
      }
      if (object instanceof Map) {
        return {
          t: 'object',
          entries: [...object.entries()].flatMap((entry): [string, EncodedValue][] => {
            if (typeof entry[0] !== 'string') return []
            return [[entry[0], this.encodeValue(entry[1], path, allowClassProps)]]
          }),
        }
      }
      if (object instanceof Set) {
        return { t: 'array', items: [...object].map(item => this.encodeValue(item, path, allowClassProps)) }
      }
      if (isPlainObject(object)) {
        return {
          t: 'object',
          entries: this.encodeOwnEntries(object, path, true, allowClassProps),
        }
      }
      const id = this.allocate({ kind: 'object', value: object })
      return {
        t: 'class',
        id,
        props: allowClassProps ? this.encodeOwnEntries(object, path, false, false) : [],
        methods: this.prototypeMethods(object),
      }
    } finally {
      path.delete(object)
    }
  }

  private encodeOwnEntries(
    object: object, path: WeakSet<object>, bindPlainFunctions: boolean, allowClassProps: boolean,
  ): [string, EncodedValue][] {
    const entries: [string, EncodedValue][] = []
    for (const key of Object.keys(object)) {
      const descriptor: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(object, key)
      if (descriptor === undefined || !('value' in descriptor)) continue
      const propertyValue: unknown = descriptor.value
      if (typeof propertyValue === 'object' && propertyValue !== null && isContextLike(propertyValue)) continue
      if (typeof propertyValue === 'function') {
        entries.push([key, this.encodeFunction(propertyValue as Callable, bindPlainFunctions ? object : undefined)])
        continue
      }
      entries.push([key, this.encodeValue(propertyValue, path, allowClassProps)])
    }
    return entries
  }

  private prototypeMethods(object: object): string[] {
    const methods = new Set<string>()
    let proto: unknown = Object.getPrototypeOf(object)
    while (proto !== null && proto !== Object.prototype) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (key === 'constructor' || key === 'then' || methods.has(key)) continue
        const descriptor: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(proto, key)
        if (descriptor !== undefined && typeof descriptor.value === 'function') methods.add(key)
      }
      proto = Object.getPrototypeOf(proto)
    }
    return [...methods]
  }

  /**
   * Decode one wire value into a local value or proxy handle.
   * @param encoded - wire form produced by the peer bridge
   * @returns the local value, proxy function, or class shim
   */
  decode(encoded: EncodedValue): unknown {
    switch (encoded.t) {
      case 'undefined': return undefined
      case 'prim': return encoded.v
      case 'number':
        if (encoded.v === 'nan') return Number.NaN
        if (encoded.v === 'inf') return Infinity
        if (encoded.v === '-inf') return -Infinity
        return -0
      case 'date': return encoded.v === '' ? new Date(Number.NaN) : new Date(encoded.v)
      case 'binary': return decodeBinary(encoded.kind, encoded.v)
      case 'array': return encoded.items.map(item => this.decode(item))
      case 'object': {
        const result: Record<string, unknown> = {}
        for (const [key, value] of encoded.entries) defineData(result, key, this.decode(value))
        return result
      }
      case 'fn': {
        const id = encoded.id
        return (...args: unknown[]) => Promise.resolve(this.remote.invokeRemoteHandle('function', id, undefined, args))
      }
      case 'promise': {
        const id = encoded.id
        return new Promise((resolve, reject) => {
          this.remote.invokeRemoteHandle('promise', id, undefined, []).then(resolve, reject)
        })
      }
      case 'class': {
        const result: Record<string, unknown> = {}
        for (const [key, value] of encoded.props) defineData(result, key, this.decode(value))
        for (const method of encoded.methods) {
          if (Object.hasOwn(result, method)) continue
          const id = encoded.id
          defineData(result, method, (...args: unknown[]) => (
            Promise.resolve(this.remote.invokeRemoteHandle('method', id, method, args))
          ))
        }
        return result
      }
      case 'error': {
        const error = new Error(encoded.message) as Error & { code?: string }
        error.name = encoded.name
        if (encoded.stack !== undefined) error.stack = encoded.stack
        if (encoded.code !== undefined) error.code = encoded.code
        return error
      }
      case 'signal': {
        const aborted = encoded.aborted
        return {
          aborted,
          reason: undefined,
          throwIfAborted(): void {
            if (aborted) throw new Error('The operation was aborted')
          },
          addEventListener(): void {},
          removeEventListener(): void {},
        }
      }
      default: return undefined
    }
  }

  /**
   * Invoke a handle owned by this bridge on behalf of the peer.
   * @param kind - handle kind being invoked
   * @param handleId - local handle identifier
   * @param method - method name for class handles
   * @param args - decoded call arguments
   * @returns the resolved invocation result
   */
  async invokeLocal(kind: 'function' | 'promise' | 'method', handleId: string, method: string | undefined, args: unknown[]): Promise<unknown> {
    const record = this.handles.get(handleId)
    if (record === undefined) throw new Error(`plugin host RPC handle "${handleId}" is unavailable`)
    if (record.kind === 'promise') return await record.value
    if (record.kind === 'function') return await record.value(...args)
    if (kind !== 'method' || method === undefined) throw new Error('plugin host RPC method name is missing')
    const target = record.value as Record<string, unknown>
    const fn = target[method]
    if (typeof fn !== 'function') throw new Error(`plugin host RPC method "${method}" is unavailable`)
    const callable = fn as Callable
    return await callable.apply(record.value, args)
  }
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: Error): void
}

type RequestHandler = (payload: unknown) => unknown
type NotifyHandler = (payload: unknown) => void

interface RawRpcMessage {
  rpc?: unknown
  id?: unknown
  op?: unknown
  payload?: unknown
  ok?: unknown
  error?: unknown
}

interface InvokePayload {
  kind: 'function' | 'promise' | 'method'
  handleId: string
  method?: string | null
  args: unknown[]
}

/** Bidirectional request/notify peer over one RpcChannel. */
export class RpcPeer {
  private readonly channel: RpcChannel
  private readonly bridge: ValueBridge
  private readonly handlers = new Map<string, RequestHandler>()
  private readonly notifyHandlers = new Map<string, NotifyHandler>()
  private readonly pending = new Map<string, PendingRequest>()
  private nextRequest = 1
  private closedError: Error | undefined
  /** Optional hook run before local callers invoke a remote child handle. */
  beforeInvoke: (() => void) | undefined

  constructor(channel: RpcChannel) {
    this.channel = channel
    this.bridge = new ValueBridge({
      invokeRemoteHandle: (kind, handleId, method, args) => this.invokeRemoteHandle(kind, handleId, method, args),
    })
    channel.onMessage((message) => {
      void this.onMessage(message)
    })
    channel.onClose?.((error) => {
      this.close(error)
    })
  }

  /**
   * Register the handler for request operations.
   * @param op - operation name
   * @param handler - request handler returning the raw result payload
   */
  registerHandler(op: string, handler: RequestHandler): void {
    this.handlers.set(op, handler)
  }

  /**
   * Register the handler for one-way notifications.
   * @param op - operation name
   * @param handler - notification handler
   */
  registerNotifyHandler(op: string, handler: NotifyHandler): void {
    this.notifyHandlers.set(op, handler)
  }

  /**
   * Send one request and resolve with the peer's decoded result.
   * @param op - operation name
   * @param payload - request payload, encoded before sending
   * @returns the decoded result of the remote handler
   */
  request<T = unknown>(op: string, payload: unknown): Promise<T> {
    if (this.closedError !== undefined) return Promise.reject(this.closedError)
    const id = `r${String(this.nextRequest++)}`
    let encoded: EncodedValue
    try {
      encoded = this.bridge.encode(payload)
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => {
          resolve(value as T)
        },
        reject,
      })
      try {
        this.channel.send({ rpc: 'req', id, op, payload: encoded })
      } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /**
   * Send one advisory notification without awaiting a reply.
   * @param op - operation name
   * @param payload - notification payload, encoded before sending
   */
  notify(op: string, payload: unknown): void {
    if (this.closedError !== undefined) return
    try {
      const encoded = this.bridge.encode(payload)
      this.channel.send({ rpc: 'notify', op, payload: encoded })
    } catch (error) {
      // Notifications are advisory; request paths surface transport errors.
      void error
    }
  }

  /**
   * Close the peer and reject every pending request.
   * @param error - rejection reason forwarded to pending callers
   */
  close(error: Error = new Error('plugin host RPC channel closed')): void {
    if (this.closedError !== undefined) return
    this.closedError = error
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }

  private async invokeRemoteHandle(
    kind: 'function' | 'promise' | 'method', handleId: string, method: string | undefined, args: unknown[],
  ): Promise<unknown> {
    try {
      this.beforeInvoke?.()
    } catch (error) {
      // A failed snapshot refresh must not break the remote invocation itself.
      void error
    }
    return await this.request('__invoke', { kind, handleId, method: method ?? null, args })
  }

  private async onMessage(raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as RawRpcMessage
    if (message.rpc === 'req' && typeof message.id === 'string' && typeof message.op === 'string') {
      let reply: Record<string, unknown>
      try {
        const payload = this.bridge.decode(message.payload as EncodedValue)
        let result: unknown
        if (message.op === '__invoke') {
          const invoke = payload as InvokePayload
          result = await this.bridge.invokeLocal(invoke.kind, invoke.handleId, invoke.method ?? undefined, invoke.args)
        } else {
          const handler = this.handlers.get(message.op)
          if (handler === undefined) throw new Error(`unknown plugin host RPC operation "${message.op}"`)
          result = await handler(payload)
        }
        reply = { rpc: 'res', id: message.id, ok: true, payload: this.bridge.encode(result) }
      } catch (error) {
        reply = { rpc: 'res', id: message.id, ok: false, error: encodeRpcError(error) }
      }
      try {
        this.channel.send(reply)
      } catch (error) {
        // The peer closed while handling the request; pending callers observe close().
        void error
      }
      return
    }
    if (message.rpc === 'res' && typeof message.id === 'string') {
      const pending = this.pending.get(message.id)
      if (pending === undefined) return
      this.pending.delete(message.id)
      if (message.ok === true) {
        try {
          pending.resolve(this.bridge.decode(message.payload as EncodedValue))
        } catch (error) {
          pending.reject(error instanceof Error ? error : new Error(String(error)))
        }
      } else {
        pending.reject(decodeRpcError(message.error as RpcErrorPayload))
      }
      return
    }
    if (message.rpc === 'notify' && typeof message.op === 'string') {
      const handler = this.notifyHandlers.get(message.op)
      if (handler === undefined) return
      try {
        handler(this.bridge.decode(message.payload as EncodedValue))
      } catch (error) {
        // Malformed advisory notifications do not break the RPC loop.
        void error
      }
    }
  }
}
