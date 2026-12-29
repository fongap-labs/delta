# P0C 闭包冲突处理与决策修订（2026-12-27）

> 本文件记录 2026-12-27 工作区状态；其中的 G111 与待办描述仅适用于当时基线。2026-12-29 最新 `main` 交付分支的状态以该分支新生成的锁定摘要、回归与发行证据为准，不继承旧工作区验收结论。

用户在授权写入 74 项决策后，再次明确授权“授权你去处理”闭包冲突。处理范围仅限本地裁剪决策与验证；未提交、未 PUSH、未发布。

## 处理结果

- 处理前权威表：251 项，SHA-256 `44df8c1839c40a7ab88ef283387cfdb918c3c9c4980afaecf7219a1271546186`，`KEEP 62 / DEFER 123 / REJECT 57 / REMOVE 9`；直接依赖 `cut.plan` PASS（51 + 44），但间接闭包有 35 条排除冲突、18 个目标。
- 将 12 个被保留核心包真实依赖、且不属于隐私/遥测禁止项的暂缓包改为 `KEEP`，并记录闭包理由；其余 239 项逐项保持不变。处理后的 12 项：
  - `dsh-hmr`、`dsh-tool-present`：均为 `dsh-base` 声明的普通依赖；保留包但不等于启用（hmr 仍不在 headless/acp 启用，tool-present 仅 web/sdk 预设挂载）。
  - `dsh-session-store`、`dsh-session-data`、`dsh-session-data-persisted`、`dsh-util-file-operations`、`dsh-fs-exec-host`、`dsh-working-directory-context`、`dsh-tool-registry-native`、`dsh-tool-registry-ptc`、`dsh-util-bwrap`：核心会话、文件系统、工作目录、工具注册和 Linux 沙箱的参数基础依赖。
  - `@deepseek-ai/node-addon-system@0.1.2`：`sandbox-local` 与 `session-persistence-jsonl` 的依赖。上游 manifest 与提交 `a27af8b2726eccfcbdbffc1c79b5100248bb81bc` 的 `native/system/LICENSE` 均为 **BSD-3-Clause**；npm tarball 内 `LICENSE` 为 MIT，属于上游打包文件与清单不一致。保留时按 BSD-3-Clause 归属并保留该差异记录，不将 tarball 的 MIT 文本当成许可结论；正式 SBOM/第三方声明须标明 BSD-3-Clause 与差异。
- 更新后权威表 SHA-256：`ab057de28872710f2d957df25ec1b2f19284e0fbe11ad5aff67e527091179b88`，251 项：`KEEP 74 / DEFER 111 / REJECT 57 / REMOVE 9`。

## 验证

- `node evidence/c4/c4-cut-rules-audit.mjs` → 退出 0，`PASS`，251 项，无问题。
- `node evidence/c4/c4-cut-plan.mjs --manifest .work/evidence/dsh-v0.4.0-rc.1/package.json` → 退出 0，`PASS`，95 直接依赖 = **53 keep + 42 exclude + 0 undecided**；重新保存 `evidence/p0c/cut-plan-dsh-0.4.0-rc.1.json`。
- `node scripts/delta-verify.mjs --ci --manifest ...` → 退出 1，`BLOCKED`；`engine.lock`、`rules.audit`、`cut.plan`、`forbidden.content`、`node.version` PASS，仍阻塞于缺失的桌面发行脚本与真实产品测试。
- 回归：`c4-cut-rules-audit.test.mjs` 5/5、`c4-cut-plan.test.mjs` 8/8、`delta-verify.test.mjs` 5/5、`installed-paths.test.mjs` 6/6，均退出 0。
- 闭包重算（当前安装树 `.work/evidence/dsh-v0.4.0-rc.1`）：`installed-paths.mjs` 退出 1，771 个位置、78 条可选缺席、必需缺席 0、**剩余 6 条间接排除边**（目标 6 个），比处理前 35 条下降；原始输出 SHA-256 `f73412b32ecd3a25e989c680f7e762455f60d7e4a9fdc8f4ba619f06b7ea3964`。

## 仍阻断候选的 6 条冲突（隐私/遥测，不可改成 KEEP）

| 路径 | 字段 | 不可放行原因 |
|---|---|---|
| `dsh-base -> dsh-command-feedback` | dependencies | 旧表 REJECT，规则审计强制隐私/自主性约束 |
| `dsh-base -> dsh-otel` | dependencies | 旧表 REJECT，遥测上报基础设施 |
| `dsh-base -> dsh-plugin-package-inventory-deepseek` | dependencies | 旧表 REJECT，插件清单外传风险 |
| `dsh-base -> dsh-session-log-deepseek` | dependencies | 旧表 REJECT，会话日志组件 |
| `dsh-base -> dsh-session-telemetry-otel` | dependencies | 旧表 DEFER 且名称命中 telemetry，规则审计只允许 REJECT/DEFER |
| `dsh-base -> dsh-llm-deepseek-account -> dsh-llm-deepseek -> dsh-anonymous-user-id` | peerDependencies | 旧表 REJECT，隐私标识；`dsh-llm-deepseek` 还静态 import 并在请求头发送匿名用户 ID |

这 6 条不是可以通过改决策解决的依赖：`dsh-base/package.json` 对前 5 项为硬依赖、其 `cordis.patch.yml` 也包含对应装配行；`dsh-llm-deepseek` 静态导入 `getOrCreateAnonymousUserId` 并设置 `x-deepseek-harness-user-id`。候选装配必须采用经审批的版本化 R2 裁剪/替代：

1. 为 `dsh-base@0.4.0-rc.1` 生成受控裁剪层：移除上述 5 个依赖声明与对应配置行（`session-log-deepseek`、`plugin-package-inventory-deepseek`、`otel`、`session-telemetry-otel`、`command-feedback`），核对没有保留插件读取被移除的服务，并记录补丁摘要、应用顺序和回归证据。
2. 为 `dsh-llm-deepseek@0.4.0-rc.1` 生成受控补丁或改用已批准替代 provider：移除 `dsh-anonymous-user-id` 静态导入、peer 依赖与匿名用户请求头，验证 DeepSeek API 请求不携带该标识且不破坏模型调用；若上游拒绝无标识请求，则必须阻止该 provider 或采用满足相同隐私边界的替代实现。
3. 在补丁真实应用并能证明候选不含这些包、且启动/会话/模型调用回归通过前，保留 P0C/P1 门禁阻断，不装配候选、不宣称闭环完成。

后续 R2 版本化补丁与静态闭包/配置探针结果见 [R2 补丁与配置复验](r2-patches.md)：已实现 `engine/dsh-patches/0.4.0-rc.1/` 两个受控补丁，暂存副本 `headless`/`acp` 配置导出退出 0 且不含禁止包；仍缺真实会话与产品验收。

## 文件与后续

- 权威文件：`engine/upstream-decisions.json`（未提交）。
- 本文件与 [authority-update.md](authority-update.md) 记录全部变更；交接单 `task-handoff.json` 的 G111 保持 blocked，下一步是上述两个受控补丁/替代 provider 的评估与实现（涉及 R2 kernel patch 治理记录；不涉及 R3、未 PUSH）。
