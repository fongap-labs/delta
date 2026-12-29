# P0C 未匹配直接依赖 · 批次 04

基线 `origin/main` `f3cc2970d73914061c9d3ef58294707fd2e7550f`，本地未提交。`@deepseek-ai/dsh@0.4.0-rc.1` 的 74 个无权裁剪表的直接依赖按完整包名排序后的第 16–20 项。规则表未修改，SHA-256 `a2cf258d844a9fc31d8cb33e58afe83f8b90ed2320f37c0b3e33ed117b16ce3f`。机器记录见 [unmatched-batch-04.json](unmatched-batch-04.json)，结构自检 5/5。

静态证据基于 `.work/evidence/dsh-v0.4.0-rc.1` 已核验安装树；0 条网络/进程正则命中仅是入口静态扫描，不代表运行期安全。

|包|版本|用途与实据|风险/移除影响|建议|
|---|---|---|---|---|
|`@deepseek-ai/dsh-compaction-basic`|0.4.0-rc.1|基于 token 压力的压缩策略和 LLM 摘要后端；`dsh-base/cordis.patch.yml:397-398` 挂载；headless 第 298 行、acp 第 287 行生效；web 基础行禁用，5 个预设（chat/cordis/minimal/ptc/standard）重新挂载。`lib/index.js:1410-1412` 注册 service/projection，1430、1555 接入 pre-step 与 tool-result pruner。MIT，无脚本/原生。|压缩会用模型摘要替换已作答历史，摘要包含会话内容并触发模型请求；需验证摘要准确性、工具配对、取消和持久化。移除会使长会话失去自动压缩与溢出恢复，`/compact` 也失去后端。|建议 KEEP（P1 验证摘要数据与恢复）|
|`@deepseek-ai/dsh-compaction-tool-result-pruner`|0.4.0-rc.1|无模型的确定性工具输出裁剪；`dsh-base/cordis.patch.yml:468-472` 配置 `thresholdChars 8192 / headChars 4096 / tailChars 1024`；headless 第 344 行、acp 第 333 行生效，cordis/ptc/standard 预设也挂载；`lib/index.js:71,93` 注册 `toolResultPruner` 并返回 head/marker/tail。MIT，无脚本/原生。|裁剪后的工具输出仍在会话日志中用于精确回放，敏感工具结果需会话访问控制；非法配置会拒绝。移除会增加上下文溢出和摘要请求体积。无直接网络/进程调用。|建议 KEEP（验证日志保护与边界）|
|`@deepseek-ai/dsh-cordis-client-runner`|0.4.0-rc.1|浏览器端动态双半插件运行器；`dsh-web-app/cordis.patch.yml:288-289` 挂载；仅 web 默认转储第 578 行出现；宿主 `lib/index.js:9` 为空操作，`dsh.client.platform=web`，浏览器 `lib/client.js` 542,895 字节。MIT，无脚本/原生。|浏览器 bundle 含 `WebSocket` 与 `new Function` 标记（闭包执行动态插件代码是主要风险）；README 说明需批准请求或用户手势、Host 撤回后移除。DSH 专属 Web 运行器，不应暴露给 Delta 共享 UI/不可信浏览器。移除仅影响官方 web 动态插件；headless/acp 与 Delta UI 不受影响。|建议 DEFER（动态代码执行边界未纳入当前裁剪范围）|
|`@deepseek-ai/dsh-fs-local`|0.4.0-rc.1|本地文件系统 `ctx.fs` 实现：读、列目录、监听、写、编辑、patch、删除、移动；`dsh-fs-sandbox/lib/index.js:1` 导入并封装；base 挂载的是 `fs-sandbox`（`dsh-base/cordis.patch.yml:578-579`），三份转储无独立 `fs-local` 行。MIT，无安装脚本/包内 `.node`；依赖 `chokidar`、`koffi`。|README 明确直接用 `fs-local` 时绝对路径与父目录遍历不受限，必须经 `fs-sandbox` 或等价策略；Windows 通过 Koffi 延迟加载 DACL/ReplaceFileW 原生函数。移除会使 base 的沙箱失去后端，破坏全部文件能力；P1 须验证只读/工作区写拒绝、符号链接与监听清理。|建议 KEEP（必须受沙箱策略约束）|
|`@deepseek-ai/dsh-goal`|0.4.0-rc.1|事件溯源的同会话持久目标服务；`dsh-base/cordis.patch.yml:369-370` 挂载，headless 第 240 行、web 第 247 行、acp 第 229 行包含；`lib/index.js:600-610` 注册 projection 并监听 `agent/created`、`session/event`；README 说明默认轮次上限 256、跨恢复/分叉/重启持久、本包不调度工作。MIT，无脚本/原生。|持久多轮自驱涉及轮次预算、取消、恢复、compare-and-set 陈旧更新与状态迁移；继续执行权限和执行权须在 driver/产品安全层强制执行。入口静态无网络/子进程；远程协议暴露需限制在统一产品 API 内。移除会使 `/goal`、goal 工具、round driver 与 SDK JSON-RPC 失去状态后端。|建议 KEEP（P1 验证预算/授权/持久化）|

本批建议：4 项 KEEP（其中 `fs-local` 以受沙箱约束为前提），1 项 DEFER（`cordis-client-runner`）。全部仅为分析证据，不写入 `engine/upstream-decisions.json`。下一批继续按完整包名排序分析。
