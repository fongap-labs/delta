/**
 * SQLite storage backend plugin entry: registers the `sqlite` backend on the
 * storage hub. One database file hosts every routed unit, document-per-row
 * (`key TEXT` / `value TEXT` JSON); the disposer unregisters first, then closes
 * the medium.
 * @module @deepseek-ai/dsh-storage-sqlite
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerSqliteBackend, type Config } from './backend.ts'

export { Config } from './backend.ts'

/** Cordis plugin name. */
export const name = 'storage-sqlite'
/** The backend registers on the storage hub. */
export const inject = ['storage']

/**
 * Register the SQLite backend as `sqlite` on the storage hub.
 * @param ctx - Plugin context (must inject `storage`).
 * @param config - Validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  registerSqliteBackend(ctx, config)
}
