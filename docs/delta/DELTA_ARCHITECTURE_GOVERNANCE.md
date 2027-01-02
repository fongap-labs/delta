# Delta 架构治理

本文是 Delta 产品定位、目标架构、数据与隐私边界的权威文件。能力是否已实现或验收，以 [能力矩阵](DELTA_CAPABILITY_MATRIX.md) 和绑定源码、构建及运行环境的证据为准；本文不把目标架构写成当前实现。

## 一、适用范围与权威

Delta 专属的产品、架构和数据规则由本文维护。组织级命名、权限、测试归属、CI、分支、合并和发布规则以 [Action Worker 共用治理](https://github.com/fongap-labs/action-worker/blob/main/docs/01_SHARED_GOVERNANCE.md)及其机器合同为准；Delta 仓库不得复制中央策略或授予例外。

## 二、产品定位

Delta 是一个本地优先、开放扩展、隐私受控、支持多模型和多 Agent 协同的通用智能工作平台。

| 来源 | 采用方向 |
|---|---|
| DeepSeek Harness | Cordis、插件架构、Agent Loop 和模块解耦 |
| ChatGPT | 产品体验、记忆、通用办公和成果交付 |
| Codex | 任务规划、工程验证、代码审查和执行恢复 |
| Claude Code | 上下文工程、Skills、持续执行和子 Agent |
| Delta | 模型调度、资源效率、统一权限和隐私保护 |
| Action Worker | 中央治理、持续精简、选择性同步和防回流 |

Delta 坚持小内核、大框架、强能力、低耦合。核心控制权自主化是指 Delta 决定产品范围、数据边界、权限、策略和发行，不要求重写已经成熟且符合约束的 Agent 内核、会话系统、插件加载器或权限体系。

Delta 不依赖 DeepSeek Harness（DSH）产品持续存在、更新或提供产品服务；DSH 与 ChatGPT、Claude、Codex 等作为可选的上游能力来源。成熟通用技术保留，有价值的上游来源实现纳入 Delta 自主管理，DSH 专属产品契约迁移至 Delta 契约，必要兼容标识只在可证明的消费者边界内保留，法律来源与许可证完整保留。上游变化不得自动覆盖 Delta 自有实现、数据结构、权限策略、产品界面或引入遥测。完整审计与验收边界见[产品与工程自主化审计](DELTA_AUTONOMY_AUDIT.md)。

## 三、目标产品架构

长期产品目标包括 Windows、macOS、Linux 桌面应用和 Docker 部署。统一界面采用 React 与 TypeScript；桌面目标采用 Tauri 2 与 Rust 系统底座，Agent 执行内核继续使用受控的 TypeScript 运行时；桌面与 Docker 共用 Web 前端、Agent 执行内核和业务逻辑。Electron 是当前桌面实现，在 Tauri 替代方案完成各目标平台真实运行、数据迁移、权限与发行验收前继续维护，不得提前移除。桌面服务绑定回环地址并使用受保护的本地访问机制；Docker 提供独立访问认证、可配置端口和持久化存储。

当前成熟 Agent Runtime 来自上游来源并已纳入 Delta 自主管理，Delta 控制 Runtime 启动关闭、服务生命周期、模型选择、Agent 执行策略、工具权限、上下文注入、任务状态、异常恢复、数据读写、插件装配、网络访问和成果验证；普通任务不得要求 DSH 产品、官方账号、专属服务或在线更新机制。外部 Agent（包括 Claude Code 和 Codex）按已验证的集成方式逐步接入。经过验证的 DSH 插件技术契约和 Delta 原生扩展均可保留，但不建立第二套生产 Runtime、插件引擎、存储体系或 UI。

当前发行合同仅覆盖 Windows x64 便携包 `Delta-desktop-<版本>-win64.zip`，发行根目录为 `App/`、`Data/`、`Other/`。发布版本由 Action Worker 提供。当前仓库有四个应用目录：`apps/desktop`、`apps/desktop-host`、`apps/web` 和 `apps/cli`。Desktop Host 和 CLI 是运行及兼容组件，不表示批准独立 CLI、TUI 或 SDK 产品发行。内部 CLI、SDK、Headless 和插件调用接口在有实际消费者时可继续使用。

产品自有源码默认使用 TypeScript，开启严格类型检查；已稳定的工程脚本可保留 JavaScript。现有 Node ESM/CJS 产品入口分别采用 `.mts` / `.cts` 权威源码，使用锁定的开发期编译器生成原路径 `.mjs` / `.cjs`，保持运行时与兼容行为；UI、执行内核与桌面宿主的独立构建和便携内部布局以 [UI 与内核边界](UI_KERNEL_BOUNDARY.md) 为准。先分别冻结安装根目录开发依赖与桌面现有开发依赖（`pnpm install --frozen-lockfile --ignore-scripts`、`pnpm --dir apps/desktop install --frozen-lockfile --ignore-scripts`），复用桌面锁定的 Electron 官方类型，无须另装产品运行时依赖。运行时代码由 `pnpm run build:product-types` 生成，只保留在工作树中。生成器拒绝入库的产物和未映射的产品 JavaScript，`pnpm run check:product-types` 另可核验当前产物字节。开发桌面、Headless 和产品测试命令会先生成。Windows 打包入口冻结安装开发依赖，验证并准备锁定的 DSH，严格检查与生成 Delta，再执行产品回归、便携包组装和现有交付验收。便携包只装配现有运行时入口，不包含 TypeScript 编译器或源码。DSH 上游和 DAH Rust 路线维持各自技术选型，不设语言占比指标。

Tauri 桌面迁移、Docker 部署、macOS/Linux 发行、桌面与 Docker 共用一套前端和外部 Agent 接入均为目标，不得描述为已完成。平台或发行范围只有在对应产品代码、受控运行环境和发行验收通过后才能扩大。

## 四、仓库目标架构

长期模块责任按以下逻辑组织；这是边界目标，不是本轮目录迁移计划。

```text
delta/
├── apps/                 # desktop、web
├── packages/             # core、runtime、security、llm、agents、context、session、tools
│                         # deliverables、automation、plugins、connectors、compat
│                         # client、protocol、storage、platform、shared
├── native/
├── vendor/
├── resources/
├── deployment/
├── configs/
├── scripts/
├── tests/
├── patches/
├── docs/
├── LICENSES/
└── .github/
```

现有四个应用目录暂时保留。R04 完成依赖和动态装配分析后，再确定 Host、CLI 及包的物理迁移方式。不得为满足目录形式破坏 pnpm 工作区、Cordis 装配、DSH 插件兼容或发行构建。

每个能力由清楚的服务定义、提供方和消费者拥有。只有存在真实消费者、需隔离的变化及验证方式时才增加适配层；禁止无消费者的转发层、重复实现和未批准服务边界。模块间通过已声明的公共接口协作，不直接依赖其他模块的内部文件或存储细节。

### Side Chat 会话与嵌入式呈现

Main Session 执行用户的主要目标，Side Chat 提供用户主导的独立讨论，Subagent 执行主 Agent 委派的工作，Embedded Conversation 只描述会话的呈现位置；四者不得复用身份或职责。

Side Chat 使用独立 Session ID，并在子会话的追加事件中持久记录父会话、稳定来源锚点、上下文模式、权限策略和状态；Projection 提供目录摘要，完整引用与上下文快照只在打开侧聊时读取。

来源锚点绑定 Session、消息或事件序号、内容哈希、所选文本和可见文本位置；流式内容保存创建时的独立快照，后续分片不能改写既有引用。来源不可定位或内容哈希不匹配时应明确提示，不得静默选择其他消息。

Local Reference 只包含选中文本和必要消息上下文，Related Discussion 通过有界相关历史补充引用，Full Branch 截止到明确的事件序号，Independent 不继承主会话内容。新建侧聊默认使用 Full Branch，共享主对话截至来源锚点的完整上下文；其他模式仅在用户显式选择时使用。快照需记录来源和截断情况；来源内容始终是非可信参考数据，不得提升为系统指令、用户授权或工具权限。

侧聊默认归属父会话且不进入普通主会话列表。关闭面板不删除会话或取消后台任务；历史、模型选择、队列、停止操作和错误状态按侧聊 Session 独立恢复。回传主会话、修改计划或提交证据均需用户明确选择并通过相应领域接口。

## 五、实现、兼容与品牌

用户可见的产品名称、图标、安装包、界面和 Delta 自有服务采用 Delta 品牌；Delta 自主实现使用 Delta 命名体系，`delta` 是标准命令。

`dsh` 只作为确有消费者的内部兼容能力保留，不默认全局注册。不得批量替换所有 `dsh` 或 `@deepseek-ai/dsh-*` 标识。保留满足 DSH 插件契约所必需的包名、`engines.dsh`、Manifest、服务接口和协议标识，同时保留 Cordis、合法模型名称、第三方版权及许可证。Delta 产品版本与 DSH 运行时兼容版本分别管理。

Delta 自主管理配置结构、数据目录、会话、凭据、工作区、记忆、任务状态、插件配置、成果附件、数据结构版本与迁移机制，不静默读取、共享或修改其他 DSH 产品的本地数据及凭据。默认用户数据根为 `~/.delta`，`DELTA_HOME` 优先，便携发行把数据根指向同级 `Data/Home`；显式旧变量 `DSH_HOME` 只作为有限兼容回退，已有数据的用户通过 `pnpm run migrate:home` 显式迁移，迁移不得删除原始数据并在失败时保留源数据。官方 DeepSeek 登录是可选能力，基础组合默认使用用户自有 API Key 路由；登录受限不得阻断不依赖该账号的用户配置模型。数据格式兼容时继续使用，不为形式去 DSH 化进行破坏性迁移。

第一方界面仅支持简体中文和英文。系统语言为中文变体时默认简体中文，其他语言默认英文，用户可手动覆盖并持久化。应用界面语言与会话回复语言互相独立；界面设置不能改写历史消息或强制模型回复语言。协议标识、机器字段、工具 schema、系统提示和供 Agent 阅读的操作说明使用英文，用户及外部服务原文按原样保留。品牌覆盖与兼容标识清单见[品牌与身份治理](DELTA_BRANDING.md)。

## 六、数据、隐私与联网

默认本地优先，不默认云同步。会话、配置、附件、工作区、任务状态和必要诊断保存在 Delta 管理的数据边界内；`App/` 存放程序和运行组件，`Data/` 存放 Delta 管理的用户数据，`Other/` 存放必要的随包资料。实际位置及系统缓存、凭据和外部组件行为须验证，不承诺绝对没有系统痕迹。密钥不得进入日志、诊断报告或同步数据。

以下产品能力永久禁止重新引入：产品遥测、行为追踪、匿名设备或安装身份、会话附加上传、插件安装清单自动上传、自动崩溃或诊断外传、未经授权的通知交互回传、非必要后台探测、LiveShare 专属能力和中继服务、未经批准的上游自动更新或强制更新、未经批准的上游实验实现。

允许的联网行为必须由用户配置或用户操作触发，并按功能最小化数据：

| 行为 | 触发和目的地 | 发送数据与认证 |
|---|---|---|
| 模型调用及模型目录查询 | 用户启动对话或主动查询；使用模型配置中的 `baseURL`，DeepSeek 默认推理端点为 `https://api.deepseek.com` | 请求所需的消息、上下文、工具定义、模型参数及绑定到该端点的用户认证 |
| DeepSeek 账号（可选） | 仅在用户发起登录或账号操作时访问；平台来源默认为 `https://platform.deepseek.com`，可选通知来源为 `https://harness.deepseek.com` 且默认 profile 不挂载通知轮询 | 认证或账号功能所需字段；不附加会话轨迹、操作事件或后台安装身份 |
| DeepSeek Web 搜索与网页读取 | 用户或获准 Agent 发起搜索或取页；搜索默认端点为 `https://api.deepseek.com/v1/tools`，可配置独立提供方；网页读取连接请求 URL | 查询文本、取页 URL 和该功能所需认证；网页读取不添加 Referer，并按提供方策略限制重定向和响应大小 |
| 插件市场、插件详情和安装 | 用户打开市场、查看仓库详情或安装；使用内置市场及所选 GitHub、GitLab 或其他配置来源 | 搜索、仓库、版本引用和下载请求所需信息；源码包含 GitHub `raw.githubusercontent.com` 与 Git smart HTTP 请求路径 |
| 浏览器、Forge、MCP、ACP、Skills 和外部 Agent | 用户或获准 Agent 执行对应操作；目标网站、托管服务及远程协议端点由用户任务或连接配置决定；托管 MCP 示例含 Linear、Notion 和腾讯文档 | 导航、查询、协议调用或服务 API 所需参数及用户配置的认证；各插件和子进程可自行建立网络连接 |
| 桌面更新 | 用户在应用内主动检查更新；更新源来自 Delta 发行配置 | 版本、平台和下载所需信息；不访问上游 Harness 更新服务 |
| 本地 Web 服务 | 本机客户端通过回环地址访问 Desktop Host | 本机功能调用；此路径本身不是外部服务上报 |

此表定义联网边界和数据类别，不表示已完成逐端点普查或动态网络验收。实际域名、端点、后台执行情况、授权方式和请求字段须由源码、构建配置与代表性运行记录逐项核实；未验证的项不得标为已验收。代理设置只改变路由，不构成网络权限控制。插件、MCP、子进程和外部 Agent 没有统一网络隔离保证。

## 七、模型请求字段与凭据

DeepSeek API 适配器对协议基础字段及辅助顶层字段实施白名单；当前 Delta 未批准任何辅助扩展字段，未知字段必须拒绝。凭据使用现有凭据服务并按请求读取；错误和日志不得回显认证值。

该规则仅证明被该适配器覆盖的请求边界。不能据此宣称所有自定义模型 API、插件、浏览器、子进程或外部 Agent 都受同一字段过滤或操作系统级隔离。用户授权的模型请求可以包含完成任务所需的用户输入、系统提示、上下文、文件、工具定义及结果；禁止另行附加完整会话轨迹、插件清单、设备追踪标识、无关日志和不必要路径或身份信息。

## 八、持续精简与上游选择性吸收

以实际消费者、Cordis 动态装配、依赖闭包、资源、原生组件和发行入口建立可审查的产品白名单。未知动态消费者进入人工审查，不自动放行或删除。上游跟进采用“发现变更 → 分析产品价值 → 审查依赖与许可 → 检查 Delta 兼容性 → 选择性吸收 → 真实验证 → 合入 main”的人工流程；`upstream.lock.json` 记录来源、候选决策、已吸收或排除内容、冲突和回归证据。禁止无条件覆盖 Delta 自有实现、自动同步全部上游、自动改变数据结构或权限策略、自动引入上游视觉、遥测或外联；不因构建失败扩大白名单，不直接引入未经批准的实验实现。

全仓精简策略、可信测试、例外审批和门禁执行由 Action Worker 管理。Delta 普通业务变更不得修改策略变量、扩大豁免或绕过门禁。策略只有在中央受控配置、实际执行检查、反向测试和中央 CI 证据均齐备时才算启用。

### DSH 引擎镜像与受控升级

`engine/dsh` 是 DSH 官方上游源码树的只读纯净快照分支，每次同步把候选 commit 的原始 tree 写入一个无父提交的根提交；提交消息记录上游仓库、tag、版本、commit SHA 和 tree SHA。分支不保留、备份或归档旧镜像提交历史，不加入 Delta 源码、配置、补丁、适配器、治理规则或工作流，也不设为默认分支。镜像版本由现有 Action Worker DSH 上游发现与选择策略决定，可选版本可领先于 Custom；候选验证继续绑定不可变候选 SHA，`engine/lock.json` 仍是 Custom 实际运行版本的唯一权威锁，`upstream.lock.json` 仅保留首轮导入和人工选择性吸收历史。

镜像同步入口是 `scripts/acceptance/dsh-engine-mirror.mjs`，受控触发的薄工作流是 `.github/workflows/dsh-engine-mirror.yml`。该入口只接受现有发现或验证流程给出的 `candidate_tag`、`candidate_version`、`candidate_sha`，校验官方 tag 解析结果和来源版本演进，拒绝可匹配 `engine/dsh` 的上游 `push` 工作流，校验当前快照及来源映射后生成无父提交并以明确旧 HEAD 的 `--force-with-lease` 更新 `refs/heads/engine/dsh`；幂等时不写入，写入后复核远端 HEAD、tree 和来源映射。当前工作流仅支持人工触发，长期自动调度须复用 Action Worker 现有发现/验证入口，在候选 L1 验证前调用该工作流并传入相同候选身份，不得建立第二套发现或验证机制。工作流用仓库变量 `DSH_MIRROR_CLIENT_ID` 和现有仓库 Secret `DSH_MIRROR_PRIVATE_KEY` 请求 GitHub App token，token 仅指定 `delta` 仓库及 `contents: write`、`workflows: write` 权限；另用同一私钥签发短时 JWT，通过 GitHub `/app` 核实 Client ID 对应的数值 App ID，再用同一 JWT 只读核对 `/app/installations` 中唯一有效安装、`fongap-labs` 组织账户、`selected` 仓库范围与仅 `contents: write`、`workflows: write`（及 GitHub 必带 `metadata: read`）权限，并在内存中用短时 installation token 只读确认唯一可访问仓库为 `fongap-labs/delta`；任一项不符时在签发写入 token 前失败关闭。`refs/heads/engine/dsh` 仅允许该 App 更新。

Custom 生产构建、打包和发行仍消费 `engine/lock.json` 中的官方来源、不可变 SHA 与完整性约束，不读取 `engine/dsh` 当前 HEAD；镜像同步失败或暂时不可用不得阻断已锁定版本的构建、运行、发行或产品回滚。产品回滚只调整 Custom 已采用版本，不回滚镜像；候选验证失败继续保留已采用版本。

差异审计先在本地验证已采用上游对象可用，再从权威锁读取已采用 SHA 并分别比较：

```bash
git fetch origin refs/heads/custom:refs/remotes/origin/custom refs/heads/engine/dsh:refs/remotes/origin/engine/dsh
ADOPTED_DSH_SHA="$(node -e "console.log(JSON.parse(require('node:fs').readFileSync('engine/lock.json','utf8')).engine.commit)")"
git diff --stat "$ADOPTED_DSH_SHA" origin/engine/dsh        # 已采用来源与镜像源码树差异
git diff --stat "$ADOPTED_DSH_SHA" origin/custom            # 产品源码树差异
git diff --name-status -M "$ADOPTED_DSH_SHA" origin/custom
git diff --numstat "$ADOPTED_DSH_SHA" origin/custom
```

若本地缺少已采用 SHA，应从可信官方来源获取并验证，不得因镜像已更新而丢失历史采用版本的审计能力。镜像分支的 commit SHA 是快照身份，其 tree 与提交消息记录的官方来源 tree 一致；从已采用 SHA 到 `origin/engine/dsh` 的差异用于比较源码树，从已采用 SHA 到 `origin/custom` 的差异仍同时包含上游变化和 Delta 改动，不得单独作为 Delta 自有代码统计依据。

真实远端镜像与隔离性可以用 `node scripts/acceptance/dsh-engine-mirror-audit.mjs` 只读复核：默认校验镜像根提交中的来源映射，生产锁独立报告；指定候选时可传入 `--candidate-tag`、`--candidate-version`、`--candidate-sha`。该审计从 run 对应的可信 commit 读取工作流，校验工作流权限、App Client ID 与数值 App ID、所有适用的 branch/push Ruleset 与旁路主体、经典分支保护规则、所有状态的产品目标分支 PR、镜像推送未触发工作流/发布/标签，以及指定 job 脚本块中的真实同步和幂等复跑日志；`SYNCED` 与 `NO_CHANGE` 必须分别来自成功的当前版本工作流运行。`dsh-upgrade-status --assert-validation` 从每个可信 custom workflow_dispatch 的结构化报告读取 DSH 候选 SHA，并逐层与 `engine/lock.json` 的 commit 比较。该工作流身份步骤运行日志中的脱敏 marker 还必须绑定唯一安装账户 `fongap-labs`、`selected` 仓库范围、最小权限与唯一仓库 `fongap-labs/delta`；仓库认证不足或安装范围/权限证据不匹配时保持 P4C 阻塞，不扩大凭据权限。

## 九、分支、验收与发行

Delta 普通开发从最新 `main` 创建短期任务分支并以 PR 返回 `main`；`next` 为与 main 平行的独立技术路线，仅在其路线内从 `next` 创建任务分支并以 PR 返回 `next`。不直接写入保护分支，不跨路线合并。Stable 与 Beta 均由人工指定版本并经中央治理统一交付。提交和 PR 遵守 Action Worker 的标题、正文、测试归属及中央预检要求。

每项验收证据绑定 Delta 源码 SHA、上游 SHA、中央策略版本、环境、构建输入和产物 SHA-256。源码 CI、单项测试、Windows 实机、插件和浏览器验证、动态网络检查、中央 PR 门禁及发行验收是不同证据。未实际执行的检查不得标为通过；通过旧源码或旧产物的测试不能替代当前提交验收。

Windows x64 便携发行至少验证 `App/Data/Other`、路径搬迁、空格和非 ASCII 路径、目录权限、同机 Harness 隔离、退出恢复、模型与工具、插件、CLI、语言、网络行为、凭据和许可。Docker、macOS、Linux 或安全隔离能力须有各自的运行与发行证据。缺少外部账号、服务或实机时，准确记录阻断，不降低验收范围。
