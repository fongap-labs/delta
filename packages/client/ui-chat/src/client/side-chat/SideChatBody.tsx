import { useEffect, useState } from 'react'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from './locale.ts'

interface SideChatConnection {
  readonly reference: SessionReference
  release(): void
}

interface SideChatInjected {
  readonly connectSideChat: (sessionId: SessionId, signal: AbortSignal) => Promise<SideChatConnection>
}

type SideChatBodyProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<'chatSide'>
  & InjectFace<SideChatInjected>
  & PropsRenderSlots<'sidebar.chat.conversation'>

type SideChatConversationProps = PropsRuntime<'sidebar.chat.conversation'> & PropsRenderFactories

/** Keep the embedded side chat on the shared Chat view and its session-owned model selector. */
export function SideChatConversation({
  sessionId, useSession, useConversation, useSessions, renderFactorySlot, openWorkspace,
}: SideChatConversationProps) {
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const active = conversation.activeTargets.size > 0
    || (!session.blank && !session.awaitingFirstTurn)
    || session.running
  const shellPhase = active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
  const summaryBlank = useSessions(state => state.byId[sessionId]?.blank)
  const settling = shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true
  const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'

  return renderFactorySlot('conversation.content', {
    variant: 'embedded', phase, hero, onWorkspaceSelected: openWorkspace,
  }, { slots: { views: FixedChatConversationView } })
}

function FixedChatConversationView(props: ConversationViewsProps) {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/** Retain the independent side Session and render it with Delta's regular conversation UI. */
export function SideChatBody({
  useTabInfo, connectSideChat, SessionProvider, renderSlot, t,
}: SideChatBodyProps) {
  const { tab } = useTabInfo()
  const params = tab.navigation.params
  const sessionId = params !== undefined && 'sessionId' in params ? params.sessionId : undefined
  const [reference, setReference] = useState<SessionReference>()
  const [hasLoadFailed, setHasLoadFailed] = useState(false)

  useEffect(() => {
    if (sessionId === undefined) {
      setReference(undefined)
      setHasLoadFailed(true)
      return
    }
    const controller = new AbortController()
    let attached: SideChatConnection | undefined
    setReference(undefined)
    setHasLoadFailed(false)
    connectSideChat(sessionId, controller.signal).then((value) => {
      if (controller.signal.aborted) value.release()
      else {
        attached = value
        setReference(value.reference)
      }
    }).catch(() => {
      if (!controller.signal.aborted) setHasLoadFailed(true)
    })
    return () => {
      controller.abort()
      attached?.release()
    }
  }, [sessionId, connectSideChat])

  if (hasLoadFailed) return <p role="alert">{t('loadFailed')}</p>
  if (reference === undefined) return <p role="status">{t('loading')}</p>

  return (
    <SessionProvider session={reference}>
      {renderSlot('sidebar.chat.conversation', {})}
    </SessionProvider>
  )
}
