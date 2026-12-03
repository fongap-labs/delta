/** Validation and Electron application for the shell-owned network preference. */

import { isValidUserProxyUrl } from '@deepseek-ai/dsh-http-proxy'
import type { DesktopNetworkPreference } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import type { Session } from 'electron'

/** Validate IPC values without retaining any renderer-owned object. */
export function isDesktopNetworkPreference(value: unknown): value is DesktopNetworkPreference {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  if (candidate.mode === 'system' || candidate.mode === 'direct') return Object.keys(candidate).length === 1
  return candidate.mode === 'proxy' && Object.keys(candidate).length === 2
    && typeof candidate.proxyUrl === 'string' && isValidUserProxyUrl(candidate.proxyUrl)
}

/** Normalize a validated proxy endpoint to its origin before persistence and routing. */
export function normalizeDesktopNetworkPreference(value: DesktopNetworkPreference): DesktopNetworkPreference {
  if (value.mode !== 'proxy') return value
  return { mode: 'proxy', proxyUrl: new URL(value.proxyUrl.trim()).origin }
}

/** Apply the selected route to Chromium-backed Desktop traffic. */
export async function applyDesktopNetworkPreference(
  target: Pick<Session, 'setProxy' | 'closeAllConnections'>,
  preference: DesktopNetworkPreference,
  shouldCloseExistingConnections = true,
): Promise<void> {
  if (preference.mode === 'system') await target.setProxy({ mode: 'system' })
  else if (preference.mode === 'direct') await target.setProxy({ mode: 'direct' })
  else await target.setProxy({ mode: 'fixed_servers', proxyRules: preference.proxyUrl })
  if (shouldCloseExistingConnections) await target.closeAllConnections()
}
