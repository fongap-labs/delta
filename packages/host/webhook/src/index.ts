/**
 * Inbound Webhook verification utilities for the Delta host.
 * @module @deepseek-ai/dsh-webhook
 */

export {
  DEFAULT_MAXIMUM_DELIVERIES,
  DEFAULT_TOLERANCE_MS,
  matchesWebhookEvent,
  verifyWebhookSignature,
  WebhookReplayGuard,
} from './verify.ts'
export type { WebhookSignatureInput, WebhookVerification } from './verify.ts'
export { handleWebhookRequest } from './handler.ts'
export type { WebhookHandlerOptions, WebhookHeaders, WebhookResponse } from './handler.ts'
