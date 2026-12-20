// @vitest-environment jsdom
import { contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'
/**
 * The shipped Session row actions rendered directly with hand-built props:
 * the menu rows, hover buttons, dialogs, and global notices. Every action
 * reads its own injected hooks and calls its own injected callbacks;
 * what those callbacks do is apply.client.spec's
 * subject. The browser and the slot machinery stay out; the assembled
 * chain lives in rename-assembly.client.spec.
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SessionListState, SessionLockedSummary, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { registerToasts } from '../src/client/toast/register.ts'
import { ArchiveToastEntry } from '../src/client/toast/Toast.tsx'
import type { ArchiveToastEntryProps } from '../src/client/contract/toast.ts'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type {
  RowToast, RowToastState, SessionArchiveConfirmInjected, SessionArchiveConfirmRequest,
  SessionRenameDialogInjected, SessionRenameTarget, SessionSecurityDialogProps, SessionSecurityRequest,
} from '../src/client/contract/slots.ts'
import {
  ArchiveSessionRowButton, SessionArchiveConfirmDialog,
} from '../src/client/rows/session-actions/ArchiveSession.tsx'
import { PinSessionRowButton } from '../src/client/rows/session-actions/PinSession.tsx'
import { SessionRenameDialog } from '../src/client/rows/session-actions/RenameSession.tsx'
import { SessionSecurityDialog } from '../src/client/rows/session-actions/SessionSecurity.tsx'
import { RowActionToast } from '../src/client/rows/session-actions/RowActionToast.tsx'
import { createWorkspaceViewStore } from '../src/client/stores.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

// The seat's key domain is workspace ∪ common; the stub mirrors the real
// lookup chain (namespace, then common vocabulary, then the key).
const t: PropsLocale<'workspace'>['t'] = makeTranslate(zh, commonZh)
const tEn: PropsLocale<'workspace'>['t'] = makeTranslate(en, commonEn)

const sid = (id: string) => id as SessionId
/** Selector hook over one fixed snapshot: how the renderer binds a standard or injected `hooks` source. */
function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}
/** The Set an injected membership hook selects from. */
const idSet = (...ids: string[]): ReadonlySet<SessionId> => new Set(ids.map(sid))

/** The row every action is rendered for: its owner share as the browser passes it. */
const ROW = { sessionId: sid('one'), displayTitle: 'Session title' }
const one: SessionSummary = {
  id: ROW.sessionId, displayTitle: ROW.displayTitle, running: false, blank: false, updatedAt: 1, retainedBy: {},
}
const sessions: SessionListState = {
  ids: [one.id], byId: { [one.id]: one }, phase: 'ready', projectionsBySession: {},
}
// The Workspace snapshot lists no pins or archives: an action's membership
// arrives through its injected Set hooks, never through this seat.
const workspaces: WorkspaceSnapshot = {
  items: [{
    workspaceId: 'alpha' as WorkspaceId, path: '/projects/alpha', title: 'alpha', sessionIds: [one.id],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }],
  archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
}
const noStatus: SessionStatusSnapshot = new Map()
// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

/** The global standard seat every root-scope entry receives. */
const standard: GlobalStandardProps = {
  useSessions: hook(sessions),
  useSessionStatus: hook(noStatus),
  useSessionRetainInfo: () => undefined,
  usePanelInfo,
  useContextMenu: contextMenuHook(), useResource,
  useWorkspaces: hook(workspaces),
  ...allowAllAccess,
}

type ActionRowProps = PropsRuntime<'sidebar.workspaces.session.row.action'> & PropsLocale<'workspace'>
type OverlayProps = PropsRuntime<'shell.overlay'> & PropsLocale<'workspace'>

/** Owner share, standard seat, and locale seat of one hover button. */
const actionRow: ActionRowProps = { ...ROW, t, ...standard }

/** Standard and locale seats of a `shell.overlay` entry (no owner share). */
const overlay: OverlayProps = { t, ...standard }

/** Position of a mock's `nth` call in the global call sequence (a call that never happened sorts last). */
function callOrder(fn: { mock: { invocationCallOrder: readonly number[] } }, nth = 0): number {
  return fn.mock.invocationCallOrder[nth] ?? Number.POSITIVE_INFINITY
}

describe('pin action', () => {
  /** The pin share over fixed membership: the bound Set hooks and the two callbacks the entries call. */
  const pinShare = (pinned: readonly string[] = [], archived: readonly string[] = []) => ({
    usePinned: hook(idSet(...pinned)),
    useArchived: hook(idSet(...archived)),
    pinSession: vi.fn(),
    unpinSession: vi.fn(),
  })

  it('row button toggles the pin', () => {
    const pin = pinShare()
    const view = render(<PinSessionRowButton {...actionRow} {...pin} />)
    fireEvent.click(screen.getByRole('button', { name: '置顶会话' }))
    expect(pin.pinSession).toHaveBeenCalledWith(sid('one'))
    expect(pin.unpinSession).not.toHaveBeenCalled()

    view.rerender(<PinSessionRowButton {...actionRow} {...pin} usePinned={hook(idSet('one'))} />)
    fireEvent.click(screen.getByRole('button', { name: '取消置顶' }))
    expect(pin.unpinSession).toHaveBeenCalledWith(sid('one'))
    expect(pin.pinSession).toHaveBeenCalledOnce()
  })

  it('offers neither toggle while the access snapshot excludes it for this Session', () => {
    const useSessionAccess = vi.fn((_id: SessionId, endpoint: string) => endpoint !== 'workspace/pinSession')
    const button = render(<PinSessionRowButton {...actionRow} {...pinShare()} useSessionAccess={useSessionAccess} />)
    expect(button.container.innerHTML).toBe('')
    button.unmount()
    // A pinned row asks for its unpin endpoint instead.
    const pinned = render(<PinSessionRowButton {...actionRow} {...pinShare(['one'])} useSessionAccess={useSessionAccess} />)
    expect(useSessionAccess).toHaveBeenLastCalledWith(sid('one'), 'workspace/unpinSession')
    expect(pinned.getByRole('button', { name: '取消置顶' })).toBeTruthy()
  })

  it('offers nothing on an archived Session', () => {
    const pin = pinShare(['one'], ['one'])
    const button = render(<PinSessionRowButton {...actionRow} {...pin} />)
    expect(button.container.innerHTML).toBe('')
  })
})

describe('archive action', () => {
  const archiveShare = (archived: readonly string[] = []) => ({
    useArchived: hook(idSet(...archived)), archiveSession: vi.fn(), unarchiveSession: vi.fn(),
  })

  it('offers no archive button without access but checks restore separately', () => {
    const useSessionAccess = vi.fn((_id: SessionId, endpoint: string) => endpoint !== 'workspace/archiveSession')
    const button = render(<ArchiveSessionRowButton {...actionRow} {...archiveShare()} useSessionAccess={useSessionAccess} />)
    expect(button.container.innerHTML).toBe('')
    button.unmount()
    const archived = render(<ArchiveSessionRowButton {...actionRow} {...archiveShare(['one'])} useSessionAccess={useSessionAccess} />)
    expect(useSessionAccess).toHaveBeenLastCalledWith(sid('one'), 'workspace/unarchiveSession')
    expect(archived.getByRole('button')).toBeTruthy()
  })

  it('row button archives and restores', () => {
    const archive = archiveShare()
    const view = render(<ArchiveSessionRowButton {...actionRow} {...archive} />)
    fireEvent.click(screen.getByRole('button', { name: '归档会话' }))
    expect(archive.archiveSession).toHaveBeenCalledWith(sid('one'))
    view.rerender(<ArchiveSessionRowButton {...actionRow} {...archive} useArchived={hook(idSet('one'))} />)
    fireEvent.click(screen.getByRole('button', { name: '取消归档' }))
    expect(archive.unarchiveSession).toHaveBeenCalledWith(sid('one'))
    expect(archive.archiveSession).toHaveBeenCalledOnce()
  })
})

describe('SessionRenameDialog', () => {
  /** The dialog over a test-owned request source; settling clears the request the way apply does. */
  function renameDialog(renameSession: SessionRenameDialogInjected['renameSession']) {
    const request = createSnapshotStore<SessionRenameTarget | null>(null)
    const settleSessionRename = vi.fn(() => { request.set(null) })
    render(
      <SessionRenameDialog
        {...overlay}
        useRenameRequest={bindSnapshotSelector(request)}
        settleSessionRename={settleSessionRename}
        renameSession={renameSession}
      />,
    )
    const ask = (sessionId: string, currentTitle: string): void => {
      act(() => { request.set({ sessionId: sid(sessionId), currentTitle }) })
    }
    return { settleSessionRename, ask }
  }

  it('renders nothing until a rename is requested', () => {
    renameDialog(vi.fn(async () => {}))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.textContent).toBe('')
  })

  it('restores composer focus and selection after cancelling and accepting a rename', async () => {
    const renameSession = vi.fn(async () => {})
    const { ask } = renameDialog(renameSession)
    render(<textarea aria-label="Composer" defaultValue="Keep this draft" />)
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Composer' })
    composer.focus()
    composer.setSelectionRange(5, 9)

    ask('one', 'Session title')
    const firstInput = screen.getByLabelText<HTMLInputElement>('会话名称')
    expect(document.activeElement).toBe(firstInput)
    expect([firstInput.selectionStart, firstInput.selectionEnd]).toEqual([0, 'Session title'.length])
    fireEvent.keyDown(firstInput, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(composer)
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([5, 9])
    expect(renameSession).not.toHaveBeenCalled()

    ask('one', 'Session title')
    const secondInput = screen.getByLabelText<HTMLInputElement>('会话名称')
    expect(document.activeElement).toBe(secondInput)
    fireEvent.change(secondInput, { target: { value: 'Renamed session' } })
    await act(async () => { fireEvent.keyDown(secondInput, { key: 'Enter' }) })
    expect(renameSession).toHaveBeenCalledWith(sid('one'), 'Renamed session')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(composer)
    expect(composer.value).toBe('Keep this draft')
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([5, 9])
  })

  it('seeds the draft from the request, renames with the trimmed title, and settles on acceptance', async () => {
    const pending = Promise.withResolvers<undefined>()
    const renameSession = vi.fn(() => pending.promise)
    const { settleSessionRename, ask } = renameDialog(renameSession)
    ask('one', '旧标题')
    expect(screen.getByRole('dialog', { name: '重命名会话' })).toBeTruthy()
    const input = screen.getByLabelText<HTMLInputElement>('会话名称')
    expect(input.value).toBe('旧标题')
    // Confirming the current title is allowed (that gesture pins an automatic
    // title); a blank draft is not, by button or by Enter.
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '重命名' }).disabled).toBe(false)
    fireEvent.change(input, { target: { value: '   ' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '重命名' }).disabled).toBe(true)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(renameSession).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '  新标题  ' } })
    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    expect(renameSession).toHaveBeenCalledWith(sid('one'), '新标题')
    // While the Host call is pending the input locks and closing is blocked.
    expect(input.disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(settleSessionRename).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(undefined) })
    expect(settleSessionRename).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Enter confirms only outside an IME composition', () => {
    const renameSession = vi.fn(async () => {})
    const { ask } = renameDialog(renameSession)
    ask('one', 'Old')
    const input = screen.getByLabelText<HTMLInputElement>('会话名称')
    fireEvent.change(input, { target: { value: 'New' } })
    // Enter that commits a composition must not submit.
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(renameSession).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'a' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(renameSession).toHaveBeenCalledWith(sid('one'), 'New')
  })

  it('keeps the dialog open with the rejection surfaced, clears it on edit, and reports a non-Error reason as text', async () => {
    const renameSession = vi.fn<SessionRenameDialogInjected['renameSession']>()
      .mockRejectedValueOnce(new Error('title write failed'))
      .mockRejectedValueOnce('denied')
    const { settleSessionRename, ask } = renameDialog(renameSession)
    ask('one', 'Old')
    const input = screen.getByLabelText<HTMLInputElement>('会话名称')
    fireEvent.change(input, { target: { value: 'New' } })
    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('title write failed') })
    expect(input.disabled).toBe(false)
    expect(settleSessionRename).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'Newer' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('denied') })
    expect(screen.getByRole('dialog', { name: '重命名会话' })).toBeTruthy()
  })

  it('Cancel, Escape, and Close settle without renaming; a request for another Session starts a fresh draft', () => {
    const renameSession = vi.fn(async () => {})
    const { settleSessionRename, ask } = renameDialog(renameSession)
    ask('one', 'Old')
    fireEvent.change(screen.getByLabelText('会话名称'), { target: { value: 'Draft' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(settleSessionRename).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
    ask('one', 'Old')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(settleSessionRename).toHaveBeenCalledTimes(2)
    ask('one', 'Old')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(settleSessionRename).toHaveBeenCalledTimes(3)
    expect(renameSession).not.toHaveBeenCalled()

    ask('one', 'First')
    fireEvent.change(screen.getByLabelText('会话名称'), { target: { value: 'Edited' } })
    ask('two', 'Second')
    expect(screen.getByLabelText<HTMLInputElement>('会话名称').value).toBe('Second')
  })
})

describe('SessionArchiveConfirmDialog', () => {
  /** The dialog over a test-owned request source; settling clears the request the way apply does. */
  function archiveDialog(stopAndArchiveSession: SessionArchiveConfirmInjected['stopAndArchiveSession'], translate = t) {
    const request = createSnapshotStore<SessionArchiveConfirmRequest | null>(null)
    const settleSessionArchive = vi.fn(() => { request.set(null) })
    render(
      <SessionArchiveConfirmDialog
        {...overlay}
        t={translate}
        useArchiveRequest={bindSnapshotSelector(request)}
        settleSessionArchive={settleSessionArchive}
        stopAndArchiveSession={stopAndArchiveSession}
      />,
    )
    const ask = (activity: SessionArchiveConfirmRequest['activity']): void => {
      act(() => { request.set({ sessionId: sid('one'), displayTitle: 'Busy session', activity }) })
    }
    return { settleSessionArchive, ask }
  }

  it('renders nothing until a confirmation is requested', () => {
    archiveDialog(vi.fn(async () => {}))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names the session and lists every reported family with its items, then stops and archives on confirm', async () => {
    const pending = Promise.withResolvers<undefined>()
    const stopAndArchiveSession = vi.fn(() => pending.promise)
    const { settleSessionArchive, ask } = archiveDialog(stopAndArchiveSession)
    ask([
      { kind: 'turn' },
      { kind: 'subagent', items: [{ id: 'child-1', label: 'reviewer' }, { id: 'child-2' }] },
      { kind: 'job', items: [{ id: 'bash-1', label: 'pnpm run build' }] },
      { kind: 'schedule', items: [{ id: 'schedule-1', label: 'check the build' }] },
    ])
    const dialog = screen.getByRole('dialog', { name: '停止并归档此会话？' })
    expect(dialog.textContent).toContain('“Busy session”仍有正在进行的工作')
    const lines = [...screen.getByRole('list', { name: '将被停止的工作' }).querySelectorAll('li')].map(li => li.textContent)
    expect(lines).toEqual([
      '进行中的回合',
      '2 个运行中的子智能体：reviewer、child-2',
      '1 个后台任务：pnpm run build',
      '1 条定时提醒：check the build',
    ])
    fireEvent.click(screen.getByRole('button', { name: '停止并归档' }))
    expect(stopAndArchiveSession).toHaveBeenCalledWith(sid('one'))
    // While the Host call is pending, closing is blocked and the status shows.
    expect(screen.getByRole('status').textContent).toBe('正在停止并归档…')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(settleSessionArchive).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(undefined) })
    expect(settleSessionArchive).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the dialog open with a rejection surfaced, and Cancel settles without archiving', async () => {
    const stopAndArchiveSession = vi.fn<SessionArchiveConfirmInjected['stopAndArchiveSession']>()
      .mockRejectedValueOnce(new Error('stop exploded'))
    const { settleSessionArchive, ask } = archiveDialog(stopAndArchiveSession)
    ask([{ kind: 'turn' }])
    fireEvent.click(screen.getByRole('button', { name: '停止并归档' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('stop exploded') })
    expect(settleSessionArchive).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(settleSessionArchive).toHaveBeenCalledOnce()
    expect(stopAndArchiveSession).toHaveBeenCalledOnce()
  })

  it('ignores Escape while the Host call is pending and reports a non-Error reason as text', async () => {
    const pending = Promise.withResolvers<undefined>()
    const stopAndArchiveSession = vi.fn<SessionArchiveConfirmInjected['stopAndArchiveSession']>()
      .mockReturnValueOnce(pending.promise)
    const { settleSessionArchive, ask } = archiveDialog(stopAndArchiveSession)
    ask([{ kind: 'turn' }])
    fireEvent.click(screen.getByRole('button', { name: '停止并归档' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(settleSessionArchive).not.toHaveBeenCalled()
    await act(async () => { pending.reject('plain failure') })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('plain failure') })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(settleSessionArchive).toHaveBeenCalledOnce()
  })

  it('describes a family merged by another provider with the generic line', () => {
    const { ask } = archiveDialog(vi.fn(async () => {}))
    ask([{ kind: 'probe', items: [{ id: 'probe-1' }] }])
    const lines = [...screen.getByRole('list', { name: '将被停止的工作' }).querySelectorAll('li')].map(li => li.textContent)
    expect(lines).toEqual(['1 项其他工作（probe）'])
  })

  it('selects the singular or plural English line by item count', () => {
    const { ask } = archiveDialog(vi.fn(async () => {}), tEn)
    ask([
      { kind: 'subagent', items: [{ id: 'child-1', label: 'reviewer' }] },
      { kind: 'job', items: [{ id: 'bash-1' }, { id: 'bash-2' }] },
      { kind: 'schedule', items: [{ id: 'schedule-1', label: 'check the build' }, { id: 'schedule-2', label: 'stand-up' }] },
      { kind: 'probe', items: [{ id: 'probe-1' }] },
    ])
    const lines = [...screen.getByRole('list', { name: 'Work that will be stopped' }).querySelectorAll('li')].map(li => li.textContent)
    expect(lines).toEqual([
      '1 running subagent: reviewer',
      '2 background jobs: bash-1, bash-2',
      '2 scheduled reminders: check the build, stand-up',
      '1 other item of work (probe)',
    ])
  })
})

// A provider outside this package may merge its own family into the kind map;
// the dialog must describe it without knowing its copy.
declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    probe: true
  }
}

function ToastFrame({ renderSlot }: PropsRenderSlots<'shell.overlay'>) {
  return renderSlot('shell.overlay', {})
}

describe('RowActionToast', () => {
  it('adds the archive filter action when the display mapping supplies no actions', () => {
    const instance = createWorkspaceViewStore().create()
    const dismissToast = vi.fn()
    const showArchived = vi.fn()
    const filter = { label: 'Show archived', onClick: showArchived }
    const renderFactorySlot = vi.fn<ArchiveToastEntryProps['renderFactorySlot']>(() => null)
    render(<ArchiveToastEntry {...standard} kind="archived" sessionId={ROW.sessionId} seq={1}
      t={t} useStore={bindSnapshotSelector(instance.store)} actions={instance.actions}
      dismissToast={dismissToast} renderFactorySlot={renderFactorySlot}
      display={() => ({ text: 'Archived', tone: 'success' })} filterAction={() => filter} />)
    expect(renderFactorySlot).toHaveBeenCalledWith('workspace.toast.content', {
      text: 'Archived', tone: 'success', actions: [filter], seq: 1, onDone: dismissToast,
    })
  })

  /** The notice surface over a test-owned notice source; dismissal clears the notice the way apply does. */
  async function toastSurface(
    viewState: { archivedFilter?: 'default' | 'show' | 'only' } = { archivedFilter: 'default' },
    translate = t,
  ) {
    const toast = createSnapshotStore<RowToastState | null>(null)
    const instance = createWorkspaceViewStore().create()
    // A v5 snapshot hydrates without the filter key; mirror it by dropping the
    // fresh store's default rather than writing an explicit undefined.
    const state = { ...instance.store.getSnapshot() }
    if (viewState.archivedFilter === undefined) delete state.archivedFilter
    else state.archivedFilter = viewState.archivedFilter
    const view = createSnapshotStore(state)
    const dismissToast = vi.fn(() => { toast.set(null) })
    const undoArchive = vi.fn()
    const showArchived = vi.fn()
    const openForkSource = vi.fn()
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const locale = new LocaleRuntime(runtime.ctx)
    locale.setLocale(translate === tEn ? 'en' : 'zh')
    locale.register('workspace', { en, zh })
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    await runtime.root.declare({ 'shell.overlay': { kind: 'list', scope: 'root' } }, ToastFrame)
    registerToasts(runtime.ctx, {
      ...createWorkspaceViewStore(),
      create: () => ({
        ...instance, store: view,
        getSnapshot: () => view.getSnapshot(),
        subscribe: listener => view.subscribe(listener),
      }),
    }, {
      undoArchive, showArchived, openForkSource,
    })
    runtime.slots.register({
      name: 'shell.overlay', id: 'workspace.row-toast',
      children: { 'workspace.toast': { kind: 'keyed', scope: 'root' } },
      inject: () => ({ hooks: { toast }, dismissToast }),
    }, RowActionToast)
    runtime.renderRoot()
    let seq = 0
    const notify = (notice: RowToast): void => {
      act(() => { toast.set({ ...notice, seq: ++seq }) })
    }
    return { dismissToast, undoArchive, showArchived, openForkSource, notify, locale, view }
  }

  it('updates locale and archive actions without restarting the same notice', async () => {
    const { notify, locale, view, dismissToast } = await toastSurface()
    vi.useFakeTimers()
    try {
      notify({ kind: 'archived', sessionId: sid('one') })
      const alert = screen.getByRole('alert')
      act(() => { vi.advanceTimersByTime(3000) })
      act(() => { locale.setLocale('en'); view.set({ ...view.getSnapshot(), archivedFilter: 'show' }) })
      expect(screen.getByRole('alert')).toBe(alert)
      expect(alert.textContent).toContain('Session archived')
      expect(screen.queryByRole('button', { name: 'filter archived sessions' })).toBeNull()
      act(() => { vi.advanceTimersByTime(3999) })
      expect(dismissToast).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(dismissToast).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders nothing without a notice', async () => {
    await toastSurface()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).toBe('')
  })

  it.each([
    ['zh', t, '请先打开原会话完成迁移，再创建分支', '打开原会话'],
    ['en', tEn, 'Open the original session to complete migration before creating a branch.', 'Open original session'],
  ] as const)('keeps the %s fork notice after menu unmount and opens only on its action', async (_locale, translate, message, action) => {
    const { dismissToast, openForkSource, notify } = await toastSurface(undefined, translate)
    const forkSession = vi.fn((sessionId: SessionId) => { notify({ kind: 'forkRequiresOpen', sessionId }) })
    forkSession(ROW.sessionId)

    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain(message)
    expect(openForkSource).not.toHaveBeenCalled()
    expect(forkSession).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: action }))
    expect(dismissToast).toHaveBeenCalledOnce()
    expect(openForkSource).toHaveBeenCalledExactlyOnceWith(sid('one'))
    expect(callOrder(dismissToast)).toBeLessThan(callOrder(openForkSource))
    expect(forkSession).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([t, tEn])('reports an unknown reading write outcome', async (translate) => {
    const { notify } = await toastSurface(undefined, translate)
    notify({ kind: 'readingFailed' })
    expect(screen.getByRole('alert').textContent).toBe(translate('toast.readingFailed'))
  })

  it.each([t, tEn])('reports clipboard success and failure through the global toast', async (translate) => {
    const { notify } = await toastSurface(undefined, translate)
    notify({ kind: 'sessionIdCopied' })
    expect(screen.getByRole('alert').textContent).toBe(translate('toast.sessionIdCopied'))
    notify({ kind: 'sessionIdCopyFailed' })
    expect(screen.getByRole('alert').textContent).toBe(translate('toast.sessionIdCopyFailed'))
  })

  it.each([t, tEn])('replaces other notices with plain shortcut fork failures and only keeps the latest', async (translate) => {
    const { dismissToast, notify } = await toastSurface(undefined, translate)
    vi.useFakeTimers()
    try {
      notify({ kind: 'archived', sessionId: sid('one') })
      act(() => { vi.advanceTimersByTime(1000) })
      notify({ kind: 'shortcutForkFailed', reason: 'unavailable' })
      const first = screen.getByRole('alert')
      expect(first.textContent).toBe(translate('shortcut.noCompletedTurn'))
      expect(first.querySelector('svg')).toBeNull()
      expect(first.querySelector('button')).toBeNull()
      act(() => { vi.advanceTimersByTime(3000) })
      expect(screen.getByRole('alert')).toBe(first)
      notify({ kind: 'shortcutForkFailed', reason: 'failed' })
      const retry = screen.getByRole('alert')
      expect(retry).not.toBe(first)
      expect(retry.textContent).toBe(translate('shortcut.forkFailed'))
      expect(retry.querySelector('svg')).toBeNull()
      act(() => { vi.advanceTimersByTime(3999) })
      expect(screen.getAllByRole('alert')).toEqual([retry])
      expect(dismissToast).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(dismissToast).toHaveBeenCalledOnce()
      expect(screen.queryByRole('alert')).toBeNull()

      notify({ kind: 'shortcutForkFailed', reason: 'failed' })
      act(() => { vi.advanceTimersByTime(1000) })
      notify({ kind: 'sessionIdCopied' })
      const latest = screen.getByRole('alert')
      expect(latest.textContent).toBe(translate('toast.sessionIdCopied'))
      act(() => { vi.advanceTimersByTime(3000) })
      expect(screen.getAllByRole('alert')).toEqual([latest])
      expect(dismissToast).toHaveBeenCalledOnce()
      act(() => { vi.advanceTimersByTime(1000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the stopped-and-archived notice offers the same undo and filter actions under its own wording', async () => {
    const { dismissToast, undoArchive, showArchived, notify } = await toastSurface()
    notify({ kind: 'stoppedAndArchived', sessionId: sid('one') })
    expect(screen.getByRole('alert').textContent).toBe('已停止并归档，可撤销或筛选已归档会话')
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(undoArchive).toHaveBeenCalledWith(sid('one'))
    expect(callOrder(dismissToast)).toBeLessThan(callOrder(undoArchive))

    notify({ kind: 'stoppedAndArchived', sessionId: sid('two') })
    fireEvent.click(screen.getByRole('button', { name: '筛选已归档会话' }))
    expect(dismissToast).toHaveBeenCalledTimes(2)
    expect(showArchived).toHaveBeenCalledOnce()
    expect(callOrder(dismissToast, 1)).toBeLessThan(callOrder(showArchived))
    expect(undoArchive).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })


  it.each(['archived', 'stoppedAndArchived'] as const)('renders a %s follow-up in the same toast with undo', async (kind) => {
    const { notify, undoArchive } = await toastSurface()
    notify({ kind, sessionId: sid('one'), message: '已归档，工作树将被清理', tone: 'success' })
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert').textContent).toContain('已归档，工作树将被清理')
    notify({ kind, sessionId: sid('one'), message: '已归档，工作树清理失败', tone: 'warning' })
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(undoArchive).toHaveBeenCalledWith(sid('one'))
  })

  it('the archived notice takes itself down, then undoes the archive or shows the archived rows', async () => {
    const { dismissToast, undoArchive, showArchived, notify } = await toastSurface()
    notify({ kind: 'archived', sessionId: sid('one') })
    expect(screen.getByRole('alert').textContent).toBe('会话已归档，可撤销或筛选已归档会话')
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(dismissToast).toHaveBeenCalledOnce()
    expect(undoArchive).toHaveBeenCalledWith(sid('one'))
    expect(callOrder(dismissToast)).toBeLessThan(callOrder(undoArchive))
    expect(showArchived).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()

    notify({ kind: 'archived', sessionId: sid('two') })
    fireEvent.click(screen.getByRole('button', { name: '筛选已归档会话' }))
    expect(dismissToast).toHaveBeenCalledTimes(2)
    expect(showArchived).toHaveBeenCalledOnce()
    expect(callOrder(dismissToast, 1)).toBeLessThan(callOrder(showArchived))
    expect(undoArchive).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('treats a view without a persisted filter as the hidden default and keeps the filter action', async () => {
    const { notify } = await toastSurface({})
    notify({ kind: 'archived', sessionId: sid('one') })
    expect(screen.getByRole('alert').textContent).toBe('会话已归档，可撤销或筛选已归档会话')
  })

  it.each(['show', 'only'] as const)('omits the filter action while the %s filter already shows archived rows', async (archivedFilter) => {
    const { notify } = await toastSurface({ archivedFilter })
    notify({ kind: 'archived', sessionId: sid('one') })
    expect(screen.getByRole('alert').textContent).toBe('会话已归档，可撤销')
    expect(screen.queryByRole('button', { name: '筛选已归档会话' })).toBeNull()
    expect(screen.getByRole('button', { name: '撤销' })).toBeTruthy()
  })

  it.each([
    ['pinFailed', '置顶失败，请稍后重试'],
    ['unpinFailed', '取消置顶失败，请稍后重试'],
    ['archivedNotOpenable', '已归档对话暂时无法查看，请取消归档后查看'],
    ['defaultWorkspaceFailed', '无法创建默认工作区，请通过“选择工作区”选择文件夹'],
  ] as const)('shows the %s warning and takes it down when its hold ends', async (kind, text) => {
    const { dismissToast, notify } = await toastSurface()
    vi.useFakeTimers()
    try {
      notify({ kind })
      const alert = screen.getByRole('alert')
      expect(alert.textContent).toBe(text)
      expect(alert.querySelector('button')).toBeNull()
      act(() => { vi.advanceTimersByTime(4000) })
      expect(dismissToast).toHaveBeenCalledOnce()
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a refused creation with the Host reason and holds it as long as the archived notice', async () => {
    const { dismissToast, notify } = await toastSurface()
    vi.useFakeTimers()
    try {
      notify({ kind: 'createFailed', message: 'agent-preset/invalid: agent-presets: preset "broken" failed to mount' })
      const alert = screen.getByRole('alert')
      expect(alert.textContent).toBe('新建会话失败：agent-preset/invalid: agent-presets: preset "broken" failed to mount')
      expect(alert.querySelector('button')).toBeNull()
      act(() => { vi.advanceTimersByTime(4000) })
      expect(dismissToast).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(3000) })
      expect(dismissToast).toHaveBeenCalledOnce()
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the archived notice holds longer than a plain notice, and a repeat restarts its hold', async () => {
    const { dismissToast, notify } = await toastSurface()
    vi.useFakeTimers()
    try {
      notify({ kind: 'archived', sessionId: sid('one') })
      act(() => { vi.advanceTimersByTime(4000) })
      expect(screen.getByRole('alert')).toBeTruthy()
      notify({ kind: 'archived', sessionId: sid('two') })
      act(() => { vi.advanceTimersByTime(6999) })
      expect(dismissToast).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(dismissToast).toHaveBeenCalledOnce()
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

function securityDeferred<T>(): {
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

function createSecurityDialog(overrides: Partial<SessionSecurityDialogProps> = {}, language = t) {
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
    const dialog = createSecurityDialog({ deleteSession })
    dialog.open({ kind: 'delete', sessionId: sid('parent'), title: 'Parent chat' })

    expect(
      await screen.findByText((_, element) =>
        element?.tagName === 'P' &&  element.textContent?.includes('子会话及其现有内容会保留'),
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
    expect((await screen.findByRole('alert')).textContent).toBe('此会话仍有任务运行。结束任务后再试。')
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
    expect((await screen.findByRole('alert')).textContent).toBe('操作失败，请检查连接后重试。')
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))

    await waitFor(() =>{  expect(dialog.settle).toHaveBeenCalledOnce() })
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
    const dialog = createSecurityDialog({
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
    await waitFor(() =>{  expect(dialog.settle).toHaveBeenCalledOnce() })
    expect(lockSession).toHaveBeenCalledWith(sid('chat'), '234567')
    expect(lockSession).toHaveBeenLastCalledWith(sid('chat'), '345678')
  })

  it('shows empty and failed locked-chat lists', async () => {
    const empty = createSecurityDialog({ listLockedSessions: vi.fn(async () => []) })
    empty.open({ kind: 'locked-list' })
    expect(await screen.findByText('没有已锁定的聊天')).toBeTruthy()
    empty.view.unmount()

    const failed = createSecurityDialog({ listLockedSessions: vi.fn(async () => { throw new Error('offline') }) })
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
    const dialog = createSecurityDialog({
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
    await waitFor(() =>{  expect(screen.queryByText('Saved chat')).toBeNull() })
    expect(unlockSession).toHaveBeenCalledWith(sid('with-title'), '654321')
    expect(screen.getByText('fallback-id')).toBeTruthy()
  })

  it('ignores authenticator setup completion after the lock dialog has closed', async () => {
    let resolveStatus!: (value: { configured: boolean }) => void
    const authenticatorStatus = vi.fn(() => new Promise<{ configured: boolean }>((resolve) => { resolveStatus = resolve }))
    const beginAuthenticatorSetup = vi.fn(async () => ({ uri: 'otpauth://totp/Delta?secret=SECRET' }))
    const dialog = createSecurityDialog({ authenticatorStatus, beginAuthenticatorSetup })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    dialog.view.unmount()
    await act(async () => { resolveStatus({ configured: false }) })
    expect(beginAuthenticatorSetup).not.toHaveBeenCalled()
  })

  it('does not begin an authenticator setup when the lock dialog closes during status lookup', async () => {
    const status = securityDeferred<{ configured: boolean }>()
    const authenticatorStatus = vi.fn(() => status.promise)
    const beginAuthenticatorSetup = vi.fn(async () => ({ uri: 'otpauth://totp/Delta?secret=SECRET' }))
    const dialog = createSecurityDialog({ authenticatorStatus, beginAuthenticatorSetup })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    dialog.view.unmount()
    await act(async () => { status.resolve({ configured: false }) })
    expect(beginAuthenticatorSetup).not.toHaveBeenCalled()
  })

  it('ignores a late QR response after the lock dialog closes', async () => {
    const setup = securityDeferred<{ uri: string }>()
    const authenticatorStatus = vi.fn(async () => ({ configured: false }))
    const beginAuthenticatorSetup = vi.fn(() => setup.promise)
    const dialog = createSecurityDialog({ authenticatorStatus, beginAuthenticatorSetup })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    await waitFor(() =>{  expect(beginAuthenticatorSetup).toHaveBeenCalledOnce() })
    dialog.view.unmount()
    await act(async () => { setup.resolve({ uri: 'otpauth://totp/Delta?secret=SECRET' }) })
  })

  it('shows setup and status lookup failures in the dialog', async () => {
    const statusFailure = createSecurityDialog({
      authenticatorStatus: vi.fn(async () => { throw new Error('offline') }),
    })
    statusFailure.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    expect((await screen.findByRole('alert')).textContent).toBe('操作失败，请检查连接后重试。')
    statusFailure.view.unmount()

    const setupFailure = createSecurityDialog({
      authenticatorStatus: vi.fn(async () => ({ configured: false })),
      beginAuthenticatorSetup: vi.fn(async () => { throw new Error('offline') }),
    })
    setupFailure.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    expect((await screen.findByRole('alert')).textContent).toBe('操作失败，请检查连接后重试。')
  })

  it('ignores late status and locked-list failures after closing', async () => {
    const status = securityDeferred<{ configured: boolean }>()
    const locking = createSecurityDialog({ authenticatorStatus: vi.fn(() => status.promise) })
    locking.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    locking.view.unmount()
    await act(async () => { status.reject(new Error('offline')) })

    const list = securityDeferred<SessionLockedSummary[]>()
    const locked = createSecurityDialog({ listLockedSessions: vi.fn(() => list.promise) })
    locked.open({ kind: 'locked-list' })
    locked.view.unmount()
    await act(async () => { list.reject(new Error('offline')) })
  })

  it('closes idle security dialogs from Escape', async () => {
    const deletion = createSecurityDialog()
    deletion.open({ kind: 'delete', sessionId: sid('chat'), title: 'Private chat' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(deletion.settle).toHaveBeenCalledOnce()
    deletion.view.unmount()

    const locking = createSecurityDialog()
    locking.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    await screen.findByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(locking.settle).toHaveBeenCalledOnce()
    locking.view.unmount()

    const locked = createSecurityDialog({ listLockedSessions: vi.fn(async () => []) })
    locked.open({ kind: 'locked-list' })
    await screen.findByText('没有已锁定的聊天')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(locked.settle).toHaveBeenCalledOnce()
  })

  it('keeps the delete dialog open while a permanent delete is pending', async () => {
    const pendingDelete = securityDeferred<undefined>()
    const deleteSession = vi.fn(() => pendingDelete.promise)
    const dialog = createSecurityDialog({ deleteSession })
    dialog.open({ kind: 'delete', sessionId: sid('chat'), title: 'Private chat' })
    fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '正在处理…' }).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.settle).not.toHaveBeenCalled()
    await act(async () => { pendingDelete.resolve(undefined) })
    await waitFor(() =>{  expect(dialog.settle).toHaveBeenCalledOnce() })
  })

  it('requires the enrolled authenticator when locking and ignores Escape while the request is pending', async () => {
    const pendingLock = securityDeferred<undefined>()
    const lockSession = vi.fn(() => pendingLock.promise)
    const dialog = createSecurityDialog({
      authenticatorStatus: vi.fn(async () => ({ configured: true })),
      lockSession,
    })
    dialog.open({ kind: 'lock', sessionId: sid('chat'), title: 'Private chat' })
    const codeInput = await screen.findByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.change(codeInput, { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: '锁定' }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '正在处理…' }).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.settle).not.toHaveBeenCalled()
    await act(async () => { pendingLock.resolve(undefined) })
    await waitFor(() =>{  expect(dialog.settle).toHaveBeenCalledOnce() })
    expect(lockSession).toHaveBeenCalledWith(sid('chat'), '123456')
  })

  it('shows the locked-list loading state and ignores a late list response', async () => {
    const pendingList = securityDeferred<SessionLockedSummary[]>()
    const dialog = createSecurityDialog({ listLockedSessions: vi.fn(() => pendingList.promise) })
    dialog.open({ kind: 'locked-list' })
    expect(screen.getByRole('status').textContent).toBe('正在读取…')
    dialog.view.unmount()
    await act(async () => { pendingList.resolve([]) })
  })

  it('keeps the locked-chat list open while unlock is pending', async () => {
    const pendingUnlock = securityDeferred<undefined>()
    const unlockSession = vi.fn(() => pendingUnlock.promise)
    const dialog = createSecurityDialog({
      listLockedSessions: vi.fn(async () => [{ sessionId: sid('chat'), updatedAt: 1, title: 'Private chat' }]),
      unlockSession,
    })
    dialog.open({ kind: 'locked-list' })
    await screen.findByText('Private chat')
    fireEvent.click(screen.getByRole('button', { name: '解锁' }))
    const codeInput = screen.getByRole<HTMLInputElement>('textbox', { name: '6 位验证码' })
    fireEvent.change(codeInput, { target: { value: '123456' } })
    fireEvent.click(screen.getAllByRole('button', { name: '解锁' })[1]!)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '正在处理…' }).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.settle).not.toHaveBeenCalled()
    await act(async () => { pendingUnlock.resolve(undefined) })
    await waitFor(() =>{  expect(screen.queryByText('Private chat')).toBeNull() })
    expect(unlockSession).toHaveBeenCalledWith(sid('chat'), '123456')
  })

  it('uses the application language for locked-chat controls', async () => {
    const dialog = createSecurityDialog({ listLockedSessions: vi.fn(async () => []) }, tEn)
    dialog.open({ kind: 'locked-list' })
    expect(await screen.findByRole('dialog', { name: 'Locked chats' })).toBeTruthy()
    expect(await screen.findByText('No locked chats')).toBeTruthy()
  })
})
