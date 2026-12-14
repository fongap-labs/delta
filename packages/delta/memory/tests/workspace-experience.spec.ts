/** G19 acceptance: experience is extracted only from verified tasks and reusable across them. */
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
  extractExperience,
  queryExperiences,
  recordReuse,
  type ExperienceEntry,
  type ExperienceTable,
} from '../packages/delta/memory/src/experience.ts'
import { registerExperienceTools } from '../packages/delta/memory/src/experience-tools.ts'

/** Minimal authoritative table for the capability and its tools. */
function experienceTable(): ExperienceTable {
  const records = new Map<string, ExperienceEntry>()
  return {
    get: (id: string) => records.get(id),
    entries: () => [...records.entries()][Symbol.iterator](),
    put: async (id: string, value: ExperienceEntry) => { records.set(id, value) },
  }
}

/** Mount the real experience tools with a permissive approval stub. */
async function harness() {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const table = experienceTable()
  ctx.provide('approval', {
    requiresApprovalForEveryTool: () => false,
    request: async () => 'allowed-once',
  } as never)
  let id = 0
  registerExperienceTools(ctx, table, () => `experience-${++id}`, () => 1000 + id)
  const agent = { session: { id: 'session-experience' } } as unknown as Agent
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

describe('experience capability logic', () => {
  it('rejects unverified or evidence-free tasks', () => {
    const base = {
      taskRef: 'task-1', outcome: 'success' as const, method: 'do it', reason: '', evidenceRefs: ['e1'],
    }
    expect(extractExperience({ ...base, verified: false }, 'e1', 1)).toBeNull()
    expect(extractExperience({ ...base, verified: true, evidenceRefs: [] }, 'e1', 1)).toBeNull()
    expect(extractExperience({ ...base, verified: true }, 'e1', 1)).toMatchObject({
      id: 'e1', taskRef: 'task-1', reuseCount: 0,
    })
  })

  it('tracks reuse and orders verified entries by reuse count', async () => {
    const table = experienceTable()
    const first = extractExperience({
      taskRef: 'task-1', verified: true, outcome: 'success', method: 'a', reason: '', evidenceRefs: ['e1'],
    }, 'e1', 1)!
    const second = extractExperience({
      taskRef: 'task-2', verified: true, outcome: 'failure', method: 'b', reason: 'timeout', evidenceRefs: ['e2'],
    }, 'e2', 2)!
    await table.put('e1', first)
    await table.put('e2', second)
    await table.put('e1', recordReuse(first))
    expect(queryExperiences(table).map(entry => entry.id)).toEqual(['e1', 'e2'])
    expect(queryExperiences(table, 'failure').map(entry => entry.id)).toEqual(['e2'])
  })
})

describe('experience product tools', () => {
  it('only records verified evidence-backed experience and reuses it across tasks', async () => {
    const { callTool } = await harness()
    expect(value(await callTool('experience_record', {
      task_ref: 'task-claim', verified: false, outcome: 'success', method: 'guess',
      reason: '', evidence_refs: [],
    }))).toMatchObject({ status: 'rejected_unverified' })
    const first = value(await callTool('experience_record', {
      task_ref: 'task-1', verified: true, outcome: 'success', method: 'read before write',
      reason: '', evidence_refs: ['proof-1'],
    }))
    expect(first).toMatchObject({ status: 'recorded' })
    const second = value(await callTool('experience_record', {
      task_ref: 'task-2', verified: true, outcome: 'failure', method: 'split the batch',
      reason: 'budget exhausted', evidence_refs: ['proof-2'],
    }))
    expect(second).toMatchObject({ status: 'recorded' })
    const all = value(await callTool('experience_query', {}))
    expect(all['entries']).toHaveLength(2)
    const failures = value(await callTool('experience_query', { outcome: 'failure' }))
    expect((failures['entries'] as Array<{ task_ref: string }>)[0]?.task_ref).toBe('task-2')
    expect(value(await callTool('experience_reuse', { experience_id: second['experience_id'] })))
      .toMatchObject({ status: 'reused', reuse_count: 1 })
    const reordered = value(await callTool('experience_query', {}))
    expect((reordered['entries'] as Array<{ experience_id: unknown }>)[0]?.experience_id).toBe(second['experience_id'])
  })
})

describe('experience plugin assembly', () => {
  it('mounts experience tools only when the product enables the capability', async () => {
    const table = experienceTable()
    const domains: string[] = []
    for (const enabled of [false, true]) {
      const ctx = new Context()
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      ctx.provide('approval', { requiresApprovalForEveryTool: () => false, request: async () => 'allowed-once' } as never)
      ctx.provide('workspaceRegistry', { get: () => ({ title: 'A', sessionIds: ['session-experience'] }) } as never)
      ctx.provide('storageDomain', {
        open: async (spec: { name: string }) => {
          domains.push(spec.name)
          return { table: () => table, close: async () => {} }
        },
      } as never)
      const fiber = await ctx.plugin(DeltaMemory, { enableExperience: enabled })
      expect(ctx.tools.get('experience_record') !== undefined).toBe(enabled)
      await fiber.dispose()
    }
    expect(domains).toContain('delta_experience')
  })

  it('is exposed by the shipped CLI product overlay', () => {
    const patch = readFileSync(new URL('../apps/cli/config/examples/experience.yml', import.meta.url), 'utf8')
    expect(patch).toContain("name: '@delta/memory'")
    expect(patch).toContain('enableExperience: true')
  })
})
