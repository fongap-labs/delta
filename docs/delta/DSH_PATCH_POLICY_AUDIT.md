# DSH 补丁策略审计与验收

交付基线为 Delta `main` 的 `e0c81ffacd2b213f46af33958150c5224e019c5f`、DSH `0.4.0-rc.1` 的 `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`，以及所读 Action Worker `main` 的 `74aa5ca`。正式产品 pin 仍由 `engine/lock.json` 决定。

## 九项补丁

| # | 分类和实际行为 | 产品层评估与处置 |
| --- | --- | --- |
| 01 | A。删除 base 的反馈、OTel、插件库存、Session Log 上传和 Session 遥测依赖，同时删除四个精确 Cordis 编辑块。 | 抽为 `base-privacy-dependencies`。规则检查依赖所在 JSON 区段和 Cordis 入口，Runtime 保留递归禁止包扫描。 |
| 02 | A。清理 DeepSeek provider 的 peer/dev 依赖、匿名 ID 获取、请求头、源文件、可执行 bundle 和类型声明。 | 抽为 `deepseek-anonymous-identity`。请求由 DSH provider 实际发送，单在 Delta 外层过滤无法覆盖所有调用路径。 |
| 03 | A/C。收紧 Web 包声明、Cordis 装配和 standard preset，保留本地 UI 及批准工具。 | 保留版本绑定。三份文件共同定义可执行 Web 闭包，拆分或移植需要验证各入口的能力、装配和权限。 |
| 04 | A/C。按审查过的组合绑定 Host/Client Remote、事件白名单和显式打开未安装插件详情时的单一 registry probe。 | 保留版本绑定。源码、生成协议和压缩后的贡献索引共同决定接口，单独改动任一层无法证明等价。 |
| 05 | B。原生会话 Remote 通过 ProductCore 与可替换 Adapter，保留调用形状、授权、流中止与事件投影。 | 产品逻辑已有 Core/Adapter 实现。保留由 `generate-web-session-patch.mjs` 生成的版本绑定接线，因为原生 Remote 入口仍由 DSH 建立。 |
| 06 | B。ACP 持久历史只读投影，支持 Web preset、空白会话复用、恢复、模型持久化、队列、重命名、附件和标准审批接线。 | Adapter 已负责能力探测与产品事件。保留由 `generate-acp-history-patch.mjs` 生成的版本绑定接线，底层日志、Inbox 和审批归属 DSH。 |
| 07 | B。随机回环端口下，桌面桥通过受鉴权 IPC 持久化快捷键；非桌面路径沿用浏览器存储。 | 持久化已有 Desktop 实现，保留由 `generate-desktop-shortcut-patch.mjs` 生成的版本绑定接线。需要实测保存、重启、迁移、损坏和写入失败路径。 |
| 08 | B。Creator 草稿以已批准的 standard Agent preset 创建，覆盖源码和运行 bundle。 | 保留版本绑定。该入口在原生 Web 客户端内，Runtime 或 Adapter 入口尚无等价接管证据。 |
| 09 | A。Session Title 的默认模型由共享辅助池改为当前主模型，保留显式任务配置。 | 抽为 `session-title-primary-model`。检查同名槽在源码和实际 bundle 中各有一个，并验证默认值。 |

本次新增的产品层迁移为零。03–08 的补丁文件摘要、执行顺序和产品实现保持原样。

审计开始时 `main` 为 `930b732`。施工期间合入的 #565 新增 `rc.2` 候选预审查补丁 10（C 类）。它在已发布 bundle 恢复新建文本文件的 POSIX 所有者专有模式 `0600`。本次保留其全部字节、摘要和 `reviewed_source`，并在逐文件前后摘要及产物字节相同后，为 `rc.2` 的 01、02、09 接入相同通用规则。

## 构建与治理调用链

- 优化前，`check-dsh-patch-upgrade.mjs` 从旧版本读取九项编辑锚点，在新版本逐个匹配并生成全部文件摘要；`apply-dsh-patches.mjs` 从版本目录读取全部编辑，按前后摘要写入暂存。
- 优化后，两个入口共享 `dsh-patch-rules.mjs`。通用规则集中定义，版本目录记录规则摘要和逐文件 SHA-256，剩余补丁沿用已有精确锚点。构建仍要求正式 pin、归档、安装树、补丁清单及全部预期输出字节。
- `prepare-dsh-runtime.mjs` 核实归档和安装树，按包裁剪后叠加经核验的文件，循环检查禁止依赖，再生成 `runtime.json`。Desktop 打包继续核验 runtime stamp、当前 manifest 和原生会话控制器摘要。产品层与交付入口保持原样。
- Delta 通过既有中央 Linux CI 命令运行规则回归，并将规则目录及执行器/计划器绑定至候选验证报告摘要。Action Worker 保有发现、风险分级、候选门禁、结果汇总和失败治理。
- #565 提供了可信 `PREPARE` 以及 Linux/Windows 的 L1–L3 验证。准备任务复用应用器/计划器，制品的 `patch_rules` 保存同一执行报告。已有候选的 `reviewed_source` 继续绑定两端上游提交、归档和完整源差异；新候选复用通用规则时也必须通过现有来源、依赖与真实运行门禁。

## 验证记录

本地运行环境为 Linux x64、Node 24.24.0。正式输入使用官方 npm 归档和仓库依赖锁安装。#565 之前的对照确认旧 Linux 摘要和原生依赖决定是阻断点。更新基线后，使用仓库审查批准的 Linux 输入和依赖决定重跑。

| 项目 | 结果与限制 |
| --- | --- |
| 完整 Linux Node 回归 | 基线 161 通过、0 失败、1 跳过。改动版 165 通过、0 失败、1 跳过。两次均只跳过 Windows 卷用例。 |
| 规则、受控升级、Runtime 构建和报告测试 | 21 通过，1 个 Windows 卷测试在 Linux 跳过。另运行更新基线的候选验证、准备、Runtime 门禁和补丁计划测试，共 19 通过。覆盖重复执行、候选复用、原生满足、缺失、重复、结构变化、摘要不符、部分失败和旧锁保留。 |
| 中央 Linux 静态入口 | 使用锁定归档内的 `package.json` 执行 `delta-verify.mjs --ci --manifest …` 通过。424 项裁剪决定和 95 项根直接依赖通过静态检查。此为本地调用证据。 |
| 锁定版本补丁复现 | 九项补丁生成的包目录与基线逐字节一致。同一输入复跑两次，报告和输出一致。正式 Linux 构建中，基线与改动版的 `node_modules` 和 `package` 树摘要也分别一致，补丁 manifest 摘要随规则凭证更新。 |
| 性能及资源 | 同一安装树交替各测 6 次补丁应用，墙钟中位数 0.463 → 0.441 秒，峰值 RSS 的中位数 61.3 → 62.2 MiB。另用现有性能判定对真实 ACP 生命周期做三组配对冷启动，中位数 24.112 → 20.577 秒，通过门禁。该结果覆盖本地 Linux，其他目标平台资源占用待验收。 |
| 隐私与模型默认路由 | 正式 Linux Runtime 的 strict Web profile 通过，72 个活动 Web 依赖，0 个问题。会话日志上传包缺席，标题源码及 bundle 默认走主模型。应用后的 02 文件保持基线字节。动态网络观测范围见下文。 |
| Linux 出站及 Headless 配置 | 对基线和改动版的真实 ACP 权限回归使用 `strace -f -e trace=connect`，唯一 IP 目的地址为 `127.0.0.1`。基线和改动版的 Headless 配置导出字节一致，且未装配六项隐私禁止包。观测只覆盖本地 ACP 测试进程及其子进程。 |
| 正式 Linux 构建 | 基线和改动版均通过，使用 #565 审查的 Linux 安装树 SHA-256 `19abe5463982cb7ee9800ec5ad47eaf2ef604df774f0b8ce0a12d211cb470ef4`。 |
| 会话、历史、重启、权限和文件访问 | 使用已批准的 Linux 原生依赖复核真实 ACP/Web 会话，以及回环模型下的允许一次、拒绝、覆写再审批、取消、POSIX 文件权限和真实执行副作用。第三方插件及 Windows 路径仍需实测。 |
| Desktop、Headless、Docker 与 Word W1–W7 | Desktop 源码/便携契约及 Headless 产品 API 有测试结果。Windows Electron 实机和便携制品、Headless 交付及 Docker 制品均未验收。现有 Word W1–W7 文档是历史证据，本次缺少可运行的对应制品和脚本。 |
| SBOM、许可证和文件摘要 | 源依赖锁可生成 CycloneDX 清单，共 782 个组件。对已装树运行 `npm sbom --omit=dev` 返回 `ESBOMPROBLEMS` 和缺失依赖。发行 SBOM、许可证完备性和发行文件摘要待实际制品复验。 |
| 实际上游候选 | `0.4.0-rc.2` 标签指向 `29eacede0b60be1d4943f53ab40854d55a207ffd`，归档 SHA-256 为 `133eac8e5a8d5b85da6c9d8f1c1197d0d6390f3837a6c80b3d9fc2ed28e66c07`，同时校验了 npm SHA-512。官方提交对比有 587 条变化路径。对比 npm 根清单的直接、可选和 peer 依赖，差异仅为同发行套件的版本更新。三项规则均 `APPLIED`。已预审查的十项补丁在变更前后均应用通过，暂存输出逐字节一致。对仅修改候选 pin 的本地提交运行可信 Linux `PREPARE` 通过，制品含 14 份准备数据及三条规则报告。候选仍须通过 Windows 准备与实际候选 PR 的受控验收。 |

剩余风险集中于 Windows 及发行验收、第三方插件的实际权限和外联，以及上游保留相同局部锚点时发生的语义变化。新结构必须通过工程审查和真实回归，尤其是 Web Remote 白名单、插件权限和模型提供方请求。

## 文件与后续升级

- 新增 `engine/dsh-patches/rules.json`、`scripts/dsh-patch-rules.mjs`、`scripts/dsh-patch-rules.test.mjs` 和本文。
- 修改 `engine/dsh-patches/` 中 `rc.1` 与 `rc.2` 的 01、02、09 和各自的 `manifest.json`、补丁 README、候选准备与报告脚本，以及 `scripts/` 的补丁应用、升级计划、Runtime 准备、CI 校验和 Web profile 测试脚本。
- 删除文件为零。引擎锁、原生功能、裁剪审批和发行门禁保持当前基线。

后续升级按照[补丁计划与重做流程](../../engine/dsh-patches/README.md#引擎升级后的补丁检查与重做流程)在独立候选工作区复用规则、重做必要的版本补丁并提交绑定准确候选的证据。
