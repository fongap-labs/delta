export type ApprovalDecision = 'allow_once' | 'deny' | 'cancel'
export type ApprovalStatus = 'pending' | 'denied' | 'cancelled' | 'granted' | 'revoked' | 'consumed'
export type CapabilityStatus = 'supported' | 'unsupported' | 'temporarily-unavailable' | 'unknown'
export const APPROVAL_DECISIONS: ReadonlySet<string> = new Set(['allow_once', 'deny', 'cancel'])
export interface OperationIdentity { toolName?: unknown; target?: unknown; arguments?: unknown }
export interface ApprovalRequest {
  requestId: string
  approvalId: string
  operationHash: string
  expiresAt: number
  sessionId?: string
  runId?: string
  toolCallId?: string
  scope?: string
  target?: unknown
}
interface ApprovalEntry extends ApprovalRequest { status: ApprovalStatus; grantId?: string }
export interface GrantCheck { grantId?: string; requestId?: string; runId?: string; operationHash?: string }
export type ApprovalOutcome = { accepted: true; decision: 'allow_once'; grantId: string } | { accepted: false; decision: 'denied' | 'cancelled' }

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`
}

/** Deterministic 64-bit FNV-1a over canonical JSON, safe in browser and Node. */
export function operationHashOf({ toolName, target, arguments: args }: OperationIdentity = {}) {
  const input = canonicalJson({ toolName: toolName ?? '', target: target ?? '', arguments: args ?? null })
  let high = 0xcbf29ce4
  let low = 0x84222325
  for (let index = 0; index < input.length; index++) {
    const code = input.charCodeAt(index)
    for (const byte of [code & 0xff, (code >> 8) & 0xff]) {
      low ^= byte
      const carry = Math.floor(low / 0x100000000)
      low = (low * 0x000001b3) >>> 0
      high = (high * 0x000001b3 + carry) >>> 0
    }
  }
  return `${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`
}

export class CapabilityError extends Error {
  declare status: CapabilityStatus
  declare capability: string
  declare reason: string | undefined
  constructor(status: CapabilityStatus, id: string, reason?: string) {
    super(`Capability ${id} is ${status}${reason ? `: ${reason}` : ''}`)
    this.name = 'CapabilityError'
    this.status = status
    this.capability = id
    this.reason = reason
  }
}

export class ProductSecurity {
  #approvals = new Map<string, ApprovalEntry>()
  #revoked = new Set<string>()
  #now: () => number

  constructor({ now = () => Date.now() } = {}) {
    this.#now = now
  }

  registerApproval(request: ApprovalRequest) {
    if (!request || typeof request.requestId !== 'string' || typeof request.approvalId !== 'string'
      || typeof request.operationHash !== 'string' || typeof request.expiresAt !== 'number'
      || !Number.isFinite(request.expiresAt)) {
      throw new TypeError('Malformed approval request')
    }
    if (request.expiresAt <= this.#now()) {
      throw new Error('Approval request expired before registration')
    }
    const existing = this.#approvals.get(request.requestId)
    if (existing) {
      if (existing.operationHash !== request.operationHash || existing.runId !== request.runId
        || existing.approvalId !== request.approvalId || existing.sessionId !== request.sessionId) {
        throw new Error('Approval request identity changed; re-request required')
      }
      return { requestId: request.requestId, approvalId: request.approvalId, status: existing.status }
    }
    this.#approvals.set(request.requestId, {
      ...request,
      status: 'pending',
      grantId: undefined,
    })
    return { requestId: request.requestId, approvalId: request.approvalId, status: 'pending' }
  }

  pendingApproval(requestId: string) {
    const entry = this.#approvals.get(requestId)
    if (!entry || entry.status !== 'pending' || entry.expiresAt <= this.#now()) return undefined
    return entry
  }

  decide(requestId: string, decision: ApprovalDecision, { operationHash }: { operationHash?: string } = {}): ApprovalOutcome {
    if (!APPROVAL_DECISIONS.has(decision)) throw new TypeError('Unsupported approval decision')
    const entry = this.#approvals.get(requestId)
    if (!entry) throw new Error(`Unknown approval request: ${requestId}`)
    if (entry.status !== 'pending' || entry.expiresAt <= this.#now()) {
      throw new Error(`Approval request is no longer pending: ${requestId}`)
    }
    if (decision !== 'allow_once') {
      entry.status = decision === 'deny' ? 'denied' : 'cancelled'
      return { accepted: false, decision: entry.status }
    }
    if (operationHash !== undefined && operationHash !== entry.operationHash) {
      entry.status = 'denied'
      throw new Error('Approval operation hash changed; re-request required')
    }
    const grantId = `grant:${entry.requestId}`
    entry.status = 'granted'
    entry.grantId = grantId
    return { accepted: true, decision: 'allow_once', grantId }
  }

  revoke(grantId: string) {
    this.#revoked.add(grantId)
    for (const entry of this.#approvals.values()) {
      if (entry.grantId === grantId) entry.status = 'revoked'
    }
  }

  revokeAll() {
    for (const entry of this.#approvals.values()) {
      if (entry.grantId) this.#revoked.add(entry.grantId)
      if (entry.status === 'pending' || entry.status === 'granted') entry.status = 'revoked'
    }
  }

  revokeRun(runId: string | undefined) {
    if (typeof runId !== 'string' || !runId) return
    for (const entry of this.#approvals.values()) {
      if (entry.runId !== runId) continue
      if (entry.grantId) this.#revoked.add(entry.grantId)
      if (entry.status === 'pending' || entry.status === 'granted') entry.status = 'revoked'
    }
  }

  grantFor(grantId: string) {
    if (typeof grantId !== 'string' || !grantId) return undefined
    for (const entry of this.#approvals.values()) {
      if (entry.grantId !== grantId) continue
      return {
        requestId: entry.requestId,
        approvalId: entry.approvalId,
        sessionId: entry.sessionId,
        runId: entry.runId,
        status: entry.status,
      }
    }
    return undefined
  }

  verifyGrant({ grantId, requestId, runId, operationHash }: GrantCheck = {}) {
    if (typeof grantId !== 'string' || this.#revoked.has(grantId)) return false
    const entry = this.#approvals.get(requestId as string)
    if (!entry || entry.status !== 'granted' || entry.grantId !== grantId) return false
    if (entry.expiresAt <= this.#now()) return false
    if (!runId || entry.runId !== runId || entry.operationHash !== operationHash) return false
    entry.status = 'consumed'
    return true
  }
}
