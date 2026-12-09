/** `settings.permission` namespace dictionaries (the Permission row's copy). */

/** Locale namespace shared by both current-session permission pickers. */
export const PERMISSION_ACCESS_NS = 'permission.access'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'title': '权限',
  'description': '选择新会话的默认权限模式',
  'loading': '加载中',
  'unavailable': '不可用',
  'preset.requestApproval': '请求批准',
  'preset.helpMeApprove': '帮我批准',
  'preset.fullAccess': '完全权限',
  'confirm.title': '确认启用完全权限？',
  'confirm.description': '完全权限会关闭操作审批，并允许智能体访问工作区之外的文件及执行外部命令。仅在你信任当前任务时启用。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全权限',
} satisfies Record<string, string>

/** The settings.permission namespace key union. */
export type PermissionSettingsKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'title': 'Permission',
  'description': 'Choose the default permission mode for new sessions',
  'loading': 'Loading',
  'unavailable': 'Unavailable',
  'preset.requestApproval': 'Request approval',
  'preset.helpMeApprove': 'Help me approve',
  'preset.fullAccess': 'Full access',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'Full access disables operation approvals and lets the agent access files outside the workspace and run external commands. Enable it only when you trust the current task.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
} satisfies Record<PermissionSettingsKey, string>

/** Simplified Chinese dictionary for the current-session popup gate. */
export const accessZh = {
  'mode': '访问模式，当前：{name}',
  'close': '关闭',
  'preset.requestApproval': '请求批准',
  'preset.requestApproval.description': '每次工具调用执行前都需要你批准；允许一次或选择在当前会话内允许同类操作。',
  'preset.helpMeApprove': '帮我批准',
  'preset.helpMeApprove.description': '工作区内的常规操作会自动执行；需要更高权限的敏感操作仍会请求批准。',
  'preset.fullAccess': '完全权限',
  'preset.fullAccess.description': '操作无需逐次确认，并可访问工作区之外的资源。',
  'confirm.title': '确认启用完全权限？',
  'confirm.description': '完全权限会关闭操作审批，并允许智能体访问工作区之外的文件及执行外部命令。仅在你信任当前任务时启用。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全权限',
  'auto.label': '自动审查',
  'auto.badge': 'EXP',
  'auto.description': '无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。',
  'auto.confirm.title': '确认启用自动审查（实验）？',
  'auto.confirm.description': '自动审查不使用沙箱。每次原生工具调用和 PTC 内层调用前，都会由与当前 agent 相同的模型进行审查；审查拒绝的调用由你批准或拒绝。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 token。',
  'auto.confirm.acknowledge': '我已了解这些风险，并愿意继续',
  'auto.confirm.enable': '启用自动审查',
} satisfies Record<string, string>

/** Current-session popup-gate key union. */
export type PermissionAccessKey = keyof typeof accessZh

/** English dictionary for the current-session popup gate. */
export const accessEn = {
  'mode': 'Access mode, current: {name}',
  'close': 'Close',
  'preset.requestApproval': 'Request approval',
  'preset.requestApproval.description': 'Approve each tool call before it runs; allow once or allow the same operation class for this session.',
  'preset.helpMeApprove': 'Help me approve',
  'preset.helpMeApprove.description': 'Routine operations inside the workspace run automatically; sensitive actions that need more access still ask.',
  'preset.fullAccess': 'Full access',
  'preset.fullAccess.description': 'Operations run without individual prompts and can access resources outside the workspace.',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'Full access disables operation approvals and lets the agent access files outside the workspace and run external commands. Enable it only when you trust the current task.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
  'auto.label': 'Auto review',
  'auto.badge': 'EXP',
  'auto.description': 'Run without a sandbox after an experimental same-model review of every native tool call and PTC inner call.',
  'auto.confirm.title': 'Enable Auto review (experimental)?',
  'auto.confirm.description': 'Auto review runs without a sandbox. Before every native tool call and PTC inner call, the same model as the current agent reviews whether to allow it; you approve or reject each call it denies. This feature is experimental, can falsely allow or deny actions, and uses additional tokens.',
  'auto.confirm.acknowledge': 'I understand these risks and want to continue',
  'auto.confirm.enable': 'Enable Auto review',
} satisfies Record<PermissionAccessKey, string>
