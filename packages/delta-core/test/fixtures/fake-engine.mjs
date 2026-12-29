import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { operationHashOf } from '../../src/security.mjs'

const CAPABILITIES = [
  { id: 'session.list', status: 'supported' },
  { id: 'session.get', status: 'supported' },
  { id: 'session.history', status: 'supported' },
  { id: 'session.create', status: 'supported' },
  { id: 'session.resume', status: 'supported' },
  { id: 'session.queue', status: 'supported', limits: { persistence: false, maxPending: 16 } },
  { id: 'session.steer', status: 'unsupported', reason: 'fake kernel has no mid-turn steering' },
  { id: 'session.submit', status: 'supported' },
  { id: 'run.cancel', status: 'supported' },
  { id: 'approval.resolve', status: 'supported' },
  { id: 'approval.revoke', status: 'supported', limits: { scope: 'pending-local-grant' } },
  { id: 'model.config', status: 'supported', limits: { choices: 'opaque provider/model options' } },
  { id: 'tool.basic', status: 'supported' },
  { id: 'workspace.terminal', status: 'unsupported', reason: 'fake kernel has no terminal capability' },
  { id: 'office.preview', status: 'temporarily-unavailable', reason: 'fake kernel document converter is not configured' },
]

export class FakeProductKernel {
  constructor({ sideEffectRoot } = {}) {
    this.kernelId = 'fake-product-kernel'
    this.sideEffectRoot = sideEffectRoot
    this.revokedGrants = new Set()
    this.capabilities = CAPABILITIES.map(item => ({ ...item }))
    this.#emit = () => {}
  }

  #emit
  #sessions = new Map()
  #pending = new Map()
  #nextSession = 0

  setCapability(id, status, reason) {
    const entry = this.capabilities.find(item => item.id === id)
    if (!entry) throw new Error(`Unknown fake capability: ${id}`)
    entry.status = status
    entry.reason = reason
  }

  async initialize() {
    return { kernelId: this.kernelId, capabilities: this.capabilities }
  }

  start(emit) {
    this.#emit = emit
  }

  stop() {
    this.#emit = () => {}
  }

  #session(sessionId) {
    const state = this.#sessions.get(sessionId)
    if (!state) throw new Error(`Fake kernel has no session: ${sessionId}`)
    return state
  }

  #event(sessionId, type, payload, runId) {
    const state = this.#session(sessionId)
    const event = Object.freeze({
      contractVersion: '0.1.0',
      sessionId,
      runId,
      eventId: `${sessionId}:${state.seq + 1}`,
      seq: state.seq + 1,
      type,
      payload,
      occurredAt: new Date().toISOString(),
    })
    state.seq = event.seq
    state.events.push(event)
    this.#emit(event)
    return event
  }

  /** Test helper: append a durable event and deliver it once. */
  emitDurable(sessionId, type, payload, runId) {
    return this.#event(sessionId, type, payload, runId)
  }

  /** Test helper: deliver an arbitrary event without appending to the durable log. */
  emitRaw(event) {
    this.#emit(event)
  }

  /** Emit a product-level error through the kernel sequence to avoid local seq collisions. */
  emitSessionError({ sessionId, code, message, retryable, runId }) {
    return this.#event(sessionId, 'error', { code, message, retryable: retryable === true }, runId)
  }

  async listSessions() {
    return {
      sessions: [...this.#sessions.values()].map(state => ({
        sessionId: state.sessionId,
        seq: state.seq,
        cwd: state.cwd,
      })),
    }
  }

  async getSession(sessionId, afterSeq = 0) {
    const state = this.#session(sessionId)
    return { sessionId, events: state.events.filter(event => event.seq > afterSeq) }
  }

  historyPage(sessionId, afterSeq, limit) {
    const state = this.#session(sessionId)
    return state.events.filter(event => event.seq > afterSeq).slice(0, limit ?? 100)
  }

  async createSession({ cwd, requestId }) {
    const sessionId = `fake-session-${++this.#nextSession}`
    this.#sessions.set(sessionId, {
      sessionId,
      cwd,
      requestId,
      seq: 0,
      events: [],
      configOptions: [{ id: 'model', name: 'Model', currentValue: 'fixture-a', options: [
        { value: 'fixture-a', name: 'Fixture A' },
        { value: 'fixture-b', name: 'Fixture B' },
      ] }],
    })
    return { sessionId, capabilities: this.capabilities }
  }

  getConfigOptions(sessionId) {
    const state = this.#session(sessionId)
    return { sessionId, configOptions: state.configOptions }
  }

  async setConfigOption({ sessionId, configId, value }) {
    const state = this.#session(sessionId)
    if (configId !== 'model') throw new Error(`Unknown config option: ${configId}`)
    if (!state.configOptions[0].options.some(option => option.value === value)) {
      throw new Error(`Unsupported model option: ${JSON.stringify(value)}`)
    }
    state.configOptions = [{ ...state.configOptions[0], currentValue: value }]
    return { sessionId, configOptions: state.configOptions }
  }

  async resumeSession({ sessionId, cwd }) {
    const state = this.#sessions.get(sessionId)
    if (!state) throw new Error(`Unknown session: ${sessionId}`)
    if (cwd !== undefined && state.cwd !== undefined && cwd !== state.cwd) throw new Error('Session cwd does not match')
    return { sessionId, capabilities: this.capabilities }
  }

  async submitPrompt({ sessionId, requestId, runId, prompt, verifyGrant }) {
    if (this.failNextSubmit) {
      const message = this.failNextSubmit
      this.failNextSubmit = undefined
      throw new Error(message)
    }
    const state = this.#session(sessionId)
    const messageId = `message:${requestId}`
    this.#event(sessionId, 'message.delta', { messageId, role: 'assistant', delta: 'working' }, runId)
    this.#event(sessionId, 'message.commit', {
      messageId,
      role: 'assistant',
      content: [{ type: 'text', text: 'working' }],
    }, runId)

    const toolCallId = `tool:${requestId}`
    const target = this.sideEffectRoot ? `${this.sideEffectRoot}/side-effect.marker` : `memory:${requestId}`
    const operationHash = operationHashOf({ toolName: 'fs.write', target, arguments: { prompt } })
    this.#event(sessionId, 'tool.request', {
      toolCallId, toolName: 'fs.write', kind: 'fs', arguments: { target }, operationHash,
    }, runId)
    const approvalRequestId = `${sessionId}:${requestId}`
    this.#event(sessionId, 'approval.request', {
      approvalId: `approval:${approvalRequestId}`,
      requestId: approvalRequestId,
      toolCallId,
      scope: 'fs.write',
      target,
      operationHash,
      expiresAt: Date.now() + 60_000,
    }, runId)
    this.#pending.set(runId, { sessionId, requestId: approvalRequestId, runId, toolCallId, target, operationHash, verifyGrant })
    return { acceptedSeq: state.seq, promptRequestId: requestId }
  }

  async resolveApproval({ requestId, decision, grantId }) {
    const pending = [...this.#pending.values()].find(item => item.requestId === requestId)
    if (!pending) throw new Error(`Unknown pending approval: ${requestId}`)
    const allowed = decision === 'allow_once'
      && pending.verifyGrant({ grantId, requestId, runId: pending.runId, operationHash: pending.operationHash })
    if (allowed && this.sideEffectRoot) {
      mkdirSync(dirname(pending.target), { recursive: true })
      writeFileSync(pending.target, 'side-effect\n')
    }
    this.#event(pending.sessionId, 'tool.finish', {
      toolCallId: pending.toolCallId,
      status: allowed ? 'ok' : 'denied',
      result: allowed ? { written: true } : undefined,
      error: allowed ? undefined : 'not approved',
    }, pending.runId)
    this.#event(pending.sessionId, 'run.state', {
      runId: pending.runId,
      state: allowed ? 'idle' : 'cancelled',
    }, pending.runId)
    this.#pending.delete(pending.runId)
    return { accepted: allowed, decision: allowed ? 'allow_once' : decision }
  }

  async revokeGrant({ grantId }) {
    if (this.failRevoke) {
      const message = this.failRevoke
      this.failRevoke = undefined
      throw new Error(message)
    }
    this.revokedGrants.add(grantId)
    return { revoked: true, grantId }
  }

  async cancel(runId) {
    const pending = this.#pending.get(runId)
    if (!pending) return { terminalState: 'idle' }
    this.#event(pending.sessionId, 'tool.finish', {
      toolCallId: pending.toolCallId, status: 'cancelled', error: 'cancelled',
    }, runId)
    this.#event(pending.sessionId, 'run.state', { runId, state: 'cancelled' }, runId)
    this.#pending.delete(runId)
    return { terminalState: 'cancelled' }
  }
}
