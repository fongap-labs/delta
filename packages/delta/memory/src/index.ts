import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { MAX_MEMORY_TEXT_LENGTH, registerMemoryTools, type MemoryRecord } from './workspace-memory-tools.ts'

const MAX_TIMESTAMP = 8_640_000_000_000_000

const memoryRecordSchema = z.object({
  workspaceId: z.string().min(1).max(128),
  kind: z.enum(['fact', 'preference', 'decision']),
  text: z.string().min(1).max(MAX_MEMORY_TEXT_LENGTH),
  createdAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
  updatedAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
  sourceSessionId: z.string().min(1).max(128),
})

const memoryDomain = defineDomain({
  name: 'delta-memory',
  version: 1,
  layout: 'per-record',
  tables: {
    memories: domainTable<string, MemoryRecord>(memoryRecordSchema),
  },
})

/** Delta-owned long-term memory service over the storage domain. */
export default class DeltaMemory extends Service {
  static inject = ['tools', 'storageDomain', 'workspaceRegistry', 'approval']

  constructor(ctx: Context) {
    super(ctx, 'delta-memory')
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(memoryDomain)
    this.ctx.effect(() => () => domain.close(), 'delta-memory.domainClose')
    registerMemoryTools(this.ctx, domain.table('memories'), randomUUID, Date.now)
  }
}
