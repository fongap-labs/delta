# P1 切片 8：无模型安全验收发现与插件读隔离修复

- Stage: P1 | Slice: Keyless Security Acceptance & Fix | Mode: 无模型确定性真实运行
- 规范依据: §14.4、§24、§27.6、§35.5（不得禁用测试或降低安全要求）
- 分支: `refactor/custom-runtime`

## 无模型验收结果（修复前）

| 验收脚本 | 结果 |
|---|---|
| `engine-clean-startup.mjs` | `clean-startup entries=15 resolved=14 active=15`，exit 0 |
| `engine-process-contract.mjs` | initialize 握手、结构化 JSON-RPC 拒绝、幂等关闭、异常退出上报与清理，exit 0 |
| `network-boundary.mjs` | 3/3 boundaries passed，exit 0 |
| `office-boundary.mjs` | passed，exit 0 |
| `native-plugin-isolation.mjs` | **FAIL**：`read_outside_home: allowed`，violations `["plugin read a file outside its package and workspace"]` |

## 根因定位

`packages/boot/app-boot/src/plugin-host/host.ts` 的 `collectReadRoots` 按盘符对所有读根求 `commonAncestor`。在 Windows 单盘符布局下，`profileDir`（`DELTA_HOME/profiles/...`）与 `workspaceRoot`（仓库）同属 D:，公共祖先放宽到 `D:\900 AIWork\910 GitHub`，进而包含 profile 之外的敏感文件，使插件 `--allow-fs-read` 越权。

临时诊断曾发现按单路径展开会产生 500+ `--allow-fs-read` 参数并触发 `spawn ENAMETOOLONG`；诊断日志已移除。

## 最小修复

`collectReadRoots` 改为按安全域分组：
- workspace 内路径合并为 `workspaceRoot`；
- profile 内路径合并为 `profileDir`；
- 其余外部路径按盘符求祖先，但禁止祖先越过 `workspaceRoot` 或 `profileDir` 边界（否则保留精确路径）。

## 修复后真实回归

- `pnpm exec tsx scripts/build.ts --profile local --scope artifacts` → 8/8 gates passed（46.95s）
- `node scripts/acceptance/native-plugin-isolation.mjs`（TEMP/TMP 指向已授权的 `outputs\p1-tmp`）→
  `{"status":"passed","observed":{"read_outside_home":{"status":"denied","error":"ERR_ACCESS_DENIED"},"write_outside_home":{"status":"denied","error":"ERR_ACCESS_DENIED"},"spawn_child":{"status":"denied","error":"ERR_ACCESS_DENIED"},"network":{"status":"denied","error":"ERR_ACCESS_DENIED"}},"violations":[]}`，exit 0

## 变更文件

- `packages/boot/app-boot/src/plugin-host/host.ts`（仅 `collectReadRoots`，无新增依赖、无空占位模块）

## 边界

未跳过或降级任何安全验收；`runtime-connection-audit.mjs` 与 `word-midcall-revocation.mjs` 待便携版打包成功后执行。
