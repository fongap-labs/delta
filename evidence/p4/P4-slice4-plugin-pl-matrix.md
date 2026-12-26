# P4 切片 4：PL1–PL10 统一插件专项证据映射

- Stage: P4 | Slice: Unified Plugin PL1–PL10 | Mode: 真实测试与无模型运行汇总
- 规范依据: §27.7、§8

## PL1–PL10 真实证据映射

| 编号 | 验收内容 | 真实证据 |
|---|---|---|
| PL1 | 同一发现/注册机制 | P1-slice10 外部 npm 样本经 `runProfilePnpm` + `cordis.patch.yml` 发现注册；`custom-plugin-inventory` 341 包匹配冻结基线 |
| PL2 | 同一生命周期契约 | plugin-manager 生命周期 152/152；P1-slice10 真实安装/启用/停用/移除 |
| PL3 | 同一安全策略与授权 | `native-plugin-isolation` 四项 `ERR_ACCESS_DENIED`；ACP 审批与权限预设 54/54；安全拒绝基线 217/217 |
| PL4 | 来源不决定权限/启用 | P1-slice10 官方 npm 插件从 profile 层解析且无宿主特权授予；无来源分治分支 |
| PL5 | 按需装配/加载/清理 | `engine/closure.ts` 301 成员；W6-slim 精简运行；P1-slice10 `pnpm remove` 真实 reconciliation |
| PL6 | 版本/依赖/兼容性可追溯 | `versions.spec.ts`、`plugin-reference.spec.ts`、`operation-logs.spec.ts` 18 passed / 1 failed（Windows symlink 权限，如实 FAIL）；`versions` 与清单 |
| PL7 | 插件故障不无控制扩散 | `diagnostic.spec.ts`、`bundle-detail.spec.ts`、`tools.spec.ts` 故障保留与错误码测试；`boot` 启动审计隔离告警 |
| PL8 | 更新/失败/回滚正确 | `operations.spec.ts` 安装/撤销/修复失败用例；P1-slice10 真实 install/remove |
| PL9 | 无重复管理系统或运行时 | `entry-reuse` 108 ACP 行共享 106、core-missing=none；`verify-package-boundaries` 0 私有跨包导入 |
| PL10 | 三形态插件管理语义一致 | 统一插件管理 UI 366/366；统一产品 API 契约 305/305；桌面 `runtime-connection-audit` 与 `word-desktop-entry` 真实运行 |

## 如实记录

- `plugin-reference.spec.ts` 1 项因 Windows `symlinkSync(..., 'dir')` 权限失败（与 app-boot 6 项同源环境限制），标记 FAIL、未跳过。
- 真实移动浏览器设备实测（§27.12.1）尚未执行，不得以视口/模拟器测试冒充；PL10 的跨形态一致性以真实桌面运行 + 契约测试为证据，Web/Docker 浏览器端真实交互仍待验。
