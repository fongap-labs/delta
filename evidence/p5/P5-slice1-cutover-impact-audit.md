# P5 切片 1：中央治理与分支切换影响面核查（§28，只读）

- Stage: P5 | Slice: Cutover Impact Audit | Mode: 只读核查（未执行任何切换或保护规则变更）
- 规范依据: §28、§29.3

## 实时远端状态（2026-12-25 复查）

| 项 | 实测 |
|---|---|
| delta 开放 PR | `[]`（0） |
| delta Release | `[]`（0） |
| delta Ruleset（5 active） | Protect Formal Tags / Legacy Branches / custom Branch / engine Branch / main Branch |
| delta 默认分支 | `custom` |
| delta 远端 SHA | custom / main / engine/dsh 完整 SHA 见 P0A 报告（可由 `git ls-remote --heads origin` 复测）；`engine/dah` 名称可用 |
| action-worker 远端 SHA | `main`（P0A 基线后未变，完整 SHA 见 P0A 报告） |

## 分支重命名影响面

| 影响项 | 实测位置 | 切换时动作 |
|---|---|---|
| 工作流分支过滤 | `.github/workflows/dsh-engine-mirror.yml:28` 硬编码 `github.ref == 'refs/heads/custom'` | P6 切换时迁移为新 `main` |
| 中央 Ruleset 目标 | `policies/rulesets.json` `governed_branches` 仅 main/custom（无 engine/dah、engine/dsh） | P5/P6 扩展引擎分支职责映射 |
| 状态上下文 | `policies/gate-contract.json` `branch_status_contexts['fongap-labs/delta']` 仅 main/custom | 扩展引擎分支上下文 |
| 自动升级目标 | `policies/dsh-upstream-validation.json` `target_branch: custom`；`harness_source` 与 `upstream.lock.json` 历史基线一致 | P5 独立 PR 区分历史基线与当前 Runtime 真源；切换后 target_branch → 新 main |
| GitHub Ruleset 条件 | Protect main Branch / Protect custom Branch 条件按分支名；engine/dah 当前无 Ruleset 条件 | 原 main 重命名后保护随迁并复核，engine/dah 不得被镜像覆盖或临时清理 |
| 跨仓工作流引用 | action-worker `.github/workflows` 使用 `fongap-labs/delta` 与策略声明式默认分支，无 `refs/heads/custom` 硬编码 | 无需逐条改工作流，验证策略解析即可 |

## 结论与授权边界

P5 影响面已核实并归档；未修改任何保护规则、分支名、中央策略或远端状态。P6 生产分支重命名与保护规则调整按 §29.3 进入 **WAITING_APPROVAL**，需明确人工授权后执行；Action Worker 独立 PR 仍在人工推进中。
