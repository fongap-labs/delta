/**
 * Knowledge organization with source identity, versioned revision,
 * workspace ownership, and evidence-bound verification.
 *
 * Model-generated content is explicitly untrusted: it can be recorded for
 * review but is never treated as a fact until a verifier attaches evidence.
 *
 * @module @delta/memory/knowledge
 */

/** Where a knowledge entry came from. Model output is not a fact source. */
export type KnowledgeSourceKind = 'user' | 'workspace-file' | 'tool' | 'model'

/** Source identity of one knowledge entry. */
export interface KnowledgeSource {
  readonly kind: KnowledgeSourceKind
  /** Stable reference to the originating user statement, file, tool, or model turn. */
  readonly ref: string
}

/** One versioned knowledge entry owned by a workspace. */
export interface KnowledgeEntry {
  readonly id: string
  readonly workspaceId: string
  readonly subject: string
  readonly content: string
  readonly source: KnowledgeSource
  readonly version: number
  readonly verified: boolean
  readonly evidenceRefs: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
}

/** Minimal durable table shape required by the knowledge tools. */
export interface KnowledgeTable {
  get(id: string): KnowledgeEntry | undefined
  entries(): IterableIterator<[string, KnowledgeEntry]>
  put(id: string, entry: KnowledgeEntry): Promise<void>
  delete(id: string): Promise<boolean>
}

/** Whether a source kind can establish a fact without extra verification. */
export function isTrustedSource(kind: KnowledgeSourceKind): boolean {
  return kind !== 'model'
}

/** Input for recording a new knowledge entry. */
export interface RecordKnowledgeInput {
  readonly id: string
  readonly workspaceId: string
  readonly subject: string
  readonly content: string
  readonly source: KnowledgeSource
  readonly now: number
}

/**
 * Create a new version-1 entry. Model output starts unverified and cannot be
 * promoted by the recording act itself.
 * @param input - caller-supplied entry content and source identity
 * @returns the new entry
 */
export function recordKnowledge(input: RecordKnowledgeInput): KnowledgeEntry {
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    subject: input.subject,
    content: input.content,
    source: input.source,
    version: 1,
    verified: isTrustedSource(input.source.kind),
    evidenceRefs: [],
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/**
 * Revise an entry only when the caller names its current version.
 * @param current - authoritative entry
 * @param expectedVersion - version the caller based its change on
 * @param content - replacement content
 * @param source - source identity of the revision
 * @param now - revision timestamp
 * @returns the incremented entry, or null on a version conflict
 */
export function reviseKnowledge(
  current: KnowledgeEntry,
  expectedVersion: number,
  content: string,
  source: KnowledgeSource,
  now: number,
): KnowledgeEntry | null {
  if (current.version !== expectedVersion) return null
  return {
    ...current,
    content,
    source,
    version: current.version + 1,
    verified: isTrustedSource(source.kind),
    updatedAt: now,
  }
}

/**
 * Promote an entry to a verified fact only with at least one evidence reference.
 * @param current - authoritative entry
 * @param evidenceRefs - references that prove the content
 * @param now - verification timestamp
 * @returns the verified entry, or null when evidence is missing
 */
export function verifyKnowledge(
  current: KnowledgeEntry,
  evidenceRefs: readonly string[],
  now: number,
): KnowledgeEntry | null {
  if (evidenceRefs.length === 0) return null
  return {
    ...current,
    verified: true,
    evidenceRefs: [...evidenceRefs],
    updatedAt: now,
  }
}

/**
 * Query workspace-owned entries. Unverified entries are excluded by default so
 * model output never appears as an established fact in the model context.
 * @param table - knowledge table
 * @param workspaceId - owning workspace
 * @param isUnverifiedIncluded - expose pending entries for review
 * @returns matching entries in stable update order
 */
export function queryKnowledge(
  table: KnowledgeTable,
  workspaceId: string,
  isUnverifiedIncluded = false,
): KnowledgeEntry[] {
  return [...table.entries()]
    .map(([, entry]) => entry)
    .filter(entry => entry.workspaceId === workspaceId)
    .filter(entry => isUnverifiedIncluded || entry.verified)
    .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
}
