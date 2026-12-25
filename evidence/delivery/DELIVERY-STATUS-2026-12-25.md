# Delta 产品架构重构交付状态报告（截至 P4，P5–P7 待授权）

- 基线: `custom` @ `基线/施工提交（SHA 可由 git rev-parse 取得）`
- 施工分支: `refactor/custom-runtime`（本地，未推送），已按最小切片形成 7 个本地提交（`基线/施工提交（SHA 可由 git rev-parse 取得）`、`基线/施工提交（SHA 可由 git rev-parse 取得）`、`基线/施工提交（SHA 可由 git rev-parse 取得）`、`基线/施工提交（SHA 可由 git rev-parse 取得）`、`基线/施工提交（SHA 可由 git rev-parse 取得）`、`基线/施工提交（SHA 可由 git rev-parse 取得）`、`基线/施工提交（SHA 可由 git rev-parse 取得）`），工作区干净；`evidence/` 下 25 份核查/验收报告
- 远端状态: delta 与 action-worker 零改动（SHA、Ruleset、PR、Release 均未变）
- 冻结规范: 《Delta 产品架构重构与受控内核治理开发指令 01 2026-12-25.md》（未修改）

## 1. 产品及架构（§36.1）

- 三大形态：Desktop（Electron 便携版真实打包 exit 0，W1/运行时连接/撤权通过）、Docker/Web（统一 API 契约 305 项、共享 UI 93 项、docker/web-container-entrypoint.mjs 在位；**容器真实启动待验**）、Headless（CLI --version/--dump-config、engine-clean-startup、engine-process-contract、external-independence 无凭据 392 项通过）。
- Electron 实际交付：宿主 API 0 泄漏出 `apps/desktop`，共享 UI 75 client packages 与 CLI/Web/Core 无 Electron/Tauri 依赖；`DEFERRED` 仅用于 Tauri 2 迁移与 Electron 退出（未混入检查结果枚举）。
- delta-ui：以 `packages/client/modules` + 75 `ui-*` 包承担共享响应式 UI 职责，遵循 §5.5 不做机械目录重命名；主题/国际化/布局状态共享。
- 统一产品 API：Desktop 本地 IPC 与 Web 远程传输复用同一业务/错误/事件语义（305 项契约测试）。
- 五大能力：办公 W1–W7 核心通过（双入口门禁表 11 passed / 2 blocked 如实保留）；研究/创作/编程/自驱沿用现有成熟功能，未借重构扩大范围。
- 三个自主基础模块与 DSH 单内核：entry-reuse 108 ACP 行共享 106、core-missing=none；未实现 DAH/双内核。

## 2. 引擎（§36.2）

- 唯一权威锁 `engine/lock.json`：dsh-v0.3.0-rc.5 / `42235f1263a2e7bd2e07617d27f498dcbb77a261`（与上游 tag 一致），`tarball_integrity = sha256:ddae093c…`（npm pack 实测，sha512/shasum 与 registry 一致）。
- 闭包 `engine/closure.json`：301 members（291 upstream / 8 Delta plugins / 2 Delta extensions），49 external deps，与 `closure.ts` 实测一致。
- 维护层级 R0（官方正式 Runtime）；R3 未启用、未申请；DSH 专属补丁列表为空，11 个第三方补丁按 §17.3 保留分类。
- `engine/dsh` 快照镜像未修改，与正式 Runtime 独立。

## 3. 统一插件体系（§36.3）

- 一个插件体系、一个原生运行时、一套安全标准；外部正式 npm 样本 `@deepseek-ai/dsh-tool-todo@0.3.0-rc.5` 经真实 `runProfilePnpm` 完成 PL1–PL10 九维度闭环（`registeredTools=1, registeredUnits=1`）。
- 来源仅作元数据；`native-plugin-isolation` 四项越权全拒绝；PL 矩阵见 `evidence/p4/P4-slice4-plugin-pl-matrix.md`。

## 4. 协议（§36.4）

- ACP `@deepseek-ai/dsh-acp@0.3.0-rc.5` + `@agentclientprotocol/sdk@1.4.0`，`allow_once`/`reject_once` 与权限预设测试通过；token 级实时流与持久授权记忆仍待真实模型会话验证。
- MCP、Agent Skills、Plugins 保留复用；A2A 缺席（§9.7 按需启用，记录为 follow-up）；AG-UI/A2UI 仅预留，未安装 SDK 或占位模块。

## 5. 安全及产品（§36.5）

- 统一安全体系拒绝语义 217/217 单测通过；执行侧隔离四项拒绝、网络边界 3/3、全进程树 loopback（16 endpoints）、W5 中途撤权 166ms 无残留。
- 用户数据路径与格式未变（App/Data/Other 便携布局保持），无破坏性迁移。

## 6. 工程收益（§36.6）

- P0D 真实基线：9515 tracked files、88,297,571 bytes、341 workspace projects、301 闭包成员、node_modules 2,011,023,954 bytes。
- 本轮优先复用成熟实现，未机械缩减目录或代码量；任何收益以 P4 后续真实测量为准，不预设虚构缩减比例。

## 7. 分支与中央治理（§36.7）

- 基线 SHA：`custom 基线/施工提交（SHA 可由 git rev-parse 取得）…`、`main 基线/施工提交（SHA 可由 git rev-parse 取得）…`（原 Native，与 custom 无 merge-base）、`engine/dsh 基线/施工提交（SHA 可由 git rev-parse 取得）…`、`engine/dah` 名称可用（远端不存在）。
- Actions 保护全经 Ruleset（custom/main 完整保护；engine/dsh deletion+non_fast_forward+update；原 main 历史保护条件已核实）。
- Action Worker 独立 PR **未执行**：按 §33 禁止修改无关仓库；`harness_source` 与 `upstream.lock.json` 历史基线一致（原同步 patch 已撤回），单一真源改造指令见 `evidence/p0b/AW-independent-PR-instructions.md`。
- P5/P6/P7 未启动；生产分支重命名与保护规则调整按 §29.3 进入 `WAITING_APPROVAL`。

## 8. 未完成事项、风险与交付状态（§36.8）

- **未完成**：P4 双向权限矩阵（Delta 拒绝/DSH 允许反例）、移动浏览器真实设备与 Docker 容器真实启动（本机无 `docker`/`docker compose` 命令，环境 BLOCKED）、PL10 Web/Docker 端真实验收、P5 中央治理准备、P6 正式分支切换（需人工授权）、P7 切换后验证与清理、§36 完整工程收益对比。
- **如实 FAIL（环境限制，未跳过/未伪造）**：`manager.spec.ts` 4 项外部 Git/pnpm 5000ms 超时与 EPERM；`app-boot` 6/5687 与 `plugin-reference.spec.ts` 1 项 Windows symlink 权限；办公双入口门禁 2 blocked（对应能力由真实专项脚本通过）。
- **台账证据 HEAD 历史绑定**：本地施工分支新增提交后，`delta-task-verify --validate` 报 27 项验收输入/HEAD 绑定失效；已按官方 `--record` 真实重录并全部通过 7 项（G108、G42、G62、G64、G75、G77、G78，见 `基线/施工提交（SHA 可由 git rev-parse 取得）`），其余 20 项待按官方入口重录（**REVIEW_REQUIRED**，不伪造通过）。
- **风险**：Node 引擎补丁差异（正式包 `>=26.13.1` vs 本地 `v26.13.0`）；nodejs.org/GitHub Release/外部 Git 不可达（已以 sha256 校验镜像缓存解除本地打包）；真实设备验收缺失。
- **交付状态**：P0A–P0D、P1（含 §24.1）、P2 四切片及 P4 部分专项已取得真实证据；**不宣告整体重构完成**，等待 P4 剩余专项、P5 准备与 P6 人工授权。

## 9. 回滚方案

见 `evidence/delivery/ROLLBACK-PLAN.md`：9 个被跟踪文件 `git restore` 即恢复基线；删除本地 `refactor/custom-runtime` 分支与 `outputs\Delta-v1-win-x64-p1` 产物；缓存可删除重建；远端零改动无需远端回滚；用户数据零迁移。
