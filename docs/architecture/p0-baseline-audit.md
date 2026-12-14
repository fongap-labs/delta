# P0 基线与架构审计

> 状态：进行中。本文记录 `next` 在 2026-12-14 的基线、与目标架构的差距以及后续可独立验收的切片。静态清点以本次审计基线 `a2aa9035` 为准；不把规划写成已完成能力。
>
> Headless 入口（#207）、Inbox 控制通道（#211）和更新依赖清理（#208）均已进入当前 `next`。下面的验证数据注明了实际运行环境与范围。

## 1. 结论摘要

Delta 已经具备可信 Runtime 的骨架：Rust 权威控制面、审批、账本、幂等、沙箱、Capability ABI、Skill、MCP、自动化和恢复路径都在 `next` 中真实存在，仓库也有 Rust 与前端验证套件；本次审计只执行了文中注明的 Headless 控制测试。当前最大的差距不在“再写一个 Agent”，而在以下四件事：

1. 基线 `a2aa9035` 的产品与架构文档将 Coding 排除在产品范围之外；本次切片正在把它纳入统一 Runtime，并增加只读代码搜索和 Coding 工作技能；
2. 只有单一 Delta Agent，没有统一的外部 Agent Adapter、子 Agent 和团队协作；
3. 没有 DeepSeek Harness 插件兼容层，也没有真实插件兼容矩阵；
4. 桌面 UI 仍集中在少数超大模块；Headless 已有 CLI、Inbox 和本地 TCP 控制通道，但没有 HTTP/SSE Transport 或已验证的 Docker 镜像。

P0 的首要交付不是扩大功能面，而是把边界、可验证入口和工程基线固定下来。

## 2. 审计基线

| 项目 | 实测 |
|---|---|
| 基线提交 | `a2aa9035`（`origin/next`，2026-12-12） |
| 审计日期 | 2026-12-14 |
| 跟踪文件 | 770 |
| Rust | 148 个文件，87,341 行 |
| TypeScript | 141 个文件，16,583 行 |
| TSX | 136 个文件，29,406 行 |
| Python | 109 个文件，14,339 行 |
| Rust crate（Rust 软件包） | 6 个基础软件包（`delta-core`、`delta-computer`、`delta-connect`、`delta-sdk`、`delta-stt`、`delta-sync`），组成运行时、桌面能力、连接器与同步组件 |
| Rust 锁文件 | 8 个，按 crate / 应用分开；另有 `uv.lock` |
| Headless 控制测试 | 基线只运行 `delta-headless` 测试目标：1 通过；需要本机 loopback 权限 |
| Coding 搜索基线 | 尚无代码库文本搜索工具；文件读写与 Shell 已存在 |

环境限制：本机 Rust 1.100.1、Node.js 26.13.0、npm 11.20.0 可用；没有 Python、`uv`、Docker 或前端 `node_modules`。沙箱内 loopback 测试收到 Windows 错误 10013；在授予本机 loopback 访问后，基线 Headless 测试通过。Linux/macOS 与 Docker 未验证。此前 `474cf3df` 上的前端 / Rust 全量数字属于历史结果，不作为本基线的当前验证。

## 3. 现有 Authority 映射

| 目标职责域 | 当前主要实现 | 权威所有者 |
|---|---|---|
| Experience | `apps/desktop/src`（React） | UI 只拥有展示与交互，不拥有业务事实 |
| 运行时（Runtime） | `runtime.rs`、`runtime/*`、`core_control_plane.rs`、`control_plane.rs` | Rust RuntimeHost（运行时主机）与 CoreControlPlane（核心控制面） |
| 信任（Trust） | `policy.rs`、`approval.rs`、`ledger.rs`、`idemlog.rs`、`egress.rs`、`capability/*sandbox*` | Rust 信任模块，负责权限、审批与审计边界 |
| 工作（Work） | `artifact.rs`、`source_citation.rs`、`validation.rs` | Rust 工作模块，负责成果、来源和验证状态 |
| 能力（Capability） | `capability/`、`skills.rs`、`mcp*.rs`、`extension_manifest.rs` | Rust 能力主机与 Worker/MCP 边界，提供受控工具扩展 |
| 自动化（Automation） | `automation.rs`、`inbox.rs`、`folder_trigger.rs` | Rust 自动化模块，管理触发器、收件箱和通知 |
| Intelligence | `memory.rs`、`retrieval/`、`conversation_search.rs`、`runtime` 中的压缩与上下文预算 | `Rust Runtime / Memory` |
| Storage | `application.rs`、`taskstore.rs`、各 SQLite 文件 | 各领域自己的 Store，尚无统一存储抽象 |
| Platform | `apps/desktop/src-tauri`、`delta-computer`、`delta-stt`、`packaging/` | 平台外壳，不拥有 Runtime 权威 |

结论：现有 Rust 控制面已经具备“一个领域一个 Authority”的基础；主要问题是逻辑职责域没有在文档和代码入口上完全对齐，尤其是 Intelligence、Storage、Platform 仍隐含在 Runtime/桌面中。

## 4. 与目标的差距

| 目标 | 当前状态 | 差距与影响 | 优先级 |
|---|---|---|---|
| 四产品方向（办公/研究/创作/Coding） | 基线文档仍为三域；本切片更新产品合同并补充 `grep` 和 Coding Skill | 更完整的项目编辑、验证入口及外部 Agent 协作仍待后续切片 | P0 |
| 三级模块化 | 已有 crate/模块边界，但存在 `App.tsx`、`core_control_plane.rs` 等超大文件 | 变更耦合、审查成本高；没有稳定公共合同索引 | P0/P1 |
| `Agent Router` / `Subagent` / `Team` | 只有静态 `DELTA_AGENT`，无子 Agent、团队板和并行协作 | 无法按任务选择 Native/外部 Agent，也无法交叉验证 | P1 |
| 外部 Agent Adapter | 没有统一 Adapter；仅有 MCP/Connector | `Codex`、`Claude Code`、`OpenCode`、`Gemini CLI` 无法接入 | P1 |
| Harness 插件兼容 | 文档多次借鉴 Harness，但没有兼容运行环境或插件矩阵 | 无法复用 Harness 生态，也无法独立启停 | P1/P2 |
| 上下文工程 | 已有预算、压缩、工具结果外置、记忆 | 缺统一 `Context Engine`、经验记忆和 `Skill` 晋级闭环 | P1 |
| 多 Agent UI | 当前 UI 围绕单 Agent 会话 | 缺 Agent 选择、委派、团队进度和交叉验证展示 | P2 |
| Headless / Docker | `delta-headless` CLI 有 `inbox list` / `inbox resolve`；运行中的任务可通过带 token 的本地 TCP 控制通道列出和处理 Inbox | 缺 HTTP/SSE Transport 和可验证 Dockerfile；Docker 未在本机验证 | P0/P3 |
| UI 体验 | 单页应用，品牌色已集中；`App.tsx` 约 2.0k 行，`Transcript.tsx` 约 1.3k 行 | 信息密度高、面板堆叠；移动/平板适配未验证 | P3 |
| 工程治理 | 无根 Cargo workspace；8 个锁文件；更新插件已删除 | 依赖版本分散；本次审计未运行 Rust/前端全量测试；缺性能基线 | P0/P1 |
| 性能目标 | 未建立冷启动、内存、Token、取消延迟基线 | 无法证明 30%～70% 的提升 | P0 |

## 5. 主要风险

1. **验证覆盖**：本机仅验证了 Headless 控制测试；完整 Windows 沙箱测试、Linux/macOS 构建和前端套件未运行。新增跨平台能力前需先确认 CI 覆盖与运行时限制。
2. **边界漂移**：基线文档把 Coding 排除在产品范围之外；本切片更新产品与架构合同，并补充最小 Coding 能力，后续外部 Agent 仍需单独定义边界。
3. **Headless 安全**：现有带 token 的本地 TCP 通道不能直接代表远程服务端安全。增加 HTTP/SSE 时必须具备认证、工作区隔离和出站规则，不能把 Tauri 的隐式信任带到服务端。
4. **依赖分散**：每个 crate 独立锁文件，升级和漏洞处置需要重复操作；但立即引入 workspace 会影响 Tauri 打包路径，需要单独验证。
5. **UI 单点复杂度**：`App.tsx` 同时承担会话、导航、任务、更新、通知等职责，任何新 Agent 能力都会继续放大它。

## 6. 建议的实施切片

### P0-1 Coding 边界与首个工具切片（当前任务分支）

- 新增 ADR，记录四产品方向、九职责域、外部 Agent 边界与 Harness 兼容为目标能力，不改变当前 Authority。
- 更新 `target-architecture.md`、`README.md`、`DELTA_BLUEPRINT.md`，将 Coding 作为统一工作能力，不另建 IDE/Runtime。
- 增加受现有读授权约束的有界代码搜索与内置 Coding 工作技能；不声称已实现外部 Agent、Harness 或完整 IDE 能力。
- 验收：文档合同对齐；搜索工具有注册、路径授权、资源上限和脱敏行为验证；相关 Rust 检查通过。

### P0-2 远程 Headless 与容器部署（后续切片）

- 增加最小 HTTP/SSE Transport（默认绑定 loopback，要求 bearer token），复用同一 `CoreControlPlane`，不复制业务逻辑。
- 提交经过实际构建验证的 Dockerfile；如果本机没有 Docker，必须在 PR 中标注“未实机验证”，不得声称完成。
- 现有 `delta-headless` 已提供 Inbox CLI 与 token 保护的本地 TCP 控制通道；扩展前须复用同一 Inbox / CoreControlPlane 权威。
- 验收：无桌面环境下完成一次需要审批的任务；取消/超时/恢复路径可复现；容器构建和运行证据明确。

### P0-3 测试与性能基线（独立 PR）

- 检查 AppContainer/Shell 测试的超时与环境前置条件；根据实际 CI 结果修复不可诊断的挂起或误失败，不得把未复现的问题写成已发生故障。
- 建立可复现的冷启动、空闲内存、工具调度、取消延迟、Token 消耗基线脚本；先记录，再优化。
- 验收：CI 快速阶段可在目标时间内失败/通过；基线数据有固定硬件、模型和任务集。

### P1-1 `Agent Adapter` 与 `Router`（独立 PR）

- 定义协议中立的 `AgentAdapter` 合同：发现、能力声明、启动、事件、取消、恢复、审批、预算。
- 先实现一个受控进程 Adapter（CLI/JSON-RPC/ACP 之一），用 mock 可执行文件做合同测试；不把任何单一协议写死。
- 接入 Agent Router 的 Native/Direct/Auto/Delegate/Team 五种模式的决策骨架；先保证 Native 行为不变。
- 验收：外部 Agent 的权限、工作区和出站控制与 Native 一致；关闭 Adapter 不影响原生能力。

### P1-2 上下文与经验闭环（独立 PR）

- 抽出 Context Engine 边界，统一系统/会话/项目/任务/工具/检索/记忆上下文；保留现有压缩与预算合同。
- 增加经验记忆候选、评估、晋级/回滚的最小状态机；未经用户授权不改变权限。
- 验收：同等任务的 Token 和上下文命中率有对比数据；旧会话迁移不丢事实。

### P3-1 UI 拆分与响应式（独立 PR 系列）

- 先拆 `App.tsx` 的状态与视图边界（会话、导航、任务、通知），不改视觉；再拆 `Transcript.tsx`。
- 统一设计 Token 和布局；品牌色保持 `#286F78` / `#60B4BF`；支持窄屏与平板。
- 验收：拆分后单元测试与 E2E 不变；首屏 JS 体积和交互延迟有前后对比。

## 7. 未验证项

- Windows AppContainer 全量测试本次未运行；本机只验证了 Headless 控制测试。
- 新增 `grep` 的 Windows 目录重解析点遍历行为已在本机通过真实 NTFS junction 验证；文件重解析点拒绝分支已编译，但未单独完成文件级运行时验证。Windows 的目录枚举仍由 `cap-std` 按固定路径执行，祖先句柄用于阻止父目录改名替换；同一已打开目录并发修改 reparse 元数据的情形未验证。
- Linux/macOS 沙箱与构建未在本机验证。
- Docker 镜像与远程 Headless Transport 尚未实现。
- 外部 Agent CLI、Harness 插件和真实模型兼容矩阵尚未开始。
- 性能量化目标尚未建立基线。

## 8. 维护约定

- 每个切片从 `next` 创建任务分支，通过 PR 合并；不直接修改 `next`、`main` 或 `dev`。
- 代码标识符、合同与日志用英文；本文与面向人的文档用简体中文。
- 新能力必须有实际运行证据；未运行的原型在文档和 PR 中明确标注。
