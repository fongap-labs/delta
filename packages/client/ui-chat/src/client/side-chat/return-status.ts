import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  SessionEventLikeEntry, SessionRequestId, SideChatId, SideChatReturnAction,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { UserMessage } from '@deepseek-ai/dsh-llm'

/** Durable state of one Side Chat result in its parent Session. */
export type SideChatReturnProgress = 'queued' | 'processed' | 'withdrawn'

/** One returned Side Chat result as the parent Session currently shows it. */
export interface SideChatReturnSnapshot {
  readonly requestId: SessionRequestId
  readonly text: string
  readonly action: SideChatReturnAction
  readonly progress: SideChatReturnProgress
}

interface SideChatReturnMetadata {
  readonly requestId: string
  readonly sideChatSessionId: string
  readonly sideChatId: string
  readonly targetSessionId: string
  readonly action: SideChatReturnAction
}

function sideChatReturnMetadata(message: UserMessage): SideChatReturnMetadata | undefined {
  const source: unknown = message.source
  if (typeof source !== 'object' || source === null
    || !('kind' in source) || source.kind !== 'user'
    || !('sideChatSessionId' in source) || typeof source.sideChatSessionId !== 'string'
    || !('sideChatId' in source) || typeof source.sideChatId !== 'string'
    || !('targetSessionId' in source) || typeof source.targetSessionId !== 'string'
    || !('action' in source) || (source.action !== 'send-to-main' && source.action !== 'steer-main')
    || !('rpcId' in source) || typeof source.rpcId !== 'string') return undefined
  return {
    requestId: source.rpcId,
    sideChatSessionId: source.sideChatSessionId,
    sideChatId: source.sideChatId,
    targetSessionId: source.targetSessionId,
    action: source.action,
  }
}

function sideChatReturnRequestId(message: UserMessage, sideChatSessionId: SessionId): string | undefined {
  const metadata = sideChatReturnMetadata(message)
  return metadata?.sideChatSessionId === sideChatSessionId ? metadata.requestId : undefined
}

/**
 * Derive return progress from the parent's event window and current Inbox projection.
 * @param entries - the parent Session's loaded event window.
 * @param inbox - the parent Agent's live Inbox projection, when one exists.
 * @param sideChatSessionId - the Side Chat whose result is tracked.
 * @param requestId - the return request to look for.
 * @returns the derived progress, or `undefined` while the result never appeared.
 */
export function sideChatReturnProgress(
  entries: readonly SessionEventLikeEntry[],
  inbox: InboxState | undefined,
  sideChatSessionId: SessionId,
  requestId: SessionRequestId,
): SideChatReturnProgress | undefined {
  const queues: Record<'next-turn' | 'next-step', (string | undefined)[]> = {
    'next-turn': [],
    'next-step': [],
  }
  let progress: SideChatReturnProgress | undefined
  for (const entry of entries) {
    if (entry.type !== 'event') continue
    const { event } = entry
    if (event.type === 'agent/inbox/spliced') {
      const { target, start, removedCount = 0, inserted, outcome } = event.data
      const queue = queues[target]
      while (queue.length < start) queue.push(undefined)
      const removed = queue.splice(start, removedCount)
      if (outcome === 'canceled' && removed.includes(requestId)) progress = 'withdrawn'
      const insertedIds = inserted.map(message => sideChatReturnRequestId(message, sideChatSessionId))
      queue.splice(start, 0, ...insertedIds)
      if (insertedIds.includes(requestId)) progress = 'queued'
      continue
    }
    if (event.type === 'user/message'
      && sideChatReturnRequestId(event.data, sideChatSessionId) === requestId) {
      progress = 'processed'
    }
  }
  const isPending = [...(inbox?.['next-turn'] ?? []), ...(inbox?.['next-step'] ?? [])]
    .some(message => sideChatReturnRequestId(message, sideChatSessionId) === requestId)
  if (isPending && progress !== 'processed' && progress !== 'withdrawn') return 'queued'
  return progress
}

/**
 * Restore the latest Side Chat return recorded in the parent's durable event window or Inbox.
 * @param entries - the parent Session's loaded event window.
 * @param inbox - the parent Agent's live Inbox projection, when one exists.
 * @param sideChatSessionId - the Side Chat whose results are considered.
 * @param sideChatId - the Side Chat identity the snapshot carries.
 * @param targetSessionId - the parent Session the result was returned to.
 * @returns the latest return, or `undefined` when none is present.
 */
export function latestSideChatReturn(
  entries: readonly SessionEventLikeEntry[],
  inbox: InboxState | undefined,
  sideChatSessionId: SessionId,
  sideChatId: SideChatId,
  targetSessionId: SessionId,
): SideChatReturnSnapshot | undefined {
  const candidates = new Map<string, { readonly message: UserMessage; readonly firstSeq: number; readonly action: SideChatReturnAction }>()
  let inboxCandidate: { readonly message: UserMessage; readonly requestId: string; readonly action: SideChatReturnAction } | undefined

  const observe = (message: UserMessage, seq: number): void => {
    const metadata = sideChatReturnMetadata(message)
    if (metadata === undefined || metadata.sideChatSessionId !== sideChatSessionId
      || metadata.sideChatId !== sideChatId || metadata.targetSessionId !== targetSessionId) return
    const existing = candidates.get(metadata.requestId)
    candidates.set(metadata.requestId, {
      message,
      firstSeq: existing?.firstSeq ?? seq,
      action: metadata.action,
    })
  }

  for (const entry of entries) {
    if (entry.type !== 'event') continue
    const { event } = entry
    if (event.type === 'agent/inbox/spliced') {
      for (const message of event.data.inserted) observe(message, event.seq)
    } else if (event.type === 'user/message') {
      observe(event.data, event.seq)
    }
  }

  for (const message of [...(inbox?.['next-turn'] ?? []), ...(inbox?.['next-step'] ?? [])]) {
    const metadata = sideChatReturnMetadata(message)
    if (metadata === undefined || metadata.sideChatSessionId !== sideChatSessionId
      || metadata.sideChatId !== sideChatId || metadata.targetSessionId !== targetSessionId) continue
    const existing = candidates.get(metadata.requestId)
    if (existing === undefined) {
      inboxCandidate = { message, requestId: metadata.requestId, action: metadata.action }
    }
  }

  const latest = [...candidates.entries()].reduce<
    [string, { readonly message: UserMessage; readonly firstSeq: number; readonly action: SideChatReturnAction }] | undefined
  >((current, candidate) => current === undefined || candidate[1].firstSeq > current[1].firstSeq ? candidate : current, undefined)
  const requestId = latest?.[0] ?? inboxCandidate?.requestId
  const message = latest?.[1].message ?? inboxCandidate?.message
  const action = latest?.[1].action ?? inboxCandidate?.action
  if (requestId === undefined || message === undefined || action === undefined) return undefined
  const textParts = message.content.filter(part => part.type === 'text')
  const textPart = textParts.length === 1 ? textParts[0] : undefined
  if (textPart?.type !== 'text') return undefined
  const brandedRequestId = brandString<SessionRequestId>(requestId)
  const progress = sideChatReturnProgress(entries, inbox, sideChatSessionId, brandedRequestId)
    ?? (inboxCandidate?.requestId === requestId ? 'queued' : undefined)
  if (progress === undefined) return undefined
  return { requestId: brandedRequestId, text: textPart.text, action, progress }
}
