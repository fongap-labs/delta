import { describe, expect, it, vi } from 'vitest'
import { createBrowserProvider, validateBrowserAction } from '../src/index.ts'

const exec = { agent: { session: { id: 'session-1' } }, signal: new AbortController().signal }

describe('validateBrowserAction', () => {
  it('accepts observation actions and freezes the result', () => {
    expect(validateBrowserAction({ action: 'inspect' })).toEqual({ action: 'inspect' })
    expect(validateBrowserAction({ action: 'close' })).toEqual({ action: 'close' })
    expect(Object.isFrozen(validateBrowserAction({ action: 'inspect' }))).toBe(true)
    expect(() => validateBrowserAction({ action: 'launch' })).toThrow(/Invalid browser action/)
  })

  it('requires the fields each action depends on', () => {
    expect(() => validateBrowserAction({ action: 'open' })).toThrow(/requires a URL/)
    expect(() => validateBrowserAction({ action: 'click' })).toThrow(/requires a selector/)
    expect(() => validateBrowserAction({ action: 'fill', selector: '#q' })).toThrow(/requires text/)
    expect(() => validateBrowserAction({ action: 'press' })).toThrow(/requires a key/)
    expect(validateBrowserAction({ action: 'click', selector: '#q' })).toEqual({ action: 'click', selector: '#q' })
  })

  it('normalizes credential-free HTTP(S) URLs and refuses anything else', () => {
    expect(validateBrowserAction({ action: 'open', url: 'https://example.test/a' }))
      .toMatchObject({ url: 'https://example.test/a' })
    expect(() => validateBrowserAction({ action: 'open', url: 'ftp://example.test/' })).toThrow(/HTTP or HTTPS/)
    const credentialed = new URL('https://example.test/')
    credentialed.username = 'user'
    credentialed.password = 'pass'
    expect(() => validateBrowserAction({ action: 'open', url: credentialed.toString() })).toThrow(/credential-free/)
    expect(() => validateBrowserAction({ action: 'open', url: 'not a url' })).toThrow()
  })

  it('bounds string fields and key syntax', () => {
    expect(() => validateBrowserAction({ action: 'fill', selector: '#q', text: '' })).toThrow(/text/)
    expect(() => validateBrowserAction({ action: 'press', key: 'Ctrl Enter' })).toThrow(/browser key/)
    expect(validateBrowserAction({ action: 'press', key: 'Control+Enter' })).toMatchObject({ key: 'Control+Enter' })
  })
})

describe('createBrowserProvider', () => {
  it('returns a denial without launching a browser', async () => {
    const launch = vi.fn()
    const provider = createBrowserProvider({
      root: process.cwd(),
      chromium: { launchPersistentContext: launch },
      attachments: { saveImage: vi.fn() },
      approval: { request: vi.fn(async () => 'denied') },
    })
    await expect(provider.execute({ action: 'open', url: 'https://example.test/' }, exec))
      .resolves.toMatchObject({ status: 'denied' })
    expect(launch).not.toHaveBeenCalled()
    await provider.dispose()
  })
})
