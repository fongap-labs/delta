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

### P0-1 当前代码审计状态（PR #181 合并后，2026-12-06）

当前 Delta `dev` 代码基线为 [PR #181 合并提交](https://github.com/fongap-labs/delta/commit/d953cbf36a739fea206b0d6565f18fe1135dfdf7)，根 Git Tree 为 [`2c75f5f96f7b7f15ff3309b8dd70133403c5d37d`](https://github.com/fongap-labs/delta/tree/2c75f5f96f7b7f15ff3309b8dd70133403c5d37d)。完整递归树未截断，包含 11,163 个条目、9,311 个 blob、84,502,555 字节（80.59 MiB）、978 个 Markdown 文件和 364 个工程脚本。pnpm 工作区有 339 个项目（不含仓库根项目），其中 321 个是内部包；跟踪树中有 361 个文件名精确为 `package.json` 的清单，另有 `apps/web/tests/fixtures/plugins/fixture-bundle/search.package.json` 测试夹具。PR #174 的静态清单分析均成功解析且包名唯一；PR #175、#176、#179 与 #181 未修改包清单或工作区配置。330 个 `packages/**/package.json` 清单中 321 个属于工作区、9 个不属于工作区；全部 21 个工作区外清单由这 9 个包清单和 12 个插件测试夹具组成，其中 9 个包清单含 2 个技能文档模板和 7 个 Typert 生成器测试夹具。生成器回归会复制远端模型夹具并读取其中的包清单，因此这些模板和夹具不能按废弃包删除。

PR #163 至 #170 记录了规模与依赖审计、重试取消语义、Goal Round 回归、中央测试包以及 Pi AI 和 DeepSeek HTTP 状态分类修复。PR #172 删除两份误跟踪的 Typert 随机生成产物并忽略同类临时目录；PR #173 移除 20 份与最终态快照完全相同的流式快照，同时保留两路断言及 4 份差异基准；PR #174 为 Bash 与 PowerShell 后台进程增加终止请求失败后的任务层重试，PR #175 更新审计记录；PR #176 修复适配器与 subprocess 在信号请求前提交终止状态、使底层重试仍被阻断的问题。PR #174 的 Action Worker Central CI run `47606462030` 中 Security、Linux 与 Windows 均通过；开发治理工作流 `47607629270` 执行受控 squash merge。PR #176 的 Action Worker Central CI run `47610430557` 中 Security、Linux 与 Windows 均通过；`Dev PR Governance` 与 `validate-merge-dev` 均通过，受控 squash merge 在 run `47611520385` 完成，合并提交的 `Dev Merge Receipt` 与 `Dev Write Guard` 均通过。PR #179 让 Pi AI 模型目录发现和基于 fetch 的模型请求拒绝 HTTP 重定向，其 Action Worker Central CI run `47616102144` 的 Security、Linux 和 Windows 均通过，`Dev PR Governance` 与 `validate-merge-dev` 在 run `47617075697` 通过后受控合入。PR #181 让插件管理器的 Agent 工具列表省略带查询串的 HTTP(S) 组合包来源；中央 CI run `47617757727` 的 Security、Linux 和 Windows 均通过，治理 run `47618917997` 的 `Dev PR Governance` 与 `validate-merge-dev` 通过并完成受控 squash merge。

PR #174 合并提交上的静态依赖扫描得到 816 条 workspace 运行及可选依赖边、1,230 条 peer 依赖边和 3,434 条开发依赖边；PR #175、#176、#179 与 #181 未修改包清单或工作区配置，这些静态计数适用于当前基线。运行及可选依赖图无有向环；将 peer 边纳入后，唯一环是 Cordis、Cordis Plugin Include 和 Cordis Plugin Loader 之间已知的三节点兼容 peer 环。其他更宽依赖强连通分量均需要至少一条开发依赖边，不能据此推断为运行时循环。此静态扫描不覆盖动态 Cordis 装配、实际发行闭包或插件运行加载路径。

全量树和清单分析没有提供安全裁剪这些有效 fixture、许可证、品牌资源或消费者依赖包的依据。P0-2 的包数与仓库规模挑战目标仍未达成；不得靠删除有效功能、兼容契约或回归覆盖虚减指标。中央源码与构建检查也不替代 Windows 用户设备实机运行、macOS/Linux 产品运行、动态网络抓取、插件现场兼容或绑定当前代码基线的发行验收；性能目标仍缺少同环境前后实测数据。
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

Delta 普通开发从最新 `main` 创建职责清晰的任务分支，通过 PR 返回 `main`；`next` 为独立技术路线，仅在其路线内开发并以 PR 返回 `next`，不跨路线合并。提交和 PR 标题、正文、测试及中央预检遵守 Action Worker 当前治理。

## 五、相关文件

- [架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md)
- [能力矩阵](DELTA_CAPABILITY_MATRIX.md)
- [首轮导入基线](DELTA_FIRST_IMPORT_BASELINE.md)
- [四项产品能力来源](DELTA_FEATURE_SOURCES.md)
- [实验实现排除边界](DELTA_EXPERIMENTAL_EXCLUSIONS.md)
- 旧静态包清单已随零继承清理移除；它绑定首次导入的历史工作区，不能作为未来 DSH 候选的依赖闭包。新候选须按锁定源码重新生成清单并绑定候选 SHA。
- [上游锁定文件](../../upstream.lock.json)

### DSH 受控内核升级验收

上游镜像、产品内核采用与产品发行相互独立。Action Worker 在候选草稿上复用既有 DSH 验证工作流：PREPARE 在无写权限的可信基线先解析官方 npm 依赖锁，Linux 与 Windows x64 分别按同一锁真实安装、复核补丁锚点与原始运行时摘要；中央仅追加版本专属数据，不修改原权限或裁剪决定。新依赖名称、上游信任边界变化、无法重放的补丁锚点均转人工审核。Linux x64 与 Windows x64 安装树摘要分别锁定，不用一种平台的摘要代替另一种。

L1 验证官方 tag、npm 产物、依赖及既有裁剪决策；L2 真实编译装配并测试两平台 ACP 启动、连接、会话与关闭；L3 真实审批、产品回归及旧内核创建会话、新内核恢复会话的兼容验证。Linux 性能采用同一执行机、三对冷 ACP 测试组的中位数，候选不得超过基线 25% 或 500 ms 噪声余量中较宽的一项。跳过、缺少报告、失败或快照变化不能成为 PASS。L1–L3 通过后才进入中央普通合并门禁；合并不会直接发布安装包。

RC.1 Linux x64 已锁定安装树实测两次均为 `19abe5463982cb7ee9800ec5ad47eaf2ef604df774f0b8ce0a12d211cb470ef4`（133163 文件、8467 目录、12 符号链接，1397089095 字节）。保留已审查 system 原生封装的 Linux x64 平台依赖后，真实 ACP、权限、产品 Web 内核及会话恢复 8/8 通过；此为当前基线验证，不是尚未发布的新 DSH 版本验收。

#### 版本专属人工审查的补丁（RC.2）

RC.2 的官方源提交与 RC.1 的真实 Git 差异为 587 个文件（455 个 package.json 仅变更版本，native/system/package.json 仅变更测试脚本，131 个非 package.json 文件）。运行源码变更集中在 UI 与 file-operations；后者将 POSIX 新文本创建改为 0644（受 umask 限制）。Delta 维持 0600；官方其余发布改动由真实产品验收覆盖，不把源代码审查视为产品 PASS。

将精确的上游前后提交、官方 tarball 摘要和完整 Git raw diff 摘要绑定到本次版本的已审核补丁 manifest。只有该 manifest 已经通过普通产品 PR 合入可信基线，候选才可复用它；候选不得修改或自行提交审批声明。PREPARE 双平台独立验证补丁目标字节、依赖锁与安装树，L1 核对官方差异摘要，L2/L3 继续执行真实验收；仍保留正常中央门禁。未审查的敏感变化、摘要漂移、任一平台测试失败均停止采用。当前产品锁仍为 RC.1。
