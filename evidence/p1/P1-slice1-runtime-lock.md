# P1 切片 1：施工分支与正式 Runtime 完整性锁定

- Stage: P1 | Slice: Runtime Lock & Construction Branch | Mode: 本地受控修改
- 规范依据: §24、§10.1、§10.2
- 施工分支: `refactor/custom-runtime`（从 `custom` @ `8c8d07102b296e8ee30e93be3208aada18630d9e` 创建；`custom` 保留为对照基准，未推送远端）
- 基线 SHA: `8c8d07102b296e8ee30e93be3208aada18630d9e`

## 修改

- `engine/lock.json` → `source.tarball_integrity`: `null` → `sha256:ddae093cb441714092e8c32693771e16dbaafdf4a736d9c63be2389371b247d7`
- 摘要来源：对 `npm pack @deepseek-ai/dsh@0.3.0-rc.5` 实测（5,862,840 bytes，843 files）；同步交叉验证 `dist.integrity = sha512-EhmlJGikusfAdsk1JNXL6xZB56KL534ABYAzPFAX+/iRoiJuWrFE1ODtIp3goasOMCK6bVOShf0CNhHvO3K85g==`、`dist.shasum = 53759ab96cf5b5e14112cf0b37bb887a01b6ba3b` 均与 registry 完全一致；临时 tarball 已清理，未提交任何引擎产物。
- 格式依据：`engine/build.ts:29,107-108` 要求 `source.mode = fixed-commit` 且 `tarball_integrity` 为 `sha256:<64hex>` 或 `null`。

## 验证（真实输出，退出码 0）

- `pnpm exec tsx engine/build.ts` → check 通过（输出 delta-only 包分类，无 PROBLEMS）
- `pnpm exec tsx engine/closure.ts` → `engine-closure: 301 members (291 upstream, 8 Delta plugins, 2 Delta extensions), 49 external dependencies`
- `node scripts/delta-task-verify.mjs --validate` → `delta-task-verify: schema valid, dependencies acyclic, evidence current. 121 tasks verified.`

## 未闭环项（移交后续 P1 切片）

- P0C 记录的 Node 引擎约束差异（本地 v26.13.0 vs 正式包 `>=26.13.1`）尚未消除。
- 真实 Runtime 启动、ACP/实时流/授权记忆/插件最小闭环、安全拒绝、最小 Windows 便携版打包与统一产品 API 闭环尚未执行（P1 退出条件未满足，不得宣告 P1 完成）。
