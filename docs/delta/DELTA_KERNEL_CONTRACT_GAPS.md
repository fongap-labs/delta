# Delta 内核契约覆盖与最小适配缺口

桌面仅保留 DSH 原生 Web UI。ACP 用于内核适配，无法直接替代原界面的完整协议。下表涉及 `delta-ui` 的内容为已撤销的自建前端方案，能力缺口仍需在原界面的服务端边界验证。

## 一、证据口径

- 仓库证据路径相对当前工作目录；锁定包证据路径相对 `.work/evidence/dsh-v0.4.0-rc.1/node_modules/@deepseek-ai/`，均来自 `engine/lock.json` 锁定的 DSH `0.4.0-rc.1` 源码树。
- 只写实际查到的符号与行号；未在源码中确认的一律写 `UNVERIFIED`，不推定 ACP 或未来 DAH 的能力。
- “最小适配”指为把内核能力映射到 `docs/delta/DELTA_PRODUCT_API_V0.md` 所必须增加的薄层，不包含重写内核或界面。

## 二、潜在能力 → 最小适配对照表

| 能力 | ACP 覆盖情况 | 证据 | 需要的最小适配 | 第一切片需要 | 计划阶段 |
|---|---|---|---|---|---|
| 会话创建与提交 | partial | `dsh-acp/src/index.ts:384,389`（`session/new`、`session/prompt`）；`dsh-acp/README.md:114`（单会话单在途 prompt）；`packages/delta-runtime/src/acp-client.mjs:72-86` | 补齐产品 `requestId` 幂等、`runId` 与持久受理 `seq` 的映射 | 是 | P2 |
| 取消 | covered | `dsh-acp/src/index.ts:367,390`（`session/cancel`）；`dsh-acp/README.md:72`（取消在途 prompt）；`acp-client.mjs:88-92` | 等待终态并映射为 `run.state` 终态；清理孤儿进程 | 是 | P2 |
| 权限审批（含拒绝/撤权） | partial（一次性裁决；无撤权） | `dsh-acp/README.md:74`（一次性 allow/reject）；`dsh-acp/src/index.ts:379-390`（无撤权方法）；`acp-client.mjs:206-227`（取消时返回 `cancelled`）；补丁 06 权限请求携带工具名/原因元数据；`DshWebAcpKernel` 经 ProductCore 登记并呈现到原生 Web 审批瀑布 | 产品层补 `operationHash`、过期与 `allow_once/deny/cancel` 统一裁决；可撤权适配器须实现 `approval.revoke=supported` 与 `revokeGrant({ grantId }) → { revoked: true, grantId }`，核心先本地撤权并校验内核确认，失败关闭；锁定 DSH ACP 声明 `unsupported` 且负向拒绝 `revokeGrant`，执行权仍归宿主与 DSH 沙箱。Web 宿主仅对 ACP 持有会话走 ProductCore 闭环，非 ACP/已恢复会话仍由原审批瀑布直接裁决 | 是（一次性裁决）；DSH 撤权否 | P4 已声明、契约验证与 Web ACP 会话闭环 |
| 会话历史分页与持久 seq | partial（Delta 只读扩展） | `dsh-acp/README.md:68`（原生 `session/resume` 不重放旧更新）；`engine/dsh-patches/0.4.0-rc.1/06-acp-persisted-history.json`（只读打开 `sessionPersistence`，投影提交后记录） | 已由受控扩展实现列表、只读投影、连续产品序号和恢复后继续对话；其他 ACP 服务器自动报告不支持 | 是 | P4 已实现 |
| 流式消息与工具实时事件 | partial | Web 与补丁 06 的 ACP 扩展均从 `agent/assistant-stream` 获取实时帧；ACP 仅转发 `text-delta`，按会话 revision 去重 | 标准 ACP `assistantUpdates` 仍来自提交消息。实时游标与持久历史独立，未实现实时工具帧及跨进程实时回放 | 是（committed）；delta 可选 | P4 |
| 队列 / steer | partial（产品 FIFO 队列；ACP 扩展文本 steer 与 Web Inbox 编辑） | `packages/delta-core/src/index.mjs`（内存 FIFO、终态派发、16 条上限）；补丁 06 `delta/session/steer` 与 Web 兼容 `delta/session/queue/add|update|resume`（原生 `agent.steer()`/`followup()`/Inbox 编辑与移除/`agent.wake()`，仅活动回合文本） | `session.queue=supported` 由 `ProductCore` 管理；协商成功后 `session.steer=supported`，拒绝非活动/取消/过期运行与改载荷重复请求；`tool.queueSteer=unsupported` 仍为 `unsupported`，Web 原生队列 UI 点击与排队图片/附件仍待迁移验收 | 否 | P4 已实现队列、文本 steer 与 Web Inbox 扩展 |
| 富工具呈现元数据 | not-covered | `dsh-acp/README.md:32,100`（刻意省略 DSH presentation cards、plans、todos、terminal views） | 只定义产品通用工具卡片；确需富呈现时由适配层翻译允许字段，不让 delta-ui 读 DSH 类型 | 否 | P4 |
| 能力发现 | partial | `dsh-acp/src/index.ts:186-189`（`initialize` 宣告 `agentCapabilities`）；`dsh-api-remotes/src/client/index.ts:202`（Host capabilities 显式选择） | 由实际装配服务 + ACP initialize 合成产品能力表；能力状态不代替权限 | 是 | P2 |
| 工作区 / 文件 / 终端 | not-covered | `dsh-acp/README.md:84,175`（不支持 terminals、client filesystem operations、additional directories）；`acp-client.mjs:65-67`（`fs` 与 `terminal` 均为 false） | 以产品 workspace/file/terminal 能力经宿主与内核沙箱暴露；缺则 `unsupported` | 否 | P4 |
| 模型配置与凭据 | partial | ACP `session/set_config_option` 与原生 Web `selectModel` 均通过回环模型切换、请求路由及各自重启恢复；ACP 拒绝非法值，Web 隐藏未配置凭据的模型 | Web 真实选择失败提示、跨端接续与外部模型推理仍待验收；凭据不进日志、诊断或 ACP 元数据 | 否 | P4 |
| 插件 | UNVERIFIED | `dsh-acp/README.md:32,175`（标准 ACP v1 表面不含交互式扩展，但未逐文件审计插件生命周期在 ACP 上的全部边界）；`scripts/verify-dsh-web-profile.mjs:36-80`（当前 Web profile 已排除插件管理与市场） | v0 与 P2 不接插件；P5 先定产品扩展契约，再逐项验证 | 否 | P5 |
| MCP / Skills | partial | `dsh-acp/src/index.ts:187`（`mcpCapabilities.http: true`）；`dsh-acp/README.md:84`（stdio/HTTP MCP 条目）；ACP README 未声明 Skills | MCP 以能力声明与宿主授权接入；Skills 作为工具/能力来源另行适配 | 否 | P5 |
| A2A | UNVERIFIED | 锁定 `@deepseek-ai` 包清单中未发现 A2A 包，ACP README 未提供 A2A 绑定；未做全仓 A2A 实现审计 | 仅保留外部可选边界，P0/P2 不实现 | 否 | P5 |
| 本机回环认证 | not-covered | `dsh-acp/src/index.ts:379-390`（ACP 使用 stdio，无 HTTP 回环认证方法）；`dsh-host-authentication-token/src/index.ts:10,82`（`browserDeviceIdentity`）；`dsh-host-webserver/src/index.ts:69`（peer 身份） | Desktop 优先 preload/IPC；若需回环 HTTP，由产品签发启动期令牌，不产生浏览器设备身份或 Client Hints | 是（桌面接入方式） | P2 / P3 |

## 三、UNVERIFIED 清单

1. 插件生命周期在 ACP 上的完整覆盖边界（未逐文件审计 `dsh-acp` 与 `dsh-plugin-manager` 的全部交互）。
2. A2A 在锁定 DSH 包中的实现或绑定（未发现包，未做全仓审计）。
3. DAH 内核能力矩阵与 ACP 服务能力（当前仓库无 DAH 源码；按架构图保持虚线，仅用假内核验证契约）。
4. DAH 侧审批撤权、会话历史、插件兼容与设备身份行为（同上，无实现可查）。

## 四、边界结论

- ACP 已覆盖会话创建/提交、取消、一次性权限、有限配置与 committed 语义更新，适合作为内核边界的优先协议。
- 2026-12-27 后续实现已修正 ACP `submitPrompt` 的受理语义：本地校验后立即返回 `runId`/`acceptedSeq`，失败通过 `error` 与 `failed` 终态事件回报；`ProductCore` 增加载荷绑定幂等、全局唯一创建键、按会话隔离且确定性派生的运行标识、去重与缺口严格校验。2026-12-28 桌面 DSH Web 路径新增原生兼容操作白名单，经同进程 `ProductCore` 和单一 `DshWebKernelAdapter` 进入原 DSH 控制器；没有另启 ACP 内核。Headless 不加载 UI，经 JSON Lines 使用标准 ProductCore API。
- 2026-12-29 后续生产切片：`DshWebKernelAdapter` 在锁定 `web` profile 内装配 `DshWebAcpKernel`，对新建 ACP 会话（含显式 `agentPreset`、活跃/持久化空白会话复用与显式 `sessionId` 创建）及经懒加载接管的已持久化普通会话使用标准 ACP `session/new`、`session/resume`、`session/prompt`（文本与图片内容块）、`session/cancel`、`session/set_config_option`、`session/request_permission`，并通过受控 Web 兼容 ACP 扩展承载 `renameSession`、`updateQueue`、`resumeQueue`、`getAttachment` 与活动回合的 Inbox 排队/steer（8/20 项操作已迁移，且变更操作可接管重启后的普通会话；历史投影上限 10,000 条，无法接管时回退宿主兼容）；其余 12 项只读投影/控制流/分叉仍走宿主兼容回退。补丁 06 的 Web 兼容开关仅为同进程 Web 宿主启用默认/显式 preset 挂载、持久 Web `rpcId` 来源、`externalApprovals` opt-out、默认模型保存、取消保留 Inbox、空白会话复用、队列/重命名/附件扩展与权限请求标题/原因元数据，标准 stdio ACP 保持原语义。ACP 持有会话的审批已接入 ProductCore 闭环（`approval.request` 登记、一次性授权校验、宿主原生审批瀑布呈现、裁决回传 ACP、超时/失败关闭）；`operationHash` 绑定从 `tool_call` 通知记录的真实工具参数，缺参数直接拒绝，`verifyGrant` 抛错时 pending 以 `cancelled` 结算；真实 Web profile 集成测试验证允许分支真实执行工具、拒绝分支零副作用，但 Electron/browser 原生审批面板点击尚未实机验收；非 ACP/已恢复但无法接管会话仍走原生审批瀑布。完整 ACP 替换、分叉与全量事件等价仍未完成。
- `06-acp-persisted-history.json` 新增 `delta/session/history` 只读投影并经 `sessionPersistence.open(id, "read")` 读取真实落盘日志；`listSessions` 合并本地活动与 ACP 持久会话，`getSession` 可离线投影已持久化会话，`resumeSession` 使用 ACP 原生恢复激活。历史回放密集编号仅包含提交后的消息/工具/终态，不包含审批动作或内部提示；真实 DSH 跨进程回归已通过。扩展依赖摘要校验的 DSH 补丁，其他 ACP 服务器自动报告 `session.persistedReplay=unsupported`。
- 历史分页与 Web 原生富事件、队列/steer、富工具呈现、工作区/文件/终端尚未与 ACP 可替换契约统一；撤权已增加可替换适配器契约（核心先本地撤销并校验适配器确认），但锁定 DSH ACP 仍无实际撤权方法。Web 扩展与 ACP 最小契约的差异由各适配层明确声明，不扩散到唯一原生界面。
- DAH 未接入前不宣称任何 DAH 兼容性；当前没有 DAH 源码或已授权运行入口。Docker 与容器验收因缺少实现和本机 Docker 环境保持阻塞；同契约测试只证明产品边界、假内核和锁定 DSH 的已测部分。
