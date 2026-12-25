# P4 切片 1：统一安全体系与拒绝语义真实验证

- Stage: P4 | Slice: Security & Denial Baseline | Mode: 无模型真实运行与单元测试
- 规范依据: §14.2、§14.4、§27.6

## 真实测试输出

`pnpm exec vitest run packages/core/tools/tests/tools.spec.ts packages/interaction/permission-presets/tests/permission-presets.spec.ts` → **2 passed (2) / 217 passed (217)**，2.12s（工具执行管线拒绝、权限预设投影与撤销语义）。

## 执行侧强制约束证据（汇总已跑真实验收）

| 验收 | 真实结果 |
|---|---|
| `native-plugin-isolation.mjs` | 读/写/子进程/网络四项均 `ERR_ACCESS_DENIED`，`violations: []` |
| `engine-process-contract.mjs` | 结构化 JSON-RPC 拒绝、异常退出上报与清理 |
| `runtime-connection-audit.mjs` | 7 进程树 16 endpoints 全部 loopback（无外部出站） |
| `word-midcall-revocation.mjs` | 中途优雅退出 166ms，无目标文件与暂存残留 |
| `network-boundary.mjs` | 3/3 边界通过（autonomy / update-feed / host-allowlist） |
| ACP 审批与权限预设（P1-slice6） | 54/54 通过（allow_once / reject_once、预设投影） |

## 结论与边界

Effective Permission 的拒绝语义与执行侧强制约束已由 217 项单测与 6 组真实运行验收验证；「Delta 拒绝、DSH 允许仍阻止」与「Delta 允许、DSH 拒绝仍阻止」的双向矩阵仍需在 P4 后续切片以真实双引擎工具调用专项补齐，不以此标记全量 §27.6 通过。
