import { describe, expect, it, vi } from 'vitest'
import { applyDesktopNetworkPreference, isDesktopNetworkPreference, normalizeDesktopNetworkPreference } from '../src/network-settings.ts'

describe('desktop network preference', () => {
  it('accepts only exact preference shapes and credential-free proxy addresses', () => {
    expect(isDesktopNetworkPreference({ mode: 'system' })).toBe(true)
    expect(isDesktopNetworkPreference({ mode: 'direct' })).toBe(true)
    expect(isDesktopNetworkPreference({ mode: 'proxy', proxyUrl: 'http://proxy.example:8080' })).toBe(true)
    expect(isDesktopNetworkPreference({ mode: 'proxy', proxyUrl: 'http://user:secret@proxy-host:8080' })).toBe(false)
    expect(isDesktopNetworkPreference({ mode: 'direct', proxyUrl: 'http://proxy.example:8080' })).toBe(false)
  })

  it('normalizes custom proxy addresses before persistence', () => {
    expect(normalizeDesktopNetworkPreference({ mode: 'proxy', proxyUrl: 'http://proxy.example:8080/' }))
      .toEqual({ mode: 'proxy', proxyUrl: 'http://proxy.example:8080' })
  })

  it.each([
    [{ mode: 'system' }, { mode: 'system' }],
    [{ mode: 'direct' }, { mode: 'direct' }],
    [{ mode: 'proxy', proxyUrl: 'http://proxy.example:8080' }, {
      mode: 'fixed_servers', proxyRules: 'http://proxy.example:8080',
    }],
  ] as const)('applies %s to Electron', async (preference, expected) => {
    const setProxy = vi.fn(async () => {})
    const closeAllConnections = vi.fn(async () => {})
    await applyDesktopNetworkPreference({ setProxy, closeAllConnections }, preference)
    expect(setProxy).toHaveBeenCalledWith(expected)
    expect(closeAllConnections).toHaveBeenCalledOnce()
  })
})
