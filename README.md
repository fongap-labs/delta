<div align="center">

<img src="resources/brand/delta-logo-256x256.png" width="112" alt="Delta 标志">

# Delta

本地优先的个人 AI 工作助手，帮助完成日常办公、研究分析、内容创作与 Coding，并使用同一套 Runtime、安全控制和成果验证流程。

<img src="resources/brand/dah-logo-32x32.png" width="24" alt="DAH 标识"> DAH · Delta Agent Harness（自研内核）

<!-- README badges: generated centrally at fongap-labs/action-worker/governance/readme-badges. Do not edit colors locally. -->
[![CI](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffongap-labs%2Faction-worker%2Faw-state%2Fbadges%2Fv1%2Fdelta%2Fmain%2Fnotify-action-worker.yml.json)](https://github.com/fongap-labs/delta/actions/workflows/notify-action-worker.yml) [![License](https://img.shields.io/badge/License-Apache%202.0-005A9C?style=flat-square&labelColor=15171B)](LICENSE) [![Platform](https://img.shields.io/badge/Platform-Windows-2458CC?style=flat-square&labelColor=15171B)](#快速开始)

[快速开始](#快速开始) · [系统架构](#系统架构) · [文档导航](#文档导航) · [安全策略](SECURITY.md)

</div>

## 项目定位

Delta 是运行在本机的 AI 工作助手（Agent），帮助你完成日常办公、研究分析、内容创作与 Coding，并在关键步骤请求确认。体验层使用 TypeScript，运行与审批由 Rust 负责；扩展只通过公开合同接入。目标架构不代表当前平台已交付：当前发行合同仅覆盖 Windows x64 便携包。

| 职责 | 原则 |
|---|---|
| 产品范围 | 日常办公、研究分析、内容创作与 Coding 共用同一 Runtime、安全控制与成果验证流程 |
| 数据边界 | 本地优先，默认不外发；首次选择出站级别前不向模型发送请求，高风险动作先审批 |
| 运行时权威 | TypeScript 体验层 → 能力接口 → Rust 运行时；权限检查与持久化只在运行时，不建立第二套权威 |
| 平台与发行 | 当前发行合同为 Windows x64 便携包；其他平台的目标不等于已交付 |
| 扩展边界 | 扩展只依赖公开合同，核心不依赖任何具体扩展 |

## 系统架构

```mermaid
flowchart LR
    User["用户 / 任务"] --> UI["体验层 Experience<br/>TypeScript / React"]
    UI --> RT
    subgraph Trust["信任边界：运行时掌握权限、审批与持久化"]
        RT["运行时 Runtime<br/>Rust"]
    end
    RT --> Cap["能力 Capability<br/>原生工具 · Worker · MCP · Connector"]
    Cap --> Local["本机资源<br/>文件、终端、浏览器、桌面输入"]
    Cap --> Ext["外部服务<br/>仅在授权的出站级别内"]
```

运行时对工作状态、审批和验证拥有权威；能力来源可以是原生工具、受控 Worker、MCP 或 Connector。详细说明见[核心架构](docs/architecture/core-architecture.md)与[目标架构](docs/architecture/target-architecture.md)。

## 快速开始

### 开始使用

便携包已内置运行环境，无需预装 Node.js、Rust 或 uv；仅需 WebView2 运行时与 Visual C++ Redistributable（绝大多数 Windows 已具备，缺失时分别安装 [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) 与 [VC++ Redistributable](https://aka.ms/vs/17/release/vc_redist.x64.exe)）。

1. 从 [Delta 发布页面](https://github.com/fongap-labs/delta/releases/latest) 下载最新的 `delta-windows-x64-portable.zip`。
2. 解压并双击 `delta.exe` 启动。
3. 首次启动选择出站级别：开放、已批准端点、仅私有或每次询问。选择之前不会向任何模型发送请求；建议首次使用「仅私有」。
4. 在「设置 → 端点管理」中添加端点（OpenAI、Anthropic、Ollama 等），填写 URL 与 API Key，保存并重启。

出站级别与端点授权的完整规则见 [ADR 0061](docs/architecture/adr/0061-egress-level-outbound-tools.md)。

### 本地开发

| 工具 | 版本来源 |
|---|---|
| Python | `.python-version` |
| Node.js | `.nvmrc` |
| Rust | `rust-toolchain.toml` |
| uv | 必须精确为 `0.12.3` |
| Tauri 系统依赖 | [Tauri 前置条件](https://tauri.app/start/prerequisites/) |

```sh
uv sync --locked --extra dev
cd apps/desktop
npm install
npm run tauri dev
```

更多说明见[贡献指南](CONTRIBUTING.md)。

## 目录结构

| 路径 | 用途 |
|---|---|
| `apps/` | 桌面应用（Tauri + TypeScript 体验层） |
| `crates/` | Rust 运行时与 SDK |
| `core/` | Python 核心工具（PDF、路径等） |
| `integrations/` | 能力、连接器、受管组件、工具与 Web 集成 |
| `packages/` | 共享 Python 包（i18n、凭据存储、Office Worker、运行时等） |
| `contracts/`、`schemas/`、`delta_extension_api/` | 跨进程合同、JSON Schema 与扩展接口 |
| `packaging/`、`resources/`、`runtime/`、`scripts/` | 打包、品牌资源、运行时包与维护脚本 |
| `docs/` | 产品蓝图、架构、治理与运维文档 |
| `.github/` | 中央 CI 桥接、发布清单与工作流 |

## 文档导航

| 分类 | 入口 |
|---|---|
| 规则与治理 | [治理索引](docs/governance/README.md)、[仓库边界](docs/governance/REPOSITORY_BOUNDARY.md) |
| 接入与运维 | [运维文档](docs/operations/)、[发布策略](docs/governance/RELEASE_POLICY.md) |
| 架构与开发 | [产品蓝图](docs/DELTA_BLUEPRINT.md)、[核心架构](docs/architecture/core-architecture.md)、[ADR 索引](docs/architecture/adr/README.md) |
| 协作与变更 | [贡献指南](CONTRIBUTING.md)、[更新日志](CHANGELOG.md) |

完整列表见 [`docs/README.md`](docs/README.md)。

## 贡献与安全

- 完整规则见 [CONTRIBUTING.md](CONTRIBUTING.md)：提交标题仅用 `feat`、`fix`、`chore`，PR 经中央门禁合并；用户可见的功能和缺陷修复写入 `CHANGELOG.md` 的 `[Unreleased]`。
- 请勿在公开 Issue 中披露漏洞，使用 [SECURITY.md](SECURITY.md) 的私密报告渠道。
- Foundation 源码采用 [Apache License 2.0](LICENSE)；第三方组件保留各自许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；商标与再发行命名见[品牌治理](docs/governance/baseline/TRADEMARK_BRAND_GOVERNANCE.md)。

## 仓库语言构成

<!-- BEGIN GENERATED readme-language-stats -->
<div align="center">
<img src="docs/assets/language-composition.svg" width="480" alt="仓库语言构成">
</div>
<!-- END GENERATED readme-language-stats -->
