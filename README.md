<div align="center">

<img src="apps/desktop/resources/delta-brand/delta-logo-256x256.png" width="112" alt="Delta 标志">

# Delta

本地优先、开放扩展、隐私受控的通用 AI 工作平台。

办公 · 研究 · 创作 · 编程 · 自驱

<!-- README badges: generated centrally at fongap-labs/action-worker/governance/readme-badges. Do not edit colors locally. -->
[![CI](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffongap-labs%2Faction-worker%2Faw-state%2Fbadges%2Fv1%2Fdelta%2Fcustom%2Fnotify-action-worker.yml.json)](https://github.com/fongap-labs/delta/actions/workflows/notify-action-worker.yml) [![License](https://img.shields.io/badge/License-MIT-005A9C?style=flat-square&labelColor=15171B)](LICENSE) [![Platform](https://img.shields.io/badge/Platform-Windows-2458CC?style=flat-square&labelColor=15171B)](#快速开始)

[产品能力](#产品能力) · [快速开始](#快速开始) · [系统架构](#系统架构) · [文档导航](#文档导航) · [安全策略](SECURITY.md)

</div>

## 项目定位

Delta 是运行在本机的通用智能工作平台（Agent），覆盖办公、研究、创作、编程、自驱五大产品能力，支持多模型和多 Agent 协同。它基于经许可导入的成熟 Agent 架构构建，同时由 Delta 掌握产品范围、数据边界、权限策略和发行方向；当前桌面实现为 Electron + React/TypeScript Web 前端 + TypeScript/Cordis 执行内核，目标架构为 Tauri 2 + Rust 系统底座，后者尚未交付。

| 职责 | 原则 |
|---|---|
| 产品范围 | 办公、研究、创作、编程、自驱共用同一 Agent 执行内核、权限控制与成果验证流程；能力状态以[能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md)为准，源码存在不等于已验收 |
| 数据边界 | 本地优先，不默认云同步；永久禁止产品遥测、行为追踪、会话/插件清单/诊断自动外传；联网仅由用户配置或操作触发，并遵循最小数据原则 |
| 运行时权威 | Host 与 Agent 执行内核统一负责启动关闭、插件装配、工具权限、持久化与验证，不建立第二套生产 Runtime；Electron 是当前桌面实现，Tauri 2 + Rust 属于目标路线 |
| 平台与发行 | 当前发行合同仅覆盖 Windows x64 便携包 `Delta-win-x64.zip`（根目录 `App/`、`Data/`、`Other/`）；Docker、macOS、Linux 与 Tauri 迁移不代表已交付 |
| 扩展与兼容 | 扩展经公开接口与 Cordis 插件合同接入；`delta` 是标准命令，`dsh`、`@deepseek-ai/dsh-*`、Cordis 等仅为受控兼容标识，不共享 Harness 数据或凭据 |

本 README 属于 `custom` 分支线路：它与 `main` 分支没有共同祖先，是两条独立历史。`custom` 保留早期 monorepo 布局（`apps/`、`packages/`、`vendor/`、`native/` 等），当前桌面实现为 Electron。两边的目录、文档链接和发行状态互不代表对方，请以所在分支的文档为准。

第一方界面仅提供简体中文和英文，应用界面语言与会话回复语言相互独立；协议标识、工具 schema 和 Agent 指令使用英文，面向人的维护文档使用简体中文。产品定位、隐私与兼容的权威规则见[架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)，品牌与兼容标识见[品牌与身份治理](docs/delta/DELTA_BRANDING.md)。

## 产品能力

| 能力 | 产品方向 |
|---|---|
| 办公 · Office | 文档处理、表格分析与办公成果交付 |
| 研究 · Research | 信息检索、证据核查、资料整理与研究分析 |
| 创作 · Create | 内容撰写、编辑与创意表达 |
| 编程 · Code | 软件开发、调试、测试与项目维护 |
| 自驱 · Autonomy | 目标驱动的任务规划、定时与后台执行、状态恢复及受控自动化 |

自驱贯穿其他四项能力，在用户授权与风险约束下推进任务。多模型、多 Agent、浏览器与计算机操作、MCP、Skills 和插件是共享支撑能力，而非独立产品分类。

以上为产品能力定位，不代表全部功能已实现或验收。实际支持范围、权限要求与发行状态以[能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md)为准。

## 系统架构

```mermaid
flowchart LR
    User["用户 / 任务"] --> UI["Web 前端<br/>React / TypeScript"]
    User --> Desk["Electron 桌面壳<br/>当前桌面实现"]
    UI --> Host
    Desk --> Host
    subgraph Trust["本机信任与数据边界"]
        Host["Host 与 Agent 执行内核<br/>TypeScript / Cordis 插件树"]
        Data["本地数据<br/>~/.delta · DELTA_HOME · 便携版 Data/"]
    end
    Host --> Cap["能力<br/>内置工具 · MCP · Skills · 插件 · 受控外部 Agent"]
    Cap --> Local["本机资源<br/>文件 · 终端 · 浏览器 · 桌面输入"]
    Cap --> External["外部服务<br/>模型 API · 插件源 · Connector（按授权）"]
    Host --> Data
```

Web 前端、桌面壳与 Docker 部署共用同一套前端、Agent 执行内核和业务逻辑；Electron 是当前桌面实现，在 Tauri 2 + Rust 替代方案完成真实运行、数据迁移与发行验收前不会移除。本地数据根默认为 `~/.delta`（`DELTA_HOME` 优先），便携发行指向同级 `Data/`；密钥不得进入日志、诊断或同步数据。详细说明见[架构](docs/architecture.md)、[子系统](docs/subsystems/README.md)与[架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)。

## 快速开始

### 开始使用

便携包内置运行组件，无需预装 Node.js、pnpm 或开发工具。

1. 从 [Delta 发布页面](https://github.com/fongap-labs/delta/releases) 获取 Windows x64 便携发行包 `Delta-win-x64.zip`；当前发行合同仅覆盖该平台，是否已有通过验收的发行以发布页与[能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md)为准。
2. 将 ZIP 完整解压到可写目录，保持 `App/`、`Data/`、`Other/` 与根目录 `Delta.exe` 同级，不要只复制单个子目录。
3. 双击根目录 `Delta.exe` 启动桌面应用（它准备 `Data/` 并启动 `App/Delta.exe`）；命令行入口是在 `App` 目录运行 `Delta.cmd --help`。
4. 首次启动需要可写的 `Data/`。按[模型配置](docs/user/guide/providers.md)在界面中添加模型提供方与自有 API Key；DeepSeek 官方账号登录是可选能力，不是所有功能的前提。

`Data/` 包含 `UserData`、`Session`、`Logs`、`Temp` 和 `Home`，可能保存配置、凭据与会话内容，请勿上传到公共平台。移动应用前请退出 Delta 及相关进程，并保持三个目录的相对布局。升级、备份与回退见[升级与数据保护](docs/delta/portable/UPGRADE.md)，完整使用边界见[便携版说明](docs/delta/portable/README.md)。

### 本地开发

| 工具 | 版本来源 |
|---|---|
| Node.js | 开发/构建工具链由 Action Worker 中央 `policies/dependency-versions.json` 的 `tool:node` 制定；仓库 `.node-version` 与 `package.json#engines.node` 派生为 `24.24.0`。DSH 上游包兼容范围保持 `^24.22.3 \|\| >=26.13.1`，便携产品运行时 Node 另锁于 `scripts/primary-runtime/lock.json`（`24.22.3`） |
| pnpm | 开发/构建工具链由中央 `tool:pnpm` 制定（`11.29.1`）；`package.json#packageManager` 与打包载荷的 `pnpm` 依赖保持一致，通过 Corepack 启用 |
| Git | 2.26 或更高版本 |

```sh
corepack enable
pnpm install
pnpm run typecheck
```

`pnpm run typecheck` 成功退出表示搭建完成。之后可用 `pnpm run dev:web` 或 `pnpm run dev:desktop` 启动开发模式（两者会先构建产物）。更多说明见[开发指南](docs/development.md)与[测试策略](docs/testing.md)。

## 目录结构

| 路径 | 用途 |
|---|---|
| `apps/` | 应用：`desktop`、`desktop-host`、`web`、`cli` |
| `packages/` | Agent 内核、会话、模型、客户端 UI、Host/API、沙箱、工具与扩展等共享包 |
| `native/` | 原生系统包（`native/system`：Landlock、flock 等预编译系统原语） |
| `vendor/` | 受控纳入的 vendored 基础依赖（含 Cordis 等） |
| `docker/` | 容器部署入口与启动脚本（配合根目录 `Dockerfile`、`compose.yaml`） |
| `docs/` | 文档地图、用户指南、架构与子系统、Delta 治理与验收文档 |
| `scripts/` | 构建、发布、文档与仓库门禁脚本 |
| `patches/` | pnpm 第三方包补丁 |
| `tests/snapshots/` | DeepSeek 消息降级回放基线及录制会话快照测试夹具 |
| `.github/` | 中央 CI 分发、Action Worker 通知工作流及仓库协作模板 |

## 文档导航

| 分类 | 入口 |
|---|---|
| 规则与治理 | [仓库约定](AGENT_CONTEXT.md)、[文档地图](docs/README.md)、[架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)、[能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md) |
| 使用与配置 | [用户文档](docs/user/index.md)、[使用 Web UI](docs/user/guide/index.md)、[模型配置](docs/user/guide/providers.md)、[便携版说明](docs/delta/portable/README.md) |
| 架构与开发 | [架构](docs/architecture.md)、[子系统](docs/subsystems/README.md)、[开发指南](docs/development.md)、[测试策略](docs/testing.md) |
| 扩展与规范 | [插件开发](docs/user/develop/basic/index.md)、[Cookbook](docs/cookbook/README.md)、[核心准则](docs/core-guidelines/README.md)、[防御性模式](docs/defensive-patterns/README.md) |
| 记录与许可 | [Delta 文档与验收证据](docs/delta/README.md)、[品牌与身份治理](docs/delta/DELTA_BRANDING.md)、[升级与数据保护](docs/delta/portable/UPGRADE.md)、[更新日志](CHANGELOG.md) |

完整列表见 [`docs/`](docs/README.md)。

## 贡献与安全

- 开发与提交规则见[开发指南](docs/development.md)、[测试策略](docs/testing.md)与[仓库约定](AGENT_CONTEXT.md)；分支、提交标题与 PR 门禁遵循中央 [Action Worker 共用治理](https://github.com/fongap-labs/action-worker/blob/main/docs/01_SHARED_GOVERNANCE.md)，变更记入 [CHANGELOG.md](CHANGELOG.md) 的 `[Unreleased]`。
- 请勿在公开 Issue 或 PR 中披露漏洞细节、凭据或密钥，使用 [SECURITY.md](SECURITY.md) 的 GitHub 私密漏洞报告渠道。
- Delta 采用 [MIT License](LICENSE)；导入源码及第三方组件许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#imported-source-license)；首轮源码来源与锁定基线见 [`upstream.lock.json`](upstream.lock.json)；商标、命名与再发行品牌规则见[品牌与身份治理](docs/delta/DELTA_BRANDING.md)。

## 仓库语言构成

<!-- BEGIN GENERATED readme-language-stats -->
<div align="center">
<img src="docs/assets/language-composition.svg" width="480" alt="仓库语言构成">
</div>
<!-- END GENERATED readme-language-stats -->
