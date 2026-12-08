/** `sessionPanel` namespace dictionaries. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'sessionPanel'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'panel.name': '会话面板',
  'toggle.show': '显示会话面板',
  'toggle.hide': '隐藏会话面板',
  'toggle.unavailable': '切换到「对话」视图后可显示会话面板',
  'section.environment': '环境',
  'project.label': '工作目录',
  'project.actions': '工作目录操作',
} as const

/** Every key of the `sessionPanel` namespace. */
export type SessionPanelKey = keyof typeof zh

/** English dictionary, key-identical to the Chinese source of truth. */
export const en: Record<SessionPanelKey, string> = {
  'panel.name': 'Session panel',
  'toggle.show': 'Show session panel',
  'toggle.hide': 'Hide session panel',
  'toggle.unavailable': 'Switch to the Chat view to show the session panel',
  'section.environment': 'Environment',
  'project.label': 'Working folder',
  'project.actions': 'Working folder actions',
}
