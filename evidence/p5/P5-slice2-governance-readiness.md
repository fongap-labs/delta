# P5 切片 2：中央治理剩余准备核查（§28，只读）

- Stage: P5 | Slice: Governance Readiness | Mode: 只读核查（未变更任何远端状态）
- 规范依据: §28、§17.2、§35.5

## 实时远端数据

| 项 | 实测 |
|---|---|
| Actions workflows | 18 个 |
| Code scanning alerts | 30 条（未逐项处置，记录为切换前风险，不宣称安全扫描全通过） |
| 语言统计（bytes） | TypeScript 60,562,663；CSS 1,065,511；JavaScript 978,554；PowerShell 282,414；C++ 155,456；Python 65,301；NSIS 59,942；Shell 26,747；C 23,948；C# 13,962；HTML 4,741；Batchfile 1,262；Makefile 1,198；Dockerfile 1,182 |
| 仓库固定 URL 引用 | `github.com/fongap-labs/delta` 出现于 10 个被跟踪文件（docs/delta/*、docs/user/guide/docker-web-deployment.md、scripts/acceptance/dsh-engine-mirror.spec.mjs、scripts/delta-task-lib.mjs 等），切换后需复核固定 URL/PR 基准分支影响 |
| 远端分支 / 分支清理 | 仅 `custom`、`engine/dsh`、`main` 三个远端分支；无临时施工分支在远端（本地 `refactor/custom-runtime` 未推送） |
| GitHub App installation | **无法读取（HTTP 401：A JSON web token could not be decoded）**：该接口需 GitHub App JWT，当前 PAT 权限不足；按规范明确标注无法读取，不得判定为不存在 |

## 治理判断

- C++/C/Python/NSIS/C# 等必要原生与打包组件保持存在，符合 §17.2/§35.5「不得为语言占比改变或删除必要原生组件」；本轮未做无收益语言迁移。
- 30 条 code scanning alerts 与 10 处固定仓库 URL 引用列入 P5 切换前风险清单；未逐条处置或改写历史引用，避免扩大范围。
- P6 生产分支重命名、Ruleset 目标调整与默认分支切换仍需明确人工授权（§29.3 WAITING_APPROVAL）。

## 边界

本切片仅补充只读核查，不改变 P5 切片 1 的影响面结论；P6/P7 未启动，不提前宣告完成。
