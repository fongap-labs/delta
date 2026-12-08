import { Component, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  SessionReference, SessionRequestId, SessionListState, SideChatContextMode, SideChatId, SideChatRelation,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type {
  InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, SnapshotSelectorHook,
} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from './locale.ts'
import { sideChatFailureCopy, sideChatFailureStage, type SideChatFailureStage } from './failure.ts'
import type { SideChatKey } from './locale.ts'

interface SideChatConnection {
  readonly reference: SessionReference
  release(): void
}

interface SideChatInjected {
  readonly connectSideChat: (sessionId: SessionId, signal: AbortSignal) => Promise<SideChatConnection>
  readonly focusSideChatInput: (sessionId: SessionId) => void
  readonly useSessions: SnapshotSelectorHook<SessionListState>
  readonly createSideChat: (parentSessionId: SessionId, contextMode: SideChatContextMode) => Promise<void>
  readonly renameSideChat: (sessionId: SessionId, title: string) => Promise<void>
  readonly updateSideChatContext: (sessionId: SessionId, contextMode: SideChatContextMode) => Promise<void>
  readonly promoteSideChat: (sessionId: SessionId) => Promise<void>
  readonly deleteSideChat: (sessionId: SessionId) => Promise<void>
  readonly stopSideChat: (sessionId: SessionId) => Promise<void>
  readonly addSideChatResultToDraft: (
    parentSessionId: SessionId, text: string, kind?: SideChatDraftKind,
  ) => Promise<void>
  readonly sendSideChatResultToMain: (
    sideChatSessionId: SessionId, sideChatId: SideChatId, parentSessionId: SessionId,
    text: string, requestId: SessionRequestId,
  ) => Promise<void>
  readonly openSideChat: (sessionId: SessionId) => void
  readonly openSession: (sessionId: SessionId) => void
  readonly openSource: (sessionId: SessionId, seq: number) => void
}

type SideChatBodyProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<'chatSide'>
  & InjectFace<SideChatInjected>
  & PropsRenderSlots<'sidebar.chat.conversation'>

type TranslateSideChat = (key: SideChatKey) => string
type SideChatReturnState = 'idle' | 'sending' | 'sent' | 'error'
type SideChatDraftKind = 'result' | 'revision' | 'evidence'

function FailureMessage({ stage, t, retry }: { stage: SideChatFailureStage; t: TranslateSideChat; retry: () => void }) {
  return (
    <div>
      <p role="alert">{t(sideChatFailureCopy[stage])}</p>
      <button type="button" onClick={retry}>{t('retry')}</button>
    </div>
  )
}

interface SideChatMountBoundaryProps {
  readonly children: ReactNode
  readonly t: TranslateSideChat
  readonly retry: () => void
}

interface SideChatMountBoundaryState { readonly failed: boolean }

/** Contain render faults to this embedded panel and let it retry in place. */
class SideChatMountBoundary extends Component<SideChatMountBoundaryProps, SideChatMountBoundaryState> {
  override state: SideChatMountBoundaryState = { failed: false }

  static getDerivedStateFromError(): SideChatMountBoundaryState {
    return { failed: true }
  }

  override render() {
    return this.state.failed
      ? <FailureMessage stage="panel-mount" t={this.props.t} retry={this.props.retry} />
      : this.props.children
  }
}

/** Retain the independent side Session and render it with Delta's shared Conversation UI. */
export function SideChatBody({
  useTabInfo, connectSideChat, focusSideChatInput, useSessions, createSideChat, renameSideChat,
  updateSideChatContext, promoteSideChat, deleteSideChat, stopSideChat, addSideChatResultToDraft,
  sendSideChatResultToMain, openSideChat, openSession, openSource, SessionProvider, renderSlot, t,
}: SideChatBodyProps) {
  const { tab } = useTabInfo()
  const params = tab.navigation.params
  const sessionId = params !== undefined && 'sessionId' in params ? params.sessionId : undefined
  const sessionList = useSessions(state => state)
  const [reference, setReference] = useState<SessionReference>()
  const [relation, setRelation] = useState<SideChatRelation | null>(null)
  const [failure, setFailure] = useState<SideChatFailureStage>()
  const [operationError, setOperationError] = useState<string>()
  const [connectAttempt, setConnectAttempt] = useState(0)
  const [mountAttempt, setMountAttempt] = useState(0)
  const [quoteExpanded, setQuoteExpanded] = useState(false)
  const [contextMode, setContextMode] = useState<SideChatContextMode>('related-discussion')
  const [newContextMode, setNewContextMode] = useState<SideChatContextMode>('related-discussion')
  const [titleDraft, setTitleDraft] = useState('')
  const [resultText, setResultText] = useState('')
  const [resultState, setResultState] = useState<SideChatReturnState>('idle')
  const [isBusy, setIsBusy] = useState(false)
  const [draftAddedKind, setDraftAddedKind] = useState<SideChatDraftKind>()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const sendOperation = useRef<{ readonly requestId: SessionRequestId; readonly text: string }>()

  const currentSummary = sessionId === undefined ? undefined : sessionList.byId[sessionId]
  const sideChatSummary = currentSummary?.projectionValues?.sideChatSummary
  const parentSessionId = sideChatSummary?.parentSessionId ?? relation?.parentSessionId
  const parentTitle = parentSessionId === undefined ? undefined : sessionList.byId[parentSessionId]?.displayTitle
  const sideChats = parentSessionId === undefined ? [] : Object.values(sessionList.byId)
    .filter(summary => summary.projectionValues?.sideChatSummary?.parentSessionId === parentSessionId)
    .sort((left, right) => right.updatedAt - left.updatedAt)
  const isRunning = currentSummary?.running ?? false
  const isPromoted = sideChatSummary?.promotedAt !== undefined || relation?.promotedAt !== undefined

  useEffect(() => {
    if (sessionId === undefined) {
      setReference(undefined)
      setRelation(null)
      setFailure('panel-mount')
      return
    }
    const controller = new AbortController()
    let attached: SideChatConnection | undefined
    setReference(undefined)
    setRelation(null)
    setFailure(undefined)
    connectSideChat(sessionId, controller.signal).then((value) => {
      if (controller.signal.aborted) value.release()
      else {
        attached = value
        setReference(value.reference)
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setFailure(sideChatFailureStage(error, 'session-initialize'))
    })
    return () => {
      controller.abort()
      attached?.release()
    }
  }, [sessionId, connectSideChat, connectAttempt])

  useEffect(() => {
    const face = reference?.binding.session.projections.faceOf('sideChatRelation')
    if (face === undefined) {
      setRelation(null)
      return
    }
    const update = (): void => {
      const value = face.getSnapshot()
      setRelation(value === null || value === undefined ? null : value as SideChatRelation)
    }
    const stop = face.subscribe(update)
    update()
    return stop
  }, [reference])

  useEffect(() => {
    if (reference !== undefined && sessionId !== undefined) focusSideChatInput(sessionId)
  }, [reference, sessionId, focusSideChatInput])

  useEffect(() => {
    setTitleDraft(currentSummary?.title ?? currentSummary?.displayTitle ?? '')
    setContextMode(sideChatSummary?.contextMode ?? relation?.contextMode ?? 'related-discussion')
    sendOperation.current = undefined
    setResultState('idle')
    setResultText('')
    setDraftAddedKind(undefined)
    setConfirmDelete(false)
    setOperationError(undefined)
  }, [sessionId, currentSummary?.title, currentSummary?.displayTitle, sideChatSummary?.contextMode, relation?.contextMode])

  const retry = (): void => {
    setFailure(undefined)
    setReference(undefined)
    setConnectAttempt(value => value + 1)
    setMountAttempt(value => value + 1)
  }

  const runOperation = async (operation: () => Promise<void>): Promise<void> => {
    setOperationError(undefined)
    setIsBusy(true)
    try {
      await operation()
    } catch {
      setOperationError(t('operation.failed'))
    } finally {
      setIsBusy(false)
    }
  }

  const saveContextMode = (value: string): void => {
    const next = value as SideChatContextMode
    const previous = contextMode
    setContextMode(next)
    if (sessionId !== undefined) {
      void runOperation(async () => {
        try {
          await updateSideChatContext(sessionId, next)
        } catch (error) {
          setContextMode(previous)
          throw error
        }
      })
    }
  }

  const addResultToDraft = (kind: SideChatDraftKind = 'result'): void => {
    if (parentSessionId === undefined || resultText.trim() === '' || draftAddedKind === kind) return
    void runOperation(async () => {
      await addSideChatResultToDraft(parentSessionId, resultText, kind)
      setDraftAddedKind(kind)
    })
  }

  const sendResultToMain = (): void => {
    if (sessionId === undefined || parentSessionId === undefined || sideChatSummary == null
      || resultText.trim() === '' || resultState === 'sending' || resultState === 'sent') return
    const operation = sendOperation.current ?? {
      requestId: brandString<SessionRequestId>(randomUUID()),
      text: resultText,
    }
    sendOperation.current = operation
    setResultState('sending')
    setOperationError(undefined)
    void sendSideChatResultToMain(
      sessionId, sideChatSummary.id, parentSessionId, operation.text, operation.requestId,
    ).then(() => {
      sendOperation.current = undefined
      setResultState('sent')
    }).catch(() => {
      setResultState('error')
    })
  }

  if (failure !== undefined) return <FailureMessage stage={failure} t={t} retry={retry} />
  if (reference === undefined) return <p role="status">{t('loading')}</p>

  const relationAnchor = relation?.sourceAnchor
  const showResult = parentSessionId !== undefined && sideChatSummary != null
  const resultBusy = resultState === 'sending'

  return (
    <SideChatMountBoundary key={mountAttempt} t={t} retry={retry}>
      <div>
        <header>
          <div>
            <h2>{currentSummary?.title ?? currentSummary?.displayTitle ?? t('title')}</h2>
            {parentSessionId !== undefined && (
              <button type="button" onClick={() => { openSession(parentSessionId) }}>
                {t('manager.parent')}: {parentTitle ?? parentSessionId}
              </button>
            )}
          </div>
          <div>
            <span role="status">{isRunning ? t('manager.running') : t('manager.idle')}</span>
            {isRunning && <button type="button" onClick={() => {
              if (sessionId !== undefined) void runOperation(() => stopSideChat(sessionId))
            }} disabled={isBusy}>{t('manager.stop')}</button>}
            <button type="button" onClick={() => { tab.actions.close() }}>{t('manager.close')}</button>
          </div>
        </header>

        {parentSessionId !== undefined && (
          <section aria-label={t('manager.title')}>
            <label>
              <span>{t('manager.title')}</span>
              <select value={sessionId ?? ''} onChange={(event) => {
                const targetSessionId = event.currentTarget.value as SessionId
                if (targetSessionId !== '' && targetSessionId !== sessionId) {
                  const row = sessionList.byId[targetSessionId]
                  const rowParentId = row?.projectionValues?.sideChatSummary?.parentSessionId
                  if (rowParentId !== undefined) {
                    openSideChat(targetSessionId)
                  }
                }
              }}>
                {sideChats.map(summary => (
                  <option key={summary.id} value={summary.id}>
                    {summary.displayTitle}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('context.label')}</span>
              <select value={newContextMode} onChange={(event) => {
                setNewContextMode(event.currentTarget.value as SideChatContextMode)
              }}>
                <option value="local-reference">{t('context.localReference')}</option>
                <option value="related-discussion">{t('context.relatedDiscussion')}</option>
                <option value="full-branch">{t('context.fullBranch')}</option>
                <option value="independent">{t('context.independent')}</option>
              </select>
            </label>
            <button type="button" disabled={isBusy} onClick={() => {
              void runOperation(() => createSideChat(parentSessionId, newContextMode))
            }}>{t('manager.new')}</button>
          </section>
        )}

        <section aria-label={t('source.title')}>
          <h3>{t('source.title')}</h3>
          {relationAnchor === undefined
            ? <p>{t('source.none')}</p>
            : <>
              <blockquote>
                {quoteExpanded || relationAnchor.selectedText.length <= 280
                  ? relationAnchor.selectedText
                  : `${relationAnchor.selectedText.slice(0, 280)}…`}
              </blockquote>
              <div>
                <button type="button" onClick={() => {
                  openSource(relationAnchor.sourceSessionId, relationAnchor.sourceEventSeq)
                }}>{t('source.jump')}</button>
                {relationAnchor.selectedText.length > 280 && (
                  <button type="button" onClick={() => { setQuoteExpanded(value => !value) }}>
                    {t(quoteExpanded ? 'source.collapse' : 'source.expand')}
                  </button>
                )}
              </div>
            </>}
          <label>
            <span>{t('context.label')}</span>
            <select value={contextMode} onChange={(event) => {
              saveContextMode(event.currentTarget.value)
            }} disabled={isBusy}>
              <option value="local-reference">{t('context.localReference')}</option>
              <option value="related-discussion">{t('context.relatedDiscussion')}</option>
              <option value="full-branch">{t('context.fullBranch')}</option>
              <option value="independent">{t('context.independent')}</option>
            </select>
          </label>
        </section>

        {operationError !== undefined && <p role="alert">{operationError}</p>}
        {showResult && (
          <section aria-label={t('result.title')}>
            <h3>{t('result.title')}</h3>
            <textarea
              value={sendOperation.current?.text ?? resultText}
              onChange={(event) => { setResultText(event.currentTarget.value); setDraftAddedKind(undefined) }}
              placeholder={t('result.placeholder')}
              disabled={resultBusy || resultState === 'sent' || sendOperation.current !== undefined}
            />
            <button type="button" onClick={() => { addResultToDraft() }}
              disabled={isBusy || resultText.trim() === '' || draftAddedKind === 'result'}>
              {t(draftAddedKind === 'result' ? 'result.draftAdded' : 'result.addDraft')}
            </button>
            <details>
              <summary>{t('result.advanced')}</summary>
              <button type="button" onClick={() => { addResultToDraft('revision') }}
                disabled={isBusy || resultText.trim() === '' || draftAddedKind === 'revision'}>
                {t(draftAddedKind === 'revision' ? 'result.revisionDrafted' : 'result.proposeRevision')}
              </button>
              <button type="button" onClick={() => { addResultToDraft('evidence') }}
                disabled={isBusy || resultText.trim() === '' || draftAddedKind === 'evidence'}>
                {t(draftAddedKind === 'evidence' ? 'result.evidenceDrafted' : 'result.prepareEvidence')}
              </button>
            </details>
            <button type="button" onClick={sendResultToMain}
              disabled={resultBusy || resultState === 'sent' || resultText.trim() === ''}>
              {t(resultBusy ? 'result.sending' : resultState === 'error' ? 'result.retrySend' : 'result.sendMain')}
            </button>
            {resultState === 'sent' && <p role="status">{t('result.sent')}</p>}
            {resultState === 'error' && <p role="alert">{t('result.failed')}</p>}
          </section>
        )}

        <section>
          <label>
            <span>{t('manager.rename')}</span>
            <input value={titleDraft} onChange={(event) => { setTitleDraft(event.currentTarget.value) }} />
          </label>
          <button type="button" disabled={isBusy || titleDraft.trim() === '' || titleDraft === currentSummary?.title}
            onClick={() => {
              if (sessionId !== undefined) void runOperation(() => renameSideChat(sessionId, titleDraft))
            }}>{t('manager.saveTitle')}</button>
          {!isPromoted && <button type="button" disabled={isBusy} onClick={() => {
            if (sessionId !== undefined) void runOperation(() => promoteSideChat(sessionId))
          }}>{t('manager.promote')}</button>}
          {isPromoted && <span>{t('manager.promoted')}</span>}
          <button type="button" disabled={isBusy || isRunning} onClick={() => {
            if (!confirmDelete) {
              setConfirmDelete(true)
              return
            }
            if (sessionId !== undefined) {
              void runOperation(async () => {
                await deleteSideChat(sessionId)
                tab.actions.close()
              })
            }
          }}>{t(confirmDelete ? 'manager.confirmDelete' : 'manager.delete')}</button>
          {isRunning && <span>{t('manager.deleteWhileRunning')}</span>}
        </section>

        <SideChatMountBoundary key={mountAttempt} t={t} retry={retry}>
          <SessionProvider session={reference}>
            {renderSlot('sidebar.chat.conversation', {})}
          </SessionProvider>
        </SideChatMountBoundary>
      </div>
    </SideChatMountBoundary>
  )
}
