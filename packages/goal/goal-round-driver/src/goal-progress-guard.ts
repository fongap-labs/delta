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

export interface GoalProgressObservation extends GoalResponseIdentity {
  readonly consecutiveRounds: number
}

export const MAX_IDENTICAL_NO_PROGRESS_ROUNDS = 3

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
