/**
 * Reusable experience extracted only from verified task outcomes.
 *
 * A claim is not experience until its task is verified and carries evidence.
 * Entries can be queried across tasks and record reuse so repeated success is
 * observable without turning unverified model claims into guidance.
 *
 * @module @delta/memory/experience
 */

/** Outcome of a verified task. */
export type ExperienceOutcome = 'success' | 'failure'

/** One reusable, verified experience entry. */
export interface ExperienceEntry {
  readonly id: string
  readonly taskRef: string
  readonly outcome: ExperienceOutcome
  readonly method: string
  readonly reason: string
  readonly evidenceRefs: readonly string[]
  readonly reuseCount: number
  readonly createdAt: number
}

/** A task outcome offered for extraction. */
export interface VerifiedTaskRecord {
  readonly taskRef: string
  readonly verified: boolean
  readonly outcome: ExperienceOutcome
  readonly method: string
  readonly reason: string
  readonly evidenceRefs: readonly string[]
}

/** Minimal durable table shape required by the experience tools. */
export interface ExperienceTable {
  get(id: string): ExperienceEntry | undefined
  entries(): IterableIterator<[string, ExperienceEntry]>
  put(id: string, entry: ExperienceEntry): Promise<void>
}

/**
 * Extract an experience entry only from a verified, evidence-backed task.
 * @param record - task outcome offered for extraction
 * @param id - generated entry id
 * @param now - creation timestamp
 * @returns the entry, or null when the task is not verified or has no evidence
 */
export function extractExperience(
  record: VerifiedTaskRecord,
  id: string,
  now: number,
): ExperienceEntry | null {
  if (!record.verified || record.evidenceRefs.length === 0) return null
  return {
    id,
    taskRef: record.taskRef,
    outcome: record.outcome,
    method: record.method,
    reason: record.reason,
    evidenceRefs: [...record.evidenceRefs],
    reuseCount: 0,
    createdAt: now,
  }
}

/**
 * Record one reuse of an experience entry.
 * @param entry - authoritative entry
 * @returns the same entry with an incremented reuse count
 */
export function recordReuse(entry: ExperienceEntry): ExperienceEntry {
  return { ...entry, reuseCount: entry.reuseCount + 1 }
}

/**
 * Query reusable experience across tasks, most-reused first.
 * @param table - experience table
 * @param outcome - optional outcome filter
 * @returns verified entries in stable reuse order
 */
export function queryExperiences(
  table: ExperienceTable,
  outcome?: ExperienceOutcome,
): ExperienceEntry[] {
  return [...table.entries()]
    .map(([, entry]) => entry)
    .filter(entry => outcome === undefined || entry.outcome === outcome)
    .sort((left, right) => right.reuseCount - left.reuseCount || left.id.localeCompare(right.id))
}
