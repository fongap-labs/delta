/** The Tencent Meeting text the Plugins page shows; the browser resolves it in its active language. */

/** Chinese dictionary and key source. */
export const zh = {
  'section.title': '腾讯会议账号',
  'status.checking': '正在检查连接',
  'status.disconnected': '未连接',
  'status.unavailable': '暂时无法确认登录状态',
  'status.connected': '已连接',
  'step.authorizing': '等待在腾讯会议页面授权',
  'step.connecting': '正在连接',
  'step.signing-out': '正在退出登录',
  'detail.disconnected': '登录腾讯会议账号后，就可以在对话中使用会议、录制、纪要和会议报告等功能。',
  'detail.unavailable': '已保留现有登录，可以稍后重试。',
  'detail.connected': '已登录为 {name}。可以在对话中直接请 Agent 使用腾讯会议。',
  'detail.authorizing': '在打开的腾讯会议页面中确认授权，完成后回到这里查看结果。页面没有打开时，点击“打开腾讯会议页面”。',
  'skills.downloading': '正在从 GitHub 下载腾讯会议技能，下载完成后即可在对话中使用。',
  'skills.failed': '腾讯会议技能没能下载，Agent 暂时用不了腾讯会议的子指南。请确认这台电脑能访问 GitHub，然后重试。',
  hint: '腾讯会议账号与这台电脑终端里的 tmeet 共用；关闭插件不会退出登录。',
  failed: '操作未完成，请重试',
  'action.connect': '连接腾讯会议',
  'action.open': '打开腾讯会议页面',
  'action.cancel': '取消',
  'action.signOut': '退出登录',
  'action.retry': '重试',
  'badge.connected': '已连接',
  'badge.disconnected': '未连接',
  'badge.connecting': '连接中',
  'badge.unavailable': '待确认',
  'signOut.title': '退出腾讯会议登录？',
  'signOut.body': '将退出 tmeet 的登录，这台电脑终端里的 tmeet 也会一起退出。',
  'activation.title': '连接腾讯会议账号',
  'activation.body': '腾讯会议插件已开启。连接你的腾讯会议账号后，就可以在对话中使用它。',
  'notice.connected': '腾讯会议已连接',
  'notice.signed-out': '已退出腾讯会议登录',
}

/** Every key of the Tencent Meeting text. */
export type TencentMeetingTextKey = keyof typeof zh

/** English dictionary. */
export const en: Record<TencentMeetingTextKey, string> = {
  'section.title': 'Tencent Meeting account',
  'status.checking': 'Checking connection',
  'status.disconnected': 'Not connected',
  'status.unavailable': 'Cannot confirm sign-in right now',
  'status.connected': 'Connected',
  'step.authorizing': 'Waiting for authorization on the Tencent Meeting page',
  'step.connecting': 'Connecting',
  'step.signing-out': 'Signing out',
  'detail.disconnected': 'Sign in to Tencent Meeting to use meetings, recordings, minutes, meeting reports, and other features in conversations.',
  'detail.unavailable': 'The existing sign-in is kept. Try again later.',
  'detail.connected': 'Signed in as {name}. Ask the agent to use Tencent Meeting directly in a conversation.',
  'detail.authorizing': 'Confirm the authorization on the Tencent Meeting page that opened, then come back here to see the result. If the page did not open, select Open Tencent Meeting page.',
  'skills.downloading': 'Downloading the Tencent Meeting skill from GitHub. It becomes available in conversations when the download finishes.',
  'skills.failed': 'The Tencent Meeting skill could not be downloaded, so the agent cannot use the Tencent Meeting guide yet. Check that this computer can reach GitHub, then retry.',
  hint: 'The Tencent Meeting account is shared with tmeet in this computer\'s terminal. Turning the plugin off does not sign it out.',
  failed: 'The action did not finish. Try again.',
  'action.connect': 'Connect Tencent Meeting',
  'action.open': 'Open Tencent Meeting page',
  'action.cancel': 'Cancel',
  'action.signOut': 'Sign out',
  'action.retry': 'Retry',
  'badge.connected': 'Connected',
  'badge.disconnected': 'Not connected',
  'badge.connecting': 'Connecting',
  'badge.unavailable': 'Unconfirmed',
  'signOut.title': 'Sign out of Tencent Meeting?',
  'signOut.body': 'This signs out tmeet, including tmeet in this computer\'s terminal.',
  'activation.title': 'Connect your Tencent Meeting account',
  'activation.body': 'The Tencent Meeting plugin is on. Connect your Tencent Meeting account to use it in conversations.',
  'notice.connected': 'Tencent Meeting connected',
  'notice.signed-out': 'Signed out of Tencent Meeting',
}

/** The dictionary of every shipped language. */
export const dictionaries = { zh, en, }
