状态：Draft v0，部分核心与适配器已实现。桌面唯一界面为锁定候选中经审查裁剪的 DSH 原生 Web UI。原界面通过现有 Remote 协议访问会话操作；Headless 通过 JSON Lines 调用 ProductCore。两者共用操作绑定层，扩展参数和返回事件仍按各自协议处理。

### 已实现的边界

- 共享事件契约位于 `packages/delta-core/src/{contract,events}.mjs`：`createProductEvent`/`validateProductEvent` 被实时 ACP 适配器、持久历史投影、原生 Web 只读投影和 `ProductCore` 共用；已知事件缺失必需字段、非法运行终态或错误时间戳在进入状态与通知订阅者前拒绝，未知可选事件保持前向兼容。事件编号、契约版本与幂等规则不因传输不同而改写。
- 产品传输统一：`createInProcessProductClient` 与 `createChannelProductClient` 的方法白名单包含 `resumeSession`、`queuePrompt`、`revokeGrant`、`getConfigOptions` 与 `setConfigOption`；通道宿主通过 `invokeProductMethod` 映射参数。传输回归验证进程内恢复、队列在终态后自动派发下一条及队列幂等，未经白名单的方法返回错误。
- 原生 Web 会话控制器通过只读 `projectHistoryPage` 将 `SessionEventsPage` 投影为共享产品事件；原生浏览器协议形状保持原样。非普通会话地址、畸形页面/记录、重复或倒序序号均拒绝，不暴露历史审批动作或内部推理。
- 窗口只消费 `createDesktopSession()` 提供的启动、停止、受信地址和退出通知。Web 内核进程归桌面会话管理；重复启动聚焦已有窗口，关闭最后一个窗口释放该内核。
- `bindSessionOperations()` 只公开已声明的方法。原生 Web 构建时通过 `bindWebSession()` 绑定 20 项操作，包括会话列表、搜索、发送、取消、模型选择、历史、队列和状态订阅。原生服务端在绑定层外保留调用者身份、资源过滤、参数校验与审批事件。没有增加前端私有 RPC、二次登录、另一份会话库或并行 ACP 进程。
- `--product-headless` 单独启动 ACP 适配器。`submitPrompt` 在本地校验通过后立即返回 `runId` 与 `acceptedSeq`；ACP 没有独立受理回执，后续失败通过 `error` 与终态 `failed` 事件回报，取消等待真实终态。对锁定 DSH 候选的受控只读扩展启用 `session.persistedReplay`：已落盘会话在重启后可经 `listSessions`、`getSession` 投影，并以 `resumeSession` 激活后继续对话。回放只包含提交后的用户/助手文本、工具调用/结果与回合终态，不恢复可操作审批；无扩展的后端自动报告不支持。基础操作名称相同，但 Web 扩展参数和返回事件仍按各自协议处理。

## 决策：保留 DSH UI，内核走 Delta 边界

- 保留 DSH 原生界面和它现有的界面协议；不恢复已撤销的 Delta 自建 UI，不增加第二套生产内核。
- 界面协议由 Delta 维护的兼容层接收，再调用 `ProductCore` 和一个已选内核适配器。DSH 的内部命令、会话对象和 ACP 字段只能留在对应适配器里，不能成为界面或产品核心的依赖。
- 工作区、终端、插件管理等本机功能属于宿主能力，不假装它们是内核功能；仍通过单独的受控宿主接口提供。
- 一个桌面实例只运行一个内核。不得同时启动 DSH Web 内核和另一个 ACP 内核来冒充解耦。
- **当前状态：内核执行路径已部分切换到同进程 ACP，完整解耦未完成。** 桌面仍只启动 DSH `web` profile；`createRuntimeEnvironment()` 将本地适配器模块路径注入 Web 子进程，锁定补丁在原生会话控制器初始化时装配同进程 `ProductCore + DshWebKernelAdapter`，20 项原生操作均经 ProductCore 的固定白名单进入唯一适配器。生产运行时通过 `config.stream` 在同进程挂载锁定 `dsh-acp`，为全新普通会话以及显式 `agentPreset`/空白会话复用（含显式 `sessionId` 创建）提供标准 ACP `session/new`、`session/prompt`（文本与图片内容块）、`session/cancel`、`session/set_config_option` 与 `session/request_permission`（`createSession`、`submitPrompt`、`cancel`、`selectModel`），并通过受控 Web 兼容 ACP 扩展接入 `renameSession`、`updateQueue`、`resumeQueue`、`getAttachment`、`historyPage`（DSH 会话标题服务、Agent Inbox 队列编辑/移除/steer/恢复、取消保留队列、存储图片附件读取），共 9 项已迁移；重启后的已持久化普通会话在首次变更操作时经 ACP `session/resume` 懒加载接管（历史投影上限 10,000 条，失败/已活跃/子代理时回退宿主兼容）。ACP 持有会话的审批已接入 ProductCore 闭环：ACP 权限请求经 `DshAcpAdapter` 仅从先行的 `tool_call` 通知记录实际工具参数并计算 `operationHash`；工具名与记录冲突或记录缺少可信工具名、权限请求所有显式参数别名逐一校验并与记录一致（仅接受非空对象）、仅有权限请求参数而无先行记录、后续更新冲突、调用 ID 缺失或 grant 校验失败均 fail-closed 取消。`approval.request` ProductEvent，ProductCore 登记并校验一次性授权（绑定 `runId`/`operationHash`，哈希绑定从 `tool_call` 通知记录的实际工具参数），Web 宿主以不带 `callId` 的合成 `approval/request` 瀑布呈现到原生 Web UI 审批面板，用户裁决再经 `ProductCore.resolveApproval` 回传 ACP；无可用呈现/超时/授权校验失败均 fail-closed 取消。其余 11 项只读投影/控制流/分叉仍回退到原 DSH Web 宿主兼容路径；非 ACP/无法接管会话的审批仍直接走原 DSH 审批瀑布。没有启动第二个内核进程，也没有改变 UI；完整 ACP 替换、原生 Web 全量事件/审批交互实机点击与剩余 11 项操作等价仍未完成。历史 Windows staging `.work/dsh-ui-product-core-stage-13` 从 `.work/dsh-runtime-web-acp-11` 组装（84,457 项）；原生 Electron smoke（`--skip-terminal-input`）验证新品牌 favicon（26,459 字节）、模型逐段流式与模型切换、工作区、Browser、插件页、Creator 草稿和终端 UI/输入接管通过，`visibleBeforeFinish=3`、`secondSessionDefaultReset=true`、四阶段内核进程均仅 1 个 `web` profile、renderer error 0；终端命令未输入/执行。持久化会话目录为 ACP 铸造的原始 UUID，`native-restart-smoke` 验证会话与模型恢复（`restored=true, modelRestored=true, fromAcp=false, rendererErrors=0`；恢复后会话仍走宿主兼容）、`native-launcher-smoke` 验证 `Delta` 窗口/图标且无控制台和残留进程 0。网络与渲染证据限定为 CDP 接入后所选 renderer 的观察窗口：外部 Host 0、renderer error 0，不证明接入前或其他进程的全程网络状态；Electron 正常退出。

### 原生 Web 协议兼容面

- `ProductCore.invokeWebSessionOperation(method, ...args)` 只接受 `WEB_SESSION_METHODS` 固定名单，并要求适配器声明 `web.session.operations=supported`。异步流在 ProductCore 生命周期结束后拒绝继续交付；未声明的方法拒绝。
- `DshWebKernelAdapter` 是当前实际装配的 Web 适配器：它把 DSH 原生协议参数/返回值封装在 adapter 目录内。存在 Cordis 宿主上下文时创建 `DshWebAcpKernel`，将全新/显式 preset/空白复用创建的 ACP 会话及经懒加载接管（`session/resume`）的已持久化普通会话的创建、文本/图片发送、取消、模型配置、重命名、队列编辑/移除/steer/恢复、存储图片附件读取、历史页分页与审批裁决路由到同进程 ACP/ProductCore；其余 11 项只读投影/控制流/分叉操作或无法接管的会话调用原 Web 兼容实现，不启动第二进程。原生 Remote 的调用者身份、资源过滤和请求校验保持原位。测试适配器可替换它而不改 Remote/UI。
- 这条兼容面用于保留上游 Web 协议，不冒充标准 `ProductCore` 操作集已经完整等价。当前尚未把原生 Web 事件、审批、队列、模型等语义全部转换为标准 ProductEvent/ACP；未来切换到 ACP 前仍须逐项实现和验收，不能并行启动 ACP 来伪装替换。

### Web 操作到锁定 ACP 的兼容矩阵（2026-12-29）

锁定 DSH ACP 支持同进程 `config.stream` 注入；ACP SDK client 可通过配对 Streams 接入，`DshAcpAdapter.clientFactory` 能承载请求、通知和连接关闭。2026-12-29 起生产 Web 进程默认挂载该桥：标准 ACP 已承载全新会话的 `createSession`、`submitPrompt`（文本与图片内容块；活动回合的排队/steer 走受控 ACP Inbox 扩展）、`cancel`、`selectModel` 与 `session/request_permission`，受控 Web 兼容 ACP 扩展承载 `renameSession`、`updateQueue`、`resumeQueue`、`getAttachment`、`historyPage`；锁定补丁 06 增加 Web 兼容开关（默认 preset 挂载、Web 来源 `rpcId`、外部审批 opt-out、默认模型持久化、取消保留 Inbox、队列/重命名/附件扩展、权限请求标题与原因元数据）。以下矩阵用于记录剩余缺口；未关闭前不得宣称完整解耦：

| 原生 Web 操作 | ACP 对应面 | 兼容缺口 / 当前结论 |
|---|---|---|
| `listSessions` | `session/list` | 已迁移 ACP 会话列表仅保留宿主兼容实现；ACP 列表不等价 Web 标题、工作区及摘要。 |
| `searchSessions` | 无 | 需产品搜索接口或显式保留的只读产品查询服务。 |
| `createSession` | `session/new`（含 `_meta` 扩展） | 已迁移：支持 `cwd`/`workspaceId` 工作区挂接、默认与显式 `agentPreset`、空白会话复用（活跃/持久化空白会话及显式 `sessionId` 新建）；archived/非本工作区/已有轮次的命名会话按宿主语义新建返回新 ID。 |
| `submitPrompt` | `session/prompt` | 已支持文本与图片内容块、`delta/webPrompt` 来源与活动回合 Inbox 排队/文本 steer；活动回合排队图片、空提示 retry、文件收据与完整附件准入语义未迁移。 |
| `cancel` | `session/cancel` | 已迁移；Web 兼容模式保留 Inbox，经 ACP 终态映射取消确认。 |
| `selectModel` | `session/set_config_option` | 已迁移会话模型/推理选项与默认模型持久化；凭据过滤与跨端接续验证边界不变。 |
| `renameSession` | 受控 `delta/session/rename` | 已迁移；调用 DSH `sessionTitle` 服务，空标题映射 `session/title-invalid`。 |
| `forkSession` | ACP unstable `session/fork` | 锁定 DSH ACP 未注册该 handler；原生 Web 还允许精确 `atSeq` 事件切口，ACP fork 请求没有该字段。仍走宿主兼容，不能宣称语义等价。 |
| `getAttachment` | 受控 `delta/session/attachment` | 已迁移存储图片读取（`attachments.readImage` 返回引用与 base64）；文件收据/非图片附件未迁移。 |
| `updateQueue` | 受控 `delta/session/queue/update` | 已迁移；操作 DSH Agent Inbox 的 edit（仅文本）/remove/steer。 |
| `resumeQueue` | 受控 `delta/session/queue/resume` | 已迁移；调用 `agent.wake()` 恢复待处理 Inbox。 |
| `historyPage` | Web 兼容模式的 Delta `delta/session/history` 扩展 | 已迁移 ACP 持有且宿主确认空闲/无待处理队列的普通会话；单一只读快照保留原始事件字段，按 Web 原生 `throughSeq`、`beforeSeq`、`maxMessages`、`turnWindow` 重建页面。非 ACP、活动/排队、超 10,000 条、序号不连续或不支持的请求回退原生宿主。 |
| `observeEvent` | `session/update` | ACP 更新不是完整持久 Web 事件，不能直接互换。 |
| `observeProjections` | 无 | 缺 DSH Projection 订阅扩展。 |
| `projections` | 无 | 缺 Web 投影快照扩展。 |
| `getSession` | `session/list` 的有限元数据 | 缺 Web 完整状态快照和投影。 |
| `observeState` | 无 | 缺 Web 执行/待输入状态订阅扩展。 |
| `wait` | `session/prompt`/`session/update` 的运行终态 | run 终态不足以生成原生 wait 的完整状态、pending-input/queue、timeout 与 abort 语义及按 `afterSeq`/`maxMessages` 截取的 assistant 输出；ACP 会话仍回退宿主。 |
| `follow` | `session/update` 与 Delta `delta/session/text` | 可传文本/部分工具更新；需验证原生流帧、取消、历史切口及恢复一致性。 |
| `control` | 无 | 缺 Web 控制基线与 Projection 事件流等价接口。 |

ACP `session/request_permission` 已接入 ACP 持有会话的 ProductCore 审批闭环：受控补丁在权限请求中携带工具名与原因元数据，并预置 ACP 审批处理优先于宿主转发；`DshAcpAdapter` 仅从先行的 `tool_call` 通知记录实际工具参数并计算 `operationHash`；工具名必须来自先行 `tool_call` 的可信非空 title，permission 自带名称不能补绑定；permission 所有显式 rawInput/raw_input/arguments 逐一校验且只接受与记录一致的非空对象，无先行记录、参数或工具名冲突更新、调用 ID 缺失或 grant 校验失败均 fail-closed 取消。`approval.request` ProductEvent，ProductCore 登记 pending 并签发绑定 `runId`/`operationHash` 的一次性授权，Web 宿主通过不带 `callId` 的合成 `approval/request` 瀑布把请求呈现到原生 Web UI 审批面板；面板裁决经 `ProductCore.resolveApproval` 映射为 ACP `allow_once`/`reject_once`/`cancelled`，授权校验失败、宿主不可用或超时均 fail-closed 取消；`operationHash` 绑定从 `tool_call` 通知记录的真实工具参数（缺参数直接取消）。`adapter.test.mjs` 的审批用例证明不同参数哈希不同，且 `verifyGrant` 抛错时 pending 以 `cancelled` 结算不悬挂。真实锁定 Web profile 集成测试用预置测试应答器模拟原生面板（覆盖允许执行工具与拒绝零副作用），Electron/browser 原生面板点击尚未实机验证；非 ACP/已恢复会话的审批仍直接走原 DSH 审批瀑布。`externalApprovals` 仅保留为显式 opt-out，生产接线未启用。未完成对应项前不得将 Web 适配器标为 ACP 替换完成。

### 2026-12-29 生产 ACP 切片验收边界

- 已切换到同进程 ACP 的操作（新建 ACP 会话及经懒加载接管的已持久化普通会话）：`createSession`（工作区挂接、默认/显式 `agentPreset`、活跃与持久化空白会话复用、显式 `sessionId` 新建）、`submitPrompt`（文本与图片内容块；活动回合的排队与文本 steer 经 `delta/session/queue/add` 写入 DSH Agent Inbox；活动回合排队图片 fail-closed 拒绝）、`cancel`（Web 兼容模式保留 Inbox）、`selectModel`（含 `reasoning_effort` 与默认模型持久化）、`renameSession`（`delta/session/rename`→`sessionTitle` 服务）、`updateQueue`（`delta/session/queue/update`，edit/remove/steer）、`resumeQueue`（`delta/session/queue/resume`→`agent.wake()`）、`getAttachment`（`delta/session/attachment`→`attachments.readImage` 返回存储引用与 base64）。ACP 会话可由原生 Web `list/state/history/projections/follow` 观察，`projectHistoryPage` 仍输出共享产品事件；`historyPage` 通过受控 `delta/session/history` 一次性读取最多 10,000 条完整事件，仅宿主确认 idle 且无队列时按原生 Web 分页重建；忙碌、不连续、超限或不支持请求回退。
- ACP 持有会话的审批闭环：ACP `session/request_permission` 携带工具名与原因元数据，`DshAcpAdapter` 仅从先行的 `tool_call` 通知记录实际工具参数并计算 `operationHash`；工具名必须来自先行 `tool_call` 的可信非空 title，permission 自带名称不能补绑定；权限请求所有显式 rawInput/raw_input/arguments 逐一校验并与记录一致，仅接受非空参数对象、仅有权限请求参数而无先行记录、后续更新冲突、调用 ID 缺失或 grant 校验失败均 fail-closed 取消。`approval.request` ProductEvent 由 `ProductCore` 登记并签发绑定 `runId`/`operationHash` 的一次性授权；Web 宿主以不带 `callId` 的合成 `approval/request` 瀑布交原生 Web UI 审批面板呈现，裁决结果经 `ProductCore.resolveApproval` 回传 ACP（允许/拒绝/取消）。宿主不可用、超时、授权校验失败或 `verifyGrant` 抛异常均结算为取消/fail-closed；非 ACP/已恢复会话审批仍直接走原 DSH 审批瀑布。
- 仍回退到 DSH Web 宿主兼容路径的 11 项操作/情形：`listSessions`、`searchSessions`、`forkSession`、`observeEvent`、`observeProjections`、`projections`、`getSession`、`observeState`、`wait`、`follow`、`control`；无法接管的情形（子代理会话、历史投影超过 10,000 条、已被其他路径激活的会话、ACP 恢复失败）在变更操作上回退原宿主兼容路径；非文本/图片提示（文件收据）、空提示 retry 语义与活动回合排队图片在 ACP 会话上 fail-closed 拒绝；`forkSession` 未迁移；锁定 ACP bridge 未注册 `session/fork` handler。现有 ACP `session/list` 只给出会话 ID/工作区等子集，不等价原生 `SessionSummary` 的 running/blank/agentAvailable/projections 及完整宿主活动会话列表，因此未强行计入迁移。
- 同进程 Web ACP 切片验证：`web-acp-kernel.test.mjs` 覆盖路由、工作区挂接、显式 preset/空白复用提示、会话接管与失败回退、ACP Inbox 排队/steer、队列编辑/恢复、重命名、图片提示与存储附件、幂等、取消、模型、审批裁决映射/超时/宿主失败关闭与回退；`adapter.test.mjs` 验证 `operationHash` 绑定记录到的真实工具参数（不同参数哈希不同、缺参数、可信工具名、null/空对象或显式别名冲突直接取消，permission 自报工具名不能补绑定）及 `verifyGrant` 抛错时 pending 以 `cancelled` 结算且不悬挂；`web-product-kernel.test.mjs` 逐项断言四种 historyPage 分页均命中 ACP 且原生 fallback 未调用；在真实锁定 Web profile 中经生产 `DELTA_WEB_PRODUCT_ENTRYPOINT` 验证 `createSession` 默认/显式 preset（含非法 preset `agent-preset/not-found` 与 ACP 原始 UUID）、活跃空白会话复用、文本与图片提示、`follow` 实时分片、历史/投影、`selectModel` 默认持久化、`cancel`、队列 edit/remove/取消保留队列/恢复执行、重命名、存储附件读取，以及探针工具审批允许/拒绝闭环（允许分支真实执行工具并写入标记，拒绝分支无标记、零副作用；合成 UI 请求不含 `callId` 且携带工具名/原因），结果 PID 与启动的 Web 子进程一致；`web-product-kernel-restart.test.mjs` 在同一数据根顺序启动两个真实 Web profile，验证持久化空白会话跨重启复用同一 ID 并继续对话，以及已持久化普通会话在重启后经 ACP 懒加载接管并通过合成审批请求完成工具调用；`web-session.test.mjs` 覆盖 Remote 授权过滤与流取消。Windows UI 验收仍执行 `node apps/desktop/tests/native-web-smoke.mjs <.work 下的全新暂存目录名>`（保存证据时使用 `--skip-terminal-input`）及同一 staging 的 `native-restart-smoke.mjs`。
- 同进程宿主验证：测试专用探针在真实锁定 `web` profile 中经生产 `DELTA_WEB_PRODUCT_ENTRYPOINT` 与 `sessionController.sessionOperations` 完成上述切片；结果 PID 与启动的 `web` 子进程一致（未枚举后代进程），未启动第二个内核进程。历史 Windows staging `.work/dsh-ui-product-core-stage-13` 从 `.work/dsh-runtime-web-acp-11` 组装（84,457 项，启动器 SHA-256 `652f08c8a32bf8ad9bd310416a803de84a82e1502256d16736bf1ccda6b18423`; runtime manifest SHA-256 `5d0f821620791c93a51cc575330ae6c3041e98aeec98930980bfbc4139b8d1dd`; staged ACP bridge SHA-256 `f6bd5e4e917f7145a9b34bb4d634e09ff101c35b815276756e921fd964a094ee`），原生 Electron UI smoke（`--skip-terminal-input`，日志 `.work/dsh-ui-product-core-stage-13-smoke.log`）：新品牌 favicon 26,459 字节、`visibleBeforeFinish=3`、`secondSessionDefaultReset=true`、`requests=2`、`alternateRequests=1`、`browserRequests=1`、四阶段内核进程均仅 1 个 `web` profile、`rendererErrors=0`、外部 Host 0、`PARTIAL_TERMINAL_INPUT_SKIPPED`；持久化会话目录为 2 个 ACP 铸造的原始 UUID（无 `session-` 前缀）。同一 staging 的 `native-restart-smoke`（日志 `.work/dsh-ui-product-core-stage-13-restart-smoke.log`）验证 `restored=true, modelRestored=true, fromAcp=false, rendererErrors=0；原生 Electron smoke 未逐项点击审批面板/重命名/队列 UI；真实锁定 Web profile 已验证持久化空白复用及重启后 ACP 接管/续发；原生审批面板/队列 UI 交互与 `forkSession` 及其余 12 项操作等价仍待验收；native-launcher-smoke PASS (windowTitle=Delta, icons present, console=false, processRemnants=0, CLI missing-argument exit=1 without modal).
- 最近一次 Windows staging `.work/dsh-ui-product-core-stage-18` 绑定 Runtime 12（早于本轮 historyPage 迁移，未包含 Runtime 14 补丁）（84,457 项，launcher SHA-256 `7779d00cd5125b9625af8262fe0ffb07fcf10f27c12be0a46fd23acaf80552b9`；runtime manifest `054d86f6db34a14bda0889f1d6d6cd9c04b47932328b80e223564ff4a12c64ad`，ACP bridge `b30ae416be251689a40ae8da1b031031d1d6568006312d20f6eda240e40b1a44`，patch 06 `36b226710dc2930a0b2911fe42cfba16450cb6864ffbc2826069654dea51b27a`；三者均与锁定输入匹配。`native-web-smoke --skip-terminal-input` PASS（Delta 品牌/favicon 26,459 字节、2 次模型请求、Browser 请求 1、四阶段单一 `web` profile、rendererErrors=0、外部 Host=0）；终端仅打开 UI，未输入或执行命令。重启 smoke `restored=true, modelRestored=true, fromAcp=false`（仅证明 UI 历史/模型恢复，不代表 Electron ACP 恢复通过）；launcher smoke PASS（Delta 窗口/图标、无控制台、无残留进程，错误参数退出 1 且无 modal）。结果不构成完整 ZIP/正式发行验收。
- 2026-12-29 `historyPage` 首轮验收：补丁 06 生成器复核 PASS（30 edits，SHA-256 `2616700c14a896d5cfa6a9b4b3deb8c6dbd20594b2990b8c422dcf2861fe8c42`；patched ACP bridge `bf28127b7763696e35360d3f0df3a7516f1af1b21d205b8e4f55fefb6bf2e2cb`）。隔离 Runtime 14 `.work/dsh-runtime-web-acp-14` profile PASS（72 活跃依赖、0 问题；runtime manifest `ee3c394af0c4ef69d0c3a64a8585927eab71491cfbeb250ac9a51d42ed910cf4`）。真实锁定 Web profile 四种 `throughSeq`/`beforeSeq`/`maxMessages`/`turnWindow` 页面逐项断言 ACP 命中、宿主 fallback 未调用，并与同一锁定 controller 原生页面深比较；适配器全包串行测试 42/42。Runtime 14 已组装到 Windows stage 19 `.work/dsh-ui-product-core-stage-19/.packaging`（84,457 项，launcher SHA-256 `c91e266b742e39d2dcaaaf2fa0abb05c1328002b7d61e251fd5fc7d8159f4e96`，runtime manifest 与 Runtime 14 清单摘要一致）。`native-web-smoke --skip-terminal-input` PASS：`visibleBeforeFinish=3`、本地回环请求 2 次、备用模型 1 次、Browser 请求 1 次、单一 `web` profile、rendererErrors=0、所选 renderer 观察窗口 external Host=0；终端输入和执行明确跳过。`native-restart-smoke` PASS（`restored=true, modelRestored=true, fromAcp=false`，仅证明 UI 历史/模型恢复）；`native-launcher-smoke` PASS（Delta 窗口/图标、无控制台、无残留进程）。日志保存于 `.work/dsh-ui-product-core-stage-19-*-smoke.log`；源码 `sourceDirty=true`，完整 ZIP/发行验收未完成。
- 2026-12-29 historyPage 超限边界复核：ACP 补丁最多返回 10,000 条完整 event，超限仅使用 webOverflow 标记促使宿主回退；适配器回归测试覆盖拒绝 overflow 响应。补丁 06 30 edits，SHA-256 0bdb7b541bd08938dea016b4ecb6278e4e20188d745e16efe92a5f9d86c82b60，patched bridge b2a5d10cd2684aa2bb2499e7b824d6e704aa035d0c89f87585e657825058a3d4；Runtime 15 manifest 3fb92f6f054d88541760302538f3ac5aeebca8d44295c71b549df647efde26c1。全包 42/42、严格 profile 72/0、解耦扫描 10/0通过。Windows stage 20 真实 Web/restart/launcher smoke 通过（终端跳过，fromAcp=false 仅证 UI 恢复）；stage 21 完整本地 ZIP 验收 PASS（`.work/dsh-ui-product-core-stage-21/Delta-win-x64.zip`，484,024,555 字节，SHA-256 `b8000ded64f7bb693d1a8eb73fa44495ce7da30dc464d53cd3cfe824afaf083a`；84,458 项校验和、585 包检查，中文空格路径搬迁和原路径移除通过），搬迁后 launcher smoke PASS。本地产物 `sourceDirty=true`、未签名/未经中央 CI，不等于正式发行。

- 本轮复核：补丁 06 共 27 edits，摘要 SHA-256 `36b226710dc2930a0b2911fe42cfba16450cb6864ffbc2826069654dea51b27a`，patched bridge SHA-256 `b30ae416be251689a40ae8da1b031031d1d6568006312d20f6eda240e40b1a44`。并发指定 ID 以 `activating` 保留，空白判定排除 `turn/start`、用户消息及带内容 Inbox 插入；适配器复用保留 ProductCore 事件序号、配置与活动 run 所有权，审批参数冲突 fail-closed 取消。验收：`delta-adapter-dsh` 40/40、`delta-core` 34/34、runtime 12 真实 Web profile 集成 2/2、严格 Web profile 72 活跃依赖/0 问题。 Runtime 12 runtime.json SHA-256 `054d86f6db34a14bda0889f1d6d6cd9c04b47932328b80e223564ff4a12c64ad`; patch manifest SHA-256 `ba247dd87e417ba74cf9e0b09c9e9f94b3eed173bebcfa83cd11ed43e6bccc79`.

### 完成验收

1. DSH UI 保持原样；所有会触发内核工作的会话、模型、工具、审批、历史和流式操作都经 Delta 产品接口及单一内核适配器，不直达 DSH 内部控制器。
2. 同一 UI 可用 DSH 适配器运行；替换为测试适配器时无需改 UI。未实现的能力明确拒绝，不伪报成功；原有本机终端、插件、工作区入口仍由宿主接口管理。
3. Windows 便携候选通过原生 UI 回归；进程证据确认只有一个内核实例，契约测试覆盖正常、取消、失败、审批和不支持能力。

## DAH 接入预留（不含集成）

- DAH 暂不接入、不下载、不启动，也不增加 DAH 专属 UI、状态库或配置项。
- 预留点是现有 `new ProductCore({ adapter })` 结构化适配器边界，以及共享 `ProductEvent` 契约。未来如获准接入，只能通过新的独立内核适配器映射 `kernelId`、能力、生命周期、会话操作和事件；可选能力仅在适配器真实实现并通过契约验收后报告 `supported`。
- DSH 专属 ACP `delta/session/*` 扩展不可作为 DAH 能力假设。DAH 当前没有接口实现或兼容性声明；持久历史、实时流、Steer、审批/撤权等均须逐项映射，未映射能力保持 `unsupported`。
- 该预留不构成 DAH 接入、运行、授权或发行验收证据。

# Delta 统一产品 API v0

## 1. 原则

- **单一运行实例与单一执行内核**：一个产品实例同时只使用一个执行内核，禁止单会话或单进程跨内核切换。
- **单一状态权威**：持久会话事实仍由唯一内核的会话日志承载；`delta-core` 不建第二个会话数据库，只持有产品语义、编排和只读投影。
- **保留原界面**：在原界面服务端的操作与事件边界逐项映射本契约。不得增加第二套页面、启用并行内核或另存会话。切换前需验证原有交互、审批和历史语义等价。
- **能力声明不是授权**：能力状态只说明产品与内核是否具备某项能力；实际执行仍由 `delta-security` 与内核权限/沙箱裁决。
- **未知与关键状态 fail-closed**：未知可选字段可忽略；未知或缺失的关键终态、审批字段必须拒绝并报错，不得推定成功。
- **契约版本化**：`contractVersion` 随契约演进；未知高版本必须拒绝或提示升级，不得静默按旧语义解释。

## 2. 标识

| 字段 | 含义 |
|---|---|
| `contractVersion` | 本契约的语义版本，所有响应与事件携带。 |
| `sessionId` | 产品会话标识，与内核会话一一绑定并持久化。 |
| `runId` | 一次提交触发的运行标识，由会话与 `requestId` 确定性派生；同一会话同一时刻最多一个活动 `runId`，不同会话即使复用 `requestId` 也不冲突。 |
| `eventId` | 单条产品事件标识，用于跨传输去重。 |
| `seq` | 同一 `sessionId` 内单调递增的持久事件序号，映射自内核日志顺序；不跨会话比较。 |
| `requestId` | 客户端幂等键；同一操作内重复提交且载荷一致时返回同一受理结果，载荷改变则拒绝。创建会话的幂等键全局唯一，提交与运行的幂等键按会话隔离。 |
| `operationHash` | 被审批具体操作的规范化摘要；参数变化则哈希变化，需重新审批。 |

## 3. 最小操作集

| 操作 | 一句话用途 | 关键输入 → 输出 |
|---|---|---|
| `listSessions` | 列出可见会话摘要与最近状态 | `cursor?`, `limit?` → `sessions[]`, `nextCursor?` |
| `getSession` | 读取单个会话快照与能力摘要 | `sessionId`, `afterSeq?` → `snapshot` |
| `historyPage` | 按持久 `seq` 分页读取历史事件 | `sessionId`, `afterSeq`, `limit` → `events[]`, `nextSeq?` |
| `createSession` | 在已批准内核上创建新会话 | `cwd?`, `requestId` → `sessionId`, `capabilities` |
| `resumeSession` | 激活已持久化但未激活的会话以便继续使用 | `sessionId`, `cwd` → `{ sessionId, capabilities }` |
| `queuePrompt`（扩展） | `mode: queue` 在 `session.queue=supported` 时将消息暂存于当前会话内存 FIFO，当前回合被接受终态后按序提交；`mode: steer` 仅在 `session.steer=supported` 且适配器实现 `steerPrompt` 时路由并返回适配器结果；声称支持却缺少实现一律 fail-closed | `sessionId`, `requestId`, `prompt`, `mode: queue \| steer` → `{ queued, requestId, position }`、立即受理结果或 steer 适配器结果 |
| `openRawDelta`（进程内扩展） | 补丁 06 的 ACP `delta/session/live` 协商版本 1 后，`delta/session/text` 只传助手文本，映射为 `message.delta(raw=true)`。开始迭代后接收未来帧，`seq` 是本次内核会话的原生 revision，可跳号；`afterSeq` 仅过滤，不回放，不作持久游标。每订阅最多积压 256 帧，溢出报错；取消清除该运行积压，订阅可继续。独立于提交事件，不通过 JSON Lines/通道序列化 | `sessionId`, `afterSeq?`, `signal?` → `AsyncIterable<ProductEvent>` |
| `submitPrompt` | 提交一次用户输入并受理运行；同一会话已有活跃运行时，不同 `requestId` 在调用适配器前拒绝且不覆盖原活跃运行，幂等重放仍返回原受理结果 | `sessionId`, `requestId`, `prompt` → `runId`, `acceptedSeq` |
| `cancel` | 请求终止指定运行并等待终态 | `runId` → `{ terminalState }` |
| `resolveApproval` | 对一条审批请求给出裁决 | `requestId`, `decision: allow_once \| deny \| cancel` → `{ accepted }` |
| `getConfigOptions`（扩展） | 在 `model.config=supported` 且适配器实现 `getConfigOptions` 时读取活跃会话的模型配置选项；仅持久化未激活会话需先恢复 | `sessionId` → `{ sessionId, configOptions[] }` |
| `setConfigOption`（扩展） | 在 `model.config=supported` 且适配器实现 `setConfigOption` 时应用一个配置选项；DSH ACP 通过 `session/set_config_option` 更新并校验数组响应，非法选项由内核拒绝且缓存不变 | `sessionId`, `configId`, `value` → `{ sessionId, configOptions[] }` |
| `revokeGrant`（扩展） | 仅在 `approval.revoke=supported` 且适配器实现 `revokeGrant` 时执行；先撤销本地一次性授权，再要求适配器返回 `{ revoked: true, grantId }` 确认。若关联运行仍活跃，核心调用 `run.cancel` 等待终态清理；声明支持却缺少操作、确认不匹配、内核失败或运行清理失败均失败关闭，且内核/清理失败不会恢复本地授权；锁定 DSH ACP 仍为 `unsupported` | `grantId`（或 `{ grantId }`）→ `{ revoked: true, grantId }` |
| `getCapabilities` | 查询当前产品能力声明 | 无 → `capabilities[]` |
| `subscribe(afterSeq)` | 从指定序号订阅会话实时事件流 | `sessionId`, `afterSeq` → 事件流或缺口信号 |

## 4. 最小事件集

所有事件共有必备字段：`contractVersion`, `sessionId`, `runId?`, `eventId`, `seq`, `type`, `occurredAt`。

| 事件 | 必备载荷字段 |
|---|---|
| `message.delta` | `messageId`, `role`, `delta`（增量文本或结构化片段）, `durableCursor` |
| `message.commit` | `messageId`, `role`, `content[]`, `fromSeq?` |
| `tool.request` | `toolCallId`, `toolName`, `kind`, `arguments?`, `operationHash?` |
| `tool.update` | `toolCallId`, `status`, `progress?` |
| `tool.finish` | `toolCallId`, `status`, `result?`, `error?` |
| `approval.request` | `approvalId`, `requestId`, `toolCallId`, `scope`, `target?`, `operationHash`, `expiresAt` |
| `approval.resolved` | `approvalId`, `requestId`, `decision`, `grantId?` |
| `run.state` | `runId`, `state`（如 `running` / `idle` / `cancelled` / `failed`）, `stopReason?` |
| `artifact.ready` | `artifactId`, `name`, `mimeType`, `size`, `sha256?`, `reference` |
| `capabilities.changed` | `capabilities[]`（含新增/移除/状态变化） |
| `config.changed` | `configOptions[]`（内核模型配置选项更新；敏感字段递归过滤，畸形非数组通知不更新缓存也不发事件，键顺序不同但内容相同不发重复事件） |
| `error` | `code`, `message`, `retryable`, `runId?` |

## 5. 事件顺序规则

- 同一 `sessionId` 按 `seq` 去重：重复 `seq` 或重复 `eventId` 不重复追加。
- 发现 `seq` 缺口必须回放 `historyPage` 或重新 `subscribe(afterSeq)`，不得把缺口当作正常结束。
- 跨 `sessionId` 的事件不得混入同一会话投影；`toolCallId` 与 `runId` 必须与所属会话一致。
- 未知可选事件与未知可选字段忽略并记录诊断；未知或缺失的关键终态、审批字段必须拒绝并报错。
- `message.delta` 与 `message.commit` 必须按 `messageId` 关联并避免重复追加。

## 6. 审批规则

- 裁决集合：`allow_once` / `deny` / `cancel`。
- 授权绑定 `runId`、`requestId` 与 `operationHash`；任何参数或目标变化必须重新请求审批。
- `session.queue` 是产品层内存 FIFO（每会话最多 16 条，无持久化），仅在当前活动回合进入 `idle` / `cancelled` / `failed` 终态后派发下一条；队列请求按 `requestId` 幂等且禁止与已提交请求键冲突。派发失败通过适配器 `emitSessionError` 以内核事件序号发布 `error(queue.dispatch_failed)`，随后继续派发队列下一条。缺少 `emitSessionError` 时降级拒绝。锁定 DSH ACP 在补丁 06 的实时扩展协商成功后支持 `session.steer=supported`：仅对当前会话正在运行的匹配 `runId` 注入非空文本，每运行最多 16 条幂等 `requestId`（重复载荷变化拒绝），取消/终态/过期运行拒绝；`tool.queueSteer`、`approval.revoke` 仍为 `unsupported`；实时扩展未协商成功时 `session.liveDelta=temporarily-unavailable`。
- 适配层不能自行批准，只能转达产品与宿主裁决；批准前与拒绝后均要求零副作用。
- `revokeGrant` 不再只修改 `ProductSecurity` 本地状态：声明 `approval.revoke=supported` 时必须由适配器实现 `revokeGrant` 并显式确认 `{ revoked: true, grantId }`；适配器缺失操作在本地撤权前拒绝，适配器失败或不确认时本地授权仍保持撤销并向调用方报错。撤权成功或内核失败但本地授权已撤销时，若关联运行仍活跃，核心继续调用 `cancel(runId)` 清理并校验运行不再活跃；清理失败（如 `run.cancel` 不支持）会以 `Revocation cleanup failed` 上报，不伪报成功。内核撤权与清理同时失败时错误消息同时保留两项原因。该路径通过 `ProductCore`、通道传输与 Headless JSON Lines 验证；锁定 DSH ACP 仍声明 `approval.revoke=unsupported`，不伪造内核撤权能力。
- 审批前零副作用、拒绝后零副作用必须由运行测试证明，不能仅由界面隐藏或置灰推定。
- 生命周期规则：`stop()` 同步拒绝新操作（`ProductCore is stopping`），清空队列与活跃运行并撤销全部 pending/granted 本地审批，递增生命周期编号以隔离旧事件回调与迟到异步结果；适配器停止完成后或异常 `finally` 中再次撤权。所有异步方法在 `await` 后复核生命周期，队列出队后的微任务在调用适配器前再次复核；生命周期变化后的旧撤权回调不得取消重启产生的新运行。任一运行进入 `idle`/`cancelled`/`failed` 终态时，立即撤销该 `runId` 的 pending/granted 审批，终态后的迟到批准与授权校验 fail-closed。

## 7. 能力状态与界面策略

每个能力声明包含 `id`、`status`、`reason?`、`limits?`、`options?`、`requires?`。`status` 取值：

| 状态 | 界面策略 |
|---|---|
| `supported` | 正常显示、可操作（仍受权限校验） |
| `unsupported` | **不渲染任何界面节点，不占位、不显示灰按钮** |
| `temporarily-unavailable` | 显示不可用状态，附原因与解决入口（如配置模型、授予权限、等待引擎就绪） |
| `unknown` | 非关键能力隐藏；关键流程阻断并明确报错 |

能力刷新为原子替换：新能力表校验通过后才整体生效，刷新后缺失的声明立即失效，旧 `supported` 状态不得残留；畸形能力表拒绝且不破坏已有声明。

用户可自行安装的扩展（MCP、Skills 等）不在主聊天界面占位，只在设置/扩展页提供添加入口。界面隐藏不是安全措施，服务端与宿主仍须独立拒绝未授权调用。

## 8. 宿主能力 HostCapabilities 最小集

- `openDataDirectory()`：打开 Delta 数据目录。
- `checkRuntimeVersion()`：查询运行时版本。
- `pickDirectory()`：选择本地工作目录。
- `getLocale()` / `setLocale(locale)`：读写界面语言（`zh-CN` / `en`）。

注入方式：桌面由 preload/IPC 注入；Docker Web 由同源宿主注入；Headless 不注入宿主界面能力。业务界面不得直接调用 Electron API、引擎全局对象或 `deltaDesktop` 之类宿主专有名称。

## 9. 传输

- **Desktop**：preload/IPC 为主；如使用本机回环，必须绑定 `127.0.0.1` 并采用启动期受保护认证，不得形成浏览器设备身份。
- **Docker**：同源 HTTP + SSE（或等价流式载体），与桌面共用同一业务界面资产。
- **Headless**：进程内调用统一产品 API；不得加载任何界面资源。

产品传输只承载本契约，原界面所需的私有 RPC 或 Typert 字段由兼容层处理。

## 10. 第一切片范围

会话列表/历史、创建会话、提交消息、流式消息、工具请求/更新/完成、审批请求/裁决、取消、运行状态与错误、能力查询与订阅。

## 11. 明确不在 v0

插件界面与插件市场、MCP/Skills/A2A 的扩展装配、CUA 与浏览器控制、远程配对与设备目录、产品遥测与会话上传、自动更新与自动外联。

## 12. 2026-12-30 Windows Beta 交付记录

- 历史便携包装配以源码提交 `4c02228` 为输入，生成 `Delta-win-x64.zip`（489,555,822 字节，SHA-256 `e61216cfd08be373830d9a8f4269bea3f76bbc551db96f264169ace26f8a8154`）；发行包检查 84,775 项、检查 587 个包并通过。搬迁后 `Delta.exe --version` 与 `--runtime-version` 分别返回 `0.0.0-beta.1` 与 `0.4.0-rc.1`；搬迁后 GUI 未单独启动。
- 后续 DeepSeek 可选登录 staging 恢复账号菜单，仅保留“设置 / 登录”，不恢复通知轮询；补丁 03/04 摘要分别为 `b4f255d7c1b4be9dad16163ad0df05fc61c723bcd9fc1273448c50b9308b9463` 与 `e575a8014c7d8d722fb3718328409507eef5f168477638fafebd44082f6c8458`。Windows UI smoke 通过，终端输入按授权边界跳过；真实 DeepSeek 账号授权未执行。上述发行与 staging 证据绑定当时的工作树，不代表当前 PR HEAD 已完成重新打包或实机验收。
