# C0–C2 零继承清理与规则保全实证

- 施工基线（C0）：远程 `fongap-labs/delta` `main` @ `100a5ab63976fb1b13132cd6924b8e159f038791`（实测 `git ls-remote`）
- 顶层依据：《Delta 产品架构重构与受控内核治理开发指令 v3.0 Final（03：统一 UI 与宿主解耦版）》及《Delta 零继承清理与纯净基线重建开发指令 Final》
- 施工方式：直接清理 `main` 对应工作区；不建隔离重建分支、备份分支或归档目录；不重写 Git 历史；不改 `engine/dsh` 与 `engine/dah`；不绕过分支保护及中央治理

## C1 规则完整继承

见 `evidence/delivery/C1-RULE-INVENTORY.md`：177 项上游裁剪决策、59 项实验包排除、唯一引擎锁、交付打包与安全规则、品牌身份、任务台账、验收证据与回放基线全部保全；仅源码实现中的裁剪策略表被完整提取为 `engine/product-package-policy.json`，未建立第二套权威规则。

## C2 实际删除与保留（实测）

| 指标 | 清理前 | 清理后 |
|---|---:|---:|
| 受版本控制文件总数 | 9,446 | 96（含中央门禁要求的 `CHANGELOG.md`、`CLAUDE.md` 与本规则清单/报告） |
| `main` 本地历史提交数 | 多条历史 | 1（单一根提交 `9289079b`，无父提交；按用户指令仅本地重置，等待通知后再 PUSH） |
| `packages/` `apps/` `vendor/` `native/` `patches/` `scripts/` `docker/` 源码与历史实现 | 9,055 | **0** |
| 根级历史依赖声明与构建配置（`package.json`、`pnpm-lock.yaml`、`tsconfig*`、`vitest*`、`Dockerfile`、`Makefile` 等） | 35 | **0** |
| 新增备份/归档/隔离分支 | — | **0** |
| 隐藏源码副本（含 `node_modules`、`.dsh-build`、`*.tsbuildinfo`、`engine/dist`） | 存在 | **0** |

## §7 清理阶段强制验收（逐项实测）

| 检查项目 | 目标 | 实测 |
|---|---:|---:|
| DSH 常驻原始源码副本 | 0 | 0 |
| DSH 常驻派生源码副本 | 0 | 0 |
| 历史产品实现 | 0 | 0 |
| 历史自主模块实现 | 0 | 0 |
| 历史 UI 实现 | 0 | 0 |
| 历史插件源码 | 0 | 0 |
| 历史 Adapter 实现 | 0 | 0 |
| 历史 Patch 实现 | 0 | 0 |
| 历史 Vendor 源码 | 0 | 0 |
| 历史 Native 源码 | 0 | 0 |
| 历史 Workspace 包 | 0 | 0 |
| 隐藏源码备份 | 0 | 0 |
| 新建备份分支 | 0 | 0 |
| 新建隔离重建分支 | 0 | 0 |
| 正式裁剪规则丢失 | 0 | 0（`evidence/delivery/C1-RULE-INVENTORY.md`） |
| 正式验收要求降低 | 0 | 0（`task-handoff.json` 未改） |

## 当前真实状态与下一步

- 清理阶段产品完全不可用、不编译、不启动、不打包（§23 明确允许）；不发布任何未通过正式验收的制品。
- **分支保护/中央治理阻塞待裁决**：`main` 受 `Protect main Branch` + `validate-merge` 保护，本清理以 PR 形式提交，由 Action Worker 中央门禁裁决；不绕过门禁、不擅自关闭检查。若中央拒绝合并，按 §23 如实报告阻塞并申请人工授权。
- 下一步 C3：以 `engine/lock.json` 锁定官方 `@deepseek-ai/dsh@0.3.0-rc.5` 装配完整未经 Delta 修改的纯净 DSH Runtime 并真实运行（R0 验证证据见 `evidence/r0/`）。
