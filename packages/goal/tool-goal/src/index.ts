/**
 * Model-facing `get_goal`, `create_goal`, and `update_goal` tools over the
 * persisted same-session goal domain.
 * @module @deepseek-ai/dsh-tool-goal
 */

import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { GoalId, GoalRef, GoalView } from '@deepseek-ai/dsh-goal/types'
import { boundContextSummary, createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'tool-goal': { kind: 'tool-goal' } & ContextFormed
  }
}

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { GenericCallView } from '@deepseek-ai/dsh-tools'
import {
  completionAuthority,
  goalToolExecution,
  requireDirectHuman,
} from './authority.ts'
import { verifyDeliverable, type DeliverableRecord } from './deliverable-verification.ts'
import { renderWrapupContext } from './wrapup.ts'

export const name = 'tool-goal'
export const inject = ['agents', 'goals', 'tools', 'systemPrompt']

type ToolGoalLocale = {
  readonly tool: {
    readonly guidance: string
    readonly retirement: string
    readonly getDescription: string
    readonly createDescription: string
    readonly updateDescription: string
    readonly parameters: {
      readonly createObjective: string
      readonly createMaxRounds: string
      readonly createMaxOutputTokens: string
      readonly createMaxToolCalls: string
      readonly createMaxExecutionMs: string
      readonly updateGoalId: string
      readonly updateRevision: string
      readonly updateAction: string
      readonly updateObjective: string
      readonly updateMaxRounds: string
      readonly updateMaxOutputTokens: string
      readonly updateMaxToolCalls: string
      readonly updateMaxExecutionMs: string
      readonly updateBlockedReason: string
      readonly updateVerifiedDeliverable: string
    }
    readonly present: {
      readonly get: string
      readonly create: string
      readonly edit: string
      readonly pause: string
      readonly resume: string
      readonly complete: string
      readonly blocked: string
    }
  }
}

const loadToolGoalLocale = createRequire(import.meta.url)
const toolGoalLocale = loadToolGoalLocale('../locale/en.json') as ToolGoalLocale
const { tool: toolText } = toolGoalLocale


/** Model policy and hard lower bounds for goal-state updates. */
export interface Config {
  /** Minimum admitted goal rounds before the model may self-report `blocked`. */
  blockedAfterConsecutiveRounds?: number
  /** Require a verified deliverable record before a goal may be marked complete. */
  requireVerifiedDeliverable?: boolean
}

/** Schemastery config for the goal-tool policy. */
export const Config: z<Config> = z.object({
  blockedAfterConsecutiveRounds: z.number().step(1).min(1).default(3),
  requireVerifiedDeliverable: z.boolean().default(false),
})

/** Fully materialized tool policy. */
interface ResolvedConfig {
  readonly blockedAfterConsecutiveRounds: number
  readonly requireVerifiedDeliverable: boolean
}

type UpdateAction = 'edit' | 'pause' | 'resume' | 'complete' | 'blocked'

const UPDATE_ACTIONS: UpdateAction[] = ['edit', 'pause', 'resume', 'complete', 'blocked']

const CREATE_DESCRIPTION = toolText.createDescription

const GET_DESCRIPTION = toolText.getDescription

/** Canonical goal-tool output, matching the existing compact Native JSON. */
type GoalToolValue =
  | { goal: null }
  | {
    goal: {
      id: string
      revision: number
      objective: string
      phase: GoalView['phase']
      roundsStarted: number
      maxGoalRounds: number
      maxGoalOutputTokens?: number
      maxGoalToolCalls?: number
      maxGoalExecutionMs?: number
      outputTokensUsed?: number
      outputUsageAvailable?: boolean
      toolCallsUsed?: number
      executionMsUsed?: number
      executionUsageAvailable?: boolean
      blockedReason?: { code: string; message: string }
    }
    activation: GoalView['activation']
  }

const GOAL_VALUE_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        goal: { type: 'null', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        goal: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            id: { type: 'string', required: true },
            revision: { type: 'integer', required: true },
            objective: { type: 'string', required: true },
            phase: { type: 'string', required: true, enum: ['active', 'paused', 'blocked', 'complete'] },
            roundsStarted: { type: 'integer', required: true },
            maxGoalRounds: { type: 'integer', required: true },
            maxGoalOutputTokens: { type: 'integer' },
            maxGoalToolCalls: { type: 'integer' },
            maxGoalExecutionMs: { type: 'integer' },
            outputTokensUsed: { type: 'integer' },
            outputUsageAvailable: { type: 'boolean' },
            toolCallsUsed: { type: 'integer' },
            executionMsUsed: { type: 'integer' },
            executionUsageAvailable: { type: 'boolean' },
            blockedReason: {
              type: 'object',
              additionalProperties: false,
              properties: {
                code: { type: 'string', required: true },
                message: { type: 'string', required: true },
              },
            },
          },
        },
        activation: { type: 'string', required: true, enum: ['armed', 'disarmed'] },
      },
    },
  ],
} as const

/** Render policy guidance with its deployment-selected blocked threshold. */
function guidance(blockedAfter: number): string {
  return toolText.guidance.replaceAll('{blockedAfter}', String(blockedAfter))
}

/** Validate config even when apply is called directly outside Loader normalization. */
function resolveConfig(config: Config): ResolvedConfig {
  const blockedAfter = config.blockedAfterConsecutiveRounds ?? 3
  if (!Number.isSafeInteger(blockedAfter) || blockedAfter < 1) {
    throw new TypeError('blockedAfterConsecutiveRounds must be a positive safe integer')
  }
  return { blockedAfterConsecutiveRounds: blockedAfter, requireVerifiedDeliverable: config.requireVerifiedDeliverable ?? false }
}

/** Whether optional text is meaningful rather than a strict-schema empty filler. */
function hasText(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

/** Whether an optional round cap is meaningful rather than a strict-schema zero filler. */
function hasRoundCap(value: number | undefined): value is number {
  return value !== undefined && value !== 0
}

/** Interpret an explicit unlimited edit as removal; zero remains an omission filler. */
function goalBudgetEdit(value: number | 'unlimited' | undefined): number | null | undefined {
  if (value === 'unlimited') return null
  return value === undefined || value === 0 ? undefined : value
}

/** Build the exact compare-and-set ref from model arguments. */
function goalRef(goalId: string, revision: number): GoalRef {
  if (goalId.length === 0 || goalId !== goalId.trim()
    || !Number.isSafeInteger(revision) || revision < 1) {
    throw new HarnessError(
      'goal_id must be non-empty and revision must be a positive safe integer',
      'GOAL_TOOL_INVALID_UPDATE',
    )
  }
  return { id: brandString<GoalId>(goalId), revision }
}

/** Stable compact model result; activation is an observation, not replay state. */
function goalValue(goal: GoalView | undefined): GoalToolValue {
  if (goal === undefined) return { goal: null }
  return {
    goal: {
      id: goal.id,
      revision: goal.revision,
      objective: goal.objective,
      phase: goal.phase,
      roundsStarted: goal.roundsStarted,
      maxGoalRounds: goal.maxGoalRounds,
      ...goal.maxGoalOutputTokens === undefined ? {} : { maxGoalOutputTokens: goal.maxGoalOutputTokens },
      ...goal.maxGoalToolCalls === undefined ? {} : { maxGoalToolCalls: goal.maxGoalToolCalls },
      ...goal.maxGoalExecutionMs === undefined ? {} : { maxGoalExecutionMs: goal.maxGoalExecutionMs },
      ...goal.maxGoalOutputTokens === undefined ? {} : {
        outputTokensUsed: goal.outputTokensUsed ?? 0,
        outputUsageAvailable: goal.outputUsageAvailable ?? false,
      },
      ...goal.maxGoalToolCalls === undefined ? {} : {
        toolCallsUsed: goal.toolCallsUsed ?? 0,
      },
      ...goal.maxGoalExecutionMs === undefined ? {} : {
        executionMsUsed: goal.executionMsUsed ?? 0,
        executionUsageAvailable: goal.executionUsageAvailable ?? false,
      },
      ...goal.blockedReason === undefined ? {} : {
        blockedReason: { code: goal.blockedReason.code, message: goal.blockedReason.message },
      },
    },
    activation: goal.activation,
  }
}

/** Reusable canonical output declaration for all three goal controls. */
const GOAL_OUTPUT = {
  schema: GOAL_VALUE_SCHEMA,
  render: (_args: unknown, value: GoalToolValue) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

/** Generic, args-only pending presentation shared by the goal tools. */
function present(title: string, kind: 'read' | 'other', rawInput?: unknown): GenericCallView {
  return { card: 'generic', title, kind, ...rawInput === undefined ? {} : { rawInput } }
}

/** Register the three Codex-shaped goal tools and their shared policy section. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  ctx.systemPrompt.section({
    name: 'tool:goal',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GOAL'),
    text: guidance(resolved.blockedAfterConsecutiveRounds),
    retirement: toolText.retirement,
  })

  ctx.tools.register(defineTool({
    name: 'get_goal',
    description: GET_DESCRIPTION,
    parameters: {},
    output: GOAL_OUTPUT,
    execute(_args, exec) {
      const execution = goalToolExecution(ctx, exec)
      return Promise.resolve(goalValue(ctx.goals.get(execution.agent)))
    },
    presentCall: () => present(toolText.present.get, 'read'),
  }))

  ctx.tools.register(defineTool({
    name: 'create_goal',
    description: CREATE_DESCRIPTION,
    parameters: {
      objective: {
        type: 'string',
        required: true,
        description: toolText.parameters.createObjective,
      },
      max_goal_rounds: {
        type: 'number',
        description: toolText.parameters.createMaxRounds,
      },
      max_goal_output_tokens: {
        type: 'number',
        description: toolText.parameters.createMaxOutputTokens,
      },
      max_goal_tool_calls: {
        type: 'number',
        description: toolText.parameters.createMaxToolCalls,
      },
      max_goal_execution_ms: {
        type: 'number',
        description: toolText.parameters.createMaxExecutionMs,
      },
    },
    output: GOAL_OUTPUT,
    execute(args, exec) {
      const execution = goalToolExecution(ctx, exec)
      requireDirectHuman(ctx, execution)
      const goal = ctx.goals.create(execution.agent, {
        objective: args.objective,
        ...args.max_goal_rounds === undefined ? {} : { maxGoalRounds: args.max_goal_rounds },
        ...args.max_goal_output_tokens === undefined ? {} : { maxGoalOutputTokens: args.max_goal_output_tokens },
        ...args.max_goal_tool_calls === undefined ? {} : { maxGoalToolCalls: args.max_goal_tool_calls },
        ...args.max_goal_execution_ms === undefined ? {} : { maxGoalExecutionMs: args.max_goal_execution_ms },
      })
      return Promise.resolve(goalValue(goal))
    },
    presentCall: args => present(toolText.present.create, 'other', args.objective),
  }))

  ctx.tools.register(defineTool({
    name: 'update_goal',
    description: toolText.updateDescription,
    parameters: {
      goal_id: { type: 'string', required: true, description: toolText.parameters.updateGoalId },
      revision: { type: 'number', required: true, description: toolText.parameters.updateRevision },
      action: {
        type: 'string',
        required: true,
        enum: UPDATE_ACTIONS,
        description: toolText.parameters.updateAction,
      },
      objective: { type: 'string', description: toolText.parameters.updateObjective },
      max_goal_rounds: { type: 'number', description: toolText.parameters.updateMaxRounds },
      max_goal_output_tokens: {
        oneOf: [
          { type: 'number' },
          { type: 'string', const: 'unlimited' },
        ],
        description: toolText.parameters.updateMaxOutputTokens,
      },
      max_goal_tool_calls: {
        oneOf: [
          { type: 'number' },
          { type: 'string', const: 'unlimited' },
        ],
        description: toolText.parameters.updateMaxToolCalls,
      },
      max_goal_execution_ms: {
        oneOf: [
          { type: 'number' },
          { type: 'string', const: 'unlimited' },
        ],
        description: toolText.parameters.updateMaxExecutionMs,
      },
      blocked_reason: {
        type: 'string',
        description: toolText.parameters.updateBlockedReason,
      },
      verified_deliverable: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          bytes: { type: 'number', required: true },
          format: { type: 'string', required: true },
          summary: { type: 'string', required: true },
        },
        description: toolText.parameters.updateVerifiedDeliverable,
      },
    },
    output: GOAL_OUTPUT,
    execute(args, exec) {
      const execution = goalToolExecution(ctx, exec)
      const ref = goalRef(args.goal_id, args.revision)
      if (args.action === 'edit') {
        requireDirectHuman(ctx, execution)
        const outputCap = goalBudgetEdit(args.max_goal_output_tokens)
        const toolCap = goalBudgetEdit(args.max_goal_tool_calls)
        const executionCap = goalBudgetEdit(args.max_goal_execution_ms)
        const goal = ctx.goals.edit(execution.agent, ref, {
          ...hasText(args.objective) ? { objective: args.objective } : {},
          ...hasRoundCap(args.max_goal_rounds) ? { maxGoalRounds: args.max_goal_rounds } : {},
          ...outputCap === undefined ? {} : { maxGoalOutputTokens: outputCap },
          ...toolCap === undefined ? {} : { maxGoalToolCalls: toolCap },
          ...executionCap === undefined ? {} : { maxGoalExecutionMs: executionCap },
        })
        return Promise.resolve(goalValue(goal))
      }
      if (args.action === 'pause' || args.action === 'resume') {
        requireDirectHuman(ctx, execution)
        const current = ctx.goals.get(execution.agent)
        if (args.action === 'resume' && current?.id === ref.id && current.revision === ref.revision
          && current.phase === 'paused') {
          throw new HarnessError(
            'the model cannot resume a paused goal; the user must resume it',
            'GOAL_TOOL_RESUME_PAUSED',
          )
        }
        const goal = args.action === 'pause'
          ? ctx.goals.pause(execution.agent, ref)
          : ctx.goals.resume(execution.agent, ref)
        return Promise.resolve(goalValue(goal))
      }
      const authority = completionAuthority(ctx, execution)
      if (args.action === 'blocked'
        && (args.blocked_reason === undefined || args.blocked_reason.trim().length === 0)) {
        throw new HarnessError('blocked_reason is required with action blocked', 'GOAL_TOOL_INVALID_UPDATE')
      }
      if (args.action === 'blocked' && authority.kind === 'goal-round'
        && authority.goal.roundsStarted < resolved.blockedAfterConsecutiveRounds) {
        throw new HarnessError(
          `blocked requires at least ${resolved.blockedAfterConsecutiveRounds} consecutive goal rounds; `
          + `current round is ${authority.goal.roundsStarted}`,
          'GOAL_TOOL_BLOCK_THRESHOLD',
        )
      }
      if (args.action === 'complete' && resolved.requireVerifiedDeliverable) {
        const raw = args.verified_deliverable
        if (raw === undefined) {
          throw new HarnessError(
            'verified_deliverable is required with action complete while verification is enforced',
            'GOAL_TOOL_DELIVERABLE_UNVERIFIED',
          )
        }
        const record: DeliverableRecord = {
          path: raw.path as string,
          bytes: raw.bytes as number,
          format: raw.format as DeliverableRecord['format'],
          summary: raw.summary as string,
        }
        const verification = verifyDeliverable(record)
        if (!verification.verified) {
          const reasons = verification.checks
            .filter(check => !check.passed)
            .map(check => `${check.name}: ${check.reason ?? 'failed'}`)
            .join('; ')
          throw new HarnessError(
            `deliverable verification failed: ${reasons}`,
            'GOAL_TOOL_DELIVERABLE_UNVERIFIED',
          )
        }
      }
      const goal = args.action === 'complete'
        ? ctx.goals.complete(execution.agent, ref)
        : ctx.goals.block(execution.agent, ref, {
          code: 'model-reported',
          message: args.blocked_reason as string,
        })
      if (authority.kind === 'goal-round') {
        exec.deferContext(createUserMessage({
          content: args.action === 'complete'
            ? renderWrapupContext(goal.objective)
            : renderWrapupContext(goal.objective, args.blocked_reason as string),
          source: {
            kind: 'tool-goal',
            form: 'notice',
            summary: boundContextSummary(`${args.action as string}: ${goal.objective}`),
          },
        }))
      }
      return Promise.resolve(goalValue(goal))
    },
    presentCall: args => present(
      toolText.present[args.action],
      'other',
      args.action === 'blocked' && hasText(args.blocked_reason)
        ? args.blocked_reason
        : args.action === 'edit' && hasText(args.objective)
          ? args.objective
          : args.action === 'edit' && hasRoundCap(args.max_goal_rounds) ? args.max_goal_rounds
            : args.action === 'edit' && args.max_goal_output_tokens !== undefined ? args.max_goal_output_tokens
              : args.action === 'edit' && args.max_goal_tool_calls !== undefined ? args.max_goal_tool_calls
                : args.action === 'edit' && args.max_goal_execution_ms !== undefined ? args.max_goal_execution_ms : args.goal_id,
    ),
  }))
}
