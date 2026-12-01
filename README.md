# Delta

Delta 是一款可本地运行、可扩展的智能体应用。它源于 DeepSeek Harness 的成熟实现，同时由 Delta 自己决定产品范围、数据位置和后续演进。

## 项目状态

当前工作分支为 `codex/delta-experience-refresh`，基于 Delta 远端 `dev`。Windows x64 便携候选 `Delta-dev-account-sidebar-20261201-r6` 已生成，8 个构建关卡、Office 运行时与文档转换、CLI 离线插件安装/卸载、Office Skills 加载、`App/Data/Other` 目录、版本信息、校验和及 `delta --help` 检查通过。定向 UI 与启动菜单测试分别通过 199 项和 28 项。中央 hygiene 预检为 8 项通过、19 项失败，不能据此认定仓库门禁通过。隔离数据目录后的桌面启动冒烟仍以 `0x80000003` (`STATUS_BREAKPOINT`) 退出；Windows 锁屏阻断了最终界面截图检查，因此该包尚未完成真实桌面验收，也不可视为已验收或可发布的发行版。打包时源码包含未提交改动，版本清单据此标记 `sourceDirty: true`。

首版计划保留智能体、模型、会话、工作区、文件与终端工具、工具权限、插件、MCP、Skills、CUA、浏览器操作、Forge 和 Worktree。排除 Harness 标为实验性的实现不等于删除相应产品能力；未完成 Delta 自有或其他非实验实现和验证前，不宣称这些能力可用。DeepSeek 官方账号登录是可选项，登录失败不阻断不依赖该账号的使用。

## 目标便携目录

```text
Delta/
├── App/       Delta 桌面应用、命令行和运行组件
├── Data/      Delta 的配置、会话、附件、日志和本地运行数据
└── Other/     版本、校验值及随包说明
```

这是发行布局。当前本地候选包已采用此结构；ZIP 中 `Data/` 为空，版本文件标记了源码提交及未提交改动状态。完整验收要求见 [首版开发计划](docs/delta/DELTA_V1_DEVELOPMENT_PLAN.md) 和 [架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md)。

## 语言

第一方界面语言由应用设置决定，首版支持简体中文和英文；系统语言默认值可被用户覆盖。会话回复语言独立跟随用户明确指定或当前自然语言表达。机器协议、工具 schema、系统指令和供 Agent 阅读的操作说明使用英文。切换界面语言不会改写历史会话内容。

## 来源、品牌与许可

首版源码基于 Harness 固定提交 `4b399c39a6d1479cd84ca591b4d7c88e24d38a96` 在仓库外完成裁剪和 Delta 适配。导入记录、能力清单、实验项边界和文件清单位于 [`docs/delta/`](docs/delta/README.md)。

Delta 自有品牌资源已复制到 `apps/desktop/resources/delta-brand/`，来源为 [Delta legacy v0.0.1](https://github.com/fongap-labs/delta/tree/legacy/delta-v0.0.1)；构建不读取旧版仓库路径。

仓库保留 Delta 的 [Apache License 2.0](LICENSE)。导入的 DeepSeek Harness 源码仍保留其 [MIT 许可文本](LICENSES/DEEPSEEK-HARNESS-MIT.txt)，第三方组件按各自许可执行；见 [第三方声明](THIRD_PARTY_NOTICES.md)。
