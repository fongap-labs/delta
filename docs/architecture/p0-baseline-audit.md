# P0 基线与架构审计

> 状态：进行中。本文记录 `next` 在 2026-12-11 的实测基线、与目标架构的差距以及后续可独立验收的切片。它不把规划写成已完成能力。
>
> 本文包含两个待合并 PR 的实测结果：Headless 入口（#207）与移除未启用更新插件/刷新依赖锁（#208）。未合并前，这些能力不属于 `next` 的当前事实。

## 1. 结论摘要

Delta 已经具备可信 Runtime 的骨架：Rust 权威控制面、审批、账本、幂等、沙箱、Capability ABI、Skill、MCP、自动化和恢复路径都在 `next` 中真实存在，Rust 与前端测试基本可用。当前最大的差距不在“再写一个 Agent”，而在以下四件事：

1. 产品边界仍是三域（办公、研究、创作），尚未把 Coding 纳入统一工作能力；
2. 只有单一 Delta Agent，没有统一的 Agent Adapter、子 Agent 和团队协作；
3. 没有 DeepSeek Harness 插件兼容层，也没有真实插件兼容矩阵；
4. 桌面 UI 仍集中在少数超大模块，Headless/远程部署只有最小 CLI，没有 Transport 服务端。

P0 的首要交付不是扩大功能面，而是把边界、可验证入口和工程基线固定下来。

## 2. 审计基线

| 项目 | 实测 |
|---|---|
| 基线提交 | `474cf3df`（`origin/next`） |
| 审计日期 | 2026-12-11 |
| 跟踪文件 | 768 |
| Git 对象 | 约 46.5 MiB（packed） |
| Rust | 147 个文件，约 80.9k 行 |
| TypeScript | 141 个文件，约 15.2k 行 |
| TSX | 138 个文件，约 27.7k 行 |
| Python | 109 个文件，约 12.0k 行 |
| Rust crate | 6 个（`delta-core`、`delta-computer`、`delta-connect`、`delta-sdk`、`delta-stt`、`delta-sync`） |
| Rust 锁文件 | 8 个，按 crate 分开 |
| 前端测试 | 81 个文件，532 个测试通过（移除未启用 updater 后） |
| Rust 单元测试 | 1045 个；排除本机挂起的 Windows AppContainer/Shell 测试后 1018 通过、4 ignored |
| Rust 集成测试 | `contract_wire` 20、`native_recovery_e2e` 1、`redaction_golden` 4、`tool_loop_e2e` 2、`headless_cli` 3 |
| 前端生产构建 | JS 约 1.15 MB（gzip 335 kB），PDF worker 约 1.26 MB |
| Headless | `delta-headless` 自检通过；本地 mock OpenAI SSE 端到端 Run 完成 |

环境限制：本机没有 Python、`uv`、Docker；Windows AppContainer 相关测试会挂起超过 60 秒。上述数字是可复现的本地基线，不代表其他平台的完整结果。

## 3. 现有 Authority 映射

| 目标职责域 | 当前主要实现 | 权威所有者 |
|---|---|---|
| Experience | `apps/desktop/src`（React） | UI 只拥有展示与交互，不拥有业务事实 |
| Runtime | `runtime.rs`、`runtime/*`、`core_control_plane.rs`、`control_plane.rs` | `Rust RuntimeHost` / `CoreControlPlane` |
| Trust | `policy.rs`、`approval.rs`、`ledger.rs`、`idemlog.rs`、`egress.rs`、`capability/*sandbox*` | Rust Trust 模块 |
| Work | `artifact.rs`、`source_citation.rs`、`validation.rs` | Rust Work 模块 |
| Capability | `capability/`、`skills.rs`、`mcp*.rs`、`extension_manifest.rs` | `Rust Capability Host` + `Worker/MCP` 边界 |
| Automation | `automation.rs`、`inbox.rs`、`folder_trigger.rs` | Rust Automation 模块 |
| Intelligence / Learning | `memory.rs`、`retrieval/`、`conversation_search.rs`、`runtime` 中的压缩与上下文预算 | `Rust Runtime / Memory` |
| Storage | `application.rs`、`taskstore.rs`、各 SQLite 文件 | 各领域自己的 Store，尚无统一存储抽象 |
| Platform | `apps/desktop/src-tauri`、`delta-computer`、`delta-stt`、`packaging/` | 平台外壳，不拥有 Runtime 权威 |

结论：现有 Rust 控制面已经具备“一个领域一个 Authority”的基础；主要问题是逻辑职责域没有在文档和代码入口上完全对齐，尤其是 Intelligence、Storage、Platform 仍隐含在 Runtime/桌面中。

## 4. 与目标的差距

| 目标 | 当前状态 | 差距与影响 | 优先级 |
|---|---|---|---|
| 四产品域（办公/研究/创作/Coding） | 文档仍为三域；`DELTA_BLUEPRINT.md` 明确“不做 Coding Agent” | 产品边界、工具集、验证流程和 UI 入口都缺 Coding 闭环 | P0 |
| 三级模块化 | 已有 crate/模块边界，但存在 `App.tsx`、`core_control_plane.rs` 等超大文件 | 变更耦合、审查成本高；没有稳定公共合同索引 | P0/P1 |
| `Agent Router` / `Subagent` / `Team` | 只有静态 `DELTA_AGENT`，无子 Agent、团队板和并行协作 | 无法按任务选择 Native/外部 Agent，也无法交叉验证 | P1 |
| 外部 Agent Adapter | 没有统一 Adapter；仅有 MCP/Connector | `Codex`、`Claude Code`、`OpenCode`、`Gemini CLI` 无法接入 | P1 |
| Harness 插件兼容 | 文档多次借鉴 Harness，但没有兼容运行环境或插件矩阵 | 无法复用 Harness 生态，也无法独立启停 | P1/P2 |
| 上下文工程 | 已有预算、压缩、工具结果外置、记忆 | 缺统一 `Context Engine`、经验记忆和 `Skill` 晋级闭环 | P1 |
| 多 Agent UI | 当前 UI 围绕单 Agent 会话 | 缺 Agent 选择、委派、团队进度和交叉验证展示 | P2 |
| Headless / Docker | `delta-headless` CLI 已可用 | 缺 HTTP/SSE、认证、Inbox CLI、可验证 Dockerfile | P0/P3 |
| UI 体验 | 单页应用，品牌色已集中；`App.tsx` 约 2.0k 行，`Transcript.tsx` 约 1.3k 行 | 信息密度高、面板堆叠；移动/平板适配未验证 | P3 |
| 工程治理 | 无根 Cargo workspace；8 个锁文件；更新插件已删除 | 依赖版本分散；本地全量测试存在挂起项；缺性能基线 | P0/P1 |
| 性能目标 | 未建立冷启动、内存、Token、取消延迟基线 | 无法证明 30%～70% 的提升 | P0 |

## 5. 主要风险

1. **测试可靠性**：Windows AppContainer/Shell 测试在本机挂起，说明测试缺少统一的墙钟超时或环境前置检查；这会拖慢 CI 和本地回归。
2. **边界漂移**：三域文档与四域目标并存；如果不先更新权威文档，后续 Coding/外部 Agent 改动会缺少合同依据。
3. **Headless 安全**：当前 CLI 不监听网络；未来增加 HTTP/SSE 时必须先有认证、工作区隔离和出站规则，不能把 Tauri 的隐式信任带到服务端。
4. **依赖分散**：每个 crate 独立锁文件，升级和漏洞处置需要重复操作；但立即引入 workspace 会影响 Tauri 打包路径，需要单独验证。
5. **UI 单点复杂度**：`App.tsx` 同时承担会话、导航、任务、更新、通知等职责，任何新 Agent 能力都会继续放大它。

## 6. 建议的实施切片

### P0-1 边界与文档对齐（独立 PR）

- 新增 ADR，记录四产品域、九职责域、外部 Agent 边界与 Harness 兼容为“目标能力”，不改变当前 Authority。
- 更新 `target-architecture.md`、`README.md`、`DELTA_BLUEPRINT.md` 的相关章节；删除“不做 Coding Agent”的旧结论，改为“Coding 是统一工作能力的一部分，不另建 IDE/Runtime”。
- 验收：文档不再互相矛盾；ADR 索引更新；不修改运行代码。

### P0-2 Headless 闭环（独立 PR）

- 为 `delta-headless` 增加 Inbox 列表/处理命令，让 unattended Run 可以在无桌面环境完成审批或明确拒绝。
- 增加最小 HTTP/SSE Transport（默认绑定 loopback，要求 bearer token），复用同一 `CoreControlPlane`，不复制业务逻辑。
- 提交经过实际构建验证的 Dockerfile；如果本机没有 Docker，必须在 PR 中标注“未实机验证”，不得声称完成。
- 验收：无桌面环境下完成一次需要审批的任务；取消/超时/恢复路径可复现。

### P0-3 测试与性能基线（独立 PR）

- 为 AppContainer/Shell 测试增加统一超时与环境能力探测，挂起必须转为明确失败或跳过，而不是无限等待。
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

- Windows AppContainer 全量测试未完成（本机挂起）。
- Linux/macOS 沙箱与构建未在本机验证。
- Docker 镜像与远程 Headless Transport 尚未实现。
- 外部 Agent CLI、Harness 插件和真实模型兼容矩阵尚未开始。
- 性能量化目标尚未建立基线。

## 8. 维护约定

- 每个切片从 `next` 创建任务分支，通过 PR 合并；不直接修改 `next`、`main` 或 `dev`。
- 代码标识符、合同与日志用英文；本文与面向人的文档用简体中文。
- 新能力必须有实际运行证据；未运行的原型在文档和 PR 中明确标注。
