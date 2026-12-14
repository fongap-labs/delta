/** Product-facing experience tools that only persist verified, evidence-backed outcomes. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import en from './locale/en-US.json' with { type: 'json' }
import zh from './locale/zh-CN.json' with { type: 'json' }
import {
  extractExperience,
  queryExperiences,
  recordReuse,
  type ExperienceEntry,
  type ExperienceOutcome,
  type ExperienceTable,
  type VerifiedTaskRecord,
} from './experience.ts'

type DisplayReason = { en: string; zh: string }
type ApprovalExec = { agent: Agent; callId?: ToolCallId; signal: AbortSignal }
type ApprovalOutcome = 'allowed-once' | 'denied' | 'cancelled' | 'unavailable'

/** Interpolate a bilingual approval reason. */
function approvalText(english: string, chinese: string, values: Readonly<Record<string, string>>): DisplayReason {
  const interpolate = (template: string) => template.replace(
    /\{([^{}]+)\}/gu,
    (match, key: string) => values[key] ?? match,
  )
  return { en: interpolate(english), zh: interpolate(chinese) }
}

/** Normalize the approval service outcome into the tool's closed status set. */
function deniedStatus(outcome: string): ApprovalOutcome {
  if (outcome === 'cancelled') return 'cancelled'
  if (outcome === 'unavailable') return 'unavailable'
  return 'denied'
}

/** Ask for one-time approval. */
async function requestApproval(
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

/** Serialize writes so approval-time and commit-time checks cannot interleave. */
function serialize<T>(operation: () => Promise<T>, writeTail: { value: Promise<void> }): Promise<T> {
  const result = writeTail.value.then(operation)
  writeTail.value = result.then(() => undefined, () => undefined)
  return result
}

/** Validate and bound a caller-supplied string. */
function boundedString(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`Invalid ${field}`)
  }
  return value
}

/** Validate an optional string that may be empty, such as a success reason. */
function optionalText(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum) throw new Error(`Invalid ${field}`)
  return value
}

/** JSON view of one experience entry. */
function entryView(entry: ExperienceEntry) {
  return {
    experience_id: entry.id,
    task_ref: entry.taskRef,
    outcome: entry.outcome,
    method: entry.method,
    reason: entry.reason,
    evidence_refs: [...entry.evidenceRefs],
    reuse_count: entry.reuseCount,
    created_at: new Date(entry.createdAt).toISOString(),
  }
}

/** Resolve the live caller and optional call identity. */
function approvalExec(exec: { agent?: Agent; callId?: ToolCallId; signal: AbortSignal }): ApprovalExec {
  if (exec.agent === undefined) throw new Error('Experience tools require an active agent')
  return {
    agent: exec.agent,
    ...(exec.callId === undefined ? {} : { callId: exec.callId }),
    signal: exec.signal,
  }
}

/**
 * Register the experience tools against one durable table.
 * @param ctx - plugin context that owns tool registration
 * @param table - authoritative experience table
 * @param createId - stable-id generator
 * @param now - timestamp source
 */
export function registerExperienceTools(
  ctx: Context,
  table: ExperienceTable,
  createId: () => string,
  now: () => number,
): void {
  const writeTail = { value: Promise.resolve() }

  ctx.tools.register(defineTool({
    name: 'experience_record',
    description: en.tools.experienceRecord.description,
    parameters: {
      task_ref: { type: 'string', required: true, description: en.parameters.taskRef },
      verified: { type: 'boolean', required: true, description: en.parameters.verified },
      outcome: { type: 'string', enum: ['success', 'failure'], required: true, description: en.parameters.outcome },
      method: { type: 'string', required: true, description: en.parameters.method },
      reason: { type: 'string', required: true, description: en.parameters.reason },
      evidence_refs: { type: 'array', items: { type: 'string' }, required: true, description: en.parameters.evidenceRefs },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['recorded', 'rejected_unverified', 'denied', 'cancelled', 'unavailable'], required: true },
          experience_id: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.experienceRecord.title, kind: 'edit', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const taskRef = boundedString(args.task_ref, 'task reference', 200)
      const method = boundedString(args.method, 'experience method', 2000)
      const reason = optionalText(args.reason, 'failure reason', 2000)
      const outcome = args.outcome as ExperienceOutcome
      if (outcome !== 'success' && outcome !== 'failure') throw new Error('Invalid experience outcome')
      if (!Array.isArray(args.evidence_refs) || args.evidence_refs.length === 0) {
        return { status: 'rejected_unverified' as const }
      }
      const evidenceRefs = args.evidence_refs.map(ref => boundedString(ref, 'evidence reference', 200))
      const record: VerifiedTaskRecord = {
        taskRef, verified: args.verified === true, outcome, method, reason, evidenceRefs,
      }
      const candidate = extractExperience(record, '', now())
      if (candidate === null) return { status: 'rejected_unverified' as const }
      const outcomeApproval = await requestApproval(ctx, exec, 'experience_record',
        'The agent wants to extract reusable experience from a verified task.',
        approvalText(en.approval.experienceRecord, zh.approval.experienceRecord, { task: taskRef, method }))
      if (outcomeApproval !== 'allowed-once') return { status: outcomeApproval }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        const id = createId()
        if (table.get(id) !== undefined) throw new Error('Generated experience ID already exists')
        const entry = extractExperience(record, id, now())
        if (entry === null) return { status: 'rejected_unverified' as const }
        await table.put(id, entry)
        return { status: 'recorded' as const, experience_id: id }
      }, writeTail)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'experience_query',
    description: en.tools.experienceQuery.description,
    parameters: {
      outcome: { type: 'string', enum: ['success', 'failure'], description: en.parameters.outcome },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['success', 'denied', 'cancelled', 'unavailable'], required: true },
          entries: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                experience_id: { type: 'string', required: true },
                task_ref: { type: 'string', required: true },
                outcome: { type: 'string', required: true },
                method: { type: 'string', required: true },
                reason: { type: 'string', required: true },
                evidence_refs: { type: 'array', items: { type: 'string' }, required: true },
                reuse_count: { type: 'integer', required: true },
                created_at: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: en.tools.experienceQuery.title, kind: 'read', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const outcome = args.outcome as ExperienceOutcome | undefined
      if (outcome !== undefined && outcome !== 'success' && outcome !== 'failure') throw new Error('Invalid experience outcome')
      const outcomeApproval = await requestApproval(ctx, exec, 'experience_query',
        'The agent wants to read reusable experience from verified tasks.',
        approvalText(en.approval.experienceQuery, zh.approval.experienceQuery, {}))
      if (outcomeApproval !== 'allowed-once') return { status: outcomeApproval }
      exec.signal.throwIfAborted()
      return {
        status: 'success' as const,
        entries: queryExperiences(table, outcome).map(entryView),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'experience_reuse',
    description: en.tools.experienceReuse.description,
    parameters: {
      experience_id: { type: 'string', required: true, description: en.parameters.experienceId },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['reused', 'not_found', 'denied', 'cancelled', 'unavailable'], required: true },
          reuse_count: { type: 'integer' },
        },
      },
      render: (_args, value) => [{ type: 'text' as const, text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.experienceReuse.title, kind: 'edit', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const id = boundedString(args.experience_id, 'experience ID', 128)
      const existing = table.get(id)
      if (existing === undefined) return { status: 'not_found' as const }
      const outcomeApproval = await requestApproval(ctx, exec, 'experience_reuse',
        'The agent wants to record reuse of one verified experience entry.',
        approvalText(en.approval.experienceReuse, zh.approval.experienceReuse, { method: existing.method }))
      if (outcomeApproval !== 'allowed-once') return { status: outcomeApproval }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        const current = table.get(id)
        if (current === undefined) return { status: 'not_found' as const }
        const reused = recordReuse(current)
        await table.put(id, reused)
        return { status: 'reused' as const, reuse_count: reused.reuseCount }
      }, writeTail)
    },
  }))
}
