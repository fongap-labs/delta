import { CapabilityError, ProductSecurity, operationHashOf } from './security.mjs'
import { bindSessionOperations, WEB_SESSION_METHODS } from './session-operations.mjs'
import { CONTRACT_VERSION } from './contract.mjs'
import { validateProductEvent } from './events.mjs'
import type { ProductEvent } from './events.mjs'
import type { ApprovalDecision, ApprovalOutcome, CapabilityStatus, GrantCheck } from './security.mjs'
import type { WebSessionMethod } from './session-operations.mjs'

export interface Capability { id: string; status: CapabilityStatus; reason?: string; limits?: unknown }
type Result = Record<string, unknown>
export interface SessionResult extends Result { sessionId: string; events?: ProductEvent[] }
export interface ConfigResult extends Result { sessionId: string; configOptions: unknown[] }
export interface SessionInput { sessionId: string; cwd: string }
export interface CreateInput { cwd?: string; requestId: string }
export interface PromptInput { sessionId: string; requestId: string; prompt: unknown }
export interface SubmitInput extends PromptInput { runId: string; verifyGrant: (options: GrantCheck) => boolean }
export interface CoreOperations {
  listSessions(cursor?: string, limit?: number): Promise<Result>
  getSession(sessionId: string, afterSeq?: number): Promise<SessionResult>
  createSession(input: CreateInput): Promise<SessionResult>
  resumeSession(input: SessionInput): Promise<SessionResult>
  submitPrompt(input: SubmitInput): Result | Promise<Result>
  cancel(runId: string): Result | Promise<Result>
  historyPage(sessionId: string, afterSeq: number | undefined, limit?: number): ProductEvent[]
}
export interface KernelAdapter extends Partial<CoreOperations> {
  kernelId: string
  webSessionSurface?: boolean
  initialize(): Promise<{ kernelId: string; capabilities?: Capability[] }>
  start(listener: (event: ProductEvent) => void): void | Promise<void>
  stop?(): unknown
  getCapabilities?(): Capability[] | Promise<Capability[]>
  getConfigOptions?(sessionId: string): ConfigResult | Promise<ConfigResult>
  setConfigOption?(input: { sessionId: string; configId: string; value: unknown }): ConfigResult | Promise<ConfigResult>
  steerPrompt?(input: PromptInput): Result | Promise<Result>
  emitSessionError?(input: { sessionId: string; code: string; message: string; retryable: boolean }): unknown
  openRawDelta?(input: { sessionId: string; afterSeq: number; signal?: AbortSignal }): AsyncIterable<ProductEvent>
  resolveApproval(input: { requestId: string } & ApprovalOutcome): Result | Promise<Result>
  revokeGrant?(input: { grantId: string }): Result | Promise<Result>
  invokeWebSessionOperation?(method: WebSessionMethod, args: unknown[]): unknown
}
type SessionState = { sessionId: string; lastSeq: number; seqs: Set<number>; eventIds: Set<string>; committed: Set<string>; events: ProductEvent[] }
type Listener = (event: ProductEvent) => void
type Submission = Result & { runId: string }
type QueueItem = { requestId: string; prompt: unknown; promptHash: string }
type QueueRecord = { promptHash: string; ack: Promise<Result>; position?: number }
type Host = Readonly<Record<string, unknown>>
type WebResult = { [Symbol.asyncIterator]?: () => AsyncIterator<unknown>; then?: (callback: (value: unknown) => unknown) => unknown }
type TransportParams = Partial<PromptInput & SessionInput & CreateInput> & { cursor?: string; limit?: number; afterSeq?: number; runId?: string; decision?: ApprovalDecision; grantId?: string; configId?: string; value?: unknown; mode?: 'queue' | 'steer' }

export { CapabilityError, ProductSecurity, operationHashOf } from './security.mjs'
export { CONTRACT_VERSION } from './contract.mjs'
export { RUN_STATES, createProductEvent, validateProductEvent } from './events.mjs'
export const CAPABILITY_STATUSES: ReadonlySet<string> = new Set(['supported', 'unsupported', 'temporarily-unavailable', 'unknown'])

const ACTIVE_KERNELS = new Set<ProductCore>()
const HOST_CAPABILITY_METHODS = [
  'openDataDirectory',
  'checkRuntimeVersion',
  'pickDirectory',
  'getLocale',
  'setLocale',
]

export class ProductCore {
  #adapter: KernelAdapter
  #operations: CoreOperations | undefined
  #webSessionSurface: boolean
  #host: Host
  #security: ProductSecurity
  #started = false
  #starting: Promise<this> | undefined
  #stopping: Promise<unknown> | undefined
  #kernelId: string | undefined
  #capabilities = new Map<string, Capability>()
  #sessions = new Map<string, SessionState>()
  #listeners = new Map<string, Set<Listener>>()
  #submissions = new Map<string, { promptHash: string; task: Promise<Submission> }>()
  #creations = new Map<string, { fingerprint: string; task: Promise<SessionResult> }>()
  #activeRuns = new Map<string, string>()
  #queues = new Map<string, QueueItem[]>()
  #queueRequests = new Map<string, QueueRecord>()
  #lifecycle = 0

  constructor({ adapter, host = {}, security = new ProductSecurity() }: { adapter: KernelAdapter; host?: Host; security?: ProductSecurity }) {
    if (!adapter || typeof adapter !== 'object' || typeof adapter.kernelId !== 'string' || !adapter.kernelId) {
      throw new TypeError('ProductCore requires an adapter with kernelId')
    }
    this.#adapter = adapter
    this.#webSessionSurface = adapter.webSessionSurface === true
    this.#host = Object.freeze({ ...host })
    this.#security = security
  }

  get kernelId() {
    return this.#kernelId
  }

  get host() {
    return this.#host
  }

  get security() {
    return this.#security
  }

  start() {
    if (this.#stopping) return Promise.reject(new Error('ProductCore is stopping'))
    if (this.#starting) return this.#starting
    if (this.#started) return Promise.resolve(this)
    if (ACTIVE_KERNELS.size > 0) {
      return Promise.reject(new Error('Single execution kernel violation: another core instance is active'))
    }
    ACTIVE_KERNELS.add(this)
    this.#starting = Promise.resolve().then(() => this.#initialize()).catch(async error => {
      await this.#adapter.stop?.()
      ACTIVE_KERNELS.delete(this)
      throw error
    }).finally(() => { this.#starting = undefined })
    return this.#starting
  }

  async #initialize() {
    if (typeof this.#adapter.initialize !== 'function' || typeof this.#adapter.start !== 'function') {
      throw new TypeError('Adapter must implement initialize and start')
    }
    this.#operations = this.#webSessionSurface ? undefined : bindSessionOperations(this.#adapter as KernelAdapter & CoreOperations)
    const description = await this.#adapter.initialize()
    if (description.kernelId !== this.#adapter.kernelId) {
      throw new Error('Adapter kernelId changed during initialize')
    }
    this.#loadCapabilities(description.capabilities ?? [])
    this.#kernelId = this.#adapter.kernelId
    const lifecycle = ++this.#lifecycle
    await this.#adapter.start(event => {
      if (this.#started && lifecycle === this.#lifecycle && !this.#stopping) this.#onEvent(event)
    })
    if (lifecycle !== this.#lifecycle || this.#stopping) return this
    this.#started = true
    return this
  }

  stop() {
    if (this.#stopping) return this.#stopping
    if (!ACTIVE_KERNELS.has(this)) return Promise.resolve()
    this.#started = false
    this.#lifecycle += 1
    this.#queues.clear()
    this.#queueRequests.clear()
    this.#activeRuns.clear()
    this.#security.revokeAll()
    this.#stopping = (async () => {
      await this.#starting?.catch(() => undefined)
      if (!ACTIVE_KERNELS.has(this)) return
      try {
        const exit = await this.#adapter.stop?.()
        ACTIVE_KERNELS.delete(this)
        return exit
      } finally {
        this.#security.revokeAll()
      }
    })().finally(() => { this.#stopping = undefined })
    return this.#stopping
  }

  #loadCapabilities(capabilities: Capability[]) {
    const next = new Map<string, Capability>()
    for (const capability of capabilities) {
      if (!capability?.id || !CAPABILITY_STATUSES.has(capability.status)) {
        throw new TypeError('Malformed capability declaration')
      }
      next.set(capability.id, Object.freeze({ ...capability }))
    }
    // Capability refresh is atomic: removed declarations must stop authorizing calls.
    if (next.get('session.queue')?.status === 'supported' && typeof this.#adapter.emitSessionError !== 'function') {
      next.set('session.queue', Object.freeze({
        ...next.get('session.queue')!,
        status: 'unsupported',
        reason: 'Adapter cannot report queue failures without a kernel sequence',
      }))
    }
    this.#capabilities = next
  }

  async refreshCapabilities() {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    const result = typeof this.#adapter.getCapabilities === 'function'
      ? { capabilities: await this.#adapter.getCapabilities() }
      : await this.#adapter.initialize()
    this.#assertLifecycle(lifecycle)
    this.#loadCapabilities(result.capabilities ?? [])
    return this.getCapabilities()
  }

  getCapabilities() {
    const declared = [...this.#capabilities.values()]
    const host: Capability[] = HOST_CAPABILITY_METHODS.map(id => ({
      id: `host.${id}`,
      status: typeof this.#host[id] === 'function' ? 'supported' : 'unsupported',
    }))
    return [...declared, ...host].map(Object.freeze)
  }

  invokeWebSessionOperation(method: WebSessionMethod, ...args: unknown[]) {
    this.#requireStarted()
    if (!this.#webSessionSurface || typeof this.#adapter.invokeWebSessionOperation !== 'function') {
      throw new CapabilityError('unsupported', 'web.session.operations', 'Adapter has no native Web compatibility surface')
    }
    if (!WEB_SESSION_METHODS.includes(method)) {
      throw new Error(`Undeclared native Web session operation: ${method}`)
    }
    this.#requireCapability('web.session.operations')
    const lifecycle = this.#lifecycle
    const result = this.#adapter.invokeWebSessionOperation(method, args) as WebResult | undefined
    if (result && typeof result[Symbol.asyncIterator] === 'function') {
      const core = this
      return (async function* validateWebOperationStream() {
        for await (const frame of result as AsyncIterable<unknown>) {
          core.#assertLifecycle(lifecycle)
          yield frame
        }
        core.#assertLifecycle(lifecycle)
      })()
    }
    if (result && typeof result.then === 'function') {
      return result.then(value => {
        this.#assertLifecycle(lifecycle)
        if (method === 'createSession' && typeof (value as Partial<SessionResult> | undefined)?.sessionId === 'string' && (value as SessionResult).sessionId) {
          this.#ensureSession((value as SessionResult).sessionId)
        }
        return value
      })
    }
    this.#assertLifecycle(lifecycle)
    return result
  }

  #requireCapability(id: string) {
    const capability = this.#capabilities.get(id)
    if (!capability || capability.status === 'unsupported') {
      throw new CapabilityError('unsupported', id, capability?.reason)
    }
    if (capability.status !== 'supported') {
      throw new CapabilityError(capability.status, id, capability.reason)
    }
  }

  #requireStarted() {
    if (this.#stopping) throw new Error('ProductCore is stopping')
    if (!this.#started) throw new Error('ProductCore is not started')
  }

  #assertLifecycle(lifecycle: number) {
    this.#requireStarted()
    if (lifecycle !== this.#lifecycle) throw new Error('ProductCore lifecycle changed')
  }

  #ensureSession(sessionId: string) {
    let state = this.#sessions.get(sessionId)
    if (!state) {
      state = {
        sessionId,
        lastSeq: 0,
        seqs: new Set(),
        eventIds: new Set(),
        committed: new Set(),
        events: [],
      }
      this.#sessions.set(sessionId, state)
    }
    return state
  }

  #onEvent(event: ProductEvent) {
    validateProductEvent(event)
    let state = this.#sessions.get(event.sessionId)
    if (!state) {
      if (!this.#webSessionSurface) throw new Error(`Product event for unknown session: ${event.sessionId}`)
      state = this.#ensureSession(event.sessionId)
    }
    if (event.seq <= state.lastSeq) {
      if (state.seqs.has(event.seq) || state.eventIds.has(event.eventId)) return
      throw new Error(`Out-of-order product event: ${event.sessionId} seq=${event.seq}`)
    }
    if (event.seq > state.lastSeq + 1) {
      const missing = event.seq - state.lastSeq - 1
      const gap = this.#operations!.historyPage(event.sessionId, state.lastSeq, missing)
      const seen = new Set()
      if (!Array.isArray(gap) || gap.length !== missing || gap.some((item, index) => {
        try { validateProductEvent(item) } catch { return true }
        if (item.sessionId !== event.sessionId
          || item.seq !== state.lastSeq + index + 1
          || item.eventId === event.eventId
          || state.eventIds.has(item.eventId) || seen.has(item.eventId)) return true
        seen.add(item.eventId)
        return false
      })) throw new Error(`Unrecoverable event gap: ${event.sessionId}`)
      for (const recovered of gap) this.#append(recovered)
      if (state.lastSeq + 1 !== event.seq) {
        throw new Error(`Unrecoverable event gap: ${event.sessionId} last=${state.lastSeq} next=${event.seq}`)
      }
    }
    this.#append(event)
  }

  #append(event: ProductEvent) {
    const state = this.#sessions.get(event.sessionId)
    if (!state) throw new Error(`Product event for unknown session: ${event.sessionId}`)
    if (state.seqs.has(event.seq) || state.eventIds.has(event.eventId)) return
    const payload = event.payload ?? {}
    if (event.type === 'message.delta' && state.committed.has(payload.messageId as string)) return
    if (event.type === 'message.commit') state.committed.add(payload.messageId as string)
    if (event.type === 'approval.request') {
      this.#security.registerApproval({
        requestId: payload.requestId as string,
        approvalId: payload.approvalId as string,
        sessionId: event.sessionId,
        runId: event.runId,
        operationHash: payload.operationHash as string,
        expiresAt: payload.expiresAt as number,
        toolCallId: payload.toolCallId as string,
        scope: payload.scope as string,
        target: payload.target,
      })
    }
    state.seqs.add(event.seq)
    state.eventIds.add(event.eventId)
    state.lastSeq = event.seq
    state.events.push(Object.freeze(event))
    if (event.type === 'run.state' && ['idle', 'cancelled', 'failed'].includes(event.payload.state as string)) {
      const terminalRunId = event.runId ?? payload.runId as string
      this.#security.revokeRun(terminalRunId)
      if (this.#activeRuns.get(event.sessionId) === terminalRunId) {
        this.#activeRuns.delete(event.sessionId)
        queueMicrotask(() => { void this.#drainQueue(event.sessionId) })
      }
    }
    for (const listener of this.#listeners.get(event.sessionId) ?? []) listener(event)
  }

  subscribe(sessionId: string, afterSeq: number, listener: Listener) {
    this.#requireStarted()
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || typeof listener !== 'function') {
      throw new TypeError('subscribe requires afterSeq and a listener')
    }
    const state = this.#sessions.get(sessionId)
    if (!state) throw new Error(`Unknown session: ${sessionId}`)
    const backlog = this.#operations!.historyPage(sessionId, afterSeq, 1000)
    if (backlog.some(event => event.sessionId !== sessionId)) throw new Error('Cross-session history rejected')
    for (const event of backlog) this.#onEvent(event)
    let subscribers = this.#listeners.get(sessionId)
    if (!subscribers) {
      subscribers = new Set()
      this.#listeners.set(sessionId, subscribers)
    }
    const filtered = (event: ProductEvent) => {
      if (event.seq > afterSeq) listener(event)
    }
    subscribers.add(filtered)
    for (const event of state.events) filtered(event)
    return () => subscribers.delete(filtered)
  }

  async listSessions(cursor?: string, limit?: number) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('session.list')
    const result = await this.#operations!.listSessions(cursor, limit)
    this.#assertLifecycle(lifecycle)
    return result
  }

  async getSession(sessionId: string, afterSeq?: number) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('session.get')
    const result = await this.#operations!.getSession(sessionId, afterSeq)
    this.#assertLifecycle(lifecycle)
    this.#ensureSession(sessionId)
    for (const event of result.events ?? []) this.#onEvent(event)
    return result
  }

  async resumeSession({ sessionId, cwd }: Partial<SessionInput> = {}) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('session.resume')
    if (typeof sessionId !== 'string' || !sessionId || typeof cwd !== 'string' || !cwd) {
      throw new TypeError('sessionId and cwd are required')
    }
    const result = await this.#operations!.resumeSession({ sessionId, cwd })
    this.#assertLifecycle(lifecycle)
    this.#ensureSession(sessionId)
    return result
  }

  historyPage(sessionId: string, afterSeq: number, limit?: number) {
    this.#requireStarted()
    this.#requireCapability('session.history')
    if (!this.#sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`)
    const events = this.#operations!.historyPage(sessionId, afterSeq, limit)
    for (const event of events) this.#onEvent(event)
    return events
  }

  async createSession({ cwd, requestId }: Partial<CreateInput> = {}) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('session.create')
    if (typeof requestId !== 'string' || !requestId) throw new TypeError('requestId is required')
    const fingerprint = operationHashOf({ toolName: 'session.create', target: cwd ?? '', arguments: null })
    const existing = this.#creations.get(requestId)
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new Error('Session request ID payload changed; use a new request ID')
      return existing.task
    }
    const task = this.#operations!.createSession({ cwd, requestId }).then(result => {
      this.#assertLifecycle(lifecycle)
      this.#ensureSession(result.sessionId)
      return result
    })
    this.#creations.set(requestId, { fingerprint, task })
    try {
      return await task
    } catch (error) {
      this.#creations.delete(requestId)
      throw error
    }
  }

  async submitPrompt({ sessionId, requestId, prompt }: PromptInput) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('session.submit')
    if (typeof sessionId !== 'string' || typeof requestId !== 'string' || !requestId) {
      throw new TypeError('sessionId and requestId are required')
    }
    if (!this.#sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`)
    const key = `${sessionId}:${requestId}`
    const promptHash = operationHashOf({ toolName: 'session.prompt', target: sessionId, arguments: prompt })
    const existing = this.#submissions.get(key)
    if (existing) {
      if (existing.promptHash !== promptHash) throw new Error('Request ID payload changed; use a new request ID')
      return existing.task
    }
    if (this.#queueRequests.has(key)) throw new Error('Request ID is already queued')
    if (this.#activeRuns.has(sessionId)) throw new Error('Session already has an active run')
    // Keep run IDs unique across sessions even when clients reuse request IDs.
    const runId = `run:${operationHashOf({ toolName: 'run', target: sessionId, arguments: requestId })}`
    this.#activeRuns.set(sessionId, runId)
    const task = Promise.resolve().then(() => {
      this.#assertLifecycle(lifecycle)
      return this.#operations!.submitPrompt({
        sessionId,
        requestId,
        runId,
        prompt,
        verifyGrant: options => options.runId === runId && this.#security.verifyGrant(options),
      })
    }).then(result => {
      this.#assertLifecycle(lifecycle)
      return { ...result, runId }
    })
    this.#submissions.set(key, { promptHash, task })
    try {
      return await task
    } catch (error) {
      this.#submissions.delete(key)
      if (this.#activeRuns.get(sessionId) === runId) this.#activeRuns.delete(sessionId)
      throw error
    }
  }

  async cancel(runId: string) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('run.cancel')
    const result = await this.#operations!.cancel(runId)
    this.#assertLifecycle(lifecycle)
    return result
  }

  async getConfigOptions({ sessionId }: { sessionId?: string } = {}) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('model.config')
    if (typeof sessionId !== 'string' || !sessionId) throw new TypeError('sessionId is required')
    if (!this.#sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`)
    if (typeof this.#adapter.getConfigOptions !== 'function') {
      throw new CapabilityError('unsupported', 'model.config', 'Adapter has no config options operation')
    }
    const result = await this.#adapter.getConfigOptions(sessionId)
    this.#assertLifecycle(lifecycle)
    if (!result || result.sessionId !== sessionId || !Array.isArray(result.configOptions)) {
      throw new Error('Malformed config options result')
    }
    return result
  }

  async setConfigOption({ sessionId, configId, value }: { sessionId?: string; configId?: string; value?: unknown } = {}) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('model.config')
    if (typeof sessionId !== 'string' || !sessionId) throw new TypeError('sessionId is required')
    if (typeof configId !== 'string' || !configId) throw new TypeError('configId is required')
    if (!this.#sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`)
    if (typeof this.#adapter.setConfigOption !== 'function') {
      throw new CapabilityError('unsupported', 'model.config', 'Adapter has no config option update operation')
    }
    const result = await this.#adapter.setConfigOption({ sessionId, configId, value })
    this.#assertLifecycle(lifecycle)
    if (!result || result.sessionId !== sessionId || !Array.isArray(result.configOptions)) {
      throw new Error('Malformed config options result')
    }
    return result
  }

  async queuePrompt({ sessionId, requestId, prompt, mode = 'queue' }: Partial<PromptInput> & { mode?: 'queue' | 'steer' } = {}): Promise<Result> {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    if (mode === 'steer') {
      this.#requireCapability('session.steer')
      if (typeof sessionId !== 'string' || typeof requestId !== 'string' || !sessionId || !requestId) {
        throw new TypeError('sessionId and requestId are required')
      }
      if (!this.#sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`)
      if (typeof this.#adapter.steerPrompt !== 'function') {
        throw new CapabilityError('unsupported', 'session.steer', 'Adapter has no mid-turn steer operation')
      }
      const result = await this.#adapter.steerPrompt({ sessionId, requestId, prompt })
      this.#assertLifecycle(lifecycle)
      return result
    }
    if (mode !== 'queue') throw new TypeError('Queue mode must be queue or steer')
    this.#requireCapability('session.queue')
    if (typeof sessionId !== 'string' || typeof requestId !== 'string' || !sessionId || !requestId) {
      throw new TypeError('sessionId and requestId are required')
    }
    if (!this.#sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`)
    const key = `${sessionId}:${requestId}`
    const promptHash = operationHashOf({ toolName: 'session.queue', target: sessionId, arguments: prompt })
    const existing = this.#queueRequests.get(key)
    if (existing) {
      if (existing.promptHash !== promptHash) throw new Error('Queued request ID payload changed; use a new request ID')
      return existing.ack
    }
    if (this.#submissions.has(key)) throw new Error('Request ID was already submitted')
    if (!this.#activeRuns.has(sessionId)) {
      const accepted = await this.submitPrompt({ sessionId, requestId, prompt })
      this.#assertLifecycle(lifecycle)
      const ack = { queued: false, ...accepted }
      this.#queueRequests.set(key, { promptHash, ack: Promise.resolve(ack) })
      return ack
    }
    const queue = this.#queues.get(sessionId) ?? []
    if (queue.length >= 16) throw new Error('Session queue is full')
    queue.push({ requestId, prompt, promptHash })
    const position = queue.length
    this.#queues.set(sessionId, queue)
    const ack = Promise.resolve({ queued: true, requestId, position })
    this.#queueRequests.set(key, { promptHash, ack, position })
    return ack
  }

  openRawDelta({ sessionId, afterSeq = 0, signal }: { sessionId?: string; afterSeq?: number; signal?: AbortSignal } = {}) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('session.liveDelta')
    if (typeof sessionId !== 'string' || !sessionId) throw new TypeError('sessionId is required')
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new TypeError('afterSeq must be a non-negative integer')
    signal?.throwIfAborted?.()
    if (!this.#sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`)
    if (typeof this.#adapter.openRawDelta !== 'function') {
      throw new CapabilityError('unsupported', 'session.liveDelta', 'Adapter has no raw delta stream operation')
    }
    const source = this.#adapter.openRawDelta({ sessionId, afterSeq, signal })
    if (!source || typeof source[Symbol.asyncIterator] !== 'function') {
      throw new CapabilityError('unsupported', 'session.liveDelta', 'Adapter raw delta operation is not an async stream')
    }
    let lastSeq = afterSeq
    const seenEventIds = new Set()
    const assertLifecycle = () => this.#assertLifecycle(lifecycle)
    return (async function* validateRawDelta() {
      for await (const event of source) {
        assertLifecycle()
        signal?.throwIfAborted?.()
        validateProductEvent(event)
        if (event.sessionId !== sessionId || event.type !== 'message.delta' || event.payload?.raw !== true) {
          throw new Error('Malformed raw delta event')
        }
        if (event.seq <= lastSeq || seenEventIds.has(event.eventId)) {
          throw new Error('Raw delta sequence must increase')
        }
        seenEventIds.add(event.eventId)
        lastSeq = event.seq
        yield event
      }
    })()
  }

  #drainQueue(sessionId: string) {
    if (!this.#started || this.#stopping) return
    const lifecycle = this.#lifecycle
    if (this.#activeRuns.has(sessionId)) return
    const queue = this.#queues.get(sessionId)
    if (!queue?.length) return
    const entry = queue.shift()!
    if (!queue.length) this.#queues.delete(sessionId)
    const key = `${sessionId}:${entry.requestId}`
    const record = this.#queueRequests.get(key)
    this.#queueRequests.delete(key)
    void this.submitPrompt({ sessionId, requestId: entry.requestId, prompt: entry.prompt }).then(() => {
      if (record && this.#started && !this.#stopping && lifecycle === this.#lifecycle) {
        this.#queueRequests.set(key, record)
      }
    }).catch(error => {
      if (!this.#started || this.#stopping || lifecycle !== this.#lifecycle) return
      const message = error instanceof Error ? error.message : 'Queued prompt failed'
      void (async () => {
        try {
          await this.#adapter.emitSessionError!({
            sessionId,
            code: 'queue.dispatch_failed',
            message,
            retryable: false,
          })
        } catch {
          // Preserve the queue worker from surfacing a second failure during cleanup.
        }
        if (this.#started && !this.#stopping && lifecycle === this.#lifecycle) {
          queueMicrotask(() => { void this.#drainQueue(sessionId) })
        }
      })()
    })
  }

  async resolveApproval({ requestId, decision }: { requestId: string; decision: ApprovalDecision }) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('approval.resolve')
    const outcome = this.#security.decide(requestId, decision)
    const result = await this.#adapter.resolveApproval({ requestId, ...outcome })
    this.#assertLifecycle(lifecycle)
    return result
  }

  async revokeGrant(grantInput: string | { grantId?: string }) {
    this.#requireStarted()
    const lifecycle = this.#lifecycle
    this.#requireCapability('approval.revoke')
    const grantId = typeof grantInput === 'string' ? grantInput : grantInput?.grantId
    if (typeof grantId !== 'string' || !grantId) throw new TypeError('grantId is required')
    if (typeof this.#adapter.revokeGrant !== 'function') {
      throw new CapabilityError('unsupported', 'approval.revoke', 'Adapter has no revocation operation')
    }
    const grant = this.#security.grantFor(grantId)
    // Revoke locally first so a failing kernel acknowledgment can never restore execution rights.
    this.#security.revoke(grantId)
    let result
    let revokeError
    try {
      result = await this.#adapter.revokeGrant({ grantId })
      if (!result || result.revoked !== true || result.grantId !== grantId) {
        revokeError = new Error('Adapter revocation was not acknowledged')
      }
    } catch (error) {
      revokeError = error
    }
    if (!this.#started || this.#stopping || lifecycle !== this.#lifecycle) {
      if (revokeError) throw revokeError
      this.#assertLifecycle(lifecycle)
    }
    let cleanupError
    if (grant && this.#activeRuns.get(grant.sessionId!) === grant.runId) {
      try {
        await this.cancel(grant.runId!)
        if (this.#activeRuns.get(grant.sessionId!) === grant.runId) {
          throw new Error('Revoked run remained active after cancellation')
        }
      } catch (error) {
        cleanupError = error
      }
    }
    if (revokeError && cleanupError) {
      throw new Error(`Adapter revocation failed: ${(revokeError as Error).message}; Revocation cleanup failed: ${(cleanupError as Error).message}`)
    }
    if (revokeError) throw revokeError
    if (cleanupError) throw new Error(`Revocation cleanup failed: ${(cleanupError as Error).message}`)
    this.#assertLifecycle(lifecycle)
    return result
  }
}

/** Normalize transport parameters into ProductCore's positional or object signatures. */
export function invokeProductMethod(core: ProductCore, method: string, params: TransportParams = {}) {
  switch (method) {
    case 'listSessions': return core.listSessions(params.cursor, params.limit)
    case 'getSession': return core.getSession(params.sessionId!, params.afterSeq)
    case 'historyPage': return core.historyPage(params.sessionId!, params.afterSeq!, params.limit)
    case 'cancel': return core.cancel(params.runId!)
    case 'getCapabilities': return core.getCapabilities()
    case 'createSession':
    case 'resumeSession':
    case 'submitPrompt':
    case 'queuePrompt':
    case 'resolveApproval':
    case 'revokeGrant':
    case 'getConfigOptions':
    case 'setConfigOption': return core[method](params as PromptInput & { requestId: string; decision: ApprovalDecision })
    default: throw new Error(`Unknown product method: ${method}`)
  }
}
