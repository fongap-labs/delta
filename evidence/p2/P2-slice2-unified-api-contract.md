# P2 切片 2：统一产品 API 与 Desktop/Web 传输语义契约

- Stage: P2 | Slice: Unified Product API Contract | Mode: 复用现有成熟实现 + 真实验证
- 规范依据: §3.5.1、§13.1、§25、§27.12.1

## 真实测试输出

命令：`pnpm exec vitest run packages/api/gateway/tests/gateway-stream.host.spec.ts packages/api/gateway/tests/journal-stream.client.spec.ts packages/api/session-controller/tests/transport.host.spec.ts packages/client/connection/tests`

```text
Test Files  18 passed (18)
     Tests  305 passed (305)
  Duration  9.74s
```

## 现有统一契约基线（只读核查）

- `apps/web/src/main.ts`：`AppWebEntry` 由 `@deepseek-ai/dsh-client-web` 提供，Desktop 通过 `dshDesktopBoot` 注入 `injections` 与 `streamBaseUrl`；Desktop 与 Web 共用同一前端源码与产品 API 客户端。
- `packages/api/gateway`、`packages/api/session-controller`、`packages/client/connection`、`packages/client/remote-connection`：统一事件模型、错误语义与权限投影，本地 IPC 与远程传输复用同一业务语义。
- `packages/client/ui-*`（75 共享客户端包）与 `packages/client/modules` 为 `delta-ui` 收敛提供现成基础，无 Electron 依赖（切片 1 已验证）。

## 结论与边界

统一产品 API 的业务/事件/传输语义已由 305 项真实契约测试验证通过，未建设第二套 API 或协议模块。

尚未执行：共享 UI 浏览器响应式实测、真实 IPC 与远程安全（断线重连、撤权、越权）端到端验收（§27.12.1），保持待验状态，不以单测代替真实运行。

Next slice: **P2 `delta-ui` 收敛与三入口职责核查**。
