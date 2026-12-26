# P2 切片 4：三大产品形态入口职责与统一插件管理体验

- Stage: P2 | Slice: Product Entries & Unified Plugin Management UI | Mode: 只读核查 + 真实单元测试
- 规范依据: §2.2、§18、§25、§8

## 三大入口职责映射（现有成熟实现）

| 形态 | 入口 | 真实证据 |
|---|---|---|
| Desktop | `apps/desktop` + `apps/desktop-host`（Electron） | 便携版 `package-delta-portable.mjs` exit 0；`runtime-connection-audit` 全 loopback；`word-midcall-revocation` 166ms；Electron API 0 泄漏出 `apps/desktop` |
| Docker / Web | `apps/web`、`docker/web-container-entrypoint.mjs`、根 `compose.yaml`、`Dockerfile` | 共用 `packages/client/*` 与统一产品 API（305 项契约测试）；无 Electron 依赖 |
| Headless | `apps/cli`（`@deepseek-ai/dsh`） | `--version` 0.3.0-rc.5、`--profile headless --dump-config` exit 0；`engine-clean-startup`、`engine-process-contract` exit 0；无 GUI/Electron 依赖 |

## 统一插件管理体验

`pnpm exec vitest run packages/client/ui-plugin-manager/tests` → **10 passed (10) / 366 passed (366)**，24.48s；覆盖浏览器插件、组件、配置台账、详情状态、管理 store 与注册表探针。结合 P1-slice10 外部制品样本九维度闭环与 `native-plugin-isolation` 四项拒绝，统一插件管理体验不按来源拆分。

## 结论与边界

三大入口共享同一产品核心/安全/运行时与统一插件管理体系，无第二套业务核心或来源分治管理入口。Docker 容器真实启动、移动浏览器真实设备实测与全量 P4 验收（W1–W7、PL1–PL10、安全专项）仍待 §27 执行，保持待验。

P2 已建立四份可验证切片证据（宿主解耦门禁、统一 API 契约、delta-ui 响应式基线、三入口与统一插件 UI），可按规范进入 P4 真实验收与后续阶段准备。
