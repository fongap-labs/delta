import type { TranscriptViewMode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { DeveloperToolsPreference } from '@deepseek-ai/dsh-client-ui-settings/src/client/developer-tools.ts'
import { SettingsSchemaService } from '@deepseek-ai/dsh-client-ui-settings/src/client/schema.ts'
import { SettingsDescribeMirror } from '@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts'
import { ConfigFormController } from '@deepseek-ai/dsh-client-ui-settings/src/client/config-form.ts'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { AccountSnapshot } from '../src/client/account-contract.ts'
import { DesktopOnboardingController } from '../src/client/onboarding-state.ts'
import { DESKTOP_ONBOARDING_NAMESPACE, OnboardingSettingsSchema, type OnboardingSettings } from '../src/onboarding-settings.ts'

afterEach(() => { vi.restoreAllMocks() })

function accountState(status?: 'credential-stored' | 'signed-out'): AccountSnapshot {
  return { view: status === undefined ? undefined : { status, attempt: null }, details: undefined, avatar: undefined, failed: false }
}

async function harness(options: {
  status?: 'credential-stored' | 'signed-out'
  progress?: Partial<OnboardingSettings>
  omitNulls?: boolean
  writable?: boolean
  failRead?: () => boolean
  waitSettings?: Promise<void>
} = {}) {
  const data: Record<string, unknown> = {
    [DESKTOP_ONBOARDING_NAMESPACE]: OnboardingSettingsSchema({ purpose: null, process: null, completion: null, ...options.progress }),
    'ui-chat': { transcriptView: 'compact', performanceUsage: 'detailed' },
    'ui-settings': { enabled: false },
  }
  let revision = 0
  let refusal: string | undefined
  let waitWrite: Promise<void> | undefined
  let waitNamespace: string | undefined
  const namespace = (ns: string) => ({ ns, schema: {}, value: data[ns], applies: 'live' as const, secrets: [], revision })
  const mutate = vi.fn(async (ns: string, ops: SettingsPathOpView[]) => {
    if (waitNamespace === undefined || waitNamespace === ns) await waitWrite
    if (ns === refusal) return { ok: false, error: { code: 'settings/conflict', message: 'changed elsewhere' } }
    const next = { ...data[ns] as Record<string, unknown> }
    for (const op of ops) if (op.op === 'set') next[op.path[0]!] = op.value
    data[ns] = options.omitNulls ? Object.fromEntries(Object.entries(next).filter(([, value]) => value !== null)) : next
    revision++
    return { ok: true, value: namespace(ns) }
  })
  const ctx = { remote: { settings: {
    describe: async () => {
      await options.waitSettings
      if (options.failRead?.()) throw new Error('temporary describe failure')
      return { ok: true, value: { namespaces: Object.keys(data).map(namespace), writable: options.writable ?? true, hasDocument: true } }
    },
    mutate,
  } } } as never
  const schema = new SettingsSchemaService(new Context())
  const mirror = new SettingsDescribeMirror(ctx)
  const progress = new ConfigFormController(ctx, {
    namespace: DESKTOP_ONBOARDING_NAMESPACE,
    decode: value => OnboardingSettingsSchema(value as OnboardingSettings),
  }, mirror, schema)
  const chat = new ConfigFormController<{ transcriptView: TranscriptViewMode; performanceUsage: 'compact' | 'detailed' }>(ctx, {
    namespace: 'ui-chat', decode: value => value as { transcriptView: TranscriptViewMode; performanceUsage: 'compact' | 'detailed' },
  }, mirror, schema)
  const developerScope = new ConfigFormController<{ enabled: boolean }>(ctx, {
    namespace: 'ui-settings', decode: value => value as { enabled: boolean },
  }, mirror, schema)
  const developerTools = new DeveloperToolsPreference(developerScope)
  const setDeveloperTools = (isEnabled: boolean) => developerTools.setEnabled(isEnabled)
  const account = createSnapshotStore(accountState(options.status))
  const controller = new DesktopOnboardingController(progress, chat, setDeveloperTools, account, mirror)
  const loaded = mirror.load()
  if (options.waitSettings === undefined) await loaded
  return {
    controller, account, data, mutate, progress, chat, mirror, setDeveloperTools, loaded,
    refuse(ns?: string) { refusal = ns },
    wait(promise?: Promise<void>, ns?: string) { waitWrite = promise; waitNamespace = ns },
    dispose() { controller.dispose(); progress.dispose(); chat.dispose(); developerScope.dispose() },
  }
}

describe('desktop introduction', () => {
  it('waits for account and settings state before showing the introduction', async () => {
    const h = await harness()
    expect(h.controller.state.getSnapshot()).toMatchObject({ status: 'loading', visible: false })
    h.account.set(accountState('credential-stored'))
    expect(h.controller.state.getSnapshot()).toMatchObject({ status: 'ready', visible: true, progress: { step: 'welcome' } })
    h.account.set(accountState('signed-out'))
    expect(h.controller.state.getSnapshot().visible).toBe(false)
    h.dispose()
  })

  it('keeps the introduction available only until a completion is stored', async () => {
    const h = await harness({ status: 'credential-stored', progress: { step: 'done', completion: 'completed' } })
    expect(h.controller.state.getSnapshot()).toMatchObject({ status: 'ready', visible: false, progress: { step: 'done' } })
    expect(h.mutate).not.toHaveBeenCalled()
    h.dispose()
  })

  it('applies office preferences without asking for development details', async () => {
    const h = await harness({ status: 'credential-stored', progress: { step: 'purpose', purpose: 'office' } })
    expect(await h.controller.complete('completed')).toBe(true)
    expect(h.data['ui-chat']).toEqual({ transcriptView: 'compact', performanceUsage: 'compact' })
    expect(h.data['ui-settings']).toEqual({ enabled: false })
    expect(h.data[DESKTOP_ONBOARDING_NAMESPACE]).toMatchObject({ step: 'done', process: 'compact', completion: 'completed' })
    h.dispose()
  })

  it.each([
    ['development', 'compact', 'compact', 'detailed', true],
    ['development', 'standard', 'standard', 'detailed', true],
    ['both', 'detailed', 'detailed', 'detailed', true],
  ] as const)('applies %s / %s choices through the existing preference owners', async (purpose, process, transcriptView, usage, isEnabled) => {
    const h = await harness({ status: 'credential-stored', progress: { step: 'process', purpose, process } })
    expect(await h.controller.complete('completed')).toBe(true)
    expect(h.data['ui-chat']).toEqual({ transcriptView, performanceUsage: usage })
    expect(h.data['ui-settings']).toEqual({ enabled: isEnabled })
    expect(h.data[DESKTOP_ONBOARDING_NAMESPACE]).toMatchObject({ step: 'done', process, usage, developerTools: isEnabled })
    h.dispose()
  })

  it('uses the shared defaults when the user skips setup', async () => {
    const h = await harness({ status: 'credential-stored', progress: { step: 'purpose', purpose: 'development' } })
    expect(await h.controller.complete('skipped')).toBe(true)
    expect(h.data['ui-chat']).toEqual({ transcriptView: 'standard', performanceUsage: 'compact' })
    expect(h.data['ui-settings']).toEqual({ enabled: false })
    expect(h.data[DESKTOP_ONBOARDING_NAMESPACE]).toMatchObject({ step: 'done', completion: 'skipped', process: 'standard', developerTools: false })
    h.dispose()
  })

  it('retains a failed progress write and retries it explicitly', async () => {
    const h = await harness({ status: 'credential-stored' })
    h.refuse(DESKTOP_ONBOARDING_NAMESPACE)
    expect(await h.controller.update({ step: 'purpose' })).toBe(false)
    expect(h.controller.state.getSnapshot()).toMatchObject({ status: 'error', visible: true, progress: { step: 'welcome' } })
    h.refuse()
    expect(await h.controller.retry()).toBe(true)
    expect(h.controller.state.getSnapshot()).toMatchObject({ status: 'ready', progress: { step: 'purpose' } })
    h.dispose()
  })

  it('does not finish until every owned preference accepts its write', async () => {
    const h = await harness({ status: 'credential-stored', progress: { step: 'process', purpose: 'development', process: 'standard' } })
    h.refuse('ui-chat')
    expect(await h.controller.complete('completed')).toBe(false)
    expect(h.data[DESKTOP_ONBOARDING_NAMESPACE]).toMatchObject({ step: 'process', completion: null })
    h.dispose()
  })

  it('does not apply preferences after sign-out interrupts a pending write', async () => {
    const h = await harness({ status: 'credential-stored', progress: { step: 'process', purpose: 'development', process: 'standard' } })
    const write = Promise.withResolvers<undefined>()
    h.wait(write.promise, 'ui-chat')
    const completion = h.controller.complete('completed')
    await vi.waitFor(() => { expect(h.mutate).toHaveBeenCalledWith('ui-chat', expect.any(Array), expect.any(Number)) })
    h.account.set(accountState('signed-out'))
    write.resolve(undefined)
    expect(await completion).toBe(false)
    expect(h.data[DESKTOP_ONBOARDING_NAMESPACE]).toMatchObject({ step: 'process', completion: null })
    h.dispose()
  })

  it('keeps stored completion after a controller restart', async () => {
    const h = await harness({ status: 'credential-stored' })
    expect(await h.controller.update({ step: 'purpose', purpose: 'office' })).toBe(true)
    expect(await h.controller.complete('completed')).toBe(true)
    h.controller.dispose()
    const resumed = new DesktopOnboardingController(h.progress, h.chat, h.setDeveloperTools, h.account, h.mirror)
    expect(resumed.state.getSnapshot()).toMatchObject({ visible: false, progress: { step: 'done', completion: 'completed' } })
    resumed.dispose()
    h.progress.dispose()
    h.chat.dispose()
  })

  it('does not show the introduction when its settings are read-only', async () => {
    const h = await harness({ status: 'credential-stored', writable: false })
    expect(h.controller.state.getSnapshot()).toMatchObject({ visible: false, status: 'error' })
    h.dispose()
  })

  it('recovers after the initial settings read fails', async () => {
    let isFailing = true
    const h = await harness({ status: 'credential-stored', failRead: () => isFailing })
    expect(h.controller.state.getSnapshot()).toMatchObject({ visible: true, status: 'error', error: 'settings' })
    isFailing = false
    expect(await h.controller.retry()).toBe(true)
    expect(h.controller.state.getSnapshot()).toMatchObject({ visible: true, status: 'ready', error: null })
    h.dispose()
  })

  it('reads legacy persisted progress without restoring retired billing steps', async () => {
    const h = await harness({ status: 'credential-stored', progress: { step: 'credit' } })
    expect(h.controller.state.getSnapshot()).toMatchObject({ progress: { step: 'purpose' }, visible: true })
    const completed = await harness({ status: 'credential-stored', progress: { step: 'done', completion: 'api-key' } })
    expect(completed.controller.state.getSnapshot()).toMatchObject({ progress: { step: 'done', completion: 'completed' }, visible: false })
    h.dispose()
    completed.dispose()
  })
})
