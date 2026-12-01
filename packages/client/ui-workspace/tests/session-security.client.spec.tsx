// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionListState, SessionLockedSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionSecurityDialogProps, SessionSecurityRequest } from '../src/client/contract/slots.ts'
import { SessionSecurityDialog } from '../src/client/session-actions/SessionSecurity.tsx'
import { en, zh } from '../src/client/locales.ts'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'

afterEach(cleanup)

const sid = (value: string): SessionId => value as SessionId
const sessions: SessionListState = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }
const useResource: GlobalStandardProps['useResource'] = () => ({
  status: 'none', value: undefined, failure: undefined, reload: () => {},
})
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const useSnapshot = <T,>(snapshot: T) => <S,>(selector: (state: T) => S): S => selector(snapshot)
const standard: GlobalStandardProps = {
  useSessions: useSnapshot(sessions),
  useSessionStatus: useSnapshot(new Map()),
  useSessionRetainInfo: () => undefined,
  usePanelInfo,
  useContextMenu: contextMenuHook(), useResource,
  useWorkspaces: useSnapshot({ items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null }),
  ...allowAllAccess,
}
const t: PropsLocale<'workspace'>['t'] = makeTranslate(zh, commonZh)
const tEn: PropsLocale<'workspace'>['t'] = makeTranslate(en, commonEn)
const overlay: PropsRuntime<'shell.overlay'> & PropsLocale<'workspace'> = { t, ...standard }

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function createDialog(overrides: Partial<SessionSecurityDialogProps> = {}, language = t) {
  const request = createSnapshotStore<SessionSecurityRequest | null>(null)
  const settle = vi.fn(() => { request.set(null) })
  const listLockedSessions = vi.fn<SessionSecurityDialogProps['listLockedSessions']>(async () => [])
  const deleteSession = vi.fn<SessionSecurityDialogProps['deleteSession']>(async () => {})
  const authenticatorStatus = vi.fn<SessionSecurityDialogProps['authenticatorStatus']>(async () => ({ configured: true }))
  const beginAuthenticatorSetup = vi.fn<SessionSecurityDialogProps['beginAuthenticatorSetup']>(async () => ({ uri: 'otpauth://totp/Delta?secret=SECRET' }))
  const confirmAuthenticatorSetup = vi.fn<SessionSecurityDialogProps['confirmAuthenticatorSetup']>(async () => {})
  const lockSession = vi.fn<SessionSecurityDialogProps['lockSession']>(async () => {})
  const unlockSession = vi.fn<SessionSecurityDialogProps['unlockSession']>(async () => {})
  const props: SessionSecurityDialogProps = {
    ...overlay, t: language,
    useRequest: bindSnapshotSelector(request), settle,
    listLockedSessions, deleteSession, authenticatorStatus, beginAuthenticatorSetup,
    confirmAuthenticatorSetup, lockSession, unlockSession,
    ...overrides,
  }
  const view = render(<SessionSecurityDialog {...props} />)
  return {
    view, request, settle, listLockedSessions, deleteSession, authenticatorStatus,
    beginAuthenticatorSetup, confirmAuthenticatorSetup, lockSession, unlockSession,
    open: (value: SessionSecurityRequest) => { act(() => { request.set(value) }) },
  }
}

describe('Session security dialog', () => {
  it('permanently deletes a Session, explains fork retention, and allows retry after failure', async () => {
    const deleteSession = vi.fn<SessionSecurityDialogProps['deleteSession']>()
      .mockRejectedValueOnce(new Error('session/active'))
      .mockRejectedValueOnce('disk unavailable')
      .mockResolvedValue(undefined)
    const dialog = createDialog({ deleteSession })
    dialog.open({ kind: 'delete', sessionId: sid('parent'), title: 'Parent chat' })

    expect(
      await screen.findByText((_, element) =>
        element?.tagName === 'P' && element.textContent?.includes('子会话及其现有内容会保留') === true
      )
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
    expect((await screen.findByRole('alert')).textContent).toBe('此会话仍有任务运行。结束任务后再试。')
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
    expect((await screen.findByRole('alert')).textContent).toBe('操作失败，请检查连接后重试。')
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))

    await waitFor(() => expect(dialog.settle).toHaveBeenCalledOnce())
    expect(deleteSession).toHaveBeenCalledTimes(3)
    expect(deleteSession).toHaveBeenCalledWith(sid('parent'))
  })

  it('sets up an authenticator from a QR code before locking and handles task conflicts', async () => {
    const confirmAuthenticatorSetup = vi.fn<SessionSecurityDialogProps['confirmAuthenticatorSetup']>()
      .mockRejectedValueOnce(new Error('session/authenticator-invalid'))
      .mockResolvedValue(undefined)
    const lockSession = vi.fn<SessionSecurityDialogProps['lockSession']>()
      .mockRejectedValueOnce(new Error('session/active'))
      .mockResolvedValue(undefined)
    const dialog = createDialog({
      authenticatorStatus: vi.fn(async () => ({ configured: false })),
      beginAuthenticatorSetup: vi.fn(async () => ({ uri: 'otpauth://totp/Delta?secret=SECRET' })),
      confirmAuthenticatorSetup,
      lockSession,
    })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })

    expect(await screen.findByRole('img', { name: '验证器设置二维码' })).toBeTruthy()
    const codeInput = screen.getByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.click(screen.getByRole('button', { name: '验证并继续' }))
    expect((await screen.findByRole('alert')).textContent).toBe('验证码无效或已使用，请输入认证器当前显示的 6 位验证码。')
    fireEvent.change(codeInput, { target: { value: 'abc1234567' } })
    expect(codeInput.value).toBe('123456')
    fireEvent.click(screen.getByRole('button', { name: '验证并继续' }))
    expect((await screen.findByRole('alert')).textContent).toBe('验证码无效或已使用，请输入认证器当前显示的 6 位验证码。')

    fireEvent.change(codeInput, { target: { value: '123456' } })
    fireEvent.keyDown(codeInput, { key: 'x' })
    await act(async () => { fireEvent.keyDown(codeInput, { key: 'Enter' }) })
    expect(confirmAuthenticatorSetup).toHaveBeenCalledWith('123456')
    expect(screen.getByText('输入认证器当前显示的 6 位验证码。每个验证码只能使用一次。')).toBeTruthy()

    fireEvent.change(codeInput, { target: { value: '234567' } })
    fireEvent.click(screen.getByRole('button', { name: '锁定' }))
    expect((await screen.findByRole('alert')).textContent).toBe('此会话仍有任务运行。结束任务后再试。')
    fireEvent.change(codeInput, { target: { value: '345678' } })
    fireEvent.click(screen.getByRole('button', { name: '锁定' }))
    await waitFor(() => expect(dialog.settle).toHaveBeenCalledOnce())
    expect(lockSession).toHaveBeenCalledWith(sid('chat'), '234567')
    expect(lockSession).toHaveBeenLastCalledWith(sid('chat'), '345678')
  })

  it('shows empty and failed locked-chat lists', async () => {
    const empty = createDialog({ listLockedSessions: vi.fn(async () => []) })
    empty.open({ kind: 'locked-list' })
    expect(await screen.findByText('没有已锁定的聊天')).toBeTruthy()
    empty.view.unmount()

    const failed = createDialog({ listLockedSessions: vi.fn(async () => { throw new Error('offline') }) })
    failed.open({ kind: 'locked-list' })
    expect((await screen.findByRole('alert')).textContent).toBe('操作失败，请检查连接后重试。')
  })

  it('unlocks only after a six-digit code and removes restored chats from the list', async () => {
    const items: SessionLockedSummary[] = [
      { sessionId: sid('with-title'), updatedAt: 2, title: 'Saved chat' },
      { sessionId: sid('fallback-id'), updatedAt: 1 },
    ]
    const unlockSession = vi.fn<SessionSecurityDialogProps['unlockSession']>()
      .mockRejectedValueOnce(new Error('session/authenticator-invalid'))
      .mockResolvedValue(undefined)
    const dialog = createDialog({
      listLockedSessions: vi.fn(async () => items),
      unlockSession,
    })
    dialog.open({ kind: 'locked-list' })
    expect(await screen.findByText('Saved chat')).toBeTruthy()
    expect(screen.getByText('fallback-id')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '解锁' })[0]!)
    const codeInput = screen.getByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.change(codeInput, { target: { value: '123' } })
    fireEvent.click(screen.getAllByRole('button', { name: '解锁' })[1]!)
    expect((await screen.findByRole('alert')).textContent).toBe('验证码无效或已使用，请输入认证器当前显示的 6 位验证码。')
    expect(unlockSession).not.toHaveBeenCalled()
    fireEvent.change(codeInput, { target: { value: '12a345678' } })
    expect(codeInput.value).toBe('123456')
    fireEvent.keyDown(codeInput, { key: 'x' })
    fireEvent.click(screen.getAllByRole('button', { name: '解锁' })[1]!)
    expect((await screen.findByRole('alert')).textContent).toBe('验证码无效或已使用，请输入认证器当前显示的 6 位验证码。')
    fireEvent.change(codeInput, { target: { value: '654321' } })
    await act(async () => { fireEvent.keyDown(codeInput, { key: 'Enter' }) })
    await waitFor(() => expect(screen.queryByText('Saved chat')).toBeNull())
    expect(unlockSession).toHaveBeenCalledWith(sid('with-title'), '654321')
    expect(screen.getByText('fallback-id')).toBeTruthy()
  })

  it('ignores authenticator setup completion after the lock dialog has closed', async () => {
    let resolveStatus!: (value: { configured: boolean }) => void
    const authenticatorStatus = vi.fn(() => new Promise<{ configured: boolean }>((resolve) => { resolveStatus = resolve }))
    const beginAuthenticatorSetup = vi.fn(async () => ({ uri: 'otpauth://totp/Delta?secret=SECRET' }))
    const dialog = createDialog({ authenticatorStatus, beginAuthenticatorSetup })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    dialog.view.unmount()
    await act(async () => { resolveStatus({ configured: false }) })
    expect(beginAuthenticatorSetup).not.toHaveBeenCalled()
  })

  it('does not begin an authenticator setup when the lock dialog closes during status lookup', async () => {
    const status = deferred<{ configured: boolean }>()
    const authenticatorStatus = vi.fn(() => status.promise)
    const beginAuthenticatorSetup = vi.fn(async () => ({ uri: 'otpauth://totp/Delta?secret=SECRET' }))
    const dialog = createDialog({ authenticatorStatus, beginAuthenticatorSetup })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    dialog.view.unmount()
    await act(async () => { status.resolve({ configured: false }) })
    expect(beginAuthenticatorSetup).not.toHaveBeenCalled()
  })

  it('ignores a late QR response after the lock dialog closes', async () => {
    const setup = deferred<{ uri: string }>()
    const authenticatorStatus = vi.fn(async () => ({ configured: false }))
    const beginAuthenticatorSetup = vi.fn(() => setup.promise)
    const dialog = createDialog({ authenticatorStatus, beginAuthenticatorSetup })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    await waitFor(() => expect(beginAuthenticatorSetup).toHaveBeenCalledOnce())
    dialog.view.unmount()
    await act(async () => { setup.resolve({ uri: 'otpauth://totp/Delta?secret=SECRET' }) })
  })

  it('shows setup and status lookup failures in the dialog', async () => {
    const statusFailure = createDialog({
      authenticatorStatus: vi.fn(async () => { throw new Error('offline') }),
    })
    statusFailure.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    expect((await screen.findByRole('alert')).textContent).toBe('操作失败，请检查连接后重试。')
    statusFailure.view.unmount()

    const setupFailure = createDialog({
      authenticatorStatus: vi.fn(async () => ({ configured: false })),
      beginAuthenticatorSetup: vi.fn(async () => { throw new Error('offline') }),
    })
    setupFailure.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    expect((await screen.findByRole('alert')).textContent).toBe('操作失败，请检查连接后重试。')
  })

  it('ignores late status and locked-list failures after closing', async () => {
    const status = deferred<{ configured: boolean }>()
    const locking = createDialog({ authenticatorStatus: vi.fn(() => status.promise) })
    locking.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    locking.view.unmount()
    await act(async () => { status.reject(new Error('offline')) })

    const list = deferred<SessionLockedSummary[]>()
    const locked = createDialog({ listLockedSessions: vi.fn(() => list.promise) })
    locked.open({ kind: 'locked-list' })
    locked.view.unmount()
    await act(async () => { list.reject(new Error('offline')) })
  })

  it('closes idle security dialogs from Escape', async () => {
    const deletion = createDialog()
    deletion.open({ kind: 'delete', sessionId: sid('chat'), title: 'Private chat' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(deletion.settle).toHaveBeenCalledOnce()
    deletion.view.unmount()

    const locking = createDialog()
    locking.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    await screen.findByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(locking.settle).toHaveBeenCalledOnce()
    locking.view.unmount()

    const locked = createDialog({ listLockedSessions: vi.fn(async () => []) })
    locked.open({ kind: 'locked-list' })
    await screen.findByText('没有已锁定的聊天')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(locked.settle).toHaveBeenCalledOnce()
  })

  it('keeps the delete dialog open while a permanent delete is pending', async () => {
    const pendingDelete = deferred<undefined>()
    const deleteSession = vi.fn(() => pendingDelete.promise)
    const dialog = createDialog({ deleteSession })
    dialog.open({ kind: 'delete', sessionId: sid('chat'), title: 'Private chat' })
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
    expect((screen.getByRole('button', { name: '正在处理…' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.settle).not.toHaveBeenCalled()
    await act(async () => { pendingDelete.resolve(undefined) })
    await waitFor(() => expect(dialog.settle).toHaveBeenCalledOnce())
  })

  it('requires the enrolled authenticator when locking and ignores Escape while the request is pending', async () => {
    const pendingLock = deferred<undefined>()
    const lockSession = vi.fn(() => pendingLock.promise)
    const dialog = createDialog({
      authenticatorStatus: vi.fn(async () => ({ configured: true })),
      lockSession,
    })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    const codeInput = await screen.findByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.change(codeInput, { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: '锁定' }))
    expect((screen.getByRole('button', { name: '正在处理…' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.settle).not.toHaveBeenCalled()
    await act(async () => { pendingLock.resolve(undefined) })
    await waitFor(() => expect(dialog.settle).toHaveBeenCalledOnce())
    expect(lockSession).toHaveBeenCalledWith(sid('chat'), '123456')
  })

  it('shows the locked-list loading state and ignores a late list response', async () => {
    const pendingList = deferred<SessionLockedSummary[]>()
    const dialog = createDialog({ listLockedSessions: vi.fn(() => pendingList.promise) })
    dialog.open({ kind: 'locked-list' })
    expect(screen.getByRole('status').textContent).toBe('正在读取…')
    dialog.view.unmount()
    await act(async () => { pendingList.resolve([]) })
  })

  it('keeps the locked-chat list open while unlock is pending', async () => {
    const pendingUnlock = deferred<undefined>()
    const unlockSession = vi.fn(() => pendingUnlock.promise)
    const dialog = createDialog({
      listLockedSessions: vi.fn(async () => [{ sessionId: sid('chat'), updatedAt: 1, title: 'Private chat' }]),
      unlockSession,
    })
    dialog.open({ kind: 'locked-list' })
    await screen.findByText('Private chat')
    fireEvent.click(screen.getByRole('button', { name: '解锁' }))
    const codeInput = screen.getByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.change(codeInput, { target: { value: '123456' } })
    fireEvent.click(screen.getAllByRole('button', { name: '解锁' })[1]!)
    expect((screen.getByRole('button', { name: '正在处理…' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.settle).not.toHaveBeenCalled()
    await act(async () => { pendingUnlock.resolve(undefined) })
    await waitFor(() => expect(screen.queryByText('Private chat')).toBeNull())
    expect(unlockSession).toHaveBeenCalledWith(sid('chat'), '123456')
  })

  it('uses the application language for locked-chat controls', async () => {
    const dialog = createDialog({ listLockedSessions: vi.fn(async () => []) }, tEn)
    dialog.open({ kind: 'locked-list' })
    expect(await screen.findByRole('dialog', { name: 'Locked chats' })).toBeTruthy()
    expect(await screen.findByText('No locked chats')).toBeTruthy()
  })
})
