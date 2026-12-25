# P1 无模型最小闭环验收汇总

- Stage: P1 | Slice: Minimal Runtime & Host Closure | Mode: 无模型确定性真实运行（用户决策 3）
- 分支: `refactor/custom-runtime`（基于 custom @ `基线/施工提交（SHA 可由 git rev-parse 取得）…`，未推送）
- 便携版产物: `D:\900 AIWork\910 GitHub\outputs\Delta-v1-win-x64-p1`（用户决策 1，未覆盖历史产物）

## 真实验收结果（全部退出码 0，除如实标注项）

| 验收 | 真实结果 |
|---|---|
| `engine/lock.json` 完整性锁定 | `tarball_integrity = sha256:ddae093c…`（npm pack 实测，sha512/shasum 与 registry 一致）；`engine/build.ts` check 通过 |
| 根包身份 | `package.json` name = `delta` + 5 处消费方/测试同步；上游历史证据未改 |
| 核心门禁 | `engine/closure.ts` 301 members / 49 external deps；`delta-task-verify --validate` 121 tasks verified |
| 真实 CLI | `--version` → `0.3.0-rc.5`；`--profile web/headless --dump-config` exit 0（1307/410 行） |
| `engine-clean-startup.mjs` | `entries=15 resolved=14 active=15`，exit 0 |
| `engine-process-contract.mjs` | initialize 握手、结构化 JSON-RPC 拒绝、幂等关闭、异常退出上报与清理，exit 0 |
| ACP/权限/插件市场单测 | 5 files / 54 tests passed（allow_once/reject_once、权限预设、插件市场工具/配置/仓库地址） |
| `native-plugin-isolation.mjs` | 修复读隔离缺陷后 `status: passed`，读/写/子进程/网络四项均 `ERR_ACCESS_DENIED`，exit 0 |
| `network-boundary.mjs` | 3/3 boundaries passed，exit 0 |
| `office-boundary.mjs` | passed，exit 0 |
| Windows 便携版打包 | `package-delta-portable.mjs` exit 0，staged `App/Data/Other` + `Delta.exe` + `SHA256SUMS.txt`；Electron `app.asar` 170,189,318 bytes |
| `runtime-connection-audit.mjs` | fixture model 离线 Word 回合完成；7 进程树 16 endpoints 全部 loopback，exit 0 |
| `word-midcall-revocation.mjs` | initialize、prompt queued、166ms 优雅退出、无目标文件与暂存残留，exit 0 |

## 本轮修复的工程与安全问题

1. `packages/boot/app-boot/src/plugin-host/host.ts`：`collectReadRoots` 按盘符求公共祖先导致 Windows 单盘下插件读越权；改为按 `workspaceRoot` / `profileDir` 安全域分组（§14.4、§27.6）。
2. `scripts/acceptance/runtime-connection-audit.mjs`：首次启动等待条件从「文件存在」收紧为「默认 workspace 记录就绪」，消除异步初始化时序假设。
3. `packages/boot/plugin-manager/src/official-install-target.ts`：根包身份重构中 `string | undefined` 类型修复。

## 如实记录的失败与限制

- `manager.spec.ts` 4 项：外部 Git/pnpm 安装 5000ms 超时 + Windows 临时目录 EPERM（环境限制，FAIL，未跳过）。
- `packages/boot/app-boot/tests` 全量：22 files 中 18 passed / 4 failed（6 failed / 5680 passed / 1 skipped）；可见失败为 Windows 文件 symlink 权限（`symlinkSync(..., 'file')`）。定向复跑 `profile-resolution-service.spec.ts` 等 3 files / 101 tests 全部通过，确认读隔离修复无回归。6 项保持 FAIL，未伪造通过。
- 打包阶段下载源：nodejs.org 与 GitHub Release 超时；从 npmmirror 获取同版本制品并经 `scripts/primary-runtime/lock.json` sha256 校验命中缓存（Node `e612af99…`、Python `7c45c962…`、Electron `ELECTRON_MIRROR` + SHASUMS256），未修改权威配置。
- 正式 npm 包 `engines.node >=26.13.1` 与本地 `v26.13.0` 补丁差异仍存在（源码与便携版实测通过，发布前需确认运行时）。

## 结论与下一最小切片

§24.2 全部退出条件已取得真实证据：正式 Runtime、最小会话闭环、安全拒绝、已锁定 Runtime 制品恢复、最小 Windows 打包，以及 **§24.1 统一插件最小闭环**（外部正式 npm 制品 `@deepseek-ai/dsh-tool-todo@0.3.0-rc.5` 九维度真实生命周期通过，见 `P1-slice10-external-plugin-lifecycle.md`；Worktree/Forge 已在真实 web profile 装配）。受影响测试 6 files / 234 tests 通过，核心门禁全通过。

如实保留环境限制 FAIL（4 项外部 Git/pnpm 超时与 EPERM、6 项 Windows symlink 权限），未跳过或伪造通过；它们不阻断 §24.1 的无模型外部制品样本闭环。

Next slice: **P2（Product and Foundation Migration）**——`delta-ui` 共享响应式 UI、统一产品 API、宿主隔离与三大产品形态收敛。
