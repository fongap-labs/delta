# P0C 未匹配直接依赖 · 批次 05

基线 `origin/main` `f3cc2970d73914061c9d3ef58294707fd2e7550f`，本地未提交。`@deepseek-ai/dsh@0.4.0-rc.1` 的 74 项无正式决策的直接依赖按完整包名排序后的第 21–25 项。规则表未修改，SHA-256 `a2cf258d844a9fc31d8cb33e58afe83f8b90ed2320f37c0b3e33ed117b16ce3f`。机器记录见 [unmatched-batch-05.json](unmatched-batch-05.json)，结构自检 5/5。

|包|版本|用途与实据|风险/移除影响|建议|
|---|---|---|---|---|
|`@deepseek-ai/dsh-goal-round-driver`|0.4.0-rc.1|同会话目标自动轮次驱动；`dsh-base/cordis.patch.yml:372-373` 挂载，headless 第 242 行、web 第 249 行、acp 第 231 行均出现；`lib/index.js:80-138` 仅在 active+armed 且 agent idle 时继续，超轮次上限记录 `round-limit` blocker，`210-248` 注册并发/取消事件。MIT，无脚本/原生。|自动继续多轮会触发模型与工具调用，产品授权、取消和审批必须在每轮持续生效；需验证并发队列、checkpoint 失败和重启。入口无直接网络/子进程调用。|建议 KEEP（Autonomy 自动推进依赖）|
|`@deepseek-ai/dsh-headless`|0.4.0-rc.1|官方 headless profile bundle 与一次性 CLI 任务运行器；`dsh-official-bundles:7` 定义 headless = base + headless；`cordis.patch.yml:1-8` 不挂 Host/HTTP/Web/browser；`31-50` 设置 sandbox-policy 默认 `workspace-write`、workspaceRoot=cwd，并禁用 hmr/credentials/authorization/deepseek-account；headless 转储第 417 行出现 `headless-runner`。MIT，无脚本/原生。|一次性自主执行涉及默认沙箱、启动凭据、审批策略和进程退出清理；入口无直接网络 token。移除后三大产品形态中的 Headless 失去官方 profile 与 runner。|建议 KEEP|
|`@deepseek-ai/dsh-hmr`|0.4.0-rc.1|协调式模块与 profile 配置热重载；base 第 28–32 行挂载 `root: []`，web 转储第 11 行条件启用，headless/ACP 转储第 12 行静态禁用；`dsh-official-bundles:104` 列为 protected plugin；`lib/index.js:55-61` 用 chokidar 监听，`645,1089` 动态 `loader.import` 替换模块。MIT，无脚本/原生。|动态模块替换与文件监听扩大代码执行/DoS 面；headless/ACP 已禁用，核心 ACP 运行不依赖；依赖 `node-addon-require-builtin` 原生能力，需单独审查。移除仅影响官方 web 热重载，需确认 base 行移除后的启动。|建议 DEFER（开发/热重载能力，不纳入当前便携裁剪）|
|`@deepseek-ai/dsh-home-paths`|0.4.0-rc.1|DSH 数据根与共享 Agent 配置根路径辅助库；14 条父声明（6 普通、8 peer），13 个包静态导入（app-boot、credentials-local、agent-instructions、skill-filesystem、attachment-local、shell-env、office-kit 等）；`lib/index.js:10-21,35-49` 定义 `.dsh`/`.agents`、环境变量覆盖、watch 路径 canonicalize；根启动链路依赖。MIT，无脚本/原生。|路径优先级与迁移影响凭据、会话、技能、附件和缓存；`DSH_HOME`/`DSH_AGENTS_HOME` 与 Windows 符号链接/8.3 名需实测；产品需保持 `App/Data/Other` 便携布局兼容。入口无直接网络/进程调用。|建议 KEEP（数据根单一来源）|
|`@deepseek-ai/dsh-http-proxy`|0.4.0-rc.1|进程级出站 HTTP 代理策略；根 `profile-boot-Dpu3FVYA.js:8` 导入 `installProxyFromEnvironment`，`dsh-subprocess:2` 用 `proxyEnvironmentForChild`，`experimental-liveshare:9` 用 `createRouteDispatcher`；`lib/index.js:397-416` 动态导入 undici，`431-455` 安装全局 dispatcher。MIT，无脚本/原生。|影响所有 Node fetch 流量（LLM、搜索、MCP），错误策略可能将回环/凭据路由到代理；代理 URL 凭据不得日志泄露，worker 需显式安装；入口唯一 `fetch(` 命中为注释。实验 liveshare 已被排除，保留本包不等于放行它。|建议 KEEP（P1 验证出站与凭据脱敏）|

本批建议：4 项 KEEP（goal 驱动、headless、路径库、代理策略），1 项 DEFER（HMR 热重载）。全部仅为分析证据，不写入 `engine/upstream-decisions.json`。下一批继续按完整包名排序分析。
