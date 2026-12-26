# Delta 产品架构重构与受控内核治理 — 交付状态（P0–P6）

- 顶层规范：《Delta 产品架构重构与受控内核治理开发指令 01 2026-12-25》（未修改）
- 当前主线：新 `main`（原 `custom` 正式重命名）；`engine/dah` 保留原 Native 完整历史；`engine/dsh` 纯净镜像未变
- 远端分支：`main`、`engine/dah`、`engine/dsh`、`legacy/delta-native-v0.1.0`（本任务临时施工分支已全部清理）
- 默认分支 `main`；5 个 active Ruleset；delta 与 action-worker 均 0 开放 PR
- 台账校验：`node scripts/delta-task-verify.mjs --validate` → `123 tasks verified`（exit 0）
- §30 最终复核：`dsh-engine-mirror-audit.mjs` PASS、`dsh-upgrade-status.mjs --assert-validation` PASS

## 已完成并有真实证据

| 阶段 | 关键成果 |
|---|---|
| P0A–P0D | 环境/双仓库/保护规则/UI 宿主基线、31 项台账乱码重建、R0 正式 npm Runtime 完整性锁定、性能与规模基线 |
| P1 | 施工分支、根包身份 `delta`、§24.1 外部 npm 制品插件九维度闭环、安全读隔离修复、Windows 便携版打包、无模型桌面/CLI/进程契约/W5 撤权验收 |
| P2 | 宿主解耦门禁（0 Electron 泄漏）、统一产品 API 305 项契约、delta-ui 响应式 93 项、三入口与统一插件 UI 366 项 |
| P3（§17/§26.4 清理） | §17.4 回放基线从根级 `snapshots/` 迁入 `tests/snapshots/`；按用户授权 B 删除 9 个零生产引用可选上游包及 6 个专属 e2e 夹具，保留 `engine/lock.json` 声明的 `connector/openapi`；同步刷新 pnpm 锁、tsconfig、生成器、冻结盘点（332 packages / 63 groups）、`upstream-surface`、`upstream-decisions`（9 REMOVE）、文档链接与模块图；`cleanup-readiness` 14 项 `removed`、`noise-audit` 0 未引用脚本/生产源码 |
| P4 | 防退化 6/6、直接双向权限交叉矩阵、办公 W1–W7 核心、PL1–PL10 证据映射、静态与动态性能对比 |
| P5–P6 | 分支切换影响面与中央治理 READINESS 审计；中央策略 PR #2920 全绿合并（单分支 stable+beta）；delta PR #527/#528/#529 对齐工作流、镜像脚本与台账证据；两次新 `main` 权威镜像同步 runs（NO_CHANGE 幂等）与镜像审计 PASS |

## 已合并 PR

- Action Worker：#2918（Runtime 单一真源）、#2920（中央分支映射与单分支双渠道适配，全量 CI pass）
- delta：#527（工作流与台账对齐新 main）、#528（镜像/升级验收脚本对齐）、#529（NO_CHANGE 配对与证据刷新）、#530（最终交付报告）、#531（§17.4 回放基线迁移与 P3 处置矩阵）、#533（P3 B 清理：删除 9 个零引用可选包并刷新全部基线，全部 MERGED）

## 关键治理事实

- 默认分支 `main`；5 个 active Ruleset：Protect main Branch、Protect engine/dah Branch（禁删/禁非快进）、Protect engine Branch、Protect Legacy Branches、Protect Formal Tags。
- 中央 `rulesets.json`：`default_branch=main`、governed_branches 仅 `main`、channels `[stable, beta]`、release_routes 仅 `main`；`dsh-upstream-validation.target_branch=main`；`dependency-versions.json` exceptions 全绑定 `main`（历史 PR #487 base `custom` 保留）。
- `engine/dsh` 保持快照镜像，镜像同步与正式 Runtime 升级独立；未触发正式发布。

## 未完成事项与风险（如实）

1. **清理专项五个根本问题（§16.2/§26.4）**：已完成零生产引用与已替换项删除（14 项 `removed`，`noise-audit` 0 未引用脚本/生产源码），但「源码重复（8,514 个本地文件中 4,120 与上游逐字节一致、3,816 为修改上游、578 为 Delta 自有）、依赖冗余（便携版打包本地上游源而非锁版本 npm tarball）、架构耦合（客户端 4,452 处 DSH 包导入 / 223 个包）、构建冗余（三形态共用完整 DSH 包族）、治理冗余」仍需按完整依赖闭包逐项处置；现阶段不建议继续强删剩余 332 个包。
2. **§36 完整工程收益对比与安装包体积归因**：当前便携版较历史基线大 352 MB / 9,838 文件，需同源码基线、同构建模式重打包归因。
3. **台账剩余待验与阻塞**：`task-handoff.json` 123 项中 66 passed、53 verification_pending、2 blocked（G26 Docker 及其他平台扩展、G74 P4.01 通用 Agent 能力提升专项）、2 deferred（G25 Tauri 2 迁移、G73 企业集成专项）；真实模型会话验收（无模型 API 凭据）、办公双入口门禁 2 blocked 仍未完成。
4. **环境 BLOCKED**：本机无 Docker（容器真实启动未验）、无真实移动设备（§27.12.1 移动浏览器实测未验）。
5. **如实 FAIL**：4 项外部 Git/pnpm 超时与 EPERM、7 项 Windows symlink 权限（对应能力由真实专项脚本通过）。
6. **Node 引擎补丁差异**：正式 npm 包 `engines.node >=26.13.1` vs 本地 `v26.13.0`（源码与便携版实测通过；正式发布前需确认运行时）。
7. **DEFERRED**：Tauri 2 迁移与 Electron 退出、delta-engine/DAH 实现、移动原生 App；未混入既有结果枚举 Schema。

## 回滚方案

见 `evidence/delivery/ROLLBACK-PLAN.md`：远端分支切换的回滚需按 §30.4 在人工授权下恢复 `main → custom`、`engine/dah → main` 与中央映射；当前未触发正式发布，历史 Tag/Release 与 `engine/dsh` 未改写。
