/**
 * Delta public identity used by web providers when they identify themselves
 * to a remote service. Kept out of the plugin entry so the entry exports only
 * what the Loader consumes.
 * @module @deepseek-ai/dsh-web/identity
 */

import { createRequire } from 'node:module'

// The Delta carrier supplies its release version before loading profile
// plugins; direct library users fall back to this package's own version.
const { version: packageVersion } = createRequire(import.meta.url)('../package.json') as { version: string }

/**
 * `User-Agent` for web providers that identify themselves to a remote service:
 * Delta's public product identity with its home URL, never upstream product
 * identity and never a browser disguise. The version follows
 * `DELTA_RELEASE_VERSION` when a carrier supplies it.
 */
export const WEB_USER_AGENT = `delta/${process.env.DELTA_RELEASE_VERSION || packageVersion} (+https://github.com/fongap-labs/delta)`
