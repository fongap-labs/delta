import { randomUUID } from 'node:crypto'
import { desktopAccountBackend, type DesktopAccountBackend } from './account-backend.ts'

export interface DesktopPreferences {
  readonly localePreference: string | null
  readonly themePreference: 'light' | 'dark' | 'system'
}

export interface DesktopBackend {
  readonly account: DesktopAccountBackend
  readPreferences(): Promise<DesktopPreferences>
  readLocalePreference(): Promise<string | null>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function connectDesktopBackend(
  hostUrl: string,
  cookie: string,
  send: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): DesktopBackend {
  const origin = new URL(hostUrl).origin
  const invoke = async (
    request: { namespace: string; method: string; args: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const rpcId = randomUUID()
    const method = `${request.namespace}/${request.method}`
    const response = await send(new URL(`/api/${method}`, origin).href, {
      method: 'POST', redirect: 'error', ...(signal === undefined ? {} : { signal }),
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: request.args } }),
    })
    if (!response.ok) throw new Error('desktop bootstrap: Host request failed')
    const envelope: unknown = await response.json()
    if (!record(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== rpcId
      || !record(envelope.result) || envelope.result.ok !== true) {
      throw new Error('desktop bootstrap: Host RPC failed')
    }
    return envelope.result.value
  }
  const localePreference = (namespaces: unknown[]): string | null => {
    const locale = namespaces.find(item => record(item) && item.ns === 'locale')
    if (!record(locale) || !record(locale.value)
      || (locale.value.preference !== undefined && typeof locale.value.preference !== 'string')) {
      throw new Error('desktop bootstrap: invalid locale preference')
    }
    return locale.value.preference ?? null
  }
  const preferences = async (): Promise<DesktopPreferences> => {
    const settings = await invoke({ namespace: 'settings', method: 'describe', args: {} })
    if (!record(settings) || !Array.isArray(settings.namespaces)) throw new Error('desktop bootstrap: settings unavailable')
    const namespaces: unknown[] = settings.namespaces
    const theme = namespaces.find(item => record(item) && item.ns === 'ui-theme')
    const preference = record(theme) && record(theme.value) ? theme.value.preference : undefined
    return {
      localePreference: localePreference(settings.namespaces),
      themePreference: preference === 'light' || preference === 'dark' || preference === 'system' ? preference : 'system',
    }
  }
  return {
    account: desktopAccountBackend(origin, invoke, cookie),
    readPreferences: preferences,
    async readLocalePreference() { return (await preferences()).localePreference },
  }
}
