import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConversationViewsProps, SidebarChatConversationInjected } from '../contract/slots.ts'

/** Factory rendering capability and navigation supplied by the embedded Conversation host. */
export type EmbeddedConversationPanelProps = PropsRenderFactories & Pick<SidebarChatConversationInjected, 'openWorkspace'>

/** Keep every embedded Conversation on the ordinary Chat view. */
export function FixedChatConversationView(props: ConversationViewsProps) {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/** Render the shared Conversation body for one explicitly provided Session. */
export function EmbeddedConversationPanel({
  renderFactorySlot, openWorkspace,
}: EmbeddedConversationPanelProps) {
  return renderFactorySlot('conversation.content', {
    variant: 'embedded', onWorkspaceSelected: openWorkspace,
  }, { slots: { views: FixedChatConversationView } })
}
