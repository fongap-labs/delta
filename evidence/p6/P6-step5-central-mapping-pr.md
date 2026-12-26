# P6 第 5 项：工作流与中央治理映射对齐

- Stage: P6 | Slice: Step 5 Workflow & Central Mapping | Mode: 经人工授权的受控远端 PR
- 规范依据: §29.2 第 12 步、§19.2、§28

## 切换后远端事实复核

| 项 | 实测 |
|---|---|
| delta 分支 | `engine/dah` = 原 Native main（完整历史）、`engine/dsh` 不变、`main` = 原 custom |
| delta 默认分支 | `main` |
| delta Ruleset | Protect main Branch 条件 `refs/heads/main` + `main validate-merge`；Protect engine Branch 条件 `refs/heads/engine/dsh`；已将过时 Protect custom Branch（29888312）通过 GitHub API PUT 更新为 **Protect engine/dah Branch**（条件 `refs/heads/engine/dah`，rules deletion + non_fast_forward，active） |
| delta 开放 PR | 0（本项创建前） |
| Action Worker PR #2918 | 已 MERGED（Runtime 单一真源，6/6 测试通过） |

## 本项创建的 PR

1. **delta PR #527**（`chore(cutover): align mirror workflow and ledger with new main`）：
   - `.github/workflows/dsh-engine-mirror.yml` 分支过滤 `refs/heads/custom` → `refs/heads/main`；
   - `task-handoff.json` `target_branch` → `main`；
   - 本地复验 `delta-task-verify --validate`：123 tasks verified。
   - 当前 `main PR Governance` / `main validate-merge` 为 FAILURE，根因为中央策略尚未切到 main（待 PR #2920 合并后重跑）。
2. **Action Worker PR #2920**（`chore(governance): align delta branch mapping with main cutover`，通过 GitHub API 原子提交，未写 aw 本地工作区）：
   - `policies/rulesets.json`：`default_branch` → `main`，移除 custom 受管与 release_routes 条目，新增 `engine/dah`（protected-history、无发布渠道）与 `engine/dsh`（upstream-mirror、无发布渠道）映射；
   - `policies/gate-contract.json`：移除 custom 状态上下文；
   - `policies/dsh-upstream-validation.json`：`target_branch` → `main`。

## 边界与后续

- 已通过 GitHub UI 正式重命名（§6.4），未用 push+delete 模拟，未重写原 Native 历史，未修改 `engine/dsh` 镜像策略，未触发正式发布。
- 待 PR #2920 CI 通过并合并后，复核 PR #527 门禁通过并合并，再执行 §30 切换后验证与清理。
