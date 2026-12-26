# P0A 环境与仓库基线核查报告（统一 UI 与宿主解耦版）

- Stage: P0A
- Slice: Environment and Repository Baseline
- Mode: Read-only（未修改任何业务源码、权威配置、既有台账与远端状态）
- 规范: 《Delta 产品架构重构与受控内核治理开发指令 01 2026-12-25》（§1–§8、§19、§23、§31、§33–§35、§37.11）
- 核查时间: 2026-12-25
- 核查工作区: `D:\900 AIWork\910 GitHub\FongHub\delta`（Delta）与 `D:\900 AIWork\910 GitHub\FongHub\action-worker`（Action Worker 本地克隆，只读）
- Baseline SHA（规范下发时）: 待实查 → 实查为 `基线/施工提交（SHA 可由 git rev-parse 取得）`（origin/custom）
- Current SHA: `基线/施工提交（SHA 可由 git rev-parse 取得）`（本地 HEAD = origin/custom，无漂移）

---

## 1. 工程环境核查（全部真实输出，退出码 0）

| 项 | 结果 |
|---|---|
| Git | `git version 2.56.0.windows.4` |
| gh | `gh version 2.106.0 (2026-11-25)` |
| Node.js | `v26.13.0` |
| pnpm | `11.29.1`（与 `pnpm-workspace.yaml` 中 pnpm@11.29.1 pin 一致） |
| 认证 | `gh auth status`: github.com 账户 fongap（Active，keyring）+ akaspyrean（非活跃）；Token 值未读取、未输出（规范要求脱敏） |
| 仓库权限 | delta 与 action-worker 均为 `viewerPermission: ADMIN`（gh repo view 实测） |
| 平台 | Windows 11 企业版 LTSC 10.0.26100；Intel Core Ultra 5 225H；RAM 31.4GB（可用 11.2GB） |
| 磁盘 | D: 可用 420.6GB / 743.8GB |
| 网络/制品 | `npm ping` → `PONG 868ms`（registry.npmjs.org） |
| CI | delta Actions `enabled: true, allowed_actions: all` |
| 平台构建工具 | Node/pnpm/git/gh 已确认；未安装任何 Tauri 2 / Rust 新依赖（遵守 DEFERRED 约束），Rust 工具链未核查（无本轮需要） |

结论：**无 BLOCKED 环境项**。权限不足项：无（全部核查项均有真实输出；经典 Branch protection API 返回 404 属“未启用”事实，非权限问题）。

## 2. 双仓库远端基线（完整 40 位 SHA，git ls-remote 实测）

### fongap-labs/delta（默认分支 `custom`，公开）

| 分支 | 完整 SHA | 本地状态 |
|---|---|---|
| `custom` | `基线/施工提交（SHA 可由 git rev-parse 取得）` | 本地检出，`git status --porcelain` 空，与 origin/custom 同步 |
| `main` | `基线/施工提交（SHA 可由 git rev-parse 取得）` | 未检出；HEAD 主题 `fix(rust): resolve clippy lints in delta-core (#526)` |
| `engine/dsh` | `基线/施工提交（SHA 可由 git rev-parse 取得）` | 未检出；HEAD 主题 `Delta DSH engine snapshot`（快照式镜像） |
| `engine/dah` | **远端不存在** | 名称可用性核查见 §4 |

- `git merge-base origin/main origin/custom` **无输出**：`main`（原 Delta Native）与 `custom` 为**无共同祖先的独立历史**，印证 AGENT_CONTEXT.md“不得混用两条分支的历史”。
- remote origin: `https://github.com/fongap-labs/delta.git`（凭据省略，fetch/push）。

### fongap-labs/action-worker（默认分支 `main`，公开）

| 分支 | 完整 SHA | 本地状态 |
|---|---|---|
| `main` | `4eff92a2687899f20b837faf0c60d9d03a683a91` | 本地克隆检出，工作区干净，HEAD `feat(governance): drive workflow repo selectors from policy (#2917)`，与远端一致 |
| `aw-state` | `722ee40aadc238ce3de1dd3373b803efbc1c9baf` | 未检出 |

## 3. 分支保护与 Ruleset（gh api 实测）

### 经典 Branch protection

delta（custom/main/engine/dsh）与 action-worker（main/aw-state）`branches/{b}/protection` 全部返回 HTTP 404 `Branch not protected` → **均未使用经典保护，治理全部经由 Ruleset**。

### delta 仓库 Ruleset（全部 enforcement=active）

| Ruleset | id | 条件 | 规则 |
|---|---|---|---|
| Protect custom Branch | 29888312 | `refs/heads/custom` | deletion, non_fast_forward, required_linear_history, pull_request, required_status_checks, merge_queue |
| Protect main Branch | 29888310 | `refs/heads/main` | 同上（custom 同款） |
| Protect engine Branch | 30379126 | `refs/heads/engine/dsh` | deletion, non_fast_forward, update |
| Protect Legacy Branches | 29638943 | `refs/heads/legacy/**` | deletion, non_fast_forward, update |
| Protect Formal Tags | 29638954 | `refs/tags/delta-v*`、`refs/tags/delta-custom-v*`（排除 `*-beta.*`） | creation, update, deletion |

**原 Native 历史保护条件（main）**：Protect main Branch 覆盖 deletion/non_fast_forward/required_linear_history → 原 Native（main）历史当前受禁删、禁非快进保护；`engine/dah` 命名切换（原 main 重命名）时保护规则随分支名条件迁移，需在 P5/P6 核查（见 §10 阻塞项 5）。

### action-worker 仓库 Ruleset（全部 active）

| Ruleset | 条件 | 规则 |
|---|---|---|
| Protect Stable Branch | `refs/heads/main` | deletion, non_fast_forward, required_linear_history, pull_request, required_status_checks |
| Protect Beta Branch | `refs/heads/next` | 同上 |
| Protect Legacy Branches | `refs/heads/legacy/**` | deletion, non_fast_forward, update |

### 中央治理配置（本地 action-worker main @4eff92a2 只读核查）

- `policies/rulesets.json` → `repositories['fongap-labs/delta']`: `default_branch: custom`；`governed_branches` 仅含 `main`（line_id main, release_id delta, channels [stable,beta], merge_queue）与 `custom`（line_id custom, release_id delta-custom, channels [stable,beta], merge_queue）。**engine/dah 与 engine/dsh 不在 governed_branches**。
- `policies/gate-contract.json` → `branch_status_contexts['fongap-labs/delta']` 仅含 `main` 与 `custom` 两组状态上下文（pr_governance/ci_evidence/merge_validation）。
- `policies/dsh-upstream-validation.json`: `target_branch: custom`，upstream `deepseek-ai/deepseek-harness`，baseline_lock_path `engine/lock.json`，L1–L3 检查分层，`automatic_upgrade_channels: [stable]`。
- `policies/delta-portable-release.json`: `harness_source: 4b399c39a6d1479cd84ca591b4d7c88e24d38a96`。**【2026-12-25 更正】** 经核查 `action-worker/scripts/delta-portable-preflight.mjs:86-90`，该字段比对的是 delta `upstream.lock.json` 的 `upstream.commit`（同为 `4b399c39…`，不可变首次导入历史基线），而非 `engine/lock.json`（`42235f12…`）。因此该值与源码一致，**并非版本锁脱节**；原判断为误判。真正待治理项为 §10.3 的重复人工版本配置语义混淆（历史导入基线 vs 当前 Runtime 权威版本），详见 `evidence/p0b/AW-independent-PR-instructions.md`。

## 4. engine/dah 名称可用性与 engine/dsh 镜像状态

- `git ls-remote origin "refs/*engine/dah*" "refs/tags/*dah*"` → **无任何匹配**：分支与 tag 均无命名冲突，`engine/dah` 名称完全可用。
- `engine/dsh` 存在且受 Protect engine Branch（deletion/non_fast_forward/update）保护；HEAD 为 `Delta DSH engine snapshot` 快照提交。远端无 `dsh-v0.3.0-rc.5` tag（该 tag 在上游仓库）。
- 上游交叉验证：`git ls-remote https://github.com/deepseek-ai/deepseek-harness.git refs/tags/dsh-v0.3.0-rc.5` → `42235f1263a2e7bd2e07617d27f498dcbb77a261`，与 `engine/lock.json` engine.commit **完全一致**（版本锁真实有效）。

## 5. 开放 PR 与 PR #521

- `gh pr list --repo fongap-labs/delta --state open` → **空**，当前无开放 PR。
- **PR #521**（gh pr view 实测）：`fix: finish PR2 P3-P7 clean-room and ledger acceptance`，state **MERGED**（mergedAt 2026-12-25T03:02:15Z），base `custom`，head `codex/complete-pr2-ledger-20261225`，作者 fongap。正文声明恢复 G75–G93、G95、G96、G99、G101、G105–G108 为 passed；未新增 Secret/Variable，未执行 engine/dsh 远端写入。**已合并且无冲突需要处理**（规范 §23 P0B “PR #521 及相关冲突”一项经核查为无遗留冲突）。

## 6. 版本锁、闭包与供应链基线

| 文件 | 关键值 | 核查结论 |
|---|---|---|
| `engine/lock.json` | dsh-v0.3.0-rc.5，commit `42235f1263a2e7bd2e07617d27f498dcbb77a261`，fixed-commit 模式，selected_at 2026-12-23；`patches` 字段为空 | DSH 专属补丁列表确认为空；commit 与上游 tag 一致 |
| `engine/closure.json` | engine_commit 同上；entry `apps/cli`；counts: members 301 / delta_plugins 8 / delta_extensions 2 / upstream 291 / external_dependencies 49 | closure 与 lock 的 engine_commit 一致，无引擎级脱节 |
| `upstream.lock.json` | 首次导入历史基线 master `4b399c39…`，deltaImport baseCommit `基线/施工提交（SHA 可由 git rev-parse 取得）…`，candidateFileCount 12807，allowedPackages 334 | 历史证据文件，按 docs/delta/README.md 要求保持原值，不覆盖 |
| `engine/lock.json` delta_extension_packages | 声明 4 项：`core/tool-executor-native`、`core/tool-executor-ptc`、`connector/openapi`、`host/webhook` | **closure 仅含 2 项 delta_extensions，`connector/openapi` 与 `host/webhook` 磁盘存在但未入运行时闭包 → 声明差异确认（P0B 决策：按实际引用决定保留/移除）** |
| `policies/delta-portable-release.json`（aw） | harness_source `4b399c39…` | 与 `upstream.lock.json.upstream.commit` 一致（preflight 校验对象）；**非脱节，原判断已更正**；重复人工版本配置语义治理见 P0B 指令 |
| vendor | 8 个：cordis、cosmokit、group、include、loader、logger-console、schemastery、timer | 与规范 §4.7 “约 8 个”一致 |
| patches | 11 个第三方依赖/打包补丁 | 与规范 §4.7 “约 11 个”一致 |
| native | `native/system`（Landlock 启动器、flock 绑定，darwin/linux 多平台包 + entry + scripts/test） | 与规范 §4.7 一致；本轮不触碰 |
| snapshots | `snapshots/session/`（根下无散文件） | 回放基线归位 |
| ACP | `@deepseek-ai/dsh-acp@0.3.0-rc.5`，依赖 `@agentclientprotocol/sdk` | 与规范 §4.2 历史基线一致 |

## 7. UI 与宿主基线（P0A 补充，只读核查）

### 7.1 现有结构与共享程度

- apps 四入口：`apps/cli`（@deepseek-ai/dsh，CLI+`dsh` bin）、`apps/desktop`（@deepseek-ai/dsh-desktop，Electron 壳）、`apps/desktop-host`（@deepseek-ai/dsh-desktop-host，Node 宿主）、`apps/web`（@deepseek-ai/dsh-web-frontend，浏览器前端）。目标结构的 `apps/` 目录已存在；尚无 `engine/adapters/`、`engine/dsh-patches/`。
- 共享 UI 现状：`packages/client/ui-*` 约 50+ 共享组件包（ui-chat、ui-layout、ui-settings、ui-plugin-manager、ui-primitives 等）+ `packages/client/modules/src/client`（dsh-client-web）；`apps/web/src/main.ts` 引入 `@deepseek-ai/dsh-client-web` 的 `AppWebEntry`，并内置 `dshDesktopBoot` 桥（`__DSH_BOOT_READY__` / `__DSH_TRANSPORT__`）。
- **Desktop 与 Web 已共用同一前端源码**：Electron 渲染层加载与 Web 相同的客户端入口，通过运行时注入（injections + streamBaseUrl）区分宿主，而非源码分叉。现有共享基线良好，`delta-ui` 收敛有真实落点。

### 7.2 Electron 专属边界（实测证据）

- 全仓 `*.ts` 扫描（packages/、apps/desktop-host、apps/web、apps/cli，排除 node_modules）：**0 个 electron 导入**（后台全文检索结果为空）。Electron 导入全部位于 `apps/desktop/src/*`（main.ts、ipc.ts、host-process.ts、browser-guests.ts、update-overlay.ts 等）→ **Electron 专属 API 当前已集中在 apps/desktop 宿主边界内**，宿主隔离（P2）起点良好。

### 7.3 进程装配与生命周期

- `apps/desktop/src/host-process.ts`：Electron 主进程 `spawn` Node 子进程，入口 `runtimeDir/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js`；`desktop-host/src` 含 index/cli/authentication/file-drag/quit-inspection/update-tasks/windows-cli-signals。
- `desktop-host` 依赖 `@deepseek-ai/dsh`（CLI 内核）、`dsh-host-webserver`、`dsh-host-authentication-desktop`、`dsh-plugin-manager`、`dsh-agent`、`dsh-jobs`、`dsh-schedule`、`dsh-workspace`、`dsh-client-connection`、koffi → Node/DSH 进程装配层职责明确。
- `apps/desktop` 依赖 `dsh-api-gateway`、`dsh-http-proxy`、electron-updater（44.11.5，devDeps：electron ^44.11.5、electron-builder 26.17.0、@electron/notarize 2.5.0）。

### 7.4 WebView 依赖

- `browser-guests.ts`：Sidebar webview guests 的主进程所有权与固定隔离策略（独立 partition、`DesktopBrowserLeaseId` 租约、guest 无法请求宿主 URL），类型来自 `@deepseek-ai/dsh-client-ui-sidebar-browser/types`。
- `update-overlay.ts` 使用 `WebContentsView`。WebView 相关能力经 DESKTOP_IPC 通道受控，未见任意 IPC 暴露。

### 7.5 远程 API、认证与文件交互

- `@deepseek-ai/dsh-api-remote-access`：非拥有者 Peer 的方法级远程访问控制 + 每 Peer 访问快照。
- `@deepseek-ai/dsh-api-remotes`：远程 BFF 装配（应用侧选择的 Host 能力）。
- `@deepseek-ai/dsh-host-webserver`：HTTP/upgrade 路由注册、每 Peer index 变换、静态 dist 回退。
- `@deepseek-ai/dsh-host-authentication-token`：默认 token 认证 + HTTP cookie 交换。
- 文件交互：`packages/api/workspace-files`、`attachment/attachment-local`、desktop `file-actions/file-drag`、`directory-picker-*` 系列均在位。浏览器侧无直接 ACP stdio / DSH 私有接口访问路径（远程访问经 BFF/webserver）。

### 7.6 Windows 便携版

- 根 `package.json`：`package:desktop:portable` / `package:desktop:win:x64` → `pnpm --filter @deepseek-ai/dsh-desktop run package:delta-portable` → `apps/desktop/scripts/package-delta-portable.mjs`。aw 侧配套 `policies/delta-portable-release.json` + `scripts/delta-portable-preflight.mjs`（本地 aw 克隆可见）。便携版机制完整在位。

### 7.7 插件发现、注册、加载与管理机制

- `packages/boot/plugin-manager`、`packages/boot/plugin-market`（发现/注册/加载/配置）、`packages/host/plugin-inventory`（清单）。
- `packages/delta/`（产品插件组，lock 声明）与 `packages/document/tool-office` 为 Delta 侧插件组；browser-use/computer-use 为 DSH 抽象注册接口，`packages/delta/` 下为具体实现（接口与实现关系，非重复实现）。
- 插件权限机制依托现有授权体系（`ui-approval`、`ui-permission-presets`、api/gateway 审批投影）。

### 7.8 CLI 的 UI 依赖现状（P1 验证点）

- `apps/cli` 的 dependencies 包含 `@deepseek-ai/dsh-client-ui-agent-preset`、`dsh-client-ui-cordis` 等共享包。本轮未运行 CLI 以验证是否存在 GUI/WebView 运行时依赖（只读约束下未安装依赖）→ **列为 P0C/P1 真实验证点，不阻塞 P0A**。

### 7.9 复用与迁移矩阵（P2 施工输入）

| 现状 | 目标 | 迁移判断 |
|---|---|---|
| `apps/web` + `packages/client/ui-*` + `client/modules/src/client` | `packages/delta-ui` | 高复用：共享源码已天然集中，收敛命名与目录即可；平台差异保留在 apps 层 |
| `apps/desktop`（Electron 专属，0 泄漏） | `apps/desktop` 宿主适配边界 | 已达标：无需迁移 electron 代码出界 |
| `apps/desktop-host`（Node 宿主装配） | 通用逻辑归 `delta-runtime`，桌面专属归 `apps/desktop` | 拆分迁移，P2 范围 |
| `packages/api/*`（gateway/remotes/remote-access/session 等 11 包） | 统一产品 API（delta-core 契约） | 高复用：REST/事件语义已统一，Desktop IPC 与 Web 传输复用同一语义 |
| `packages/host/webserver + authentication-*` | delta-security/runtime 职责吸收 | 复用成熟实现，不重建 |
| `apps/cli`（dsh bin，entry） | `apps/cli` Headless 入口 | 保留；验证无 GUI/WebView 依赖（P0C/P1） |
| `engine/lock.json + closure.json + build.ts` | `engine/`（+ adapters/dsh、dsh-patches） | 机制在位，目录补齐为 P1+ |

风险与测试方案（P0A 只提出，不施工）：
1. Desktop 渲染层与 Web 前端单源共享依赖运行时注入桥，宿主隔离改造必须保留 `__DSH_TRANSPORT__` 语义 → 以真实 IPC 测试 + 共享 UI 浏览器构建验证（规范 §3.5.1）。
2. `desktop-host` 进程拆分涉及 spawn 生命周期与 Windows 信号处理（windows-cli-signals）→ 以真实 Windows 干净目录部署验证（PR #521 已建立 engine-clean-room 回归，可复用）。
3. 便携版打包链（package-delta-portable.mjs + aw preflight）不可回退 → 每阶段跑便携预检。
4. 31 项台账乱码影响任务依赖判定 → P0B 修复后重跑 `node scripts/delta-task-verify.mjs --validate`。

## 8. 任务台账状态（task-handoff.json，只读）

- 总任务 121 项：`passed` 64、`verification_pending` 53、`deferred` 2、`blocked` 2（现有结果 Schema 状态枚举未被改动）。
- **乱码标题实测 31 项**（含 name/baseline/target 等字段，问号替换）：G28–G59 区间（G28, G29, G30, G31, G32, G33, G34, G36, G35, G37, G39, G40, G41, G42, G43, G44, G45, G46, G47, G48, G49, G50, G51, G52, G56, G53, G57, G59, G58, G55, G54）。比规范 §4.8 历史“约 11 项”扩大，为 **P0B 修复项**。
- `delta-baseline.json`（根）为历史 dev 性能基线（branch dev, `基线/施工提交（SHA 可由 git rev-parse 取得）…`, 4500 tracked files, 339 workspace projects, cold_start 129.85ms 等）→ P0D 采集时的对照样本，不可当作当前 custom 事实。

## 9. DEFERRED 与范围约束遵守记录

- 未安装 Tauri 2 / Rust 迁移依赖，未创建占位工程，未影响 native/ 与既有原生组件（仅只读列举）。
- 未实现 delta-engine / DAH，未创建 delta-mobile，未启用 R3。
- `DEFERRED` 未混入任何检查结果枚举（本报告与台账状态枚举均未新增该值）。
- 未合并 PR、未推送、未修改保护规则、未重命名分支、未触发发布。

## 10. 进入 P0B 的阻塞项清单（按优先级）

1. **【已更正：非版本锁脱节】** aw `policies/delta-portable-release.json` harness_source 与 delta `upstream.lock.json`（不可变首次导入基线）一致；待治理的是中央策略重复人工维护版本配置、未区分历史导入基线与 `engine/lock.json` 当前 Runtime 权威版本（§10.3，独立 PR，详见 `evidence/p0b/AW-independent-PR-instructions.md`）。
2. **台账乱码**：task-handoff.json 31 项任务标题/字段乱码（G28–G59 区间）→ 修复后重跑 `node scripts/delta-task-verify.mjs --validate`。
3. **依赖闭包差异**：lock 声明 4 项 delta_extension_packages vs closure 实含 2 项（`packages/connector/openapi`、`packages/host/webhook` 磁盘存在但未入闭包）→ 按实际引用决定保留或移除。
4. **中央治理映射缺口（切换前置，P5 范围）**：aw `rulesets.json` governed_branches 与 `gate-contract.json` 均未涵盖 `engine/dah` / `engine/dsh`；`dsh-upstream-validation.json` target_branch 仍为 `custom` → 正式切换前需扩展（本轮仅记录，不修改）。
5. **engine/dah 历史保护前置**：GitHub Ruleset 无 `refs/heads/engine/dah` 条目；原 main 重命名时保护条件需随迁（P5/P6 前置核查项）。
6. PR #521：已 MERGED、无开放 PR、无冲突 → **无需处理**（记录核查结论）。

非阻塞验证点（移交 P0C/P1）：CLI 对 `dsh-client-ui-*` 共享包的依赖是否引入 GUI/WebView 运行时依赖（真实 CLI 运行验证）；Desktop/Web 单源桥（`__DSH_TRANSPORT__`）在宿主隔离改造后的语义保持。

## 11. 结论

- **PASS**：P0A 全部核查项均有真实命令输出或明确的权限记录（无权限不足项），未执行任何禁止操作，本报告即为 P0A 基线证据。
- 环境与认证满足继续施工条件；无 WAITING_APPROVAL 事项（本轮未触碰 R3、分支重命名、保护规则变更）。
- Next slice: **P0B（Baseline Repair）**——按 §10 清单 1–3 执行，4–5 仅在 P5 前置时处理；未完成 P0A 报告前不得跨阶段的要求已满足（本报告即 P0A 输出）。

> 证据边界：本报告所有 SHA、Ruleset、PR 状态为 2026-12-25 实测快照；`main`/`engine/dsh` 分支内容仅核对了 HEAD 主题与保护状态，未逐文件审计（P0 范围）。工作区内新增的 `evidence/p0a/` 目录为本报告唯一写入物，属隔离核查证据，不修改任何被跟踪文件（git status 变化仅此目录）。
