/** Workspace-scoped memory behavior: authorization, isolation, denial, and deletion. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import {
  registerMemoryTools,
  type MemoryRecord,
} from '../packages/delta/memory/src/workspace-memory-tools.ts'

type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** In-memory KvTable with the synchronous reads the memory tools rely on. */
function memoryTable(): KvTable<string, MemoryRecord> {
  const records = new Map<string, MemoryRecord>()
  return {
    get: (key: string) => records.get(key),
    entries: () => [...records.entries()][Symbol.iterator](),
    keys: () => [...records.keys()][Symbol.iterator](),
    get size() { return records.size },
    put: async (key: string, value: MemoryRecord) => { records.set(key, value) },
    delete: async (key: string) => records.delete(key),
  } as unknown as KvTable<string, MemoryRecord>
}

/** Mount the real memory tools against isolated workspaces and a stub approval service. */
async function harness(outcome: ApprovalOutcome = 'allowed-once') {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const table = memoryTable()
  const approvals: string[] = []
  ctx.provide('workspaceRegistry', {
    get: (id: string) => {
      const names: Record<string, string> = { 'ws-a': 'Workspace A', 'ws-b': 'Workspace B' }
      if (names[id] === undefined) return undefined
      return { title: names[id], sessionIds: [`session-${id}`] }
    },
  } as never)
  ctx.provide('approval', {
    requiresApprovalForEveryTool: () => false,
    request: async ({ toolName }: { toolName: string }) => {
      approvals.push(toolName)
      return outcome
    },
  } as never)
  let id = 0
  registerMemoryTools(ctx, table, () => `memory-${++id}`, () => 1000 + id)
  const agent = { session: { id: 'session-ws-a' } } as unknown as Agent
  let call = 0
  const callTool = async (name: string, args: unknown): Promise<ToolExecutionResult> => executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`call-${++call}`),
    name,
    arguments: args,
    agent,
  })
  return { ctx, table, approvals, callTool }
}

function value(result: ToolExecutionResult): Record<string, unknown> {
  expect(result.isError).toBe(false)
  return result.value as Record<string, unknown>
}

describe('workspace memory tools', () => {
  it('saves an authorized preference and retrieves it only in the same workspace', async () => {
    const { table, callTool, approvals } = await harness()
    expect(value(await callTool('memory_save', {
      workspace_id: 'ws-a', kind: 'preference', text: 'prefers markdown reports',
    }))).toMatchObject({ status: 'saved', memory_id: 'memory-1' })
    expect(table.size).toBe(1)
    const found = value(await callTool('memory_search', { workspace_id: 'ws-a', query: 'markdown' }))
    expect(found).toMatchObject({ status: 'success', total: 1 })
    expect((found['memories'] as Array<{ text: string }>)[0]?.text).toBe('prefers markdown reports')
    expect(approvals).toEqual(['memory_save', 'memory_search'])
  })

  it('denies access to a workspace the agent session does not belong to', async () => {
    const { callTool } = await harness()
    const denied = await callTool('memory_search', { workspace_id: 'ws-b' })
    expect(denied.isError).toBe(true)
    expect(denied.error?.message).toContain('Workspace access denied')
  })

  it('does not persist a memory when the user rejects the save request', async () => {
    const { table, callTool } = await harness('rejected')
    expect(value(await callTool('memory_save', {
      workspace_id: 'ws-a', kind: 'fact', text: 'unauthorized fact',
    }))).toMatchObject({ status: 'denied' })
    expect(table.size).toBe(0)
  })

  it('forgets a memory and removes it from later searches', async () => {
    const { callTool } = await harness()
    const saved = value(await callTool('memory_save', {
      workspace_id: 'ws-a', kind: 'decision', text: 'use deterministic workflow',
    }))
    const memoryId = saved['memory_id']
    expect(value(await callTool('memory_forget', { workspace_id: 'ws-a', memory_id: memoryId })))
      .toMatchObject({ status: 'forgotten' })
    const later = value(await callTool('memory_search', { workspace_id: 'ws-a', query: 'deterministic' }))
    expect(later).toMatchObject({ status: 'success', total: 0 })
  })
})
