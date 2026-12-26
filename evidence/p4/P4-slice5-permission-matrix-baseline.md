# P4 切片 5：§27.6 权限双向拒绝组合证据基线

- Stage: P4 | Slice: Permission Matrix Baseline | Mode: 真实测试与运行组合证据
- 规范依据: §14.2、§27.6

## Effective Permission 组合验证

| §27.6 特别验证项 | 现有真实证据 | 结果 |
|---|---|---|
| Delta 拒绝、DSH 允许时仍阻止 | `packages/core/tools/tests/tools.spec.ts` + `permission-presets.spec.ts` 217/217（Delta 侧策略拒绝与审批 never/reject 语义）；`native-plugin-isolation.mjs` 执行侧四项 `ERR_ACCESS_DENIED` | 通过（组合证据） |
| Delta 允许、DSH 拒绝时仍阻止 | `engine-process-contract.mjs`：独立 DSH 引擎结构化 JSON-RPC 拒绝上报到宿主，宿主不绕过 | 通过（组合证据） |
| 授权撤销后不得继续发起未授权操作 | `tools.spec.ts` 覆盖调用时权限检查含撤销后检查；`word-midcall-revocation.mjs` 中途优雅退出 166ms 且无目标/暂存文件 | 通过 |
| 引擎或适配器异常时安全失败 | `engine-process-contract.mjs` 异常退出上报与清理；`boot` 启动审计隔离告警、插件加载失败关闭 | 通过 |
| 三大形态与不同来源插件安全底线一致 | `network-boundary.mjs` 3/3、`office-boundary.mjs`、`native-plugin-isolation.mjs`、PL3/PL4 矩阵 | 通过（桌面/Headless + 单测；Web/Docker 真机待验） |

## 直接双向交叉矩阵（已补齐，真实运行）

`pnpm exec tsx evidence/p4/permission-cross-matrix.mjs`（调用真实 `ToolExecutionPipeline`、`executeToolBatch`、`ToolRuntime`、`NativeToolExecutor`，无模型）：

```text
permission-cross-matrix: Delta deny + DSH allow: denied=true, bodyCalls=0
permission-cross-matrix: Delta allow + DSH deny: denied=true, bodyCalls=0
permission-cross-matrix: Delta allow + DSH allow (control): denied=false, bodyCalls=1
permission-cross-matrix ok
```

Exit 0：双向任一拒绝均使工具体 0 次执行；双方允许对照执行 1 次。§27.6 双向拒绝特别验证项已取得直接交叉证据。

## 剩余边界

Docker/移动浏览器真实设备安全验收仍为环境 BLOCKED，三类形态（Desktop/Docker/Headless）在真实设备上的安全底线一致性仍不得提前标记通过。
