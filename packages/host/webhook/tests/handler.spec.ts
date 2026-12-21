import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { handleWebhookRequest } from '../src/handler.ts'
import { WebhookReplayGuard } from '../src/verify.ts'

const secret = 'shared-secret'
const timestamp = '1735000000'
const now = Number(timestamp) * 1000
const body = '{"action":"opened"}'
const sign = (ts: string, text: string): string =>
  `sha256=${createHmac('sha256', secret).update(`${ts}.${text}`).digest('hex')}`
const headers = (overrides: Record<string, string | undefined> = {}) => ({
  signature: sign(timestamp, body), timestamp, delivery: 'd1', event: 'issues.opened', ...overrides,
})

function options(overrides: Record<string, unknown> = {}) {
  const deliver = vi.fn()
  return {
    deliver,
    options: {
      secret, replay: new WebhookReplayGuard(), subscriptions: ['issues.*'], deliver, now: () => now, ...overrides,
    },
  }
}

describe('handleWebhookRequest', () => {
  it('accepts a signed subscribed delivery and dispatches the parsed payload', async () => {
    const { deliver, options: config } = options()
    await expect(handleWebhookRequest(headers(), body, config))
      .resolves.toEqual({ status: 202, body: { accepted: true } })
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      { type: 'issues.opened', deliveryId: 'd1', payload: { action: 'opened' } },
    )
  })

  it('refuses missing metadata, bad signatures, and stale timestamps', async () => {
    const { options: config } = options()
    expect((await handleWebhookRequest(headers({ signature: undefined }), body, config)).status).toBe(400)
    expect((await handleWebhookRequest(headers({ signature: `sha256=${'0'.repeat(64)}` }), body, config)).status).toBe(401)
    expect((await handleWebhookRequest(headers({ timestamp: '1' }), body, config)).status).toBe(401)
  })

  it('refuses a replayed delivery id', async () => {
    const { options: config } = options()
    expect((await handleWebhookRequest(headers(), body, config)).status).toBe(202)
    expect((await handleWebhookRequest(headers(), body, config)).status).toBe(409)
  })

  it('accepts an unsubscribed event without dispatching', async () => {
    const { deliver, options: config } = options()
    await expect(handleWebhookRequest(headers({ event: 'pull_request.opened' }), body, config))
      .resolves.toEqual({ status: 202, body: { accepted: true } })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('answers 500 on a failed dispatch and keeps the delivery retryable', async () => {
    const deliver = vi.fn().mockRejectedValueOnce(new Error('downstream is down')).mockResolvedValueOnce(undefined)
    const { options: config } = options({ deliver })
    expect((await handleWebhookRequest(headers(), body, config)).status).toBe(500)
    expect((await handleWebhookRequest(headers(), body, config)).status).toBe(202)
    expect(deliver).toHaveBeenCalledTimes(2)
  })
})
