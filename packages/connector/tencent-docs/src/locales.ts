/** The Plugins page text that names Tencent Docs; the shared account copy comes from the account surfaces' dictionary. */
import type { McpAccountCopy } from '@deepseek-ai/dsh-mcp-account'

/** Every language the Web app ships. */
type ShippedText = Readonly<Record<'zh' | 'en'      , string>>

/** Tencent Docs' account text in every shipped language. */
export const COPY: McpAccountCopy<ShippedText> = {
  title: {
    zh: '腾讯文档账号',
    en: 'Tencent Docs account',
  },
  connect: {
    zh: '连接腾讯文档',
    en: 'Connect Tencent Docs',
  },
  activation: {
    title: {
      zh: '连接腾讯文档账号',
      en: 'Connect your Tencent Docs account',
    },
    body: {
      zh: '腾讯文档插件已开启。连接你的腾讯文档账号后，就可以在对话中使用它。',
      en: 'The Tencent Docs plugin is on. Connect your Tencent Docs account to use it in conversations.',
    },
  },
  detail: {
    disconnected: {
      zh: '连接腾讯文档账号后，可以在对话中读取和编辑你有权限的腾讯文档。',
      en: 'Connect your Tencent Docs account to read and edit the Tencent Docs you can access, right from a conversation.',
    },
    waitingBrowser: {
      zh: '已打开腾讯文档授权页面。在腾讯文档中确认后，回到这里查看结果。',
      en: 'The Tencent Docs authorization page is open. Confirm in Tencent Docs, then come back here to see the result.',
    },
    authorizing: {
      zh: '正在与腾讯文档完成授权。',
      en: 'Finishing authorization with Tencent Docs.',
    },
    connecting: {
      zh: '正在连接腾讯文档。',
      en: 'Connecting to Tencent Docs.',
    },
    connected: {
      zh: '可以在对话中直接请 Agent 使用腾讯文档。',
      en: 'Ask the agent to use Tencent Docs directly in a conversation.',
    },
    rejected: {
      zh: '腾讯文档不再接受当前授权，请重新连接。',
      en: 'Tencent Docs no longer accepts the current authorization. Connect again.',
    },
    scope: {
      zh: '当前授权缺少所需权限。重新连接时，请在腾讯文档中确认权限。',
      en: 'The current authorization lacks required permissions. Confirm them in Tencent Docs when you connect again.',
    },
  },
  signOut: {
    title: {
      zh: '退出腾讯文档登录？',
      en: 'Sign out of Tencent Docs?',
    },
    body: {
      zh: '将删除 Delta 保存的腾讯文档授权，之后对话中无法使用腾讯文档。',
      en: 'This deletes the Tencent Docs authorization Delta saved, so conversations can no longer use Tencent Docs.',
    },
  },
  notice: {
    connected: {
      zh: '腾讯文档已连接',
      en: 'Tencent Docs connected',
    },
    signedOut: {
      zh: '已退出腾讯文档登录',
      en: 'Signed out of Tencent Docs',
    },
  },
}
