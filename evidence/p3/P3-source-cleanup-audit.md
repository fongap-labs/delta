# P3 源码清理处置矩阵与实测依据（§17 / §26.4）

- 依据：《Delta 产品架构重构与受控内核治理开发指令 01 2026-12-25》§16.2、§17.1–17.5、§26.4
- 基线：远端 `main` @ `adcc3b68`（P0 冻结盘点 `scripts/acceptance/custom-plugin-inventory.json`：341 packages / 63 groups，a2a=absent，office engines=6，vendor=8）
- 门禁：`node scripts/acceptance/cleanup-readiness.mjs`；`node scripts/acceptance/custom-plugin-inventory.mjs`；`node scripts/delta-task-verify.mjs --validate`

## 1. 已执行删除与迁移（可验证替代 + 零残留）

| 处置项 | 原路径 | 替代/迁入 | 证据 | 状态 |
|---|---|---|---|---|
| §17.4 DeepSeek 消息降级回放基线 | `snapshots/`（唯一受版本控制文件 `snapshots/session/deepseek-messages-degraded-replay/session.v2.jsonl`） | `tests/snapshots/session/deepseek-messages-degraded-replay/session.v2.jsonl` | G91-A01、G101-A01/A02/A03、G103-A02、G106-A01；`adapter.spec.ts` 迁移前后均 `51 passed` | 已迁移并移除根级 `snapshots/`；`cleanup-readiness` → `registry=5 ready=0 removed=5` |
| §26.4 旧选择器与失效迁移脚本（前序已执行） | `packages/core/agent-tool-presentation`、`scripts/rescope-vendor.ts`/`.spec.ts`、`docs/rescope.md` | `packages/core/tool-executor-native`、`vendor/README.md` | G101-A01/A02 | `removed`（登记于 `engine/cleanup-registry.json`） |

同步更新引用：`.gitattributes`（`tests/snapshots/** dsh-review-layer=test`）、`README.md`、`apps/cli/tests/profiles/AGENTS.md`、`apps/cli/tests/profiles/cua-mcp/fixture.patch.yml`、`packages/llm/llm-deepseek/tests/adapter.spec.ts`。

## 2. §17.1 Vendor（KEEP / DIRECT_REUSE — 暂不可删）

`vendor/` 8 个受控 Cordis 家族包均具有真实生产引用和打包契约（`packs_vendor_family`、`check-vendor-manifest.sh`），无已证明替代：

| 包 | 版本 | 含该标识的仓库文件数 |
|---|---|---|
| `@deepseek-ai/cordis` | 4.2.0-alpha.1 | 2101 |
| `@deepseek-ai/cosmokit` | 1.10.0-alpha.1 | 19 |
| `@deepseek-ai/cordis-plugin-group` | 1.2.0-alpha.1 | 20 |
| `@deepseek-ai/cordis-plugin-include` | 1.2.0-alpha.1 | 139 |
| `@deepseek-ai/cordis-plugin-loader` | 1.2.0-alpha.1 | 228 |
| `@deepseek-ai/cordis-plugin-logger-console` | 1.2.0-alpha.1 | 2 |
| `@deepseek-ai/schemastery` | 3.20.0-alpha.1 | 348 |
| `@deepseek-ai/cordis-plugin-timer` | 1.3.0-alpha.1 | 43 |

结论：`KEEP`，不得为目录形式或语言占比删除；后续删除需先完成 Cordis 运行时代替与打包契约重验。

## 3. §17.2 Native（KEEP — 需 R3 人工授权门禁）

- `native/system` 包名 `@deepseek-ai/node-addon-system-workspace@0.1.2`，`@deepseek-ai/node-addon-system` 被 28 个文件引用。
- 承载 Landlock、`flock`、权限拒绝及异常处理；§17.2 明确要求先验证实际加载、平台/架构、ABI、权限行为，且「需要 R3 时执行人工授权门禁」。
- 结论：`KEEP`，不擅自删除自建原生组件。

## 4. §17.3 第三方补丁分类（全部 KEEP）

11 个补丁全部登记于 `pnpm-workspace.yaml:patchedDependencies` 并锁定于 `pnpm-lock.yaml:patchedDependencies`，无失效或上游已修复补丁：

以下补丁键见 `pnpm-workspace.yaml:118-128`，对应文件名为 `patches/<补丁键标准化名>.patch`：

| 补丁目标与版本（`pnpm-workspace.yaml` 键） | 分类 | 用途（按补丁正文） |
|---|---|---|
| `@earendil-works/pi-ai` 1.10.0 | 产品依赖补丁 | Gemini OpenAI 兼容回放的 `thought_signature` 保留 |
| `@fortune-sheet/core` 1.0.4 | 产品依赖补丁 | 只读表格转义与触控板平移 |
| `@fortune-sheet/react` 1.0.4 | 产品依赖补丁 | 只读公式引用与 XSS 防护 |
| `exceljs` 4.4.0 | 产品依赖补丁 | OOXML 命名空间前缀规范化 |
| `lexical` 0.49.0 | 产品依赖补丁 | 键盘平移时视口坐标对齐 |
| `mdast-util-gfm-autolink-literal` 2.0.1 | 产品依赖补丁 | CJK 标点截断自动链接 |
| `micromark-extension-gfm-autolink-literal` 2.1.0 | 产品依赖补丁 | CJK/代理对标点自动链接 |
| `@electron/osx-sign` 1.3.3 | 平台打包补丁 | macOS 签名改用 `lstat` 避免符号链接跟随 |
| `app-builder-lib` 26.17.0 | 平台打包补丁 | 追加 `ULMO` 磁盘格式 |
| `@yao-pkg/pkg` 6.21.0 | 平台打包 / DSH 专属补丁 | Brotli quality 6 降低打包耗时 |
| `node-pty` 1.2.0-beta.15 | 平台打包 / DSH 专属补丁 | `DSH_NODE_PTY_SPAWN_HELPER` 外部嵌入式运行时 helper 路径 |

## 5. 无效脚本及配置审计（无可删除项）

- `scripts/` 下 256 个非 `*.spec.ts` 脚本中，仅 4 个无直接文本引用：`scripts/acceptance/fixtures/research-replacement.mjs`、`scripts/acceptance/performance-baseline.mjs`、`scripts/release/installed-product-isolation.ts`、`scripts/types/client-build-environment/index.d.ts`。
- 四者分别承担验收夹具、性能基线与类型声明职责，无已证明替代；按 §26.4「删除前必须确认无必要静态、动态、注册、构建、打包、运行时及测试依赖」，本切片不予删除。

## 6. 上游 Workspace 与重复管理逻辑

- Workspace 保持 341 packages / 63 groups；`custom-plugin-inventory.mjs` 的冻结盘点与 `cleanup-readiness.mjs` 的未登记删除拦截均通过。
- 来源专属管理入口、注册表、配置、授权与加载流程：P0A §7.7 与 G106 已核查现有 `plugin-manager` / `plugin-market` / `plugin-inventory` 为统一入口；§24.1 外部 npm 制品与内部插件经相同九维度验收（`evidence/p1/ext-plugin-lifecycle.mjs`）。
- 三大形态及插件清理由此受控推进，不向正式产品分支提交半成品架构。

## 7. 本切片真实验证输出

```text
Test Files  1 passed (1)
     Tests  51 passed (51)   # packages/llm/llm-deepseek/tests/adapter.spec.ts 迁移前后一致
cleanup-readiness: registry=5 ready=0 removed=5
custom-plugin-inventory: 341 packages in 63 groups match the frozen baseline
verify-repository-references: maintained files contain no prohibited references
delta-task-verify: schema valid, dependencies acyclic, evidence current. 123 tasks verified.
```
