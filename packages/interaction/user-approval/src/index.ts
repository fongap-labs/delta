/**
 * Service definition for the approval seam, covering requests, cancellation, audit, and per-session policy. Missing
 * answerers fail closed; session grants apply only to their operation scope in that session.
 * @module @deepseek-ai/dsh-user-approval
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'user-approval': { kind: 'user-approval' } & ContextFormed
  }
}

import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'

declare module '@deepseek-ai/cordis' {
  interface Context {
    approval: ApprovalService
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Authoritative durable policy for Request approval and Full access.
     * Older V4 readers must reject the Session instead of applying a weaker
     * policy. This event is not ignorable.
     */
    'approval/mode': {
      mode: 'request-approval' | 'full-access'
      /** Marks a policy override seeded into a child at delegation. */
      source?: 'delegation'
    }
    /**
     * Legacy and simple approval policy overrides remain log-only, durable,
     * replayable, and never in the model transcript. New Request approval
     * and Full access writes use approval/mode as their authoritative event;
     * historic ask-every and allow payloads remain readable during replay.
     * The last approval mode or policy event is the session's override.
     * `source: 'delegation'` marks an override seeded into a child; an absent
     * source is a runtime switch.
     */
    'approval/policy': {
      policy: ApprovalPolicy
      /** Marks an override seeded into a child at delegation. */
      source?: 'delegation'
    }
  }
}

import { brandString } from '@deepseek-ai/dsh-brand'
import type { ApprovalRequestId } from './types.ts'
import type { ApprovalAuditOutcome, ApprovalDecision, ApprovalOutcome, ApprovalRequestEvent } from './types.ts'

export { ApprovalRequestId } from './types.ts'
export type { ApprovalAuditOutcome, ApprovalDecision, ApprovalOutcome } from './types.ts'

/** Every {@link ApprovalOutcome}, for runtime normalization of answerer returns. */
const OUTCOMES: readonly ApprovalDecision[] = ['allowed-once', 'allowed-session', 'rejected', 'cancelled', 'unavailable']

/**
 * A session's approval policy — what happens to an {@link ApprovalService}
 * ask BEFORE any interactive answerer sees it:
 *
 * - `'ask'` (the default) — ask for approval only when an operation requires it.
 * - `'ask-every'` — ask before dispatching each tool call.
 * - `'allow'` — automatically grant approval requests.
 * - `'never'` — reject approval requests without prompting.
 *
 * With `'ask'` and `'ask-every'`, requests delegate to the composed answerers;
 * with none composed, the chain falls through to the fail-closed `'unavailable'`.
 * The strict headless stance is `'never'`; `'allow'` is reserved for explicit
 * Full access selections.
 */
export type ApprovalPolicy = 'ask' | 'ask-every' | 'allow' | 'never'

/** Every {@link ApprovalPolicy}, for option advertisement and runtime validation of untrusted policy strings. */
export const APPROVAL_POLICIES: readonly ApprovalPolicy[] = ['ask', 'ask-every', 'allow', 'never']

/** Model-facing statement for the deterministic `'never'` policy. */
const NEVER_SENTENCE = 'Approval prompts are disabled in this session: actions that require approval are rejected automatically — do not request sandbox escalation (do not set `sandbox_permissions`).'
/** Model-facing statement for an interactive policy that may still fail closed. */
const ASK_SENTENCE = 'Approval prompts are enabled in this session: operations that require approval may ask through the configured answerers; without an available answerer, the request fails closed.'
/** Model-facing statement for a policy that asks before every tool dispatch. */
const ASK_EVERY_SENTENCE = 'The user must approve every tool call before it runs. Do not describe a tool call as completed until it has been approved and its result is available.'
/** Model-facing statement for explicit Full access. */
const ALLOW_SENTENCE = 'The user granted Full access: do not ask for approval; execute requested operations directly and report their actual results.'
/** Model-facing policy names in switch notices; a bare `never` reads as "approval is never granted". */
const POLICY_NOTICE_NAMES: Readonly<Record<ApprovalPolicy, string>> = {
  ask: 'ask the user for approval',
  'ask-every': 'ask the user before every tool call',
  allow: 'approve operations without prompting',
  never: 'never ask the user for approval',
}

interface ApprovalState {
  policy: ApprovalPolicy | null
  // Mirrors AgentRegistry's turn enclosure without requiring an agent registry.
  turnOpen: boolean
  // User-approved operation scopes survive service and Session restoration.
  sessionGrantKeys: string[]
}

function policyFromApprovalMode(mode: unknown): ApprovalPolicy {
  switch (mode) {
    case 'request-approval': return 'ask-every'
    case 'full-access': return 'allow'
    default: throw new TypeError(`unknown approval mode: ${String(mode)}`)
  }
}

const approvalStateDefinition = {
  key: 'approvalState',
  stateVersion: 2,
  stateSchema: zod.object({
    policy: zod.enum(['ask', 'ask-every', 'allow', 'never']).nullable(),
    turnOpen: zod.boolean(),
    sessionGrantKeys: zod.array(zod.string()),
  }),
  init: (): ApprovalState => ({ policy: null, turnOpen: false, sessionGrantKeys: [] }),
  apply(state: ApprovalState, event: SessionEvent): ApprovalState {
    switch (event.type) {
      case 'approval/mode': {
        const policy = policyFromApprovalMode(event.data.mode)
        return state.policy === policy ? state : { ...state, policy }
      }
      case 'approval/policy':
        return state.policy === event.data.policy ? state : { ...state, policy: event.data.policy }
      case 'approval/decided': {
        const grantKey = event.data.grantKey
        if (event.data.outcome !== 'allowed-session' || grantKey === undefined || state.sessionGrantKeys.includes(grantKey)) {
          return state
        }
        return { ...state, sessionGrantKeys: [...state.sessionGrantKeys, grantKey] }
      }
      case 'turn/start':
        return state.turnOpen ? state : { ...state, turnOpen: true }
      case 'turn/end':
        return state.turnOpen ? { ...state, turnOpen: false } : state
      default:
        return state
    }
  },
} satisfies ProjectionDefinition<'approvalState', ApprovalState>

/**
 * Append one durable event for a session policy override. Invalid values throw
 * before the log changes; projected state follows the committed record.
 * @param session - the session the override belongs to.
 * @param policy - the policy in effect until the next switch.
 * @param source - whether the override was captured at delegation.
 */
export function setApprovalPolicy(session: Session, policy: ApprovalPolicy, source?: 'delegation'): void {
  if (!APPROVAL_POLICIES.includes(policy)) {
    throw new TypeError('approval policy must be one of "ask", "ask-every", "allow", or "never"')
  }
  if (policy === 'ask-every') session.append('approval/mode', { mode: 'request-approval', ...(source ? { source } : {}) })
  else if (policy === 'allow') session.append('approval/mode', { mode: 'full-access', ...(source ? { source } : {}) })
  else session.append('approval/policy', { policy, ...(source ? { source } : {}) })
}

/**
 * Readonly same-process permission question. `callId` links to an already
 * presented tool call, so arguments are not duplicated here.
 */
export interface ApprovalRequest extends ApprovalRequestEvent {
  /**
   * The agent on whose behalf the question is asked. Routes the question (a
   * UI answerer only answers for agents it owns) and receives the audit
   * events on its session log.
   */
  readonly agent: Agent
  /** The tool the question is about (presentation and audit). */
  readonly toolName: string
  /**
   * The exact tool call being decided, when the asker has one — lets a UI
   * attach the prompt to the tool call it already streamed.
   */
  readonly callId?: ToolCallId
  /** The asker's human-readable explanation of WHY it is asking. */
  readonly reason?: string
  /** Stable class of operation covered by a session grant; defaults to `toolName`. */
  readonly approvalScope?: string
  /**
   * Aborting withdraws the question: the request settles `'cancelled'`
   * immediately and a late answer from a still-pending answerer is discarded.
   */
  readonly signal?: AbortSignal
}

/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * The deployment's default {@link ApprovalPolicy} for sessions without an
   * `approval/policy` override — `'ask'` asks only when needed; `'ask-every'`
   * asks before each tool call; `'allow'` grants approval requests; and
   * `'never'` rejects approval requests without prompting.
   */
  readonly policy?: ApprovalPolicy
}

/**
 * Approval service that applies session policy before answerers and logs every
 * ask/outcome pair to the requesting session. It exposes deterministic policy
 * changes to the model through the runtime-context snapshot and switch notices.
 */
export class ApprovalService extends Service {
  static inject = ['sessionProjections']

  static Config: z<Config> = z.object({
    policy: z.union(['ask', 'ask-every', 'allow', 'never'] as const).default('ask'),
  })

  private approvalProjectionHandle!: ProjectionHandle<ApprovalState>
  private readonly callGrants = new WeakMap<Session, Map<ToolCallId, Set<string>>>()
  private readonly pendingScopes = new WeakMap<Session, Map<string, Promise<void>>>()

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'approval')
  }

  protected async [Service.init](): Promise<void> {
    this.approvalProjectionHandle = await this.ctx.sessionProjections.register(approvalStateDefinition)
    // Registration can finish after an unload has started. Do not add effects then.
    if (this.ctx.fiber.uid === null) return

    const effective = (agent: Agent): ApprovalPolicy => this.effectivePolicy(agent.session)

    // The complete current value travels after retained history, so switching
    // policy does not rewrite the stable system-prompt cache prefix.
    await this.ctx.inject(['systemPrompt'], (scope: Context) => {
      scope.systemPrompt.context({
        name: 'approval:policy',
        order: scope.systemPrompt.getContextOrder('APPROVAL_POLICY'),
        text: (context) => {
          const agent = context.agent
          // A bare assemble() (tests, diagnostics) has no session to state.
          if (agent === undefined) return ''
          const policy = effective(agent)
          switch (policy) {
            case 'ask': return ASK_SENTENCE
            case 'ask-every': return ASK_EVERY_SENTENCE
            case 'allow': return ALLOW_SENTENCE
            case 'never': return NEVER_SENTENCE
          }
        },
      })
    })
  }

  /**
   * Switch one live agent's policy and queue the transition for its next model
   * step. Session initialization uses {@link setApprovalPolicy} directly
   * because there is no previously visible policy to change.
   * @param agent - the live agent whose policy is changing.
   * @param policy - the new effective policy.
   */
  setPolicy(agent: Agent, policy: ApprovalPolicy): void {
    const previous = this.effectivePolicy(agent.session)
    if (previous === policy) return
    setApprovalPolicy(agent.session, policy)
    agent.inject(createUserMessage({
      content: [{
        type: 'text',
        text: `The user changed the approval policy from "${POLICY_NOTICE_NAMES[previous]}" to "${POLICY_NOTICE_NAMES[policy]}".`,
      }],
      source: { kind: 'user-approval' },
    }))
  }

  /**
   * Ask the composed answerers to decide one readonly same-process request.
   * The service borrows the request, agent, session, and live signal directly.
   * The request requires an open turn because the audit pair must be enclosed
   * by the durable log's commit/replay boundary; an idle ask rejects before
   * appending anything. The answerer phase always produces an outcome: an
   * aborted signal yields `'cancelled'`, a missing or throwing answerer yields
   * `'unavailable'` (fail closed), and a rogue non-vocabulary return value is
   * normalized to `'unavailable'`. A failure that prevents either audit append
   * from committing still rejects because returning an unlogged decision would
   * violate the pair. Session contains post-commit observer failures, so an
   * authoritative append cannot reject the request or suppress its matching
   * audit event.
   * @param req - the pending decision (agent, tool identity, reason, signal).
   * @returns the closed outcome; `'allowed-once'` is the only grant.
   * @throws when no turn is open or either audit event fails before the session
   *   append commit point.
   */
  async request(req: ApprovalRequest): Promise<ApprovalOutcome> {
    const session = req.agent.session
    if (!this.approvalStateOf(session).turnOpen) {
      throw new Error(
        'approval.request() outside an open turn: the approval/asked + approval/decided audit pair '
        + 'must be turn-enclosed (a bare event between turns is crash-tail garbage on reload). '
        + 'Ask from inside the turn that needs the decision.',
      )
    }
    const id = brandString<ApprovalRequestId>(randomUUID())
    session.append('approval/asked', {
      id,
      toolName: req.toolName,
      ...req.callId !== undefined ? { callId: req.callId } : {},
      ...req.reason !== undefined ? { reason: req.reason } : {},
    })
    const scopeKey = this.scopeKey(req)
    const policy = this.effectivePolicy(session)
    if (policy === 'allow' || policy === 'never') {
      const outcome = await this.decide(req, session)
      this.appendDecision(session, id, outcome)
      return this.resultOf(outcome)
    }

    while (true) {
      if (this.approvalStateOf(session).sessionGrantKeys.includes(scopeKey)) {
        this.appendDecision(session, id, 'allowed-session', scopeKey)
        return 'allowed-once'
      }
      if (req.callId !== undefined && this.callGrants.get(session)?.get(req.callId)?.delete(scopeKey)) {
        session.append('approval/decided', { id, outcome: 'allowed-by-call' })
        return 'allowed-once'
      }

      let pending = this.pendingScopes.get(session)
      if (pending === undefined) {
        pending = new Map()
        this.pendingScopes.set(session, pending)
      }
      const existing = pending.get(scopeKey)
      if (existing !== undefined) {
        await existing
        continue
      }

      const completion = Promise.withResolvers<void>()
      pending.set(scopeKey, completion.promise)
      try {
        const outcome = await this.decide(req, session)
        this.appendDecision(session, id, outcome, outcome === 'allowed-session' ? scopeKey : undefined)
        if (outcome === 'allowed-once' && req.callId !== undefined) {
          this.addCallGrant(session, req.callId, scopeKey)
        }
        return this.resultOf(outcome)
      } finally {
        if (pending.get(scopeKey) === completion.promise) pending.delete(scopeKey)
        completion.resolve()
      }
    }
  }

  /**
   * Whether a session requires a user decision before every tool dispatch.
   * @param session - the session whose effective policy is checked.
   * @returns whether its policy is `'ask-every'`.
   */
  requiresApprovalForEveryTool(session: Session): boolean {
    return this.effectivePolicy(session) === 'ask-every'
  }

  /**
   * Release grants created for one completed tool call.
   * @param session - the exact Session that owns the grant.
   * @param callId - completed tool-call identity.
   * @internal
   */
  finishToolCall(session: Session, callId: ToolCallId): void {
    this.callGrants.get(session)?.delete(callId)
  }

  /**
   * The session's effective policy: its projected override, else the
   * configured default (the schema already defaulted an omitted policy to
   * `'ask'`; the `??` only narrows the optional-input TYPE).
   * @param session - the exact accepted session whose policy applies.
   * @returns the policy every ask for this session resolves under right now.
   */
  private effectivePolicy(session: Session): ApprovalPolicy {
    return this.overrideOf(session) ?? this.config.policy ?? 'ask'
  }

  /**
   * Read the session override without applying the configured default.
   * @param session - session whose log supplies the override.
   * @returns the last logged policy, or `undefined` without one.
   */
  overrideOf(session: Session): ApprovalPolicy | undefined {
    return this.approvalStateOf(session).policy ?? undefined
  }

  private approvalStateOf(session: Session): ApprovalState {
    return this.approvalProjectionHandle.stateOf(session)
  }

  private appendDecision(
    session: Session,
    id: ApprovalRequestId,
    outcome: ApprovalAuditOutcome,
    grantKey?: string,
  ): void {
    session.append('approval/decided', { id, outcome, ...(grantKey !== undefined ? { grantKey } : {}) })
  }

  /**
   * Dispatch the waterfall, contained and raced against the request signal.
   * @param req - the borrowed public request.
   * @param session - the request agent's session used for policy lookup.
   * @returns the normalized closed outcome.
   */
  private async decide(req: ApprovalRequest, session: Session): Promise<ApprovalAuditOutcome> {
    const signal = req.signal
    if (signal?.aborted) return 'cancelled'
    const policy = this.effectivePolicy(session)
    if (policy === 'allow') return 'allowed-by-policy'
    // The 'never' policy is decided HERE, before any dispatch: a listener
    // registered with `prepend: true` after this service mounts would sit
    // ahead of any gate LISTENER, so a listener-shaped gate cannot keep the
    // documented promise that 'never' rejects deterministically regardless
    // of registration order — only the service's own request path can.
    if (policy === 'never') return 'rejected'
    // Preserve the caller's readonly request object identity across the
    // waterfall. `approvalScope` is service-internal and is intentionally not
    // part of the client-safe ApprovalRequestEvent type.
    const event: ApprovalRequestEvent = req
    // Enter the promise chain BEFORE dispatching: a listener that throws
    // SYNCHRONOUSLY (before its first await) must land in the same rejection
    // path as an async one — `Promise.resolve(call())` would let it escape
    // the containment into the caller.
    const answer: Promise<ApprovalDecision> = Promise.resolve().then(
      () => this.ctx.waterfall(
        scopeTarget(req.agent, req.agent), 'approval/request', event,
        () => Promise.resolve<ApprovalDecision>('unavailable'),
      ),
    ).then(
      // Normalize a rogue (non-vocabulary) answerer return to the fail-closed
      // outcome instead of leaking it into callers' closed-union switches.
      outcome => OUTCOMES.includes(outcome) ? outcome : 'unavailable',
      // A throwing answerer must fail the QUESTION closed, not the caller's
      // tool call open — the seam contains its callbacks.
      () => 'unavailable',
    )
    if (signal === undefined) return answer
    return await new Promise<ApprovalDecision>((resolve) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort)
        resolve('cancelled')
      }
      signal.addEventListener('abort', onAbort, { once: true })
      void answer.then((outcome) => {
        signal.removeEventListener('abort', onAbort)
        // After an abort won the race this resolve is a settled-promise no-op:
        // the late answer is discarded by construction.
        resolve(outcome)
      })
    })
  }

  private scopeKey(req: ApprovalRequest): string {
    const rawScope: unknown = req.approvalScope
    const scope = typeof rawScope === 'string' ? rawScope.trim() : ''
    return JSON.stringify([req.toolName, scope === '' ? req.toolName : scope.slice(0, 256)])
  }

  private addCallGrant(session: Session, callId: ToolCallId, scopeKey: string): void {
    let byCall = this.callGrants.get(session)
    if (byCall === undefined) {
      byCall = new Map()
      this.callGrants.set(session, byCall)
    }
    let scopes = byCall.get(callId)
    if (scopes === undefined) {
      scopes = new Set()
      byCall.set(callId, scopes)
    }
    scopes.add(scopeKey)
  }

  private resultOf(outcome: ApprovalAuditOutcome): ApprovalOutcome {
    switch (outcome) {
      case 'allowed-once':
      case 'allowed-session':
      case 'allowed-by-policy':
      case 'allowed-by-call':
        return 'allowed-once'
      case 'rejected':
      case 'cancelled':
      case 'unavailable':
        return outcome
    }
  }
}

export default ApprovalService
