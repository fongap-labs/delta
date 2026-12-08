import { useRef, useState } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  SideChatAnchorRequest, SideChatContextMode, SideChatId,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TextInteractionSurface } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from './locale.ts'
import type { TextSelectionActionsInjected } from '../contract/slots.ts'
import { sideChatFailureCopy, sideChatFailureStage } from './failure.ts'
import type { SideChatFailureStage } from './failure.ts'
import css from './TextSelectionActions.module.css'

type TextSelectionActionsProps = PropsRuntime<'conversation.chat.text-interaction'>
  & PropsLocale<'chatSide'>
  & TextInteractionSurface
  & TextSelectionActionsInjected

/** Offers quote insertion and an independent side conversation for one selection. */
export function TextSelectionActions({
  inputActions, readText, readAnchor, dismiss, clearSelection, askInSideChat, sessionId, t,
}: TextSelectionActionsProps) {
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<'add' | SideChatFailureStage | null>(null)
  const [contextMode, setContextMode] = useState<SideChatContextMode>('related-discussion')
  const operation = useRef<{
    sourceSessionId: SessionId
    selectedText: string
    sideChatId: SideChatId
    sourceAnchor: SideChatAnchorRequest
    contextMode: SideChatContextMode
  }>()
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
      const sourceAnchor = readAnchor()
      const selectedText = readText()
      if (selectedText === null || sourceAnchor === null || sourceAnchor.selectedText !== selectedText) return
      operation.current = {
        sourceSessionId: sessionId,
        selectedText,
        sideChatId: brandString<SideChatId>(randomUUID()),
        sourceAnchor,
        contextMode,
      }
    }
    const request = operation.current
    setIsBusy(true)
    setError(null)
    try {
      await askInSideChat(
        request.sourceSessionId, request.selectedText, request.sideChatId, request.sourceAnchor, request.contextMode,
      )
      operation.current = undefined
      clearSelection()
      dismiss()
    } catch (error: unknown) {
      setError(sideChatFailureStage(error, 'session-create'))
    } finally {
      setIsBusy(false)
    }
  }

  return (
    <div>
      <div className={css.root} role="group" aria-label={t('selection.label')}>
        <label>
          <span>{t('context.label')}</span>
          <select
            value={contextMode}
            onChange={(event) => { setContextMode(event.currentTarget.value as SideChatContextMode) }}
            disabled={isBusy}
          >
            <option value="local-reference">{t('context.localReference')}</option>
            <option value="related-discussion">{t('context.relatedDiscussion')}</option>
            <option value="full-branch">{t('context.fullBranch')}</option>
            <option value="independent">{t('context.independent')}</option>
          </select>
        </label>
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
