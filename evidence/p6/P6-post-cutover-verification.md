# P6 切换后验证（§30.1）

- Stage: P6 | Slice: Post-cutover Verification | Mode: 远端只读复核 + 本地同步
- 规范依据: §29.2、§30.1

## 远端最终状态（真实输出）

| 项 | 实测 |
|---|---|
| delta 分支 | `main`（原 custom + PR #527 合并）、`engine/dah`（原 main，完整 Native 历史 SHA 不变）、`engine/dsh`（快照镜像 SHA 不变） |
| delta 默认分支 | `main` |
| delta Ruleset（5 active） | Protect main Branch、Protect engine/dah Branch（deletion + non_fast_forward）、Protect engine Branch、Protect Legacy Branches、Protect Formal Tags |
| delta 开放 PR | 0 |
| action-worker 开放 PR | 0 |
| Action Worker 中央策略（PR #2920 已合并） | `rulesets.json` default_branch `main`、governed_branches 仅 `main`、channels `[stable, beta]`、release_routes 仅 `main`；`gate-contract.json` 仅 `main`；`dsh-upstream-validation.json` target_branch `main`；`dependency-versions.json` exceptions 全为 `main`（custom 独有线例外随分支重命名迁入） |

完整 SHA 由 `git ls-remote --heads origin` 与 `gh repo view` 实时复测；散文不硬编码 commit hash（仓库引用规范）。

## 已合并 PR 与 CI

- **delta PR #527**（工作流与任务台账 target_branch 对齐新 main）：必需检查 `main PR Governance`、`main CI Evidence`、`main validate-merge` 全部 pass，MERGED。
- **Action Worker PR #2920**（中央映射与单分支双渠道适配）：全量检查 pass（Change governance、Contract tests、Security checks、Static analysis、native packaging 全平台、Real private sandbox integration、validate-merge），MERGED。

## 历史保护与镜像独立

- `engine/dah` 保留原 Native 完整历史（SHA 与切换前 main 一致），由 Protect engine/dah Branch 禁删/禁非快进保护，未纳入镜像同步或临时分支清理。
- `engine/dsh` SHA 不变，Protect engine Branch 保护不变，镜像同步与正式 Runtime 升级相互独立。
- 未触发正式发布，未重写历史 Tag/Release。

## 切换后发现的回归与处置

PR #527 合并后，镜像验收脚本仍硬编码 `custom` 为产品主线，导致 G105/G107/G108 部分证据失效；已在 `fix/p6-mirror-branch-refs` 分支同步 6 个验收脚本/清单的分支常量与断言（不降低镜像纯净性与权限门禁），验证通过后按 PR 合并并刷新证据。
