/** Delta-owned local memory and knowledge capabilities. */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type { ExperienceEntry } from './experience.ts'
import { registerExperienceTools } from './experience-tools.ts'
import type { KnowledgeEntry } from './knowledge.ts'
import { registerKnowledgeTools } from './knowledge-tools.ts'
import type { ResearchClaim } from './research.ts'
import { registerResearchTools } from './research-tools.ts'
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

const knowledgeEntrySchema = z.object({
  id: z.string().min(1).max(128),
  workspaceId: z.string().min(1).max(128),
  subject: z.string().min(1).max(200),
  content: z.string().min(1).max(4000),
  source: z.object({
    kind: z.enum(['user', 'workspace-file', 'tool', 'model']),
    ref: z.string().min(1).max(200),
  }),
  version: z.number().int().positive(),
  verified: z.boolean(),
  evidenceRefs: z.array(z.string().min(1).max(200)),
  createdAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
  updatedAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
})

const memoryDomain = defineDomain({
  name: 'delta_memory',
  version: 1,
  layout: 'per-record',
  tables: {
    memories: domainTable<string, MemoryRecord>(memoryRecordSchema),
  },
})

const knowledgeDomain = defineDomain({
  name: 'delta_knowledge',
  version: 1,
  layout: 'per-record',
  tables: {
    entries: domainTable<string, KnowledgeEntry>(knowledgeEntrySchema),
  },
})

const experienceEntrySchema = z.object({
  id: z.string().min(1).max(128),
  taskRef: z.string().min(1).max(200),
  outcome: z.enum(['success', 'failure']),
  method: z.string().min(1).max(2000),
  reason: z.string().max(2000),
  evidenceRefs: z.array(z.string().min(1).max(200)),
  reuseCount: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative().max(MAX_TIMESTAMP),
})

const researchClaimSchema = z.object({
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

const experienceDomain = defineDomain({
  name: 'delta_experience',
  version: 1,
  layout: 'per-record',
  tables: {
    entries: domainTable<string, ExperienceEntry>(experienceEntrySchema),
  },
})

/** Deployment configuration for the co-located memory and knowledge capabilities. */
export interface DeltaMemoryConfig {
  /** Mount the knowledge tools and their durable domain. Defaults to disabled. */
  enableKnowledge?: boolean
  /** Mount the experience tools and their durable domain. Defaults to disabled. */
  enableExperience?: boolean
  /** Mount the research evidence tools and their durable domain. Defaults to disabled. */
  enableResearch?: boolean
}

/** Delta-owned long-term memory and optional knowledge service over local storage domains. */
export default class DeltaMemory extends Service {
  static inject = ['tools', 'storageDomain', 'workspaceRegistry', 'approval']

  private readonly isKnowledgeEnabled: boolean
  private readonly isExperienceEnabled: boolean
  private readonly isResearchEnabled: boolean

  constructor(ctx: Context, config: DeltaMemoryConfig = {}) {
    super(ctx, 'delta-memory')
    this.isKnowledgeEnabled = config.enableKnowledge === true
    this.isExperienceEnabled = config.enableExperience === true
    this.isResearchEnabled = config.enableResearch === true
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(memoryDomain)
    this.ctx.effect(() => () => domain.close(), 'delta-memory.domainClose')
    registerMemoryTools(this.ctx, domain.table('memories'), randomUUID, Date.now)
    if (this.isKnowledgeEnabled) {
      const knowledge = await this.ctx.storageDomain.open(knowledgeDomain)
      this.ctx.effect(() => () => knowledge.close(), 'delta-memory.knowledgeDomainClose')
      registerKnowledgeTools(this.ctx, knowledge.table('entries'), randomUUID, Date.now)
    }
    if (this.isExperienceEnabled) {
      const experience = await this.ctx.storageDomain.open(experienceDomain)
      this.ctx.effect(() => () => experience.close(), 'delta-memory.experienceDomainClose')
      registerExperienceTools(this.ctx, experience.table('entries'), randomUUID, Date.now)
    }
    if (this.isResearchEnabled) {
      const research = await this.ctx.storageDomain.open(researchDomain)
      this.ctx.effect(() => () => research.close(), 'delta-memory.researchDomainClose')
      registerResearchTools(this.ctx, research.table('claims'), randomUUID, Date.now)
    }
  }
}
