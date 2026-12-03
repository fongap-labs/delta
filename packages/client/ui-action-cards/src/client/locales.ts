/** English card frame, fallback and settings copy. */
export const en = {
  expandBrief: 'Show more', collapseBrief: 'Show less',
  dismiss: 'Not now', dismissed: 'Dismissed',
  unavailable: 'This action is unavailable. Check the plugin in Plugins.',
  transport: 'Could not confirm the result. Reconnect and check the card before retrying.',
  'settings.title': 'Personalized recommendations',
  'settings.description': 'Shows recommendation cards below the answer for what you want from Delta',
  'settings.details': 'When you want a page or small tool you can keep, it proposes a new personalized page, built in the background after you click Create; when you ask how to do something in this app or say a capability is missing, it recommends the built-in plugin that provides it, turned on when you click Enable.',
  'settings.detailsLabel': 'About personalized recommendations',
  'settings.error': 'Could not save. Please try again.',
}

/** Keys shared by every dictionary. */
export type ActionCardKey = keyof typeof en

/** Chinese card frame, fallback and settings copy. */
export const zh: Record<ActionCardKey, string> = {
  expandBrief: '展开', collapseBrief: '收起',
  dismiss: '暂不需要', dismissed: '已忽略',
  unavailable: '暂时无法执行，请到插件页面查看',
  transport: '暂时无法确认结果，请重新连接并查看卡片状态后再重试',
  'settings.title': '个性化推荐',
  'settings.description': '针对你对 Delta 的个性化需求，在回答下方展示推荐卡片',
  'settings.details': '想要能长期使用的页面或小工具时，提议新增个性化页面，点击创建后在后台生成；问到本应用怎么做某件事或缺少某项能力时，推荐对应的内置插件，点击启用后开启。',
  'settings.detailsLabel': '个性化推荐说明',
  'settings.error': '保存失败，请重试',
}
