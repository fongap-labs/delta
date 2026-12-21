import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { matchesWebhookEvent, verifyWebhookSignature, WebhookReplayGuard } from '../src/verify.ts'

const secret = 'shared-secret'
const body = '{"action":"opened"}'
const timestamp = '1735000000'
const now = Number(timestamp) * 1000
const sign = (ts: string, text: string): string =>
  `sha256=${createHmac('sha256', secret).update(`${ts}.${text}`).digest('hex')}`

describe('verifyWebhookSignature', () => {
  it('accepts a current correct signature with or without the sha256 prefix', () => {
    expect(verifyWebhookSignature({ secret, body, signature: sign(timestamp, body), timestamp, now })).toEqual({ ok: true })
    expect(verifyWebhookSignature({
      secret, body, signature: sign(timestamp, body).slice('sha256='.length), timestamp, now,
    })).toEqual({ ok: true })
  })

  it('refuses a stale timestamp, a tampered body, and a malformed signature', () => {
    expect(verifyWebhookSignature({
      secret, body, signature: sign(timestamp, body), timestamp, now: now + 10 * 60 * 1000,
    })).toEqual({ ok: false, reason: 'timestamp-out-of-range' })
    expect(verifyWebhookSignature({
      secret, body: `${body} `, signature: sign(timestamp, body), timestamp, now,
    })).toEqual({ ok: false, reason: 'signature-mismatch' })
    expect(verifyWebhookSignature({ secret, body, signature: 'nope', timestamp, now }))
      .toEqual({ ok: false, reason: 'malformed-signature' })
  })
})

describe('WebhookReplayGuard', () => {
  it('admits each delivery once, evicts the oldest when full, and forgets expired ids', () => {
    const guard = new WebhookReplayGuard(2)
    expect(guard.admit('d1', 1000, 0)).toBe(true)
    expect(guard.admit('d1', 1000, 0)).toBe(false)
    expect(guard.admit('d2', 1000, 0)).toBe(true)
    expect(guard.admit('d3', 1000, 0)).toBe(true)
    expect(guard.size).toBe(2)
    expect(guard.admit('d1', 1000, 2000)).toBe(true)
  })
})

describe('matchesWebhookEvent', () => {
  it('matches exact, wildcard, and star patterns only', () => {
    expect(matchesWebhookEvent('issues.opened', ['issues.opened'])).toBe(true)
    expect(matchesWebhookEvent('issues.opened', ['issues.*'])).toBe(true)
    expect(matchesWebhookEvent('issues.opened', ['*'])).toBe(true)
    expect(matchesWebhookEvent('issues.opened', ['pull_request.*'])).toBe(false)
    expect(matchesWebhookEvent('issues.opened', [])).toBe(false)
  })
})
