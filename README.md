# Delta

Delta 是本地优先、开放扩展、隐私受控的通用智能工作平台，支持多模型和多 Agent 协同。它在经许可导入的成熟 Agent 架构上构建，同时由 Delta 掌握产品范围、数据边界、权限策略和发行方向。

## 产品方向

长期目标包括 Windows、macOS、Linux 桌面应用和 Docker 部署。桌面与 Docker 共用 Web 前端、Agent 执行内核和业务逻辑；原生 Agent 继续作为执行基础，外部 Agent 按已验证的集成方式接入。模块责任及当前实现边界见 [架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)。

目标架构不代表当前平台已交付。当前发行合同仅覆盖 Windows x64 便携包；本仓库没有绑定当前开发基线 [PR #181 合并提交](https://github.com/fongap-labs/delta/commit/d953cbf36a739fea206b0d6565f18fe1135dfdf7) 的最终发行包和真实桌面验收证据。

## 便携目录

```text
Delta/
├── App/       应用和必要运行组件
├── Data/      Delta 管理的配置、会话、附件和本地数据
├── Other/     发行说明及必要支持资料
└── Delta.exe  桌面启动程序
```

这是发行合同。便携路径、目录权限、系统缓存和外部组件行为须以当前候选的实际验收为准；不静默复用上游产品的数据或凭据。

Windows x64 发行由清单声明的中央组装入口生成；归档中的 `Data/` 初始为空，运行时创建必要的数据目录，`App/Delta.cmd` 为命令行入口。

## 产品能力

产品范围包括 Agent、模型、会话、工作区、文件和终端工具、权限、插件、MCP、Skills、ACP、CUA、浏览器、Forge、Worktree、办公文档及本地自动化。能力实现状态和验收缺口见 [能力矩阵](docs/delta/DELTA_CAPABILITY_MATRIX.md)；源码存在不表示已验收。

第一方界面仅提供简体中文和英文，应用语言与会话回复语言独立。机器协议、工具 schema、代码标识符、工程诊断和 Agent 指令使用英文；知识、治理和面向人的维护文档默认使用简体中文。Agent 仍可理解、生成和处理其他自然语言。

## 隐私和兼容

默认本地优先，不默认云同步。禁止产品遥测、匿名追踪、会话附加上传、插件清单自动上传、自动诊断外传和 LiveShare 专属实现。用户配置或主动操作触发的模型、插件和服务请求按各自授权范围运行；代理设置不等于网络权限控制。完整边界见 [架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)。

Delta 使用 `delta` 作为标准命令。必要的 `dsh`、`@deepseek-ai/dsh-*`、Cordis、Manifest 及协议标识只为受控兼容保留，不代表独立产品发行，也不允许共享 Harness 用户数据或凭据。

## 文档

| 目的 | 入口 |
|---|---|
| 文档总览、分层与维护规则 | [docs/README.md](docs/README.md) |
| 使用、配置与插件开发 | [用户文档](docs/user/index.md) |
| 贡献、构建与测试 | [开发指南](docs/development.md)、[测试策略](docs/testing.md) |
| 架构、子系统与包契约 | [架构](docs/architecture.md)、[子系统](docs/subsystems/README.md) |
| Delta 产品范围、隐私与验收 | [docs/delta/](docs/delta/README.md) |
| 便携发行与升级 | [便携发行](docs/delta/portable/README.md) |

生成参考（配置、工具、持久化、模块图）和历史记录（事故复盘、持久化变更、升级记录）的分类见[文档地图](docs/README.md)。

## 来源与许可

首轮源码基于 [上游固定提交](https://github.com/deepseek-ai/deepseek-harness/commit/4b399c39a6d1479cd84ca591b4d7c88e24d38a96)，裁剪和 Delta 适配在仓库外完成。当前开发基线、历史首次导入事实和发行验收状态分开记录，见 [`docs/delta/`](docs/delta/README.md) 与 [`upstream.lock.json`](upstream.lock.json)。

Delta 保留 [Apache License 2.0](LICENSE)、导入源码所需的 [MIT 许可文本](THIRD_PARTY_NOTICES.md#imported-source-license)及适用的第三方许可；见 [第三方声明](THIRD_PARTY_NOTICES.md)。
