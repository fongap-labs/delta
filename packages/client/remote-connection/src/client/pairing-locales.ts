/** Copy for Remote connection settings and owner approval. */
export const en = {
  'pairing.title': 'Pairing requests',
  'pairing.description': 'Open this app on the other device and request pairing. Compare the codes before approving.',
  'pairing.permission': 'Approval gives that browser full access to this app, including approving other devices.',
  'pairing.code': 'Pairing code',
  'pairing.sourceIp': 'Source IP',
  'pairing.sourceIpUnknown': 'Unknown',
  'pairing.approve': 'Approve',
  'pairing.deny': 'Deny',
  'pairing.retry': 'Retry',
  'pairing.loading': 'Loading pairing requests',
  'pairing.readFailed': 'Could not load requests. Retry to refresh the list.',
  'pairing.approved': 'Request approved',
  'pairing.denied': 'Request denied',
  'pairing.unavailable': 'This request is no longer awaiting approval',
  'pairing.failed': 'Could not confirm your decision. Refresh the list before trying again.',
} as const

/** Keys shared by the pairing dictionaries. */
export type PairingLocaleKey = keyof typeof en

/** Chinese pairing copy. */
export const zh: Record<PairingLocaleKey, string> = {
  'pairing.sourceIp': '来源 IP', 'pairing.sourceIpUnknown': '未知',
  'pairing.title': '配对申请',
  'pairing.description': '在另一台设备上打开此应用并申请配对，核对两端配对码后再批准',
  'pairing.permission': '批准后，该浏览器将获得此应用的完整访问权限，也可以批准其他设备',
  'pairing.code': '配对码', 'pairing.approve': '批准', 'pairing.deny': '拒绝', 'pairing.retry': '重试', 'pairing.loading': '正在加载配对申请',
  'pairing.readFailed': '无法加载申请，请重试以刷新列表', 'pairing.approved': '已批准申请', 'pairing.denied': '已拒绝申请',
  'pairing.unavailable': '此申请已不在待审批状态', 'pairing.failed': '无法确认审批结果，请刷新列表后再试',
}
