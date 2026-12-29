# P0C 未匹配直接依赖 · 批次 03

基线 `origin/main` `f3cc2970d73914061c9d3ef58294707fd2e7550f`，本地未提交。`@deepseek-ai/dsh@0.4.0-rc.1` 的 95 个直接依赖中尚无正式决策的 74 项按完整包名排序后的第 11–15 项。规则表未修改，SHA-256 `a2cf258d844a9fc31d8cb33e58afe83f8b90ed2320f37c0b3e33ed117b16ce3f`。机器记录见 [unmatched-batch-03.json](unmatched-batch-03.json)，结构自检 5/5。

静态引用基于 `.work/evidence/dsh-v0.4.0-rc.1` 已核验安装树。入口扫描仅覆盖所列入口和有限正则，不代表运行期无网络或权限安全。

|包|版本|用途与实据|风险/移除影响|建议|
|---|---|---|---|---|
|`@deepseek-ai/dsh-client-ui-agent-preset`|0.4.0-rc.1|DSH Web 浏览器 UI，默认预设、当前会话预设与组合编辑器；`dsh-web-app/cordis.patch.yml:555-556` 挂载 `ui-agent-preset`；仅出现在 web 默认转储（第 728–730 行）。宿主机半 `lib/index.js:9` 为空操作，浏览器半 `lib/client.js` 152,823 字节，`dsh.client.platform=web`。MIT，无脚本/原生。|依赖 DSH client connection/session/settings 等私有 UI 模块；包内无直接 fetch 字样，但注入客户端模块可能发 API 请求。移除仅影响 DSH Web 预设界面，不影响 headless/acp 执行；保留需验证浏览器只经统一产品 API 与远端授权。|建议 DEFER（产品 UI 采用共享 `delta-ui`；如明确交付官方 DSH web profile 再重评）|
|`@deepseek-ai/dsh-client-ui-cordis`|0.4.0-rc.1|DSH Web 中历史 Cordis 动态插件定义卡片及运行/停止面板；`dsh-web-app/cordis.patch.yml:446-447` 挂载 `ui-cordis`；仅 web 默认转储第 670–672 行。宿主机半为空操作，`lib/client.js` 69,281 字节，`platform=web`。MIT，无脚本/原生。|注入 DSH client/connection/runner 模块，可能触发动态插件控制；属于特权开发者 UI，须防未认证浏览器控制。移除不影响 headless/acp 核心与 Delta 共享 UI；若保留须验证授权与来源隔离。|建议 DEFER（非核心浏览器 UI，当前架构由 `delta-ui` 承载产品界面）|
|`@deepseek-ai/dsh-cmdline`|0.4.0-rc.1|不可变命令行交接与应用插件启动/退出服务；`lib/index.js:16-20` 提供 `cmdlineArgs`、`appExit`、`appReady`，`39-56` 处理 stdin EOF 退出；被 `dsh-acp-app`、`dsh-cua-mcp`、`dsh-headless`、`dsh-sdk-app`、`dsh-web-app` 5 个应用包导入，根亦直接声明。MIT，无脚本/原生。|启动参数与 stdin EOF 归属复杂，错误会影响提前退出或断连清理；入口静态无网络/子进程调用。移除会使 ACP/headless/web/sdk 启动参数解析和退出链路失效。|建议 KEEP|
|`@deepseek-ai/dsh-command-compact`|0.4.0-rc.1|用户 `/compact` 命令；`dsh-base/cordis.patch.yml:403-404` 挂载，headless/acp 默认转储生效；web 默认转储禁用该基础行，改由 5 个 web 预设挂载；`lib/index.js:93-98` 注册，`49-73` 调用 `ctx.compaction.compactNow`。MIT，无脚本/原生。|显式压缩会替换旧历史为摘要，需验证取消、并发 busy、持久化与失败处理；无直接网络调用，模型访问经注入压缩服务。移除会丢失显式压缩入口并改变长会话成本。|建议 KEEP（P1 验证取消/持久化）|
|`@deepseek-ai/dsh-command-goal`|0.4.0-rc.1|用户 `/goal` 命令，创建/编辑/暂停/恢复/清除/查看持久同会话目标；`dsh-base/cordis.patch.yml:376-377` 挂载，headless/acp 生效；web 默认禁用基础行，3 个预设（standard/cordis/ptc）挂载；`lib/index.js:174-184` 注册，`98-104` 将附件转为下一轮用户消息。MIT，无脚本/原生。|涉及持久化多轮自驱、预算、暂停/恢复与附件，需验证取消、重启恢复和授权边界；直接输出不进入模型请求。移除会失去 `/goal` 用户控制面和自驱能力的一部分。|建议 KEEP（P1 验证预算/取消/持久化）|

本批共 5 项：3 项 KEEP 建议（命令行交接、两个内建用户命令），2 项 DEFER 建议（DSH Web 专属 UI 组件）。全部为分析证据，不是正式批准，不写入 `engine/upstream-decisions.json`。下一批继续按完整包名排序分析未匹配直接依赖。
