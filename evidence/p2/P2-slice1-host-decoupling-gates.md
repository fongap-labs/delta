# P2 切片 1：共享 UI 与基础模块宿主解耦门禁基线

- Stage: P2 | Slice: Host Decoupling Gates | Mode: 只读门禁验证（复用现有成熟检查）
- 规范依据: §3.5.1、§21、§25、§27.11、§27.12.1
- 分支: `refactor/custom-runtime`

## 真实门禁输出

| 检查 | 真实输出 | 退出码 |
|---|---|---|
| `pnpm exec tsx scripts/verify-package-boundaries.ts` | `verify-package-boundaries: no cross-package private imports in production sources.` | 0 |
| `pnpm exec tsx scripts/verify-client-packages.ts` | `75 client packages (70 dynamic, 5 statically linked) satisfy package-mode, module-request, and package-asset rules; 8 explicit external request(s), 1 package-asset export(s).` | 0 |
| Electron/Tauri 依赖扫描（`packages/client`、`apps/web`、`apps/cli`、`packages/core`、`packages/sandbox` 的 `package.json`） | **0 处命中** | 0 |
| P0A electron import 全仓扫描 | `packages/`、`apps/desktop-host`、`apps/web`、`apps/cli` **0 个 electron 导入** | 0 |
| `office-boundary.mjs` | `passed: office implementation imports no Electron, client, boot, plugin-manager or integration package` | 0 |

## 结论

现有共享 UI（75 client packages）、Web 前端、CLI 与三个自主基础模块适用域均无 Electron/Tauri 宿主依赖，Electron 专属 API 全部收敛于 `apps/desktop/`，满足 §3.5.1/§21 的宿主解耦静态门禁；本切片未引入重复检查或新依赖。

动态验收（共享 UI 浏览器构建、真实 IPC、移动浏览器响应式实测）仍归 §27.12.1 执行，本切片不将其标记为通过。

Next slice: **P2 统一产品 API 与 delta-ui 共享契约核查/收敛**。
