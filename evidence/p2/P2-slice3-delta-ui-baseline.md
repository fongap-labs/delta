# P2 切片 3：delta-ui 共享能力与响应式基线

- Stage: P2 | Slice: delta-ui Shared UI Baseline | Mode: 只读核查 + 真实单元测试（不为目录形式做无效重构）
- 规范依据: §3.5.1、§5.5、§7.2、§25、§27.12.1

## 共享 UI 现状映射

| 职责 | 现有成熟模块 | 与目标 `delta-ui` 关系 |
|---|---|---|
| 共享入口/组件 | `packages/client/modules`（`@deepseek-ai/dsh-client-modules`）、`packages/client/ui-*`（75 包） | 已天然集中于 `packages/client/`，Desktop 与 Web 共用同一源码；按 §5.5「不为目录美观引入无实际收益重构」，不机械重命名 75 个包 |
| 主题/品牌 | `packages/client/ui-theme`、`packages/delta/product-brand` | 共享主题与品牌权威源 |
| 国际化/资源 | `packages/client/locale`、`packages/client/resources` | 共享 `zh-CN` / `en-US` |
| 响应式布局 | `packages/client/ui-layout`（AppFrame.tsx、AppFrame.module.css、columns.ts、stores.ts） | 已有窄屏/响应式布局实现与测试 |

## 真实测试输出

`pnpm exec vitest run packages/client/ui-layout/tests/app-frame.client.spec.tsx packages/client/ui-layout/tests/layout-store.client.spec.ts` → **2 passed (2) / 93 passed (93)**，24.14s。

## 结论与边界

Desktop/Web 共享响应式 UI 与主题/国际化/布局状态已有成熟实现并通过 93 项真实测试，宿主差异仅在 `apps/desktop` 与 `apps/web` 的运行时注入桥（切片的 P2-1/P2-2 已验证 0 Electron 依赖与 305 项统一 API 契约）。

未执行：真实浏览器响应式交互、触控、移动设备/视口实测（§27.12.1 明确模拟器或视口测试不得冒充真实设备验证），保持待验。

Next slice: **P2 三入口职责与统一插件管理体验核查**，随后进入 P4 真实浏览器与桌面验收。
