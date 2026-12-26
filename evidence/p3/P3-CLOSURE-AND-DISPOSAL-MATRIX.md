# 完整依赖闭包与四类处置矩阵（清理专项）

- 依据：用户清理专项要求（五个根本问题）＋规范 §5.5、§16.2、§17、§26.4
- 可复现审计：`node evidence/p3/delta-closure-audit.mjs --write` → `evidence/p3/delta-closure-audit.json`
- 对照基线：`origin/engine/dsh` 纯净上游镜像（锁定上游 `dsh-v0.3.0-rc.5` / `42235f12…`）；`engine/closure.json`；`scripts/product-package-policy.ts`；`engine/lock.json`

## 1. 完整依赖闭包

从 12 个已交付入口（`@deepseek-ai/dsh`、`dsh-desktop`、`dsh-desktop-host`、`dsh-web-frontend`、7 个 `@delta/*` 插件、`dsh-tool-office`）沿 `dependencies` / `optionalDependencies` / `peerDependencies` 做生产可达性遍历：

| 指标 | 实测 |
|---|---:|
| 工作区 package.json 总数 | 359 |
| 生产依赖闭包成员 | 309 |
| 闭包外但有明确文档/构建/测试/按需角色 | 38 + 24（自有） |
| 闭包外且无文档角色、零源码引用的无效遗留 | **0** |

文件级对照 `packages/`、`apps/`、`vendor/` 8,461 个受版本控制文件：`4,120` 与上游逐字节一致、`3,764` 为修改上游、`577` 为 Delta 新增。**323 个包同时包含逐字节一致与已修改文件**，说明上游源码无法按包整体丢弃或整体替换为 npm 锁版本。

## 2. 四类处置矩阵（§16.2 处置枚举）

| 类别 | 包数 | 判定依据 | 处置 |
|---|---:|---|---|
| **产品自有** (`delta-owned`) | 24 | `packages/delta/*`、`packages/document/tool-office`、`apps/*`、`@delta/*` | `KEEP`；作为 Delta 唯一维护的产品代码，逐步通过统一产品 API 门面收敛上游耦合 |
| **必要适配** (`necessary-adaptation`) | 290 | 位于生产闭包且至少含 1 处相对上游的 Delta 修改（品牌、宿主隔离、安全、便携版、权限） | `KEEP / EXTEND`；修改不可直接丢弃，须按文件抽取为可审计适配面 |
| **上游复用** (`upstream-reuse`) | 7 | 位于生产闭包、全部文件与上游一致 | `DIRECT_REUSE`；无重复维护成本，不重构 |
| **按需/工具化** (`documented-on-demand`) | 38 | 闭包外但在 `PRODUCT_PACKAGE_POLICY`、`engine/lock.json`、native/vendor、构建/测试夹具或 SDK 分发中有明确角色 | `KEEP`（按需装配），不作为默认闭环打包冗余 |
| **无效遗留** (`invalid-legacy`) | **0** | 闭包外、无文档角色、零源码引用 | `REMOVE`（已通过 §17.4 迁移与 B 切片清零） |

## 3. 五个根本问题逐项结论与下一步

1. **源码重复**：Delta 未维护与 DSH 并行的第二套实现；4,120 个逐字节一致文件属直接复用，3,764 个修改文件是 Delta 的真实维护面。下一步：以 `delta-closure-audit.json` 为基线，把 577 个 Delta-only 文件与 3,764 个修改文件按「身份/品牌、宿主隔离与安全、便携版与升级、产品插件」分域，建立可审计的适配清单。
2. **依赖冗余**：R0 已锁定 `@deepseek-ai/dsh@0.3.0-rc.5` npm tarball 与 `tarball_integrity`，但便携版 `pack-local-packages.ts` 打包的是本地修改版源码；由于 323 个包混合了未修改与已修改文件，现阶段无法以锁版本 npm 依赖整体替代而不丢失 Delta 修改。下一步：先做单包「可回退为锁版本」可行性判定（零修改 / 仅配置差异），逐包替换并跑 `engine-clean-startup`、`native-plugins`、`word-desktop-entry` 等真实门禁。
3. **架构耦合**：`packages/client`（2,156 文件）存在 4,452 处 `@deepseek-ai/dsh-*` 导入、涉及 223 个包；`packages/delta/` 仅 19 处、8 个包。下一步：不机械重命名（§5.5 禁止无收益目录重构），在统一产品 API 契约层明确稳定门面与上游兼容边界，逐域把产品侧调用收敛至门面。
4. **构建冗余**：三形态共用完整 DSH 包族（`verify-product-use`：292 默认 + 2 可选包 / 2,174 源模块；`engine/closure.json`：301 成员）。下一步：按 Desktop / Web / Docker / Headless 分别产出挂载闭包，对比实际 cordis profile 组合，识别未被任何 profile 挂载却进入打包的成员。
5. **治理冗余**：delta 活跃 workflow 仅 4 个，中央 Action Worker 受管策略 31 份；无重复中央治理入口。下一步：持续保持 `.github/*.json` 与中央策略单一真源，不复制中央门禁。

## 4. 验证门禁

```text
node evidence/p3/delta-closure-audit.mjs --write   # 359 manifests / 309 closure / 0 invalid-legacy
node scripts/acceptance/noise-audit.mjs            # 0 unreferenced scripts / 0 unreferenced production sources
node scripts/acceptance/cleanup-readiness.mjs      # registry=14 ready=0 removed=14
node scripts/acceptance/custom-plugin-inventory.mjs # 332 packages / 63 groups match frozen baseline
node scripts/acceptance/upstream-decisions.mjs     # 177 decisions, 9 REMOVE, privacy constraints hold
node scripts/delta-task-verify.mjs --validate      # 123 tasks verified
```

结论：当前无「无效遗留」可盲删；清理专项的下一步不是继续删包，而是按上述 1–4 项逐域收敛 Delta 真实维护面与打包闭包。
