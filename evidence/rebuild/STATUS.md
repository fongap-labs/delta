# 产品纯净基线重建状态

基线：`0dd5d4eaca6f390db1094e3470da1a8062e4b0cf`，#535 已合并。历史审计中的 KEEP/EXTEND 建议不再适用；仅保留规则和验收依据。

| 阶段 | 证据与状态 |
|---|---|
| P0 | 已固化基线指标、上游处置决策、裁剪角色、安装脚本审批和既有发布合同；旧文档仅作为历史规则依据 |
| P1 | 候选树删除旧 apps/packages/vendor/native、混合 workspace、依赖锁、旧构建与产品测试，不归档旧源码；中央治理保留 |
| P2 | 官方 npm 制品 SHA-256/512 校验通过；隔离依赖解析通过（737 节点），忽略全部生命周期脚本安装成功（665 包，约 822 MiB 文件系统占用）；隔离启动尝试被 bwrap NETLINK_ROUTE 权限阻断，未在无网络隔离环境执行上游代码。生产装配未验证 |
| P3 | BLOCKED：官方完整依赖图含既往明确拒绝的实验/隐私包，必须完成裁剪和权限边界后才能装配 |
| P4 | NOT RUN：产品层、适配器和 UI 未交付 |
| P5 | NOT RUN：Windows、Headless、Docker、macOS、安装包、中央发布门禁未验收 |

不将未构建中间状态合入 main；不降低原有中央 CI 与发行验收。原有测试仅可经新架构独立验证再替换，不把静态清理当作产品可用。


## R0–R2 依赖事实

从官方 npm 隔离解析锁重算依赖与 peer dependency 可达性（含 optional；缺席的平台可选项单列）：

| 入口 | 依赖节点 | 既往 REJECT |
|---|---:|---:|
| 官方 CLI | 737 | 37 |
| base | 440 | 6 |
| ACP app | 88 | 0 |
| Headless | 103 | 0 |
| Web app | 460 | 7 |

ACP app 与 Headless 都叠加官方 base profile，因此其单包闭包的 0 REJECT 不代表完整运行装配无禁包。base 对 session-log-deepseek、plugin-package-inventory-deepseek、otel、session-telemetry-otel、command-feedback 有实际默认装配；llm-deepseek 编译入口调用匿名身份生成器。这些均须移除依赖和实际装配，不能只设环境开关。未通过隔离启动及动态权限、网络验证前，不采用不可验证的 R2 patch。

## 既有中央执行入口与限制

- 当前中央 main `f717dc88d72f092f9f880da7f7e36aeb40ac6479`，公开仓库普通 PR 的 Linux 路径为 central-ci-dispatch → central-ci-sandbox → execute-linux-ci.ts。可信执行清单已声明 `node {target_root}/scripts/delta-verify.mjs --ci`，本候选只在这个入口增加证据探针，探针成功仍保留整体 CI 阻断。
- 现有公共 fallback 的 changed-path capture 上限为 64 KiB；本地重建 diff 的已有文件路径输出为 491,660 bytes，不能确认当前中央流程可到达探针。需先以不放宽安全门禁的方式修订中央缓冲策略。
- 现有 runner-isolation-canary 仅支持合成隔离测试及 Windows public source capacity；不能当作官方 Runtime Linux 探针。现有 DSH 上游候选验证与旧工作区 SDK 构建耦合，不代替 npm R0 隔离。
- central-ci-sandbox 的 Bubblewrap 安装步骤只面向 private Linux。公开 runner 的完整网络和文件隔离能力未实测；不得修改系统 AppArmor 禁用限制或在隔离失败后裸跑。
- 施工分支 PR [#539](https://github.com/fongap-labs/delta/pull/539) 保持草案，禁止自动合并或发布。候选已同步 Delta main `01d3729668d9129ead8fbe817a8815d4206884d6`（#538 完整 PR 通知契约）；本轮中央治理实际确认草案不会触发自动合并。

中央前置的最小通用修复建议：`scripts/execute-linux-ci.ts` 中现有 manifest 的公开路径无条件获取完整 diff，其目的仅判定单文件 manifest bootstrap。先使用 `git diff --quiet --no-ext-diff --no-renames <base> <head> -- .github/execution-manifest.json`，退出 0（未变）直走现有 trusted manifest command；退出 1（变更）保留原完整变更列表/单文件校验；异常退出拒绝。补中央现有 `tests/execute-linux-ci.test.ts` 大量文件、manifest 未变/修改以及异常负例，既不提高权限也不放宽 gate。本施工分支不修改中央文件。

既有 `scripts/run-private-linux-ci.ts` 要求 TARGET_PRIVATE=true，采用 user/pid/ipc/uts namespace（安装依赖仍需网络）而非完整断网。不能借用私有入口或假标公开仓库为私有。公开候选 probe 自行清空 env、只读 mount、全 namespace，bwrap 功能预检不通过则失败。现有中央契约测试及旧 Delta 上游候选脚本存在 sysctl 降低 AppArmor userns 限制的步骤；不采用此方式。

P3–P4 仅完成 [实际文件证据、最小 Patch 候选及独立产品契约的验收准备](P3-P4-PREPARATION.md)，未引入产品源码。


## 中央验证执行证据（2026-12-26）

- 首次中央 PR Governance [51934087137](https://github.com/fongap-labs/action-worker/actions/runs/51934087137) 因 11 项历史 Patch 文件版本名被隐私邮箱规则识别而拒绝；历史 Patch 清单改为独立 package/version/sha256，并保留固定基线原映射位置，不修改门禁。
- 第二次中央 PR Governance [51934665255](https://github.com/fongap-labs/action-worker/actions/runs/51934665255) 通过，自动合并步骤跳过；Central CI [51934766583](https://github.com/fongap-labs/action-worker/actions/runs/51934766583) 真实执行，安全检查通过，Linux job `160571960735` 在运行时探针之前因 `Trusted Linux CI manifest changed paths are unavailable.` exit 65 停止，证实大规模删除时的旧 64 KiB 缓冲缺陷。
- 中央通用修复 [Action Worker #2932](https://github.com/fongap-labs/action-worker/pull/2932) 已合入 `d1607fae2ed1c4549d8fdaac4c4110899d1c8a93`。最新同步主线后的 [51934709074](https://github.com/fongap-labs/action-worker/actions/runs/51934709074) Security、Change governance、Static analysis、Contract tests、Real private sandbox integration、validate-merge 均通过。仅未修改 manifest 时跳过无需的全量路径读取；修改 manifest 与异常状态仍失败关闭。
- 本次更新证据触发原有中央重新验证，保留同一执行入口、完整 namespace 检查及总体验收阻断；不能把中央修复合并等同于 DSH 隔离启动通过。P2 仍 BLOCKED，P3–P5 尚未开始实施。

## 中央执行器与项目测试包边界（2026-12-26）

- [51935346400](https://github.com/fongap-labs/action-worker/actions/runs/51935346400) 已实际检出含 #2932 的中央 SHA `d1607fae2ed1c4549d8fdaac4c4110899d1c8a93`，安全通过，但 Linux job `160573767321` 仍在探针之前 exit 65。精确原因是 `prepare-test-pack.ts` 将 aw 工作树切换至目标固定测试包 `16acebbeedc7b0363c3b5a3cc4261b14e0074995`，随后从 aw 内启动旧中央执行器。目标 main、head、不可变 PR merge SHA 的执行清单 blob 一致，非清单改变或浅克隆问题。Windows job `160573767189` 在 product-policy 阶段真实返回 BLOCKED/1，阻止未验收产品进入 main。
- 中央根因修复 [#2934](https://github.com/fongap-labs/action-worker/pull/2934) 已按正式门禁合入 `69dea024e59e1ad25c145da12561c7db9fea3450`。最新同步主线 [51936604025](https://github.com/fongap-labs/action-worker/actions/runs/51936604025) 强制检查通过；实际 108 项相关本地回归通过。中央当前受信工作树与项目精确版本测试包独立，未改变安全规则、权限、隔离或项目 pack pin。
- 本 PR 当前由仓库维护者标为 ready 并启用自动合并，但全局 `--ci` 仍强制失败关闭；未取得 P2 原生隔离启动证据和 P3–P5 真实验收前不得合并。此次只追加真实证据，复用现有中央重新验证入口，不改变合并状态或门禁。
