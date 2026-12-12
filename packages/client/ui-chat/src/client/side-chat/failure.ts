import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SideChatKey } from './locale.ts'

/** Side-chat stages exposed as concise, localized recovery guidance. */
export type SideChatFailureStage =
  | 'session-create'
  | 'session-initialize'
  | 'draft-initialize'
  | 'panel-registration'
  | 'panel-mount'
  | 'model-config'
  | 'message-submit'
  | 'network'
  | 'permission'

/** Locale key for each recoverable side-chat failure category. */
export const sideChatFailureCopy: Record<SideChatFailureStage, SideChatKey> = {
  'session-create': 'failure.sessionCreate',
  'session-initialize': 'failure.sessionInitialize',
  'draft-initialize': 'failure.draftInitialize',
  'panel-registration': 'failure.panelRegistration',
  'panel-mount': 'failure.panelMount',
  'model-config': 'failure.modelConfig',
  'message-submit': 'failure.messageSubmit',
  network: 'failure.network',
  permission: 'failure.permission',
}

/** A launch failure that retains enough identity to retry the same side chat. */
export class SideChatStartError extends Error {
  constructor(
    readonly stage: SideChatFailureStage,
    readonly retrySessionId: SessionId,
  ) {
    super(`Side chat failed during ${stage}`)
    this.name = 'SideChatStartError'
  }
}

/**
 * Classify stable Remote failure codes without exposing their diagnostics to the UI.
 * @param error - the failure raised while starting a Side Chat.
 * @param fallback - the stage to report for an unclassified failure.
 * @returns the failure stage the UI presents.
 */
export function sideChatFailureStage(error: unknown, fallback: SideChatFailureStage): SideChatFailureStage {
  if (error instanceof SideChatStartError) return error.stage
  const remote = remoteErrorOf(error)
  switch (remote?.code) {
    case 'remote-access/denied':
    case 'gateway/interactions-forbidden':
      return 'permission'
    case 'session/provider-credentials-unavailable':
    case 'session/provider-models-unavailable':
    case 'session/model-unavailable':
      return 'model-config'
    case 'gateway/internal':
      return 'network'
    default:
      return fallback
  }
}

/**
 * Carry the most recent known Session identity through a safe retry.
 * @param error - the failure raised while starting a Side Chat.
 * @param fallback - the identity to reuse when the failure recorded none.
 * @returns the identity a retry should address.
 */
export function sideChatRetrySessionId(error: unknown, fallback: SessionId): SessionId {
  return error instanceof SideChatStartError ? error.retrySessionId : fallback
}
