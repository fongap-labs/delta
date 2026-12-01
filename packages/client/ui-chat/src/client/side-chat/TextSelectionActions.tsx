import { useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TextInteractionSurface } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from './locale.ts'
import type { TextSelectionActionsInjected } from '../contract/slots.ts'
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
  const [error, setError] = useState<'add' | 'side' | null>(null)
  const addToConversation = (): void => {
    const text = readText()
    if (text === null) return
    if (!inputActions.insertQuote(text)) {
      setError('add')
      return
    }
    clearSelection()
    dismiss()
  }
  const ask = async (): Promise<void> => {
    const text = readText()
    if (text === null || isBusy) return
    setIsBusy(true)
    setError(null)
    try {
      await askInSideChat(sessionId, text)
      clearSelection()
      dismiss()
    } catch {
      setError('side')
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
          {t('selection.ask')}
        </button>
      </div>
      {error !== null && <p className={css.error} role="alert">
        {t(error === 'add' ? 'selection.addFailed' : 'selection.failed')}
      </p>}
    </div>
  )
}
