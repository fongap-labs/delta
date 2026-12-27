<div align="center">

<img src="resources/brand/delta-logo-256x256.png" width="112" alt="Delta 标志">

# Delta

**本地优先、开放扩展、隐私受控的通用 AI 工作平台。**

办公 · 研究 · 创作 · 编程 · 自驱

<!-- README badges: generated centrally at fongap-labs/action-worker/governance/readme-badges. Do not edit colors locally. -->
[![CI](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffongap-labs%2Faction-worker%2Faw-state%2Fbadges%2Fv1%2Fdelta%2Fmain%2Fnotify-action-worker.yml.json)](https://github.com/fongap-labs/delta/actions/workflows/notify-action-worker.yml) [![License](https://img.shields.io/badge/License-MIT-005A9C?style=flat-square&labelColor=15171B)](LICENSE) [![Platform](https://img.shields.io/badge/Platform-Windows-2458CC?style=flat-square&labelColor=15171B)](#快速开始)

[项目定位](#项目定位) · [产品能力](#产品能力) · [系统架构](#系统架构) · [快速开始](#快速开始) · [项目治理](#项目治理)

</div>

## 项目定位

Delta 让 AI 不只回答问题，还能在用户授权范围内使用工具、操作资源、完成任务并交付成果。它面向个人与团队，围绕统一的智能工作体验设计，而不绑定单一模型。

- **本地优先**：数据由用户掌控，不默认云同步；禁止产品遥测、行为追踪及会话、诊断数据自动外传。
- **开放扩展**：支持用户配置的多模型，以及插件、MCP、Agent Skills 和受控智能体协作。
- **安全可控**：工具、文件与外部服务访问遵循授权和最小权限原则；未验收的隔离能力不作保证。

产品规划包含 Desktop、Docker、Headless 三种交付形态。源码实现与真实交付范围以[能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md)和正式发行为准。

## 产品能力

| 能力 | 产品方向 |
| :--- | :--- |
| **办公 · Office** | 处理文档、分析表格、制作演示文稿，交付办公成果。 |
| **研究 · Research** | 检索信息、核查证据、整理资料，形成研究结论。 |
| **创作 · Creation** | 撰写、编辑内容，辅助创意表达与内容生产。 |
| **编程 · Coding** | 阅读与修改代码、调试、测试及维护软件项目。 |
| **自驱 · Autonomy** | 按目标规划任务，支持定时、后台执行及状态恢复。 |

自驱贯穿其他四项能力。多模型、多 Agent、浏览器、计算机操作与开放扩展是共享支撑能力，按实际兼容性与用户授权装配；上述为产品能力方向，不代表全部功能已验收。

## 系统架构

<div align="center">
<img src="docs/assets/architecture.svg" width="680" alt="Delta 系统目标架构与演进方向：三种产品形态、统一产品边界、单一执行内核；DSH 为当前采用的受控内核，DAH 为尚未接入的自主研发内核，Action Worker 为独立工程治理。">
</div>

Delta 采用模块化产品架构，逐步明确产品定义、安全策略、运行管理与执行内核之间的职责边界。当前采用受控的 DeepSeek Harness（DSH）执行内核，桌面实现为 Electron，遵循单一运行实例、单一执行内核原则。运行版本见 [engine/lock.json](engine/lock.json)。

图为**系统目标架构与演进方向示意**。目标模块命名与职责边界不代表当前物理目录或已经实现的独立模块；DAH 虚线仅表示潜在接入方向，不表示已可切换内核。实际能力与交付范围见[能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md)、[架构说明](docs/architecture.md)与[架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)。

## 快速开始

| 交付形态 | 使用方式 | 当前状态 |
| :--- | :--- | :--- |
| **Desktop** | 桌面图形界面 | 发行合同仅覆盖 Windows x64 便携包；macOS、Linux 未正式交付。 |
| **Docker** | 容器部署、Web 管理 | 已有部署实现，尚待发行验收。 |
| **Headless** | 无界面执行、CLI 调用 | 有内部入口，尚未批准独立发行。 |

### 开始使用

截至 2026-12-26，[GitHub Releases](https://github.com/fongap-labs/delta/releases) 尚无公开可下载发行包。Windows x64 便携版通过正式发行后，按以下方式使用：

1. 获取已发布、通过验收的 `Delta-win-x64.zip`。
2. 将 ZIP 完整解压至可写目录，保留 `App/`、`Data/`、`Other/` 与根目录 `Delta.exe` 同级。
3. 双击根目录 `Delta.exe`；便携版内置运行组件，无需预装 Node.js 或 pnpm。
4. 按[模型配置](docs/user/guide/providers.md)添加模型提供方和自有 API Key，使用已交付的能力。DeepSeek 官方账号登录是可选项。

命令行入口：在 `App/` 中运行 `Delta.cmd --help`。`Data/` 可能包含凭据及会话内容，请勿公开上传。详见[便携版说明](docs/delta/portable/README.md)和[升级与数据保护](docs/delta/portable/UPGRADE.md)。

### 本地开发

开发工具链遵循 Action Worker 中央版本及仓库锁定值；便携运行时独立锁定。安装依赖并完成类型检查后，可启动开发模式。

```sh
git clone https://github.com/fongap-labs/delta.git
cd delta
corepack enable
pnpm install
pnpm run typecheck
```

使用 `pnpm run dev:desktop` 或 `pnpm run dev:web` 启动开发模式；前置条件与平台说明见[开发指南](docs/development.md)。

## 项目治理

Delta 负责产品设计、实现与验收；[Action Worker](https://github.com/fongap-labs/action-worker) 负责独立中央工程治理，统一 CI、测试、构建、供应链验证和发行门禁，不参与产品运行时。

| 分支 | 职责 |
| :--- | :--- |
| [`main`](https://github.com/fongap-labs/delta/tree/main) | 正式产品主线及默认分支。 |
| [`engine/dsh`](https://github.com/fongap-labs/delta/tree/engine/dsh) | DSH 上游纯净镜像，不负责 Delta 产品发布。 |
| [`engine/dah`](https://github.com/fongap-labs/delta/tree/engine/dah) | DAH 自主研发体系，独立演进，不直接合并到产品主线。 |

另保留冻结快照 [`legacy/delta-native-v0.1.0`](https://github.com/fongap-labs/delta/tree/legacy/delta-native-v0.1.0)。历史文档中的旧分支名称以当前远程分支及上述职责为准。

正式发行采用 Stable / Beta 双渠道；产物命名 `Delta-<os>-<arch>.<ext>`。版本与交付由中央发布规范控制，源码存在、单项构建成功或镜像更新不代表正式交付。第一方界面仅提供简体中文与英文。

| 文档入口 | 内容 |
| :--- | :--- |
| 使用 | [用户指南](docs/user/index.md) · [Web UI](docs/user/guide/index.md) · [模型配置](docs/user/guide/providers.md) · [便携版](docs/delta/portable/README.md) · [升级与保护](docs/delta/portable/UPGRADE.md) |
| 架构 | [架构说明](docs/architecture.md) · [子系统](docs/subsystems/README.md) · [架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md) · [能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md) |
| 开发与扩展 | [开发指南](docs/development.md) · [测试策略](docs/testing.md) · [插件开发](docs/user/develop/basic/index.md) · [Cookbook](docs/cookbook/README.md) · [核心准则](docs/core-guidelines/README.md) · [防御性模式](docs/defensive-patterns/README.md) |
| 治理与记录 | [中央治理](https://github.com/fongap-labs/action-worker/blob/main/docs/01_SHARED_GOVERNANCE.md) · [仓库约定](AGENTS.md) · [品牌规范](docs/delta/DELTA_BRANDING.md) · [Delta 文档及验收证据](docs/delta/README.md) · [更新日志](CHANGELOG.md) |

贡献及工程验证遵循[中央治理](https://github.com/fongap-labs/action-worker/blob/main/docs/01_SHARED_GOVERNANCE.md)与[开发指南](docs/development.md)，漏洞请按 [安全策略](SECURITY.md) 指定的私密渠道报告。

Delta 采用 [MIT License](LICENSE)，导入源码与第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#imported-source-license)，历史来源见 [upstream.lock.json](upstream.lock.json)。DeepSeek Harness 名称仅用于说明技术来源，不代表官方背书；遵循[上游品牌素材使用规范](https://github.com/deepseek-ai/deepseek-harness/blob/42235f1263a2e7bd2e07617d27f498dcbb77a261/BRAND_GUIDELINES.zh.md)。完整文档见 [docs/README.md](docs/README.md)。

## 内核状态

<!-- DELTA_ENGINE_STATUS_START -->
<!-- Automatically maintained by Action Worker. -->
<!-- AW_ENGINE_STATUS_V1 eyJzY2hlbWEiOjEsInNjYW5uZXIiOiJsaW5ndWlzdC1qcy0zLjAuNS12MSIsImRzaCI6eyJyZWYiOiJlbmdpbmUvZHNoIiwic2hhIjoiOWExOTU1OGYwMmNhMWMzNWNmMWJkMGQyODJmMWRkOWEzOTU0ODJjMiIsInRyZWUiOiJlZWRhNWE1MjE2MmY4NzdlNTA1ZmIxOTUzNjFmMGYzNzk4YTdkYTMwIiwidmVyc2lvbiI6IjAuMy4wLXJjLjUiLCJzb3VyY2UiOiI0MjIzNWYxMjYzYTJlN2JkMmUwNzYxN2QyN2Y0OThkY2JiNzdhMjYxIiwiaGFzUmVsZWFzZU5vdGVzIjp0cnVlLCJkYXRlIjoiMjAyNi0xMi0yNFQyMToyNzoyMloiLCJwcmV2aW91cyI6bnVsbCwiY29tbWl0cyI6bnVsbCwibGFuZ3VhZ2VzIjpbeyJuYW1lIjoiVHlwZVNjcmlwdCIsImJ5dGVzIjo5MzY1ODk1OCwiY29sb3IiOiIjMzE3OGM2In0seyJuYW1lIjoiQ1NTIiwiYnl0ZXMiOjEzNjUzMjIsImNvbG9yIjoiIzY2MzM5OSJ9LHsibmFtZSI6IlN3aWZ0IiwiYnl0ZXMiOjExMDE3ODUsImNvbG9yIjoiI0YwNTEzOCJ9LHsibmFtZSI6IlB5dGhvbiIsImJ5dGVzIjo5NzA3ODUsImNvbG9yIjoiIzM1NzJBNSJ9LHsibmFtZSI6IkphdmFTY3JpcHQiLCJieXRlcyI6NzMzNzYwLCJjb2xvciI6IiNmMWUwNWEifSx7Im5hbWUiOiJDIyIsImJ5dGVzIjo2MDY1MDksImNvbG9yIjoiIzczNTVkZCJ9LHsibmFtZSI6IkMrKyIsImJ5dGVzIjo1MTUwNjMsImNvbG9yIjoiI2YzNGI3ZCJ9LHsibmFtZSI6IlBvd2VyU2hlbGwiLCJieXRlcyI6MjgwMTQxLCJjb2xvciI6IiMwMTI0NTYifSx7Im5hbWUiOiJOU0lTIiwiYnl0ZXMiOjUxODIwLCJjb2xvciI6IiM4Yjk0OWUifSx7Im5hbWUiOiJTaGVsbCIsImJ5dGVzIjozNzE3MywiY29sb3IiOiIjODllMDUxIn0seyJuYW1lIjoiQyIsImJ5dGVzIjozMzQ3MywiY29sb3IiOiIjNTU1NTU1In0seyJuYW1lIjoiSFRNTCIsImJ5dGVzIjoyMzQ5MSwiY29sb3IiOiIjZTM0YzI2In0seyJuYW1lIjoiQXNzZW1ibHkiLCJieXRlcyI6MTk3MjEsImNvbG9yIjoiIzZFNEMxMyJ9LHsibmFtZSI6Ik1ldGFsIiwiYnl0ZXMiOjEzMzYsImNvbG9yIjoiIzhmMTRlOSJ9LHsibmFtZSI6IkJhdGNoZmlsZSIsImJ5dGVzIjoxMjYyLCJjb2xvciI6IiNDMUYxMkUifSx7Im5hbWUiOiJNYWtlZmlsZSIsImJ5dGVzIjoxMTk4LCJjb2xvciI6IiM0Mjc4MTkifSx7Im5hbWUiOiJITFNMIiwiYnl0ZXMiOjExODYsImNvbG9yIjoiI2FhY2U2MCJ9XX0sImRhaCI6eyJyZWYiOiJlbmdpbmUvZGFoIiwic2hhIjoiOTA3OWRlMmJmNzVjM2NiZmI1NjkxNGExYjg1Mjk0ZmFjOGE3NzQyOCIsInNvdXJjZSI6IjkwNzlkZTJiZjc1YzNjYmZiNTY5MTRhMWI4NTI5NGZhYzhhNzc0MjgiLCJ0cmVlIjoiZDI5MzM1ODMxZTY5YjRhN2Q0ZTRiOWI1NTdhOGRlOTBkMWJiOTVlOSIsInZlcnNpb24iOm51bGwsImJhc2VsaW5lIjoiOTA3OWRlMmJmNzVjM2NiZmI1NjkxNGExYjg1Mjk0ZmFjOGE3NzQyOCIsInB1Ymxpc2hlZCI6ZmFsc2UsInJlbGVhc2VUYWciOm51bGwsImRhdGUiOiIyMDI2LTEyLTI1VDA4OjIxOjE4WiIsInByZXZpb3VzIjpudWxsLCJjb21taXRzIjpudWxsLCJsYW5ndWFnZXMiOlt7Im5hbWUiOiJSdXN0IiwiYnl0ZXMiOjM5NDgwODcsImNvbG9yIjoiI2RlYTU4NCJ9LHsibmFtZSI6IlR5cGVTY3JpcHQiLCJieXRlcyI6MTQ3MTMzNywiY29sb3IiOiIjMzE3OGM2In0seyJuYW1lIjoiUHl0aG9uIiwiYnl0ZXMiOjQxNzI1MSwiY29sb3IiOiIjMzU3MkE1In0seyJuYW1lIjoiQ1NTIiwiYnl0ZXMiOjEyMTkxNSwiY29sb3IiOiIjNjYzMzk5In0seyJuYW1lIjoiUG93ZXJTaGVsbCIsImJ5dGVzIjozMjg2MiwiY29sb3IiOiIjMDEyNDU2In0seyJuYW1lIjoiU2hlbGwiLCJieXRlcyI6MTA4OTEsImNvbG9yIjoiIzg5ZTA1MSJ9LHsibmFtZSI6IkhUTUwiLCJieXRlcyI6ODEzLCJjb2xvciI6IiNlMzRjMjYifSx7Im5hbWUiOiJKYXZhU2NyaXB0IiwiYnl0ZXMiOjUxMSwiY29sb3IiOiIjZjFlMDVhIn1dfSwibG9jayI6eyJ2ZXJzaW9uIjoiMC40LjAtcmMuMSIsInNoYSI6ImEyN2FmOGIyNzI2ZWNjZmNiZGJmZmMxYzc5YjUxMDAyNDhiYjgxYmMifX0= -->

<div align="center">
<img src="docs/assets/engine-status.svg" width="660" alt="DSH 与 DAH 内核语言构成圆环图">
</div>

| 状态 | DSH | DAH |
| :--- | :--- | :--- |
| 版本 | [0.3.0-rc.5](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.5)（镜像） | 未发布 |
| 锁定 / 接入 | [0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc)（主线锁定） | 未接入 |
| 日期（UTC） | 2026-12-24（镜像快照提交） | 2026-12-25（研发基线） |
| Commit | [42235f1263a2](https://github.com/deepseek-ai/deepseek-harness/commit/42235f1263a2e7bd2e07617d27f498dcbb77a261)（上游） | [9079de2bf75c](https://github.com/fongap-labs/delta/commit/9079de2bf75c3cbfb56914a1b85294fac8a77428) |
| 变更 | 暂无数据（首次展示） | 首次建立研发基线；暂无正式版本变更 |
| 源码入口 | [engine/dsh](https://github.com/fongap-labs/delta/tree/engine/dsh) | [engine/dah](https://github.com/fongap-labs/delta/tree/engine/dah) |

锁定版本以 [engine/lock.json](engine/lock.json) 为准，不代表实际发行。DAH 未发布期间展示固定研发基线。语言占比按中央统计规则计算，低于 0.1% 合并为 Other。

<!-- DELTA_ENGINE_STATUS_END -->
