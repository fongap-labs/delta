/** Request-local capture of provider retry instructions from HTTP responses. */

import type { FinishReason } from '@deepseek-ai/dsh-llm'
import type { FetchFunction } from '@earendil-works/pi-ai'

interface ProviderWait {
  readonly status: 429 | 503
  readonly delayMs: number | undefined
}

function positiveNumber(value: string | null): number | undefined {
  if (value === null || !/^\d+(?:\.\d+)?$/u.test(value.trim())) return undefined
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : undefined
}

/**
 * Parse provider wait headers without accepting zero, negative, or malformed delays.
 * @param headers - response headers from one provider request.
 * @param now - wall-clock milliseconds used to resolve HTTP-date values.
 * @returns the positive delay in milliseconds, when present.
 */
export function parseRetryAfter(headers: Headers, now = Date.now()): number | undefined {
  const milliseconds = positiveNumber(headers.get('retry-after-ms'))
  if (milliseconds !== undefined) return milliseconds
  const value = headers.get('retry-after')?.trim()
  if (value === undefined || value === '') return undefined
  const seconds = positiveNumber(value)
  if (seconds !== undefined) {
    const delayMs = seconds * 1_000
    return Number.isFinite(delayMs) ? delayMs : undefined
  }
  const timestamp = Date.parse(value)
  const delayMs = timestamp - now
  return Number.isFinite(timestamp) && Number.isFinite(delayMs) && delayMs > 0 ? delayMs : undefined
}

/**
 * Capture one HTTP response's retry instruction without replacing global fetch.
 * Each instance belongs to one model request, so concurrent streams cannot share state.
 * @param baseFetch - the fetch implementation selected by the provider runtime.
 * @returns a request-local fetch wrapper and matching failure annotation.
 */
export function createRetryAfterCapture(
  baseFetch: FetchFunction = globalThis.fetch.bind(globalThis),
): { readonly fetch: FetchFunction; readonly apply: (reason: FinishReason) => FinishReason } {
  let responseWait: ProviderWait | undefined
  const fetch: FetchFunction = async (input, init) => {
    const response = await baseFetch(input, init)
    responseWait = response.status === 429 || response.status === 503
      ? { status: response.status, delayMs: parseRetryAfter(response.headers) }
      : undefined
    return response
  }
  const apply = (reason: FinishReason): FinishReason => {
    if (reason.kind !== 'error' || responseWait?.delayMs === undefined) return reason
    const matchingCode = responseWait.status === 429 ? 'RATE_LIMIT' : 'SERVER'
    if (reason.failure.code !== matchingCode) return reason
    return {
      ...reason,
      failure: { ...reason.failure, providerRetryAfterMs: responseWait.delayMs },
    }
  }
  return { fetch, apply }
}
