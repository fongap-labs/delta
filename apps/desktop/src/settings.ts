/** Startup policy for optional Electron shell preferences, independent of the Host. */
import { DesktopSettingsFile, type DesktopUpdatePreferences } from './settings-file.ts'
import type { DesktopNetworkPreference } from '@deepseek-ai/dsh-client-ui-settings-general/types'

/** Resolved popup preference; channel failures do not disable a valid popup preference. */
export interface DesktopSettings {
  readonly updates: Pick<DesktopUpdatePreferences, 'allowTestAuthPopupWindow'>
  readonly network: DesktopNetworkPreference
}

/**
 * @param userData - Electron userData, independent of DSH_HOME.
 * @returns Validated shell preferences, independently defaulted on failure.
 */
export async function readDesktopSettings(userData: string): Promise<DesktopSettings> {
  const file = new DesktopSettingsFile(userData)
  const result = await file.initialize()
  const popup = result.kind === 'ready' ? result.fields.allowTestAuthPopupWindow : undefined
  const network = result.kind === 'ready' ? result.fields.network : undefined
  const error = result.kind === 'error' ? result.error
    : popup?.kind === 'invalid' ? popup.error : network?.kind === 'invalid' ? network.error : undefined
  if (error) {
    try { console.warn(`desktop settings: ${file.path}: using defaults because settings could not be loaded`, error) } catch (_logError) {
      // Optional popup settings remain disabled even when diagnostic output is unavailable.
    }
  }
  return {
    updates: { allowTestAuthPopupWindow: popup?.kind === 'valid' ? popup.value : false },
    network: network?.kind === 'valid' ? network.value : { mode: 'system' },
  }
}
