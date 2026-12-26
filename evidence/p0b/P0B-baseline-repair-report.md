# P0B 基线修复报告（Baseline Repair）

- Stage: P0B | Slice: Baseline Repair | Mode: 本地受控修复（无远端写入）
- 规范依据: 《Delta 产品架构重构与受控内核治理开发指令 01 2026-12-25》§23 P0B、§31、§34
- 原始基线证据: `evidence/p0a/P0A-baseline-inspection-2026-12-25.md`（完整保留，未改动）
- 修复前 HEAD: `基线/施工提交（SHA 可由 git rev-parse 取得）`（custom，未变动）
- 修复范围: 仅 `task-handoff.json` 31 项乱码标题 + 隔离证据目录 `evidence/p0b/`

## 1. 验收标准与真实结果

| # | 验收标准 | 验证命令 | 真实结果 |
|---|---|---|---|
| 1 | 31 项乱码标题重建且台账有效、121 任务与状态枚举不变 | `node scripts/delta-task-verify.mjs --validate` | `delta-task-verify: schema valid, dependencies acyclic, evidence current. 121 tasks verified.`（退出码 0） |
| 2 | closure/lock 差异按实际引用核查收敛 | `pnpm exec tsx engine/closure.ts` | `engine-closure: 301 members (291 upstream, 8 Delta plugins, 2 Delta extensions), 49 external dependencies`（与冻结 `engine/closure.json` 完全一致，退出码 0） |
| 3 | 原始证据保留、隔离目录写入、无远端状态变更 | `git status --porcelain`、`git diff --stat` | `M task-handoff.json`（31+/31-）、`?? evidence/`；`git rev-parse HEAD` 仍为 `基线/施工提交（SHA 可由 git rev-parse 取得）…`；无 push/PR/保护规则变更 |

## 2. 台账乱码修复明细

- **根因**：历史早期提交（可追溯至 `基线/施工提交（SHA 可由 git rev-parse 取得）` 之前）中文字段被不可逆替换为 `?`，`基线/施工提交（SHA 可由 git rev-parse 取得）~1:task-handoff.json` 甚至存在损坏的 JSON 字符串；git 历史无原始中文可恢复。
- **原始证据留档**：`evidence/p0b/ledger-garbled-baseline.json` 记录全部 31 项 `garbled_name`、状态、PR 号与测试入口（可追溯、可审计）。
- **重建依据**（仅据此重建 `name`，不臆造验收结论）：
  - G28 ← PR #283 `feat(brand): unify Delta blue identity and icon pipeline` + `design-system-cli.ts`；
  - G29 ← PR #288 `fix(desktop): ship shell theme stylesheet in packaged apps` + `installed-update-package-content.spec.ts`；
  - G30–G59 ← 各任务 `acceptance[].test_entry`、`commands` 与 `notes` 中保留的英文技术标识（如 `allow-once/reject-once`、`DNS rebinding`、`ASAR unpacked`、`AppContainer`、`ui-sidebar`、`plugin-market` 等）。
- **修复方式**：`evidence/p0b/repair-ledger.mjs` 逐行精确替换 31 行 `name`，`git diff --stat` 确认为 `31 insertions(+), 31 deletions(-)`，未改动依赖、状态、验收条目、PR 元数据或 JSON 结构。
- **范围局限（如实标记）**：`acceptance[].description`、`notes`、`baseline`、`target` 中的中文字段同样已不可逆乱码为 `?`。本轮**未伪造**这些文本内容，保持原值并标记为 `REVIEW_REQUIRED`（需人工依据源码/PR 逐项补录），不混入既有检查结果状态枚举。

## 3. 依赖闭包差异结论（阻塞项 3 关闭）

P0A 报告的差异（lock 声明 4 项 `delta_extension_packages` vs closure 实含 2 项）经 `engine/closure.ts` 真实验证为**正确设计，非缺陷**：
- `delta_extension_packages` 是可归入 Delta 扩展的包白名单；
- `engine/closure.ts` 从 `apps/cli` 入口解析实际 workspace 依赖闭包，只有 2 项扩展真实可达；
- `packages/connector/openapi` 与 `packages/host/webhook` 存在于白名单与磁盘，但未被 CLI 运行时依赖（仅出现在配置、tsconfig、package.json 与审计清单中），故不应强行加入闭包，也不应删除白名单声明；
- 校验结果与冻结 `engine/closure.json` 完全一致 → **无需修改 lock.json 或 closure.json**。

## 4. 中央治理与剩余阻塞项（移交独立 PR / P5，不在本轮改动）

1. **【2026-12-25 更正：原“版本锁脱节”为误判】**：交叉核查 `action-worker/scripts/delta-portable-preflight.mjs:86-90` 证实 `harness_source` 比对 delta `upstream.lock.json.upstream.commit`（`4b399c39…` 不可变首次导入历史基线），与当前策略值完全一致；此前生成的 `evidence/p0b/aw-delta-portable-release.patch` 已标注 WITHDRAWN，禁止应用（应用将触发 `DELTA_PORTABLE_PREFLIGHT_UPSTREAM_PIN_MISMATCH` 并覆盖历史证据）。真正待治理项为 §10.3 重复人工版本配置与语义混淆（历史导入基线 vs `engine/lock.json` 当前 Runtime 权威版本），独立 PR 人工执行指令见 `evidence/p0b/AW-independent-PR-instructions.md`（**WAITING_APPROVAL**，本轮未修改 action-worker）。
2. **台账非标题中文字段乱码（REVIEW_REQUIRED）**：见 §2 范围局限。
3. **中央分支治理映射（P5 前置）**：aw `rulesets.json` governed_branches、`gate-contract.json` 状态上下文未涵盖 `engine/dah`、`engine/dsh`；`dsh-upstream-validation.json` `target_branch: custom`；GitHub 无 `refs/heads/engine/dah` Ruleset 条件。均在正式分支切换前处理，本轮仅记录。
4. **PR #521**：已 MERGED，无开放 PR、无冲突 → 无需处理（关闭）。

## 5. 约束遵守与结论

- 未安装 Tauri 2 / Rust 迁移依赖，未创建占位工程，未实现 delta-engine/DAH 或 delta-mobile，未启用 R3；`DEFERRED` 未混入结果枚举。
- 未合并 PR、未推送远端、未修改保护规则、未重命名分支、未触发发布。
- **结论**：P0B 本地可修复范围完成（PASS）；中央治理独立 PR 与人工补录台账字段处于 WAITING_APPROVAL / REVIEW_REQUIRED，按规范 §34.5 停止相关任务与依赖任务，**不自动跨入 P0C**。
