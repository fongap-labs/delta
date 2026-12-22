/**
 * Research evidence management: sourced claims, cross-verification, and deletion.
 *
 * A claim keeps its epistemic kind. Only `fact`, `citation`, and `computed`
 * claims can become corroborated, and only when at least two distinct sources
 * agree. `inference` and `hypothesis` stay unverified no matter how often they
 * are recorded, so model reasoning never turns into an established fact.
 *
 * @module @delta/research
 */
import { z } from 'zod'

const MAX_TIMESTAMP = 8_640_000_000_000_000

/** Durable shape of one research claim, shared by the domain and its tests. */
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

/** How a claim was obtained. */
export type EvidenceKind = 'fact' | 'citation' | 'computed' | 'inference' | 'hypothesis'

/** One recorded source for a claim. */
export interface ResearchSource {
  readonly url: string
  readonly title?: string | undefined
  readonly location?: string | undefined
  readonly accessedAt: number
}

/** One workspace-owned research claim with its evidence. */
export interface ResearchClaim {
  readonly id: string
  readonly workspaceId: string
  readonly statement: string
  readonly kind: EvidenceKind
  readonly sources: readonly ResearchSource[]
  readonly corroborated: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

/** Minimal durable table shape required by research management. */
export interface ResearchTable {
  get(id: string): ResearchClaim | undefined
  entries(): IterableIterator<[string, ResearchClaim]>
  put(id: string, claim: ResearchClaim): Promise<void>
  delete(id: string): Promise<boolean>
}

/** Kinds that external evidence can corroborate. */
export const CORROBORATING_KINDS: readonly EvidenceKind[] = Object.freeze(['fact', 'citation', 'computed'])

/**
 * Normalize a statement so repeated research of the same claim meets itself.
 * @param statement - raw statement text
 * @returns NFKC, lowercase, single-spaced text
 */
export function normalizeStatement(statement: string): string {
  return statement.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
}

/**
 * Whether recorded sources corroborate this kind of claim.
 * @param kind - epistemic kind
 * @param sources - recorded sources
 * @returns true only for corroborating kinds with two distinct source URLs
 */
export function isCorroborated(kind: EvidenceKind, sources: readonly ResearchSource[]): boolean {
  return CORROBORATING_KINDS.includes(kind) && new Set(sources.map(source => source.url)).size >= 2
}

/** Input for recording one observation. */
export interface RecordEvidenceInput {
  readonly id: string
  readonly workspaceId: string
  readonly statement: string
  readonly kind: EvidenceKind
  readonly source: ResearchSource
  readonly now: number
}

/**
 * Add one observation, merging it into the existing claim for the same statement.
 * The first recorded kind stays authoritative; a source URL already present is
 * refreshed instead of counted twice.
 * @param existing - current claim for the normalized statement, if any
 * @param input - new observation
 * @returns the created or updated claim
 */
export function recordEvidence(existing: ResearchClaim | undefined, input: RecordEvidenceInput): ResearchClaim {
  if (existing === undefined) {
    const sources = [input.source]
    return {
      id: input.id,
      workspaceId: input.workspaceId,
      statement: input.statement,
      kind: input.kind,
      sources,
      corroborated: isCorroborated(input.kind, sources),
      createdAt: input.now,
      updatedAt: input.now,
    }
  }
  const merged = existing.sources.filter(source => source.url !== input.source.url)
  const sources = [...merged, input.source]
  return {
    ...existing,
    sources,
    corroborated: isCorroborated(existing.kind, sources),
    updatedAt: input.now,
  }
}

/**
 * Query one workspace's claims, corroborated first.
 * @param table - research table
 * @param workspaceId - owning workspace
 * @param kind - optional kind filter
 * @returns matching claims in stable order
 */
export function queryClaims(table: ResearchTable, workspaceId: string, kind?: EvidenceKind): ResearchClaim[] {
  return [...table.entries()]
    .map(([, claim]) => claim)
    .filter(claim => claim.workspaceId === workspaceId)
    .filter(claim => kind === undefined || claim.kind === kind)
    .sort((left, right) => Number(right.corroborated) - Number(left.corroborated)
      || right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
}

/**
 * Delete one workspace-owned claim.
 * @param table - research table
 * @param id - claim identity
 * @param workspaceId - owning workspace
 * @returns true when the claim existed and was deleted
 */
export async function forgetClaim(table: ResearchTable, id: string, workspaceId: string): Promise<boolean> {
  const current = table.get(id)
  if (current === undefined || current.workspaceId !== workspaceId) return false
  return table.delete(id)
}
