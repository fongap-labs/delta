# P1 切片 4：真实 CLI Runtime 启动与 profile 装配基线

- Stage: P1 | Slice: CLI Runtime Smoke | Mode: 真实只读运行（未调用模型、未发起外部网络任务）
- 规范依据: §24、§18.3、§27.12.1（Headless 无 GUI 依赖）
- 环境: Windows 11 LTSC 26100；Node v26.13.0；pnpm 11.29.1；分支 `refactor/custom-runtime`

## 真实运行结果（退出码 0）

| 命令 | 结果 |
|---|---|
| `pnpm exec tsx apps/cli/src/bin.ts --version` | `0.3.0-rc.5`（exit 0） |
| `pnpm exec tsx apps/cli/src/bin.ts --help` | `Usage: dsh [--profile] <name> [options] [app-args...]`，列出 `--dump-config`、`--profile` 等（exit 0） |
| `pnpm exec tsx apps/cli/src/bin.ts --profile web --dump-config` | 输出 1307 行组合 profile 配置树，含 tool-plugin-manager / tool-plugin-market / dsh-base 等（exit 0） |
| `pnpm exec tsx apps/cli/src/bin.ts --profile headless --dump-config` | 输出 410 行 headless profile 配置树（exit 0） |

## 结论与边界

- Headless 入口 `--version` 与 web/headless profile 装配、退出清理在当前 Node v26.13.0 下真实通过；未引入 Electron/GUI/WebView 运行时依赖（源码入口层实证）。
- P0C 记录的正式 npm 包 `engines.node: ^24.22.3 || >=26.13.1` 与本地 `v26.13.0` 差异依然存在：源码入口可运行不代表正式 tarball 打包/发布无需处理引擎约束，须在 P1 打包切片中确认或升级运行时。
- 本切片**不满足** P1 全部退出条件：尚未验证真实模型会话、工具调用、权限批准/拒绝、真实取消、异常退出清理、统一插件样本闭环与最小 Windows Electron 便携版打包（§24）。后续切片继续推进，不得宣告 P1 完成。
