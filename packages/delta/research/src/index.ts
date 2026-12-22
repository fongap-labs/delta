/** Delta-owned research evidence capability over a local storage domain. */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type { ResearchClaim } from './research.ts'
import { registerResearchTools } from './research-tools.ts'

const MAX_TIMESTAMP = 8_640_000_000_000_000

export const researchClaimSchema = z.object({
  id: z.string().min(1).max(128),
  workspaceId: z.string().min(1).max(128),
  statement: z.string().min(1).max(4000),
  kind: z.enum(['fact', 'citation', 'computed', 'inference', 'hypothesis']),
  sources: z.array(z.object({
    url: z.string().min(1).max(2048),
    title: z.string().min(1).max(200).optional(),
    location: z.string().min(1).max(200).optional(),
    accessedAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
  })),
  corroborated: z.boolean(),
  createdAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
  updatedAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
})

const researchDomain = defineDomain({
  name: 'delta_research',
  version: 1,
  layout: 'per-record',
  tables: {
    claims: domainTable<string, ResearchClaim>(researchClaimSchema),
  },
})

/** Deployment configuration for the research capability. */
export interface DeltaResearchConfig {
  /** Mount the research evidence tools and their durable domain. Defaults to enabled when the plugin is mounted. */
  enableResearch?: boolean
}

/** Delta-owned research evidence service over local storage. */
export default class DeltaResearch extends Service {
  static inject = ['tools', 'storageDomain', 'workspaceRegistry', 'approval']

  private readonly isEnabled: boolean

  constructor(ctx: Context, config: DeltaResearchConfig = {}) {
    super(ctx, 'delta-research')
    this.isEnabled = config.enableResearch !== false
  }

  protected async [Service.init](): Promise<void> {
    if (!this.isEnabled) return
    const research = await this.ctx.storageDomain.open(researchDomain)
    this.ctx.effect(() => () => research.close(), 'delta-research.domainClose')
    registerResearchTools(this.ctx, research.table('claims'), randomUUID, Date.now)
  }
}
