/** Copy for the independent side-chat view and selection actions. */
import type { SideChatContextMode } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Locale namespace for the independent side-chat view. */
export const SIDE_CHAT_NS = 'chatSide'

/** Simplified Chinese copy for side-chat controls and prompts. */
export const zh = {
  'selection.label': '选中文本操作',
  'selection.add': '添加到对话',
  'selection.ask': '在侧聊中讨论',
  'selection.addFailed': '当前无法添加这段文本。',
  'title': '侧聊',
  'loading': '正在打开侧聊…',
  'retry': '重试',
  'context.label': '上下文范围',
  'context.localReference': '仅引用内容',
  'context.relatedDiscussion': '相关讨论',
  'context.fullBranch': '完整分支',
  'context.independent': '独立讨论',
  'manager.title': '关联侧聊',
  'manager.new': '新建侧聊',
  'manager.open': '打开侧聊',
  'manager.parent': '来源主会话',
  'manager.rename': '重命名',
  'manager.saveTitle': '保存标题',
  'manager.close': '关闭面板',
  'manager.running': '运行中',
  'manager.idle': '空闲',
  'manager.stop': '停止侧聊',
  'manager.promote': '提升为正式会话',
  'manager.promoted': '已提升为正式会话',
  'manager.delete': '删除侧聊',
  'manager.confirmDelete': '确认删除',
  'manager.deleteWhileRunning': '请先停止运行中的侧聊，再删除。',
  'launcher.open': '打开侧聊',
  'launcher.new': '新建侧聊',
  'source.title': '引用来源',
  'source.none': '此侧聊没有固定引用。',
  'source.jump': '跳转到原文',
  'source.expand': '展开引用',
  'source.collapse': '收起引用',
  'result.title': '回传结论',
  'result.placeholder': '编辑要回传的结论或摘要',
  'result.addDraft': '添加到主会话草稿',
  'result.draftAdded': '已添加到主会话草稿，尚未发送。',
  'result.advanced': '更多回传选项',
  'result.proposeRevision': '将修订提案加入草稿',
  'result.revisionDrafted': '修订提案已加入草稿，尚未应用。',
  'result.prepareEvidence': '将证据说明加入草稿',
  'result.evidenceDrafted': '证据说明已加入草稿，尚未关联计划。',
  'result.sendMain': '发送至主 Agent',
  'result.retrySend': '重试发送',
  'result.sending': '正在排队…',
  'result.sent': '已提交到主会话队列。',
  'result.failed': '回传失败。可使用相同内容重试。',
  'operation.failed': '操作失败，请重试。',
  'failure.sessionCreate': '无法创建侧聊会话。',
  'failure.sessionInitialize': '侧聊会话初始化失败。',
  'failure.draftInitialize': '无法准备引用文本。',
  'failure.panelRegistration': '无法在侧边栏打开侧聊。',
  'failure.panelMount': '侧聊面板加载失败。',
  'failure.modelConfig': '请先配置可用模型，然后重试。',
  'failure.messageSubmit': '消息提交失败。请检查输入后重试。',
  'failure.network': '网络连接失败。请检查连接后重试。',
  'failure.permission': '当前操作没有所需权限。',
} as const

/** English copy matching every key in the Simplified Chinese dictionary. */
export const en: Record<keyof typeof zh, string> = {
  'selection.label': 'Selected text actions',
  'selection.add': 'Add to conversation',
  'selection.ask': 'Discuss in side chat',
  'selection.addFailed': 'This text cannot be added right now.',
  'title': 'Side chat',
  'loading': 'Opening side chat…',
  'retry': 'Retry',
  'context.label': 'Context scope',
  'context.localReference': 'Local reference',
  'context.relatedDiscussion': 'Related discussion',
  'context.fullBranch': 'Full branch',
  'context.independent': 'Independent',
  'manager.title': 'Related side chats',
  'manager.new': 'New side chat',
  'manager.open': 'Open side chat',
  'manager.parent': 'Source main session',
  'manager.rename': 'Rename',
  'manager.saveTitle': 'Save title',
  'manager.close': 'Close panel',
  'manager.running': 'Running',
  'manager.idle': 'Idle',
  'manager.stop': 'Stop side chat',
  'manager.promote': 'Promote to session',
  'manager.promoted': 'Promoted to session',
  'manager.delete': 'Delete side chat',
  'manager.confirmDelete': 'Confirm delete',
  'manager.deleteWhileRunning': 'Stop the side chat before deleting it.',
  'launcher.open': 'Open side chats',
  'launcher.new': 'New side chat',
  'source.title': 'Source quote',
  'source.none': 'This side chat has no pinned quote.',
  'source.jump': 'Jump to source',
  'source.expand': 'Expand quote',
  'source.collapse': 'Collapse quote',
  'result.title': 'Return a result',
  'result.placeholder': 'Edit the conclusion or summary to return',
  'result.addDraft': 'Add to main draft',
  'result.draftAdded': 'Added to the main draft. It has not been sent.',
  'result.advanced': 'More return options',
  'result.proposeRevision': 'Add revision proposal to draft',
  'result.revisionDrafted': 'Revision proposal added to the draft. It has not been applied.',
  'result.prepareEvidence': 'Add evidence note to draft',
  'result.evidenceDrafted': 'Evidence note added to the draft. It is not linked to a plan.',
  'result.sendMain': 'Send to main Agent',
  'result.retrySend': 'Retry send',
  'result.sending': 'Queueing…',
  'result.sent': 'Submitted to the main Session queue.',
  'result.failed': 'The result could not be returned. Retry with the same content.',
  'operation.failed': 'The operation failed. Try again.',
  'failure.sessionCreate': 'Could not create the side-chat session.',
  'failure.sessionInitialize': 'The side-chat session could not be initialized.',
  'failure.draftInitialize': 'Could not prepare the quoted text.',
  'failure.panelRegistration': 'Could not open side chat in the sidebar.',
  'failure.panelMount': 'The side-chat panel could not be loaded.',
  'failure.modelConfig': 'Configure an available model, then try again.',
  'failure.messageSubmit': 'Message submission failed. Review the input and try again.',
  'failure.network': 'The network connection failed. Check the connection and try again.',
  'failure.permission': 'You do not have permission to complete this action.',
}

/** User-visible copy keys owned by the side-chat locale namespace. */
export type SideChatKey = keyof typeof zh
export const sideChatContextModeOptions = [
  { mode: 'local-reference', translationKey: 'context.localReference' },
  { mode: 'related-discussion', translationKey: 'context.relatedDiscussion' },
  { mode: 'full-branch', translationKey: 'context.fullBranch' },
  { mode: 'independent', translationKey: 'context.independent' },
] as const satisfies readonly {
  readonly mode: SideChatContextMode
  readonly translationKey: SideChatKey
}[]

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    chatSide: SideChatKey
  }
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    'side-chat': { readonly sessionId: SessionId }
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    uiChatSideChat: unknown
  }
}
