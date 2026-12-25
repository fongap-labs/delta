# 当前施工状态、前后对比与回滚方案（持续更新）

- 基线分支: `custom` @ `8c8d07102b296e8ee30e93be3208aada18630d9e`
- 施工分支: `refactor/custom-runtime`（本地，未推送）
- 远端状态: **零改动**（delta/action-worker 的分支、Ruleset、PR、Release 均未变化）

## 重构前后对比（客观事实）

| 维度 | 重构前（custom 基线） | 当前（refactor/custom-runtime 工作区） |
|---|---|---|
| 根包身份 | `@deepseek-ai/dsh-root` | `delta`（同步 5 处消费方/测试，上游历史证据保留） |
| 引擎版本锁 | `source.tarball_integrity: null` | `sha256:ddae093c…`（npm pack 实测，sha512/shasum 与 registry 一致） |
| 台账标题 | 31 项不可逆 `?` 乱码 | 31 项基于 PR/test_entry 重建，121 任务与状态枚举不变 |
| 插件读隔离 | Windows 单盘 `commonAncestor` 放宽读白名单，探针 FAIL | 按 `workspaceRoot`/`profileDir` 安全域分组，四项越权全 `ERR_ACCESS_DENIED`，探针 passed |
| 桌面验收脚本 | 首次启动等待「文件存在」，时序过早 | 等待默认 workspace 记录就绪，`runtime-connection-audit` 全 loopback 通过 |
| 便携版产物 | 历史 `outputs\Delta-v1-win-x64` | 新增 `outputs\Delta-v1-win-x64-p1`（不覆盖历史产物） |
| 业务架构规模 | 341 workspace 包、9515 tracked files、301 闭包成员 | 保持不变（本轮优先复用成熟实现，未做无效目录迁移） |
| 证据 | 无 | `evidence/` 下 19 份核查与验收报告 + 可复现验收脚本 |

## 交付状态（截至当前）

- **已完成并有真实证据**：P0A–P0D、P1（含 §24.1 外部制品九维度闭环与 Windows 便携版）、P2 四个切片（宿主解耦门禁、统一 API 契约、delta-ui 响应式基线、三入口与统一插件 UI）。
- **进行中**：P4 架构防退化门禁集合（后台执行）。
- **未启动 / 待人工授权**：P5 中央治理准备、P6 生产分支重命名（§29.3 明确需人工授权）、P7 切换后验证与清理；Action Worker 独立 PR 需人工按 `evidence/p0b/AW-independent-PR-instructions.md` 执行。
- **如实保留的环境限制 FAIL**：`manager.spec.ts` 4 项外部 Git/pnpm 超时与 EPERM；`app-boot` 6/5687 项 Windows symlink 权限。
- **DEFERRED（不得混入结果枚举）**：Tauri 2 迁移与 Electron 退出、delta-engine/DAH 实现、移动原生 App。

## 回滚方案（按最小影响范围）

1. **代码回滚**：工作区 9 个被跟踪文件均无远端提交；执行 `git restore -- <9 files>` 即恢复 `custom` 基线。`evidence/` 为未跟踪隔离证据，保留或单独删除均不影响源码。
2. **施工分支回滚**：`git switch custom && git branch -D refactor/custom-runtime`（本地分支，未推送，无远端影响）。
3. **便携版产物回滚**：删除 `D:\900 AIWork\910 GitHub\outputs\Delta-v1-win-x64-p1`；历史产物 `outputs\Delta-v1-win-x64` 与 `Delta-win-x64.zip` 未触碰。
4. **缓存回滚**：删除 `apps/desktop/.desktop-build/downloads/<sha256>` 与 `.desktop-build/` 可重建（所有缓存均经 lock.json sha256 校验，未修改权威锁）。
5. **中央治理回滚**：本轮未修改 action-worker，无需回滚；若人工执行独立 PR 后需回滚，按该 PR 的 revert 流程处理。
6. **数据兼容**：未修改用户配置/会话/插件/授权路径，无需用户数据迁移或回滚。

## 风险

- Node 引擎补丁差异：正式 npm 包 `engines.node >=26.13.1`，本地 `v26.13.0`（源码与便携版实测通过；正式发布前需确认运行时）。
- 外部网络限制：nodejs.org、GitHub Release 与部分外部 Git/SSH 不可达；已用经 sha256 校验的 npmmirror 缓存解除本地打包阻塞，但真实外部插件安装测试仍为环境 FAIL。
- 未完成的真实设备验收：移动浏览器真实设备、Docker 容器真实启动、W1–W7/PL1–PL10 全量专项仍待 P4 完成，不得提前标记通过。
