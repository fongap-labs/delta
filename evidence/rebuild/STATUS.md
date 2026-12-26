# 产品纯净基线重建状态

基线：`0dd5d4eaca6f390db1094e3470da1a8062e4b0cf`，#535 已合并。历史审计中的 KEEP/EXTEND 建议不再适用；仅保留规则和验收依据。

| 阶段 | 证据与状态 |
|---|---|
| P0 | 已固化基线指标、上游处置决策、裁剪角色、安装脚本审批和既有发布合同；旧文档仅作为历史规则依据 |
| P1 | 候选树删除旧 apps/packages/vendor/native、混合 workspace、依赖锁、旧构建与产品测试，不归档旧源码；中央治理保留 |
| P2 | 官方 npm 制品 SHA-256/512 校验通过；隔离依赖解析通过（737 节点），忽略全部生命周期脚本安装成功（665 包，约 822 MiB 文件系统占用）；隔离启动尝试被 bwrap NETLINK_ROUTE 权限阻断，未在无网络隔离环境执行上游代码。生产装配未验证 |
| P3 | BLOCKED：官方完整依赖图含既往明确拒绝的实验/隐私包，必须完成裁剪和权限边界后才能装配 |
| P4 | NOT RUN：产品层、适配器和 UI 未交付 |
| P5 | NOT RUN：Windows、Headless、Docker、macOS、安装包、中央发布门禁未验收 |

不将未构建中间状态合入 main；不降低原有中央 CI 与发行验收。原有测试仅可经新架构独立验证再替换，不把静态清理当作产品可用。


## R0–R2 依赖事实

从官方 npm 隔离解析锁重算依赖与 peer dependency 可达性（含 optional；缺席的平台可选项单列）：

| 入口 | 依赖节点 | 既往 REJECT |
|---|---:|---:|
| 官方 CLI | 737 | 37 |
| base | 440 | 6 |
| ACP app | 88 | 0 |
| Headless | 103 | 0 |
| Web app | 460 | 7 |

ACP app 与 Headless 都叠加官方 base profile，因此其单包闭包的 0 REJECT 不代表完整运行装配无禁包。base 对 session-log-deepseek、plugin-package-inventory-deepseek、otel、session-telemetry-otel、command-feedback 有实际默认装配；llm-deepseek 编译入口调用匿名身份生成器。这些均须移除依赖和实际装配，不能只设环境开关。未通过隔离启动及动态权限、网络验证前，不采用不可验证的 R2 patch。
