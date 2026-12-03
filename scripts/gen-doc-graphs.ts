/**
 * Generate the relationship layer above the module, Cordis, and tool catalogs.
 * Enumerable facts come from source; hybrid graphs add manifests for policy the
 * source cannot infer, while curated graphs explain flow and ownership.
 * `--check` verifies the generated set.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { projectCordisCatalog } from '@deepseek-ai/dsh-typert-generator'
import { CORDIS_CATALOG_POLICY } from './gen-cordis-catalog.ts'
import type { EventEntry, ServiceEntry } from '@deepseek-ai/dsh-typert-generator'
import {
  collectPackageGraph,
  escapeMermaidLabel as escLabel,
  graphNodeId as nodeId,
  type PackageGraphNode,
} from './package-graph.ts'
import { generatedRegions, renderGeneratedRegion, spliceGeneratedRegion } from './generated-markdown-regions.ts'
import { TypeScriptProject } from './ts-project.ts'

const root = resolve(import.meta.dirname, '..')
type Pkg = PackageGraphNode

interface GraphDoc {
  rel: string
  content: string
}

interface ServiceRole {
  key: string
  pkg: string
  mode: 'core' | 'seam' | 'bundle' | 'service'
  implementations?: string[]
  consumers?: string[]
  companions?: string[]
  note: string
}

interface ExamplePlugin {
  id: string
  name: string
}

interface EventRelation {
  dispatchers: Map<string, Set<string>>
  listeners: Set<string>
}

/** One scanned package source file and its owning package short name. */
export interface PackageSource {
  /** Repository-relative path. */
  rel: string
  /** Package short name from the `packages/<group>/<pkg>/src` path. */
  pkg: string
  /** The bound program source file. */
  sourceFile: ts.SourceFile
}

type EventReceiverKind = 'context' | 'agent-dispatch' | 'events-service'

const GROUP_ORDER = [
  'util',
  'attachment',
  'document',
  'llm',
  'core',
  'typert',
  'goal',
  'experimental',
  'process',
  'bash',
  'pty',
  'sandbox',
  'ssh',
  'fs',
  'skill',
  'compact',
  'subagent',
  'tasks',
  'workflow',
  'web',
  'webhook',
  'spill',
  'todo',
  'plan',
  'cordis',
  'hooks',
  'session-persistence',
  'session-query',
  'session-title',
  'telemetry',
  'storage',
  'workspace',
  'support',
  'acp',
  'ui',
]

const SERVICE_ROLES: ServiceRole[] = [
  {
    key: 'remoteConnection',
    pkg: 'client-remote-connection',
    mode: 'service',
    note: '管理二维码邀请、获批的配对申请、Remote 浏览器凭据和匿名登录文档；Client 提供审批控件及独立的 Token 链接入口。',
  },
  {
    key: 'actionCards',
    pkg: 'action-cards',
    mode: 'service',
    consumers: ['creation-recommendations', 'client-ui-action-cards'],
    note: '负责卡片状态、用户操作和状态通知；各卡片种类注册自己的动作和处理器。',
  },
  {
    key: 'pluginRecommendations',
    pkg: 'plugin-recommendations',
    mode: 'service',
    consumers: ['client-ui-plugin-recommendations'],
    note: '读取官方插件卡片的当前目录文本，并在用户点击后通过配置插件管理器启用该插件。',
  },
  {
    key: 'headlessStartup',
    pkg: 'headless',
    mode: 'core',
    consumers: ['headless'],
    note: '将解析后的任务和运行选项提供给无界面运行器及其 sandbox-policy 配置。',
  },
  {
    key: 'hmr',
    pkg: 'hmr',
    mode: 'core',
    consumers: ['app-boot'],
    note: '负责模块和精确配置监听；应用修改共用其队列，自动重载等待应用文件锁。',
  },
  {
    key: 'pluginRegistryProbe',
    pkg: 'client-ui-plugin-manager',
    mode: 'core',
    consumers: ['client-ui-plugin-manager'],
    note: '在 Host 上并发比较公共安装源响应；初始安装源推荐由 Client 负责。',
  },
  {
    key: 'pluginManager',
    pkg: 'plugin-manager',
    mode: 'core',
    consumers: ['plugin-manager'],
    note: '与 CLI 共享 profile 包操作，并向 Web 和 Agent 调用方分别报告持久状态与运行状态。',
  },
  {
    key: 'connectorAccounts',
    pkg: 'client-ui-connector-account',
    mode: 'service',
    note: '保存 CLI 应用插件和 MCP 连接器注册的账号，并通过一个 Remote 把 Host 算好的展示内容提供给插件页；授权页和提示只出现在发起操作的浏览器中。',
  },
  {
    key: 'cliAccounts',
    pkg: 'cli-account',
    mode: 'service',
    note: '保存每个 CLI 应用插件注册的内容：把 CLI 的绝对路径加入必需的运行时上下文，通过有时限的命令让插件的账号操作一次只执行一个，并在 `ctx.connectorAccounts` 这个注册表已加载时把账号注册进去。',
  },
  {
    key: 'pluginMarket',
    pkg: 'plugin-market',
    mode: 'core',
    consumers: ['client-ui-plugin-market', 'plugin-market'],
    note: '获取并校验用户配置的索引源；安装通过插件管理器完成。',
  },
  {
    key: 'profileContext',
    pkg: 'app-boot',
    mode: 'core',
    consumers: ['plugin-manager'],
    note: 'dsh launcher 提供纯数据形式的 profile 位置与组合输入；重载调度由 dsh-hmr 负责。',
  },
  {
    key: 'connection',
    pkg: 'client-connection',
    mode: 'core',
    consumers: ['api-gateway', 'host-frontend-static'],
    note: '执行来源策略与共享 HTTP 请求分发；凭据验证归 ConnectionAuthentication，API 适配器注册端点和流。',
  },
  {
    key: 'connection.authentication',
    pkg: 'client-connection',
    mode: 'seam',
    implementations: ['host-authentication-token', 'host-authentication-desktop'],
    consumers: ['client-connection'],
    note: '按注册顺序尝试作用域拥有的凭据验证器，返回首个存活 Peer；传输来源策略和业务授权仍归各自消费者。',
  },
  {
    key: 'workingDirectory',
    pkg: 'working-directory',
    mode: 'seam',
    implementations: ['working-directory'],
    consumers: ['tool-fs', 'tool-bash', 'tool-pwsh', 'subagent', 'sdk-jsonrpc-server', 'sandbox-policy', 'api-workspace-files', 'api-terminal-controller', 'workspace-changes', 'file-reference-local', 'tool-skill', 'agent-instructions', 'tool-lsp'],
    note: '一个 Session 投影维护当前执行目录，只有 Host 操作能移动它。文件系统验证变更，用户上下文报告变更。模型工具基于当前目录解析路径，沙箱边界、文件视图和文件发现也随目录更新。原始元数据保持不变。',
  },
  {
    key: 'mcpResources',
    pkg: 'mcp-resources',
    mode: 'seam',
    implementations: ['mcp-client'],
    consumers: ['mcp-resources'],
    note: '连接所有者提供的操作在调用 agent 的作用域内服务于共享资源工具。',
  },
  {
    key: 'browserUse',
    pkg: 'browser-use',
    mode: 'seam',
    implementations: ['experimental-browser-use-playwright-mcp', 'experimental-browser-use-chrome-devtools-mcp', 'experimental-browser-use-stagehand-native'],
    consumers: ['experimental-browser-use-playwright-mcp', 'experimental-browser-use-chrome-devtools-mcp', 'experimental-browser-use-stagehand-native'],
    note: '每个服务实例注册一个提供方拥有的名称。提供方按实时 Session 拥有自己的工具与浏览器资源；共享服务不提供浏览器操作 API。',
  },
  {
    key: 'computerUse',
    pkg: 'computer-use',
    mode: 'seam',
    implementations: ['experimental-computer-use-cua-driver-mcp', 'experimental-computer-use-cua-driver-native'],
    consumers: ['experimental-computer-use-cua-driver-mcp', 'experimental-computer-use-cua-driver-native'],
    note: '每个服务实例只注册一个提供方自定的名称。各提供方也拥有自己的模型工具；服务不提供通用操作 API、运行时选择或 Session 流程锁。',
  },
  {
    key: 'officeKit', pkg: 'office-kit',
    mode: 'core', consumers: ['client-ui-sidebar-documentpreview', 'tool-office'],
    note: '已授权的 Office 字节在宿主上使用已声明的原生目标引擎渲染为 PDF 或图片、转换或重算；未声明原生目标时使用 Node WASM。',
  },
  {
    key: 'attachments',
    pkg: 'attachment',
    mode: 'seam',
    implementations: ['attachment-local'],
    consumers: ['api-session-controller', 'tool-fs', 'llm-pi-ai', 'llm-deepseek'],
    note: '宿主会在会话事件之前提交已接受的图片；提供方适配器将已授权的持久引用解析为提供方原生内容。',
  },
  {
    key: 'fileUploads',
    pkg: 'client-file-upload',
    mode: 'core',
    consumers: ['api-session-controller'],
    note: '负责流式接收、持久存储和暂存回执生命周期；Session Controller 将回执绑定到已接受的提交。',
  },
  {
    key: 'llm',
    pkg: 'llm',
    mode: 'seam',
    implementations: ['llm-deepseek', 'llm-pi-ai', 'llm-replay'],
    consumers: ['agent-loop', 'compaction-basic'],
    note: '适配器注册提供方实现；agent loop（智能体循环）与压缩功能调用提供方无关的流服务。',
  },
  {
    key: 'deepseekLlmApiExtensions',
    pkg: 'deepseek-llm-api-extensions',
    mode: 'seam',
    implementations: ['session-log-deepseek', 'plugin-package-inventory-deepseek'],
    consumers: ['llm-deepseek'],
    note: '插件准备彼此独立的顶层字段；官方适配器会合并这些字段，并在 HTTP 接受后提交其交付状态。',
  },
  {
    key: 'tokenMeter',
    pkg: 'token-meter',
    mode: 'core',
    consumers: ['compaction-basic'],
    note: '拥有按会话隔离的回放折叠区；压力消费方共享不可变且带修订版本的测量结果。',
  },
  {
    key: 'toolResultPruner',
    pkg: 'compaction-tool-result-pruner',
    mode: 'core',
    consumers: ['compaction-basic'],
    note: '在摘要压缩前，通过可回放的单节点表层替换来改写过大的当前工具结果。',
  },
  {
    key: 'sessions',
    pkg: 'session',
    mode: 'core',
    consumers: ['agent-loop', 'agent', 'session-persistence', 'session-query', 'session-query-sqlite', 'subagent', 'message-feedback'],
    note: '拥有仅追加的 Session 实例，并发出持久的会话事件流。',
  },
  {
    key: 'sessionStatus',
    pkg: 'client-ui-session-status',
    mode: 'core',
    consumers: ['client-ui-session-status'],
    note: '在会话历史之外保存使用者的阅读确认和手动未读标记；其前端部分通过 Remote 订阅已保存的更新、确认已加载的完成内容，并提供会话状态表。',
  },
  {
    key: 'sessionController',
    pkg: 'api-session-controller',
    mode: 'core',
    note: '负责 Session 命令、冷读取、持久事件跟随、实时控制状态、模型目录、workspace 打开与 Agent 激活策略。',
  },
  {
    key: 'sessionFileReferences',
    pkg: 'api-session-controller',
    mode: 'core',
    note: '通过 Session Controller 的既有 Agent lookup 策略委托文件引用发现。',
  },
  {
    key: 'sessionSkillCatalog',
    pkg: 'api-session-controller',
    mode: 'core',
    note: '在不激活冷 Agent 的前提下列出 Session 组合中允许用户调用的 skill。',
  },
  {
    key: 'jobController',
    pkg: 'api-job-controller',
    mode: 'core',
    note: '经生成的 Remote namespace 流式发送一个后台任务的观测 record；名册仍在会话控制流上。',
  },
  {
    key: 'credentialsController',
    pkg: 'api-settings-controller',
    mode: 'core',
    note: '把凭据引用 seam 投影到生成的 Remote namespace：批量扇出、视图投影与拒绝映射都在这里，而不在 seam Definition 上。',
  },
  {
    key: 'settingsController',
    pkg: 'api-settings-controller',
    mode: 'core',
    note: '把用户设置 seam 投影到生成的 Remote namespace：读取一律脱敏，所有拒绝在这里分类，而不在 seam Definition 上。',
  },
  {
    key: 'workspaceFiles',
    pkg: 'api-workspace-files',
    mode: 'core',
    note: '为会话工作区根内的文件提供 stat、分页文本、字节窗口、目录列举与变更流，经 lstat、包含关系与 stat 重检限定。',
  },
  {
    key: 'workspaceChanges',
    pkg: 'workspace-changes',
    mode: 'core',
    note: "Serves the summary each workspace/changes event announced and each listed file's turn-start and turn-end comparison, by Session and event sequence, until that Session is disposed; the log carries only the turn.",
  },
  {
    key: 'terminalController',
    pkg: 'api-terminal-controller',
    mode: 'core',
    note: '通过子进程提供方与类型化 Remote 传输管理用户终端进程、解析默认 shell，并恢复有界终端屏幕。',
  },
  {
    key: 'workspaceController',
    pkg: 'api-workspace-controller',
    mode: 'core',
    note: '通过生成的 Remote namespace 负责 Workspace 命令和可在重连后收敛的 Workspace 状态投递。',
  },
  {
    key: 'directoryPickerController',
    pkg: 'api-workspace-controller',
    mode: 'core',
    note: '把选目录 seam 送上线：能力门禁、取消传播，以及浏览器目录流程用于分支判断的 seam 错误码。',
  },
  {
    key: 'typert',
    pkg: 'typert-registry',
    mode: 'core',
    consumers: ['typert-loader', 'api-gateway'],
    note: '插件直接或通过 dsh-typert-loader 注册实时 zod 贡献；API 网关消费调用描述符和提供方，其他运行时消费方则在各自边界查询 schema 与反射元数据。',
  },
  {
    key: 'typertGateway',
    pkg: 'api-gateway',
    mode: 'core',
    note: '将生成的 Remote 描述符与实时 Cordis 服务关联，解析已注册的身份，并通过共享的 Connection RPC 载体提供一元调用。',
  },
  {
    key: 'remoteAccess',
    pkg: 'api-remote-access',
    mode: 'core',
    consumers: ['api-gateway', 'api-session-controller', 'api-workspace-controller'],
    note: '通过业务方注册的基于 role 的 policy 判定非 owner Peer 可调用哪些 Remote 方法，过滤列表结果，并为每个 Peer 推送访问快照。',
  },
  {
    key: 'sessionPersistence',
    pkg: 'session-persistence',
    mode: 'seam',
    implementations: ['session-persistence-jsonl'],
    consumers: ['agent-loop', 'tool-bash', 'hooks-claude-code', 'hooks-codex', 'session-query', 'session-query-sqlite', 'message-feedback'],
    note: 'JSONL backend 把 SessionEvent 词汇持久化为每个 Session 一份产物。',
  },
  {
    key: 'configEditor',
    pkg: 'config-editor',
    mode: 'core',
    consumers: ['settings', 'agent-default-model'],
    note: 'Persists profile config patches under the application file lock and HMR queue, then reconciles Loader entries.',
  },
  {
    key: 'settings',
    pkg: 'settings',
    mode: 'core',
    consumers: ['api-settings-controller'],
    note: 'Forms project volatile Config fields from active profile entries and delegate validated edits to config-editor. Plugins consume their own Config references.',
  },
  {
    key: 'subagentModelSelection',
    pkg: 'tool-subagent',
    mode: 'core',
    consumers: ['tool-subagent'],
    note: '拥有默认关闭的设置命名空间；Agent 作用域的委派工具会在组合新顶层 Session 时读取它。',
  },
  {
    key: 'credentials',
    pkg: 'credentials',
    mode: 'seam',
    implementations: ['credentials-local'],
    consumers: ['api-settings-controller', 'deepseek-auth', 'llm-pi-ai'],
    note: '配置携带对机密信息的引用；提供方拥有实际值。消费方按操作解析，因此轮换后的凭据会在紧接着的下一次请求中生效；settings controller 提供不含实际值的视图和只写存储。',
  },
  {
    key: 'deepseekAccount',
    pkg: 'deepseek-account',
    mode: 'service',
    implementations: [],
    consumers: ['deepseek-auth', 'llm-deepseek-account'],
    note: 'Host 负责浏览器授权和本地凭证，并向 DeepSeek 请求鉴权释放按请求的凭据；账号模型路由注册其运行中任务报告，UI 使用方只接收不含 token 的状态。',
  },
  {
    key: 'deepseekAuth',
    pkg: 'deepseek-auth',
    mode: 'service',
    implementations: [],
    consumers: ['llm-deepseek-account', 'llm-deepseek-api-key', 'web-deepseek-api', 'web-search-deepseek'],
    note: '每个 DeepSeek API 消费方给出其 API 接受的凭据种类；服务按计费方式排定 API 密钥与账号登录的顺序，把每一种绑定到其部署，并释放请求头。',
  },
  {
    key: 'authorization',
    pkg: 'authorization',
    mode: 'seam',
    implementations: [],
    consumers: ['llm-pi-ai'],
    note: 'flow 由知道如何取得某份凭据的插件注册，并以其写入的记录为键；seam 拥有这段对话与"每个键同时只跑一次尝试"的生命周期，而非协议本身。',
  },

  {
    key: 'storage',
    pkg: 'storage',
    mode: 'seam',
    implementations: ['storage-json', 'storage-sqlite'],
    consumers: ['storage-domain'],
    note: '各后端以不同名称并列注册；数据形态（领域优先）挂载到枢纽上，并将类型化操作转换为不透明的 KV 单元原语。',
  },
  {
    key: 'storageDomain',
    pkg: 'storage-domain',
    mode: 'core',
    consumers: ['workspace'],
    note: '等待所有已配置后端就绪，然后将领域形态发布为一个受生命周期约束的服务，用于类型化持久状态。',
  },
  {
    key: 'workspaceRegistry',
    pkg: 'workspace',
    mode: 'core',
    consumers: ['api-workspace-controller', 'api-session-controller'],
    note: '通过领域设施拥有带 WorkspaceId 品牌类型的记录；稳定的 sessionIds 账户驱动 Host RPC 与 GUI 投影。',
  },
  {
    key: 'sessionQuery',
    pkg: 'session-query',
    mode: 'seam',
    implementations: ['session-query-sqlite'],
    consumers: ['session-reference', 'tool-session-query'],
    note: '该接口提供精确读取、过滤和追踪；具体后端还提供全文协调、排序、摘要片段和游标世代，而模型消费方负责工作区权限与不含游标的渲染。',
  },
  {
    key: 'fileReferences',
    pkg: 'file-reference',
    mode: 'seam',
    implementations: ['file-reference-local'],
    consumers: ['api-session-controller'],
    note: '该接口返回 Agent cwd 内仅含路径的补全候选；提供方负责命名空间访问与排序，但不读取文件内容。',
  },
  {
    key: 'sessionReferenceResolver',
    pkg: 'session-reference',
    mode: 'core',
    note: '将当前表层中有界的对话快照投影为持久但不可信的消息上下文；Host 适配器负责提及语法。',
  },
  {
    key: 'sessionTitle',
    pkg: 'session-title',
    mode: 'seam',
    implementations: ['session-title-first-prompt-llm', 'session-title-all-prompts-llm'],
    note: '负责确定性回退、最新标题折叠区，以及唯一的可选异步提供方注册。',
  },
  {
    key: 'systemPrompt',
    pkg: 'system-prompt',
    mode: 'core',
    consumers: ['agent-loop', 'tools', 'tool-fs', 'tool-terminal', 'tool-web'],
    note: '为每个步骤收集提示词各部分和面向模型的工具 schema。',
  },
  {
    key: 'tools',
    pkg: 'tools',
    mode: 'core',
    consumers: ['agent-loop', 'tool-ask-user', 'tool-bash', 'tool-cordis', 'tool-fs', 'tool-terminal', 'tool-skill', 'tool-subagent', 'tool-todo', 'tool-web'],
    note: '注册能力和作用域执行器。原生与 PTC 提供者负责工具描述及完整原始调用批次；它们可选用共享流水线处理工具策略和分发。',
  },
  {
    key: 'userQuestions',
    pkg: 'user-questions',
    mode: 'seam',
    consumers: ['tool-ask-user'],
    note: 'UI 前端提供当前生效的人工回答提供方；tool-ask-user 在提供方无关的 ask() promise 上暂停工具调用。',
  },
  {
    key: 'planMode',
    pkg: 'plan-mode',
    mode: 'core',
    note: '折叠已记录的计划／模式状态，在轮次边界刷新用户选择，渲染由部署方拥有的指导信息，注册 /plan，并在状态转换期间保持计划退出 schema 稳定。',
  },
  {
    key: 'agentPresets',
    pkg: 'agent-preset-registry',
    mode: 'core',
    note: '立即挂载 YAML 声明的 preset 版本，把 Agent 和冷读取绑定到作用域内的贡献，并保留已替换的版本，直到最后一个使用者释放它。',
  },
  {
    key: 'commands',
    pkg: 'commands',
    mode: 'core',
    note: '插件注册直接面向人的命令，而不会把调用发送给模型。',
  },
  {
    key: 'sessionProjections',
    pkg: 'session-projection',
    mode: 'core',
    consumers: ['api-session-controller', 'tool-todo', 'session-title'],
    note: '各领域注册由状态驱动的折叠单元；主动驱动过程维护每个会话的水位状态，Session controller 提供 baseline 并推送发生变化的值。',
  },
  {
    key: 'sessionProjectionCache',
    pkg: 'session-projection-cache',
    mode: 'core',
    consumers: ['api-session-controller', 'session-query', 'session-reference'],
    note: '按会话持久保存投影单元状态的检查点（节流检查点，以及轮次／结束／分离时的必选检查点），提供缓存投影视图，并加速 prepared Session 的投影恢复。',
  },
  {
    key: 'skills',
    pkg: 'skill',
    mode: 'seam',
    implementations: ['sandbox-windows-acl', 'skill-badge', 'skill-filesystem', 'skill-office'],
    consumers: ['tool-skill'],
    note: '合并提供方的 skill（技能）目录；tool-skill 渲染会话前缀目录，并加载完整的 skill 正文。',
  },
  {
    key: 'upstreamSkills',
    pkg: 'upstream-skills',
    mode: 'service',
    note: '保存每个 CLI 应用插件注册的内容：从厂商 GitHub 仓库下载其入口技能索引的固定上游文件，校验并缓存，文件就位后通过 `ctx.skills` 列出入口技能。',
  },
  {
    key: 'agents',
    pkg: 'agent',
    mode: 'core',
    consumers: ['agent-loop', 'acp', 'subagent'],
    note: '拥有实时 Agent 句柄、创建／恢复工厂 seam，以及进程本地的发起方传播。',
  },
  {
    key: 'agentDefaultModel',
    pkg: 'agent-default-model',
    mode: 'core',
    consumers: ['api-session-controller', 'headless'],
    note: 'Reads the default ModelSelection from volatile Config and saves selections through the profile editor.',
  },
  {
    key: 'agentLoop',
    pkg: 'agent-loop',
    mode: 'bundle',
    consumers: ['base', 'sdk-minimal'],
    note: '唯一的具体循环插件；扩展包依赖 dsh-agent 的事件和服务，而不依赖此包。',
  },
  {
    key: 'mcpManager',
    pkg: 'mcp-manager',
    mode: 'core',
    note: '依据自身 volatile servers 配置对账 mcp-client 实例，聚合它们的连接状态，并向管理界面提供 restart 与 probe。',
  },
  {
    key: 'mcpClientHost',
    pkg: 'mcp-client',
    mode: 'service',
    consumers: ['mcp-manager'],
    note: '管理器创建它来校验、挂载、探测和授权服务器，此外不使用 mcp-client 的任何值；其服务器运行在管理器之下。',
  },
  {
    key: 'mcpAccounts',
    pkg: 'mcp-account',
    mode: 'service',
    note: '在插件页通过连接器账号注册表显示每个 MCP 连接器插件注册的 OAuth 服务器账号；页面的操作经由管理器执行。',
  },
  {
    key: 'schedule',
    pkg: 'schedule',
    mode: 'core',
    note: '独立于 Session 的加载状态存储任务，并将到期消息排入每个任务的目标 Session。',
  },
  {
    key: 'goals',
    pkg: 'goal',
    mode: 'core',
    note: '从会话日志折叠带修订版本的目标状态，并将实时延续激活保留在进程本地。',
  },
  {
    key: 'subprocess',
    pkg: 'subprocess',
    mode: 'seam',
    implementations: ['subprocess-local', 'subprocess-ssh'],
    consumers: ['bash-local', 'bash-sandbox', 'terminal-bash', 'lsp-stdio', 'subagent-acp', 'subagent-codex', 'subagent-claude-code'],
    note: 'Bash 执行器、PTY shell 后端、LSP Host，以及进程外 ACP、Codex 和 Claude Code subagent 后端都通过 ctx.subprocess 执行 spawn；该服务负责进程坐标、进程树／会话生命周期、stdio 处置、终端机制和 kill 升级。',
  },
  {
    key: 'shell',
    pkg: 'shell',
    mode: 'seam',
    implementations: ['bash-local', 'bash-sandbox', 'pwsh-local'],
    consumers: ['tool-bash', 'tool-pwsh', 'hooks-claude-code', 'hooks-codex'],
    note: '面向模型的 shell 工具和钩子桥接消费此 seam；沙箱、远程或 PowerShell 执行器可以替换 bash-local，而无需改动这些消费方。',
  },
  {
    key: 'shellEnv',
    pkg: 'shell-env',
    mode: 'core',
    consumers: ['tool-bash', 'tool-pwsh'],
    note: '插件声明限定于 effect 作用域的 DSH_* 事实；每个 shell 工具在每次执行时收集一份可信快照，其执行器据此重建命名空间。',
  },
  {
    key: 'terminals',
    pkg: 'terminal',
    mode: 'seam',
    implementations: ['terminal-bash', 'terminal-panel'],
    consumers: ['tool-terminal'],
    note: '注册表负责精确到 Agent 的会话身份和清理；后端负责终端机制，tool-terminal 则提供限定于所有者作用域的模型接口。',
  },
  {
    key: 'sandbox',
    pkg: 'sandbox',
    mode: 'seam',
    implementations: ['sandbox-local', 'sandbox-ssh'],
    consumers: ['bash-sandbox', 'terminal-bash', 'api-terminal-controller'],
    note: '消费方交出即将执行 spawn 的确切 argv；与配套子进程提供方共享执行环境的后端按每次调用的策略包装该 argv，并报告强制执行情况。',
  },
  {
    key: 'sandboxPolicy',
    pkg: 'sandbox-policy',
    mode: 'core',
    implementations: [],
    consumers: ['bash-sandbox', 'fs-sandbox', 'terminal-bash', 'terminal-panel'],
    note: '统一保存部署默认模式和工作区根目录；只有沙箱执行器和提供方读取该服务（工具层使用它同时导出的纯 `sandbox/mode` 折叠区）。两类强制执行组件都读取该服务，因此 bash 与 fs 不会限制到不同的根目录。',
  },
  {
    key: 'approval',
    pkg: 'user-approval',
    mode: 'seam',
    implementations: [],
    consumers: ['tools', 'tool-bash', 'acp'],
    note: '一次性权限决策通过 `approval/request` waterfall（瀑布式事件）分派；回答方是监听器（即 ACP 为自身 agent 提供的桥接），没有回答方时以 `unavailable` 关闭失败。',
  },
  {
    key: 'permissionPresets',
    pkg: 'permission-presets',
    mode: 'core',
    implementations: [],
    note: '面向用户的预设表（`workspace-write`／`danger-full-access`），将沙箱模式与审批策略选项组合在一起；一次切换会写入一个 `permission/preset` 事件，并贯通到两个选项事件。',
  },
  {
    key: 'ptcRuntime',
    pkg: 'ptc-runtime',
    mode: 'seam',
    implementations: ['ptc-runtime-node'],
    consumers: ['tool-executor-ptc', 'workflow-ptc'],
    note: '使用 Host 提供的异步绑定运行程序；tool-executor-ptc 负责 PTC 呈现，workflow-ptc 负责工作流编排。',
  },
  {
    key: 'fs',
    pkg: 'fs',
    mode: 'seam',
    implementations: ['fs-local', 'fs-sandbox', 'fs-ssh'],
    consumers: ['tool-fs'],
    companions: ['fs-observation-policy'],
    note: 'tool-fs 通过 ctx.fs 执行读取／写入／编辑；fs-sandbox 按共享沙箱模式限制变更；fs-observation-policy 通过 fs/* 事件门禁贡献基于观测状态的检查。',
  },
  {
    key: 'compaction',
    pkg: 'compaction',
    mode: 'seam',
    implementations: ['compaction-basic'],
    consumers: ['compaction-basic'],
    note: '基础后端消费步骤后的压力事件和请求错误恢复事件；不存在面向模型的压缩工具。',
  },
  {
    key: 'subagents',
    pkg: 'subagent',
    mode: 'seam',
    implementations: ['subagent-spawn-in-process', 'subagent-fork-in-process', 'subagent-acp', 'subagent-codex', 'subagent-claude-code', 'subagent-dsh-sdk'],
    consumers: ['tool-subagent', 'tool-subagent-control', 'tool-ralph'],
    note: '提供方准备本地子级或执行外部任务；一个 activation 管理器持有两类生命周期。委派工具选择后端，控制工具投递本地后续消息，工作流等待 activation 结果。',
  },
  {
    key: 'agentTeams',
    pkg: 'agent-team',
    mode: 'core',
    consumers: ['tool-agent-team'],
    note: '负责子代理树共享的任务 DAG；tool-agent-team 提供任务控制工具。',
  },
  {
    key: 'jobs',
    pkg: 'jobs',
    mode: 'seam',
    implementations: ['jobs-local'],
    consumers: ['tool-bash', 'tool-pwsh', 'tool-terminal', 'tool-jobs', 'api-job-controller'],
    note: '生产方（后台 bash/pwsh 与 PTY 发送）登记正在运行的工作；声明 record 的 job 还为非消费观察者流式提供原始输出；tool-jobs 是面向模型的控制器，用于读取、列出和终止这些工作；jobs-local 是进程本地注册表。',
  },
  {
    key: 'web',
    pkg: 'web',
    mode: 'seam',
    implementations: ['web-search-deepseek', 'web-deepseek-api', 'web-fetch-http'],
    consumers: ['tool-web'],
    note: '搜索和抓取提供方注册到同一个 ctx.web seam；tool-web 负责稳定的面向模型名称。',
  },
  {
    key: 'spillStore',
    pkg: 'spill',
    mode: 'seam',
    implementations: ['spill-local'],
    consumers: ['spill-policy'],
    note: '后端保存过大的工具文本，并返回面向模型的定位信息和取回提示；spill-policy 是 tools/post-execute 消费方，负责决定何时 spill。',
  },
  {
    key: 'directoryPicker',
    pkg: 'host-directory-picker',
    mode: 'seam',
    implementations: ['host-directory-picker-native', 'host-directory-picker-browse'],
    consumers: ['api-workspace-controller'],
    note: '带判别标记的交互能力：原生后端在 Host 显示设备上打开一个操作系统选择器，浏览后端为应用内浏览器提供列表与创建原语；双端后端通过其浏览器侧填充 ui-workspace 目录流程的 slot（不通过协议发布）。',
  },
  {
    key: 'webServer',
    pkg: 'host-webserver',
    mode: 'core',
    consumers: ['client-connection', 'client-modules', 'client-hmr'],
    note: '普通的 node:http 载体：具名路由注册表、索引转换 tap，以及静态 dist 回退；Web 传输插件注册自己的路由。',
  },
  {
    key: 'webApp',
    pkg: 'web-app',
    mode: 'core',
    consumers: ['harness-dev-context'],
    note: 'web-runtime 行为其 Web GUI 公告一个 URL：配置了 publicUrl 时用它，否则用监听器 origin；DSH_WEB_URL、启动 URL 与 harness-dev-context 读取同一个值。',
  },
  {
    key: 'config',
    pkg: 'client-config',
    mode: 'service',
    implementations: ['client-modules'],
    consumers: [],
    note: '只有类型的声明；client-modules 插件面提供对各包当前同步 Config 的只读查询。',
  },
  {
    key: 'clientModules',
    pkg: 'client-modules',
    mode: 'core',
    consumers: ['client-hmr'],
    note: '通过增量 `dsh.client` 扫描组合 __DSH_BOOT__ 入口图，提供插件组合包，并通知重建／图变更订阅方。',
  },
  {
    key: 'workflowEngine',
    pkg: 'workflow',
    mode: 'seam',
    implementations: ['workflow-ptc'],
    consumers: ['tool-workflow', 'tool-ralph'],
    note: '每个上下文使用一个引擎，与 bash 相同，且没有具名提供方注册表；通用工作流与固定 Ralph 消费方启动运行，其中的 agent() 调用通过 ctx.subagents 扇出。',
  },
  {
    key: 'dynamicCordisRunner',
    pkg: 'cordis-host-runner',
    mode: 'core',
    consumers: ['tool-cordis'],
    note: '拥有内存定义注册表、Host 半的 vm 沙箱和 request-run 往返流程；浏览器页面通过其 Remote 命名空间在线访问同一服务。',
  },
  {
    key: 'cordisInspect',
    pkg: 'cordis-host-runner',
    mode: 'core',
    consumers: ['tool-cordis'],
    note: '注册 Host inspect 提供方、镜像 Client 提供方 manifest，并通过动态 Cordis 传输路由 Client 查询。',
  },
]

function generatedHeader(title: string): string[] {
  return [
    '<!-- 由 scripts/gen-doc-graphs.ts 生成，请勿手动修改。',
    '     运行 `pnpm run gen-doc-graphs` 重新生成。 -->',
    '',
    `# ${title}`,
    '',
  ]
}

function maintenanceFooter(source: string): string[] {
  return [`维护模式：${source}。`, '']
}

function graphIndexLink(rel: string): string {
  return relative('docs', rel).replaceAll('\\', '/')
}

function linkFromDoc(docRel: string, targetRel: string): string {
  return relative(dirname(docRel), targetRel).replaceAll('\\', '/')
}

function mermaidCode(value: string): string {
  return `<code>${value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code>`
}

function repoLink(path: string, label: string, up = '..'): string {
  return `[${label}](${up}/${path})`
}

function sourceLink(source: string, up = '..'): string {
  return repoLink(source.split(':')[0] ?? source, `\`${source}\``, up)
}

function pkgLink(pkg: Pkg | undefined, fallback: string, up = '..'): string {
  return pkg ? repoLink(pkg.rel, `\`${pkg.short}\``, up) : `\`${fallback}\``
}

function pkgList(names: string[] | undefined, pkgsByShort: Map<string, Pkg>): string {
  if (!names || names.length === 0) return '-'
  return names.map(name => pkgLink(pkgsByShort.get(name), name)).join(', ')
}

function tableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, '<br>')
}

function assertServiceRolesComplete(services: readonly ServiceEntry[]): void {
  const discovered = new Set(services.map(service => service.key))
  const classified = new Set(SERVICE_ROLES.map(role => role.key))
  const missing = [...discovered].filter(key => !classified.has(key)).sort()
  const stale = [...classified].filter(key => !discovered.has(key)).sort()
  if (missing.length || stale.length) {
    throw new Error([
      missing.length ? `missing service role classification: ${missing.join(', ')}` : '',
      stale.length ? `stale service role classification: ${stale.join(', ')}` : '',
    ].filter(Boolean).join('; '))
  }
}

function renderCapabilitySeams(pkgs: Pkg[], services: readonly ServiceEntry[]): string {
  assertServiceRolesComplete(services)
  const pkgsByShort = new Map(pkgs.map(pkg => [pkg.short, pkg]))
  const maintenance = '混合生成：服务来自 Cordis 声明；接口、实现与消费方角色由 `scripts/gen-doc-graphs.ts` 分类，并检查分类完整性'
  const nodes = new Map<string, string>()
  const edges = new Set<string>()
  const companionEdges = new Set<string>()
  const addNode = (id: string, label: string): void => {
    if (!nodes.has(id)) nodes.set(id, `  ${id}["${escLabel(label)}"]`)
  }
  const addEdge = (from: string, to: string): void => { edges.add(`  ${from} --> ${to}`) }
  const lines = generatedHeader('能力 seam 与核心服务')
  lines.push(
    '服务分为核心主干、可替换能力 seam、组合包／组合点或独立服务。图中展示服务声明所属包、已知实现包，以及直接消费该服务的包。',
    '',
    '```mermaid',
    'flowchart LR',
  )
  for (const role of SERVICE_ROLES) {
    const svc = nodeId('svc', role.key)
    const owner = nodeId('pkg', role.pkg)
    addNode(owner, role.pkg)
    addNode(svc, `ctx.${role.key}`)
    addEdge(owner, svc)
    for (const impl of role.implementations ?? []) {
      addNode(nodeId('pkg', impl), impl)
      addEdge(nodeId('pkg', impl), svc)
    }
    for (const consumer of role.consumers ?? []) {
      addNode(nodeId('pkg', consumer), consumer)
      addEdge(svc, nodeId('pkg', consumer))
    }
    for (const companion of role.companions ?? []) {
      addNode(nodeId('pkg', companion), companion)
      companionEdges.add(`  ${svc} -. event gate .-> ${nodeId('pkg', companion)}`)
    }
  }
  lines.push(...nodes.values(), ...[...edges].sort(), ...[...companionEdges].sort())
  lines.push('```', '', '| ctx 键 | 角色 | 所属包 | 实现 | 直接消费方 | 配套插件 | 说明 |', '| --- | --- | --- | --- | --- | --- | --- |')
  for (const role of SERVICE_ROLES) {
    lines.push(`| \`ctx.${role.key}\` | \`${role.mode}\` | ${pkgLink(pkgsByShort.get(role.pkg), role.pkg)} | ${pkgList(role.implementations, pkgsByShort)} | ${pkgList(role.consumers, pkgsByShort)} | ${pkgList(role.companions, pkgsByShort)} | ${tableCell(role.note)} |`)
  }
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

function parseExampleCordis(rel: string): ExamplePlugin[] {
  const text = readFileSync(resolve(root, rel), 'utf8')
  const plugins: ExamplePlugin[] = []
  let current: { id: string; name?: string } | null = null
  const flush = (): void => {
    if (current?.name) plugins.push({ id: current.id, name: current.name })
  }
  for (const line of text.split('\n')) {
    // Top-level rows (`- id:`) and bundle-patch insert rows (`    - id:`).
    const id = /^\s*-\s+id:\s+(.+?)\s*$/.exec(line)
    if (id?.[1] !== undefined) {
      flush()
      current = { id: stripYamlScalar(id[1]) }
      continue
    }
    const name = /^\s+name:\s+(.+?)\s*$/.exec(line)
    if (name?.[1] !== undefined && current) current.name = stripYamlScalar(name[1])
  }
  flush()
  return plugins
}

function stripYamlScalar(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, '')
}

const APP_EXAMPLES = [
  {
    id: 'dsh_base',
    rel: 'apps/cli/composition.md',
    title: 'DSH 基础组合',
    label: 'packages/bundle/base/cordis.patch.yml',
    config: 'packages/bundle/base/cordis.patch.yml',
    summary: 'Web、无界面、SDK 和 ACP 配置共用 dsh-base bundle 补丁；各配置模式包和用户层在此基础上叠加补丁，sdk-minimal 则维护独立目录。',
  },
]

type AppExample = typeof APP_EXAMPLES[number]

function renderAppComposition(example: AppExample): string {
  const plugins = parseExampleCordis(example.config)
  const maintenance = '混合生成：补丁条目从 `cordis.yml` 解析；应用包展开关系根据包源码维护'
  const lines = generatedHeader(example.title)
  lines.push(
    example.summary,
    '',
    '```mermaid',
    'flowchart LR',
    `  cfg["${escLabel(example.label)}<br/>cordis.yml"]`,
  )
  for (const plugin of plugins) {
    const pluginNode = nodeId(`plugin_${example.id}`, plugin.id)
    lines.push(`  ${pluginNode}["${escLabel(plugin.id)}<br/>${escLabel(plugin.name)}"]`)
    lines.push(`  cfg --> ${pluginNode}`)
  }
  lines.push(
    '```',
    '',
    '| 插件 ID | 包／模块 |',
    '| --- | --- |',
    ...plugins.map(plugin => `| \`${plugin.id}\` | \`${plugin.name}\` |`),
    '',
    `源配置：[\`${example.config}\`](${linkFromDoc(example.rel, example.config)})。`,
  )
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

type CallSiteIndex = Map<ts.SignatureDeclaration | ts.JSDocSignature, ts.CallExpression[]>

/**
 * The only method names visitSource classifies; receiver typing runs on these
 * alone. Obligation: every method name matched by a branch inside visitSource
 * must appear here — the prefilter drops non-members before any branch runs,
 * so a branch for an unlisted name is silently dead.
 */
const EVENT_API_METHODS = new Set(['on', 'once', 'emit', 'parallel', 'serial', 'bail', 'waterfall', 'dispatch'])

/**
 * Collect event dispatch/listener relations from real cross-file receiver types.
 *
 * TODO: the program is seeded from the host aggregate alone (ts-project.ts
 * documents why: one program cannot hold both faces' Context merges), so a
 * Client package enters only when a host file imports it. Client-face
 * listeners on client-face events are therefore under-reported —
   * `connection/reset` omits `ui-skill`/`ui-agent-preset`. Closing it needs a
   * second Client program whose relations merge into these, not a wider seed.
 */
export class EventRelationCollector {
  private readonly relations = new Map<string, EventRelation>()
  private readonly fileCallSites = new Map<ts.SourceFile, CallSiteIndex>()
  private readonly localCalleeProofs = new Map<ts.FunctionDeclaration, boolean>()
  private globalCallSites: CallSiteIndex | null = null
  private readonly contextType: ts.Type
  private readonly agentDispatchType: ts.Type
  private readonly eventsServiceType: ts.Type
  private readonly packageSourceFiles: ReadonlySet<ts.SourceFile>

  constructor(
    private readonly project: TypeScriptProject,
    private readonly sources: readonly PackageSource[],
  ) {
    this.contextType = this.declaredType('vendor/cordis/src/context.ts', 'Context')
    this.agentDispatchType = this.declaredType('packages/core/agent/src/dispatch.ts', 'AgentEventDispatch')
    this.eventsServiceType = this.declaredType('vendor/cordis/src/events.ts', 'EventsService')
    this.packageSourceFiles = new Set(sources.map(source => source.sourceFile))
  }

  /** Return all event relations discovered from the Program. */
  collect(): Map<string, EventRelation> {
    for (const source of this.sources) this.visitSource(source)
    return this.relations
  }

  /** Resolve one named class/interface declaration to its merged instance type. */
  private declaredType(relativePath: string, name: string): ts.Type {
    const sourceFile = this.project.sourceFile(relativePath)
    const declaration = sourceFile.statements.find((statement): statement is ts.ClassDeclaration | ts.InterfaceDeclaration => {
      return (ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)) && statement.name?.text === name
    })
    const symbol = declaration?.name && this.project.checker.getSymbolAtLocation(declaration.name)
    if (!symbol) throw new Error(`cannot resolve TypeScript type ${name} from ${relativePath}`)
    return this.project.checker.getDeclaredTypeOfSymbol(symbol)
  }

  /** Index resolved function calls in the given files for narrow argument-flow recovery. */
  private buildCallSiteIndex(files: Iterable<ts.SourceFile>): CallSiteIndex {
    const index: CallSiteIndex = new Map()
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const declaration = this.project.checker.getResolvedSignature(node)?.declaration
        if (declaration) {
          const calls = index.get(declaration) ?? []
          calls.push(node)
          index.set(declaration, calls)
        }
      }
      ts.forEachChild(node, visit)
    }
    for (const file of files) visit(file)
    return index
  }

  /**
   * Return every indexed call resolving to one local helper declaration.
   * Fast path: when every same-file reference to the non-exported helper is
   * provably a direct callee, module scoping confines all of its calls to that
   * file, so only that file is indexed. Any other reference form may alias
   * the function value outward, so the original full package-source index
   * decides instead.
   */
  private callSitesFor(owner: ts.FunctionDeclaration): ts.CallExpression[] {
    if (!this.globalCallSites && !this.provenLocalCallee(owner)) {
      this.globalCallSites = this.buildCallSiteIndex(this.packageSourceFiles)
    }
    if (this.globalCallSites) return this.globalCallSites.get(owner) ?? []
    const file = owner.getSourceFile()
    let index = this.fileCallSites.get(file)
    if (!index) {
      index = this.buildCallSiteIndex([file])
      this.fileCallSites.set(file, index)
    }
    return index.get(owner) ?? []
  }

  /**
   * Prove every same-file reference to one helper is a direct callee. The
   * proof owns its premises: an exported helper or a helper in a global
   * script file (no import/export means program-wide scope, callable from
   * another file with no same-file reference at all) fails immediately.
   * Alias escapes (re-export statements, default exports, value reads)
   * resolve back to the owner symbol at a non-callee position and fail the
   * proof, as does anything the scan cannot positively classify.
   */
  private provenLocalCallee(owner: ts.FunctionDeclaration): boolean {
    const cached = this.localCalleeProofs.get(owner)
    if (cached !== undefined) return cached
    if (hasExportModifier(owner) || !ts.isExternalModule(owner.getSourceFile())) {
      this.localCalleeProofs.set(owner, false)
      return false
    }
    const name = owner.name
    const ownerSymbol = name && this.project.checker.getSymbolAtLocation(name)
    let proven = !!ownerSymbol
    const refersToOwner = (identifier: ts.Identifier): boolean => {
      // Shorthand properties resolve to the property symbol; ask for the value side.
      const local = ts.isShorthandPropertyAssignment(identifier.parent)
        ? this.project.checker.getShorthandAssignmentValueSymbol(identifier.parent)
        : this.project.checker.getSymbolAtLocation(identifier)
      if (!local) return false
      const symbol = local.flags & ts.SymbolFlags.Alias
        ? this.project.checker.getAliasedSymbol(local)
        : local
      return symbol === ownerSymbol
    }
    const visit = (node: ts.Node): void => {
      if (!proven) return
      if (ts.isIdentifier(node) && node !== name && node.text === name?.text
        && !isDirectCallee(node) && refersToOwner(node)) {
        proven = false
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(owner.getSourceFile())
    this.localCalleeProofs.set(owner, proven)
    return proven
  }

  /** Walk one package source file and classify event API calls by receiver type. */
  private visitSource(source: PackageSource): void {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        if (this.isAgentEventEmitter(node.expression)) {
          const event = node.arguments[2]
          if (event) {
            for (const name of this.finiteStringValues(event) ?? []) {
              this.addDispatcher(name, source.pkg, 'emitAgentEvent')
            }
          }
        } else if (ts.isPropertyAccessExpression(node.expression) && EVENT_API_METHODS.has(node.expression.name.text)) {
          const receiverKind = this.receiverKind(node.expression.expression)
          const method = node.expression.name.text
          if (receiverKind === 'events-service' && method === 'dispatch') {
            const argumentList = node.arguments[1]
            if (argumentList) {
              for (const event of this.eventNamesFromArgumentList(argumentList, new Set())) {
                this.addDispatcher(event, source.pkg, 'events.dispatch')
              }
            }
          } else if (receiverKind === 'context' || receiverKind === 'agent-dispatch') {
            const eventNames = this.eventNamesFromCall(node, receiverKind)
            if (method === 'on' || method === 'once') {
              for (const event of eventNames) this.ensure(event).listeners.add(source.pkg)
            } else if (method === 'emit' || method === 'parallel' || method === 'serial' || method === 'bail' || method === 'waterfall') {
              for (const event of eventNames) this.addDispatcher(event, source.pkg, method)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source.sourceFile)
  }

  /** Match the exported contained-notification helper by declaration identity. */
  private isAgentEventEmitter(expression: ts.Expression): boolean {
    if (!ts.isIdentifier(expression)) return false
    const local = this.project.checker.getSymbolAtLocation(expression)
    if (!local) return false
    const symbol = local.flags & ts.SymbolFlags.Alias
      ? this.project.checker.getAliasedSymbol(local)
      : local
    const declarations = symbol.declarations ?? []
    return declarations.some((declaration) => {
      return ts.isFunctionDeclaration(declaration)
        && declaration.name?.text === 'emitAgentEvent'
        && this.project.relativePath(declaration.getSourceFile()) === 'packages/core/agent/src/dispatch.ts'
    })
  }

  /** Classify a receiver using assignability to the repository's actual event API types. */
  private receiverKind(receiver: ts.Expression): EventReceiverKind | undefined {
    const type = this.project.checker.getTypeAtLocation(receiver)
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return undefined
    if (this.project.checker.isTypeAssignableTo(type, this.eventsServiceType)) return 'events-service'
    if (this.project.checker.isTypeAssignableTo(type, this.contextType)) return 'context'
    if (this.project.checker.isTypeAssignableTo(type, this.agentDispatchType)) return 'agent-dispatch'
    return undefined
  }

  /** Resolve the event-name argument for Context and fused agent dispatch calls. */
  private eventNamesFromCall(call: ts.CallExpression, receiverKind: Exclude<EventReceiverKind, 'events-service'>): Set<string> {
    const candidates = receiverKind === 'context' ? call.arguments.slice(0, 2) : call.arguments.slice(0, 1)
    for (const candidate of candidates) {
      const values = this.finiteStringValues(candidate)
      if (values) return values
    }
    return new Set()
  }

  /** Recover the event slot from the argument array handed to EventsService.dispatch(). */
  private eventNamesFromArgumentList(expression: ts.Expression, seen: Set<ts.Node>): Set<string> {
    const current = unwrapExpression(expression)
    if (seen.has(current)) return new Set()
    seen.add(current)

    if (ts.isArrayLiteralExpression(current)) {
      for (const element of current.elements.slice(0, 2)) {
        if (ts.isOmittedExpression(element) || ts.isSpreadElement(element)) continue
        const values = this.finiteStringValues(element)
        if (values) return values
      }
      return new Set()
    }
    if (ts.isConditionalExpression(current)) {
      return unionSets(
        this.eventNamesFromArgumentList(current.whenTrue, new Set(seen)),
        this.eventNamesFromArgumentList(current.whenFalse, new Set(seen)),
      )
    }
    if (!ts.isIdentifier(current)) return new Set()

    const symbol = this.project.checker.getSymbolAtLocation(current)
    if (!symbol) return new Set()
    const events = new Set<string>()
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && isConstDeclaration(declaration)) {
        addAll(events, this.eventNamesFromArgumentList(declaration.initializer, new Set(seen)))
      } else if (ts.isParameter(declaration)) {
        addAll(events, this.eventNamesFromParameter(declaration, seen))
      }
    }
    return events
  }

  /** Follow a non-exported local helper parameter back to every resolved call site. */
  private eventNamesFromParameter(parameter: ts.ParameterDeclaration, seen: Set<ts.Node>): Set<string> {
    const owner = parameter.parent
    if (!ts.isFunctionDeclaration(owner) || hasExportModifier(owner)) return new Set()
    const index = owner.parameters.indexOf(parameter)
    if (index < 0) return new Set()
    const events = new Set<string>()
    for (const call of this.callSitesFor(owner)) {
      const argument = call.arguments[index]
      if (argument) addAll(events, this.eventNamesFromArgumentList(argument, new Set(seen)))
    }
    return events
  }

  /** Return a finite string-literal value set, rejecting widened and generic strings. */
  private finiteStringValues(expression: ts.Expression): Set<string> | undefined {
    const current = unwrapExpression(expression)
    if (ts.isStringLiteralLike(current)) return new Set([current.text])
    if (this.isForwardedAgentEventParameter(current)) return undefined
    return finiteStringTypeValues(this.project.checker.getTypeAtLocation(current))
  }

  /** Reject the contextual parameter inside the AgentEventDispatch forwarding object. */
  private isForwardedAgentEventParameter(expression: ts.Expression): boolean {
    if (!ts.isIdentifier(expression)) return false
    const declarations = this.project.checker.getSymbolAtLocation(expression)?.declarations ?? []
    return declarations.some((declaration) => {
      if (!ts.isParameter(declaration)) return false
      const method = declaration.parent
      if (!ts.isMethodDeclaration(method) || !ts.isObjectLiteralExpression(method.parent)) return false
      const contextualType = this.project.checker.getContextualType(method.parent)
      return contextualType !== undefined
        && this.project.checker.isTypeAssignableTo(contextualType, this.agentDispatchType)
    })
  }

  /** Get or create one relation row. */
  private ensure(event: string): EventRelation {
    const existing = this.relations.get(event)
    if (existing) return existing
    const relation = { dispatchers: new Map<string, Set<string>>(), listeners: new Set<string>() }
    this.relations.set(event, relation)
    return relation
  }

  /** Add one dispatcher method without duplicating package/method labels. */
  private addDispatcher(event: string, pkg: string, method: string): void {
    const relation = this.ensure(event)
    const methods = relation.dispatchers.get(pkg) ?? new Set<string>()
    methods.add(method)
    relation.dispatchers.set(pkg, methods)
  }
}

/** Return whether an identifier is the callee of a call, seen through value-preserving wrappers. */
function isDirectCallee(identifier: ts.Identifier): boolean {
  let current: ts.Node = identifier
  while (
    ts.isParenthesizedExpression(current.parent)
    || ts.isAsExpression(current.parent)
    || ts.isTypeAssertionExpression(current.parent)
    || ts.isNonNullExpression(current.parent)
    || ts.isSatisfiesExpression(current.parent)
  ) {
    current = current.parent
  }
  return ts.isCallExpression(current.parent) && current.parent.expression === current
}

/** Peel syntax-only wrappers that do not change an expression's runtime value. */
function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isTypeAssertionExpression(current)
    || ts.isNonNullExpression(current)
    || ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/** Return every value only when a type is a closed string-literal union. */
function finiteStringTypeValues(type: ts.Type): Set<string> | undefined {
  if (type.flags & ts.TypeFlags.StringLiteral) {
    return new Set([(type as ts.StringLiteralType).value])
  }
  if (type.flags & ts.TypeFlags.Never) return new Set()
  if (!type.isUnion()) return undefined
  const values = new Set<string>()
  for (const member of type.types) {
    const memberValues = finiteStringTypeValues(member)
    if (!memberValues) return undefined
    addAll(values, memberValues)
  }
  return values
}

/** Return whether a variable declaration belongs to a const declaration list. */
function isConstDeclaration(declaration: ts.VariableDeclaration): boolean {
  return (declaration.parent.flags & ts.NodeFlags.Const) !== 0
}

/** Return whether a declaration is visible to callers outside its source module. */
function hasExportModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => {
    return modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword
  }) ?? false)
}

/** Add every member of source to target. */
function addAll<T>(target: Set<T>, source: ReadonlySet<T>): void {
  for (const value of source) target.add(value)
}

/** Return the union of two sets without mutating either input. */
function unionSets<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): Set<T> {
  const out = new Set(left)
  addAll(out, right)
  return out
}

/**
 * Select the package source files of one project in deterministic order.
 * @param project - the loaded repository TypeScript project.
 * @returns `packages/<group>/<pkg>/src` files tagged with their package name.
 */
export function collectPackageSources(project: TypeScriptProject): PackageSource[] {
  return project.sourceFiles().flatMap((sourceFile): PackageSource[] => {
    const rel = project.relativePath(sourceFile)
    const match = /^packages\/[^/]+\/([^/]+)\/src\/.+\.ts$/.exec(rel)
    return match?.[1] ? [{ rel, pkg: match[1], sourceFile }] : []
  }).sort((left, right) => left.rel.localeCompare(right.rel))
}

function collectEventRelations(): Map<string, EventRelation> {
  const project = new TypeScriptProject(root)
  return new EventRelationCollector(project, collectPackageSources(project)).collect()
}

function relationPackages(map: Map<string, Set<string>>, pkgsByShort: Map<string, Pkg>): string {
  if (map.size === 0) return '-'
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pkg, methods]) => `${pkgLink(pkgsByShort.get(pkg), pkg)} (${[...methods].sort().map(m => `\`${m}\``).join(', ')})`)
    .join(', ')
}

function listenerPackages(listeners: Set<string>, pkgsByShort: Map<string, Pkg>): string {
  if (listeners.size === 0) return '-'
  return [...listeners].sort().map(pkg => pkgLink(pkgsByShort.get(pkg), pkg)).join(', ')
}

function renderEventRelations(pkgs: Pkg[], events: readonly EventEntry[]): string {
  const relations = collectEventRelations()
  const pkgsByShort = new Map(pkgs.map(pkg => [pkg.short, pkg]))
  const maintenance = '自动生成：Cordis 事件声明及派发方／监听方关系由仓库 TypeScript Program 解析'
  const lines = generatedHeader('事件生产方与消费方矩阵')
  lines.push(
    '本矩阵展示哪些包会派发各个 Harness 自有事件，以及哪些包会监听这些事件。事件关系为多对多，因此以表格而非大型关系图展示密集数据。接收方和事件名称类型还覆盖有意绕过 `ctx.emit` 的封装派发位置，例如 subagent 生命周期封装。',
    '',
    '应用级监听者不在本包矩阵范围内。Desktop Host 通过 [`installOperationDiagnostics`](../apps/desktop-host/src/operation-diagnostics.ts) 订阅 `plugin-manager/operation`，并向壳转发有界记录。',
    '',
  )
  const rows = ['| 事件 | 模式 | 声明位置 | 派发方 | 监听方 |', '| --- | --- | --- | --- | --- |']
  for (const event of [...events].sort((a, b) => a.name.localeCompare(b.name))) {
    const relation = relations.get(event.name) ?? { dispatchers: new Map<string, Set<string>>(), listeners: new Set<string>() }
    rows.push(`| \`${event.name}\` | \`${event.mode}\` | ${sourceLink(event.source)} | ${relationPackages(relation.dispatchers, pkgsByShort)} | ${listenerPackages(relation.listeners, pkgsByShort)} |`)
  }
  lines.push(renderGeneratedRegion('event-producer-consumer:events', rows.join('\n')))
  // Every declared event needs a dispatcher: zero means dead vocabulary or an
  // unrecognized semantic dispatch form. Listener-free extension points remain
  // valid. Client-declared events are exempt: the relation scan seeds the HOST
  // aggregate program only (host+client cannot share one program — the cordis
  // Context merges collide), so client dispatch sites are structurally
  // invisible here; their rows stay in the table for the declarations' sake.
  const undispatched = [...events]
    .filter(event => !event.source.startsWith('packages/client/'))
    .filter(event => (relations.get(event.name)?.dispatchers.size ?? 0) === 0)
    .map(event => event.name)
    .sort()
  if (undispatched.length > 0) {
    throw new Error(
      `event-producer-consumer matrix: no dispatcher found for declared event${undispatched.length > 1 ? 's' : ''} `
      + `${undispatched.map(name => `"${name}"`).join(', ')} — dead vocabulary, or a dispatch form the semantic scan misses `
      + '(teach scripts/gen-doc-graphs.ts that form)',
    )
  }
  const declared = new Set(events.map(event => event.name))
  const extra = [...relations.keys()].filter(event => !declared.has(event)).sort()
  if (extra.length > 0) {
    const extraRows = ['| Event string | Dispatchers | Listeners |', '| --- | --- | --- |']
    for (const event of extra) {
      const relation = relations.get(event)
      if (!relation) continue
      extraRows.push(`| \`${event}\` | ${relationPackages(relation.dispatchers, pkgsByShort)} | ${listenerPackages(relation.listeners, pkgsByShort)} |`)
    }
    lines.push(
      '',
      '## 包源码中的非 Harness 事件或未声明事件字符串',
      '',
      renderGeneratedRegion('event-producer-consumer:undeclared', extraRows.join('\n')),
    )
  }
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

function renderLifecycle(): string {
  const maintenance = '人工维护 Mermaid 时序图；准确事件签名见生成的 Cordis 目录'
  return [
    ...generatedHeader('Agent 轮次与步骤生命周期'),
    '此时序图补充说明[架构文档](architecture.md#turn-flow)：可持久回放的事实记录在 `session/event`，实时控制与状态则由 `agent/*` 提供。',
    '',
    '```mermaid',
    'sequenceDiagram',
    '  participant User',
    '  participant Agent',
    '  participant Driver',
    '  participant Hooks as 钩子监听方',
    '  participant Prompt as ctx.systemPrompt',
    '  participant LLM as ctx.llm',
    '  participant Tools as ctx.tools',
    '  participant Session',
    '  participant SDK as UI 或 SDK 监听方',
    '  User->>Agent: followup(content)',
    `  Agent-->>SDK: ${mermaidCode('agent/inbox/spliced')}`,
    `  Agent-->>SDK: ${mermaidCode('agent/inbox/inserted')} { message }`,
    '  Agent->>Driver: 排队的工作唤醒驱动器',
    `  Driver-->>SDK: ${mermaidCode('agent/status')} running`,
    `  Driver->>Session: ${mermaidCode('turn/start')}`,
    '  Note over Agent,Driver: 领取待处理的下一步输入及一条排队提示',
    `  Driver-->>SDK: ${mermaidCode('agent/inbox/spliced')} 仅删除已领取项`,
    `  Driver-->>SDK: ${mermaidCode('agent/inbox/claimed')} 每条消息包含 { message, turn }`,
    '  Driver->>Tools: 每个拟执行步骤解析一次 resolve({ agent, modelSelection, signal })',
    `  Driver->>Prompt: ${mermaidCode('system-prompt/assemble')} waterfall with the step tool set`,
    `  Driver->>Hooks: ${mermaidCode('agent/pre-step')} waterfall`,
    '  Hooks-->>Driver: 返回权威拒绝结果或 enter(messages)',
    '  alt 拒绝拟执行步骤、首批为空或 pre-step 失败',
    '    Driver-->>Driver: 已领取批次保持移除，当前轮次不消耗步骤',
    '  else 进入拟执行步骤',
    `  Driver->>Session: ${mermaidCode('step/start')}`,
    `  Driver->>Hooks: ${mermaidCode('agent/request')} waterfall`,
    '  Driver->>LLM: prepareCall(config, signal)',
    '  Note over Driver,LLM: 任一异步阶段取消都不会写入 system 或 user 消息',
    '  Note over Driver,Session: 使用已准备的调用能力同步准入',
    `  Driver->>Session: ${mermaidCode('system/message')} 按节点顺序协调`,
    `  Driver->>Session: ${mermaidCode('user/message')} 为每条已进入的消息写入记录`,
    `  Driver->>Session: 按需写入 ${mermaidCode('request/header')} 与 ${mermaidCode('request/context')}`,
    '  Driver->>Driver: 根据日志生成并冻结请求',
    `  Driver->>LLM: 通过 ${mermaidCode('llm/stream')} waterfall 发起已绑定的准备调用`,
    '  LLM-->>Driver: StreamChunk*',
    `  Driver-->>SDK: ${mermaidCode('agent/assistant-stream')} chunk*`,
    '  alt 最终适配器失败或请求以终止性带内错误结束',
    `    Driver->>Session: ${mermaidCode('assistant/attempt')}`,
    `    Driver-->>SDK: ${mermaidCode('agent/assistant-stream')} committed end`,
    `    Driver->>Hooks: ${mermaidCode('agent/request-error')} waterfall`,
    '    Hooks-->>Driver: 返回重试操作或保留原始错误',
    '    Note over Driver,LLM: 在当前步骤重试：重新准备并协调同一渲染内容，不重复 pre-step 或 user 消息',
    '  else 模型请求成功',
    `  Driver->>Session: ${mermaidCode('assistant/message')}`,
    `  Driver-->>SDK: ${mermaidCode('agent/assistant-stream')} committed end`,
    '  Driver->>Tools: 按 executionMode 分类待处理调用',
    '  loop 屏障与有界滚动池；启动前重新分类',
    '    opt 开始调用',
    `      Driver->>Session: ${mermaidCode('tool/call')}`,
    '      Driver->>Tools: 按序执行 pre，并发执行 execute',
    '      Tools-->>Session: tool-owned events when applicable',
    '    end',
    '    opt 模型顺序中的下一条结果已就绪',
    '      Driver->>Tools: 按序执行 post',
    `      Driver->>Session: ${mermaidCode('tool/result')}`,
    '    end',
    '  end',
    `  Driver->>Session: ${mermaidCode('step/end')}`,
    '  Driver->>Tools: 释放当前步骤的工具集',
    '  opt 自然停止且下一步收件箱为空',
    `    Driver->>Hooks: ${mermaidCode('agent/turn-stopping')} 串行终止检查点`,
    '  end',
    '  opt 存在待处理的下一步输入',
    '    Driver-->>Driver: 领取待处理的下一步输入',
    `    Driver-->>SDK: ${mermaidCode('agent/inbox/claimed')} 每条消息包含 { message, turn }`,
    `    Driver->>Hooks: ${mermaidCode('agent/pre-step')} waterfall`,
    '    Hooks-->>Driver: 返回权威拒绝结果或 enter(messages)',
    '  end',
    '  end',
    '  end',
    `  Driver->>Session: ${mermaidCode('turn/end')}`,
    `  Driver-->>SDK: ${mermaidCode('agent/status')} idle`,
    '```',
    '',
    '`assistant/message` 事件记录每次成功的提供方调用，包括无内容和以 `max-tokens` 结束的调用，并嵌入精确且紧凑的定时流。空内容不会进入派生历史。失败、重试、取消或流错误的调用若在结束时没有 surface 消息，则将流记录为 `assistant/attempt`。实时 `agent/assistant-stream` 分块帧是临时数据；回放读取两种持久化结束记录之一，而进程若在结束前强制退出，则不会留下持久化的 attempt 流。',
    '',
    '`dsh-compaction-basic` 在请求生成前通过 `agent/pre-step` 处理压力，并且仅在标准上下文溢出时使用 `agent/request-error`。任一触发条件满足后，会先按需裁剪工具结果，再选择摘要。恢复在当前步骤内运行；仅当裁剪或摘要推进 surface 替换代次时才重试，否则保留原始请求错误。每次重试都会准备调用，并在生成请求前协调保留的渲染内容，不重复组装、pre-step 或 user 准入。',
    '',
    '返回的 `agent/pre-step` 决策具有权威性；监听器包装 `next()` 时应保留下游消息和 `startsRequestSeries`，除非有意替换。后续领取操作取得下一步批次后，控制指令和注入上下文会经过同一 waterfall。',
    '',
    '需要可回放对话记录的 SDK 使用者应读取 `session/event`；`agent/*` 是实时协调 API，负责队列／状态、提示拦截、请求构建、控制、续接和错误。',
    '',
    ...maintenanceFooter(maintenance),
  ].join('\n')
}

function renderToolPipeline(): string {
  const maintenance = '人工维护 Mermaid 流程图；准确工具 schema 和事件签名见生成目录'
  return [
    ...generatedHeader('Tool Execution Pipeline'),
    'Built-in executors own raw batch parsing, scheduling, cancellation, and Session call/result logging. This graph shows where their shared invocation pipeline applies policy, hooks, sandboxing, filesystem guards, result rewriting, final-outcome observation, and UI rendering without changing the loop. The `tools/pre-execute` waterfall runs first, monotonic guards run next, and the `tools/execute` and `tools/post-execute` waterfalls follow; the three waterfalls may transform a call. Definition-owned `projectContent` installs prepared content before post-execute; `finalizeContent` and `tools/result` run afterward.',
    '',
    '```mermaid',
    'flowchart TD',
    '  model["Assistant 消息包含工具调用块"]',
    `  toolCall["Session 事件：${mermaidCode('tool/call')}<br/>执行前写入日志"]`,
    '  presentCall["UI 待处理卡片<br/>presentCall(args)"]',
    `  pre["${mermaidCode('tools/pre-execute')} waterfall<br/>钩子、权限、沙箱"]`,
    '  guards["已注册的单调守卫<br/>拒绝或放行；身份不可更改"]',
    '  denied["拒绝或审批未通过<br/>跳过工具主体"]',
    `  approval["${mermaidCode('ctx.approval')} 一次性询问<br/>无人处理或无法回答时拒绝"]`,
    `  around["${mermaidCode('tools/execute')} waterfall<br/>超时、重试、指标（环绕分发）"]`,
    '  toolBody["已注册工具的 execute() 主体"]',
    `  fsGate["${mermaidCode('fs/write-intent')} 或 ${mermaidCode('fs/edit-intent')}<br/>仅限 tool-fs 修改"]`,
    `  owned["工具所属的 Session 事件<br/>${mermaidCode('todo/write')}、${mermaidCode('fs/observed')}、${mermaidCode('hook/invoked')}、${mermaidCode('hook/result')}、${mermaidCode('tool/ptc-dispatch')}"]`,
    '  project["ToolDefinition.projectContent<br/>执行前准备文本和图像"]',
    `  post["${mermaidCode('tools/post-execute')} waterfall<br/>接受、阻止、替换、添加上下文"]`,
    '  normalized["调用流水线规范化<br/>pipeline/result 快照异常转为 isError"]',
    '  finalize["ToolDefinition.finalizeContent<br/>最后一道仅限内容的不变式"]',
    `  final["${mermaidCode('tools/result')} 同步通知<br/>冻结后的权威结果"]`,
    '  context["当前批次 additionalContexts FIFO<br/>在已记录工具结果后注入 user/message"]',
    `  toolResult["Session 事件：${mermaidCode('tool/result')}<br/>唯一面向模型的结果"]`,
    '  allResults["工具批次已完成<br/>tool/result 事件均已记录"]',
    '  presentResult["UI 已完成卡片<br/>presentResult(args, result)"]',
    '  executor["选定的 ToolExecutor.execute<br/>原始批次、Agent、可选日志步骤"]',
    '  model --> executor --> toolCall',
    '  toolCall --> presentCall',
    '  toolCall --> pre',
    '  pre -->|allow| guards',
    '  guards -->|allow| around',
    '  guards -->|deny| denied',
    '  guards -.->|throw| normalized',
    '  around --> toolBody',
    '  pre -->|deny| denied',
    '  pre -->|ask| approval',
    '  approval -->|allowed-once| guards',
    '  approval -->|rejected, cancelled, unavailable| denied',
    '  approval -.->|throw| normalized',
    '  denied --> project',
    '  pre -.->|throw| normalized',
    '  toolBody --> fsGate',
    '  fsGate --> toolBody',
    '  toolBody --> owned',
    '  toolBody --> around',
    '  around --> project',
    '  project --> post',
    '  project -.->|throw| normalized',
    '  around -.->|wrapper throws| normalized',
    '  post -.->|throw| normalized',
    '  post --> finalize',
    '  normalized --> finalize',
    '  finalize --> final',
    '  final --> toolResult',
    '  toolResult --> presentResult',
    '  toolResult --> allResults',
    '  allResults --> context',
    '```',
    '',
    'Filesystem read-before-edit checks stay below `tool-fs` on `fs/*` events. Generic pre/post waterfalls host hooks and approval policy; `ctx.approval` resolves asks before monotonic guards, and owner policy that must not be reordered remains a registered guard. Around-dispatch concerns such as timeouts wrap `tools/execute`. The pipeline losslessly snapshots the candidate result and normalizes a snapshot failure before the visible definition\'s snapshotted `finalizeContent` callback enforces its synchronous content-only invariant. `tools/result` then observes the immutable, lossless-JSON outcome. This lets hooks span tool families without coupling the tools to one policy service. PTC mode sends both the reserved `run_code` transport and its ordered sub-calls through the pipeline; sub-calls carry the parent token, log `tool/ptc-dispatch`, return denials as binding rejections, and omit `additionalContexts` to preserve call/result adjacency.',
    '',
    ...maintenanceFooter(maintenance),
  ].join('\n')
}

function renderDocs(): GraphDoc[] {
  const pkgs = collectPackageGraph(root, GROUP_ORDER, 'gen-doc-graphs')
  const { model } = projectCordisCatalog(root, CORDIS_CATALOG_POLICY)
  const docs: GraphDoc[] = [
    { rel: 'docs/capability-seams.md', content: renderCapabilitySeams(pkgs, model.services) },
    ...APP_EXAMPLES.map(example => ({ rel: example.rel, content: renderAppComposition(example) })),
    { rel: 'docs/event-producer-consumer.md', content: renderEventRelations(pkgs, model.events) },
    { rel: 'docs/agent-lifecycle.md', content: renderLifecycle() },
    { rel: 'docs/tool-execution-pipeline.md', content: renderToolPipeline() },
  ]
  docs.unshift({ rel: 'docs/graph-atlas.md', content: renderIndex(docs) })
  const events = docs.find(doc => doc.rel === 'docs/event-producer-consumer.md')
  if (events !== undefined) {
    docs[docs.indexOf(events)] = spliceGeneratedRegions(events)
  }
  return docs
}

/**
 * Splice generated graph regions into the authored Chinese page.
 */
function spliceGeneratedRegions(doc: GraphDoc): GraphDoc {
  const rel = doc.rel
  let content = readFileSync(resolve(root, rel), 'utf8')
  for (const region of generatedRegions(doc.content)) {
    content = spliceGeneratedRegion(content, region.text)
  }
  return { rel, content }
}

function renderIndex(docs: GraphDoc[]): string {
  const labels: Record<string, string> = {
    'docs/capability-seams.md': '能力 seam 与核心服务',
    'apps/cli/composition.md': 'DSH 基础组合',
    'docs/event-producer-consumer.md': '事件生产方与消费方矩阵',
    'docs/agent-lifecycle.md': 'Agent 轮次与步骤生命周期',
    'docs/tool-execution-pipeline.md': '工具执行流水线',
  }
  const modes: Record<string, string> = {
    'docs/capability-seams.md': '混合生成',
    'apps/cli/composition.md': '混合生成',
    'docs/event-producer-consumer.md': '混合生成',
    'docs/agent-lifecycle.md': '人工维护',
    'docs/tool-execution-pipeline.md': '人工维护',
  }
  const rows = [
    '| [模块依赖图](module-graph.md) | `自动生成` |',
    '| [工具 schema 目录与包映射](tool-catalog.md) | `自动生成` |',
    ...docs.map((doc) => {
      const link = graphIndexLink(doc.rel)
      return `| [${labels[doc.rel] ?? link}](${link}) | \`${modes[doc.rel] ?? 'generated'}\` |`
    }),
  ]
  const maintenance = '混合维护：每个链接页面均标注自动生成、混合生成或人工维护'
  return [
    ...generatedHeader('文档关系图索引'),
    '这些图展示生成目录未呈现的关系，可用于查找包依赖、能力 seam、事件流、模型可调用工具、应用组合和运行时生命周期。准确签名和类型定义见[子系统页面](subsystems/core.md)（类型及生成的 Cordis API 区域）与[工具目录](tool-catalog.md)。',
    '',
    '图索引由 `scripts/gen-doc-graphs.ts` 维护；代码中的生成规则与各页面的维护模式共同定义其更新方式。',
    '',
    '| 图 | 维护方式 |',
    '| --- | --- |',
    ...rows,
    '',
    '运行 `pnpm run gen-doc-graphs` 重新生成；运行 `pnpm run verify-doc-graphs` 检查生成结果是否最新。',
    '',
    ...maintenanceFooter(maintenance),
  ].join('\n')
}

function memoize<A extends readonly unknown[], R>(
  compute: (...args: A) => R,
  key: (...args: A) => string,
  copy: (value: R) => R,
): (...args: A) => R {
  const results = new Map<string, R>()
  return (...args) => {
    const id = key(...args)
    const recorded = results.get(id)
    if (recorded !== undefined) return copy(recorded)
    const value = compute(...args)
    results.set(id, value)
    return copy(value)
  }
}

/**
 * Run read-only analysis with memoized TypeScript filesystem probes.
 *
 * While `run` executes, `fileExists`, `directoryExists`, `realpath`, `readDirectory`,
 * and `getDirectories` on `system` return the first result recorded for each distinct
 * argument list, so every compiler host and config parse built on it, including the
 * Typert programs and the event-relation Program, shares one view of the filesystem.
 * The workspace must not change while `run` executes. A probe that throws records
 * nothing, and array results are copied for each caller. The original methods are
 * restored when `run` returns or throws. The memo patches `system` itself, so `run`
 * must be synchronous and must not call this function again.
 * @param run - read-only analysis that runs under the memo.
 * @param system - TypeScript system whose probes are memoized.
 * @returns the value returned by `run`.
 */
export function withMemoizedFileSystemProbes<T>(run: () => T, system: ts.System = ts.sys): T {
  const probes = ['fileExists', 'directoryExists', 'realpath', 'readDirectory', 'getDirectories'] as const
  const descriptors = probes.map(name => [name, Object.getOwnPropertyDescriptor(system, name)] as const)
  const original: ts.System = { ...system }
  const same = <V>(value: V): V => value
  const copied = (value: string[]): string[] => [...value]
  system.fileExists = memoize((path: string) => original.fileExists(path), path => path, same)
  system.directoryExists = memoize((path: string) => original.directoryExists(path), path => path, same)
  if (original.realpath !== undefined) system.realpath = memoize(original.realpath.bind(original), path => path, same)
  system.readDirectory = memoize(
    (path: string, extensions?: readonly string[], exclude?: readonly string[], include?: readonly string[], depth?: number) =>
      original.readDirectory(path, extensions, exclude, include, depth),
    (path, extensions, exclude, include, depth) => JSON.stringify([path, extensions, exclude, include, depth]),
    copied,
  )
  system.getDirectories = memoize((path: string) => original.getDirectories(path), path => path, copied)
  try {
    return run()
  } finally {
    for (const [name, descriptor] of descriptors) {
      if (descriptor === undefined) Reflect.deleteProperty(system, name)
      else Object.defineProperty(system, name, descriptor)
    }
  }
}

function main(): void {
  // renderDocs reads the workspace only; generated pages are written after the memo is removed.
  const docs = withMemoizedFileSystemProbes(renderDocs)
  if (process.argv.includes('--check')) {
    const stale: string[] = []
    for (const doc of docs) {
      const abs = resolve(root, doc.rel)
      const committed = existsSync(abs) ? readFileSync(abs, 'utf8') : null
      if (committed !== doc.content) stale.push(doc.rel)
    }
    if (stale.length === 0) {
      console.log(`gen-doc-graphs: ${docs.length} graph doc(s) are up to date.`)
      return
    }
    console.error(`gen-doc-graphs: stale graph doc(s): ${stale.join(', ')}. Run \`pnpm run gen-doc-graphs\` and commit the result.`)
    process.exit(1)
  }

  for (const doc of docs) {
    mkdirSync(dirname(resolve(root, doc.rel)), { recursive: true })
    writeFileSync(resolve(root, doc.rel), doc.content)
  }
  console.log(`gen-doc-graphs: wrote ${docs.length} graph doc(s).`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main()
}
