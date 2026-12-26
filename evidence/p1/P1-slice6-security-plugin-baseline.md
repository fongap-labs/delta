# P1 切片 6：ACP 审批、安全拒绝与统一插件机制基线验证

- Stage: P1 | Slice: Security & Plugin Mechanism Baseline | Mode: 真实测试（复用现有成熟实现，未新建重复机制）
- 规范依据: §8、§9.4、§9.6、§14、§24、§24.1
- 分支: `refactor/custom-runtime`

## 真实测试输出

命令：`pnpm exec vitest run packages/acp/acp/tests/approval.spec.ts packages/interaction/permission-presets/tests/projection.spec.ts packages/boot/plugin-market/tests/tools.spec.ts packages/boot/plugin-market/tests/configuration.spec.ts packages/boot/plugin-market/tests/repository-address.spec.ts`

结果：
```text
Test Files  5 passed (5)
     Tests  54 passed (54)
  Duration  2.97s
```

覆盖范围：
- ACP 一次性审批（`allow_once` / `reject_once`，`packages/acp/acp/src/index.ts:167-168`）
- 权限预设投影与拒绝语义（`packages/interaction/permission-presets`）
- 统一插件市场工具发现、配置与私有仓库地址/DNS 安全策略（`packages/boot/plugin-market`）

## 结论与边界

- 证明现有 DSH 原生插件机制与统一审批/权限预设基线可用且通过真实单元测试，**未建设第二套插件管理系统或权限体系**（§35.2、§35.3）。
- 本切片为单元测试基线，**不等同于** P1 退出条件所要求的真实模型会话、真实工具执行侧安全拒绝、真实外部制品插件安装与真实取消/崩溃清理（§24）；相关真实运行验收仍待完成，不得据此宣告 P1 通过。
