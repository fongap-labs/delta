# Delta 产品治理与持续开发计划

本计划记录现有 Delta 产品的治理和工程工作范围，不表示尚未实现或验收的目标已经完成。首轮源码分析与导入事实保留在 [首次导入基线](DELTA_FIRST_IMPORT_BASELINE.md)；当前产品边界见 [架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md) 和 [能力矩阵](DELTA_CAPABILITY_MATRIX.md)。

## 一、产品目标与当前交付范围

Delta 的长期目标是本地优先、开放扩展、隐私受控的通用智能工作平台，支持多模型和多 Agent 协同，覆盖 Windows、macOS、Linux 桌面及 Docker 部署。统一界面采用 React 与 TypeScript；桌面目标为 Tauri 2 与 Rust 系统底座，Agent 内核继续采用受控 TypeScript 运行时。桌面与 Docker 共用 Web 前端、Agent 执行内核和业务逻辑；具体平台、模块及权限状态以架构治理和能力矩阵为准。

当前发行合同仅覆盖 Windows x64 便携包，目录为 `App/`、`Data/`、`Other/`。桌面 Host、CLI、SDK、Headless 和插件接口可以作为内部运行组件保留，不因此批准独立 CLI、TUI 或 SDK 发行。当前开发提交没有可替代实际发行候选的最终构建、运行和产物验收证据。

产品能力包括 Agent、模型、会话、上下文、工作区、文件和终端工具、权限、插件、Skills、MCP、ACP、浏览器、CUA、Forge、Worktree、办公文档和本地自动化。LiveShare 专属实现及中继不属于产品能力；排除 Harness 实验实现不等于删除同类 Delta 能力。

## 二、优化前工程基线

本轮规模审计的起始基线为远程 `dev` [提交](https://github.com/fongap-labs/delta/commit/fc49c2c08ab116ad1cc26e692fa2dd455ca8f960)（2026-12-04）；后续合并不回写这份基线快照。文件数与字节数按该提交的完整 Git 树统计；工作区项目按 `pnpm-workspace.yaml` 匹配的项目清单统计，测试夹具目录内的独立 package.json 不计入工作区项目。

| 指标 | 本轮基线实测 | 挑战目标 |
|---|---:|---:|
| 跟踪文件 | 9,331 | ≤4,500 |
| pnpm 工作区项目 | 338（其中内部包 320） | ≤65 |
| Markdown 文件 | 990 | ≤350 |
| `scripts/` 下 TS、JS、Python、PowerShell 和 Shell 文件 | 365 | ≤90 |
| 跟踪文件容量 | 84,378,582 字节（80.5 MiB） | ≤40 MiB |

数字差距是审计入口，不构成直接删除依据。当前 Markdown 中至少有 325 个 `apps/web/tests/expected/*.expected.md` 回归快照、320 个包级 README、62 个子系统参考页和 34 个持久化历史格式文档；这些内容分别承担测试期望、包契约、模块边界和数据兼容证据，未经消费者与覆盖分析不能删除或合并。挑战目标需要与包归并、文档重复性及测试载体一起评估，不能靠把快照改扩展名来虚减指标。

现有 `docs/module-graph.md` 中可解析出 313 个共享实例包和 847 条 peer 依赖边，peer 子图未发现环；该图只覆盖 peer 关系，不能代表 dependencies、optionalDependencies、devDependencies、动态 Cordis 装配或发行运行时闭包。此前[基线提交](https://github.com/fongap-labs/delta/commit/dbbafb55a0ad2c64018863cb2906c4edc556e711)记录的完整依赖循环统计不自动适用于本轮基线，在 P0-2/P0-3 删除模块前仍须按当前提交重算静态依赖和动态装配闭包。

当前大体积候选包括生成的 `packages/extensions/tool-cordis/src/api-catalog.ts`（692,633 字节）、`patches/lexical` 的 0.49.0 补丁文件（647,960 字节）、办公预览回归夹具 `apps/web/tests/fixtures/office/preview.ppt`（606,720 字节）及生成的客户端 slot catalog（349,509 字节）。它们可能分别服务于模型上下文、第三方修复、回归测试和运行时能力；未查明加载路径及消费者前不得裁剪。

本次 Git 树盘点不提供冷启动、空闲内存、本地工具调度、上下文 token、CI 时长或跨平台运行基线。起始基线之外的扫描或构建结果不作为本轮验收证据；这些指标须按对应环境和源码 SHA 单独建立。

### P0-1 当前代码审计状态（PR #170 合并后，2026-12-06）

当前 Delta `dev` 代码基线为 [PR #170 合并提交](https://github.com/fongap-labs/delta/commit/c241174104758ec7e5c7f45be68c9297951d98ea)，根 Git Tree 为 [`c2eb134ae872d0f17440c226a5df8466d106041c`](https://github.com/fongap-labs/delta/tree/c2eb134ae872d0f17440c226a5df8466d106041c)。完整递归树未截断，包含 11,187 个条目、9,333 个 blob、84,540,261 字节（80.62 MiB）、978 个 Markdown 文件和 364 个工程脚本。pnpm 工作区有 339 个项目，其中 321 个是内部包；330 个 `packages/**/package.json` 清单中有 9 个不属于工作区。额外 21 个非工作区清单分为 12 个插件测试夹具、2 个技能文档模板和 7 个 Typert 生成器测试夹具；生成器回归会复制远端模型夹具并读取其中的包清单，因此这些模板和夹具不能按废弃包删除。

PR #163 至 #167 记录了规模与依赖审计、重试取消语义、Goal Round 回归及中央测试包；PR #168 修复 DeepSeek 按外层 HTTP 状态分类，PR #169 固定其中央回归测试包。PR #170 将 Pi AI HTTP 402 显式映射为 `QUOTA`、HTTP 408 显式映射为 `TIMEOUT`，并固定包含冲突正文回归的 Worker PR #2349 合并版本。PR #170 的 Action Worker Central CI run `47598242409` 中 Windows、Linux 与 Security 均通过；Worker 开发治理及 `validate-merge-dev` run `47599269418` 通过，代码合并提交为 `c241174104758ec7e5c7f45be68c9297951d98ea`。

PR #158 至 #170 未更改 `package.json` 或 `pnpm-workspace.yaml`。此前依赖审计的包名唯一、`workspace:` 引用可解析、运行依赖无有向环，以及 Cordis 三节点 peer 兼容环结论仍适用。已检查的非工作区清单均为测试夹具或模板；本次没有找到可在不损害功能与回归覆盖的前提下安全删除或合并的包。P0-2 包数与仓库规模挑战目标仍未达成，不能靠删除这些有效夹具或模板达标。

这些中央源码与构建检查不替代 Windows 用户设备实际运行、macOS/Linux 产品运行、动态网络抓取、插件现场兼容或绑定当前代码基线的发行验收；性能目标也没有同环境前后实测数据。
## 三、实施阶段

| 阶段 | 范围 | 完成证据 |
|---|---|---|
| P0-1 基线审计 | 复现源码、依赖、构建、测试、运行、隐私和发布现状，识别真实故障与高风险依赖 | 基线数据绑定提交、工具版本和环境；源码扫描、测试、实机运行及发行证据分别记录 |
| P0-2 精简与依赖收敛 | 按实际消费者和动态装配裁剪冗余文档、代码、资源、内部包、脚本和配置；拆除经证据确认的循环或隐式依赖 | 每项删除均有引用与依赖闭包证据；必要功能、公开接口和回归覆盖保留 |
| P1-1 Agent 与上下文 | 优化任务规划、并发调度、持久化恢复、预算、纠错、上下文检索/压缩和可追溯记忆 | 长任务、并发、取消、恢复、重试、预算耗尽和成果验证场景通过 |
| P1-2 模型、插件与工具 | 收敛模型接口、故障切换、插件兼容层、MCP/Skills/外部 Agent 及共享工具环境 | 声明支持范围逐项真实运行；权限、预算、隔离和异常恢复均通过 |
| P1-3 隐私、权限与数据 | 从源码清理非必要采集，实现最小权限和本地审计；以 SQLite 与文件系统承担结构化状态、日志和成果数据 | 静态依赖闭包、动态网络捕获、越权拒绝、数据迁移、崩溃恢复、备份与回滚通过 |
| P1-4 UI、桌面与部署 | 保留 React/TypeScript 界面并统一产品体验；渐进迁移到 Tauri 2/Rust；验证 Windows、macOS、Linux、Docker 与便携目录 | Electron 仅在替代方案通过各目标平台运行、数据、权限和发行验收后移除 |
| P0-4 最终验收 | 对性能、安全、兼容、稳定性和发行范围进行同环境复测 | 所有量化指标给出前后实测值、环境和差距；未经验证的平台、插件或目标不得标记完成 |

各阶段按可独立验证和回滚的变更实施。仓库规模目标不得通过删除有效功能、降低测试标准或转移复杂度达成；实测未达到挑战指标时记录原因和剩余空间。

## 四、统一验收与变更约束

每项验收须记录 Delta 源码 SHA、Harness 来源 SHA、中央策略版本、构建环境、产物版本及 SHA-256、操作步骤、预期、实际结果和脱敏证据。源码检查、自动化测试、真实 Windows 运行、动态网络验证、中央门禁、插件兼容和发行产物验收分别记录。

不得导入未经裁剪的 Harness、重建已存在的 Agent/会话/插件内核、复制中央治理、增加重复分析器或工作流、机械迁移目录、批量替换 DSH 标识、删除有效测试、放宽中央门禁、重写 Git 历史，或将未验收的平台和能力标为完成。

Delta 普通开发从最新 `dev` 创建职责清晰的任务分支，通过 PR 返回 `dev`。未经维护者授权，不将 `dev` 合并或转移到 `main`。提交和 PR 标题、正文、测试及中央预检遵守 Action Worker 当前治理。

## 五、相关文件

- [架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md)
- [能力矩阵](DELTA_CAPABILITY_MATRIX.md)
- [首轮导入基线](DELTA_FIRST_IMPORT_BASELINE.md)
- [四项产品能力来源](DELTA_FEATURE_SOURCES.md)
- [实验实现排除边界](DELTA_EXPERIMENTAL_EXCLUSIONS.md)
- [静态包清单](DELTA_PACKAGE_INVENTORY.json)
- [上游锁定文件](../../upstream.lock.json)
