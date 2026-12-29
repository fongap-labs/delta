# DSH 版本化补丁

该目录保存 strict Runtime 的通用补丁规则及逐版本字节凭证。构建应用器只接受与 `engine/lock.json` 对应的版本、补丁清单以及逐文件输入和输出摘要。版本升级计划器复用通用规则，使用候选安装树计算待审查的字节凭证。

`engine/lock.json` 锁定引擎版本和官方归档摘要。`engine/runtime-inputs.json` 按该归档摘要记录包内 `package.json` 和已审查安装树的摘要。从归档构建时使用 `engine/dsh-dependencies/<版本>/package-lock.json` 和 `npm ci --ignore-scripts` 固定传递依赖。更换归档后必须重新核验这两项，未匹配时构建失败。strict Runtime 构建必须使用本地安装树或显式本地归档，本地构建不会隐式在线抓取 DSH。中央 CI 在未提供本地输入时从 npm 官方仓库下载锁定版本，交给相同的归档与安装树校验流程；构建前核对安装树实际文件。补丁应用只覆盖已裁剪树中的补丁文件，随后递归检查所有 `DEFER`/`REJECT`/`REMOVE` 包。离线 C4 门禁只接受与锁定 `package.json` 摘要一致的本地清单，不能以同名同版本的空清单替代。

## 目录结构

- `rules.json` 保存唯一规则 ID、strict Runtime 适用范围、目标包及文件、结构前置条件、精确编辑和策略后置条件。
- 每个版本的 `manifest.json` 按顺序绑定补丁文件摘要、目标包及目标版本。01、02、09 的补丁文件绑定规则 ID、规则摘要和逐文件摘要。其余补丁继续保存经审查的版本专属编辑和摘要，包括 `0.4.0-rc.2` 的 10。
- 产品层迁移和未满足的验收条件见[九项补丁审计](../../docs/delta/DSH_PATCH_POLICY_AUDIT.md)。

应用器和升级计划器共享规则执行器。每个原始编辑锚点必须恰好出现一次。对于已经完全满足策略的文件，结构前置条件、禁止项和正向锚点仍需通过。规则结果为：

| 结果 | 含义 |
| --- | --- |
| `APPLIED` | 精确应用，验证预期结果并确认再执行时不会产生改动。 |
| `ALREADY_SATISFIED` | 文件结构与策略验证通过，输入和输出字节相同。 |
| `NOT_APPLICABLE` | 调用方显式选择上游纯源码审计范围。strict Runtime 要求三项规则始终纳入检查。 |
| `FAILED` | 目标缺失、身份或结构偏移、匹配数异常、后置条件或摘要不符。 |

应用和计划报告记录候选版本、规则摘要、文件路径、可取得的输入与输出摘要、匹配数及失败原因。计划报告中的 `APPLIED` 表示候选编辑已在内存验证。只有整个计划通过且显式指定 `--write` 时才写入新目录。

### 原生会话适配

`05-session-operations.json` 由 `packages/delta-core/src/session-operations.mjs`、`packages/delta-adapter-dsh/src/web-session.mjs` 与原始控制器生成。运行 `node scripts/generate-web-session-patch.mjs <锁定原始安装根>` 只校验内容；在审查原始版本和调用位置后加 `--write` 才重建补丁及清单摘要。必须重新准备候选，不能直接修改安装目录或旧暂存包。桌面打包会验证引擎提交、补丁清单与会话控制器实际摘要。

验收时将 `DELTA_DSH_CANDIDATE_ROOT` 指向新候选的 `package` 子目录，执行 `node --test packages/delta-adapter-dsh/test/web-session.test.mjs`。该测试直接调用候选内的 Remote 控制器，覆盖替换后端、授权过滤、事件和取消。新版本还要复查 `workspace.css`、`preload.cjs` 使用的原生组件选择器，并在 Windows 上用空白暂存目录执行 `node apps/desktop/tests/native-web-smoke.mjs <.work 下的暂存目录名>`。此脚本使用回环测试模型，会在暂存目录中生成测试数据，不可用于发行制品。

### 桌面快捷键存储适配

`07-desktop-shortcut-storage.json` 由 `scripts/generate-desktop-shortcut-patch.mjs <锁定原始安装根>` 生成并受摘要保护；`--write` 仅在完成源码审查后用于重建补丁。原生快捷键客户端在 Web 回环端口下使用浏览器 `localStorage`，端口每次随机变化导致桌面重启后快捷键丢失。补丁只在 `window.deltaDesktop` 提供受鉴权的 `readShortcutConfig`/`writeShortcutConfig` 时把保存通道切到桌面 IPC；浏览器无桌面桥时继续使用原 `localStorage`。

桌面主进程将单个大小上限 100,000 字符的快捷键文档原子写入 `Data/Home/desktop-shortcuts.json`，写入失败保留旧文件且 IPC 返回 `false`，客户端不会误报保存成功。`native-settings-smoke.mjs` 现在验证主题、语言与首个快捷键（Ctrl+Shift+Y）的重启保留；桌面运行时测试校验新增 IPC 白名单及不存在 `Storage.prototype` 页面注入。

### 原生 Web 路径的共享事件投影

`05-session-operations.json` 除绑定 20 项原生会话调用外，还把 `contract.mjs`、`events.mjs`、`history.mjs` 与 `web-events.mjs` 内联进锁定 Web 控制器，提供只读 `projectHistoryPage`：将原生 `SessionEventsPage` 的已提交记录映射为共享产品事件契约，并拒绝非普通会话地址、畸形页面/记录、重复或倒序序号。原生浏览器 RPC 形状保持不变，不恢复历史审批或内部推理。

用 `DELTA_DSH_CANDIDATE_ROOT=<候选>/package` 运行 `node --test packages/delta-adapter-dsh/test/web-session.test.mjs`；测试导入候选的 Remote 控制器验证原生分派、授权过滤与流中止，并覆盖 Web 投影的正向与畸形负向路径。

### ACP 持久历史只读投影

`06-acp-persisted-history.json` 由 `scripts/generate-acp-history-patch.mjs <锁定原始安装根>` 生成并受摘要保护；`--write` 仅用于已完成源码审查后的补丁重建（Web 创建扩展编辑位于 `scripts/acp-web-create-edits.mjs`）。补丁为 DSH 的 ACP 桥增加 `delta/session/history`：以 `sessionPersistence.open(id, "read")` 读取已落盘日志，返回允许列表内的已提交消息、工具调用/结果与回合状态，不返回审批动作、系统提醒、模型内部推理或内部标题。唯一写者仍是原 DSH 进程，`session/resume` 使用 ACP 原生能力并在 Web 兼容模式下传递已记录的 preset 与 `webCompatibility`。补丁还为 Delta 的同进程 Web 宿主提供 opt-in 的 Web 兼容开关：`newSession` 解析并挂载默认或 `_meta["delta/agentPreset"]` 指定的 Agent preset；按 `_meta["delta/blankSessionId"]`/`delta/blankReusable` 复用活跃或持久化空白会话（无记录时按指定 ID 新建，非空白/不可复用/异常时回退随机新 ID）并以该 preset 组合恢复；仅当 `webCompatibility` 启用时接受 `_meta["delta/webPrompt"]` 生成持久 Web `rpcId` 来源；`persistDefaultModel` 在模型配置更新后保存默认模型；Web 取消保留待处理 Inbox；受控扩展 `delta/session/rename`、`delta/session/queue/add|update|resume`、`delta/session/attachment` 仅在 `webCompatibility === true` 时可用，分别操作 DSH `sessionTitle`、Agent Inbox（保留 `rpcId`、编辑/移除/steer 与 `agent.wake()`）和存储图片读取（`attachments.readImage` 返回引用与 base64）。审批路径中，ACP 的 `approval/request` 监听改为预置（`prepend: true`），对 ACP 持有会话优先通过标准 `session/request_permission` 发送工具名（`toolCall.title`）与 `_meta["delta/reason"|"delta/displayReason"]`；`externalApprovals` 仅保留为显式 opt-out，生产 Web 接线不启用。标准 stdio ACP 不启用这些 Web 开关，默认行为不变（审批权限仍由 ACP 客户端裁决）。

空白复用仅接受普通、未运行且无持久用户消息或带内容 Inbox 插入的会话；指定 ID 在创建中被保留，不可用或并发冲突创建时退回新 ID。重复创建返回同一活动会话时，适配器保留事件序号、配置和 run 状态，不关闭或删除已有会话；审批权限请求与先行工具通知的实际参数不一致时直接取消。

适配器只在扩展探测成功后声明 `session.persistedReplay=supported`；回放事件重新分配连续的产品序号，`getSession` 可只读加载已持久化但未激活的会话，`resumeSession({ sessionId, cwd })` 激活原会话并继续对话。`web-acp-kernel.test.mjs`、`web-product-kernel.test.mjs`、`web-product-kernel-restart.test.mjs` 与 Windows native Web smoke 用于复核同进程 Web ACP 切片：前者覆盖路由、工作区挂接、显式 preset/空白复用提示、会话接管与失败回退、ACP Inbox 排队/steer、队列编辑/恢复、重命名、图片提示、存储附件读取、幂等、取消、模型、审批裁决映射、超时/宿主失败关闭与回退；`adapter.test.mjs` 覆盖审批 `operationHash` 绑定实际记录工具参数、缺参数拒绝与 `verifyGrant` 抛错 fail-closed；`web-product-kernel.test.mjs` 在真实锁定 Web profile 经生产入口验证会话创建（含显式 preset、非法 preset 错误与活跃空白会话复用）、文本与图片提示、实时 `follow`、历史/投影、模型切换/默认持久化、取消、队列 edit/remove/取消保留/恢复执行、重命名、存储附件读取及工具审批允许/拒绝闭环（允许分支真实执行探针工具、拒绝分支零副作用），PID 与启动的 Web 子进程一致（未枚举后代进程）；`web-product-kernel-restart.test.mjs` 在同一数据根顺序启动两个真实 Web profile，验证持久化空白会话跨重启复用同一 ID 并继续对话，以及重启后的已持久化普通会话经 ACP 懒加载接管（`session/resume` + 历史事件注入 ProductCore）并通过合成审批请求完成工具调用。

`DELTA_DSH_CANDIDATE_ROOT=<新候选>/package` 下运行 `node --test packages/delta-adapter-dsh/test/history.test.mjs packages/delta-adapter-dsh/test/dsh-integration.test.mjs`；后者在同一数据根上销毁并重建真实 DSH 进程，验证会话列表、历史投影、非激活状态拒绝提交、恢复后继续推理。桌面退出重启验收运行 `node apps/desktop/tests/native-restart-smoke.mjs <.work 下的暂存目录名>`，它依赖先前 `native-web-smoke.mjs` 留下的测试数据。原生设置持久化验收运行 `node apps/desktop/tests/native-settings-smoke.mjs <.work 下的暂存目录名>`：选择“深色”和 English 后正常退出，重启后仍为 Dark/English，再恢复中文与“跟随系统”并验证快捷键保存、冲突拒绝与重启保留；也支持直接对搬迁后的 `relocated/Delta 测试/App` 运行。附加模式：`--font-only` 验证字号 14→15→重启保留→14；`--corruption-only` 故意写坏快捷键文件验证损坏提示、不静默覆盖与备份恢复后快捷键可用；`--about-only` 验证“关于 Delta”菜单显示真实运行时版本并可关闭；`--reset-shortcut-only` 验证自定义快捷键经“恢复默认”回到默认组合且重启保留；`--ipc-storage-only` 验证快捷键 IPC 超大写入拒绝、只读目标替换失败且旧文件保留/临时文件清理、缺失文件读取 `null` 与备份恢复。上述脚本仅用于项目内测试数据，不用于发行制品。便携迁移恢复运行 `node apps/desktop/tests/native-relocation-smoke.mjs <已搬迁且保留用户数据的目录名>`：将搬迁目录移到新的中文空格路径后验证主题、语言与快捷键恢复，再移回原路径；测试目录必须位于项目 `.work` 内。

## 引擎升级后的补丁检查与重做流程

1. 从 Action Worker 的候选身份开始。在独立候选工作区核对官方标签、不可变提交、npm 元数据完整性及归档 SHA-256，复查基线至候选的依赖、接口、权限和装配差异。候选的 `engine/lock.json` 锁定版本。版本专属依赖锁和 `engine/runtime-inputs.json` 记录受审查的构建输入。
2. 对候选原始安装树执行只读计划：

   ```powershell
   node scripts/check-dsh-patch-upgrade.mjs --lock <候选工作区的 engine/lock.json> --source <候选原始 node_modules> --from <当前已采用版本>
   ```

3. `PASS` 表示精确编辑和规则验证通过。复核旧版 03–08 对新接口和运行边界的适用性后，可以在同一命令加 `--write --out-dir <新版本补丁目录>` 生成候选凭证。若 `REBASE_REQUIRED`，根据 `rules` 和 `manual` 检查失败。通过现有受控修复流程处理结构变化或版本绑定补丁，并重新计划。上游原生满足规则时保留规则及相同的前后摘要，以便构建持续核实策略。
4. 使用官方归档、固定依赖锁和已审查安装树通过 `scripts/prepare-dsh-runtime.mjs`。运行 Web profile、会话/历史/权限、平台交付、Word、供应链和性能回归。对两次独立构建比较文件摘要，并将验收证据绑定至候选 PR 的准确提交。
5. Action Worker 汇总报告、执行风险分级、控制候选升级。任一必需证据缺失或失败时保留现有产品锁及已验证发行。现有 `PREPARE` 任务把规则收据写入制品的 `patch_rules`，受保护基线上已审查的候选补丁仍按精确字节和摘要核验。L1–L3 决定使用来源、依赖、真实运行及权限等证据。补丁计划的 `PASS` 只覆盖本步骤的输入和结果。最终放行由确定性门禁决定。

## 自动化验证

```powershell
node --test scripts/dsh-patch-rules.test.mjs scripts/check-dsh-patch-upgrade.test.mjs scripts/prepare-dsh-runtime.test.mjs
```

现有中央 Linux CI 使用 `scripts/delta-verify.mjs --ci` 执行规则回归。测试覆盖版本通用性、重复执行、上游原生满足策略、结构变化、目标缺失或重复、原子失败、版本与摘要校验和失败时保留原锁。
