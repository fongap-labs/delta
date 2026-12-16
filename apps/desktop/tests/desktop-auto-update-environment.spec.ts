import { describe, expect, it } from 'vitest'
import {
  desktopUpdateMetadataFilename,
  resolveDesktopAutoUpdateConfig,
  resolveDesktopUpdateChannel,
} from '../scripts/desktop-auto-update-environment.mjs'

describe('desktop release update channels', () => {
  it('defaults packaging to canonical beta and accepts beta or stable only', () => {
    expect(resolveDesktopUpdateChannel({})).toBe('beta')
    expect(resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: 'beta' })).toBe('beta')
    expect(resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: 'stable' })).toBe('stable')
    for (const channel of ['nightly', 'latest', 'alpha', 'BETA']) {
      expect(() => resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: channel })).toThrow(/invalid update channel/u)
    }
  })

  it('derives feed filenames from the selected channel and normalizes the platform suffix', () => {
    expect(desktopUpdateMetadataFilename('1.2.3', 'win32')).toBe('beta.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'darwin')).toBe('beta-mac.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'win32', 'stable')).toBe('stable.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'darwin', 'stable')).toBe('stable-mac.yml')
    expect(() => desktopUpdateMetadataFilename('1.2.3', 'win32', 'nightly' as 'beta')).toThrow(/invalid update channel/u)
  })

  it('resolves the public feed and binary prefixes for the selected channel', () => {
    const env = {
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'test',
      DSH_DESKTOP_UPDATE_CHANNEL: 'beta',
      DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: '0123456789abcdef0123456789abcdef',
    }
    expect(resolveDesktopAutoUpdateConfig(env, 'win32', 'x64')).toMatchObject({
      environment: 'test',
      channel: 'beta',
      target: 'win-x64',
      keyPrefix: 'dsh-desk/0123456789abcdef0123456789abcdef/feeds/win-x64',
      binaryKeyPrefix: 'dsh-desk/0123456789abcdef0123456789abcdef/bin/win-x64',
      publicUrl: 'https://updates.example.com/dsh-desk/0123456789abcdef0123456789abcdef/feeds/win-x64/',
    })
    expect(resolveDesktopAutoUpdateConfig({ ...env, DSH_DESKTOP_UPDATE_CHANNEL: 'stable' }, 'win32', 'x64'))
      .toMatchObject({
        channel: 'stable',
        binaryKeyPrefix: 'dsh-desk/0123456789abcdef0123456789abcdef/bin/win-x64/stable',
      })
  })
})
