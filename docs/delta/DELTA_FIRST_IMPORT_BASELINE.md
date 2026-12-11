# Delta 首版实施：基线与已发现事项

> 日期：2026-11-23。本文记录首轮实施前盘点和导入事实；当前开发与产品验收状态见[持续开发计划](DELTA_V1_DEVELOPMENT_PLAN.md)与[能力矩阵](DELTA_CAPABILITY_MATRIX.md)。

## 已固定的本次分析输入

| 对象 | 不可变提交 |
|---|---|
| Harness 候选分析版本 | [Harness 提交](https://github.com/deepseek-ai/deepseek-harness/commit/4b399c39a6d1479cd84ca591b4d7c88e24d38a96) |
| Delta 当前 main | [Delta 提交](https://github.com/fongap-labs/delta/commit/96d36e875dcd24a28926b9993843ddac9ed11a8f) |
| Action-Worker 当前 main | [Action Worker 提交](https://github.com/fongap-labs/action-worker/commit/69c53505ad4fd83fe12092986fdc49eaa9424119) |

三个源码副本已分开存放在工作区，Harness 未导入 Delta 仓库。候选 SHA 是本次盘点输入，不表示已通过产品或法务验收，也不排除实施中经明确记录后重新锁定。

## 真实源码发现

1. `apps/desktop-host/package.json` 直接依赖 `@deepseek-ai/dsh`、Cordis、账号及插件管理器。应先区分 CLI 内部依赖与用户命令，不能删除整个 CLI 包。
2. `packages/bundle/base/cordis.patch.yml` 包含会话遥测装配及收集端点；配置注释称当前默认模式仅在用户明确反馈后导出。`packages/bundle/web-app/cordis.patch.yml` 包含桌面产品遥测和产品分析装配。桌面 `main.ts` 与 `welcome-backend.ts` 也有分析相关调用。上述是裁剪工作入口，不代表扫描已经覆盖所有外联或必须机械删除相关所有代码。
3. Electron `userData` 和 Host/CLI 使用的 `DSH_HOME` 是不同路径边界；只修改其中一个不能证明完整隔离。
4. 工作区配置包含 `packages/*/*`、`apps/*`、vendor 和 native 路径；新增或移动包必须同步验证工作区、构建及动态装配。
5. 对 439 个纳入静态盘点的 package.json，以 desktop、desktop-host、CLI 和 web 为入口，递归包含 dependencies、devDependencies、optionalDependencies 与 peerDependencies，得到 381 个本地包，未发现未解析的 workspace 引用。此统计是过度包含的静态上界线索，不是批准保留清单，不覆盖动态装配、资源或安装脚本，也不能证明运行闭包完整。

## 治理与环境发现

1. Action-Worker 的 `tests/packs/delta/pack.json` 当前仍以 Python/pytest 为运行入口，不能证明新 Electron/TypeScript 产品的覆盖。
2. `scripts/central-engineering-gate.ts` 和 `scripts/engineering-gate-api.ts` 现有的一次性 Delta 导入比较规则绑定[旧 Delta 基线](https://github.com/fongap-labs/delta/commit/7556dc8dfede03053e35359f2b55dd299da1f3ee)和[旧 Harness 上游](https://github.com/deepseek-ai/deepseek-harness/commit/2e39e70496aa02986ca6a820c5d497e816b69d7e)；当前 Delta main 不是该旧基线，不能假定这项规则适用于本次导入。需在中央按可信流程设计来源审查及测试归属，不能自行扩大豁免。此项尚未对候选 PR 实际运行门禁。
3. 系统环境 Node 为 `v26.13.0`、pnpm 为 `10.34.9`；候选上游 package.json 要求 Node `^24.22.3 || >=26.13.1` 与 pnpm `11.28.5`。已在独立工作目录准备 Node `v26.13.1` 和 pnpm `11.28.5` 并验证版本命令；尚未安装产品依赖、构建产品或验证中央运行器。

## 首轮导入时记录的产品要求

- 首发为 Windows x64 便携版，使用 `App/`、`Data/`、`Other/` 目录。需要验证搬迁、相对路径、目录不可写、中文路径、并发和用户数据隔离。
- DeepSeek 官方账号可选，登录失败不阻断首发；不得影响不登录时的正常使用，受限情况应告知。
- Harness 核心能力继续保留，首版正式能力边界仍须落实到具体模块与测试。CLI 沿用此前首版保留要求，具体命令按实测确定。
- 首轮产品范围记录了 CUA、浏览器操作、Forge、Worktree 和 LiveShare；后续隐私治理已将 LiveShare 专属实现及中继列为永久禁止。当前产品能力以[架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md)和[能力矩阵](DELTA_CAPABILITY_MATRIX.md)为准。
- 上游桌面入口在模块初始化早期即读取 Electron `userData`，随后设置日志路径；便携目录必须在相关读取前正确初始化，并同步处理 Host 的 `DSH_HOME`、子进程和 CLI；具体接入点须做运行时验证。

## 下一步工作与未决项

- 建立 Harness 核心能力、上游实验性实现与五项保留能力的来源和依赖映射，逐项确定可验证的替代路线。首次导入前必须完成既定能力及必要裁剪；如替代尚不可用，记录阻断，不通过改名上游实验代码绕过。
- 建立实际能力到 Cordis 装配、源码、资源和 native 的映射；形成可审核保留清单和明确禁止项。
- 在仓库外设计可重复处理、来源与补丁记录；先处理遥测入口、独立数据目录，再验证真实功能。
- 适配 Action-Worker 的测试包、运行器和受信任来源规则；保持现有安全、命名、合并门禁。
- 完成候选源码后，在仓库外预检；只有完成全部规定裁剪及 Delta 化的候选，才能首次导入 Delta 受控分支。

## 当前导入状态（2026-11-23）

首轮裁剪源码已导入基于 Delta 远端 `main` [提交](https://github.com/fongap-labs/delta/commit/3effeb139e9af5198bfa5d380b1d3457caea4fcb)建立的工作分支 `codex/delta-v1-source-import`。导入前回放报告记录 [Harness 候选提交](https://github.com/deepseek-ai/deepseek-harness/commit/4b399c39a6d1479cd84ca591b4d7c88e24d38a96)、334 个允许包和 59 个 Harness 实验包排除。该分支仍须经过来源复核、中央 PR 门禁和绑定最终提交的产品验收。

曾有一个更早源码版本生成的本地便携包并用于启动界面观察；它不包含当前候选的后续 Forge 等修改，不能作为当前分支的验收证据。根据当时用户要求，该轮未执行本地发行打包。该轮证据不覆盖当前开发基线；完整产品构建、CUA/浏览器实机验收、插件兼容、官方登录、出站流量和最终发布产物均未据此宣告通过。LiveShare 不属于当前产品能力。

## 开发基线审查记录

本节保留此前代码审查快照，不代表当前分支。当前 Delta `dev` 代码基线为 [PR #170 合并提交](https://github.com/fongap-labs/delta/commit/c241174104758ec7e5c7f45be68c9297951d98ea)，最新规模与依赖审计见[持续开发计划的 P0-1 记录](DELTA_V1_DEVELOPMENT_PLAN.md)。

### 历史 dev 结构基线（PR #147 合并后，2026-12-05）

本次基线固定到 Delta `dev` [提交](https://github.com/fongap-labs/delta/commit/4da1e2888608c250f6f5b3cbd2fada4d273de04e)，对应 PR #147 合并后的源码树。Git Tree 为 [`093ea69b2eb4fe7c61a75d39a3b2faf966087b61`](https://github.com/fongap-labs/delta/tree/093ea69b2eb4fe7c61a75d39a3b2faf966087b61)；递归树返回 `truncated: false`，共 11,189 个条目，其中 9,338 个 blob。

| 指标 | 实测值 | 挑战目标 | 统计口径 |
|---|---:|---:|---|
| 仓库文件数 | 9,338 | ≤4,500 | 完整递归 Git tree 中的 blob 数，不含目录 |
| 仓库 blob 字节数 | 84,443,103（80.53 MiB） | ≤40 MiB | 同一 Git tree 中各 blob 的未压缩字节数，不含 `.git` |
| 内部包数 | 329 | ≤65 | `packages/**/package.json` |
| Markdown 文件数 | 991 | ≤350 | 仓库内扩展名为 `.md` 的文件 |
| 工程脚本数 | 364 | ≤90 | `scripts/` 下扩展名为 `.js`、`.mjs`、`.cjs`、`.ts`、`.tsx`、`.sh`、`.bash`、`.ps1`、`.psm1`、`.bat`、`.cmd` 或 `.py` 的文件 |

文件计数、包数、Markdown 数和脚本数可按以上路径与扩展名从固定 SHA 的 Git tree 复算；挑战目标不是删除配额，任何收敛都须先验证消费者、功能、兼容和安全影响。本次未对该 SHA 运行发行包、启动、内存、任务调度、长会话上下文或 CI 耗时基准，因此这些性能目标尚无同提交的可比较实测值。

`upstream.lock.json` 中 Harness 首轮导入 SHA、Delta 首轮导入提交、文件及包计数和历史验收字段均保持不变。首次导入历史事实不得用当前开发或 CI 结果覆盖。

截至 PR #147 代码快照，没有绑定的最终 Windows x64 发行产物及 SHA-256，也没有与该产物对应的真实桌面、动态网络和完整隐私验收记录。该快照中的 `scripts/delta-verify.mjs` 静态检查对遥测装配、已删除采集包、部分诊断回传源码及 DeepSeek 模型请求扩展实施防回归；它不能证明所有模型 API、插件、子进程或发行产物均无未授权网络活动。

本次未核验 Action Worker 的中央策略版本、`AW_DELTA_PRUNE_POLICY` 受控变量或中央 CI 激活状态，因此不将 R02 标记为已启用。相关结论须由 Action Worker 受控配置及实际中央执行证据更新。

### PR #165 历史代码结构与依赖审计（2026-12-06）

本次审计固定到 PR #165 合并后的 Delta `dev` [代码基线](https://github.com/fongap-labs/delta/commit/ed3f7bf9515c46b4ce498ee4653fa6cf108f53ad)，Git Tree 为 [`dd2918797b2fa5763beb292fc849297ad5af51b1`](https://github.com/fongap-labs/delta/tree/dd2918797b2fa5763beb292fc849297ad5af51b1)。递归树返回 `truncated: false`，共 11,187 个条目、9,333 个 blob，总计 84,538,412 字节（80.62 MiB）。

| 指标 | 实测值 | 挑战目标 | 统计口径 |
|---|---:|---:|---|
| 仓库文件数 | 9,333 | ≤4,500 | 完整递归 Git tree 中的 blob 数，不含目录 |
| pnpm 工作区项目 | 339（其中内部包 321） | — | 按 `pnpm-workspace.yaml` 的项目匹配范围 |
| 内部工作区包 | 321 | ≤65 | pnpm 工作区中的内部 package 项目 |
| 仓库 blob 字节数 | 84,538,412（80.62 MiB） | ≤40 MiB | 同一 Git tree 中各 blob 的未压缩字节数，不含 `.git` |
| Markdown 文件数 | 978 | ≤350 | 仓库内扩展名为 `.md` 的文件 |
| 工程脚本数 | 364 | ≤90 | `scripts/` 下 `.js`、`.mjs`、`.cjs`、`.ts`、`.tsx`、`.sh`、`.bash`、`.ps1`、`.psm1`、`.bat`、`.cmd`、`.py` 文件 |

PR #151 更新本地记忆排序，PR #153 增加 Goal Round 无进展保护，PR #157 修正 Shell 后台故障分类；PR #158 恢复文档预检，PR #159 合并 14 份重复界面快照，PR #160 修正任务等待让位条件，PR #161 限制工作区指令读取总量，PR #162 增加本地中文分词和部分词项匹配；PR #163 更新审计记录，PR #164 更正重试取消的持久化说明，PR #165 修复 Pi AI 网关 HTTP 状态分类。这些 PR 均未更改 `package.json` 或 `pnpm-workspace.yaml`，因此工作区项目数及静态依赖边数沿用既有完整解析结果。

此树含 339 个 pnpm 工作区项目：321 个内部包项目、8 个 vendor 项目、4 个应用项目、1 个 native/system 根项目和 5 个 native/system 包。另有 330 个 `packages/**/package.json` 清单，其中 9 个位于模板或测试夹具子目录，不匹配工作区。上述计数按 Git tree 与 `pnpm-workspace.yaml` 的范围区分，不能把所有清单数等同于可删除包数。

依赖图完整解析以[PR #155 合并提交](https://github.com/fongap-labs/delta/commit/7c79bf7f3dabd3a92b86cf99b6ea8e997af9ab35)为源；PR #158 至 #165 未更改 `package.json` 或 `pnpm-workspace.yaml`，因此该基线提交上的 339 个工作区项目仍有唯一包名、所有 `workspace:` 引用均可解析。内部边计数为 `dependencies` 812、`optionalDependencies` 4、`peerDependencies` 1,230、`devDependencies` 3,410；`dependencies` 与 `optionalDependencies` 的运行依赖图无有向环。纳入 peer 依赖后，Cordis、Cordis Loader 与 Cordis Include 之间仍有来自既有插件契约的三节点环，不能据此移除兼容边。静态图不覆盖动态装配、安装脚本和真实发行闭包。

纳入根项目依赖及 Bundle/Cordis 补丁静态引用后仍有 9 个静态零入边包：3 个应用或 native 构建根、5 个公开可选扩展包和 1 个公开 Cordis 插件；其中 `@deepseek-ai/dsh-subagent-claude-code` 还由 Bundle 动态补丁引用。55 个原有内部包只有至多一个 TS/JS 源文件也不足以证明可合并。没有任何包因静态入边数量而被删除或合并；P0-2 收敛目标仍未完成。

PR #148 的中央 CI（Action Worker run `47515160739`）以 [Delta 测试包提交](https://github.com/fongap-labs/action-worker/commit/6c2809518cec2c73565ccd35b8455b328b7cdc03)验证合并前源码头[提交](https://github.com/fongap-labs/delta/commit/a0b87da89408024adc93a5f0c91a274f7a6265db)：Windows、Linux 与安全检查均通过。Windows 中央构建包含便携包、隐私、搬迁和启动检查；该结果不是公开发行产物、用户设备实测或最终发行验收。

PR #151 在 `@delta/memory` 中增加本地搜索相关性排序，Action Worker PR #2335 合并的[测试包提交](https://github.com/fongap-labs/action-worker/commit/ee1a00b5ed6c08a6bb7d5ae4008e1dd7c05624fa)覆盖短语优先、词项频次和更新时间排序。Delta 源码头[提交](https://github.com/fongap-labs/delta/commit/239101d9131b5f62e7b9424229e6b8335a0285b3)的中央 Windows、Linux 与安全检查通过，并以[PR #151 合并提交](https://github.com/fongap-labs/delta/commit/f731f27dc88b08fd555456937a2b84d433e3b2ce)合入 dev。

PR #153 为 Goal Round 驱动器增加无进展保护：仅对连续三轮相同的可见文本响应且期间未调用工具的完成轮次持久阻止续行，变化的目标、用户输入、工具/非文本输出或中断会重置计数。Action Worker PR #2337 合并[提交](https://github.com/fongap-labs/action-worker/commit/5c56ff464b146dc7b643850bebced8ce0c71b965)提供中央回归测试；中央 CI run `47529773482` 在 PR 源码头[提交](https://github.com/fongap-labs/delta/commit/7de6cab175ebbdc4e1bace81a7e5d4f034dd67de)上的 Security、Windows 和 Linux 作业均通过，其中 Linux overlay 测试包通过。Action Worker run `47530781886` 的开发 PR 治理和自动合并作业通过，dev 合并提交上的 `Dev Merge Receipt` 与 `Dev Write Guard` 状态成功，PR #153 随后合入 PR #157 之前的代码基线。

PR #157 将 Bash 与 PowerShell 后台进程的提供方启动失败和沙箱 runner 故障标记为失败，保留普通非零退出为完成及信号终止为用户取消；Action Worker PR #2338 的中央回归测试与 Delta 中央 Windows、Linux 和 Security 检查均通过。

PR #165 修复 Pi AI 适配器按外层 HTTP 状态优先分类；Action Worker 测试包固定于[测试包提交](https://github.com/fongap-labs/action-worker/commit/7ce176ae621f8e0ed1ae8de84936032968266025)，中央回归覆盖 Mistral 网关 5xx 响应包含上游 401、quota 或 invalid 文案，以及 429/400 状态优先级。Action Worker Central CI run `47584906113` 的 Windows、Linux 与 Security 检查通过，开发 PR 治理 run `47586176226` 通过，随后 PR #165 squash 合并为 [PR #165 合并提交](https://github.com/fongap-labs/delta/commit/ed3f7bf9515c46b4ce498ee4653fa6cf108f53ad)。这些检查不等于该代码快照的真实桌面或发行验收；当前代码基线的状态见持续开发计划。
