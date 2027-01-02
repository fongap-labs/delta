export const WEB_PRODUCT_PROTOCOL = 'delta-web-v1' as const
export interface UiModuleDescriptor {
  id: string
  inject?: string[]
  external?: string[]
  immediately?: boolean
  isolation?: 'script' | 'style' | 'scriptandstyle'
  config?: Record<string, unknown>
}
export interface WebProductBootstrap {
  protocol: typeof WEB_PRODUCT_PROTOCOL
  modules: UiModuleDescriptor[]
  extensions?: (UiModuleDescriptor & { url: string; rev: string })[]
  directoryPicker?: unknown
  access?: unknown
}

export interface RuntimeConfiguration {
  webStartupTimeoutMs?: number
  maxWebStartupOutputBytes?: number
  checkTimeoutMs?: number
  maxVersionOutputBytes?: number
}
export interface ProductEndpoint {
  url: string
  origin: string
  stop(): Promise<void>
  closed: Promise<number | null>
}
export const PORTABLE_DATA_DIRECTORIES = Object.freeze(['Home', 'UserData', 'Session', 'Logs', 'Temp', 'Runtime', 'Workspaces'])
export function parseLocalProductUrl(value: unknown) {
  if (typeof value !== 'string') return undefined
  try {
    const match = /^http:\/\/127\.0\.0\.1:(\d+)(?:\/|[?#]|$)/.exec(value)
    const url = new URL(value)
    const port = Number(match?.[1])
    if (!match || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' || url.username || url.password || url.hash
      || !Number.isInteger(port) || port < 1 || port > 65535) return undefined
    return { url: value, origin: url.origin }
  } catch { return undefined }
}
