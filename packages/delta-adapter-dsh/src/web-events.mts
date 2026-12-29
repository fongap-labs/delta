import { mapPersistedHistory } from './history.mjs'
import type { PersistedRecord } from './history.mjs'

export interface WebHistoryRequest {
  address?: { kind?: string; sessionId?: string }
  maxMessages?: number
  throughSeq?: number
  beforeSeq?: number
  turnWindow?: { minMessages: number; minTurns: number }
}
export interface WebHistoryPage {
  cursor: number
  hasMore: boolean
  records: { type: string; event: PersistedRecord }[]
}


/**
 * Project a native DSH Web SessionEventsPage into validated product events.
 * Native history is never mutated; unknown or malformed record frames fail closed.
 */
export function projectWebHistoryPage(request: WebHistoryRequest, page: unknown) {
  if (request?.address?.kind !== 'session' || typeof request.address.sessionId !== 'string' || !request.address.sessionId) {
    throw new Error('Product event projection supports ordinary session addresses only')
  }
  if (!page || typeof page !== 'object' || !('records' in page) || !Array.isArray(page.records)
    || !('cursor' in page) || typeof page.cursor !== 'number' || !Number.isSafeInteger(page.cursor) || page.cursor < 0
    || !('hasMore' in page) || typeof page.hasMore !== 'boolean') {
    throw new Error('Malformed native Web history page')
  }
  const records: PersistedRecord[] = []
  let lastSeq = -1
  for (const record of page.records as unknown[]) {
    if (!record || typeof record !== 'object' || !('type' in record) || record.type !== 'event'
      || !('event' in record) || !record.event || typeof record.event !== 'object') {
      throw new Error('Malformed native Web history record')
    }
    const event = record.event
    if (!('type' in event) || typeof event.type !== 'string' || !('seq' in event)
      || typeof event.seq !== 'number' || !Number.isSafeInteger(event.seq) || event.seq <= lastSeq) {
      throw new Error('Native Web history sequence is not strictly increasing')
    }
    lastSeq = event.seq
    records.push(event as PersistedRecord)
  }
  return {
    sessionId: request.address.sessionId,
    events: mapPersistedHistory(request.address.sessionId, records),
    cursor: page.cursor,
    hasMore: page.hasMore,
  }
}

const DEFAULT_HISTORY_MESSAGES = 50
const MESSAGE_EVENT_TYPES = new Set(['user/message', 'assistant/message'])

export function pagePersistedWebHistory(request: WebHistoryRequest, events: readonly PersistedRecord[], cursor: number): WebHistoryPage | undefined {
  if (request?.address?.kind !== 'session'
    || typeof request.address.sessionId !== 'string' || !request.address.sessionId
    || !Array.isArray(events) || !Number.isSafeInteger(cursor) || cursor < -1) return undefined

  let expectedSeq = 0
  for (const event of events) {
    if (!event || typeof event.type !== 'string' || event.seq !== expectedSeq
      || !Number.isSafeInteger(event.seq) || !Number.isFinite(event.time)) return undefined
    expectedSeq += 1
  }
  if (cursor !== expectedSeq - 1) return undefined

  const maxMessages = request.maxMessages ?? DEFAULT_HISTORY_MESSAGES
  const throughSeq = request.throughSeq ?? cursor
  const beforeSeq = request.beforeSeq
  const turnWindow = request.turnWindow
  if (!Number.isSafeInteger(maxMessages) || maxMessages <= 0
    || !Number.isSafeInteger(throughSeq) || throughSeq < -1 || Object.is(throughSeq, -0)
    || (beforeSeq !== undefined
      && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 0 || Object.is(beforeSeq, -0)))
    || (turnWindow !== undefined && (
      !turnWindow || typeof turnWindow !== 'object'
      || !Number.isSafeInteger(turnWindow.minMessages) || turnWindow.minMessages <= 0
      || turnWindow.minMessages > maxMessages
      || !Number.isSafeInteger(turnWindow.minTurns) || turnWindow.minTurns <= 0
    ))
    || throughSeq > cursor) return undefined

  const end = Math.min(throughSeq + 1, beforeSeq ?? throughSeq + 1)
  let count = 0
  let turns = 0
  let cut = 0
  for (let index = end - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (turnWindow !== undefined && event.type === 'turn/start') {
      turns += 1
      if (count >= turnWindow.minMessages && turns >= turnWindow.minTurns) {
        cut = index
        break
      }
    }
    if (!MESSAGE_EVENT_TYPES.has(event.type) || event.surfaceOp !== 'append') continue
    count += 1
    let groupStart = event.seq
    if (event.sourceEventSeqs !== undefined) {
      if (!Array.isArray(event.sourceEventSeqs)
        || !event.sourceEventSeqs.every((seq: unknown): seq is number => typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0)) return undefined
      for (const seq of event.sourceEventSeqs) groupStart = Math.min(groupStart, seq)
    }
    if (count >= maxMessages) {
      cut = groupStart
      break
    }
  }

  return {
    cursor: throughSeq,
    records: events.slice(cut, end).map(event => ({ type: 'event', event })),
    hasMore: cut > 0,
  }
}
