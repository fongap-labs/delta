/** Simplified Chinese copy for the session-history search tool. */
export const zh = {
  'searchSessionHistory': {
    'toolSummary': '在显式选择的单个工作区中搜索已索引的事件文本，按相关性返回只读摘录及来源事件信息；不会恢复会话。',
    'workspaceHelp': '必须提供来自 list_workspace 的工作区 ID。搜索范围不会超出该工作区。',
    'queryHelp': '字面全文查询。需要已启用的会话历史搜索提供方。',
    'archiveHelp': '为 true 时仅搜索已归档的工作区成员；否则仅搜索未归档成员。默认 false。',
    'limitHelp': '返回匹配会话的最大数量，范围为 1 至 {maximum}。默认 {default}。',
    'sequenceHelp': '匹配源事件的序号。',
    'surfaceHelp': '事件是当前、已遮蔽还是仅存在于日志中。',
    'timeHelp': '源事件的 ISO 8601 时间。',
    'excerptHelp': '有长度上限的纯文本摘录，最多 {maximum} 个 Unicode 码点。',
    'callHeading': '搜索会话历史',
  },
}
