/** Target-neutral Conversation state assembled from one Session event window. */
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationViewSnapshotStore } from './conversation.ts'

/** Latest registered target snapshots and their shell-level activity. */
export interface ConversationSnapshot {
  readonly views: ConversationViewSnapshotStore
  readonly activeTargets: ReadonlySet<string>
}

/** Empty Conversation value used before a Session binding is available. */
export const EMPTY_CONVERSATION_SNAPSHOT: ConversationSnapshot = {
  views: { get: () => undefined, grouped: () => undefined },
  activeTargets: new Set(),
}

/** Shell phase derived from Session lifecycle and registered target activity. */
export type ConversationPhase = 'blank' | 'engaging' | 'active'

/**
 * Resolve the shell phase without adding Conversation data to the Session snapshot.
 * @param session - current Session lifecycle state.
 * @param conversation - current target-neutral Conversation state.
 * @returns the phase used by the header, View ring, and composer layout.
 */
export function conversationPhase(
  session: SessionSnapshot,
  conversation: ConversationSnapshot,
): ConversationPhase {
  const active = conversation.activeTargets.size > 0
    || (!session.blank && !session.awaitingFirstTurn)
    || session.running
  return active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
}

/** Embedded Conversation presentation derived inside the active Session scope. */
export interface EmbeddedConversationPresentation {
  readonly phase: 'settling' | 'hero' | 'active'
  readonly hero: boolean
}

/**
 * Resolve the embedded Conversation frame from the Session currently bound to its Factory.
 * @param session - current Session snapshot, when available.
 * @param conversation - current Conversation snapshot, when available.
 * @param isSummaryBlank - list projection for the current Session.
 * @returns the frame phase and Hero visibility.
 */
export function embeddedConversationPresentation(
  session: SessionSnapshot | undefined,
  conversation: ConversationSnapshot | undefined,
  isSummaryBlank: boolean | undefined,
): EmbeddedConversationPresentation {
  const shellPhase = session === undefined || conversation === undefined
    ? 'blank'
    : conversationPhase(session, conversation)
  const settling = session !== undefined
    && shellPhase === 'blank'
    && session.openState === 'loading'
    && isSummaryBlank !== true
  const hero = session === undefined
    || (shellPhase === 'blank'
      && (session.openState === 'open' || isSummaryBlank === true))
  return { phase: settling ? 'settling' : hero ? 'hero' : 'active', hero }
}
