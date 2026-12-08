/** Copy for the independent side-chat view and selection actions. */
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
