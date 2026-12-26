# Delta 文档与验收证据

> 重建说明：本文件中的旧产品实现、能力验收、目录与构建记录仅作为历史规则来源，不代表纯净重建分支的现状。当前状态以 [重建证据](../../evidence/rebuild/STATUS.md) 为准。新架构和裁剪以用户最新彻底清理指令优先，旧源码保留策略不再适用。

本目录维护 Delta 专属产品架构、能力范围、首轮源码导入事实和验收证据。组织级命名、提交、测试归属、CI、分支、合并及发行规则由 [Action Worker 共用治理](https://github.com/fongap-labs/action-worker/blob/main/docs/01_SHARED_GOVERNANCE.md)管理，本目录不授予例外。

仓库级文档分类与生命周期见[文档地图](../README.md)；通用架构、子系统、开发流程和生成参考不在本目录重复维护。本目录中的结论若与通用文档冲突，以更接近产品决策的本目录文档为准，并同步修正另一处。

## 当前开发基线

以下历史基线保留记录当时的分支名和提交；`dev` 已移除，当前分支结构以[架构治理第九节](DELTA_ARCHITECTURE_GOVERNANCE.md#九分支验收与发行)为准。

- 规模审计起始时（2026-12-04）远程 Delta `dev` 为[基线提交](https://github.com/fongap-labs/delta/commit/fc49c2c08ab116ad1cc26e692fa2dd455ca8f960)；后续合并不改变该快照。
- 最近一次代码基线为 [PR #181 合并提交](https://github.com/fongap-labs/delta/commit/d953cbf36a739fea206b0d6565f18fe1135dfdf7)；当前结构、依赖与规模审计见[持续开发计划](DELTA_V1_DEVELOPMENT_PLAN.md)。
- Harness 首轮导入基线仍为[已锁定的候选提交](https://github.com/deepseek-ai/deepseek-harness/commit/4b399c39a6d1479cd84ca591b4d7c88e24d38a96)，其历史记录见 [首次导入基线](DELTA_FIRST_IMPORT_BASELINE.md) 和 [`upstream.lock.json`](../../upstream.lock.json)。
- `upstream.lock.json` 中首轮来源与验收字段保持原值；不得用当前 dev CI 或新文档覆盖首次导入的历史事实。
- 当前没有绑定 PR #181 代码基线的最终发行产物和产物 SHA-256；中央 Windows 构建不等于用户设备上的真实桌面发行验收。
- `scripts/delta-verify.mjs` 提供 Delta 本地静态源码及隐私门禁；通过它不能证明运行期网络行为、完整依赖闭包、中央策略或发行包已验收。
- 当前 `main` 的 DSH 依赖边界、默认数据根 `~/.delta`、默认 API Key 模型路由、兼容契约和 D01-D08 验收状态见[产品与工程自主化审计](DELTA_AUTONOMY_AUDIT.md)及[DSH 依赖审计清单](DELTA_DSH_DEPENDENCY_AUDIT.json)；源码门禁通过不等于真实桌面、真实模型或发行验收完成。
- 内置产品源码和 Bundle 不含遥测采集包或默认遥测装配行；CLI 不再读取 `DSH_TELEMETRY_DISABLED`。Profile 组合 API 保留显式传入的旧 opt-out 字段，以兼容调用方自行装配的扩展；这不等于对第三方插件实施统一网络控制。
- 当前源码的模型扩展注册表不批准辅助请求字段，DeepSeek 适配器对基础字段及扩展字段实施白名单；该控制不覆盖其他模型提供方、插件或子进程的所有网络行为。
- Action Worker 的 `AW_DELTA_PRUNE_POLICY`、中央策略版本和实际 CI 激活状态须由其受控配置与运行证据核实；本目录不宣称中央精简策略已启用。

## 权威文档

- [架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md)：产品定位、目标架构、模块边界、隐私、兼容及验收原则。
- [产品与工程自主化审计](DELTA_AUTONOMY_AUDIT.md)：DSH 依赖分类、解耦前后关系、保留技术、兼容契约及 D01-D08 验收状态。
- [DSH 依赖审计清单](DELTA_DSH_DEPENDENCY_AUDIT.json)：当前工作区分包分类、兼容契约消费者、已隔离产品依赖与可选外部服务清单。
- [原生插件验收矩阵](DELTA_NATIVE_PLUGIN_MATRIX.json)：代表性官方及第三方原包版本、注册表完整性、已验证插件合同与尚未验证范围；由真实原包验收入口校验，宿主隔离等未完成项不得据此宣称通过。
- [品牌与身份治理](DELTA_BRANDING.md)：产品名称、代理身份、提示词覆盖、兼容标识及上游同步要求。
- [能力矩阵](DELTA_CAPABILITY_MATRIX.md)：产品目标、实现状态、证据和待验收事项。
- [持续开发计划](DELTA_V1_DEVELOPMENT_PLAN.md)：分阶段审计、重构与验收范围。
- [四项能力来源](DELTA_FEATURE_SOURCES.md)：CUA、浏览器、Forge、Worktree 的实现及真实验收缺口。
- [首次导入基线](DELTA_FIRST_IMPORT_BASELINE.md)：不可变历史基线与后续开发基线的区分。
- [实验实现排除](DELTA_EXPERIMENTAL_EXCLUSIONS.md)：上游实验实现与 Delta 产品能力的边界。
- [保留功能](DELTA_RETAINED_FEATURES.md)：已批准的 Delta 产品能力范围。
- [静态包清单](DELTA_PACKAGE_INVENTORY.json)：固定于 Harness 首次导入候选提交的历史来源盘点；其中后来已删除的包路径用于保留导入证据，不代表当前文件。它不等同运行时依赖闭包、保留白名单或验收结论。

## 证据边界

源码扫描、构建检查、自动化测试、真实桌面运行、动态网络捕获、中央 PR 门禁和发行包验收是不同证据。每项结论须绑定对应源码 SHA、策略版本、环境和产物；未执行的检查保持待验收，未知依赖不得自动放行或删除。
