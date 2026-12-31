# 智能体指南

- 先阅读中央规范：https://github.com/fongap-labs/action-worker/blob/main/docs/AGENT_POLICY.md。冲突以中央规范和机器可执行策略为准。
- 再阅读 `docs/delta/README.md` 与适用的目录级 `AGENTS.md`。产品定位、隐私边界、兼容契约和验收原则以 Delta 架构治理文档为准。
- 分支、PR、合并、CI 与发布遵循中央治理及当前架构治理；保护分支必须通过 PR；不得混用独立技术路线的历史、数据根或发行产物。
- 保持本地优先数据与 `App/Data/Other` 便携布局；不得恢复遥测、强制自动更新或未经批准的网络传输，不引入第二套 Agent 运行时、插件机制或治理系统。
- 修改前阅读适用目录规则。真实 Windows、插件、浏览器与发行验收必须保留实际运行证据；源码或 CI 通过不能替代真实环境验收。
- 代码、接口、注释及日志用英文，维护文档用简体中文；如实报告验证结果，禁止泄露凭据。

本仓库仅声明零继承施工基线（源码归零、引擎锁 `engine/lock.json`、唯一交接单 `task-handoff.json`），其余仓库架构与治理规则遵循中央规范；PUSH 需用户明确通知。

## 架构与语言

- 目标双栈为 **Rust + TypeScript**（strict）：TypeScript / Node.js 用于 UI、业务编排、API/网关、MCP、插件与跨平台工程/CI 脚本；Rust 用于性能敏感路径、底层系统能力、安全核心与零运行时依赖的跨平台单文件组件。
- 新增严控、存量渐进、零破坏、性能不降、少专用、跨平台复用；禁止无明确收益引入第三门语言或将简单胶水强行改为 Rust；公共脚本优先 Node 内置与 Web 标准 API，OS 专用实现收口到薄适配层；存量 JS/TS 混杂与非 Rust/TS 脚本按清单渐进收敛。
- `engine/dsh` 为纯净上游镜像，保持零改动。

## 协作规则

- 按任务要求做到位，不自行增加额外门禁或流程。
- 解释设计原因必查 git commit / PR 历史；查不到直说未知。
- PR 正文不超过 40 行，按 Why / What changed / Scope / Tradeoffs / Blast Radius / Verification 组织；日志与长表格贴链接，不直接粘贴。
