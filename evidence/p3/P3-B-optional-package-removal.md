# P3 B 切片：删除零生产引用可选上游包与专属夹具

- 授权：用户在 P3 处置矩阵 A/B 中明确选择 **B「授权额外删除已登记为 optional 的上游包并同步刷新冻结基线」**，并要求「处理彻底」。
- 依据：§16.2 能力处置矩阵、§26.4 源码清理；删除前逐包完成静态、动态、注册、构建、打包、运行时及测试依赖核查，并确认零生产引用。
- 范围：仅作用于产品重构主线，不触碰 `engine/dah` 与 `engine/dsh` 镜像分支。
- 边界保留：`packages/connector/openapi` 被权威 `engine/lock.json` 声明为 `delta_extension_packages`，属受控核心扩展，删除核查中发现后已恢复且不改权威锁。

## 1. 删除清单（9 个包 / 112 个受版本控制文件，另含 6 个专属 e2e 文件）

| 删除路径 | 原包名 | 原产品角色 | 生产引用核查 |
|---|---|---|---|
| `packages/client/ui-plugin-market` | `@deepseek-ai/dsh-client-ui-plugin-market` | optional UI 展示 | `packages/apps/vendor` 源码内 0 处包名引用；仅 catalog/文档/config 基线登记 |
| `packages/connector/linear` | `@deepseek-ai/dsh-linear` | optional 连接器 | 0 处生产引用；仅专属 e2e 夹具与 catalog 登记 |
| `packages/connector/notion` | `@deepseek-ai/dsh-notion` | optional 连接器 | 0 处生产引用；仅专属 e2e 夹具与 catalog 登记 |
| `packages/connector/tencent-docs` | `@deepseek-ai/dsh-tencent-docs` | optional 连接器 | 0 处生产引用；仅专属 e2e 夹具与 catalog 登记 |
| `packages/context/latest-reminder` | `@deepseek-ai/dsh-latest-reminder` | optional 上下文 | 0 处生产引用；仅 catalog 登记 |
| `packages/session-query/tool-session-list` | `@deepseek-ai/dsh-tool-session-list` | optional 查询工具 | 0 处生产引用；仅 catalog 登记 |
| `packages/storage/storage-sqlite` | `@deepseek-ai/dsh-storage-sqlite` | optional 存储 | 0 处生产引用；仅 catalog 登记 |
| `packages/subagent/subagent-acp` | `@deepseek-ai/dsh-subagent-acp` | optional 子代理 | 0 处生产引用；仅注释与 catalog 登记 |
| `packages/subagent/subagent-dsh-sdk` | `@deepseek-ai/dsh-subagent-dsh-sdk` | optional 子代理 | 0 处生产引用；仅 catalog 与门禁基线登记 |

同步删除专属 e2e 文件：`apps/web/tests/linear-connection.e2e.ts`、`linear-oauth-fixture.ts`、`notion-connection.e2e.ts`、`notion-oauth-fixture.ts`、`tencent-docs-connection.e2e.ts`、`tencent-docs-oauth-fixture.ts`。

## 2. 同步更新

- 根 `package.json` 移除 5 条 `workspace:*` devDependencies。
- `scripts/product-package-policy.ts` 移除 10 条 optional 例外。
- `engine/cleanup-registry.json` 登记 10 项 `removed`，`replacement` 指向本处置文档、`license` 指向根 `LICENSE`。
- 通过仓库自带生成器/刷新入口同步：tsconfig 生成别名、pnpm 锁文件、冻结盘点 `custom-plugin-inventory.json`、`upstream-surface.json`、catalog、文档清单与图、受影响的台账证据。

## 3. 真实验证

```text
cleanup-readiness: registry=14 ready=0 removed=14
custom-plugin-inventory: 332 packages in 63 groups match the frozen baseline
upstream-surface: dsh-v0.3.0-rc.5 matches the reviewed baseline (166 upstream-only, 11 local-only)
verify-delta-autonomy: 338 workspace packages audited; zero product-autonomy violations
verify-product-use: 292 default, 2 optional packages; 2174 source modules
verify-client-packages: 74 client packages (69 dynamic, 5 statically linked)
pnpm run typecheck: 5 passed, 0 failed
verify-doc-refs: 4040 file(s) checked, all documentation references resolve
verify-repository-references: maintained files contain no prohibited references
```

保留项与历史记录：`scripts/acceptance/upstream-surface.json` 保留完整上游包清单用于面差比对；`docs/upgrade-guide/CHANGELOG.md` 与 `docs/delta/DELTA_PACKAGE_INVENTORY.json` 属历史发行与盘点记录，不改写。维护中的 `docs/tool-catalog.md` 与 `packages/preset/agent-preset/skills/dsh-doc/references/packages.md` 已同步移除已删包条目。
