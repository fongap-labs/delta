<div align="center">

<img src="resources/brand/delta-logo-256x256.png" width="112" alt="Delta 标志">

# Delta

**本地优先、开放扩展、安全可信的统一智能工作台。**

知识 · 研究 · 创作 · 执行

<!-- README badges: generated centrally at fongap-labs/action-worker/governance/readme-badges. Do not edit colors locally. -->
[![CI](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffongap-labs%2Faction-worker%2Faw-state%2Fbadges%2Fv1%2Fdelta%2Fmain%2Fnotify-action-worker.yml.json)](https://github.com/fongap-labs/delta/actions/workflows/notify-action-worker.yml) [![License](https://img.shields.io/badge/License-MIT-005A9C?style=flat-square&labelColor=15171B)](LICENSE) [![Platform](https://img.shields.io/badge/Platform-Windows-2458CC?style=flat-square&labelColor=15171B)](#快速开始)

[项目定位](#项目定位) · [产品能力](#产品能力) · [系统架构](#系统架构) · [快速开始](#快速开始) · [项目治理](#项目治理)

</div>

## 项目定位

Delta 定位为统一智能工作台（Unified Intelligent Workspace），以 Agent 为核心，组织知识、研究、创作和任务执行。

- **本地优先**：数据由用户掌控，不默认云同步，不允许产品遥测或会话数据自动外传。
- **开放扩展**：复用成熟标准、公开接口和正式插件，按需装配专业能力。
- **安全可信**：明确授权、最小权限、可撤销授权、过程审计。

## 产品能力

| 能力 | 定义 |
| :--- | :--- |
| 知识 · Knowledge | 组织、关联和复用文件、文献、笔记与知识。 |
| 研究 · Research | 检索、分析、推理和证据验证。 |
| 创作 · Creation | 生成、编辑和验证文档、表格、设计、代码等成果。 |
| 执行 · Execution | 按授权调用工具、操作资源和管理任务。 |

自驱贯穿四类能力，以明确目标、授权边界和结果验证为原则。

4+N 工作空间：知识中心、研究中心、创作中心、任务中心，以及专业工作空间。以上为产品能力定义，实际可用范围见[能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md)。

## 系统架构

<div align="center">
<img src="docs/assets/architecture.svg" width="680" alt="Delta 系统架构定义：产品层、统一产品契约、独立职责模块与执行内核边界。">
</div>

产品层负责产品定义与交互，执行内核负责执行；统一契约连接两者，权限边界负责安全。单一运行实例仅启用一个执行内核。

当前锁定受控外部内核 DeepSeek Harness（DSH），见 [engine/lock.json](engine/lock.json)；自研内核 Delta Agent Harness（DAH）未接入产品。

图示为架构定义，不等同于已实现能力。详见[架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)。

## 快速开始

| 交付形态 | 使用入口 | 发行状态 |
| :--- | :--- | :--- |
| Desktop | 桌面图形界面 | 未发布 |
| Docker | 容器部署、Web | 未发布 |
| Headless | CLI / API | 未发布 |

### 开始使用

当前无公开发行包。正式发行及安装说明见 [GitHub Releases](https://github.com/fongap-labs/delta/releases) 与[便携版说明](docs/delta/portable/README.md)。

### 本地开发

当前仓库可执行内核镜像与候选验证（Node.js 24.24.0）：

```sh
git clone https://github.com/fongap-labs/delta.git
cd delta
node --test engine/mirror/dsh-engine-mirror.spec.mjs
node --test engine/validation/dsh-candidate-report.spec.mjs
```

上述命令用于工程验证，不启动完整产品。

## 项目治理

[Action Worker](https://github.com/fongap-labs/action-worker) 统一工程规则、任务编排、质量门禁、供应链验证与发行治理，不参与产品运行时。

| 分支 | 职责 |
| :--- | :--- |
| [`main`](https://github.com/fongap-labs/delta/tree/main) | 正式产品主线 |
| [`engine/dsh`](https://github.com/fongap-labs/delta/tree/engine/dsh) | DSH 上游纯净镜像 |
| [`engine/dah`](https://github.com/fongap-labs/delta/tree/engine/dah) | DAH 自研内核 |

发行规范：Stable / Beta 双渠道，第一方界面仅保留简体中文与英文，产物命名 `Delta-<os>-<arch>.<ext>`。内核升级须通过来源验证、差异审计、候选验收及中央门禁。

| 文档入口 | 内容 |
| :--- | :--- |
| 使用 | [便携版](docs/delta/portable/README.md) · [升级与保护](docs/delta/portable/UPGRADE.md) |
| 架构 | [架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md) · [能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md) · [功能边界](docs/delta/DELTA_RETAINED_FEATURES.md) |
| 开发与扩展 | [开发规范](docs/delta/DELTA_V1_DEVELOPMENT_PLAN.md) · [上游能力裁决](engine/upstream-decisions.json) · [防御性模式](docs/defensive-patterns/package-surface.md) |
| 治理与记录 | [中央治理](https://github.com/fongap-labs/action-worker/blob/main/docs/01_SHARED_GOVERNANCE.md) · [仓库约定](AGENTS.md) · [品牌规范](docs/delta/DELTA_BRANDING.md) · [文档及验收证据](docs/delta/README.md) · [更新日志](CHANGELOG.md) |

贡献遵循[中央治理](https://github.com/fongap-labs/action-worker/blob/main/docs/01_SHARED_GOVERNANCE.md)与[仓库约定](AGENTS.md)，漏洞请按[安全策略](SECURITY.md)指定的渠道报告。

Delta 采用 [MIT License](LICENSE)；第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，上游来源见 [upstream.lock.json](upstream.lock.json)。

## 内核状态

<!-- DELTA_ENGINE_STATUS_START -->
<!-- Automatically maintained by Action Worker. -->
<!-- AW_ENGINE_STATUS_V1 eyJzY2hlbWEiOjEsInNjYW5uZXIiOiJsaW5ndWlzdC1qcy0zLjAuNS12MSIsImRzaCI6eyJyZWYiOiJlbmdpbmUvZHNoIiwic2hhIjoiMDE1ZmU1YTg2MWYxOGFhYTBiODdjNmI2NjA3MTkxM2FlYWRmMWJlNCIsInRyZWUiOiI0MzJmMDljZTRiMWUyZGEyYzUxYTZlMWM1NjdiZjIwNDZkOTkyMDE4IiwidmVyc2lvbiI6IjAuNC4wLXJjLjEiLCJzb3VyY2UiOiJhMjdhZjhiMjcyNmVjY2ZjYmRiZmZjMWM3OWI1MTAwMjQ4YmI4MWJjIiwiaGFzUmVsZWFzZU5vdGVzIjp0cnVlLCJkYXRlIjoiMjAyNi0xMi0yN1QwMjo1MDozOVoiLCJwcmV2aW91cyI6IjQyMjM1ZjEyNjNhMmU3YmQyZTA3NjE3ZDI3ZjQ5OGRjYmI3N2EyNjEiLCJjb21taXRzIjoxMTI1LCJsYW5ndWFnZXMiOlt7Im5hbWUiOiJUeXBlU2NyaXB0IiwiYnl0ZXMiOjk3NTg0MzIyLCJjb2xvciI6IiMzMTc4YzYifSx7Im5hbWUiOiJDU1MiLCJieXRlcyI6MTQzOTgyMSwiY29sb3IiOiIjNjYzMzk5In0seyJuYW1lIjoiU3dpZnQiLCJieXRlcyI6MTE4OTQ5MSwiY29sb3IiOiIjRjA1MTM4In0seyJuYW1lIjoiUHl0aG9uIiwiYnl0ZXMiOjk3NTIxNywiY29sb3IiOiIjMzU3MkE1In0seyJuYW1lIjoiSmF2YVNjcmlwdCIsImJ5dGVzIjo3ODk5MDksImNvbG9yIjoiI2YxZTA1YSJ9LHsibmFtZSI6IkMjIiwiYnl0ZXMiOjY2OTQxOSwiY29sb3IiOiIjNzM1NWRkIn0seyJuYW1lIjoiQysrIiwiYnl0ZXMiOjUxNTA2MywiY29sb3IiOiIjZjM0YjdkIn0seyJuYW1lIjoiUG93ZXJTaGVsbCIsImJ5dGVzIjoyODAwNTMsImNvbG9yIjoiIzAxMjQ1NiJ9LHsibmFtZSI6Ik5TSVMiLCJieXRlcyI6NTIzNDQsImNvbG9yIjoiIzhiOTQ5ZSJ9LHsibmFtZSI6IlNoZWxsIiwiYnl0ZXMiOjM5Mjc2LCJjb2xvciI6IiM4OWUwNTEifSx7Im5hbWUiOiJDIiwiYnl0ZXMiOjM1MDgxLCJjb2xvciI6IiM1NTU1NTUifSx7Im5hbWUiOiJIVE1MIiwiYnl0ZXMiOjIzNDkxLCJjb2xvciI6IiNlMzRjMjYifSx7Im5hbWUiOiJBc3NlbWJseSIsImJ5dGVzIjoxOTcyMSwiY29sb3IiOiIjNkU0QzEzIn0seyJuYW1lIjoiTWV0YWwiLCJieXRlcyI6MTQyMywiY29sb3IiOiIjOGYxNGU5In0seyJuYW1lIjoiSExTTCIsImJ5dGVzIjoxMjc3LCJjb2xvciI6IiNhYWNlNjAifSx7Im5hbWUiOiJCYXRjaGZpbGUiLCJieXRlcyI6MTI2MiwiY29sb3IiOiIjQzFGMTJFIn0seyJuYW1lIjoiTWFrZWZpbGUiLCJieXRlcyI6MTE5OCwiY29sb3IiOiIjNDI3ODE5In1dfSwiZGFoIjp7InJlZiI6ImVuZ2luZS9kYWgiLCJzaGEiOiI5MDc5ZGUyYmY3NWMzY2JmYjU2OTE0YTFiODUyOTRmYWM4YTc3NDI4Iiwic291cmNlIjoiOTA3OWRlMmJmNzVjM2NiZmI1NjkxNGExYjg1Mjk0ZmFjOGE3NzQyOCIsInRyZWUiOiJkMjkzMzU4MzFlNjliNGE3ZDRlNGI5YjU1N2E4ZGU5MGQxYmI5NWU5IiwidmVyc2lvbiI6bnVsbCwiYmFzZWxpbmUiOiI5MDc5ZGUyYmY3NWMzY2JmYjU2OTE0YTFiODUyOTRmYWM4YTc3NDI4IiwicHVibGlzaGVkIjpmYWxzZSwicmVsZWFzZVRhZyI6bnVsbCwiZGF0ZSI6IjIwMjYtMTItMjVUMDg6MjE6MThaIiwicHJldmlvdXMiOm51bGwsImNvbW1pdHMiOm51bGwsImxhbmd1YWdlcyI6W3sibmFtZSI6IlJ1c3QiLCJieXRlcyI6Mzk0ODA4NywiY29sb3IiOiIjZGVhNTg0In0seyJuYW1lIjoiVHlwZVNjcmlwdCIsImJ5dGVzIjoxNDcxMzM3LCJjb2xvciI6IiMzMTc4YzYifSx7Im5hbWUiOiJQeXRob24iLCJieXRlcyI6NDE3MjUxLCJjb2xvciI6IiMzNTcyQTUifSx7Im5hbWUiOiJDU1MiLCJieXRlcyI6MTIxOTE1LCJjb2xvciI6IiM2NjMzOTkifSx7Im5hbWUiOiJQb3dlclNoZWxsIiwiYnl0ZXMiOjMyODYyLCJjb2xvciI6IiMwMTI0NTYifSx7Im5hbWUiOiJTaGVsbCIsImJ5dGVzIjoxMDg5MSwiY29sb3IiOiIjODllMDUxIn0seyJuYW1lIjoiSFRNTCIsImJ5dGVzIjo4MTMsImNvbG9yIjoiI2UzNGMyNiJ9LHsibmFtZSI6IkphdmFTY3JpcHQiLCJieXRlcyI6NTExLCJjb2xvciI6IiNmMWUwNWEifV19LCJsb2NrIjp7InZlcnNpb24iOiIwLjQuMC1yYy4xIiwic2hhIjoiYTI3YWY4YjI3MjZlY2NmY2JkYmZmYzFjNzliNTEwMDI0OGJiODFiYyJ9fQ== -->

<div align="center">
<img src="docs/assets/engine-status.svg" width="860" alt="DSH 镜像 0.4.0-rc.1，锁定 0.4.0-rc.1，同步日期 2026-12-27；DAH 未发布，未接入，基线日期 2026-12-25。两内核语言构成。">
</div>

锁定版本以 [engine/lock.json](engine/lock.json) 为准，不代表实际发行。DSH [版本说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1) · [提交](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) · [1125 个提交](https://github.com/deepseek-ai/deepseek-harness/compare/42235f1263a2e7bd2e07617d27f498dcbb77a261...a27af8b2726eccfcbdbffc1c79b5100248bb81bc)；DAH 未发布期间展示[固定研发基线](https://github.com/fongap-labs/delta/commit/9079de2bf75c3cbfb56914a1b85294fac8a77428)。语言占比按中央统计规则计算，低于 0.1% 合并为 Other。

<!-- DELTA_ENGINE_STATUS_END -->
