/** Shared workspace authorization, approval, and argument guards for Delta memory capabilities. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-user-approval'

/** Bilingual reason shown in the approval prompt. */
export type DisplayReason = { en: string; zh: string }

/** Caller identity plus optional call id and cancellation signal. */
export type ApprovalExec = { agent: Agent; callId?: ToolCallId; signal: AbortSignal }

/** Closed set of approval outcomes a tool may report. */
export type ApprovalOutcome = 'allowed-once' | 'denied' | 'cancelled' | 'unavailable'

/** Interpolate a bilingual approval reason with caller-visible values. */
export function approvalText(english: string, chinese: string, values: Readonly<Record<string, string>>): DisplayReason {
  const interpolate = (template: string) => template.replace(
    /\{([^{}]+)\}/gu,
    (match, key: string) => values[key] ?? match,
  )
  return { en: interpolate(english), zh: interpolate(chinese) }
}

/** Require an agent that belongs to the addressed workspace. */
export function requireWorkspace(ctx: Context, workspaceId: string, agent: Agent | undefined): Workspace {
  if (agent === undefined) throw new Error('Memory tools require an active agent')
  const workspace = ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
  if (workspace === undefined || !workspace.sessionIds.includes(agent.session.id)) {
    throw new Error('Workspace access denied')
  }
  return workspace
}

/** Normalize the approval service outcome into the tool's closed status set. */
export function deniedStatus(outcome: string): ApprovalOutcome {
  if (outcome === 'cancelled') return 'cancelled'
  if (outcome === 'unavailable') return 'unavailable'
  return 'denied'
}

/** Ask for one-time approval with the exact content the user will authorize. */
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

/** Serialize writes so approval-time and commit-time ownership checks cannot interleave. */
export function serialize<T>(operation: () => Promise<T>, writeTail: { value: Promise<void> }): Promise<T> {
  const result = writeTail.value.then(operation)
  writeTail.value = result.then(() => undefined, () => undefined)
  return result
}

/** Validate and bound a caller-supplied string. */
export function boundedString(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`Invalid ${field}`)
  }
  return value
}

/** Require the live caller and optional call identity. */
export function approvalExec(exec: { agent?: Agent; callId?: ToolCallId; signal: AbortSignal }): ApprovalExec {
  if (exec.agent === undefined) throw new Error('Memory tools require an active agent')
  return {
    agent: exec.agent,
    ...(exec.callId === undefined ? {} : { callId: exec.callId }),
    signal: exec.signal,
  }
}
