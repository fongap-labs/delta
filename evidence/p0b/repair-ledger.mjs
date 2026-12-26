/**
 * P0B ledger title repair: reconstruct readable Chinese titles for garbled
 * entries from authoritative PR titles, test entries, and commands.
 * Preserves every non-name byte and stores the original garbled values.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')
const LEDGER = resolve(ROOT, 'task-handoff.json')
const BASELINE = resolve(import.meta.dirname, 'ledger-garbled-baseline.json')

const RECONSTRUCTED = {
  G28: '统一 Delta 蓝色品牌标识与图标生成链路（Token、WCAG、Logo PNG/ICO、Web/PWA）',
  G29: '修复打包桌面应用缺失 shell 主题样式表与 @electron/notarize 签名集成',
  G30: '验证桌面本地打包清单与产物内容一致性',
  G31: '验证账户设置中的访问撤销与权限回收',
  G32: '统一侧边栏样式 Token 与 Windows/macOS/Linux 平台外观适配',
  G33: '统一聊天侧栏与通用设置样式并收敛 ui-sidebar/ui-settings-general 主题',
  G34: '规范 Web 请求 User-Agent 与 DELTA_RELEASE_VERSION 版本标识',
  G35: '统一账户通知组件与客户端组件装配规范',
  G36: '加固 Web HTTP 获取防止 DNS rebinding 与地址策略绕过',
  G37: '完善插件管理界面组件与 Delta 品牌呈现',
  G39: '统一 DeepSeek LLM 目录与 Delta 产品身份请求头标识',
  G40: '校验权限预设投影与 Agent Loop 策略联动',
  G41: '修正 Agent Loop 恢复语义与工具未启动错误投影',
  G42: '规范 Agent 预设技能与工作树清单目录',
  G43: '验证 ACP 一次性权限审批（allow-once / reject-once）投影',
  G44: '生成并校验会话持久化目录清单',
  G45: '验证插件市场工具发现与调用',
  G46: '验证插件管理器对 pnpm 被忽略构建脚本的安全处理',
  G47: '生成并校验第三方许可证声明',
  G48: '验证桌面 Office 能力随包装配与交付',
  G49: '校验客户端 TypeScript 配置与项目引用约束',
  G50: '验证 SDK 服务端会话恢复与权限沙箱审批策略',
  G51: '校验插件市场配置项与启用策略',
  G52: '完善右侧栏展开按钮与 Tooltip 可访问性',
  G53: '校验文档规范与 vendor/hmr 到 boot/hmr 的归属约束',
  G54: '校验重复工具提醒守卫的次数阈值与提示行为',
  G55: '验证客户端测试运行时装配与官方品牌模块',
  G56: '校验 Web 地址策略与模块图/文档图访问边界',
  G57: '验证主运行时 Python 裁剪与 ASAR unpacked 放置策略',
  G58: '加固插件市场私有仓库地址策略与 DNS 校验',
  G59: '验证 Windows AppContainer 网络与 ACL 沙箱隔离（exit 10/20）',
}

const raw = readFileSync(LEDGER, 'utf8')
const parsed = JSON.parse(raw)
const originals = parsed.tasks
  .filter(task => typeof task.name === 'string' && task.name.includes('?????'))
  .map(task => ({
    id: task.id,
    garbled_name: task.name,
    status: task.status,
    pr: task.pr?.number ?? null,
    acceptance_test_entries: (task.acceptance ?? []).map(item => item.test_entry).filter(Boolean),
    reconstructed_name: RECONSTRUCTED[task.id] ?? null,
  }))

const missing = originals.filter(item => !item.reconstructed_name)
if (missing.length > 0) throw new Error(`missing reconstruction for: ${missing.map(x => x.id).join(', ')}`)
writeFileSync(BASELINE, `${JSON.stringify(originals, null, 2)}\n`, 'utf8')

const lines = raw.split('\n')
let currentId = null
let replaced = 0
for (let index = 0; index < lines.length; index += 1) {
  const idMatch = /^      "id": "([^"]+)",?$/.exec(lines[index])
  if (idMatch) currentId = idMatch[1]
  const nameMatch = /^      ("name": )"([^"]*)"(,?)$/.exec(lines[index])
  if (nameMatch && currentId && Object.hasOwn(RECONSTRUCTED, currentId) && nameMatch[2].includes('?????')) {
    lines[index] = `      ${nameMatch[1]}${JSON.stringify(RECONSTRUCTED[currentId])}${nameMatch[3]}`
    replaced += 1
    currentId = null
  }
}

if (replaced !== originals.length) {
  throw new Error(`expected ${originals.length} replacements, got ${replaced}`)
}
const next = lines.join('\n')
const reparsed = JSON.parse(next)
if (reparsed.tasks.length !== parsed.tasks.length) throw new Error('task count changed')
writeFileSync(LEDGER, next, 'utf8')
console.log(`P0B ledger repair: ${replaced} titles reconstructed, ${reparsed.tasks.length} tasks preserved`)
