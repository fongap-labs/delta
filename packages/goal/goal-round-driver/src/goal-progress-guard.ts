import { createHash } from 'node:crypto'

interface GoalResponseContentBlock {
  readonly type: string
  readonly text?: string
}

interface GoalResponseIdentity {
  readonly goalId: string
  readonly revision: number
  readonly round: number
  readonly responseHash: string
}

/** One round's progress identity plus the count of identical consecutive rounds. */
export interface GoalProgressObservation extends GoalResponseIdentity {
  readonly consecutiveRounds: number
}

/** Consecutive identical completed rounds that stop automatic continuation. */
export const MAX_IDENTICAL_NO_PROGRESS_ROUNDS = 3

/**
 * Fingerprint the visible text of one goal round's response.
 * @param content - the round's response content blocks.
 * @returns the stable fingerprint, or `undefined` without visible text.
 */
export function fingerprintGoalResponse(content: readonly GoalResponseContentBlock[]): string | undefined {
  const hash = createHash('sha256')
  let hasVisibleText = false

  for (const block of content) {
    if (block.type === 'reasoning') continue
    if (block.type !== 'text' || typeof block.text !== 'string') return undefined
    hash.update(block.text, 'utf8')
    if (block.text.trim().length > 0) hasVisibleText = true
  }

  return hasVisibleText ? hash.digest('hex') : undefined
}

/**
 * Advance the no-progress observation with one completed round.
 * @param previous - the prior observation, when one exists.
 * @param response - the round just completed.
 * @returns the updated observation.
 */
export function observeGoalResponse(
  previous: GoalProgressObservation | undefined,
  response: GoalResponseIdentity,
): GoalProgressObservation {
  const consecutiveRounds = previous !== undefined
    && previous.goalId === response.goalId
    && previous.revision === response.revision
    && previous.round + 1 === response.round
    && previous.responseHash === response.responseHash
    ? previous.consecutiveRounds + 1
    : 1

  return { ...response, consecutiveRounds }
}
