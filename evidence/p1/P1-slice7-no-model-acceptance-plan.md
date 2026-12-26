# P1 无模型确定性验收方案（用户决策 3）

- Stage: P1 | Slice: Keyless Deterministic Acceptance | Mode: 真实运行、无外部模型凭据
- 依据：规范 §24（真实会话/工具/批准拒绝/取消/清理）、§15.2（测试替身用于契约验证）、§27.6（安全拒绝）
- 用户决策：采用无模型测试方法；允许写入 `D:\900 AIWork\910 GitHub\outputs\`

## 方案

复用仓库既有确定性 fixture model（`scripts/acceptance/fixtures/word-fixture-llm.mjs`）与真实 DSH 引擎/便携版链路，**不调用外部模型 API、不读取凭据**；在真实进程与真实工具执行路径上验证会话、工具调用、权限拒绝、取消、异常退出与资源清理。

临时目录通过 `TEMP`/`TMP` 重定向至 `evidence/p1/tmp`（当前项目根目录内），产物定向至已授权的 `outputs\Delta-v1-win-x64-p1\App`（`--app` 参数），不覆盖历史产物。

## 执行序列（打包完成后）

1. `node scripts/acceptance/engine-clean-startup.mjs` — P1 干净目录引擎启动、Loader 入口解析
2. `node scripts/acceptance/engine-process-contract.mjs` — 官方 SDK 握手、结构化拒绝、异常退出上报、关闭清理
3. `node scripts/acceptance/runtime-connection-audit.mjs --app <portable>/App` — fixture model 离线 Word 回合 + 进程树 TCP loopback 审计
4. `node scripts/acceptance/word-midcall-revocation.mjs --app <portable>/App` — W5 中途撤权/优雅退出、无目标文件与暂存残留
5. `node scripts/acceptance/native-plugin-isolation.mjs` — 原生插件越权（文件/子进程/网络/宿主环境）实际拒绝
6. `node scripts/acceptance/network-boundary.mjs`、`office-boundary.mjs` — 网络边界与三层依赖边界

每项记录真实退出码与输出摘要；任一必要项失败即按 FAIL 分析修复，不跳过、不降级。
