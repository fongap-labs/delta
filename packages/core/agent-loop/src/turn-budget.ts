import type { AgentTurnBudgetConfig } from '@deepseek-ai/dsh-agent'

/**
 * Per-turn execution limits owned by the standard Agent Loop.
 * @module dsh-agent-loop/turn-budget
 */

/** Largest delay accepted by the platform timer without overflow. */
export const MAX_TURN_DURATION_MS = 2_147_483_647

/** Stable failures emitted when a configured turn budget prevents safe work. */
export type AgentTurnBudgetErrorCode =
  | 'AGENT_TOOL_CALL_BUDGET_EXCEEDED'
  | 'AGENT_TURN_OUTPUT_TOKEN_BUDGET_EXCEEDED'
  | 'AGENT_TURN_OUTPUT_TOKEN_USAGE_UNAVAILABLE'

/** Structured, argument-free failure for work denied by a turn budget. */
export class AgentTurnBudgetExceededError extends Error {
  readonly code: AgentTurnBudgetErrorCode

  constructor(code: AgentTurnBudgetErrorCode, message: string) {
    super(message)
    this.name = 'AgentTurnBudgetExceededError'
    this.code = code
  }
}

/** The limits that need mutable accounting inside one turn. */
export type AgentTurnBudgetOptions = AgentTurnBudgetConfig

/** In-memory counters for one durable turn; the Session remains the transcript source. */
export class AgentTurnBudget {
  private readonly options: AgentTurnBudgetOptions
  private outputTokens = 0
  private outputUsageUnavailable = false
  private toolCalls = 0

  constructor(options: AgentTurnBudgetOptions) {
    const limits = [
      ['maxOutputTokensPerTurn', options.maxOutputTokensPerTurn],
      ['maxStepsPerTurn', options.maxStepsPerTurn],
      ['maxToolCallsPerTurn', options.maxToolCallsPerTurn],
    ] as const
    for (const [field, value] of limits) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
        throw new TypeError('agent turn budget ' + field + ' must be a positive safe integer')
      }
    }
    this.options = options
  }

  /** Remaining model output allowance, or undefined when output is unbounded. */
  get remainingOutputTokens(): number | undefined {
    const limit = this.options.maxOutputTokensPerTurn
    if (limit === undefined) return undefined
    if (this.outputBudgetStopReason !== undefined) return 0
    return limit - this.outputTokens
  }

  /** Combine the per-request output cap with the remaining per-turn allowance. */
  limitRequestOutputTokens(requestLimit: number | undefined): number | undefined {
    const remaining = this.remainingOutputTokens
    if (remaining === undefined) return requestLimit
    return requestLimit === undefined ? remaining : Math.min(requestLimit, remaining)
  }

  /** Why the output budget cannot safely admit another model request. */
  get outputBudgetStopReason(): 'limit' | 'usage-unavailable' | undefined {
    if (this.options.maxOutputTokensPerTurn === undefined) return undefined
    if (this.outputUsageUnavailable) return 'usage-unavailable'
    return this.outputTokens >= this.options.maxOutputTokensPerTurn ? 'limit' : undefined
  }

  /** Whether a stop reason is recorded, read without control-flow narrowing at the caller. */
  hasOutputBudgetStop(): boolean {
    return this.outputBudgetStopReason !== undefined
  }

  /** Whether the next step would exceed the configured per-turn step count. */
  shouldStopBeforeNextStep(completedSteps: number): boolean {
    const limit = this.options.maxStepsPerTurn
    return limit !== undefined && completedSteps >= limit
  }

  /** Add provider-reported output usage, failing closed when it is not exact. */
  recordOutputTokens(value: unknown): void {
    if (this.options.maxOutputTokensPerTurn === undefined) return
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      this.outputUsageUnavailable = true
      return
    }
    const total = this.outputTokens + value
    if (!Number.isSafeInteger(total)) {
      this.outputUsageUnavailable = true
      return
    }
    this.outputTokens = total
  }

  /** Reserve a complete tool batch before dispatch so a batch is never partially run. */
  reserveToolCalls(requested: number): void {
    const limit = this.options.maxToolCallsPerTurn
    if (limit === undefined) return
    if (!Number.isSafeInteger(requested) || requested <= 0) {
      throw new TypeError('agent tool-call reservation must be a positive safe integer')
    }
    if (requested > limit - this.toolCalls) {
      throw new AgentTurnBudgetExceededError(
        'AGENT_TOOL_CALL_BUDGET_EXCEEDED',
        `Agent turn tool-call budget exceeded (limit ${limit}, used ${this.toolCalls}, requested ${requested}).`,
      )
    }
    this.toolCalls += requested
  }

  /** Explain why an unmetered or exhausted turn cannot continue. */
  outputTokenBudgetError(): AgentTurnBudgetExceededError {
    switch (this.outputBudgetStopReason) {
      case 'limit':
        return new AgentTurnBudgetExceededError(
          'AGENT_TURN_OUTPUT_TOKEN_BUDGET_EXCEEDED',
          'Agent turn output-token budget is exhausted.',
        )
      case 'usage-unavailable':
        return new AgentTurnBudgetExceededError(
          'AGENT_TURN_OUTPUT_TOKEN_USAGE_UNAVAILABLE',
          'Agent turn stopped because exact output-token usage is unavailable.',
        )
      default:
        throw new Error('agent output-token budget has not stopped the turn')
    }
  }
}
