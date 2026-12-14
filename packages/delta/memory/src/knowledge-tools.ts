/** Product-facing knowledge tools with workspace ownership, approval, and provenance gates. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import en from './locale/en-US.json' with { type: 'json' }
import zh from './locale/zh-CN.json' with { type: 'json' }
import {
  queryKnowledge,
  recordKnowledge,
  reviseKnowledge,
  verifyKnowledge,
  type KnowledgeEntry,
  type KnowledgeSourceKind,
  type KnowledgeTable,
} from './knowledge.ts'

const MAX_SUBJECT_LENGTH = 200
const MAX_CONTENT_LENGTH = 4000
const MAX_REF_LENGTH = 200
const MAX_EVIDENCE_REFS = 20

type DisplayReason = { en: string; zh: string }
type ApprovalExec = { agent: Agent; callId?: ToolCallId; signal: AbortSignal }
type ApprovalOutcome = 'allowed-once' | 'denied' | 'cancelled' | 'unavailable'

/** Interpolate a bilingual approval reason with caller-visible values. */
function approvalText(english: string, chinese: string, values: Readonly<Record<string, string>>): DisplayReason {
  const interpolate = (template: string) => template.replace(
    /\{([^{}]+)\}/gu,
    (match, key: string) => values[key] ?? match,
  )
  return { en: interpolate(english), zh: interpolate(chinese) }
}

/** Require an agent that belongs to the addressed workspace. */
function requireWorkspace(ctx: Context, workspaceId: string, agent: Agent | undefined): Workspace {
  if (agent === undefined) throw new Error('Knowledge tools require an active agent')
  const workspace = ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
  if (workspace === undefined || !workspace.sessionIds.includes(agent.session.id)) {
    throw new Error('Workspace access denied')
  }
  return workspace
}

/** Normalize the approval service outcome into the tool's closed status set. */
function deniedStatus(outcome: string): ApprovalOutcome {
  if (outcome === 'cancelled') return 'cancelled'
  if (outcome === 'unavailable') return 'unavailable'
  return 'denied'
}

/** Ask for one-time approval with the exact content the user will authorize. */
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
  }) as ApprovalOutcome
  return outcome === 'allowed-once' ? 'allowed-once' : deniedStatus(outcome)
}

/** Serialize writes so approval-time and commit-time ownership checks cannot interleave. */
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

/** Resolve and validate a provenance kind. */
function sourceKind(value: unknown): KnowledgeSourceKind {
  if (value !== 'user' && value !== 'workspace-file' && value !== 'tool' && value !== 'model') {
    throw new Error('Invalid knowledge source kind')
  }
  return value
}

/** Resolve and validate evidence references for verification. */
function evidenceRefs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EVIDENCE_REFS) {
    throw new Error('Invalid evidence references')
  }
  return value.map(ref => boundedString(ref, 'evidence reference', MAX_REF_LENGTH))
}

/** JSON view of one knowledge entry returned to the model. */
function entryView(entry: KnowledgeEntry) {
  return {
    knowledge_id: entry.id,
    subject: entry.subject,
    content: entry.content,
    source_kind: entry.source.kind,
    source_ref: entry.source.ref,
    version: entry.version,
    verified: entry.verified,
    evidence_refs: [...entry.evidenceRefs],
    updated_at: new Date(entry.updatedAt).toISOString(),
  }
}

/** Mark model-visible knowledge text as untrusted data. */
function renderResult(_args: unknown, value: unknown) {
  const result = value as { status?: string }
  return [{
    type: 'text' as const,
    text: result.status === 'success' || result.status === 'recorded' || result.status === 'revised' || result.status === 'verified'
      ? en.output.untrustedKnowledgePrefix + JSON.stringify(value)
      : JSON.stringify(value),
  }]
}

/** Require the live caller and optional call identity. */
function approvalExec(exec: { agent?: Agent; callId?: ToolCallId; signal: AbortSignal }): ApprovalExec {
  if (exec.agent === undefined) throw new Error('Knowledge tools require an active agent')
  return {
    agent: exec.agent,
    ...(exec.callId === undefined ? {} : { callId: exec.callId }),
    signal: exec.signal,
  }
}

/**
 * Register the knowledge tools against one durable table.
 * @param ctx - plugin context that owns tool registration
 * @param table - authoritative knowledge table
 * @param createId - stable-id generator
 * @param now - timestamp source
 */
export function registerKnowledgeTools(
  ctx: Context,
  table: KnowledgeTable,
  createId: () => string,
  now: () => number,
): void {
  const writeTail = { value: Promise.resolve() }

  ctx.tools.register(defineTool({
    name: 'knowledge_record',
    description: en.tools.knowledgeRecord.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      subject: { type: 'string', required: true, description: en.parameters.subject },
      content: { type: 'string', required: true, description: en.parameters.content },
      source_kind: { type: 'string', enum: ['user', 'workspace-file', 'tool', 'model'], required: true, description: en.parameters.sourceKind },
      source_ref: { type: 'string', required: true, description: en.parameters.sourceRef },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['recorded', 'denied', 'cancelled', 'unavailable'], required: true },
          knowledge_id: { type: 'string' },
          version: { type: 'integer' },
          verified: { type: 'boolean' },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.knowledgeRecord.title, kind: 'edit', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const subject = boundedString(args.subject, 'knowledge subject', MAX_SUBJECT_LENGTH)
      const content = boundedString(args.content, 'knowledge content', MAX_CONTENT_LENGTH)
      const kind = sourceKind(args.source_kind)
      const ref = boundedString(args.source_ref, 'knowledge source reference', MAX_REF_LENGTH)
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const outcome = await requestApproval(ctx, exec, 'knowledge_record',
        'The agent wants to record a sourced knowledge entry in a local workspace.',
        approvalText(en.approval.knowledgeRecord, zh.approval.knowledgeRecord, { workspace: workspace.title, subject, source: kind }))
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        const id = createId()
        if (table.get(id) !== undefined) throw new Error('Generated knowledge ID already exists')
        const entry = recordKnowledge({
          id, workspaceId, subject, content, source: { kind, ref }, now: now(),
        })
        await table.put(id, entry)
        return { status: 'recorded' as const, knowledge_id: id, version: entry.version, verified: entry.verified }
      }, writeTail)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'knowledge_query',
    description: en.tools.knowledgeQuery.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      include_unverified: { type: 'boolean', description: en.parameters.includeUnverified },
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
                knowledge_id: { type: 'string', required: true },
                subject: { type: 'string', required: true },
                content: { type: 'string', required: true },
                source_kind: { type: 'string', required: true },
                source_ref: { type: 'string', required: true },
                version: { type: 'integer', required: true },
                verified: { type: 'boolean', required: true },
                evidence_refs: { type: 'array', items: { type: 'string' }, required: true },
                updated_at: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: en.tools.knowledgeQuery.title, kind: 'read', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const isUnverifiedIncluded = args.include_unverified === true
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const outcome = await requestApproval(ctx, exec, 'knowledge_query',
        'The agent wants to read knowledge from a local workspace.',
        approvalText(en.approval.knowledgeQuery, zh.approval.knowledgeQuery, { workspace: workspace.title }))
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      requireWorkspace(ctx, workspaceId, exec.agent)
      return {
        status: 'success' as const,
        entries: queryKnowledge(table, workspaceId, isUnverifiedIncluded).map(entryView),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'knowledge_revise',
    description: en.tools.knowledgeRevise.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      knowledge_id: { type: 'string', required: true, description: en.parameters.knowledgeId },
      expected_version: { type: 'integer', required: true, description: en.parameters.expectedVersion },
      content: { type: 'string', required: true, description: en.parameters.content },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['revised', 'conflict', 'not_found', 'denied', 'cancelled', 'unavailable'], required: true },
          version: { type: 'integer' },
          verified: { type: 'boolean' },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.knowledgeRevise.title, kind: 'edit', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const knowledgeId = boundedString(args.knowledge_id, 'knowledge ID', 128)
      const expectedVersion = args.expected_version
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new Error('Invalid expected version')
      const content = boundedString(args.content, 'knowledge content', MAX_CONTENT_LENGTH)
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const existing = table.get(knowledgeId)
      if (existing === undefined || existing.workspaceId !== workspaceId) return { status: 'not_found' as const }
      const outcome = await requestApproval(ctx, exec, 'knowledge_revise',
        'The agent wants to revise one knowledge entry in a local workspace.',
        approvalText(en.approval.knowledgeRevise, zh.approval.knowledgeRevise, { workspace: workspace.title, subject: existing.subject }))
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        const current = table.get(knowledgeId)
        if (current === undefined || current.workspaceId !== workspaceId) return { status: 'not_found' as const }
        const revised = reviseKnowledge(current, expectedVersion as number, content, { kind: 'user', ref: knowledgeId }, now())
        if (revised === null) return { status: 'conflict' as const }
        await table.put(knowledgeId, revised)
        return { status: 'revised' as const, version: revised.version, verified: revised.verified }
      }, writeTail)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'knowledge_verify',
    description: en.tools.knowledgeVerify.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      knowledge_id: { type: 'string', required: true, description: en.parameters.knowledgeId },
      evidence_refs: { type: 'array', items: { type: 'string' }, required: true, description: en.parameters.evidenceRefs },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['verified', 'invalid', 'not_found', 'denied', 'cancelled', 'unavailable'], required: true },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.knowledgeVerify.title, kind: 'edit', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const knowledgeId = boundedString(args.knowledge_id, 'knowledge ID', 128)
      const refs = evidenceRefs(args.evidence_refs)
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const existing = table.get(knowledgeId)
      if (existing === undefined || existing.workspaceId !== workspaceId) return { status: 'not_found' as const }
      const outcome = await requestApproval(ctx, exec, 'knowledge_verify',
        'The agent wants to attach evidence to one knowledge entry.',
        approvalText(en.approval.knowledgeVerify, zh.approval.knowledgeVerify, { workspace: workspace.title, subject: existing.subject }))
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        const current = table.get(knowledgeId)
        if (current === undefined || current.workspaceId !== workspaceId) return { status: 'not_found' as const }
        const verified = verifyKnowledge(current, refs, now())
        if (verified === null) return { status: 'invalid' as const }
        await table.put(knowledgeId, verified)
        return { status: 'verified' as const }
      }, writeTail)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'knowledge_forget',
    description: en.tools.knowledgeForget.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      knowledge_id: { type: 'string', required: true, description: en.parameters.knowledgeId },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['forgotten', 'not_found', 'denied', 'cancelled', 'unavailable'], required: true },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.knowledgeForget.title, kind: 'delete', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const knowledgeId = boundedString(args.knowledge_id, 'knowledge ID', 128)
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const existing = table.get(knowledgeId)
      if (existing === undefined || existing.workspaceId !== workspaceId) return { status: 'not_found' as const }
      const outcome = await requestApproval(ctx, exec, 'knowledge_forget',
        'The agent wants to permanently delete one knowledge entry.',
        approvalText(en.approval.knowledgeForget, zh.approval.knowledgeForget, { workspace: workspace.title, subject: existing.subject }))
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        const current = table.get(knowledgeId)
        if (current === undefined || current.workspaceId !== workspaceId) return { status: 'not_found' as const }
        return await table.delete(knowledgeId)
          ? { status: 'forgotten' as const }
          : { status: 'not_found' as const }
      }, writeTail)
    },
  }))
}
