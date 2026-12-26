# C1 规则保全证据（按中央仓库规则治理；零丢失）

- 清理前远程 `main` 完整 Commit：`100a5ab63976fb1b13132cd6924b8e159f038791`
- 唯一顶层依据：《Delta 产品架构重构与受控内核治理开发指令 v3.0 Final（03：统一 UI 与宿主解耦版）》及《Delta 零继承清理与纯净基线重建开发指令 Final》
- 规则继承原则：仅清理历史源码实现；不修改、不放宽、不重置正式裁剪、安全、权限、隐私、装配与验收规则；不建立第二套权威规则；不保留指向已清空 Workspace 的失效清单。

## 1. 机器可读权威规则（单一真源）

| 路径 | 权威职责 | 来源 |
|---|---|---|
| `engine/lock.json` | 唯一人工引擎版本锁（`dsh-v0.3.0-rc.5` / `42235f1263a2e7bd2e07617d27f498dcbb77a261` / `tarball_integrity`） | 原位保留 |
| `engine/upstream-decisions.json` | 上游逐包 KEEP/DEFER/REJECT/REMOVE 裁剪决策（177 项，含隐私硬约束） | 由 `scripts/acceptance/upstream-decisions.json` 迁移 |
| `upstream.lock.json` | 首轮导入允许 334 包、排除 59 个实验包清单 | 原位保留 |
| `.github/release.manifest.json` | 正式产品交付形态、Stable/Beta 渠道与打包规则 | 原位保留 |
| `.github/security-scan.json`、`.github/test-pack.json`、`.github/execution-manifest.json`、`.github/dependency-repair.json` | 安全扫描、测试包、执行清单与依赖修复规则 | 原位保留 |
| `.github/workflows/*` | Action Worker 中央治理接入、镜像同步与上游验证工作流 | 原位保留 |
| `delta-baseline.json` | 清理前工程规模基线（供 §28 对比） | 原位保留 |

已删除 5 份指向已清空 Workspace 的旧清单快照（`closure.json`、`frozen-package-inventory.json`、`upstream-surface.json`、`reviewed-upstream-surface.json`、`product-package-policy.json`）与 3 个读取已删源码路径的旧验收脚本，避免保留失效依赖引用；正式裁剪权威规则未丢失。

本次又移除旧工作区生成的 `DELTA_DSH_DEPENDENCY_AUDIT.json`、`DELTA_PACKAGE_INVENTORY.json` 和 `DELTA_NATIVE_PLUGIN_MATRIX.json`。它们绑定清理前源码树，只是历史依赖/插件证据，不是逐包裁剪决策源。原审计中的永久排除边界已保留在 `DELTA_EXPERIMENTAL_EXCLUSIONS.md`；后续候选必须从锁定的精确 DSH 源码重新生成依赖闭包和插件验收证据。

## 2. 文档化正式规则、能力契约与身份资产

- `docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md`、`DELTA_CAPABILITY_MATRIX.md`、`DELTA_RETAINED_FEATURES.md`、`DELTA_FEATURE_SOURCES.md`、`DELTA_EXPERIMENTAL_EXCLUSIONS.md`、`DELTA_AUTONOMY_AUDIT.md`、`DELTA_V1_DEVELOPMENT_PLAN.md`、`docs/delta/README.md`、`docs/delta/portable/README.md`、`docs/delta/portable/UPGRADE.md`
- `docs/defensive-patterns/package-surface.md`（安全防退化规则）
- `SECURITY.md`（安全与隐私规则）、`README.md`、`docs/delta/DELTA_BRANDING.md`（品牌与产品身份）
- `AGENTS.md`、`AGENT_CONTEXT.md`、`CLAUDE.md`（仓库与施工规则，后者为中央 `delta-docs-bootstrap` 必需）
- `LICENSE`、`THIRD_PARTY_NOTICES.md`（许可证及版权记录）
- `task-handoff.json`（权威任务台账，123 项，不降低验收标准；后续按 §22 映射为 C0–C9 切片）
- `evidence/**`（P0–P6 全部历史验收证据）、`tests/snapshots/...`（§17.4 DeepSeek 消息降级回放基线）

## 3. 规则完整性验证

- 裁剪决策 177 项完整保留（`engine/upstream-decisions.json`）。
- 实验包排除 59 项完整保留（`upstream.lock.json`）。
- 唯一引擎版本锁与完整性摘要未改（`engine/lock.json`）。
- 既有正式发布制品与恢复能力由远端 Tag/Release 与 `engine/dsh`、`engine/dah` 分支完整保留，未改写。
- C1 退出条件：**规则完整性验证通过**。

## 4. 施工警示（中央规范优先；以下仅记录本仓库零继承施工约束）

1. **禁止从 Git 历史、`engine/dsh` 或任何备份恢复历史产品源码**：包括 DSH 原始/派生源码、旧 Workspace、旧插件、旧 Adapter、旧 Patch、旧 Vendor/Native、旧 UI 与旧入口。历史代码仅供参考，按需提取必须经过明确需求与验证，禁止整体恢复。
2. **禁止建立第二个权威真源**：引擎版本锁只认 `engine/lock.json`，裁剪规则与本清单，任务交接单唯一为 `task-handoff.json`（不得改名或另建第二份台账）。
3. **禁止放宽裁剪、安全、隐私与正式验收标准**，不得绕过中央治理或分支保护，不得未经授权启用 R3，不得发布未通过正式验收的制品。
4. **重建顺序**：先读本清单、`task-handoff.json` 与冻结规范 → 装配未修改的官方 DSH Runtime（`engine/lock.json`）→ 验证纯净基线 → 按既有裁剪规则装配 → 再建 Delta 自主模块与产品入口。
5. **PUSH 需用户明确通知**；本地单根提交未推送前，不得擅自推送或开 PR。

## 5. 清理后基线调整（2026-12-26）

- `AGENT_CONTEXT.md` 的有效约定已合并到 `AGENTS.md`；`CLAUDE.md` 与 README 仓库约定链接同步更新后移除该文件。
- `delta-baseline.json` 的旧产品与运行时测量已清空，基线锚定到零继承清理后的 `main`；新指标尚未测量。
- `tests/snapshots/session/deepseek-messages-degraded-replay/session.v2.jsonl` 保留路径但清空记录，等待新基线数据。
- `LICENSE` 的版权声明更正为 Fongap Labs；`upstream.lock.json` 保持原样，历史导入与实验排除职责不变。
- 删除三份绑定已清空旧工作区的依赖/包/插件盘点快照；逐包裁剪决策 `engine/upstream-decisions.json`、引擎版本锁 `engine/lock.json` 和首轮来源记录 `upstream.lock.json` 均保留。
- 本次不改写 Git 历史；旧内容仍可从既有提交中访问。
