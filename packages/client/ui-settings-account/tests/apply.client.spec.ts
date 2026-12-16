// @vitest-environment jsdom
import { afterEach, beforeEach, expect, onTestFinished, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createClientTest, type TestClient, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountDetails, AccountUserId, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { ThemeRuntime } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { AccountUiOperations } from '../src/client/account-contract.ts'

const it = createClientTest({ roster: webApp })
const withoutAccountAccess = createClientTest({ roster: webApp }, { access: action => action !== 'account/watch' })
const SELF = '@deepseek-ai/dsh-client-ui-settings-account'
const signedOut: AccountView = { status: 'signed-out', attempt: null }
const signedIn: AccountView = { status: 'credential-stored', attempt: null }
/** Narrow one injected slot value to the launcher operations this suite exercises. */
function isAccountUiOperations(value: unknown): value is AccountUiOperations {
  return typeof value === 'object' && value !== null
}

function operations(client: TestClient): AccountUiOperations {
  const injected: unknown = client.ctx.slots.entries('settings.launcher')[0]!.inject!()
  if (!isAccountUiOperations(injected)) throw new Error('settings.launcher did not inject account operations')
  return injected
}

beforeEach(() => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  vi.stubGlobal('screen', { width: 1512, height: 982 })
  vi.stubGlobal('devicePixelRatio', 2)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('registers the account launcher without a Platform settings page, including after reload', async ({ start }) => {
  const client = await start()
  for (const reload of [false, true]) {
    if (reload) await client.reload(SELF)
    await client.mock.streams.opened('account/watch', reload ? 2 : 1)
    expect(client.ctx.slots.entries('settings.launcher')).toHaveLength(1)
    expect(client.ctx.slots.entries('settings.section').some(entry => entry.options.id === 'account')).toBe(false)
    expect(client.ctx.slots.entries('shell.overlay').some(entry => entry.options.id === 'account-platform')).toBe(false)
  }
}, 60_000)

withoutAccountAccess('registers no account surface when the current Peer may not watch account state', async ({ start }) => {
  const client = await start()
  expect(client.mock.streams.end('account/watch')).toBe(0)
  expect(client.ctx.slots.entries('settings.launcher')).toHaveLength(0)
}, 60_000)

it('shares account actions and theme state with the launcher', async ({ start }) => {
  const client = await start()
  const actions = operations(client)
  const theme = client.ctx.get('theme') as ThemeRuntime
  const onTheme = vi.fn()
  const offTheme = actions.hooks.theme.subscribe(onTheme)
  expect(actions.hooks.theme.getSnapshot()).toBe(theme.getTheme())
  const dispose = theme.register({ id: 'probe', colorScheme: 'dark', tokens: {} })
  expect(onTheme).toHaveBeenCalledOnce()
  dispose()
  offTheme()
  expect(theme.getTheme().themes.map(candidate => candidate.id)).toEqual(['light', 'dark'])

  const onAccount = vi.fn()
  const offAccount = actions.hooks.account.subscribe(onAccount)
  actions.showLogin(true)
  expect(actions.hooks.account.getSnapshot()).toMatchObject({ loginVisible: true })
  expect(onAccount).toHaveBeenCalledOnce()
  offAccount()
}, 60_000)

it('loads only the masked account profile and resets it after sign-out', async ({ start }) => {
  const images: HTMLImageElement[] = []
  vi.stubGlobal('Image', function () {
    const image = document.createElement('img')
    images.push(image)
    return image
  })
  const client = await start()
  const actions = operations(client)
  const accountProfile: AccountDetails['profile'] = {
    status: 'ready',
    value: { id: 'account-user' as AccountUserId, name: 'User', contact: 'u***@example.com', avatarUrl: 'https://example.test/avatar.png' },
  }
  client.mock.remote.account.getProfile.mockResolvedValue(ok(accountProfile))
  client.mock.streams.push('account/watch', { type: 'snapshot', state: signedIn })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(accountProfile) })
  expect(client.mock.remote.account.getProfile).toHaveBeenCalledOnce()
  expect(images).toHaveLength(1)
  images[0]!.dispatchEvent(new Event('load'))
  expect(actions.hooks.account.getSnapshot().avatar).toEqual({ url: accountProfile.value.avatarUrl, status: 'ready' })

  client.mock.streams.push('account/watch', { type: 'credentials-changed', state: signedOut })
  await vi.waitFor(() => {
    expect(actions.hooks.account.getSnapshot()).toMatchObject({ view: signedOut, details: undefined, avatar: undefined })
  })
  expect(images[0]!.getAttribute('src')).toBeNull()
}, 60_000)

it('contains profile failures without exposing transport details', async ({ start }) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const client = await start()
  const actions = operations(client)
  client.mock.remote.account.getProfile.mockRejectedValueOnce(new Error('private-transport-detail'))
  client.mock.streams.push('account/watch', { type: 'snapshot', state: signedIn })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.profile).toEqual({ status: 'failed' }) })
  expect(log).toHaveBeenCalledWith('[deepseek-account] account read failed', { field: 'profile' })
  expect(JSON.stringify(log.mock.calls)).not.toContain('private-transport-detail')
}, 60_000)

for (const desktop of [false, true]) it(`uses the correct sign-in carrier and surfaces operation failures (Desktop: ${desktop})`, async ({ start, mock }) => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  if (desktop) vi.stubGlobal('dshDesktop', {})
  const client = await start()
  const actions = operations(client)
  mock.remote.account.startSignIn.mockResolvedValue(ok(signedOut))
  await actions.start()
  expect(mock.remote.account.startSignIn).toHaveBeenCalledWith(
    expect.objectContaining({ locale: 'en', version: '0.0.0-test' }), window.location.origin, desktop ? 'desktop' : 'web',
  )
  expect(open).toHaveBeenCalledTimes(desktop ? 0 : 1)

  const failure = { ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }
  mock.remote.account.startSignIn.mockResolvedValueOnce(failure)
  await expect(actions.start()).rejects.toThrow('account start failed')
  expect(actions.hooks.account.getSnapshot()).toMatchObject({ loginVisible: true, loginFailed: true })
  const id = 'cancel-me' as SignInAttemptId
  mock.remote.account.cancelSignIn.mockResolvedValueOnce(failure)
  await expect(actions.cancel(id)).rejects.toThrow('account cancel failed')
  mock.remote.account.signOut.mockResolvedValueOnce(failure)
  await expect(actions.signOut()).rejects.toBe(failure.error)
}, 60_000)

it('navigates the preopened browser tab to the authorization URL with the active theme', async ({ start, mock }) => {
  const replace = vi.fn()
  const popup: Pick<Window, 'closed' | 'close' | 'opener'> & { location: Pick<Location, 'replace'> } = {
    closed: false, close: vi.fn(), opener: window, location: { replace },
  }
  vi.spyOn(window, 'open').mockReturnValue(popup as Window)
  const client = await start()
  const actions = operations(client)
  const attempt = {
    id: 'attempt' as SignInAttemptId,
    phase: 'waiting-browser' as const,
    authorizeUrl: 'https://platform.deepseek.com/dsh/authorize',
  }
  mock.remote.account.startSignIn.mockResolvedValue(ok({ ...signedOut, attempt: { id: attempt.id, phase: 'initializing' } }))
  await actions.start()
  client.mock.streams.push('account/watch', { type: 'snapshot', state: { ...signedOut, attempt } })
  await vi.waitFor(() => { expect(replace).toHaveBeenCalledOnce() })
  expect(replace.mock.calls[0]![0]).toMatch(/^https:\/\/platform\.deepseek\.com\/dsh\/authorize\?theme=/u)
}, 60_000)

it('reports account task query failures and releases its account stream on unload', async ({ start, mock }) => {
  const client = await start()
  const actions = operations(client)
  mock.remote.account.hasRunningAccountTasks.mockResolvedValueOnce(ok(true))
  await expect(actions.hasRunningAccountTasks()).resolves.toBe(true)
  mock.remote.account.hasRunningAccountTasks.mockResolvedValueOnce({
    ok: false, error: new RemoteError('gateway/internal', 'offline', {}),
  })
  await expect(actions.hasRunningAccountTasks()).rejects.toThrow('account task query failed')
  await client.unload(SELF)
  expect(client.ctx.slots.entries('settings.launcher')).toHaveLength(0)
}, 60_000)

it('ignores a delayed iterator rejection after the account plugin has unloaded', async ({ start }) => {
  const client = await start()
  const entered = Promise.withResolvers<undefined>()
  const failed = Promise.withResolvers<undefined>()
  onTestFinished(() => { failed.resolve(undefined) })
  const original = client.ctx.remote.$stream.bind(client.ctx.remote)
  vi.spyOn(client.ctx.remote, '$stream').mockImplementation((options) => {
    const stream = original(options)
    vi.spyOn(stream, Symbol.asyncIterator).mockImplementation(async function* () {
      entered.resolve(undefined)
      await failed.promise
    })
    return stream
  })
  await client.reload(SELF)
  await entered.promise
  const actions = operations(client)
  await client.unload(SELF)
  failed.reject(new Error('late stream rejection'))
  await client.flush()
  expect(actions.hooks.account.getSnapshot()).toMatchObject({ view: undefined, failed: false })
})
