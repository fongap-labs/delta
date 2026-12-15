/** The Plugins page text that names Linear; the shared account copy comes from the account surfaces' dictionary. */
import type { McpAccountCopy } from '@deepseek-ai/dsh-mcp-account'

/** Every language the Web app ships. */
type ShippedText = Readonly<Record<'zh' | 'en'      , string>>

/** Linear's account text in every shipped language. */
export const COPY: McpAccountCopy<ShippedText> = {
  title: {
    zh: 'Linear 账号',
    en: 'Linear account',
  },
  connect: {
    zh: '连接 Linear',
    en: 'Connect Linear',
  },
  activation: {
    title: {
      zh: '连接 Linear 账号',
      en: 'Connect your Linear account',
    },
    body: {
      zh: 'Linear 插件已开启。连接你的 Linear 账号后，就可以在对话中使用它。',
      en: 'The Linear plugin is on. Connect your Linear account to use it in conversations.',
    },
  },
  detail: {
    disconnected: {
      zh: '连接 Linear 账号后，可以在对话中查找、创建和更新议题、项目与评论。',
      en: 'Connect your Linear account to find, create, and update issues, projects, and comments right from a conversation.',
    },
    waitingBrowser: {
      zh: '已打开 Linear 授权页面。在 Linear 中确认后，回到这里查看结果。',
      en: 'The Linear authorization page is open. Confirm in Linear, then come back here to see the result.',
    },
    authorizing: {
      zh: '正在与 Linear 完成授权。',
      en: 'Finishing authorization with Linear.',
    },
    connecting: {
      zh: '正在连接 Linear。',
      en: 'Connecting to Linear.',
    },
    connected: {
      zh: '可以在对话中直接请 Agent 使用 Linear。',
      en: 'Ask the agent to use Linear directly in a conversation.',
    },
    rejected: {
      zh: 'Linear 不再接受当前授权，请重新连接。',
      en: 'Linear no longer accepts the current authorization. Connect again.',
    },
    scope: {
      zh: '当前授权缺少所需权限。重新连接时，请在 Linear 中确认权限。',
      en: 'The current authorization lacks required permissions. Confirm them in Linear when you connect again.',
    },
  },
  signOut: {
    title: {
      zh: '退出 Linear 登录？',
      en: 'Sign out of Linear?',
    },
    body: {
      zh: '将删除 Delta 保存的 Linear 授权，之后对话中无法使用 Linear。如需在 Linear 一侧撤销连接，请到 Linear 的设置中处理。',
      en: 'This deletes the Linear authorization Delta saved, so conversations can no longer use Linear. To revoke the connection on Linear\'s side, use Linear\'s settings.',
    },
  },
  notice: {
    connected: {
      zh: 'Linear 已连接',
      en: 'Linear connected',
    },
    signedOut: {
      zh: '已退出 Linear 登录',
      en: 'Signed out of Linear',
    },
  },
}
