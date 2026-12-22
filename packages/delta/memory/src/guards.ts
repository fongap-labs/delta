/** Shared workspace authorization, approval, and argument guards for Delta memory capabilities. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-user-approval'

/** Bilingual reason shown in the approval prompt. */
export type DisplayReason = { en: string; zh: string }

/** Caller identity plus optional call id and cancellation signal. */
export type ApprovalExec = { agent: Agent; callId?: ToolCallId; signal: AbortSignal }

/** Closed set of approval outcomes a tool may report. */
export type ApprovalOutcome = 'allowed-once' | 'denied' | 'cancelled' | 'unavailable'

/**
 * Interpolate a bilingual approval reason with caller-visible values.
 * @param english - English template with `{key}` placeholders
 * @param chinese - Chinese template with `{key}` placeholders
 * @param values - replacement values keyed by placeholder name
 * @returns the interpolated English and Chinese reason
 */
export function approvalText(english: string, chinese: string, values: Readonly<Record<string, string>>): DisplayReason {
  const interpolate = (template: string) => template.replace(
    /\{([^{}]+)\}/gu,
    (match, key: string) => values[key] ?? match,
  )
  return { en: interpolate(english), zh: interpolate(chinese) }
}

/**
 * Require an agent that belongs to the addressed workspace.
 * @param ctx - host context owning the workspace registry
 * @param workspaceId - requested workspace identifier
 * @param agent - calling agent, or undefined when the tool has none
 * @returns the addressed workspace
 */
export function requireWorkspace(ctx: Context, workspaceId: string, agent: Agent | undefined): Workspace {
  if (agent === undefined) throw new Error('Memory tools require an active agent')
  const workspace = ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
  if (workspace === undefined || !workspace.sessionIds.includes(agent.session.id)) {
    throw new Error('Workspace access denied')
  }
  return workspace
}

/**
 * Normalize the approval service outcome into the tool's closed status set.
 * @param outcome - raw approval service outcome
 * @returns the closed non-approval status
 */
export function deniedStatus(outcome: string): ApprovalOutcome {
  if (outcome === 'cancelled') return 'cancelled'
  if (outcome === 'unavailable') return 'unavailable'
  return 'denied'
}

/**
 * Ask for one-time approval with the exact content the user will authorize.
 * @param ctx - host context owning the approval service
 * @param exec - approval execution identity of the calling agent
 * @param toolName - registered tool name shown to the approver
 * @param reason - one-line English purpose shown to the approver
 * @param displayReason - bilingual prompt text
 * @returns the approval outcome
 */
export async function requestApproval(
  ctx: Context,
  exec: ApprovalExec,
  toolName: string,
  reason: string,
  displayReason: DisplayReason,
): Promise<ApprovalOutcome> {
  const outcome = await ctx.approval.request({
    agent: exec.agent,
    toolName,
    ...(exec.callId === undefined ? {} : { callId: exec.callId }),
    reason,
    displayReason,
    signal: exec.signal,
  }) as string
  return outcome === 'allowed-once' ? 'allowed-once' : deniedStatus(outcome)
}

/**
 * Re-check workspace ownership under the write lock and return the addressed entry.
 * @param ctx - host context owning the workspace registry.
 * @param exec - approval execution identity of the calling agent.
 * @param table - key-value table backing the tool.
 * @param workspaceId - bounded workspace identifier from the tool arguments.
 * @param entryId - bounded entry identifier from the tool arguments.
 * @returns the current entry when it still belongs to the workspace.
 */
export function currentWorkspaceEntry<T extends { workspaceId: string }, K extends string>(
  ctx: Context, exec: ApprovalExec, table: { get(key: K): T | undefined }, workspaceId: string, entryId: K,
): T | undefined {
  exec.signal.throwIfAborted()
  requireWorkspace(ctx, workspaceId, exec.agent)
  const current = table.get(entryId)
  return current === undefined || current.workspaceId !== workspaceId ? undefined : current
}

/**
 * Serialize writes so approval-time and commit-time ownership checks cannot interleave.
 * @param operation - write to run after the previous one settles
 * @param writeTail - shared tail promise of the owning table
 * @returns the operation result
 */
export function serialize<T>(operation: () => Promise<T>, writeTail: { value: Promise<void> }): Promise<T> {
  const result = writeTail.value.then(operation)
  writeTail.value = result.then(() => undefined, () => undefined)
  return result
}

/**
 * Output envelope shared by the memory and knowledge query tools.
 * @param properties - per-entry field schemas.
 * @returns one object schema holding a status and an entries array.
 */
export function entriesEnvelope<const P extends ParameterSchemaSpec>(properties: P): ParameterSchemaSpec {
  return {
    type: 'object' as const,
    additionalProperties: false as const,
    properties: {
      status: { type: 'string' as const, enum: ['success', 'denied', 'cancelled', 'unavailable'] as const, required: true as const },
      entries: {
        type: 'array' as const,
        items: { type: 'object' as const, additionalProperties: false as const, properties },
      },
    },
  }
}

/**
 * Require the workspace, resolve one existing entry, and request its write approval.
 * @param ctx - host context owning the workspace registry and approval service.
 * @param exec - approval execution identity of the calling agent.
 * @param entry - the addressed entry, or undefined when it does not exist.
 * @param workspaceId - bounded workspace identifier from the tool arguments.
 * @param toolName - registered tool name shown to the approver.
 * @param reason - one-line English purpose shown to the approver.
 * @param approval - bilingual approval prompt templates.
 * @returns the approved entry, or the non-approval status to return unchanged.
 */
export async function approveExistingEntry<T extends { workspaceId: string; subject: string }>(
  ctx: Context,
  exec: ApprovalExec,
  entry: T | undefined,
  workspaceId: string,
  toolName: string,
  reason: string,
  approval: { en: string; zh: string },
): Promise<{ status: 'not_found' | Exclude<ApprovalOutcome, 'allowed-once'> } | { entry: T }> {
  const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
  if (entry === undefined || entry.workspaceId !== workspaceId) return { status: 'not_found' }
  const outcome = await requestApproval(ctx, exec, toolName, reason,
    approvalText(approval.en, approval.zh, { workspace: workspace.title, subject: entry.subject }))
  if (outcome !== 'allowed-once') return { status: outcome }
  exec.signal.throwIfAborted()
  return { entry }
}

/**
 * Whether a caller-supplied value is one of the accepted memory kinds.
 * @param value - candidate kind
 * @returns true when the value is a memory kind
 */
export function isMemoryKind(value: string): value is 'fact' | 'preference' | 'decision' {
  return value === 'fact' || value === 'preference' || value === 'decision'
}

/**
 * Validate and bound a caller-supplied string.
 * @param value - raw caller value
 * @param field - field name used in the error
 * @param maximum - maximum accepted length
 * @returns the validated string
 */
export function boundedString(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`Invalid ${field}`)
  }
  return value
}

/**
 * Require the live caller and optional call identity.
 * @param exec - tool execution identity
 * @returns the narrowed approval execution identity
 */
export function approvalExec(exec: { agent?: Agent; callId?: ToolCallId; signal: AbortSignal }): ApprovalExec {
  if (exec.agent === undefined) throw new Error('Memory tools require an active agent')
  return {
    agent: exec.agent,
    ...(exec.callId === undefined ? {} : { callId: exec.callId }),
    signal: exec.signal,
  }
}
