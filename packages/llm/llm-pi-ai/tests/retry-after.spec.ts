import { describe, expect, it, vi } from 'vitest'
import { createRetryAfterCapture, parseRetryAfter } from '../src/retry-after.ts'

describe('provider Retry-After parsing', () => {
  const now = Date.UTC(2026, 10, 30, 0, 0, 0)

  it('prefers a valid millisecond header', () => {
    expect(parseRetryAfter(new Headers({ 'retry-after-ms': '2500', 'retry-after': '30' }), now)).toBe(2_500)
  })

  it.each([
    ['seconds', new Headers({ 'retry-after': '30' }), 30_000],
    ['HTTP date', new Headers({ 'retry-after': new Date(now + 30_000).toUTCString() }), 30_000],
    ['standard delay after an invalid millisecond value', new Headers({ 'retry-after-ms': '-1', 'retry-after': '2' }), 2_000],
  ])('parses %s', (_name, headers, delayMs) => {
    expect(parseRetryAfter(headers, now)).toBe(delayMs)
  })

  it.each([
    new Headers({ 'retry-after': '0' }),
    new Headers({ 'retry-after': '-1' }),
    new Headers({ 'retry-after': 'not a date' }),
    new Headers({ 'retry-after': new Date(now - 1).toUTCString() }),
  ])('ignores invalid or expired delay headers', (headers) => {
    expect(parseRetryAfter(headers, now)).toBeUndefined()
  })
})

describe('request-local Retry-After capture', () => {
  it.each([
    { status: 429, responseCode: 'RATE_LIMIT', matchCode: 'RATE_LIMIT' },
    { status: 503, responseCode: 'SERVER', matchCode: 'SERVER' },
  ] as const)('annotates matching HTTP $status failures only', async ({ status, responseCode, matchCode }) => {
    const response = new Response('{}', { status, headers: { 'retry-after': '30' } })
    const capture = createRetryAfterCapture(vi.fn<typeof fetch>().mockResolvedValue(response))
    await capture.fetch('https://provider.example/v1/chat/completions')
    expect(capture.apply({ kind: 'error', failure: { message: 'temporary failure', code: responseCode } })).toEqual({
      kind: 'error', failure: { message: 'temporary failure', code: matchCode, providerRetryAfterMs: 30_000 },
    })
    expect(capture.apply({ kind: 'error', failure: { message: 'rate limited', code: 'QUOTA' } })).toEqual({
      kind: 'error', failure: { message: 'rate limited', code: 'QUOTA' },
    })
  })

  it('does not reuse another response or expose a delay for unsupported statuses', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '30' } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
    const capture = createRetryAfterCapture(fetch)
    await capture.fetch('https://provider.example/v1/chat/completions')
    await capture.fetch('https://provider.example/v1/chat/completions')
    expect(capture.apply({ kind: 'error', failure: { message: 'server error', code: 'SERVER' } })).toEqual({
      kind: 'error', failure: { message: 'server error', code: 'SERVER' },
    })
  })
})
