/** The Plugins page text that names Notion; the shared account copy comes from the account surfaces' dictionary. */
import type { McpAccountCopy } from '@deepseek-ai/dsh-mcp-account'

/** Every language the Web app ships. */
type ShippedText = Readonly<Record<'zh' | 'en'      , string>>

/** Notion's account text in every shipped language. */
export const COPY: McpAccountCopy<ShippedText> = {
  title: {
    zh: 'Notion 账号',
    en: 'Notion account',
  },
  connect: {
    zh: '连接 Notion',
    en: 'Connect Notion',
  },
  activation: {
    title: {
      zh: '连接 Notion 账号',
      en: 'Connect your Notion account',
    },
    body: {
      zh: 'Notion 插件已开启。连接你的 Notion 账号后，就可以在对话中使用它。',
      en: 'The Notion plugin is on. Connect your Notion account to use it in conversations.',
    },
  },
  detail: {
    disconnected: {
      zh: '连接 Notion 账号后，可以在对话中搜索、读取和编辑你授权的页面与数据库。',
      en: 'Connect your Notion account to search, read, and edit the pages and databases you authorize, right from a conversation.',
    },
    waitingBrowser: {
      zh: '已打开 Notion 授权页面。在 Notion 中确认后，回到这里查看结果。',
      en: 'The Notion authorization page is open. Confirm in Notion, then come back here to see the result.',
    },
    authorizing: {
      zh: '正在与 Notion 完成授权。',
      en: 'Finishing authorization with Notion.',
    },
    connecting: {
      zh: '正在连接 Notion。',
      en: 'Connecting to Notion.',
    },
    connected: {
      zh: '可以在对话中直接请 Agent 使用 Notion。',
      en: 'Ask the agent to use Notion directly in a conversation.',
    },
    rejected: {
      zh: 'Notion 不再接受当前授权，请重新连接。',
      en: 'Notion no longer accepts the current authorization. Connect again.',
    },
    scope: {
      zh: '当前授权缺少所需权限。重新连接时，请在 Notion 中确认权限。',
      en: 'The current authorization lacks required permissions. Confirm them in Notion when you connect again.',
    },
  },
  signOut: {
    title: {
      zh: '退出 Notion 登录？',
      en: 'Sign out of Notion?',
    },
    body: {
      zh: '将删除 Delta 保存的 Notion 授权，之后对话中无法使用 Notion。如需在 Notion 一侧撤销连接，请到 Notion 的设置中处理。',
      en: 'This deletes the Notion authorization Delta saved, so conversations can no longer use Notion. To revoke the connection on Notion\'s side, use Notion\'s settings.',
    },
  },
  notice: {
    connected: {
      zh: 'Notion 已连接',
      en: 'Notion connected',
    },
    signedOut: {
      zh: '已退出 Notion 登录',
      en: 'Signed out of Notion',
    },
  },
}
