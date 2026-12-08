import { useRef, useState } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TextInteractionSurface } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from './locale.ts'
import type { TextSelectionActionsInjected } from '../contract/slots.ts'
import { sideChatFailureCopy, sideChatFailureStage, sideChatRetrySessionId } from './failure.ts'
import type { SideChatFailureStage } from './failure.ts'
import css from './TextSelectionActions.module.css'

type TextSelectionActionsProps = PropsRuntime<'conversation.chat.text-interaction'>
  & PropsLocale<'chatSide'>
  & TextInteractionSurface
  & TextSelectionActionsInjected

/** Offers quote insertion and an independent side conversation for one selection. */
export function TextSelectionActions({
  inputActions, readText, dismiss, clearSelection, askInSideChat, sessionId, t,
}: TextSelectionActionsProps) {
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<'add' | SideChatFailureStage | null>(null)
  const operation = useRef<{ sourceSessionId: SessionId; selectedText: string; retrySessionId: SessionId }>()
  const addToConversation = (): void => {
    const text = readText()
    if (text === null) return
    setError(null)
    if (!inputActions.insertQuote(text)) {
      setError('add')
      return
    }
    clearSelection()
    dismiss()
  }
  const ask = async (): Promise<void> => {
    if (isBusy) return
    if (operation.current === undefined) {
      const selectedText = readText()
      if (selectedText === null) return
      operation.current = {
        sourceSessionId: sessionId,
        selectedText,
        retrySessionId: brandString<SessionId>(randomUUID()),
      }
    }
    const request = operation.current
    setIsBusy(true)
    setError(null)
    try {
      await askInSideChat(request.sourceSessionId, request.selectedText, request.retrySessionId)
      operation.current = undefined
      clearSelection()
      dismiss()
    } catch (failure: unknown) {
      operation.current = {
        ...request,
        retrySessionId: sideChatRetrySessionId(failure, request.retrySessionId),
      }
      setError(sideChatFailureStage(failure, 'session-create'))
    } finally {
      setIsBusy(false)
    }
  }

  return (
    <div>
      <div className={css.root} role="group" aria-label={t('selection.label')}>
        <button type="button" className={css.action} onClick={addToConversation} disabled={isBusy}>
          {t('selection.add')}
        </button>
        <button type="button" className={css.action} onClick={() => { void ask() }} disabled={isBusy}>
          {error !== null && error !== 'add' ? t('retry') : t('selection.ask')}
        </button>
      </div>
      {error !== null && <p className={css.error} role="alert">
        {t(error === 'add' ? 'selection.addFailed' : sideChatFailureCopy[error])}
      </p>}
    </div>
  )
}
