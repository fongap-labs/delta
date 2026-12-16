/**
 * Shared filesystem path helpers for Delta user data.
 *
 * @module @deepseek-ai/dsh-home-paths
 */

import { opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

/** Directory name for the default Delta home under the OS home. */
export const DELTA_HOME_DIR_NAME = '.delta'

/** Stable user-facing display form for the default Delta home. */
export const DEFAULT_DELTA_HOME_DISPLAY = `~/${DELTA_HOME_DIR_NAME}`

/** Environment variable that overrides the default Delta home. */
export const DELTA_HOME_ENV = 'DELTA_HOME'

/** Legacy environment variable honored only as an explicit compatibility override. */
export const DSH_HOME_ENV = 'DSH_HOME'

/** Legacy DSH home directory name, retained for explicit migration tests and documentation. */
export const DSH_HOME_DIR_NAME = '.dsh'

/** Legacy display form for the DSH home; never the default Delta data root. */
export const DEFAULT_DSH_HOME_DISPLAY = `~/${DSH_HOME_DIR_NAME}`

/** Directory name for the default shared agent configuration root under the OS home. */
export const AGENTS_HOME_DIR_NAME = '.agents'

/** Stable user-facing display form for the default shared agent configuration root. */
export const DEFAULT_AGENTS_HOME_DISPLAY = `~/${AGENTS_HOME_DIR_NAME}`

/** Environment variable that overrides the default shared agent configuration root. */
export const AGENTS_HOME_ENV = 'DSH_AGENTS_HOME'

/**
 * Give a native filesystem watcher one canonical spelling of a path, even
 * when its final components do not exist yet. The deepest existing ancestor
 * is resolved through {@link realpath}; when a suffix is missing, that
 * ancestor is also proved to be an enumerable directory before the suffix is
 * restored. This prevents Windows from treating a regular-file ancestor as
 * ordinary absence, and prevents short-name aliases from being mixed with
 * long paths emitted by the native watcher backend.
 * @param path - Watch target or root, resolved against the current directory.
 * @returns the target with its existing ancestor canonicalized.
 * @throws when ancestor traversal encounters an error other than absence, or
 * the existing ancestor of a missing suffix is not an enumerable directory.
 */
export async function canonicalizeWatchPath(path: string): Promise<string> {
  let current = resolve(path)
  const missing: string[] = []
  while (true) {
    try {
      const canonical = await realpath(current)
      if (missing.length > 0) {
        // A Windows file-as-parent probe reports ENOENT. Opening the resolved
        // ancestor preserves the cross-platform directory requirement.
        const directory = await opendir(canonical)
        await directory.close()
      }
      return join(canonical, ...missing.reverse())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const parent = dirname(current)
      /* v8 ignore next -- a filesystem root exists, so traversal resolves before this guard */
      if (parent === current) throw error
      missing.push(basename(current))
      current = parent
    }
  }
}

/**
 * Resolve the default Delta home using Node's platform path rules.
 * @returns the absolute default Delta home path.
 */
export function defaultDeltaHome(): string {
  return join(homedir(), DELTA_HOME_DIR_NAME)
}

/**
 * Legacy alias for {@link defaultDeltaHome}; new code should use the Delta name.
 * @returns the absolute default Delta home path.
 */
export function defaultDshHome(): string {
  return defaultDeltaHome()
}

/**
 * Resolve the default shared agent configuration root using Node's platform path rules.
 * @returns the absolute default shared agent configuration root.
 */
export function defaultAgentsHome(): string {
  return join(homedir(), AGENTS_HOME_DIR_NAME)
}

/**
 * Expand supported tilde prefixes against the operating-system home.
 * @param path - configured path that may begin with `~`, `~/`, or `~\`.
 * @returns the expanded path, or the original value when no supported prefix is present.
 */
export function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/**
 * Resolve one user-data root from an explicit path, environment overrides, and a default.
 * @param configured - explicit path, which has highest precedence.
 * @param env - environment mapping to read.
 * @param envNames - environment variable names that override the default, in priority order.
 * @param fallback - default root, used when neither the explicit path nor an environment provides one.
 * @returns the normalized absolute root.
 */
function resolveRoot(
  configured: string | undefined,
  env: Record<string, string | undefined>,
  envNames: readonly string[],
  fallback: () => string,
): string {
  const selected = configured ?? envNames
    .map(name => env[name])
    .find(value => value !== undefined && value.trim().length > 0)
    ?? fallback()
  return resolve(expandHomePath(selected))
}

/**
 * Label one resolved user-data root symbolically for user-facing display.
 * @param resolvedRoot - absolute path returned by the matching resolver.
 * @param defaultRoot - absolute default root whose symbolic label applies to a match.
 * @param defaultLabel - symbolic label for the default root.
 * @param env - environment mapping used to identify the override label.
 * @param envNames - environment variable names that may have supplied the override, in priority order.
 * @returns the symbolic label.
 */
function rootDisplay(
  resolvedRoot: string,
  defaultRoot: string,
  defaultLabel: string,
  env: Record<string, string | undefined>,
  envNames: readonly string[],
): string {
  if (resolvedRoot === resolve(defaultRoot)) return defaultLabel
  const populated = envNames.filter(name => (env[name] ?? '').trim().length > 0)
  const matching = populated.find(name => resolve(expandHomePath(env[name] ?? '')) === resolvedRoot)
  return `$${matching ?? populated[0] ?? envNames[0] ?? 'DELTA_HOME'}`
}

/**
 * Resolve the single-root Delta home.
 *
 * Precedence, highest first: an explicit configured path, `$DELTA_HOME`, the
 * legacy explicit `$DSH_HOME` compatibility override, then `~/.delta`. Delta
 * keeps all of its user data under one root and no longer shares the upstream
 * Harness default directory. Empty or whitespace-only overrides are treated
 * as unset, so a blank value never resolves the home to the current working
 * directory.
 * @param configured - explicit Delta-home override, which has highest precedence.
 * @param env - environment mapping used to read `DELTA_HOME` and legacy `DSH_HOME`.
 * @returns the normalized absolute Delta home path.
 */
export function resolveDeltaHome(
  configured?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return resolveRoot(configured, env, [DELTA_HOME_ENV, DSH_HOME_ENV], defaultDeltaHome)
}

/**
 * Compatibility alias for {@link resolveDeltaHome}; existing consumers keep the
 * historical DSH export name while resolving the Delta-owned data root.
 * @param configured - explicit home override.
 * @param env - environment mapping to read.
 * @returns the normalized absolute Delta home path.
 */
export function resolveDshHome(
  configured?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return resolveDeltaHome(configured, env)
}

/**
 * Resolve the shared agent configuration root.
 *
 * Precedence, highest first: an explicit configured path, `$DSH_AGENTS_HOME`,
 * then `~/.agents`. The root holds configuration shared with other agent tools,
 * so it stays independent of the Delta home. An empty or
 * whitespace-only `$DSH_AGENTS_HOME` is treated as unset, so a blank override
 * never resolves the root to the current working directory.
 * @param configured - explicit shared-root override, which has highest precedence.
 * @param env - environment mapping used to read `DSH_AGENTS_HOME`.
 * @returns the normalized absolute shared agent configuration root.
 */
export function resolveAgentsHome(configured?: string, env: Record<string, string | undefined> = process.env): string {
  return resolveRoot(configured, env, [AGENTS_HOME_ENV], defaultAgentsHome)
}

/**
 * Join path segments onto the resolved Delta home. It addresses the
 * existing top-level entries; a new path uses {@link dshPath} with its category.
 * @param segments - path segments appended to the Delta home; an empty list returns the home itself.
 * @returns the normalized absolute joined path.
 */
export function dshHomePath(...segments: string[]): string {
  return join(resolveDeltaHome(), ...segments)
}

/**
 * Join path segments onto the resolved Delta home's `cache` directory without creating it; no arguments returns the directory itself.
 * @param optionsOrSegment - explicit home override, or the first path segment; omission uses the default home resolution.
 * @param segments - additional path segments after the first child, if any.
 * @returns the normalized absolute cache path.
 */
export function dshCachePath(optionsOrSegment: { dshHome?: string } | string = {}, ...segments: string[]): string {
  if (typeof optionsOrSegment === 'string') return dshPath('cache', optionsOrSegment, ...segments)
  return dshPath({ category: 'cache', dshHome: optionsOrSegment.dshHome }, ...segments)
}

/**
 * Category directory under the Delta home, named after the XDG Base Directory
 * kinds. A new file kept under the Delta home belongs to exactly one category,
 * and the category directory name equals the category. Existing top-level
 * entries, such as `sessions/`, `profiles/`, and `.credentials.yaml`, keep
 * their current layout inside the Delta-owned root; legacy DSH data is not read
 * unless the user explicitly enables migration or the compatibility override.
 *
 * - `config`: files a person writes or edits to configure Delta.
 * - `data`: durable records whose loss loses user work, sign-ins, or installed
 *   software, such as Sessions, profiles, attachments, credentials, and runtimes.
 * - `state`: records that persist across runs but whose loss only resets
 *   history or derived indexes, such as logs, upload indexes, and ids.
 * - `cache`: content that can be rebuilt or downloaded again.
 * - `backup`: backup archives written by Delta; deleting them never affects
 *   a running product or the records they copy.
 */
export type DshHomeCategory = 'config' | 'data' | 'state' | 'cache' | 'backup'

/** A category directory under an explicitly configured Delta home. */
export interface DshPathLocation {
  /** Category directory to join under. */
  category: DshHomeCategory
  /**
   * Explicit Delta-home override, resolved by {@link resolveDeltaHome};
   * omission uses `$DELTA_HOME`, legacy `$DSH_HOME`, then `~/.delta`.
   */
  dshHome?: string | undefined
}

/**
 * Join path segments onto one category directory of the Delta home without
 * creating it. An owner passes its own directory name, normally its package
 * name without the `@deepseek-ai/dsh-` prefix, as the first segment.
 * @param location - category under the resolved home, or a category with an explicit home override.
 * @param segments - path segments appended to the category directory; an empty list returns the category directory.
 * @returns the normalized absolute path.
 */
export function dshPath(location: DshHomeCategory | DshPathLocation, ...segments: string[]): string {
  const { category, dshHome } = typeof location === 'string' ? { category: location, dshHome: undefined } : location
  return join(resolveDeltaHome(dshHome), category, ...segments)
}

/**
 * Describe a resolved Delta home symbolically for user-facing display.
 *
 * It never returns an absolute machine path: the default home is labelled
 * `~/.delta`, and a configured home is labelled with the environment variable
 * that supplied it (`$DELTA_HOME`, or legacy `$DSH_HOME`).
 * @param resolvedHome - the absolute path returned by {@link resolveDeltaHome}.
 * @param env - environment mapping used to identify the override label.
 * @returns `~/.delta` for the default home, otherwise `$DELTA_HOME` or legacy `$DSH_HOME`.
 */
export function dshHomeDisplay(
  resolvedHome: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return rootDisplay(resolvedHome, defaultDeltaHome(), DEFAULT_DELTA_HOME_DISPLAY, env, [DELTA_HOME_ENV, DSH_HOME_ENV])
}

/**
 * Describe a resolved shared agent configuration root symbolically for user-facing display.
 *
 * It never returns an absolute machine path: the default root is labelled
 * `~/.agents`, and any configured root is labelled `$DSH_AGENTS_HOME`.
 * @param resolvedHome - the absolute path returned by {@link resolveAgentsHome}.
 * @param env - environment mapping used to identify the override label.
 * @returns `~/.agents` for the default root, otherwise `$DSH_AGENTS_HOME`.
 */
export function agentsHomeDisplay(
  resolvedHome: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return rootDisplay(resolvedHome, defaultAgentsHome(), DEFAULT_AGENTS_HOME_DISPLAY, env, [AGENTS_HOME_ENV])
}
