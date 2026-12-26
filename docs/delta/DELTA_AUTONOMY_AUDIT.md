# Delta 产品与工程自主化审计

本文是清理前 Delta 产品源码的历史审计，记录当时对 DeepSeek Harness（DSH）依赖边界、解耦变更、成熟实现、自主业务契约及 D01-D08 验收状态的检查。当前 `main` 已执行零继承清理，本文不代表当前源码实现或验收状态。旧工作区依赖清单和插件矩阵已移除；后续 DSH 候选必须按锁定的精确源码重新生成依赖与插件证据。逐包裁剪决策见 [`engine/upstream-decisions.json`](../../engine/upstream-decisions.json)，版本来源见 [`upstream.lock.json`](../../upstream.lock.json)，产品治理总则见[架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md)。

## 一、总体结论

- Delta 不再共享上游 Harness 的默认用户数据目录：默认根为 `~/.delta`，`DELTA_HOME` 优先，显式旧变量 `DSH_HOME` 只在兼容边界内作为回退，并提供不破坏原始数据的显式迁移工具。
- 默认模型路由不再指向官方账号 `deepseek-account`：基础组合挂载用户自有 API Key 路由 `deepseek-official` 并默认选中，账号登录保留为可选外部集成。
- 官方客户端构建标题、Web 文档标题和便携发行产品身份均由 Delta 提供；默认 Web 组合不挂载上游品牌组件和账号通知轮询。
- 更新源策略改为 Delta 自有的通用 HTTPS YAML 源校验，继续拒绝全部 `deepseek.com` 来源，并移除了 `/dsh-desk/...` 路径绑定。
- 桌面更新渠道统一为规范值 `stable` / `beta` 并默认 `beta`；既有设置文件和旧安装清单中的 `nightly` 在读取时归一为 `beta`，新保存、请求头、更新清单和打包输入只使用 `stable` / `beta`。
- 构建、测试和发行不克隆、拉取或在线依赖 DSH 仓库与 DSH 产品服务；工作区中的 `@deepseek-ai/dsh-*` 依赖全部以 `workspace:` 解析，仅保留合法来源记录、兼容标识、版权与许可文本。
- 当前源码门禁、定向单元/集成测试和静态审计均通过；真实模型外部 API 任务、完整 Windows 便携实机与交互验收未在本机执行，按第十一节如实记录为外部环境阻塞。

## 二、DSH 依赖审计分类

生成的审计清单覆盖 343 个工作区包，按责任归属分类如下：

| 分类 | 数量 | 处理原则 |
|---|---:|---|
| `retained-mature-technology` | 8 | 保留 Cordis、Schemastery 等成熟通用技术，不重写、不重复实现 |
| `delta-owned-product` | 4 | Delta 自有桌面、Web、CLI 与 Desktop Host 产品入口 |
| `delta-owned-capability` | 6 | `@delta/*` 自有能力包，Delta 直接拥有接口、数据与权限 |
| `delta-managed-runtime-and-capability-source` | 297 | 有价值的上游来源实现纳入 Delta 自主管理，保持单一生产 Runtime、插件、存储与 UI 实现 |
| `optional-integration-or-compatibility` | 20 | 可选账号、连接器、SDK、外部 Agent 与兼容界面，不进入默认强制依赖 |
| `test-support` | 8 | 测试支持与回放工具，不进入产品运行时闭包 |

分类不等同于删除比例；知识、治理、许可、测试载体和必要兼容标识均按真实消费者保留。禁止项包括产品遥测、产品分析、会话日志上传、插件清单上传、实验包、上游自动更新源与上游产品下载来源；这些项在 `scripts/delta-verify.mjs` 和 `scripts/verify-delta-autonomy.ts` 中持续检查。

## 三、解耦前后实际依赖关系

| 边界 | 解耦前 | 解耦后 | 验证 |
|---|---|---|---|
| 用户数据根 | 默认 `~/.dsh`，`DSH_HOME` 为唯一覆盖变量，与上游默认目录无法区分 | 默认 `~/.delta`，`DELTA_HOME` 优先；显式旧 `DSH_HOME` 仍兼容；`pnpm run migrate:home` 显式迁移 | [`home-paths.spec.ts`](../../packages/util/home-paths/tests/home-paths.spec.ts)、[`migrate-delta-home.spec.ts`](../../scripts/migrate-delta-home.spec.ts) |
| 默认模型路由 | `agent-default-model` 指向 `deepseek-account`，基础组合不挂载 API Key 路由 | 基础组合挂载 `@deepseek-ai/dsh-llm-deepseek-api-key` 并默认 `deepseek-official`；账号路由可选 | [`base.spec.ts`](../../packages/bundle/base/tests/base.spec.ts)、`verify-delta-autonomy` |
| 客户端构建产品身份 | 官方构建环境嵌入 `DeepSeek Harness` | 本地与官方构建默认标题均为 `Delta` | [`client-build-environment.client.spec.ts`](../../scripts/client-build-environment.client.spec.ts) |
| 桌面更新源 | 校验路径绑定 `/dsh-desk/<id>/feeds/...` | 只接受显式打包的 Delta 通用 HTTPS YAML 源；上游域名仍拒绝 | `apps/desktop/src/update-coordinator.ts`、`scripts/verify-delta-autonomy.ts` |
| 桌面更新渠道 | 默认渠道、打包元数据、更新清单和界面统一使用 `nightly` | 规范渠道为 `stable`/`beta` 且默认 `beta`；旧设置文件与旧安装清单中的 `nightly` 读取时归一为 `beta` 并在下一次保存时迁移；新保存、请求头、更新清单与打包输入只接受 `stable`/`beta` | [`settings-file.spec.ts`](../../apps/desktop/tests/settings-file.spec.ts)、[`update-settings.spec.ts`](../../apps/desktop/tests/update-settings.spec.ts)、[`update-channel.spec.ts`](../../apps/desktop/tests/update-channel.spec.ts)、[`desktop-auto-update-environment.spec.ts`](../../apps/desktop/tests/desktop-auto-update-environment.spec.ts)、`scripts/verify-delta-autonomy.ts` |
| 上游来源 | 运行时与来源记录混用 | 运行时本地化；`upstream.lock.json` 只作来源与人工选择性吸收记录 | `verify-delta-autonomy`、`upstream.lock.json` |
| 便携目录数据 | 便携启动器仅设置 `DSH_HOME` | 同时设置 `DELTA_HOME` 与兼容 `DSH_HOME` 到 `Data/Home` | [`cli-launcher.spec.ts`](../../apps/desktop/tests/cli-launcher.spec.ts) |

## 四、保留的成熟技术实现

- Cordis 插件框架、依赖注入、生命周期与 Loader 继续作为运行时与插件装配基础。
- 成熟 Agent Loop、工具注册与执行管线、上下文与压缩、子 Agent、会话事件存储、项目投影、任务与目标机制继续使用现有实现。
- 插件管理器、Manifest 解析、客户端模块加载、类型化 Remote 与 UI 基础组件继续服务现有消费者。
- 模型协议适配、凭据存储抽象、权限/审批/沙箱、插件测试、历史会话回放与快照测试继续维护。
- 上述能力已由仓库源码直接持有并受 Delta 本地测试与门禁管理；不维护第二套生产 Runtime、UI、插件引擎或存储体系。来源版权、MIT 根许可、导入源码的 MIT 许可与第三方声明继续保留。

## 五、必要兼容契约及消费者

| 契约 | 兼容边界 | 已验证消费者 |
|---|---|---|
| 包名与命令 | `@deepseek-ai/dsh-*` 工作区包名、`dsh` 兼容命令与 `dsh://` 深链保留；标准产品命令为 `delta` | `apps/cli/package.json`、`packages/bundle/base/package.json`、`apps/desktop/scripts/portable-cli-launcher.ts` |
| 插件 Manifest | `dsh.bundle`、`dsh.client`、`dsh.profile`、`engines.dsh` 继续解析与校验 | `packages/boot/app-boot/src/plugin-compatibility.ts`、`packages/boot/plugin-manager/src/operations.ts`、`packages/client/modules/src/index.ts` |
| 数据根覆盖 | `DELTA_HOME` 为主；显式 `DSH_HOME` 与旧 `~/.dsh` 只经明确兼容或迁移路径访问 | `packages/util/home-paths/src/index.ts`、`scripts/migrate-delta-home.ts`、两个便携启动器 |
| 协议与凭据字段 | `x-dsh-auth-token`、会话/插件协议标识和模型请求兼容字段保留，但受 Delta 权限与字段白名单约束 | `packages/account/deepseek-account/src/protocol.ts`、`packages/llm/llm-deepseek/src/request-extensions.ts` |
| 可选 DeepSeek 账号 | 账号登录与通知 RPC 仅为可选外部集成；默认 profile 不挂载通知轮询，普通任务不要求登录 | `packages/account/deepseek-account/src/index.ts`、`packages/llm/llm-deepseek-account/src/index.ts`、`scripts/delta-verify.mjs` |

完整消费者与验证入口记录在生成清单的 `compatibilityContracts` 字段。兼容边界不得反向决定 Delta 核心业务契约，也不得绕过 Delta 权限控制。

## 六、Delta 自有业务契约

| 业务领域 | 当前有效实现归属 | 自主边界 |
|---|---|---|
| 会话与消息 | `packages/core/session`、`packages/session/*` | Delta 管理事件格式、投影、持久化与迁移入口 |
| Agent 生命周期 | `packages/core/agent`、`packages/core/agent-loop` | 公共 `Agent` 合同由 Delta 拥有，具体引擎实现与私有执行器解耦 |
| 任务与执行计划 | `packages/goal/*`、`packages/plan/*`、`packages/workflow/*` | 状态转换、计划版本、恢复与证据由 Delta 管理 |
| 工作区 | `packages/workspace/*`、`packages/api/workspace-*` | 工作区记录、目录选择与文件服务由 Delta 管理 |
| 模型配置 | `packages/llm/*`、`packages/account/*` | 路由注册、凭据解析、默认模型与请求白名单由 Delta 决定 |
| 工具与能力发现 | `packages/core/tools`、`packages/core/tool-executor-*`、`packages/web/*`、`packages/fs/*` | 权限裁决、审批、沙箱和工具可见性由 Delta 控制 |
| 记忆与知识 | `packages/delta/memory`、`packages/skill/*`、检索与会话查询包 | 本地 Workspace 范围、审批读写与删除语义由 Delta 管理 |
| 经验、技能与成果 | `packages/delta/*`、`packages/deliverables/*`、`packages/document/*` | 技能发现、成果验证与交付合同由 Delta 维护 |
| 插件生命周期 | `packages/boot/plugin-manager`、`packages/boot/app-boot`、`packages/client/ui-plugin-manager` | Manifest 兼容与安装/启停/卸载统一受 Delta 管理，不维护第二套插件引擎 |
| 权限与审计 | `packages/sandbox/*`、`packages/interaction/*`、`packages/credentials/*` | 所有工具、插件、外部 Agent 和模型调用遵守 Delta 权限与隐私边界 |
| 定时与后台任务 | `packages/schedule/*`、`packages/jobs/*`、`packages/workflow/*` | 本地持久化、恢复和取消由 Delta 管理 |
| 用户设置与界面 | `apps/web`、`apps/desktop`、`packages/client/*` | 第一方界面、Token 注册表、品牌资源与设置服务由 Delta 管理 |

这些业务契约优先沿用已有有效接口并明确 Delta 所有权，未增加无消费者的转发层。

## 七、数据及配置独立验证

- 默认用户数据根解析为 `~/.delta`；`DELTA_HOME` 覆盖默认值，显式 `DSH_HOME` 仅在兼容契约内作为回退且不静默读取 `~/.dsh`。
- 会话、配置、凭据、工作区、记忆、任务状态、插件配置与成果均写入解析后的 Delta 数据根；桌面 Electron `userData`、`sessionData`、日志与临时目录位于便携 `Data/` 下对应子目录。
- `pnpm run migrate:home` 只由用户显式调用：复制到暂存目录并校验摘要后发布；重复执行幂等；仅补充缺失项；目标冲突时在修改前失败；永远保留源目录；不覆盖目标已有文件。
- 迁移覆盖历史会话、配置、凭据、工作区关系、插件配置与技能文件；测试验证完整性、幂等、合并、冲突保护和路径重叠拒绝。
- 验证结果：`home-paths.spec.ts`、`migrate-delta-home.spec.ts`、`shell-env.spec.ts`、桌面便携启动器测试通过；旧 `~/.dsh` 不会在新安装中自动读取。相关测试在 Windows 上遇到既有符号链接权限 `EPERM`，属于测试环境权限而非迁移逻辑失败。

## 八、Runtime 与业务契约独立验证

- 无 UI 独立运行沿用 `apps/cli/tests/profiles/headless/tests/keyless-smoke.e2e.ts` 的 keyless 启动证据，不需要账号、远程服务或 UI；本次在 `HTTP_PROXY`/`HTTPS_PROXY` 指向不可达地址且保留回环地址的条件下重新执行该测试通过，证明不依赖外部 DSH 服务即可启动和完成无模型任务。
- 公共引擎合同、确定性引擎替换和权限隔离继续由 `verify-engine-contract.ts`（含 `--self-test` 反向验证）、`verify-product-neutrality.ts`、`verify-runtime-closure` 与现有测试覆盖；本次执行角色合同、取消、工具与插件兼容定向测试通过。
- `agent-default-model` 默认使用 `deepseek-official` API Key 路由，用户未登录账号也可启动并选择受支持的模型 API；`llm-pi-ai` 继续支持用户配置其他兼容提供方。
- 插件兼容、MCP、Skills、外部 Agent 使用既有测试与权限边界；兼容 Manifest 不形成对 DSH 产品或 DSH 服务的强制依赖。
- 真实外部模型任务（D02）未在本机执行：缺少用户提供的真实模型 API 凭据与目标端点，保持待真实验收，不伪造通过结果。

## 九、工程、构建与发行独立验证

- 根脚本、工作流与锁文件不克隆或在线拉取 DSH 仓库；所有 DSH 命名工作区包以 `workspace:` 解析，第三方依赖版本由本地 `pnpm-lock.yaml` 固定。
- 中央治理与 CI 触发保持 Action Worker 薄工作流；中央静态门禁运行 `delta-verify.mjs --ci`，仓库内新增 `verify-delta-autonomy` 并接入 `ci-static`/`ci-primary` 共享静态门禁。
- 发行清单绑定 `fongap-labs/delta` 与 `Delta-win-x64.zip`；便携打包器不嵌入自动更新源，便携启动器和 CLI 启动器把数据根指向同级 `Data/Home`。
- 验证结果：`delta-verify.mjs --ci`、`verify-delta-autonomy.ts`（含 `--self-test`）、`verify-product-neutrality.ts`、`verify-engine-contract.ts`、`verify-default-product-isolation`、`verify-product-use.spec.ts`、`verify-runtime-closure.spec.ts` 通过；`package.json`、`pnpm-lock.yaml` 与工作区约束、文档链接、文档清单、模块图检查通过。
- Stable/Beta 渠道迁移验证：`settings-file.spec.ts`、`update-settings.spec.ts`、`update-channel.spec.ts`、`desktop-auto-update-environment.spec.ts`、`macos-app-update-config.spec.ts`、`update-coordinator.spec.ts`、`mandatory-update-policy.spec.ts`、`main-startup.spec.ts`、`preload-app.spec.ts`、设置界面组件与通道状态测试均通过；覆盖旧 `nightly` 设置/清单读取、归一化保存、默认 `beta`、非法渠道拒绝、请求头 `beta`/`stable`、更新清单文件名和发布配置。任务台账受影响验收项用真实命令重新记录并通过 `node scripts/delta-task-verify.mjs --validate`。
- 中央 Windows CI 在 PR #265 的源码提交上完成受信任 Windows x64 便携包构建、`verify-delta-release.mjs` 验收（归档内容、版本、SHA-256、CLI `--version`/`--help`、桌面渲染器与工作区启动冒烟）、包闭包回归和发行隐私扫描，`CI Evidence` 通过；源码与 PR 分支状态可在 GitHub 复核。
- 生产签名、独立安装器升级/卸载、跨目录搬迁、macOS/Linux/Docker 与绑定最终发行版本的 G09 验收仍未执行，继续按阻塞记录跟踪；源码门禁和 CI 构建不替代这些真实发行验收。

## 十、UI 与上游选择性吸收验证

- 默认 Web 文档标题、Vite 默认标题、官方构建环境标题和便携桌面 `productName` 均为 `Delta`；Delta 主题 Token 注册表与品牌资源存在；默认 Web 组合不挂载上游品牌组件或账号通知轮询。
- 上游视觉与组件源码作为 Delta 仓库内副本由本地测试和设计门禁管理，不通过在线依赖或自动同步覆盖；后续变化只能经人工审查后选择性吸收。
- `upstream.lock.json` 保持 `selective-absorption` 策略：已有候选决策中 `#10493` 的吸收记录对应 `packages/llm/llm-pi-ai` 的实现；跳过和延期项保留原因；本轮未访问新的上游变更，因此 D07 以已有来源记录与实现路径做历史差异演练，并明确标记为演练，不宣称新上游能力吸收。
- 验证结果：`scripts/verify-delta-autonomy.spec.ts`、`packages/delta/product-brand/tests/brand.spec.ts`、`scripts/client-build-environment.client.spec.ts` 通过；完整 UI 视觉截图与桌面交互验收未执行。

## 十一、D01-D08 验收状态

| 验收 | 含义 | 状态 | 证据或缺口 |
|---|---|---|---|
| D01 上游不可用 | 不访问 DSH 仓库/服务，独立构建、启动、测试与执行任务 | 源码、无网 keyless 启动与中央 Windows 构建/验收通过 | 静态门禁拒绝实时上游引用；无网代理条件下 keyless headless 冒烟通过；中央 Windows CI 完成便携包构建与发行验收；真实断网干净环境全量重复与真实模型任务待补 |
| D02 独立模型 | 不用官方账号与 DSH 认证，通过用户配置模型 API 完成任务 | 部分验证，真实外部任务阻塞 | 默认路由已改为用户 API Key 路径；缺少真实模型凭据，未发起真实外部模型请求 |
| D03 数据独立 | 数据目录、配置、凭据、会话、工作区、插件状态不越界 | 源码与测试通过 | 默认 `~/.delta`、显式兼容、迁移与便携启动器测试通过；真实安装跨产品共存测试待实机执行 |
| D04 产品层独立 | UI 不依赖上游专属视觉组件且不会被上游覆盖 | 源码与测试通过，视觉实机待补 | 默认组合与构建标题检查、品牌资产与主题 Token 测试通过；无完整桌面截图回归 |
| D05 业务契约独立 | 模拟上游内部接口/契约变化时 Delta 契约保持稳定 | 源码级通过 | `verify-engine-contract.ts --self-test`、`verify-delta-autonomy.ts --self-test` 反向验证可捕获违约；未对真实上游新版本做差异注入演练 |
| D06 插件兼容 | Delta 自有、DSH 兼容插件、MCP、Skills、外部 Agent 均可用且受权限控制 | 既有测试覆盖，完整现场待补 | 插件兼容/生命周期、MCP/Skills/Agent 定向测试与默认产品隔离门禁通过；未完成全部已声明插件组合的实机矩阵 |
| D07 选择性吸收 | 吸收上游能力而不覆盖全量 Delta | 历史差异演练完成 | `upstream.lock.json` 记录 #10493 吸收及跳过/延期决策；本轮无新上游变更，按演练记录 |
| D08 完整产品回归 | 任务、办公、成果、记忆、多 Agent、多模型、自动化、浏览器/CUA、工具插件、权限、UI、性能与跨平台无回退 | 自动化与 Windows 便携构建/验收通过，完整实机回归待补 | 源码门禁、受影响定向测试（含 Side Chat/自动化 89 文件 1885 测试、Office/Skills 14 文件 183 测试、桌面更新 115 测试等）及中央 Windows 便携包构建/验收通过；真实模型、桌面交互、跨平台与性能实机验收仍待外部环境与凭据 |

## 十二、未完成事项与真实外部阻塞

- 生产签名、独立安装器升级/卸载、跨目录搬迁、macOS/Linux/Docker 与最终发行版本绑定验收需要受控发行环境和对应实机；中央 Windows CI 已构建并验收未签名便携包，但不替代这些发行验收。
- D02 真实模型任务需要用户配置的受支持模型 API 凭据与端点；未使用或伪造任何 DeepSeek 官方账号、DSH 凭据或模型密钥。
- 完整 D08 回归仍缺真实模型、桌面交互、浏览器/CUA、外部 Agent、跨平台和性能基线环境；本轮只报告实际执行的源码门禁、定向测试和中央 Windows CI 结果。
- Windows 环境下部分既有符号链接测试因进程权限返回 `EPERM`；`installed-update-package-content.spec.ts` 在当前基线因既有 `lib/welcome/design-platform.css` 夹具与归档清单不一致失败，`installed-update-builder.spec.ts` 缺少本地未安装的 `@electron/notarize`；这些失败与自主化改动无关，未经修复或完整环境不得标记通过。
- 中央发布配置与受控生产发布流水线不在本仓库内；若外部发布环境仍设置 `DSH_DESKTOP_UPDATE_CHANNEL=nightly`，新打包入口会明确拒绝，需在发布侧改为 `beta` 或 `stable` 后才能完成真实发行验收。
- 上述未完成项保持待验收或阻塞，不用统计口径调整认定完成。

## 十三、复现命令

```sh
node scripts/delta-verify.mjs --ci
node node_modules/tsx/dist/cli.mjs scripts/verify-delta-autonomy.ts
node node_modules/tsx/dist/cli.mjs scripts/verify-delta-autonomy.ts --self-test
node node_modules/tsx/dist/cli.mjs scripts/verify-delta-autonomy.ts --write
node node_modules/vitest/vitest.mjs run scripts/verify-delta-autonomy.spec.ts scripts/migrate-delta-home.spec.ts packages/util/home-paths/tests/home-paths.spec.ts packages/bundle/base/tests/base.spec.ts packages/delta/product-brand/tests/brand.spec.ts
node node_modules/vitest/vitest.mjs run apps/desktop/tests/settings-file.spec.ts apps/desktop/tests/update-settings.spec.ts apps/desktop/tests/update-channel.spec.ts apps/desktop/tests/desktop-auto-update-environment.spec.ts apps/desktop/tests/update-coordinator.spec.ts apps/desktop/tests/mandatory-update-policy.spec.ts apps/desktop/tests/macos-app-update-config.spec.ts
node node_modules/vitest/vitest.mjs run --config vitest.e2e.config.ts apps/cli/tests/profiles/headless/tests/keyless-smoke.e2e.ts
node scripts/delta-task-verify.mjs --validate
```

清理前的 `--write` 流程曾在依赖边界变化并完成审查后更新机器清单；该生成脚本与旧快照随源码清理移除。未来候选应从 `engine/lock.json` 指定的不可变 DSH 源码重新生成并审阅依赖闭包和插件兼容证据，再绑定候选 SHA。真实发行、真实模型和跨平台证据仍须另行绑定源码 SHA、环境与产物。
