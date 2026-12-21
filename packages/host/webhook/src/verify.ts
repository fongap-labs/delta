/**
 * Inbound Webhook verification: HMAC-SHA256 signatures over
 * `<timestamp>.<body>`, timestamp tolerance, a bounded replay guard, and
 * event-pattern matching. No transport, no workflow trigger, no secret store.
 * @module @deepseek-ai/dsh-webhook/verify
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

/** Default tolerated timestamp skew in milliseconds. */
export const DEFAULT_TOLERANCE_MS = 5 * 60 * 1000

/** Largest delivery-id cache a guard keeps before evicting the oldest entry. */
export const DEFAULT_MAXIMUM_DELIVERIES = 4_096

/** One signature verification request. */
export interface WebhookSignatureInput {
  /** Shared secret text. */
  readonly secret: string
  /** Exact request body text as received. */
  readonly body: string
  /** Signature header, with or without the `sha256=` prefix. */
  readonly signature: string
  /** Timestamp header in epoch seconds or milliseconds. */
  readonly timestamp: string
  /** Maximum accepted age and future skew; defaults to {@link DEFAULT_TOLERANCE_MS}. */
  readonly toleranceMs?: number
  /** Current epoch milliseconds; defaults to the wall clock. */
  readonly now?: number
}

/** One verification outcome; a refusal names the failed check. */
export type WebhookVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'malformed-signature' | 'timestamp-out-of-range' | 'signature-mismatch' }

/**
 * Verify one HMAC-SHA256 Webhook signature.
 * @param input - secret, body, signature, timestamp, and tolerance.
 * @returns whether the signature is current and correct, or why it is refused.
 */
export function verifyWebhookSignature(input: WebhookSignatureInput): WebhookVerification {
  const match = /^(?:sha256=)?([0-9a-f]{64})$/iu.exec(input.signature.trim())
  if (match === null || match[1] === undefined) return { ok: false, reason: 'malformed-signature' }
  const timestamp = Number(input.timestamp)
  if (!Number.isFinite(timestamp)) return { ok: false, reason: 'timestamp-out-of-range' }
  // Seconds are below 1e12 until the year 33658, so the unit is unambiguous.
  const at = timestamp < 1e12 ? timestamp * 1000 : timestamp
  const now = input.now ?? Date.now()
  const tolerance = input.toleranceMs ?? DEFAULT_TOLERANCE_MS
  if (Math.abs(now - at) > tolerance) return { ok: false, reason: 'timestamp-out-of-range' }
  const expected = createHmac('sha256', input.secret).update(`${input.timestamp}.${input.body}`).digest()
  const received = Buffer.from(match[1], 'hex')
  return received.length === expected.length && timingSafeEqual(received, expected)
    ? { ok: true }
    : { ok: false, reason: 'signature-mismatch' }
}

/**
 * Bounded replay guard: remembers delivery ids until their signature
 * timestamp expires, evicting the oldest entry when full.
 */
export class WebhookReplayGuard {
  private readonly seen = new Map<string, number>()
  private readonly maximum: number

  /**
   * @param maximum - largest number of remembered delivery ids.
   */
  constructor(maximum = DEFAULT_MAXIMUM_DELIVERIES) {
    this.maximum = maximum
  }

  /**
   * Admit one delivery id at most once within its validity window.
   * @param deliveryId: stable id of the delivery.
   * @param expiresAt - epoch milliseconds after which the id may be forgotten.
   * @param now - current epoch milliseconds.
   * @returns false for a duplicate delivery or a full guard that cannot evict.
   */
  admit(deliveryId: string, expiresAt: number, now = Date.now()): boolean {
    for (const [id, expiry] of this.seen) {
      if (expiry > now) break
      this.seen.delete(id)
    }
    if (this.seen.has(deliveryId)) return false
    if (this.seen.size >= this.maximum) {
      const oldest = this.seen.keys().next()
      if (oldest.done === true) return false
      this.seen.delete(oldest.value)
    }
    this.seen.set(deliveryId, expiresAt)
    return true
  }

  /** Number of remembered delivery ids. */
  get size(): number {
    return this.seen.size
  }

  /**
   * Forget one delivery id so a failed dispatch can be retried.
   * @param deliveryId - id to forget.
   */
  forget(deliveryId: string): void {
    this.seen.delete(deliveryId)
  }
}

/**
 * Whether an event type matches any subscription pattern (`*` matches any run).
 * @param event - event type such as `issues.opened`.
 * @param patterns - subscription patterns such as `issues.*` or `*`.
 * @returns whether at least one pattern matches.
 */
export function matchesWebhookEvent(event: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    if (pattern === '*') return true
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '.*')
    return new RegExp(`^${escaped}$`, 'u').test(event)
  })
}
