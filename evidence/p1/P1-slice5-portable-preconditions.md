# P1 切片 5：Windows 便携版打包前置条件与执行边界

- Stage: P1 | Slice: Portable Packaging Preconditions | Mode: 只读核查（未执行打包）
- 规范依据: §18.1、§18.5、§24、§27.12.1

## 核查结果

- 打包入口：根 `package.json` `package:desktop:portable` → `apps/desktop/scripts/package-delta-portable.mjs`，支持 `DELTA_OUTPUT_DIR`、`DELTA_REPLACE_OUTPUT` 与 `AW_PACKAGE_*` 环境变量；产物契约 `App/Data/Other` + `Delta.exe`/`Delta.cmd`。
- 构建目标：`desktopTargetBuildPaths('win-x64')` 使用 `apps/desktop/.desktop-build/`（项目根内）。
- **执行边界冲突**：`package-delta-portable.mjs:14` 将 `outputsRoot` 固定为 `resolve(repositoryRoot, '..', '..', 'outputs')`（即 `D:\900 AIWork\910 GitHub\outputs`，位于当前指定项目根目录之外），且第 91–93 行强制校验 `output must stay under outputs/`：
  - 即使设置 `DELTA_OUTPUT_DIR` 也无法指向项目根内目录；
  - 因此当前代理行为约束「所有写入、临时文件、下载及构建产物必须位于当前指定项目根目录内」下，不能真实执行该打包脚本，也不能通过修改脚本绕过（会破坏既有交付契约并扩大 P1 范围）。

## Electron 宿主隔离核查（§27.12.1，只读，已达标）

- `apps/desktop/src/main.ts:250-254`：`preload`、`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`。
- `apps/desktop/src/browser-guests.ts:87-88`：`nodeIntegration/InWorker/InSubFrames: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`、`allowRunningInsecureContent: false`。
- `apps/desktop/src/policy-test-auth.ts:79-80`：`webviewTag: false, devTools: true, spellcheck: false`。
- `apps/desktop/src/ipc.ts`：预加载桥仅暴露类型化白名单操作。

## 状态与待授权项

- **真实阻塞**：在未获准于项目根外 `outputs/` 写入构建产物前，不执行 Windows 便携版打包（不伪造通过）。
- 需要用户明确决定是否允许在 `D:\900 AIWork\910 GitHub\outputs\` 写入打包产物（该目录为仓库既有契约路径），或提供其他合规执行方式。
- 即使在获得批准后，仍需完成真实打包、DSH 进程启动/退出/清理、统一产品 API 本地与远程闭环，P1 退出条件方可成立。
