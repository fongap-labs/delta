import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

export type AcpParams = Record<string, unknown> & { sessionId?: string }
type ServerHandler = (method: string, params: AcpParams | undefined) => unknown
type NotificationHandler = (method: string, params: AcpParams | undefined) => void
interface RuntimeOptions {
  command?: string
  args?: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  requestTimeoutMs?: number
  maxStdoutFrameBytes?: number
  onServerRequest?: ServerHandler
  onNotification?: NotificationHandler
  spawnProcess?: typeof spawn
}
interface ExitInfo { code: number | null; signal: NodeJS.Signals | null; error?: Error }
interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
  timer: ReturnType<typeof setTimeout>
  method: string
  controller?: AbortController
  settled?: PromiseWithResolvers<void>
  sessionId?: string
}
interface RpcMessage {
  jsonrpc?: unknown
  id?: number | string | null
  method?: string
  params?: AcpParams
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}
function isRpcMessage(value: unknown): value is RpcMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if ('id' in value && value.id !== undefined && typeof value.id !== 'number' && typeof value.id !== 'string' && value.id !== null) return false
  if ('method' in value && value.method !== undefined && typeof value.method !== 'string') return false
  if ('params' in value && value.params !== undefined) {
    const p = value.params
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false
    if ('sessionId' in p && p.sessionId !== undefined && typeof p.sessionId !== 'string') return false
  }
  if ('error' in value && value.error) {
    const e = value.error
    if (typeof e !== 'object') return false
    if ('code' in e && e.code !== undefined && typeof e.code !== 'number') return false
    if ('message' in e && e.message !== undefined && typeof e.message !== 'string') return false
  }
  return true
}
type RpcFailure = Error & { code?: number; data?: unknown }


const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_STDOUT_FRAME_BYTES = 64 * 1024 * 1024
const STDERR_TAIL_BYTES = 4096
const DISABLED_CLIENT_METHOD = /^(fs|terminal)\//

export function acpClientCapabilities() {
  return { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
}

/**
 * Minimal ACP stdio client for the Delta runtime boundary.
 * It depends only on the public JSON-RPC protocol and never imports DSH modules.
 */
export class AcpRuntimeClient {
  #child: ChildProcessWithoutNullStreams | undefined
  command: string
  args: string[]
  cwd: string | undefined
  env: NodeJS.ProcessEnv
  requestTimeoutMs: number
  maxStdoutFrameBytes: number
  #exited: ExitInfo | null = null
  #exitWaiters = new Set<(info: ExitInfo) => void>()
  #pending = new Map<number, PendingRequest>()
  #nextId = 0
  #stdoutBuffer = ''
  #stderr = ''
  #stdinError: Error | null = null
  #protocolError: Error | null = null
  #onServerRequest: ServerHandler | undefined
  #onNotification: NotificationHandler | undefined
  #spawnProcess: typeof spawn

  constructor({ command, args = [], cwd, env = process.env, requestTimeoutMs = DEFAULT_TIMEOUT_MS, maxStdoutFrameBytes = DEFAULT_MAX_STDOUT_FRAME_BYTES, onServerRequest, onNotification, spawnProcess = spawn }: RuntimeOptions = {}) {
    if (typeof command !== 'string' || command.length === 0) throw new TypeError('AcpRuntimeClient requires a command')
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new TypeError('args must be an array of strings')
    if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs <= 0) throw new RangeError('requestTimeoutMs must be a positive integer')
    if (!Number.isInteger(maxStdoutFrameBytes) || maxStdoutFrameBytes <= 0) throw new RangeError('maxStdoutFrameBytes must be a positive integer')
    if (typeof spawnProcess !== 'function') throw new TypeError('spawnProcess must be a function')
    this.command = command
    this.args = args
    this.cwd = cwd
    this.env = env
    this.requestTimeoutMs = requestTimeoutMs
    this.maxStdoutFrameBytes = maxStdoutFrameBytes
    this.#onServerRequest = onServerRequest
    this.#onNotification = onNotification
    this.#spawnProcess = spawnProcess
  }

  setNotificationHandler(handler: NotificationHandler | undefined) {
    this.#onNotification = handler
  }

  get stderrTail() {
    return this.#stderr
  }

  get exitInfo() {
    return this.#exited
  }

  start() {
    if (this.#child) return this
    const child = this.#spawnProcess(this.command, this.args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.#child = child
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => this.#onStdout(chunk))
    child.stderr.on('data', chunk => {
      this.#stderr = `${this.#stderr}${chunk}`.slice(-STDERR_TAIL_BYTES)
    })
    child.stdin.on('error', error => this.#onStdinError(error))
    child.once('error', error => this.#finishExit({ code: null, signal: null, error }))
    child.once('exit', (code, signal) => this.#finishExit({ code, signal }))
    return this
  }

  async initialize() {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: acpClientCapabilities(),
      clientInfo: { name: 'delta-runtime', version: '0.1.0' },
    })
  }

  async newSession({ cwd, mcpServers = [], meta }: { cwd?: string; mcpServers?: unknown[]; meta?: unknown } = {}) {
    const params: AcpParams = { cwd, mcpServers }
    if (meta && typeof meta === 'object' && Object.keys(meta).length > 0) params._meta = meta
    return this.request('session/new', params)
  }

  async closeSession(sessionId: string) {
    // A timed-out prompt rejects locally before the runtime acknowledges cancellation.
    const turn = this.#activeTurn(sessionId)
    if (turn?.controller?.signal.aborted) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([turn.settled!.promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('ACP cancellation was not acknowledged')), this.requestTimeoutMs)
        })])
      } finally {
        clearTimeout(timer)
      }
    }
    return this.request('session/close', { sessionId })
  }

  async prompt(sessionId: string, prompt: unknown) {
    if (typeof prompt !== 'string' && !Array.isArray(prompt)) {
      throw new TypeError('prompt must be a string or an array of ACP content blocks')
    }
    const blocks = typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : prompt
    return this.request('session/prompt', { sessionId, prompt: blocks })
  }

  cancel(sessionId: string | undefined) {
    const turn = this.#activeTurn(sessionId)
    turn?.controller?.abort()
    return this.notify('session/cancel', { sessionId })
  }

  #activeTurn(sessionId: string | undefined) {
    return [...this.#pending.values()].find(item => item.controller && item.sessionId === sessionId)
  }

  notify(method: string, params?: AcpParams) {
    if (typeof method !== 'string' || method.length === 0) throw new TypeError('method must be a non-empty string')
    if (this.#protocolError) throw this.#protocolError
    if (this.#stdinError) throw new Error(`runtime stdin is unavailable: ${this.#stdinError.message}`, { cause: this.#stdinError })
    if (this.#exited) throw new Error(`runtime exited before notification: ${this.#describeExit()}`)
    this.start()
    const frame = JSON.stringify({ jsonrpc: '2.0', method, params })
    try {
      this.#child!.stdin.write(`${frame}\n`)
    } catch (error) {
      this.#onStdinError(error)
      throw error
    }
  }

  request(method: string, params: AcpParams, { timeoutMs = this.requestTimeoutMs } = {}) {
    if (typeof method !== 'string' || method.length === 0) return Promise.reject(new TypeError('method must be a non-empty string'))
    if (this.#protocolError) return Promise.reject(this.#protocolError)
    if (this.#stdinError) return Promise.reject(new Error(`runtime stdin is unavailable: ${this.#stdinError.message}`, { cause: this.#stdinError }))
    if (this.#exited) return Promise.reject(new Error(`runtime exited before request: ${this.#describeExit()}`))
    this.start()
    const controller = method === 'session/prompt' ? new AbortController() : undefined
    if (controller && this.#activeTurn(params.sessionId)) return Promise.reject(new Error('Session already has an active prompt'))
    const id = ++this.#nextId
    const child = this.#child!
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (controller && this.#pending.has(id)) {
          this.cancel(params.sessionId)
          reject(new Error(`ACP request timed out: ${method}`))
          // Keep the session busy until the runtime acknowledges cancellation or exits.
          return
        }
        if (!this.#pending.delete(id)) return
        reject(new Error(`ACP request timed out: ${method}`))
      }, timeoutMs)
      const settled = controller ? Promise.withResolvers<void>() : undefined
      this.#pending.set(id, { resolve, reject, timer, method, controller, settled, sessionId: params?.sessionId })
      let frame
      try {
        frame = JSON.stringify({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(error)
        return
      }
      try {
        child.stdin.write(`${frame}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        this.#onStdinError(error)
        reject(error)
      }
    })
  }

  async close({ timeoutMs = 30_000, terminateAfterMs = 2_000 } = {}) {
    const child = this.#child
    if (!child) return { code: null, signal: null }
    if (this.#exited) return this.#exited
    for (const turn of this.#pending.values()) {
      if (turn.controller && !turn.controller.signal.aborted) this.cancel(turn.sessionId)
      clearTimeout(turn.timer)
    }
    try { child.stdin.end() } catch { /* already closed */ }
    let exit = await this.#waitForExit(timeoutMs)
    if (!exit) {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      exit = await this.#waitForExit(terminateAfterMs)
    }
    if (!exit) {
      try { child.kill('SIGKILL') } catch { /* already exited */ }
      exit = await this.#waitForExit(terminateAfterMs)
    }
    if (!exit) throw new Error('runtime process did not exit after shutdown')
    return exit
  }

  #onStdout(chunk: string) {
    if (this.#protocolError) return
    this.#stdoutBuffer += chunk
    for (;;) {
      const newline = this.#stdoutBuffer.indexOf('\n')
      if (newline < 0) {
        if (Buffer.byteLength(this.#stdoutBuffer, 'utf8') > this.maxStdoutFrameBytes) {
          this.#failProtocol(new Error('runtime stdout frame exceeds size limit'))
        }
        return
      }
      const frame = this.#stdoutBuffer.slice(0, newline)
      if (Buffer.byteLength(frame, 'utf8') > this.maxStdoutFrameBytes) {
        this.#failProtocol(new Error('runtime stdout frame exceeds size limit'))
        return
      }
      this.#stdoutBuffer = this.#stdoutBuffer.slice(newline + 1)
      const line = frame.trim()
      if (line.length === 0) continue
      this.#onMessage(line)
      if (this.#protocolError) return
    }
  }

  #onStdinError(error: unknown) {
    if (this.#exited || this.#stdinError) return
    this.#stdinError = error instanceof Error ? error : new Error(String(error))
    this.#rejectAll(new Error(`runtime stdin failed: ${this.#stdinError.message}`, { cause: this.#stdinError }))
  }

  #failProtocol(error: Error) {
    if (this.#protocolError) return
    this.#protocolError = error
    this.#stdoutBuffer = ''
    this.#rejectAll(error)
    try { this.#child?.kill('SIGKILL') } catch { /* already exited */ }
  }

  #onMessage(line: string) {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      this.#rejectAll(new Error('runtime wrote invalid JSON to stdout'))
      return
    }
    if (!isRpcMessage(message) || message.jsonrpc !== '2.0') {
      this.#rejectAll(new Error('runtime sent non-JSON-RPC message'))
      return
    }
    if (Object.hasOwn(message, 'id') && ('result' in message || 'error' in message)) {
      if (typeof message.id !== 'number') return
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      pending.settled?.resolve()
      pending.controller?.abort()
      clearTimeout(pending.timer)
      if (message.error) {
        const error: RpcFailure = new Error(message.error.message ?? 'ACP request failed')
        error.code = message.error.code
        error.data = message.error.data
        pending.reject(error)
      } else {
        pending.resolve(message.result)
      }
      return
    }
    if (Object.hasOwn(message, 'id') && typeof message.method === 'string') {
      void this.#answerServerRequest({ ...message, method: message.method })
      return
    }
    if (typeof message.method === 'string' && !DISABLED_CLIENT_METHOD.test(message.method)) {
      this.#onNotification?.(message.method, message.params)
    }
  }

  async #answerServerRequest(message: RpcMessage & { method: string }) {
    let response
    try {
      if (typeof this.#onServerRequest !== 'function') throw Object.assign(new Error('Method not found'), { code: -32601 })
      const result = message.method === 'session/request_permission'
        ? await this.#permission(message)
        : await this.#onServerRequest(message.method, message.params)
      response = { jsonrpc: '2.0', id: message.id, result }
    } catch (error) {
      response = { jsonrpc: '2.0', id: message.id, error: { code: Number.isInteger((error as RpcFailure | undefined)?.code) ? (error as RpcFailure).code : -32603, message: (error as RpcFailure | undefined)?.message ?? 'Internal error' } }
    }
    if (!this.#stdinError && !this.#protocolError && this.#child?.stdin.writable) this.#child!.stdin.write(`${JSON.stringify(response)}\n`)
  }

  async #permission(message: RpcMessage & { method: string }) {
    const signal = this.#activeTurn(message.params?.sessionId)?.controller?.signal
    const cancelled = { outcome: { outcome: 'cancelled' } }
    if (!signal || signal.aborted) return cancelled
    let abort: (() => void) | undefined
    const interrupted = new Promise(resolve => {
      abort = () => resolve(cancelled)
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      const decision = await Promise.race([interrupted, this.#onServerRequest!(message.method, message.params)])
      return signal.aborted ? cancelled : decision
    } finally {
      if (abort) signal.removeEventListener('abort', abort)
    }
  }

  #finishExit(info: ExitInfo) {
    if (this.#exited) return
    this.#exited = info
    this.#rejectAll(new Error(`runtime exited before response: ${this.#describeExit(info)}`))
    for (const waiter of this.#exitWaiters) waiter(info)
    this.#exitWaiters.clear()
  }

  #rejectAll(error: Error) {
    for (const pending of this.#pending.values()) {
      pending.settled?.resolve()
      clearTimeout(pending.timer)
      pending.controller?.abort()
      pending.reject(error)
    }
    this.#pending.clear()
  }

  #waitForExit(timeoutMs: number): Promise<ExitInfo | null> {
    if (this.#exited) return Promise.resolve(this.#exited)
    return new Promise(resolve => {
      const waiter = (info: ExitInfo) => { clearTimeout(timer); resolve(info) }
      const timer = setTimeout(() => { this.#exitWaiters.delete(waiter); resolve(null) }, timeoutMs)
      this.#exitWaiters.add(waiter)
    })
  }

  #describeExit(info = this.#exited) {
    if (!info) return 'unknown'
    if (info.error) return info.error.message
    return `code=${info.code ?? 'null'} signal=${info.signal ?? 'null'}`
  }
}
