import { describe, expect, it } from 'vitest'
import { classifyCommonHttpStatus } from '../src/error.ts'

describe('classifyCommonHttpStatus', () => {
  it.each([
    [400, 'INVALID_REQUEST'],
    [401, 'AUTH'],
    [402, 'QUOTA'],
    [403, 'AUTH'],
    [408, 'TIMEOUT'],
    [413, 'INVALID_REQUEST'],
    [429, 'RATE_LIMIT'],
    [500, 'SERVER'],
    [599, 'SERVER'],
  ] as const)('maps HTTP %i to %s', (status, code) => {
    expect(classifyCommonHttpStatus(status)).toBe(code)
  })

  it.each([300, 404, 600])('leaves HTTP %i to provider-specific handling', (status) => {
    expect(classifyCommonHttpStatus(status)).toBeUndefined()
  })
})
