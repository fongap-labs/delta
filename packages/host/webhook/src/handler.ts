/**
 * One inbound Webhook request handled over plain values: signature and
 * timestamp verification, replay refusal, event filtering, and dispatch.
 * The transport (HTTP server, queue) stays with the caller.
 * @module @deepseek-ai/dsh-webhook/handler
 */

import { DEFAULT_TOLERANCE_MS, matchesWebhookEvent, verifyWebhookSignature, type WebhookReplayGuard } from './verify.ts'

/** Headers the handler reads; names follow common Webhook providers. */
export interface WebhookHeaders {
  readonly signature?: string
  readonly timestamp?: string
  readonly delivery?: string
  readonly event?: string
}

/** One handler configuration. */
export interface WebhookHandlerOptions {
  /** Shared HMAC secret. */
  readonly secret: string
  /** Replay guard shared across deliveries. */
  readonly replay: WebhookReplayGuard
  /** Event patterns this endpoint subscribes to; `*` matches everything. */
  readonly subscriptions: readonly string[]
  /** Dispatch one accepted event; a rejection answers 500 so the provider retries. */
  readonly deliver: (
    event: { readonly type: string; readonly deliveryId: string; readonly payload: unknown },
  ) => Promise<void> | void
  /** Maximum accepted timestamp skew; defaults to the verifier's tolerance. */
  readonly toleranceMs?: number
  /** Current epoch milliseconds; defaults to the wall clock. */
  readonly now?: () => number
}

/** One handled request result. */
export interface WebhookResponse {
  readonly status: 202 | 400 | 401 | 409 | 500
  readonly body: { readonly accepted?: true; readonly reason?: string }
}

/**
 * Handle one inbound request described by its headers and exact body text.
 * @param headers - provider headers (signature, timestamp, delivery, event).
 * @param body - exact request body text.
 * @param options - secret, replay guard, subscriptions, and dispatch.
 * @returns 202 when accepted, 401 for an invalid signature, 409 for a replay,
 * 400 for missing metadata, 500 when dispatch fails (the delivery stays retryable).
 */
export async function handleWebhookRequest(
  headers: WebhookHeaders,
  body: string,
  options: WebhookHandlerOptions,
): Promise<WebhookResponse> {
  const { signature, timestamp, delivery, event } = headers
  if (signature === undefined || timestamp === undefined || delivery === undefined || event === undefined) {
    return { status: 400, body: { reason: 'missing webhook headers' } }
  }
  const now = options.now?.()
  const verdict = verifyWebhookSignature({
    secret: options.secret,
    body,
    signature,
    timestamp,
    ...(options.toleranceMs === undefined ? {} : { toleranceMs: options.toleranceMs }),
    ...(now === undefined ? {} : { now }),
  })
  if (!verdict.ok) return { status: 401, body: { reason: verdict.reason } }
  const raw = Number(timestamp)
  const at = raw < 1e12 ? raw * 1000 : raw
  if (!options.replay.admit(delivery, at + (options.toleranceMs ?? DEFAULT_TOLERANCE_MS), now)) {
    return { status: 409, body: { reason: 'duplicate delivery' } }
  }
  if (!matchesWebhookEvent(event, options.subscriptions)) return { status: 202, body: { accepted: true } }
  let payload: unknown
  try { payload = JSON.parse(body) } catch { payload = body }
  try {
    await options.deliver({ type: event, deliveryId: delivery, payload })
  } catch {
    // A failed dispatch must be retryable, so the delivery id is released.
    options.replay.forget(delivery)
    return { status: 500, body: { reason: 'delivery failed' } }
  }
  return { status: 202, body: { accepted: true } }
}
