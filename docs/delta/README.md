# Delta 首版文档与导入证据

本目录存放 Delta 自有架构、首版范围和源码导入记录。组织级命名、提交、测试归属、CI、合并和发布规则仍由中央 Action Worker 治理；本目录不授予例外。

## 当前执行状态

- 当前工作分支：`codex/delta-experience-refresh`，基于 Delta 远端 `dev`，分支基线为 `9f00da04b18dc94e0ce626a8dafe3bb621718914`。
- 源码基线：Harness `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`；仓库外裁剪回放报告记录 334 个允许包、59 个 Harness 实验包排除，以及不应进入首版的其他包排除。
- 源码复制统计：12,807 个候选文件、约 102.6 MB；未复制未处理 Harness 全量快照、Git 元数据、忽略的本地依赖和环境文件。确切候选范围以本分支提交为准。
- 已导入 Delta 品牌资源、便携启动适配、语言适配、Worktree 与 Forge 自有模块，以及本目录中的治理资料。
- Windows x64 便携候选 `Delta-dev-account-sidebar-20261201-r7` 对应旧源码提交 `5e6903e94fd9ae9eb8c60fb27f5bcfb04b96ec8b`，不包含本轮改动。此前该候选的 8 个构建关卡、Office 运行时与文档往返转换、CLI 离线插件安装/卸载、Office Skills 加载均通过，`App/Data/Other` 目录、Delta 版本信息及校验和检查通过；当时的定向回归通过 320 项，Host/UI typecheck 通过 5 个关卡。本轮 UI 定向回归通过 319 项；Host typecheck 被未修改的 `electron-updater` 类型集成阻断（9 个 `AppUpdater`/`ElectronHttpExecutor` 类型错误），客户端关卡因此跳过，本轮尚未重新打包。
- 中央 hygiene 预检为 8 项通过、19 项失败；Node `26.13.0` 比仓库要求的 `26.13.1` 低一个补丁版本。隔离数据目录后的桌面启动冒烟仍以 `0x80000003` (`STATUS_BREAKPOINT`) 退出；Windows 锁屏遮挡界面，未取得有效桌面截图或 Electron 界面验收证据。
- 便携包构建和 CLI 检查不等同于真实桌面验收、中央门禁通过或发行授权；相关失败和未验证项须在 PR 审查中明确处理。

## 文档索引

- [架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md)：模块边界、来源治理、语言、数据和首版验收要求。
- [首版开发计划](DELTA_V1_DEVELOPMENT_PLAN.md)：按阶段实施及完成条件。
- [能力清单](DELTA_CAPABILITY_MATRIX.md)：首版保留能力和各项验证样例。
- [四项功能来源评估](DELTA_FEATURE_SOURCES.md)：CUA、浏览器、Forge、Worktree 的实现状态与缺口。
- [实验实现排除说明](DELTA_EXPERIMENTAL_EXCLUSIONS.md)：解释“排除上游实验实现，不删除产品能力”。
- [保留功能记录](DELTA_RETAINED_FEATURES.md)：对早期误写范围的纠正指引。
- [首次导入基线](DELTA_FIRST_IMPORT_BASELINE.md)：分析基线、裁剪依据和此前发现。
- [包清单](DELTA_PACKAGE_INVENTORY.json)：静态包盘点数据，不等于最终运行闭包或验收结论。
- [上游锁定文件](../../upstream.lock.json)：记录官方源 SHA、导入基线和尚未通过的验收项。

## 证据边界

回放报告、代码构建门禁、单项测试、真实桌面验收、中央 PR 门禁和发布包验收是不同证据。只有最终 Delta 提交的完整验收证据才能支撑“首版完成”结论。此分支源码推送不代表已合并 `main`，也不代表中央门禁已通过。
