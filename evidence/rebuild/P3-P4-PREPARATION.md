# P3 裁剪与 P4 产品层重建准备（未实施）

**状态：P2 隔离启动仍为 BLOCKED。** 本文仅记录实际文件审计、待证方案及验收顺序；不引入新的产品源码或 Patch，不将未启动的 Runtime 标记为合格。

## P3 最小裁剪候选

来源：官方 npm 安装在隔离临时目录，根锁 `r0-probe-lock.json` 与 `engine/lock.json` 绑定；具体审阅的文件摘要见 [r0-inspected-files.json](r0-inspected-files.json)。生产依赖规模待计算，不套用旧工作区数字。

| 分层 | 实际证据 | 候选处置（待 R0 启动后验证） |
|---|---|---|
| CLI 安装闭包 | `@deepseek-ai/dsh/package.json` 98 个直接依赖，其中 14 个 REJECT；锁全图 737 节点、37 REJECT | 先用官方公开 profile/包入口，选择 ACP/Headless 不挂载 DSH Web UI；审计 CLI 固定 import 与动态 profile catalog，不能仅删 package.json。必须重新生成精确闭包，拒绝所有旧 REJECT；剩余必要差异才形成 Patch。 |
| base 默认装配 | `dsh-base/cordis.patch.yml` 实际有 session-log-deepseek、plugin-package-inventory-deepseek、otel、session-telemetry-otel、command-feedback 行；`package.json` 有对应依赖 | 把默认装配、包依赖及消费者一起核查；优先采用官方可禁用 profile 规则，再清理未使用的包。若物理删除需上游修改，单独 Patch。 |
| 模型隐私 | `dsh-llm-deepseek/src/adapter.ts:158` 由 `host.ts:57` 的匿名身份解析生成请求头；`lib/index.js:2386,2879` 为发布运行代码；`src/types.ts:145` 声明依赖 | 移除匿名身份生成/附带头及类型和依赖的真实调用链，而非返回空字符串、伪 ID 或只关闭遥测。优先正式用户配置的 API Key。验证模型请求功能/认证不退化、从无原身份文件及相关头。 |
| 官方 bundle catalog | `dsh-official-bundles/lib/index.js` 含 experimental 列表，CLI 借其发现官方 bundle | 验证默认装配及插件管理的受控清单；物理装配和界面/安装列表均禁止 REJECT，不能隐藏后仍可生效。 |
| 供应链 | R0 忽略生命周期脚本安装665包，探针锁有 native lifecycle 标记 | 生产全新锁只从最终裁剪闭包计算；默认不运行生命周期脚本，确有必要的 native build 必须单项证据、版本、平台与批准。不得复用旧 pnpm lock 或把 probe lock 当作生产锁。 |

### Patch 合同及门禁

每个 Patch 以单一官方 package+版本+原始 tarball integrity+原始目标文件 SHA256 绑定，锁在 engine/lock.json 记录 ID、用途、文件、摘要、顺序、退出条件。应用后记录修改后摘要，任何上下文/摘要不一致立即终止。原始包仅在隔离装配目录下载和解包；不将原始包、完整源码、派生工作区或生成物提交。正式生产包重新生成 SBOM/许可清单与产物摘要。

验收负例：版本错、文件错、Patch 重复/漏应用、REJECT 递归依赖出现、动态插件装配绕过、匿名身份 header、遥测/会话日志/安装清单外传、无授权网络请求、配置恢复旧默认行为；均不可 PASS。正例：锁定 Runtime 的最小启动与正常用户 API 配置、MCP/Skills/插件、受控权限拒绝/撤权。需实际运行、网络记录和产物扫描，不以静态 grep 代替。

## P4 独立产品 API 与 ACP 接入实证

官方 `@deepseek-ai/dsh-acp@0.3.0-rc.5` 直接依赖 `@agentclientprotocol/sdk@1.4.0`，实际公开 ACP stdio JSON-RPC 入口（`src/index.ts`）。产品代码仅依赖独立契约；执行适配位于 engine 边界；Desktop 与 Docker 共用一个 UI，Headless 调用同一 API。不复制 Cordis 运行时和现有官方插件装配。

| 真实接口 | 产品契约及验证 |
|---|---|
| initialize | 探测 engine capability。真实 DSH 宣告 HTTP MCP、image 条件支持、audio/embeddedContext=false、list/resume/close。UI 不按引擎名称判断。版本/能力不明则不宣告支持。 |
| session/new, session/list, session/resume, session/close, setConfigOption | 产品持有稳定 Session ID→engine session 绑定、workspace canonical path、身份与 capability。DSH resume 会核查持久化 header/cwd，拒绝 subagent 来源。不能假设跨引擎可无损恢复。 |
| session/prompt, session/update, session/cancel | DSH 每 session 只允许一个 prompt；更新为 agent_message_chunk、agent_thought_chunk、tool_call、tool_call_update、usage_update、config_option_update 等。产品持有任务取消、超时、断开失败终态；不得将 durable update 等同完整 token streaming。 |
| session/request_permission | DSH 只提供 allow-once、reject-once；取消/未知返回不是永久授权。产品授权策略必须拥有最终拒绝权，UI/适配器/引擎均不能通过内部状态绕过。需实际文件和网络封闭验证，不能将 ACP 单次审批等同完整权限安全边界。 |
| mcpServers 声明 | DSH ACP 标准 stdio/HTTP；stdio command 必须绝对路径，拒绝重复 server 名及非法配置。产品独立维护插件/工具授权、连接配置、默认第三方关闭，并对 command/path/url/headers 复核。A2A、Agent Skills 与额外能力仅按正式契约和验证实现，不能将 ACP 支持等同所有 DSH 插件兼容。 |

产品实施顺序（P2 通过且 P3 可运行后）：统一产品会话/任务/权限契约→基于实际 ACP SDK 的最小 adapter→完全独立模拟 engine 严格协议测试→受控 DSH 真实测试→共享 UI、CLI/headless→Desktop 和 Docker →按用户要求 Windows Desktop / Headless / Linux-Docker / macOS 先后真实发行验收。不要为测试而自行实现第二个 Agent runtime。单一进程生命周期只允许一个执行内核，插件/跨引擎支持不能从模拟测试推断。

P4 合同测试至少包括：握手版本不匹配、格式错误/超大消息、并发或中途取消、迟到事件、runtime 异常退出、session cwd 逃逸与符号链接、请求权限拒绝/超时/撤权、未知 capability、MCP 子进程和授权网络边界、同 UI 连接 mock 与真实 DSH 的差异。正式验收仍保留既定 Word/Office、数据/迁移、浏览器、插件、Windows packaging、Docker 及安全矩阵；不使用最小 demo 取代完整产品。
