# 文档索引

本页是 Delta 文档的唯一导航入口。非索引文档之间不互相指路：每篇文档要么自包含，要么只指向本页列出的唯一权威，避免 A→B→C 的引用链。

## 产品与架构

| 文档 | 用途 |
|---|---|
| [产品蓝图](DELTA_BLUEPRINT.md) | 产品范围、边界与长期目标 |
| [核心架构](architecture/core-architecture.md) | 当前实现架构总览 |
| [目标架构](architecture/target-architecture.md) | 目标职责边界与依赖方向 |
| [运行时公共合同](architecture/runtime-public-contract.md) | 对外 Runtime 合同 |
| [能力接口 ABI](architecture/capability-abi.md) | Capability / Worker 调用约定 |
| [扩展加载](architecture/extension-loading.md) | 已安装扩展的发现与激活规则 |
| [仓库目录规范](architecture/repository-layout.md) | 当前物理结构与命名规则 |
| [决策记录](architecture/adr/README.md) | 历史架构决策索引 |

## 治理

| 文档 | 用途 |
|---|---|
| [治理索引](governance/README.md) | 治理文档总览 |
| [仓库边界](governance/REPOSITORY_BOUNDARY.md) | Foundation 与 Suite 的边界 |
| [合同治理](governance/CONTRACT_GOVERNANCE.md) | 合同版本与兼容规则 |
| [依赖策略](governance/DEPENDENCY_POLICY.md) | 依赖引入与供应链要求 |
| [质量策略](governance/QUALITY_POLICY.md) | 验证与质量门禁 |
| [发布策略](governance/RELEASE_POLICY.md) | 版本、渠道与发布流程 |
| [未决事项](governance/OPEN_ITEMS.md) | 当前已知的待办与升级计划 |
| [能力模型](governance/CAPABILITY_MODEL.md) | 能力边界模型 |
| [基线治理](governance/baseline/) | 安全、许可、遥测、合规等基线文件 |

## 运维

| 文档 | 用途 |
|---|---|
| [Headless 运行](operations/headless.md) | 无界面入口与容器示例 |
| [性能基线](operations/performance-baseline.md) | 关键路径测量方式 |
| [OpenAPI 接入](operations/openapi-sources.md) | 外部业务 API 的配置与安全边界 |
| [Windows 代码签名](operations/windows-code-signing.md) | 签名流程与密钥 |
| [GitHub 仓库设置](operations/github-repository-settings.md) | 分支、规则与平台设置 |

## 协作入口

| 文档 | 用途 |
|---|---|
| [README](../README.md) | 项目简介与快速开始 |
| [贡献指南](../CONTRIBUTING.md) | 提交、变更日志与 PR 规则 |
| [安全策略](../SECURITY.md) | 漏洞报告渠道 |
| [变更日志](../CHANGELOG.md) | 已发布与未发布变更 |
| [命名规范](../NAMING_CONVENTIONS.md) | 仓库命名规则 |
| [智能体指南](../AGENTS.md) | 开发约束与中央规范入口 |
