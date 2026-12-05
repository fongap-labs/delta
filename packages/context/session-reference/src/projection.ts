/** Current-surface projection and byte-bounded rendering. */

import { extractTextContent } from '@deepseek-ai/dsh-llm/message'

import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import type { SessionSurfaceSnapshot } from '@deepseek-ai/dsh-session-query'
import { TextRetainer } from '@deepseek-ai/dsh-output-retention'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { OptionalSessionSeq, SessionId } from '@deepseek-ai/dsh-session'
import { stringifyTagSafeJson } from './serialization.ts'
import type { ReferencedConversationItem } from './types.ts'

interface ProjectedItem extends ReferencedConversationItem {
  checkpoint: boolean
  originalText: string
  omittedBytes: number
}

/** Snapshot data serialized inside the untrusted prompt. */
export interface ReferencedSessionData {
  sessionId: SessionId
  label: string
  cwd: string | null
  capturedThroughSeq: OptionalSessionSeq
  conversation: ReferencedConversationItem[]
}

/** Retention facts stored beside the durable context. */
export interface ReferenceRetentionStats {
  compacted: boolean
  originalMessages: number
  retainedMessages: number
  omittedMessages: number
  omittedBytes: number
  truncated: boolean
}

/** Project current user/assistant conversation while excluding tools, reasoning, and injected context. */
function projectSessionConversation(snapshot: SessionSurfaceSnapshot): ProjectedItem[] {
  const conversation: ProjectedItem[] = []
  for (const event of snapshot.events) {
    switch (event.type) {
      case 'user/message': {
        const checkpoint = isCompactCheckpointSource(event.data.source)
        if (!checkpoint && event.data.source.kind !== 'user') break
        const text = extractTextContent(event.data.content, { separator: '\n' })
        if (text !== '') conversation.push({ role: 'user', text, checkpoint, originalText: text, omittedBytes: 0 })
        break
      }
      case 'assistant/message': {
        const text = extractTextContent(event.data.message.content, { separator: '\n' })
        if (text !== '') conversation.push({ role: 'assistant', text, checkpoint: false, originalText: text, omittedBytes: 0 })
        break
      }
      case 'developer/message':
      case 'system/message':
      case 'tool/result':
        break
      /* v8 ignore next 2 -- SurfaceEventType is closed and every variant is handled above. */
      default:
        assertNever(event, 'session-reference surface event')
    }
  }
  return conversation
}

/**
 * Fit one projected snapshot into an exact rendered JSON-object byte cap.
 * @param snapshot - current-surface source observation.
 * @param label - host-provided display label serialized with the source.
 * @param maxBytes - maximum UTF-8 bytes for the serialized data object.
 * @returns full projected data, retained preview and stats, or `undefined` when fixed data cannot fit.
 */
export function retainReferencedSession(
  snapshot: SessionSurfaceSnapshot,
  label: string,
  maxBytes: number,
): { data: ReferencedSessionData; fullData: ReferencedSessionData; stats: ReferenceRetentionStats } | undefined {
  const original = projectSessionConversation(snapshot)
  let retained = original.map(item => ({ ...item }))
  const capturedThroughSeq = snapshot.capturedThroughSeq === null
    ? null
    : SessionSeq(snapshot.capturedThroughSeq)
  const envelope = {
    sessionId: snapshot.session.id,
    label,
    cwd: snapshot.session.cwd ?? null,
    capturedThroughSeq,
  }
  const data = (): ReferencedSessionData => ({
    ...envelope,
    conversation: retained.map(({ role, text }) => ({ role, text })),
  })
  const fullData = data()
  // Array brackets stay in this base size; serialized entries and commas are counted separately.
  const fixedBytes = Buffer.byteLength(stringifyTagSafeJson({ ...envelope, conversation: [] }), 'utf8')
  const serializedItemBytes = (item: ReferencedConversationItem): number =>
    Buffer.byteLength(stringifyTagSafeJson({ role: item.role, text: item.text }), 'utf8')
  let retainedItemBytes = retained.map(({ role, text }) => serializedItemBytes({ role, text }))
  let totalItemBytes = retainedItemBytes.reduce((sum, itemBytes) => sum + itemBytes, 0)
  let retainedCount = retained.length
  const size = (): number => fixedBytes + totalItemBytes + Math.max(0, retainedCount - 1)

  let omittedMessages = 0
  let droppedOmittedBytes = 0

  if (size() > maxBytes) {
    const newestIndex = retained.length - 1
    const kept: ProjectedItem[] = []
    const keptItemBytes: number[] = []
    for (const [index, item] of retained.entries()) {
      const itemBytes = retainedItemBytes[index]
      /* v8 ignore next 3 -- entries and their serialized sizes are built from the same array. */
      if (itemBytes === undefined) {
        throw new Error('session-reference retention selected a missing serialized size')
      }
      if (size() > maxBytes && !item.checkpoint && index !== newestIndex) {
        omittedMessages += 1
        droppedOmittedBytes += Buffer.byteLength(item.originalText, 'utf8')
        totalItemBytes -= itemBytes
        retainedCount -= 1
      } else {
        kept.push(item)
        keptItemBytes.push(itemBytes)
      }
    }
    retained = kept
    retainedItemBytes = keptItemBytes
  }

  while (size() > maxBytes) {
    let longestIndex = -1
    let longestBytes = 0
    for (const [index, item] of retained.entries()) {
      const bytes = Buffer.byteLength(item.text, 'utf8')
      if (bytes > longestBytes) {
        longestBytes = bytes
        longestIndex = index
      }
    }
    if (longestIndex < 0 || longestBytes === 0) return undefined
    const overflow = size() - maxBytes
    const target = Math.max(0, longestBytes - overflow)
    const item = retained[longestIndex]
    const previousItemBytes = retainedItemBytes[longestIndex]
    /* v8 ignore next 3 -- longestIndex is selected from the same retained arrays. */
    if (item === undefined || previousItemBytes === undefined) {
      throw new Error('session-reference retention selected a missing longest message')
    }
    const shortened = truncateWithNotice(item.originalText, target)
    /* v8 ignore next -- strictly lowering the byte target must change a complete-string retention result. */
    if (shortened.text === retained[longestIndex]?.text) return undefined
    const nextItemBytes = serializedItemBytes({ role: item.role, text: shortened.text })
    retained[longestIndex] = { ...item, text: shortened.text, omittedBytes: shortened.omittedBytes }
    retainedItemBytes[longestIndex] = nextItemBytes
    totalItemBytes += nextItemBytes - previousItemBytes
  }

  const compacted = original.some(item => item.checkpoint)
  const retainedOmittedBytes = retained.reduce((sum, item) => sum + item.omittedBytes, 0)
  const omittedBytes = retainedOmittedBytes + droppedOmittedBytes
  return {
    data: data(),
    fullData,
    stats: {
      compacted,
      originalMessages: original.length,
      retainedMessages: retained.length,
      omittedMessages,
      omittedBytes,
      truncated: omittedMessages > 0 || omittedBytes > 0,
    },
  }
}

function truncateWithNotice(text: string, maxOutputBytes: number): { text: string; omittedBytes: number } {
  /* v8 ignore next -- callers invoke this only with a target smaller than the selected original text. */
  if (Buffer.byteLength(text, 'utf8') <= maxOutputBytes) return { text, omittedBytes: 0 }
  let low = 0
  let high = maxOutputBytes
  let best = { text: '', omittedBytes: Buffer.byteLength(text, 'utf8') }
  while (low <= high) {
    const retainedBytes = Math.floor((low + high) / 2)
    const headBytes = Math.ceil(retainedBytes / 2)
    const tailBytes = Math.floor(retainedBytes / 2)
    const retainer = new TextRetainer({ kind: 'headTail', headBytes, tailBytes })
    retainer.push(text)
    const result = retainer.finish()
    // The complete source string was pushed before `finish()`, so omission is exact.
    /* v8 ignore next 3 -- complete-string TextRetainer input cannot report a lower bound. */
    if (result.omittedBytes.kind !== 'exact') {
      throw new Error('session-reference retention did not report exact omitted bytes')
    }
    const omitted = result.omittedBytes.count
    const candidate = `${result.text}\n[… omitted ${omitted} UTF-8 bytes …]`
    if (Buffer.byteLength(candidate, 'utf8') <= maxOutputBytes) {
      best = { text: candidate, omittedBytes: omitted }
      low = retainedBytes + 1
    } else {
      high = retainedBytes - 1
    }
  }
  return best
}
