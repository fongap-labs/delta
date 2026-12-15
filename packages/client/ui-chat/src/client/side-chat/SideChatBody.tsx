import { Component, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  SessionEventLikeEntry, SessionReference, SessionRequestId, SessionListState, SideChatContextMode,
  SideChatId, SideChatRelation, SideChatReturnRequest,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import { latestSideChatReturn, sideChatReturnProgress } from './return-status.ts'
import { applyLineDecision, diffSummary, latestAssistantText, lineDiff, originalFromDiff } from './answer-diff.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type {
  InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, SnapshotSelectorHook,
} from '@deepseek-ai/dsh-client-ui-slots'
import { sideChatContextModeOptions } from './locale.ts'
import { sideChatFailureCopy, sideChatFailureStage, type SideChatFailureStage } from './failure.ts'
import type { SideChatKey } from './locale.ts'

interface SideChatConnection {
  readonly reference: SessionReference
  release(): void
}

interface SideChatInjected {
  readonly connectSideChat: (sessionId: SessionId, signal: AbortSignal) => Promise<SideChatConnection>
  readonly connectMainSession: (sessionId: SessionId, signal: AbortSignal) => Promise<SideChatConnection>
  readonly focusSideChatInput: (sessionId: SessionId) => void
  readonly useSessions: SnapshotSelectorHook<SessionListState>
  readonly createSideChat: (parentSessionId: SessionId, contextMode: SideChatContextMode) => Promise<void>
  readonly renameSideChat: (sessionId: SessionId, title: string) => Promise<void>
  readonly updateSideChatContext: (sessionId: SessionId, contextMode: SideChatContextMode) => Promise<void>
  readonly promoteSideChat: (sessionId: SessionId) => Promise<void>
  readonly deleteSideChat: (sessionId: SessionId) => Promise<void>
  readonly stopSideChat: (sessionId: SessionId) => Promise<void>
  readonly stopMainTurn: (sessionId: SessionId) => Promise<void>
  readonly addSideChatResultToDraft: (
    parentSessionId: SessionId, text: string, kind?: SideChatDraftKind,
  ) => Promise<void>
  readonly sendSideChatResultToMain: (
    sideChatSessionId: SessionId, sideChatId: SideChatId, parentSessionId: SessionId,
    text: string, requestId: SessionRequestId, action: SideChatReturnRequest['action'],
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
type SideChatReturnAction = SideChatReturnRequest['action']
interface SideChatReturnOperation {
  readonly requestId: SessionRequestId
  readonly text: string
  readonly action: SideChatReturnAction
}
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
  useTabInfo, connectSideChat, connectMainSession, focusSideChatInput, useSessions, createSideChat, renameSideChat,
  updateSideChatContext, promoteSideChat, deleteSideChat, stopSideChat, stopMainTurn, addSideChatResultToDraft,
  sendSideChatResultToMain, openSideChat, openSession, openSource, SessionProvider, renderSlot, t,
}: SideChatBodyProps) {
  const { tab } = useTabInfo()
  const params = tab.navigation.params
  const sessionId = params !== undefined && 'sessionId' in params ? params.sessionId : undefined
  const sessionList = useSessions(state => state)
  const [reference, setReference] = useState<SessionReference>()
  const [parentReference, setParentReference] = useState<SessionReference>()
  const [parentInbox, setParentInbox] = useState<InboxState>()
  const [parentEntries, setParentEntries] = useState<readonly SessionEventLikeEntry[]>([])
  const [sideChatEntries, setSideChatEntries] = useState<readonly SessionEventLikeEntry[]>([])
  const [relation, setRelation] = useState<SideChatRelation | null>(null)
  const [failure, setFailure] = useState<SideChatFailureStage>()
  const [operationError, setOperationError] = useState<string>()
  const [connectAttempt, setConnectAttempt] = useState(0)
  const [mountAttempt, setMountAttempt] = useState(0)
  const [isQuoteExpanded, setIsQuoteExpanded] = useState(false)
  const [contextMode, setContextMode] = useState<SideChatContextMode>('full-branch')
  const [newContextMode, setNewContextMode] = useState<SideChatContextMode>('full-branch')
  const [titleDraft, setTitleDraft] = useState('')
  const [resultText, setResultText] = useState('')
  const [resultState, setResultState] = useState<SideChatReturnState>('idle')
  const [lastAcceptedReturn, setLastAcceptedReturn] = useState<SideChatReturnOperation>()
  const [isBusy, setIsBusy] = useState(false)
  const [draftAddedKind, setDraftAddedKind] = useState<SideChatDraftKind>()
  const [shouldConfirmDelete, setShouldConfirmDelete] = useState(false)
  const [shouldConfirmSteer, setShouldConfirmSteer] = useState(false)
  const [shouldConfirmMainStop, setShouldConfirmMainStop] = useState(false)
  const sendOperation = useRef<SideChatReturnOperation>()

  const currentSummary = sessionId === undefined ? undefined : sessionList.byId[sessionId]
  const sideChatSummary = currentSummary?.projectionValues?.sideChatSummary
  const parentSessionId = sideChatSummary?.parentSessionId ?? relation?.parentSessionId
  const parentSummary = parentSessionId === undefined ? undefined : sessionList.byId[parentSessionId]
  const parentTitle = parentSummary?.displayTitle
  const isParentRunning = parentSummary?.running === true
  const sideChats = parentSessionId === undefined ? [] : Object.values(sessionList.byId)
    .filter(summary => summary.projectionValues?.sideChatSummary?.parentSessionId === parentSessionId)
    .sort((left, right) => right.updatedAt - left.updatedAt)
  const isRunning = currentSummary?.running ?? false
  const latestAnswer = latestAssistantText(sideChatEntries)
  const editedResult = sendOperation.current?.text ?? resultText
  const answerDiff = latestAnswer === '' || editedResult.trim() === '' ? [] : lineDiff(latestAnswer, editedResult)
  const resultDiff = answerDiff
    .flatMap((line, index) => line.kind === 'kept' ? [] : [{ ...line, index }])
    .slice(0, 12)
  const summary = diffSummary(answerDiff)
  const applyDiffLine = (index: number): void => {
    setResultText(applyLineDecision(answerDiff, editedResult, index))
    setDraftAddedKind(undefined)
  }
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
    if (parentSessionId === undefined) {
      setParentReference(undefined)
      return
    }
    const controller = new AbortController()
    let attached: SideChatConnection | undefined
    setParentReference(undefined)
    connectMainSession(parentSessionId, controller.signal).then((value) => {
      if (controller.signal.aborted) value.release()
      else {
        attached = value
        setParentReference(value.reference)
      }
    }).catch(() => {
      if (!controller.signal.aborted) setParentReference(undefined)
    })
    return () => {
      controller.abort()
      attached?.release()
    }
  }, [parentSessionId, connectMainSession])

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
    if (reference === undefined) {
      setSideChatEntries([])
      return
    }
    const binding = reference.binding
    const update = (): void => { setSideChatEntries(binding.eventSource.getSnapshot().entries) }
    const stop = binding.eventSource.subscribe(update)
    update()
    return stop
  }, [reference])

  useEffect(() => {
    if (parentReference === undefined) {
      setParentInbox(undefined)
      setParentEntries([])
      return
    }
    const binding = parentReference.binding
    const inbox = binding.session.projections.faceOf('inbox')
    const update = (): void => {
      setParentInbox(inbox.getSnapshot() as InboxState | undefined)
      setParentEntries(binding.eventSource.getSnapshot().entries)
    }
    const stopInbox = inbox.subscribe(update)
    const stopEvents = binding.eventSource.subscribe(update)
    update()
    return () => {
      stopInbox()
      stopEvents()
    }
  }, [parentReference])

  useEffect(() => {
    if (reference !== undefined && sessionId !== undefined) focusSideChatInput(sessionId)
  }, [reference, sessionId, focusSideChatInput])

  useEffect(() => {
    sendOperation.current = undefined
    setLastAcceptedReturn(undefined)
    setShouldConfirmSteer(false)
    setShouldConfirmMainStop(false)
    setResultState('idle')
    setResultText('')
    setDraftAddedKind(undefined)
    setShouldConfirmDelete(false)
    setOperationError(undefined)
  }, [sessionId])

  useEffect(() => {
    setTitleDraft(currentSummary?.title ?? currentSummary?.displayTitle ?? '')
  }, [sessionId, currentSummary?.title, currentSummary?.displayTitle])

  useEffect(() => {
    setContextMode(sideChatSummary?.contextMode ?? relation?.contextMode ?? 'full-branch')
  }, [sessionId, sideChatSummary?.contextMode, relation?.contextMode])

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

  const sendResultToMain = (action: SideChatReturnAction): void => {
    if (sessionId === undefined || parentSessionId === undefined || sideChatSummary == null
      || resultText.trim() === '' || resultState === 'sending' || resultState === 'sent'
      || (sendOperation.current !== undefined && sendOperation.current.action !== action)
      || (action === 'steer-main' && !isParentRunning)) return
    const operation = sendOperation.current ?? {
      requestId: brandString<SessionRequestId>(randomUUID()),
      text: resultText,
      action,
    }
    sendOperation.current = operation
    setShouldConfirmSteer(false)
    setResultState('sending')
    setOperationError(undefined)
    void sendSideChatResultToMain(
      sessionId, sideChatSummary.id, parentSessionId, operation.text, operation.requestId, operation.action,
    ).then(() => {
      setLastAcceptedReturn(operation)
      setResultState('sent')
    }).catch(() => {
      setResultState('error')
    })
  }

  const startAnotherReturn = (): void => {
    if (sendOperation.current === undefined || resultState !== 'sent') return
    sendOperation.current = undefined
    setResultText('')
    setResultState('idle')
    setDraftAddedKind(undefined)
  }

  if (failure !== undefined) return <FailureMessage stage={failure} t={t} retry={retry} />
  if (reference === undefined) return <p role="status">{t('loading')}</p>

  const relationAnchor = relation?.sourceAnchor
  const canReturnResult = parentSessionId !== undefined && sideChatSummary != null
  const isResultBusy = resultState === 'sending'
  const restoredReturn = sessionId === undefined || parentSessionId === undefined || sideChatSummary == null
    ? undefined
    : latestSideChatReturn(parentEntries, parentInbox, sessionId, sideChatSummary.id, parentSessionId)
  const activeReturnOperation = sendOperation.current
  const retainedAcceptedReturn = lastAcceptedReturn !== undefined
    && restoredReturn?.requestId !== lastAcceptedReturn.requestId
    ? lastAcceptedReturn
    : undefined
  const returnOperation = activeReturnOperation
    ?? retainedAcceptedReturn
    ?? (restoredReturn === undefined ? undefined : {
      requestId: restoredReturn.requestId,
      text: restoredReturn.text,
      action: restoredReturn.action,
    })
  const previousReturn = retainedAcceptedReturn ?? restoredReturn
  const returnProgress = activeReturnOperation !== undefined && sessionId !== undefined
    ? sideChatReturnProgress(parentEntries, parentInbox, sessionId, activeReturnOperation.requestId)
    : retainedAcceptedReturn === undefined ? restoredReturn?.progress : undefined
  const isRetainedAccepted = retainedAcceptedReturn !== undefined
  const returnStatusKey: SideChatKey | undefined = returnProgress === 'queued'
    ? 'result.queued'
    : returnProgress === 'processed'
      ? 'result.processed'
      : returnProgress === 'withdrawn'
        ? 'result.withdrawn'
        : resultState === 'sending'
          ? 'result.sending'
          : resultState === 'sent' || isRetainedAccepted ? 'result.accepted' : undefined
  const canRetrySteer = activeReturnOperation?.action === 'steer-main' && resultState === 'error'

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
            {isParentRunning && parentSessionId !== undefined && (
              <button type="button" disabled={isBusy} onClick={() => { setShouldConfirmMainStop(true) }}>
                {t('manager.pauseMain')}
              </button>
            )}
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
                {sideChatContextModeOptions.map(({ mode, translationKey }) => (
                  <option key={mode} value={mode}>{t(translationKey)}</option>
                ))}
              </select>
            </label>
            <button type="button" disabled={isBusy} onClick={() => {
              void runOperation(() => createSideChat(parentSessionId, newContextMode))
            }}>{t('manager.new')}</button>
          </section>
        )}

        {shouldConfirmMainStop && parentSessionId !== undefined && (
          <section aria-label={t('manager.pauseMain')}>
            <p role="alert">{t('manager.pauseMainWarning')}</p>
            <button type="button" disabled={isBusy || !isParentRunning} onClick={() => {
              void runOperation(async () => {
                await stopMainTurn(parentSessionId)
                setShouldConfirmMainStop(false)
              })
            }}>{t('manager.confirmPauseMain')}</button>
            <button type="button" disabled={isBusy} onClick={() => { setShouldConfirmMainStop(false) }}>
              {t('manager.cancelPauseMain')}
            </button>
          </section>
        )}

        <section aria-label={t('source.title')}>
          <h3>{t('source.title')}</h3>
          {relationAnchor === undefined
            ? <p>{t('source.none')}</p>
            : <>
              <blockquote>
                {isQuoteExpanded || relationAnchor.selectedText.length <= 280
                  ? relationAnchor.selectedText
                  : `${relationAnchor.selectedText.slice(0, 280)}…`}
              </blockquote>
              <div>
                <button type="button" onClick={() => {
                  openSource(relationAnchor.sourceSessionId, relationAnchor.sourceEventSeq)
                }}>{t('source.jump')}</button>
                {relationAnchor.selectedText.length > 280 && (
                  <button type="button" onClick={() => { setIsQuoteExpanded(value => !value) }}>
                    {t(isQuoteExpanded ? 'source.collapse' : 'source.expand')}
                  </button>
                )}
              </div>
            </>}
          <label>
            <span>{t('context.label')}</span>
            <select value={contextMode} onChange={(event) => {
              saveContextMode(event.currentTarget.value)
            }} disabled={isBusy}>
              {sideChatContextModeOptions.map(({ mode, translationKey }) => (
                <option key={mode} value={mode}>{t(translationKey)}</option>
              ))}
            </select>
          </label>
        </section>

        {operationError !== undefined && <p role="alert">{operationError}</p>}
        {canReturnResult && (
          <section aria-label={t('result.title')}>
            <h3>{t('result.title')}</h3>
            <textarea
              value={sendOperation.current?.text ?? resultText}
              onChange={(event) => { setResultText(event.currentTarget.value); setDraftAddedKind(undefined) }}
              placeholder={t('result.placeholder')}
              disabled={isResultBusy || resultState === 'sent' || sendOperation.current !== undefined}
            />
            {resultDiff.length > 0 && (
              <div aria-label={t('result.diffTitle')}>
                <p>+{summary.added} / -{summary.removed}</p>
                <button type="button" onClick={() => { setResultText(originalFromDiff(answerDiff)); setDraftAddedKind(undefined) }}>
                  {t('result.resetEdits')}
                </button>
                {resultDiff.map(line => (
                  <div key={line.index} data-kind={line.kind}>
                    {line.kind === 'added' ? '+' : '-'} {line.text}
                    <button type="button" onClick={() => { applyDiffLine(line.index) }}>
                      {t(line.kind === 'added' ? 'result.revertLine' : 'result.restoreLine')}
                    </button>
                  </div>
                ))}
              </div>
            )}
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
            <button type="button" onClick={() => { sendResultToMain('send-to-main') }}
              disabled={isResultBusy || resultState === 'sent' || resultText.trim() === ''
                || activeReturnOperation?.action === 'steer-main'}>
              {t(resultState === 'error' && activeReturnOperation?.action === 'send-to-main'
                ? 'result.retrySend' : 'result.sendMain')}
            </button>
            {(isParentRunning || canRetrySteer) && (
              <>
                <button type="button" onClick={() => {
                  if (canRetrySteer) sendResultToMain('steer-main')
                  else setShouldConfirmSteer(true)
                }} disabled={isResultBusy || resultState === 'sent' || resultText.trim() === ''
                  || activeReturnOperation?.action === 'send-to-main'}>
                  {t(canRetrySteer ? 'result.retrySteer' : 'result.steerMain')}
                </button>
                {shouldConfirmSteer && activeReturnOperation === undefined && (
                  <div>
                    <p role="alert">{t('result.steerWarning')}</p>
                    <button type="button" onClick={() => { sendResultToMain('steer-main') }}
                      disabled={!isParentRunning || resultText.trim() === ''}>
                      {t('result.confirmSteer')}
                    </button>
                    <button type="button" onClick={() => { setShouldConfirmSteer(false) }}>
                      {t('result.cancelSteer')}
                    </button>
                  </div>
                )}
              </>
            )}
            {activeReturnOperation !== undefined && resultState === 'sent' && returnProgress !== 'withdrawn' && (
              <button type="button" onClick={startAnotherReturn}>{t('result.another')}</button>
            )}
            {activeReturnOperation === undefined && previousReturn !== undefined && (
              <details>
                <summary>{t('result.lastReturned')}</summary>
                <p>{previousReturn.text}</p>
              </details>
            )}
            {returnStatusKey !== undefined && (
              <p role={resultState === 'error' && returnProgress === undefined ? 'alert' : 'status'}>
                {t(returnStatusKey)}
              </p>
            )}
            {resultState === 'error' && returnProgress === undefined && <p role="alert">{t('result.failed')}</p>}
            {returnProgress === 'withdrawn' && returnOperation !== undefined && (
              <button type="button" onClick={() => {
                setResultText(returnOperation.text)
                sendOperation.current = undefined
                setResultState('idle')
                setDraftAddedKind(undefined)
              }}>{t('result.sendAgain')}</button>
            )}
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
            if (!shouldConfirmDelete) {
              setShouldConfirmDelete(true)
              return
            }
            if (sessionId !== undefined) {
              void runOperation(async () => {
                await deleteSideChat(sessionId)
                tab.actions.close()
              })
            }
          }}>{t(shouldConfirmDelete ? 'manager.confirmDelete' : 'manager.delete')}</button>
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
