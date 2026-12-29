// Keep stream return values and cancellation signals intact across the host boundary.
const sessionMethods = ['listSessions', 'getSession', 'createSession', 'submitPrompt', 'cancel', 'historyPage'] as const
const interactiveMethods = [
  'searchSessions', 'selectModel', 'renameSession', 'forkSession', 'getAttachment', 'updateQueue',
  'resumeQueue', 'observeEvent', 'observeProjections', 'projections', 'observeState', 'wait', 'follow', 'control',
] as const

export const CORE_SESSION_METHODS = Object.freeze([...sessionMethods, 'resumeSession'] as const)
export const WEB_SESSION_METHODS = Object.freeze([...sessionMethods, ...interactiveMethods] as const)

export type CoreSessionMethod = typeof CORE_SESSION_METHODS[number]
export type WebSessionMethod = typeof WEB_SESSION_METHODS[number]
export type SessionMethod = CoreSessionMethod | WebSessionMethod

// Preserve each adapter method's own parameters, result, and stream type.
export function bindSessionOperations<T extends Record<CoreSessionMethod, (...args: never[]) => unknown>>(adapter: T, options?: { interactive?: false }): Readonly<Pick<T, CoreSessionMethod>>
export function bindSessionOperations<T extends Record<WebSessionMethod, (...args: never[]) => unknown>>(adapter: T, options: { interactive: true }): Readonly<Pick<T, WebSessionMethod>>
export function bindSessionOperations(adapter: Partial<Record<SessionMethod, unknown>>, { interactive = false }: { interactive?: boolean } = {}) {
  const operations: Partial<Record<SessionMethod, unknown>> = Object.create(null)
  for (const name of interactive ? WEB_SESSION_METHODS : CORE_SESSION_METHODS) {
    if (typeof adapter[name] !== 'function') throw new TypeError(`Missing session operation: ${name}`)
    operations[name] = (adapter[name] as (...args: never[]) => unknown).bind(adapter)
  }
  return Object.freeze(operations)
}
