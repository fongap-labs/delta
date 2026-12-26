# P6 生产分支切换：授权、前置核查与人工执行步骤

- Stage: P6 | Slice: Production Branch Cutover | Mode: 已获授权，受正式重命名机制限制暂停等待人工网页登录/操作
- 规范依据: §6.4、§28、§29.2、§29.3

## 授权与前置核查（真实输出）

- 用户已明确授权：原 `main` → `engine/dah`、原 `custom` → `main`、默认分支与 Ruleset 调整；不触发正式发布、不修改 `engine/dsh` 镜像策略。
- Action Worker PR #2918（`chore(governance): separate delta import history baseline from runtime pin`）**已 MERGED**（2026-12-25T13:04:13Z）：`harness_source` 显式标为不可变首次导入历史基线，preflight 与 Windows CI 改从 delta `engine/lock.json.engine.commit` 读取当前 Runtime 权威，6/6 测试通过、preflight 通过、无新增失败；**不含 P5 分支切换映射**。
- delta 远端切换前基线：仅 `custom`、`main`、`engine/dsh` 三个分支；0 开放 PR；5 个 active Ruleset（Protect Formal Tags / Legacy Branches / custom Branch / engine Branch / main Branch）；无分支漂移。

## 阻塞根因（不得绕过）

1. GitHub REST API 与 GraphQL 均不提供正式分支重命名端点；通过 `git push` 新 ref + 删除旧 ref 模拟属于 §6.4 明确禁止的「删除并重建分支替代正式重命名机制」。
2. OpenCode 内置浏览器打开 `github.com/fongap-labs/delta/branches` 显示 `Sign in`（未认证），Branch 菜单仅含 Compare / Activity / View rules，无 Rename branch 项；无法由本代理执行 GitHub UI 正式重命名。
3. 受保护分支（`main` 与 `custom` 均有 active Ruleset）在 UI 重命名时可能需要先临时禁用对应 Ruleset 并在重命名后恢复条件，属高风险远端操作。

## 人工执行步骤（§29.2 顺序）

1. 在 GitHub 网页以具备 admin 权限的账户登录（fongap），打开 `https://github.com/fongap-labs/delta/branches`。
2. 若 Rename branch 被保护规则阻止：临时禁用 Protect main Branch（Ruleset 29888310）与 Protect custom Branch（29888312）。
3. `main` 行 Branch menu → Rename branch → 输入 `engine/dah`；确认后验证 `engine/dah` 保留原 Native 完整历史（SHA 与重命名前 `main` 相同）。
4. `custom` 行 Branch menu → Rename branch → 输入 `main`（GitHub 自动将默认分支更新为新 `main` 并重定向相关引用）；验证默认分支与 Ruleset 条件。
5. 将 Protect main Branch 条件指向新 `main` 并启用，为 `engine/dah` 建立历史保护（禁删/禁非快进），删除或迁走过时的 Protect custom Branch 条件；确认 `engine/dsh` 的 Protect engine Branch 不受影响。
6. 更新 `.github/workflows/dsh-engine-mirror.yml:28` 的 `refs/heads/custom` → `refs/heads/main`，并同步 Action Worker 策略映射（`rulesets.json`、`gate-contract.json`、`dsh-upstream-validation.json`）为独立 PR；不触发正式发布。
7. 完成后通知本代理执行 §30 切换后验证与证据归档（含默认分支、SHA 映射、保护规则、自动升级/镜像同步目标与冒烟）。

## 边界

未执行任何分支重命名、保护规则变更或远端写入；`engine/dsh` 镜像策略不变，用户已说明 Docker/移动设备与其他项暂不动。
