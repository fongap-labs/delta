# C4 既有裁剪规则完整性核验

- 依据：《Delta 零继承清理与纯净基线重建开发指令 Final》§4、§9；中央 `docs/AGENT_POLICY.md`
- 可复现审计：`node evidence/c4/c4-cut-rules-audit.mjs --write` → `evidence/c4/c4-cut-rules-audit.json`

## 实测结果（PASS）

| 项 | 实测 |
|---|---|
| 引擎身份 | `dsh-v0.3.0-rc.5@42235f1263a2e7bd2e07617d27f498dcbb77a261` |
| 决策总数 | 177（DEFER 100 / REJECT 57 / KEEP 11 / REMOVE 9） |
| 隐私硬约束 REJECT | 6（LiveShare、匿名 ID、产品分析、消息反馈等） |
| Telemetry 排除 | 3（均为 DEFER，不进入本轮装配；未擅自改为 REJECT） |
| 首轮导入基线 | 允许 334 包 / 排除 59 实验包 |
| 第二真源检测 | 0（无重复决策/排除/裁剪权威文件） |
| 审计结论 | `PASS`，0 problem |

校验同时确认 `engine/lock.json` 的 `ref`/`version`/完整 commit/`sha256` 完整性摘要与决策表目标 tag 一致；审计按既有权威决策判定，不修改、不放宽、不重置任何正式裁剪规则。

## 边界与下一步

本切片仅验证「正式裁剪规则完整且无第二真源」。确定性裁剪装配实现（§9.2）尚未建设，C4 退出条件「既有裁剪规则有效」中的**动态装配验证**仍待执行；不把规则文件存在当作裁剪已生效。
