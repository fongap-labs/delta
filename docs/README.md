# Delta 文档地图

本页是仓库文档的唯一人类入口，说明文档放在哪里、以哪份为准，以及哪些内容只作历史保留。机器可读的分类登记见 [docs.manifest.json](docs.manifest.json)，写作与维护规则见 [AGENTS.md](AGENTS.md)。包与应用的 README 属于各自的源码契约，由包级检查维护；`.github/` 下的 PR 模板与 CODEOWNERS 属于协作配置；两者都不在本清单范围内。

## 按目的查找

| 目的 | 入口 |
|---|---|
| 了解产品、便携目录与隐私边界 | [根 README](../README.md)、[Delta 文档与验收证据](delta/README.md) |
| 使用 Web UI、配置模型或部署 | [用户文档](user/index.md)、[使用 Web UI](user/guide/index.md)、[模型配置](user/guide/providers.md) |
| 开发插件、工具或扩展 | [插件开发](user/develop/basic/index.md)、[框架](user/develop/framework/index.md)、[实战](user/develop/practice/index.md) |
| 贡献代码、构建与测试 | [开发指南](development.md)、[测试策略](testing.md) |
| 理解架构与子系统 | [架构](architecture.md)、[子系统](subsystems/README.md)、[API Gateway](api-gateway.md) |
| 按步骤完成具体改动 | [Cookbook](cookbook/README.md) |
| 遵守设计与防御规则 | [核心准则](core-guidelines/README.md)、[防御性模式](defensive-patterns/README.md) |
| Delta 产品范围、能力状态与发行 | [Delta 文档](delta/README.md)、[能力矩阵](delta/DELTA_CAPABILITY_MATRIX.md)、[产品与工程自主化审计](delta/DELTA_AUTONOMY_AUDIT.md)、[原生插件验收矩阵](delta/DELTA_NATIVE_PLUGIN_MATRIX.json)、[便携发行](delta/portable/README.md) |
| 查询生成的配置、工具、持久化与模块参考 | [配置目录](config-catalog.md)、[工具目录](tool-catalog.md)、[持久化目录](persistence-catalog.md)、[模块图](module-graph.md)、[文档关系图](graph-atlas.md)、[CLI 帮助](cli-help.md) |
| 查看历史、事故与升级记录 | [事故复盘](postmortem/README.md)、[持久化变更](persistence-changes/README.md)、[升级记录](upgrade-guide/CHANGELOG.md) |

## 文档分层

| 层 | 位置 | 受众 | 维护方式 |
|---|---|---|---|
| 入口 | `README.md`、`docs/README.md` | 所有人 | 手工维护；只做导航和摘要，不复制权威内容 |
| 治理 | `AGENTS.md`、`AGENT_CONTEXT.md`、`docs/AGENTS.md`、`docs/delta/`、`docs/core-guidelines/`、`docs/defensive-patterns/` | Agent、维护者、贡献者 | 手工维护；规则与产品决策的唯一来源 |
| 用户 | `docs/user/` | 用户、插件作者 | 手工维护；随产品分发 |
| 学习 | `docs/cordis-tutorial/` | 插件作者 | 手工维护 |
| 参考 | `docs/subsystems/`、`docs/cordis-api/`、`docs/architecture.md` 等 | 贡献者 | 手工内容与生成区混合；类型由源码校验 |
| 操作 | `docs/cookbook/`、`docs/development.md`、`docs/testing.md` | 贡献者 | 手工维护 |
| 记录 | `docs/persistence-changes/`、`docs/postmortem/`、`docs/upgrade-guide/` | 维护者、用户 | 历史记录只追加，不改写 |

## 状态约定

- **现行**：随当前代码维护；同一主题冲突时以 [唯一权威](#唯一权威) 中的文档为准。
- **生成**：由脚本写入，禁止手改；用对应的 `pnpm gen-*` 重新生成，并用 `pnpm verify-*` 检查。
- **记录**：只追加，既有条目绑定当时的源码、策略或发行版本，不改写；其索引页仍可按现行流程维护（如事故复盘的写作说明）。
- **归档**：不再维护，只作历史阅读（旧格式与旧发行 schema）。
- **随包**：会随安装包或 CLI 分发的文档（如 `docs/user/` 和升级记录）；修改时同时考虑运行时可见性。

[docs.manifest.json](docs.manifest.json) 用路径规则登记每份文档的层、受众、类型、状态和来源，并用精确路径覆盖规则处理索引页、历史基线和随包例外。状态值为 `current`、`generated`、`record`、`archive`。新增、移动或删除文档时同步更新本页与清单；未登记的文件不应留在 `docs/`。

### 生成参考

以下文件由脚本写入；修改请改源码或生成器，然后运行对应命令，不要手改生成区。

| 生成器 | 产物 |
|---|---|
| `pnpm gen-config-catalog` | `config-catalog.md` |
| `pnpm gen-persistence-catalog` | `persistence-catalog.md`、`experimental-persistence-catalog.md`、`persistence-schema.json` |
| `pnpm gen-doc-graphs` | `graph-atlas.md`、`capability-seams.md`、`event-producer-consumer.md`、`agent-lifecycle.md`、`tool-execution-pipeline.md` |
| `pnpm gen-module-graph` | `module-graph.md` |
| `pnpm gen-dependency-catalog` | `dependency-catalog.json` |
| `pnpm gen-cli-help` | `cli-help.md` |
| `pnpm gen-cordis-catalog` | `cordis-api/*.md` |

子系统页中的 Cordis API 区域由 `pnpm gen-cordis-api` 维护。

## 唯一权威

同一主题只保留一份权威文档，其余文档链接它：

| 主题 | 权威文档 |
|---|---|
| 产品定位、隐私、兼容与验收原则 | [架构治理](delta/DELTA_ARCHITECTURE_GOVERNANCE.md) |
| DSH 依赖边界、自主化与选择性吸收验收 | [产品与工程自主化审计](delta/DELTA_AUTONOMY_AUDIT.md) |
| 能力实现与验收状态 | [能力矩阵](delta/DELTA_CAPABILITY_MATRIX.md) |
| 子系统类型与语义 | [子系统](subsystems/README.md) |
| 会话持久化格式 | [持久化目录](persistence-catalog.md) 与 [持久化变更](persistence-changes/README.md) |
| 仓库布局、构建和测试 | [开发指南](development.md)、[测试策略](testing.md) |
| Delta 专属决策 | [docs/delta/](delta/README.md) |

## 检查

文档变更至少运行相关门禁：

```sh
pnpm run verify-md-links
pnpm run verify-doc-refs
pnpm run verify-md-wrap
pnpm run verify-doc-budgets
pnpm run verify-doc-manifest
pnpm run test:docs
```

`pnpm run test:docs` 运行快速文档门禁；`pnpm run doc-sync` 覆盖生成区与文档代码块；`pnpm run doc-typecheck` 检查可编译示例；`pnpm run verify-type-equiv` 检查子系统页与源码类型声明一致。
