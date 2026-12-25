# P1 切片 2：Delta 自有根包身份

- Stage: P1 | Slice: Delta Root Identity | Mode: 本地受控修改
- 规范依据: §18、§7.9、§24
- 分支: `refactor/custom-runtime` @ `8c8d07102b296e8ee30e93be3208aada18630d9e`

## 修改（最小同步，保留上游历史证据）

| 文件 | 变更 |
|---|---|
| `package.json` | `"name": "@deepseek-ai/dsh-root"` → `"delta"`（移除派生型根包身份） |
| `scripts/release/families.ts` | `WORKSPACE_ROOT_PACKAGE` → `'delta'` |
| `packages/boot/plugin-manager/src/official-install-target.ts` | 源码安装根标记接受 `delta` 或上游历史 `@deepseek-ai/dsh-root` |
| `packages/preset/agent-preset/tests/skills.spec.ts` | 根 package.json 断言更新为 `name: 'delta'` |
| `packages/preset/agent-preset/skills/dsh-doc/references/locate-docs.md` | 文档更新为 `delta`，保留上游历史标记说明 |

- 未修改 `scripts/acceptance/upstream-decisions.json`、`upstream-surface.json`、`scripts/publish-npm-baseline.ts` 与 `scripts/verify-dsh-package-licenses.spec.ts`：它们记录或校验**上游 DSH 发布基线**，其 `@deepseek-ai/dsh-root` 属历史上游身份，不随 Delta 根身份变更（§4.5 历史事实不可覆盖）。

## 验证（真实输出）

- `pnpm exec tsx engine/build.ts` → check 通过
- `pnpm exec tsx engine/closure.ts` → `301 members ... 49 external dependencies`
- `node scripts/delta-task-verify.mjs --validate` → `121 tasks verified`
- `pnpm exec vitest run scripts/release/families.spec.ts` → `1 passed (40 tests)`
- `pnpm exec vitest run packages/boot/plugin-manager/tests/official-install-target.spec.ts packages/boot/plugin-manager/tests/manager.spec.ts packages/preset/agent-preset/tests/skills.spec.ts scripts/verify-dsh-package-licenses.spec.ts` → **4 files passed, 226 passed / 3 skipped；`manager.spec.ts` 4 failed**
- 4 项失败根因实测：`Test timed out in 5000ms`（真实 Git/pnpm 安装外部 `github:acme/connected`）+ Windows 临时目录句柄清理 `EPERM`，属外部网络/超时环境限制，与根包身份无关，**如实标记为 FAIL，未跳过或伪造通过**。

## 未闭环项

- P1 前述最小基础模块、ACP Adapter、真实会话/安全拒绝/插件闭环、最小 Windows Electron 便携版打包与统一产品 API 闭环尚未完成，P1 退出条件未满足。
