/** Shared shell settings storage; reads have no side effects and fields fail independently. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { isValidUserProxyUrl } from '@deepseek-ai/dsh-http-proxy'
import type { DesktopNetworkPreference } from '@deepseek-ai/dsh-client-ui-settings-general/types'

/** Legacy channel value kept readable so existing settings migrate to beta on the next save. */
const LEGACY_BETA_CHANNEL = 'nightly'
const updateChannelSchema = z.enum(['beta', 'stable', LEGACY_BETA_CHANNEL])
  .transform(value => value === LEGACY_BETA_CHANNEL ? 'beta' as const : value)
const preferencesSchema = z.object({
  allowTestAuthPopupWindow: z.boolean(),
  channel: updateChannelSchema,
})
const networkPreferenceSchema: z.ZodType<DesktopNetworkPreference> = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('system') }),
  z.object({ mode: z.literal('direct') }),
  z.object({ mode: z.literal('proxy'), proxyUrl: z.string().refine(isValidUserProxyUrl) }),
])
const documentSchema = z.looseObject({ updates: z.looseObject({}).optional(), network: z.unknown().optional() })

/** Known field values before consumers supply defaults for absent fields. */
export type DesktopUpdatePreferences = z.infer<typeof preferencesSchema>
/** Unknown root and updates fields survive a read-modify-write operation. */
export type DesktopSettingsDocument = z.infer<typeof documentSchema>
/** Handling-relevant failure details; validation failures never include document contents. */
export type DesktopSettingsProblem =
  | { kind: 'read' }
  | { kind: 'invalid'; reason: 'json' | 'structure' }
  | { kind: 'invalid'; reason: 'field'; field: keyof DesktopUpdatePreferences | 'network' }
  | { kind: 'write'; operation: 'initialize' | 'save'; effect: 'unchanged' | 'unknown' | 'written' }

/** A storage or validation failure; business consumers decide fallback or suspension. */
export class DesktopSettingsFileError extends Error {
  /**
   * @param path - Settings file location, never file contents.
   */
  constructor(readonly problem: DesktopSettingsProblem, readonly path: string, options?: ErrorOptions) {
    super(`desktop settings: ${problem.kind}: ${path}`, options)
  }
}

/** Absence permits a caller default; an invalid explicit field does not. */
export type DesktopSettingsField<T> =
  | { kind: 'absent' }
  | { kind: 'valid'; value: T }
  | { kind: 'invalid'; error: DesktopSettingsFileError }

/** File state and independent field results; a missing file is never implicitly created. */
export type DesktopSettingsRead =
  | { kind: 'missing' }
  | { kind: 'error'; error: DesktopSettingsFileError }
  | {
    kind: 'ready'
    document: DesktopSettingsDocument
    fields: { [K in keyof DesktopUpdatePreferences]: DesktopSettingsField<DesktopUpdatePreferences[K]> }
      & { network: DesktopSettingsField<DesktopNetworkPreference> }
  }

function field<T>(schema: z.ZodType<T>, value: unknown, name: keyof DesktopUpdatePreferences | 'network', path: string): DesktopSettingsField<T> {
  if (value === undefined) return { kind: 'absent' }
  const result = schema.safeParse(value)
  return result.success ? { kind: 'valid', value: result.data }
    : { kind: 'invalid', error: new DesktopSettingsFileError({ kind: 'invalid', reason: 'field', field: name }, path) }
}

/**
 * Normalize a channel at the IPC or file boundary, mapping the legacy nightly storage value to beta.
 * @param value - untrusted channel candidate.
 * @returns the canonical beta/stable channel, or undefined when invalid.
 */
export function normalizeDesktopUpdateChannel(value: unknown): DesktopUpdatePreferences['channel'] | undefined {
  const result = preferencesSchema.shape.channel.safeParse(value)
  return result.success ? result.data : undefined
}

/**
 * Validate a channel at the IPC boundary, accepting legacy nightly as a compatibility alias.
 */
export function isDesktopUpdateChannel(value: unknown): value is DesktopUpdatePreferences['channel'] | typeof LEGACY_BETA_CHANNEL {
  return normalizeDesktopUpdateChannel(value) !== undefined
}

/**
 * @param userData - Electron userData, independent of Host and DSH_HOME.
 */
function desktopSettingsPath(userData: string): string {
  return join(userData, 'desktop', 'settings.json')
}

/** File operations do not watch, cache, choose defaults or apply runtime preferences. */
export class DesktopSettingsFile {
  readonly path: string

  /** @param userData - Electron userData, independent of Host and DSH_HOME. */
  constructor(userData: string) { this.path = desktopSettingsPath(userData) }

  /** @returns Fresh file and field states; performs no creation or repair. */
  async read(): Promise<DesktopSettingsRead> {
    let raw: string
    try { raw = await readFile(this.path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
      return { kind: 'error', error: new DesktopSettingsFileError({ kind: 'read' }, this.path, { cause: error }) }
    }
    let value: unknown
    try { value = JSON.parse(raw) } catch (_error) {
      // SyntaxError can quote user content; diagnostics expose only the file and failure category.
      return { kind: 'error', error: new DesktopSettingsFileError({ kind: 'invalid', reason: 'json' }, this.path) }
    }
    return this.inspect(value)
  }

  private inspect(value: unknown): DesktopSettingsRead {
    const result = documentSchema.safeParse(value)
    if (!result.success) return { kind: 'error', error: new DesktopSettingsFileError({ kind: 'invalid', reason: 'structure' }, this.path) }
    const document = result.data
    return { kind: 'ready', document, fields: {
      allowTestAuthPopupWindow: field(preferencesSchema.shape.allowTestAuthPopupWindow,
        document.updates?.allowTestAuthPopupWindow, 'allowTestAuthPopupWindow', this.path),
      channel: field(preferencesSchema.shape.channel, document.updates?.channel, 'channel', this.path),
      network: field(networkPreferenceSchema, document.network, 'network', this.path),
    } }
  }

  /**
   * Explicit startup initialization; existing files, including invalid ones, are never replaced.
   */
  async initialize(): Promise<DesktopSettingsRead> {
    const current = await this.read()
    if (current.kind !== 'missing') return current
    try { return await this.mutate({ kind: 'initialize' }) } catch (error) {
      if (!(error instanceof DesktopSettingsFileError)) throw error
      return { kind: 'error', error }
    }
  }

  /**
   * Patch known fields under the shared writer lock, preserving unknown and unrelated invalid fields.
   * Malformed JSON/structure is rejected; a missing document starts empty. External editors must
   * not write concurrently. No runtime settings change here. Write errors distinguish unchanged,
   * uncertain write completion, and a committed write whose lock cleanup failed; no rollback is attempted.
   * @param updates - Typed fields to replace; omitted keys remain unchanged.
   * @returns After atomic replacement and lock release; otherwise throws DesktopSettingsFileError.
   */
  async saveUpdates(updates: Partial<DesktopUpdatePreferences>): Promise<void> {
    const result = await this.mutate({ kind: 'save', updates })
    if (result.kind === 'error') throw result.error
  }

  /** Persist one validated network choice while preserving update settings and unknown document fields. */
  async saveNetwork(network: DesktopNetworkPreference): Promise<void> {
    const result = await this.mutate({ kind: 'save', network })
    if (result.kind === 'error') throw result.error
  }

  private async mutate(request: { kind: 'initialize' } | {
    kind: 'save'
    updates?: Partial<DesktopUpdatePreferences>
    network?: DesktopNetworkPreference
  }): Promise<DesktopSettingsRead> {
    let effect: 'unchanged' | 'unknown' | 'written' = 'unchanged'
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      return await withFileLock(this.path, async () => {
        const current = await this.read()
        if (current.kind === 'error') throw current.error
        if (request.kind === 'initialize' && current.kind !== 'missing') return current
        const document = current.kind === 'ready' ? current.document : {}
        const existingUpdates = document.updates === undefined ? undefined : {
          ...document.updates,
          ...(document.updates.channel === LEGACY_BETA_CHANNEL ? { channel: 'beta' } : {}),
        }
        const requestedUpdates = request.kind === 'initialize' ? { allowTestAuthPopupWindow: false } : request.updates
        const requestedChannel: string | undefined = requestedUpdates?.channel
        const updates = requestedUpdates === undefined ? undefined : {
          ...requestedUpdates,
          ...(requestedChannel === LEGACY_BETA_CHANNEL ? { channel: 'beta' as const } : {}),
        }
        const next = {
          ...document,
          ...(existingUpdates === undefined && updates === undefined ? {} : { updates: { ...existingUpdates, ...updates } }),
          ...(request.kind === 'save' && request.network !== undefined ? { network: request.network } : {}),
        }
        const raw = `${JSON.stringify(next, null, 2)}\n`
        effect = 'unknown'
        if (request.kind === 'initialize') {
          try { await writeFile(this.path, raw, { flag: 'wx', mode: 0o600 }) } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            effect = 'unchanged'
            return this.read()
          }
        } else {
          await writeFileAtomic(this.path, raw, { mode: 0o600 })
        }
        effect = 'written'
        return this.inspect(next)
      })
    } catch (error) {
      if (error instanceof DesktopSettingsFileError) throw error
      throw new DesktopSettingsFileError({ kind: 'write', operation: request.kind, effect }, this.path, { cause: error })
    }
  }
}
