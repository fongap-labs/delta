import type { SessionListState, SideChatContextMode } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  InjectFace, PropsLocale, SnapshotSelectorHook,
} from '@deepseek-ai/dsh-client-ui-slots'

interface SideChatLauncherInjected {
  readonly useSessions: SnapshotSelectorHook<SessionListState>
  readonly openSideChat: (sessionId: SessionId) => void
  readonly createSideChat: (parentSessionId: SessionId, contextMode: SideChatContextMode) => Promise<void>
}

type SideChatLauncherProps = { readonly sessionId: SessionId }
  & InjectFace<SideChatLauncherInjected>
  & PropsLocale<'chatSide'>

/** Keep related Side Chats reachable from the parent conversation after a panel closes. */
export function SideChatLauncher({ sessionId, useSessions, openSideChat, createSideChat, t }: SideChatLauncherProps) {
  const parentSessionId = useSessions(state =>
    state.byId[sessionId]?.projectionValues?.sideChatSummary?.parentSessionId ?? sessionId)
  const related = useSessions(state => Object.values(state.byId)
    .filter(summary => summary.projectionValues?.sideChatSummary?.parentSessionId === parentSessionId)
    .sort((left, right) => right.updatedAt - left.updatedAt))
  const recent = related[0]

  return (
    <>
      {recent !== undefined && (
        <Button size="sm" onClick={() => { openSideChat(recent.id) }}>
          {t('launcher.open')} ({related.length})
        </Button>
      )}
      <Button size="sm" onClick={() => { void createSideChat(parentSessionId, 'related-discussion') }}>
        {t('launcher.new')}
      </Button>
    </>
  )
}
