import { Component, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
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
}

type SideChatBodyProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<'chatSide'>
  & InjectFace<SideChatInjected>
  & PropsRenderSlots<'sidebar.chat.conversation'>

type TranslateSideChat = (key: SideChatKey) => string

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
  useTabInfo, connectSideChat, focusSideChatInput, SessionProvider, renderSlot, t,
}: SideChatBodyProps) {
  const { tab } = useTabInfo()
  const params = tab.navigation.params
  const sessionId = params !== undefined && 'sessionId' in params ? params.sessionId : undefined
  const [reference, setReference] = useState<SessionReference>()
  const [failure, setFailure] = useState<SideChatFailureStage>()
  const [connectAttempt, setConnectAttempt] = useState(0)
  const [mountAttempt, setMountAttempt] = useState(0)

  useEffect(() => {
    if (sessionId === undefined) {
      setReference(undefined)
      setFailure('panel-mount')
      return
    }
    const controller = new AbortController()
    let attached: SideChatConnection | undefined
    setReference(undefined)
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
    if (reference !== undefined && sessionId !== undefined) focusSideChatInput(sessionId)
  }, [reference, sessionId, focusSideChatInput])

  const retry = (): void => {
    setFailure(undefined)
    setReference(undefined)
    setConnectAttempt(value => value + 1)
    setMountAttempt(value => value + 1)
  }

  if (failure !== undefined) return <FailureMessage stage={failure} t={t} retry={retry} />
  if (reference === undefined) return <p role="status">{t('loading')}</p>

  return (
    <SideChatMountBoundary key={mountAttempt} t={t} retry={retry}>
      <SessionProvider session={reference}>
        {renderSlot('sidebar.chat.conversation', {})}
      </SessionProvider>
    </SideChatMountBoundary>
  )
}
