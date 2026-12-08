import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { Context } from '@deepseek-ai/cordis'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import en from './locale/en-US.json' with { type: 'json' }
import zh from './locale/zh-CN.json' with { type: 'json' }

export type MemoryKind = 'fact' | 'preference' | 'decision'

export interface MemoryRecord {
  workspaceId: string
  kind: MemoryKind
  text: string
  createdAt: number
  updatedAt: number
  sourceSessionId: string
}

type MemoryTable = KvTable<string, MemoryRecord>
type DisplayReason = { en: string; zh: string }
type ApprovalExec = { agent: Agent; callId?: ToolCallId; signal: AbortSignal }

function approvalText(
  englishTemplate: string,
  chineseTemplate: string,
  values: Readonly<Record<string, string>>,
): DisplayReason {
  const interpolate = (template: string) => template.replace(
    /\{([^{}]+)\}/gu,
    (match, key: string) => values[key] ?? match,
  )
  return { en: interpolate(englishTemplate), zh: interpolate(chineseTemplate) }
}

export const MAX_MEMORY_TEXT_LENGTH = 2000
export const MAX_MEMORY_QUERY_LENGTH = 200
export const MAX_MEMORIES_PER_WORKSPACE = 500
export const MAX_MEMORY_SEARCH_RESULTS = 10
export const DEFAULT_MEMORY_SEARCH_RESULTS = 5

const MEMORY_SEARCH_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })

function normalizeMemorySearchText(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
}

function memorySearchTerms(normalizedQuery: string): string[] {
  return [...new Set([...MEMORY_SEARCH_SEGMENTER.segment(normalizedQuery)]
    .filter(segment => segment.isWordLike)
    .map(segment => segment.segment))]
}

function requireWorkspace(
  ctx: Context,
  workspaceId: string,
  agent: Agent | undefined,
): Workspace {
  if (agent === undefined) throw new Error('Memory tools require an active agent')
  const workspace = ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
  if (workspace === undefined || !workspace.sessionIds.includes(agent.session.id)) {
    throw new Error('Workspace access denied')
  }
  return workspace
}

function deniedStatus(outcome: 'rejected' | 'cancelled' | 'unavailable'): 'denied' | 'cancelled' | 'unavailable' {
  if (outcome === 'cancelled') return 'cancelled'
  if (outcome === 'unavailable') return 'unavailable'
  return 'denied'
}

async function requestApproval(
  ctx: Context,
  exec: ApprovalExec,
  toolName: string,
  reason: string,
  displayReason: DisplayReason,
): Promise<'allowed-once' | 'denied' | 'cancelled' | 'unavailable'> {
  const outcome = await ctx.approval.request({
    agent: exec.agent,
    toolName,
    ...(exec.callId === undefined ? {} : { callId: exec.callId }),
    reason,
    displayReason,
    signal: exec.signal,
  })
  return outcome === 'allowed-once' ? outcome : deniedStatus(outcome)
}

function serialize<T>(operation: () => Promise<T>, writeTail: { value: Promise<void> }): Promise<T> {
  const result = writeTail.value.then(operation)
  writeTail.value = result.then(() => undefined, () => undefined)
  return result
}

function memoryView(memoryId: string, memory: MemoryRecord) {
  return {
    memory_id: memoryId,
    kind: memory.kind,
    text: memory.text,
    created_at: new Date(memory.createdAt).toISOString(),
    updated_at: new Date(memory.updatedAt).toISOString(),
    source_session_id: memory.sourceSessionId,
  }
}

function renderResult(_args: unknown, value: unknown) {
  const result = value as { status?: string }
  return [{
    type: 'text' as const,
    text: result.status === 'success'
      ? en.output.untrustedMemoryPrefix + JSON.stringify(value)
      : JSON.stringify(value),
  }]
}

function approvalExec(exec: { agent?: Agent; callId?: ToolCallId; signal: AbortSignal }): ApprovalExec {
  if (exec.agent === undefined) throw new Error('Memory tools require an active agent')
  return {
    agent: exec.agent,
    ...(exec.callId === undefined ? {} : { callId: exec.callId }),
    signal: exec.signal,
  }
}

function boundedString(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`Invalid ${field}`)
  }
  return value
}

function validText(value: unknown): string {
  const text = boundedString(value, 'memory text', MAX_MEMORY_TEXT_LENGTH).trim()
  if (text.length === 0) throw new Error('Memory text cannot be blank')
  return text
}

export function registerMemoryTools(
  ctx: Context,
  memories: MemoryTable,
  createId: () => string,
  now: () => number,
): void {
  const writeTail = { value: Promise.resolve() }

  ctx.tools.register(defineTool({
    name: 'memory_save',
    description: en.tools.memorySave.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      kind: { type: 'string', enum: ['fact', 'preference', 'decision'], required: true, description: en.parameters.kind },
      text: { type: 'string', required: true, description: en.parameters.text },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['saved', 'denied', 'cancelled', 'unavailable', 'limit_reached'], required: true },
          memory_id: { type: 'string' },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.memorySave.title, kind: 'edit', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const kind = args.kind
      if (kind !== 'fact' && kind !== 'preference' && kind !== 'decision') {
        throw new Error('Memory kind must be fact, preference, or decision')
      }
      const text = validText(args.text)
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const outcome = await requestApproval(
        ctx,
        exec,
        'memory_save',
        'The agent wants to save a local workspace memory.',
        approvalText(en.approval.save[kind], zh.approval.save[kind], { workspace: workspace.title, text }),
      )
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        let count = 0
        for (const [, memory] of memories.entries()) {
          if (memory.workspaceId === workspaceId) count += 1
        }
        if (count >= MAX_MEMORIES_PER_WORKSPACE) return { status: 'limit_reached' as const }
        const memoryId = createId()
        if (memories.get(memoryId) !== undefined) throw new Error('Generated memory ID already exists')
        const timestamp = now()
        await memories.put(memoryId, {
          workspaceId,
          kind,
          text,
          createdAt: timestamp,
          updatedAt: timestamp,
          sourceSessionId: String(exec.agent.session.id),
        })
        return { status: 'saved' as const, memory_id: memoryId }
      }, writeTail)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'memory_search',
    description: en.tools.memorySearch.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      query: { type: 'string', description: en.parameters.query },
      limit: { type: 'integer', description: en.parameters.limit },
      offset: { type: 'integer', description: en.parameters.offset },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['success', 'denied', 'cancelled', 'unavailable'], required: true },
          total: { type: 'integer' },
          memories: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                memory_id: { type: 'string', required: true },
                kind: { type: 'string', enum: ['fact', 'preference', 'decision'], required: true },
                text: { type: 'string', required: true },
                created_at: { type: 'string', required: true },
                updated_at: { type: 'string', required: true },
                source_session_id: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: en.tools.memorySearch.title, kind: 'read', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const rawQuery = args.query === undefined ? '' : args.query
      if (typeof rawQuery !== 'string') throw new Error('Memory query must be a string')
      if (rawQuery.length > MAX_MEMORY_QUERY_LENGTH) throw new Error('Memory query exceeds the length limit')
      const query = rawQuery.trim()
      const limit = args.limit === undefined ? DEFAULT_MEMORY_SEARCH_RESULTS : args.limit
      const offset = args.offset === undefined ? 0 : args.offset
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_MEMORY_SEARCH_RESULTS) throw new Error('Invalid memory result limit')
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_MEMORIES_PER_WORKSPACE) throw new Error('Invalid memory result offset')
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const outcome = await requestApproval(
        ctx,
        exec,
        'memory_search',
        'The agent wants to read saved memory from a local workspace.',
        approvalText(
          query.length === 0 ? en.approval.search.recent : en.approval.search.matching,
          query.length === 0 ? zh.approval.search.recent : zh.approval.search.matching,
          { workspace: workspace.title, query },
        ),
      )
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      requireWorkspace(ctx, workspaceId, exec.agent)
      const normalizedQuery = normalizeMemorySearchText(query)
      const terms = memorySearchTerms(normalizedQuery)
      const matched = [...memories.entries()]
        .filter(([, memory]) => memory.workspaceId === workspaceId)
        .flatMap(([memoryId, memory]) => {
          const text = normalizeMemorySearchText(`${memory.kind} ${memory.text}`)
          const matchedTerms = terms.filter(term => text.includes(term))
          if (normalizedQuery.length > 0 && matchedTerms.length === 0) return []
          let termOccurrences = 0
          for (const term of matchedTerms) {
            let index = 0
            while ((index = text.indexOf(term, index)) !== -1) {
              termOccurrences += 1
              index += term.length
            }
          }
          return [{
            memoryId,
            memory,
            isPhraseMatch: normalizedQuery.length > 0 && text.includes(normalizedQuery),
            matchedTermCount: matchedTerms.length,
            termOccurrences,
          }]
        })
        .sort((left, right) => Number(right.isPhraseMatch) - Number(left.isPhraseMatch)
          || right.matchedTermCount - left.matchedTermCount
          || right.termOccurrences - left.termOccurrences
          || right.memory.updatedAt - left.memory.updatedAt
          || left.memoryId.localeCompare(right.memoryId))
      return {
        status: 'success' as const,
        total: matched.length,
        memories: matched
          .slice(offset, offset + limit)
          .map(({ memoryId, memory }) => memoryView(memoryId, memory)),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'memory_forget',
    description: en.tools.memoryForget.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      memory_id: { type: 'string', required: true, description: en.parameters.memoryId },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['forgotten', 'not_found', 'changed', 'denied', 'cancelled', 'unavailable'], required: true },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: en.tools.memoryForget.title, kind: 'delete', rawInput: args }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const memoryId = boundedString(args.memory_id, 'memory ID', 128)
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const existing = memories.get(memoryId)
      if (existing === undefined || existing.workspaceId !== workspaceId) return { status: 'not_found' as const }
      const outcome = await requestApproval(
        ctx,
        exec,
        'memory_forget',
        'The agent wants to permanently delete a local workspace memory.',
        approvalText(en.approval.forget, zh.approval.forget, { workspace: workspace.title, text: existing.text }),
      )
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      return serialize(async () => {
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        const current = memories.get(memoryId)
        if (current === undefined || current.workspaceId !== workspaceId) return { status: 'not_found' as const }
        if (current.kind !== existing.kind || current.text !== existing.text || current.updatedAt !== existing.updatedAt) {
          return { status: 'changed' as const }
        }
        return await memories.delete(memoryId)
          ? { status: 'forgotten' as const }
          : { status: 'not_found' as const }
      }, writeTail)
    },
  }))
}