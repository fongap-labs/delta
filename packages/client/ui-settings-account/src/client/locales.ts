/** Account copy in the supported application languages. */

export const en = {
  modelSignInRequired: 'This model needs an account sign-in. Sign in and try again.',
  sessionExpired: 'Your account sign-in expired. Please sign in again.',
  close: 'Close', retry: 'Sign in again',
  loginTitle: 'Sign in to DeepSeek',
  loginDescription: 'Sign in with your DeepSeek account to use its models. Your projects and files stay on this device.',
  browserTitle: 'Waiting for sign-in', browserPrompt: 'Browser did not open? ', copyLink: 'Copy sign-in link',
  copiedLink: 'Link copied', copyFailed: 'Could not copy link',
  browserDescription: 'Open the link in your browser to finish signing in.',
  timeoutTitle: 'Sign-in timed out', timeoutDescription: 'Please start sign-in again.', failureTitle: 'Could not sign in',
  settings: 'Settings', menu: 'Account menu', signIn: 'Sign in', signOut: 'Sign out',
  signOutUnknownDescription: 'Could not check running tasks. Signing out may interrupt tasks using this account. Sign out now?',
  signOutDescription: 'Signing out will not delete local data. You can sign in again later.',
  signOutRunningDescription: 'Tasks are running with this account. Signing out will interrupt them. Continue?',
  cancel: 'Cancel', waiting: 'Continue in your browser', failed: 'Could not complete the operation. Try again.',
  noResponse: 'Could not reach the sign-in service. Check your connection and try again.',
} as const

/** User-visible account copy keys shared by the supported locales. */
export type AccountKey = keyof typeof en

/** Simplified Chinese account copy matching the English dictionary. */
export const zh: Record<AccountKey, string> = {
  modelSignInRequired: '当前模型需要账号登录，请登录后重试。',
  sessionExpired: '账号登录已失效，请重新登录。',
  close: '关闭', retry: '重新登录',
  loginTitle: '登录 DeepSeek',
  loginDescription: '登录 DeepSeek 账号以使用其模型。项目和文件保存在本机。',
  browserTitle: '等待登录', browserPrompt: '浏览器没有自动打开？', copyLink: '复制登录链接',
  copiedLink: '链接已复制', copyFailed: '复制链接失败',
  browserDescription: '在浏览器中打开登录链接以完成登录。',
  timeoutTitle: '登录超时', timeoutDescription: '请重新发起登录。', failureTitle: '登录失败',
  settings: '设置', menu: '账号菜单', signIn: '登录', signOut: '退出登录',
  signOutUnknownDescription: '暂时无法确认任务状态。退出可能中断使用此账号的任务，仍要退出吗？',
  signOutDescription: '退出登录不会删除本机数据，你可以稍后重新登录。',
  signOutRunningDescription: '仍有任务正在使用此账号。退出登录会中断这些任务，是否继续？',
  cancel: '取消', waiting: '请在浏览器中继续', failed: '操作未完成，请重试。',
  noResponse: '无法连接登录服务，请检查网络后重试。',
}
