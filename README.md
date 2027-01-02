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

### 从源码运行产品

按 `.node-version` 和根 `package.json` 安装锁定的 Node 与 pnpm 后执行：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir apps/desktop install --frozen-lockfile --ignore-scripts
pnpm run build:product-types
pnpm run build:ui
```

生成的 JavaScript 保留原运行路径，由 Git 忽略。源码开发可用 `pnpm --dir apps/desktop run desktop`（先运行桌面包的 `install:electron`），或用 `pnpm --silent --dir apps/desktop run headless` 启动 JSON Lines API。源码运行需要通过 `scripts/prepare-dsh-runtime.mjs` 准备锁定的 DSH，并设置 `DELTA_NODE_EXECUTABLE` 和 `DELTA_DSH_ENTRYPOINT`（准备目录中 `package/lib/bin.js` 的绝对路径）。在独立的开发数据目录运行时，使用 `DELTA_PORTABLE_ROOT` 指定该目录。

UI 与内核可分别构建、运行；Headless 仅构建内核，不需要 Electron。独立命令、便携目录和兼容边界见 [UI 与内核边界](docs/delta/UI_KERNEL_BOUNDARY.md)。

将 `DELTA_DSH_CANDIDATE_ROOT` 设为准备目录内的 `package` 绝对路径后，`pnpm test` 会先重新生成，再串行运行产品回归。Windows 便携包由仓库原有的发布构建入口准备，并由 Action Worker 组装和验收。

Action Worker 的 Linux CI 会运行 `node scripts/run-ci-product-acceptance.mjs --ci`：它按 `engine/lock.json` 下载并校验 DSH，运行确定性检查，再执行完整产品测试。CI 要求测试全部通过且没有跳过项；临时运行时在结束时清理。本地可追加 `--source /absolute/verified-install` 复用安装缓存，仍逐项校验锁定的完整安装树摘要；中央 CI 默认继续从 npm 冷准备。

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
<!-- AW_ENGINE_STATUS_V1 eyJzY2hlbWEiOjEsInNjYW5uZXIiOiJsaW5ndWlzdC1qcy0zLjAuNS12MSIsImRzaCI6eyJyZWYiOiJlbmdpbmUvZHNoIiwic2hhIjoiOGYwY2M2NTg5Y2I4ODM5NDQ1MzQwNjE2ZTRiMmNkOTZiMTAwMzA3NiIsInRyZWUiOiI4ZjYzZmU2YjI4MTI1NjA4MzNmMGFkYzZmYTgyNzA0ZmE3MjkzMjg4IiwidmVyc2lvbiI6bnVsbCwic291cmNlIjoiMzYxYzdjMDJmMWNkZmQ5YWZiNjMwNDJjYmJkZjdmOTA5ZDEyNzc1NCIsImhhc1JlbGVhc2VOb3RlcyI6ZmFsc2UsInVwc3RyZWFtUmVmIjoicmVmcy9oZWFkcy9tYXN0ZXIiLCJkYXRlIjoiMjAyNy0wMS0wMlQxMDozNTozMloiLCJwcmV2aW91cyI6IjI5ZWFjZWRlMGI2MGJlMWQ0OTQzZjUzYWI0MDg1NGQ1NWEyMDdmZmQiLCJjb21taXRzIjo3MDksImxhbmd1YWdlcyI6W3sibmFtZSI6IlR5cGVTY3JpcHQiLCJieXRlcyI6OTk3NDUzOTIsImNvbG9yIjoiIzMxNzhjNiJ9LHsibmFtZSI6IkNTUyIsImJ5dGVzIjoxNDcwNTUzLCJjb2xvciI6IiM2NjMzOTkifSx7Im5hbWUiOiJTd2lmdCIsImJ5dGVzIjoxMTg5NDkxLCJjb2xvciI6IiNGMDUxMzgifSx7Im5hbWUiOiJQeXRob24iLCJieXRlcyI6OTg0MzUzLCJjb2xvciI6IiMzNTcyQTUifSx7Im5hbWUiOiJKYXZhU2NyaXB0IiwiYnl0ZXMiOjgxMTE1NSwiY29sb3IiOiIjZjFlMDVhIn0seyJuYW1lIjoiQyMiLCJieXRlcyI6NjcyNDE3LCJjb2xvciI6IiM3MzU1ZGQifSx7Im5hbWUiOiJDKysiLCJieXRlcyI6NTE1MDYzLCJjb2xvciI6IiNmMzRiN2QifSx7Im5hbWUiOiJQb3dlclNoZWxsIiwiYnl0ZXMiOjI4MDA1MywiY29sb3IiOiIjMDEyNDU2In0seyJuYW1lIjoiTlNJUyIsImJ5dGVzIjo1MjM0NCwiY29sb3IiOiIjOGI5NDllIn0seyJuYW1lIjoiSFRNTCIsImJ5dGVzIjo0OTQxMywiY29sb3IiOiIjZTM0YzI2In0seyJuYW1lIjoiU2hlbGwiLCJieXRlcyI6MzkyNzYsImNvbG9yIjoiIzg5ZTA1MSJ9LHsibmFtZSI6IkFzc2VtYmx5IiwiYnl0ZXMiOjM1MzYwLCJjb2xvciI6IiM2RTRDMTMifSx7Im5hbWUiOiJDIiwiYnl0ZXMiOjM1MDgxLCJjb2xvciI6IiM1NTU1NTUifSx7Im5hbWUiOiJNZXRhbCIsImJ5dGVzIjoxNDIzLCJjb2xvciI6IiM4ZjE0ZTkifSx7Im5hbWUiOiJITFNMIiwiYnl0ZXMiOjEyNzcsImNvbG9yIjoiI2FhY2U2MCJ9LHsibmFtZSI6IkJhdGNoZmlsZSIsImJ5dGVzIjoxMjYyLCJjb2xvciI6IiNDMUYxMkUifSx7Im5hbWUiOiJNYWtlZmlsZSIsImJ5dGVzIjoxMTk4LCJjb2xvciI6IiM0Mjc4MTkifV19LCJkYWgiOnsicmVmIjoiZW5naW5lL2RhaCIsInNoYSI6IjkwNzlkZTJiZjc1YzNjYmZiNTY5MTRhMWI4NTI5NGZhYzhhNzc0MjgiLCJzb3VyY2UiOiI5MDc5ZGUyYmY3NWMzY2JmYjU2OTE0YTFiODUyOTRmYWM4YTc3NDI4IiwidHJlZSI6ImQyOTMzNTgzMWU2OWI0YTdkNGU0YjliNTU3YThkZTkwZDFiYjk1ZTkiLCJ2ZXJzaW9uIjpudWxsLCJiYXNlbGluZSI6IjkwNzlkZTJiZjc1YzNjYmZiNTY5MTRhMWI4NTI5NGZhYzhhNzc0MjgiLCJwdWJsaXNoZWQiOmZhbHNlLCJyZWxlYXNlVGFnIjpudWxsLCJkYXRlIjoiMjAyNi0xMi0yNVQwODoyMToxOFoiLCJwcmV2aW91cyI6bnVsbCwiY29tbWl0cyI6bnVsbCwibGFuZ3VhZ2VzIjpbeyJuYW1lIjoiUnVzdCIsImJ5dGVzIjozOTQ4MDg3LCJjb2xvciI6IiNkZWE1ODQifSx7Im5hbWUiOiJUeXBlU2NyaXB0IiwiYnl0ZXMiOjE0NzEzMzcsImNvbG9yIjoiIzMxNzhjNiJ9LHsibmFtZSI6IlB5dGhvbiIsImJ5dGVzIjo0MTcyNTEsImNvbG9yIjoiIzM1NzJBNSJ9LHsibmFtZSI6IkNTUyIsImJ5dGVzIjoxMjE5MTUsImNvbG9yIjoiIzY2MzM5OSJ9LHsibmFtZSI6IlBvd2VyU2hlbGwiLCJieXRlcyI6MzI4NjIsImNvbG9yIjoiIzAxMjQ1NiJ9LHsibmFtZSI6IlNoZWxsIiwiYnl0ZXMiOjEwODkxLCJjb2xvciI6IiM4OWUwNTEifSx7Im5hbWUiOiJIVE1MIiwiYnl0ZXMiOjgxMywiY29sb3IiOiIjZTM0YzI2In0seyJuYW1lIjoiSmF2YVNjcmlwdCIsImJ5dGVzIjo1MTEsImNvbG9yIjoiI2YxZTA1YSJ9XX0sImxvY2siOnsidmVyc2lvbiI6IjAuNC4wLXJjLjIiLCJzaGEiOiIyOWVhY2VkZTBiNjBiZTFkNDk0M2Y1M2FiNDA4NTRkNTVhMjA3ZmZkIn19 -->

<div align="center">
<img src="docs/assets/engine-status.svg" width="860" alt="DSH 镜像 master HEAD，锁定 0.4.0-rc.2，同步日期 2027-01-02；DAH 未发布，未接入，基线日期 2026-12-25。两内核语言构成。">
</div>

锁定版本以 [engine/lock.json](engine/lock.json) 为准，不代表实际发行。DSH [上游快照（master HEAD）](https://github.com/deepseek-ai/deepseek-harness/commit/361c7c02f1cdfd9afb63042cbbdf7f909d127754) · [709 个提交](https://github.com/deepseek-ai/deepseek-harness/compare/29eacede0b60be1d4943f53ab40854d55a207ffd...361c7c02f1cdfd9afb63042cbbdf7f909d127754)；DAH 未发布期间展示[固定研发基线](https://github.com/fongap-labs/delta/commit/9079de2bf75c3cbfb56914a1b85294fac8a77428)。语言占比按中央统计规则计算，低于 0.1% 合并为 Other。

<!-- DELTA_ENGINE_STATUS_END -->
