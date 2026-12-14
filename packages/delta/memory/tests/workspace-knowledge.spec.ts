/** G18 acceptance: sourced, versioned, workspace-owned knowledge that never treats model output as fact. */
import { readFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import DeltaMemory from '../packages/delta/memory/src/index.ts'
import {
  queryKnowledge,
  recordKnowledge,
  reviseKnowledge,
  verifyKnowledge,
  type KnowledgeEntry,
  type KnowledgeTable,
} from '../packages/delta/memory/src/knowledge.ts'
import { registerKnowledgeTools } from '../packages/delta/memory/src/knowledge-tools.ts'

type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Minimal authoritative table for the capability and its tools. */
function knowledgeTable(): KnowledgeTable {
  const records = new Map<string, KnowledgeEntry>()
  return {
    get: (id: string) => records.get(id),
    entries: () => [...records.entries()][Symbol.iterator](),
    put: async (id: string, value: KnowledgeEntry) => { records.set(id, value) },
    delete: async (id: string) => records.delete(id),
  } as unknown as KvTableCompat
}

/** Structural alias so the test fixture can narrow the full table interface. */
type KvTableCompat = KnowledgeTable

/** Mount the real tools against isolated workspaces and a stub approval service. */
async function harness(outcome: ApprovalOutcome = 'allowed-once') {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const table = knowledgeTable()
  ctx.provide('workspaceRegistry', {
    get: (id: string) => {
      const names: Record<string, string> = { 'ws-a': 'Workspace A', 'ws-b': 'Workspace B' }
      if (names[id] === undefined) return undefined
      return { title: names[id], sessionIds: [`session-${id}`] }
    },
  } as never)
  ctx.provide('approval', {
    requiresApprovalForEveryTool: () => false,
    request: async () => outcome,
  } as never)
  let id = 0
  registerKnowledgeTools(ctx, table, () => `knowledge-${++id}`, () => 1000 + id)
  const agent = { session: { id: 'session-ws-a' } } as unknown as Agent
  let call = 0
  const callTool = async (name: string, args: unknown): Promise<ToolExecutionResult> => executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`call-${++call}`),
    name,
    arguments: args,
    agent,
  })
  return { ctx, table, callTool }
}

function value(result: ToolExecutionResult): Record<string, unknown> {
  expect(result.isError, JSON.stringify(result.error ?? result.content)).toBe(false)
  return result.value as Record<string, unknown>
}

describe('knowledge capability logic', () => {
  it('records model output as unverified and user statements as facts', () => {
    const model = recordKnowledge({
      id: 'k-model', workspaceId: 'ws-a', subject: 'draft', content: 'the sky is green',
      source: { kind: 'model', ref: 'turn-1' }, now: 10,
    })
    const user = recordKnowledge({
      id: 'k-user', workspaceId: 'ws-a', subject: 'preference', content: 'use markdown',
      source: { kind: 'user', ref: 'turn-2' }, now: 11,
    })
    expect(model).toMatchObject({ version: 1, verified: false })
    expect(user).toMatchObject({ version: 1, verified: true })
  })

  it('enforces version-checked revision and evidence-bound verification', () => {
    const original = recordKnowledge({
      id: 'k1', workspaceId: 'ws-a', subject: 'fact', content: 'old',
      source: { kind: 'user', ref: 'u1' }, now: 10,
    })
    expect(reviseKnowledge(original, 2, 'wrong', { kind: 'user', ref: 'u2' }, 20)).toBeNull()
    const revised = reviseKnowledge(original, 1, 'new', { kind: 'model', ref: 'm1' }, 20)
    expect(revised).toMatchObject({ version: 2, verified: false })
    expect(verifyKnowledge(revised!, [], 30)).toBeNull()
    expect(verifyKnowledge(revised!, ['doc#section'], 30)).toMatchObject({
      verified: true, evidenceRefs: ['doc#section'],
    })
  })

  it('excludes unverified entries from the default workspace query', async () => {
    const table = knowledgeTable()
    await table.put('a', recordKnowledge({
      id: 'a', workspaceId: 'ws-a', subject: 'fact', content: 'verified',
      source: { kind: 'workspace-file', ref: 'a.md' }, now: 2,
    }))
    await table.put('b', recordKnowledge({
      id: 'b', workspaceId: 'ws-a', subject: 'guess', content: 'unverified',
      source: { kind: 'model', ref: 'turn' }, now: 3,
    }))
    await table.put('c', recordKnowledge({
      id: 'c', workspaceId: 'ws-b', subject: 'other', content: 'foreign',
      source: { kind: 'user', ref: 'u' }, now: 4,
    }))
    expect(queryKnowledge(table, 'ws-a').map(entry => entry.id)).toEqual(['a'])
    expect(queryKnowledge(table, 'ws-a', true).map(entry => entry.id)).toEqual(['b', 'a'])
  })
})

describe('knowledge product tools', () => {
  it('records a sourced entry, hides model output by default, then verifies it with evidence', async () => {
    const { callTool } = await harness()
    const recorded = value(await callTool('knowledge_record', {
      workspace_id: 'ws-a', subject: 'draft', content: 'the sky is green',
      source_kind: 'model', source_ref: 'turn-1',
    }))
    expect(recorded).toMatchObject({ status: 'recorded', version: 1, verified: false })
    const id = recorded['knowledge_id']
    const hidden = value(await callTool('knowledge_query', { workspace_id: 'ws-a' }))
    expect(hidden).toMatchObject({ status: 'success', entries: [] })
    const reviewed = value(await callTool('knowledge_query', { workspace_id: 'ws-a', include_unverified: true }))
    expect(reviewed['entries']).toHaveLength(1)
    expect(value(await callTool('knowledge_verify', {
      workspace_id: 'ws-a', knowledge_id: id, evidence_refs: ['photo-1'],
    }))).toMatchObject({ status: 'verified' })
    const facts = value(await callTool('knowledge_query', { workspace_id: 'ws-a' }))
    expect((facts['entries'] as Array<{ verified: boolean }>)[0]?.verified).toBe(true)
  })

  it('rejects stale revisions and a workspace the agent does not own', async () => {
    const { callTool } = await harness()
    const recorded = value(await callTool('knowledge_record', {
      workspace_id: 'ws-a', subject: 'fact', content: 'first',
      source_kind: 'user', source_ref: 'u1',
    }))
    const id = recorded['knowledge_id']
    expect(value(await callTool('knowledge_revise', {
      workspace_id: 'ws-a', knowledge_id: id, expected_version: 4, content: 'stale',
    }))).toMatchObject({ status: 'conflict' })
    expect(value(await callTool('knowledge_revise', {
      workspace_id: 'ws-a', knowledge_id: id, expected_version: 1, content: 'second',
    }))).toMatchObject({ status: 'revised', version: 2 })
    const denied = await callTool('knowledge_query', { workspace_id: 'ws-b' })
    expect(denied.isError).toBe(true)
    expect(denied.error?.message).toContain('Workspace access denied')
  })

  it('does not write when approval is rejected and removes entries on forget', async () => {
    const rejected = await harness('rejected')
    expect(value(await rejected.callTool('knowledge_record', {
      workspace_id: 'ws-a', subject: 'draft', content: 'not allowed',
      source_kind: 'user', source_ref: 'u1',
    }))).toMatchObject({ status: 'denied' })
    expect(queryKnowledge(rejected.table, 'ws-a', true)).toHaveLength(0)

    const allowed = await harness()
    const recorded = value(await allowed.callTool('knowledge_record', {
      workspace_id: 'ws-a', subject: 'fact', content: 'temporary',
      source_kind: 'user', source_ref: 'u1',
    }))
    expect(value(await allowed.callTool('knowledge_forget', {
      workspace_id: 'ws-a', knowledge_id: recorded['knowledge_id'],
    }))).toMatchObject({ status: 'forgotten' })
    expect(queryKnowledge(allowed.table, 'ws-a', true)).toHaveLength(0)
  })
})

describe('knowledge plugin assembly', () => {
  it('mounts knowledge tools only when the product enables the capability', async () => {
    const table = knowledgeTable()
    const domains: string[] = []
    for (const enabled of [false, true]) {
      const ctx = new Context()
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      ctx.provide('workspaceRegistry', { get: () => ({ title: 'A', sessionIds: ['session-ws-a'] }) } as never)
      ctx.provide('approval', { requiresApprovalForEveryTool: () => false, request: async () => 'allowed-once' } as never)
      ctx.provide('storageDomain', {
        open: async (spec: { name: string }) => {
          domains.push(spec.name)
          return { table: () => table, close: async () => {} }
        },
      } as never)
      const fiber = await ctx.plugin(DeltaMemory, { enableKnowledge: enabled })
      expect(ctx.tools.get('memory_save')).toBeDefined()
      expect(ctx.tools.get('knowledge_record') !== undefined).toBe(enabled)
      await fiber.dispose()
    }
    expect(domains).toContain('delta_knowledge')
  })

  it('is exposed by the shipped CLI product overlay', () => {
    const patch = readFileSync(new URL('../apps/cli/config/examples/knowledge.yml', import.meta.url), 'utf8')
    expect(patch).toContain("name: '@delta/memory'")
    expect(patch).toContain('enableKnowledge: true')
  })
})
