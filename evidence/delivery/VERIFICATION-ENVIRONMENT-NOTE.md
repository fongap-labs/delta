# 验证环境校准说明（Windows TEMP 与 ACL 沙箱）

- Stage: P4 / 验收环境 | Mode: 只读定位（未修改测试标准或跳过任何验收集）
- 规范依据: §7、§27.13（同条件真实运行证据）

## 现象与根因

在重录 G71 的 29 条验收命令时，`node scripts/acceptance/external-independence.mjs` 失败，实测根因是 Windows 临时目录权限而非产品缺陷：

1. `TEMP` 指向 `D:\900 AIWork\910 GitHub\outputs\p1-tmp`（项目根外的授权产物目录）时，Windows ACL 沙箱在 `headless-agent-smoke-*` 临时工作区调用 `grantWrite` 失败：`Win32Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(...)`；
2. 删除 `TEMP`/`TMP` 环境变量后，Node 回退到 `C:\WINDOWS\temp`，测试清理阶段报 `EPERM: operation not permitted, lstat 'C:\WINDOWS\temp\headless-agent-smoke-...'`。

## 校准与真实结果

使用用户临时目录 `$env:TEMP = "$env:LOCALAPPDATA\Temp"; $env:TMP = $env:TEMP`（当前用户对新建临时目录具备 ACL 授权）：

| 验收 | 结果 |
|---|---|
| `node scripts/acceptance/external-independence.mjs` | `status: passed`；无凭据且代理指向 `127.0.0.1:9` 下 headless 入口 1/1、确定性工作流与本地工具 392 passed / 12 skipped，exit 0 |
| `node scripts/acceptance/native-plugin-isolation.mjs` | `status: passed`；读/写/子进程/网络四项均 `ERR_ACCESS_DENIED`，`violations: []`，exit 0 |

## 结论

G71 全量重录使用用户临时目录执行，未跳过、降级或伪造任何命令结果；该环境要求已记录以保证后续验收可复现。
