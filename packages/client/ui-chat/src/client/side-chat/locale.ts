/** Copy for the independent side-chat view and selection actions. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Locale namespace for the independent side-chat view. */
export const SIDE_CHAT_NS = 'chatSide'

/** Simplified Chinese copy for side-chat controls and prompts. */
export const zh = {
  'selection.label': '选中文本操作',
  'selection.add': '添加到对话',
  'selection.ask': '在侧聊中讨论',
  'selection.failed': '无法打开侧聊，请重试。',
  'selection.addFailed': '当前无法添加这段文本。',
  'prompt.selection': '请解释下面选中的内容，并使用原文语言回答：',
  'title': '侧聊',
  'loading': '正在打开侧聊…',
  'loadFailed': '无法打开侧聊。',
} as const

/** English copy matching every key in the Simplified Chinese dictionary. */
export const en: Record<keyof typeof zh, string> = {
  'selection.label': 'Selected text actions',
  'selection.add': 'Add to conversation',
  'selection.ask': 'Discuss in side chat',
  'selection.failed': 'Could not open side chat. Try again.',
  'selection.addFailed': 'This text cannot be added right now.',
  'prompt.selection': 'Explain the selected passage in the language it uses:',
  'title': 'Side chat',
  'loading': 'Opening side chat…',
  'loadFailed': 'Could not open this side chat.',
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
