/** Resolve the update channel sealed into the installed application manifest. */
import { normalizeDesktopUpdateChannel } from './settings-file.ts'
import type { DesktopUpdatePreferences } from './settings-file.ts'

/** Installer-owned channel, independent of release version and upload environment. */
export type DesktopUpdateChannel = DesktopUpdatePreferences['channel']

/**
 * Read the packaged channel; missing or legacy nightly manifests resolve to the canonical beta channel.
 * @param manifest Parsed application manifest.
 * @returns Validated channel. Invalid explicit values reject instead of changing feeds.
 */
export function desktopUpdateChannel(manifest: unknown): DesktopUpdateChannel {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop update: invalid application manifest')
  if (!('dshDesktopUpdateChannel' in manifest)) return 'beta'
  const channel = normalizeDesktopUpdateChannel(manifest.dshDesktopUpdateChannel)
  if (channel === undefined) throw new Error('desktop update: invalid packaged channel')
  return channel
}
