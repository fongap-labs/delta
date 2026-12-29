# DSH 版本化补丁

该目录只保存针对精确 DSH 版本和文件摘要的受控 R2 补丁。每个版本单独一个子目录；补丁不会跨版本自动复用，补丁应用器也只接受与 `engine/lock.json` 完全一致的版本和源文件摘要。

`engine/lock.json` 锁定引擎版本和官方归档摘要。`engine/runtime-inputs.json` 按该归档摘要记录包内 `package.json` 和已审查安装树的摘要。从归档构建时使用 `engine/dsh-dependencies/<版本>/package-lock.json` 和 `npm ci --ignore-scripts` 固定传递依赖。更换归档后必须重新核验这两项，未匹配时构建失败。strict Runtime 构建必须使用本地安装树或显式本地归档，本地构建不会隐式在线抓取 DSH。中央 CI 在未提供本地输入时从 npm 官方仓库下载锁定版本，交给相同的归档与安装树校验流程；构建前核对安装树实际文件。补丁应用只覆盖已裁剪树中的补丁文件，随后递归检查所有 `DEFER`/`REJECT`/`REMOVE` 包。离线 C4 门禁只接受与锁定 `package.json` 摘要一致的本地清单，不能以同名同版本的空清单替代。

## 目录结构

- `0.4.0-rc.1/manifest.json`：补丁顺序、文件摘要、目标包与目标版本。
- `0.4.0-rc.1/*.json`：单个补丁的精确锚点替换、修改前后摘要、风险、退出条件与缺失标识检查。
- 历史版本目录保留作为审计记录，不参与新版本应用。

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

1. 先完成新版本官方归档核验并更新 `engine/lock.json`、上游决策与发行完整性证据。
2. 用新版本干净安装树做只读检查（默认不写文件）：

   ```powershell
   node scripts/check-dsh-patch-upgrade.mjs --source <新版本 node_modules> --from 0.4.0-rc.1
   ```

   - 退出码 0 且 `status: PASS`：所有旧补丁锚点在新源码中仍各命中一次，可自动生成新的基线/补丁后摘要。
   - 退出码 1 且 `status: REBASE_REQUIRED`：`manual` 列出变化的锚点、缺失文件、目标包版本不符或残留禁止标识，必须人工检查新上游实现后重写补丁或按退出条件移除补丁，禁止直接复用旧补丁。

3. 仅在检查为 `PASS` 后生成新版本目录（目录已存在时拒绝覆盖）：

   ```powershell
   node scripts/check-dsh-patch-upgrade.mjs --source <新版本 node_modules> --from 0.4.0-rc.1 --write
   ```

   新目录会生成新的补丁 ID、基线摘要、补丁后摘要，以及适配后的版本相关锚点和元数据；旧版本目录不修改。

4. 用新目录执行确定性应用器并复验静态闭包、配置导出与真实运行测试：

   ```powershell
   node scripts/apply-dsh-patches.mjs --source <新版本 node_modules> --output <新暂存目录> --patches engine/dsh-patches/<新版本>
   node evidence/p0c/patched-closure.mjs <新清单> <新暂存目录>
   ```

5. 若上游已满足补丁的 `exit_condition`（例如官方提供符合隐私约束的可选裁剪配置或移除匿名标识请求头），应删除对应补丁并记录依据，而不是继续沿用。

## 自动化验证

```powershell
node --test scripts/check-dsh-patch-upgrade.test.mjs
```

测试覆盖：新版本自动重基与重新应用、锚点变化/版本不符时拒绝并列出人工项、篡改旧补丁摘要拒绝、同版本拒绝、已存在输出目录拒绝。
