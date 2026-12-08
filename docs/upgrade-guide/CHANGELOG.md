# 升级指南

按版本记录需要关注的行为变更和迁移步骤。条目锚点包含版本与功能标识。

## v0.2.3-alpha.1

<a id="upgrade-v0-2-3-alpha-1-node-24-22-3"></a>

### 必须使用 Node.js 24.22.3 或 26.13.1

> **摘要：** DSH 要求 24.x 系列中的 Node.js 24.22.3 或更高版本，或 Node.js 26.13.1 或更高版本，不再支持更早的 Node.js 24 与 26 版本。

#### 变更

DSH 要求 Node.js 24.22.3 或更高的 24.x 版本，或 Node.js 26.13.1 或更高版本（`engines.node` 为 `^24.22.3 || >=26.13.1`）。这些是内置 undici 首次包含 2026 年 11 月安全修复的版本。上一版本支持 Node.js 24.9 及更高版本，包括所有 Node.js 26 版本。此变更影响 npm 安装、源码检出，以及 Python SDK 显式指定 `DSH_RUNTIME_MODE=node` 的开发载体。打包的桌面应用和 Python SDK 的内置可执行文件自带 Node.js 24.22.3 运行时。

#### 迁移

1. 将用于启动 DSH 的 Node.js 安装升级至 24.22.3 或更高的 24.x 版本，或 26.13.1 或更高版本。更新开发环境、容器和 CI 任务中固定的 Node 版本。
2. 在同一环境中运行 `node --version`，确认版本为 24.22.3 或更高的 24.x 版本，或 26.13.1 或更高版本。
3. 对于源码检出，运行 `pnpm install`。使用平常的 profile 启动 DSH，确认它能成功启动。


## v0.2.2-rc.5

<a id="upgrade-v0-2-2-rc-5-archive-worktrees-without-sandbox-policy"></a>

### 归档清理不再参考创建者的沙箱策略

> **摘要：** 归档清理会删除创建者沙箱策略为只读的检出目录，且其 Git 命令不经沙箱执行。

#### 变更

[v0.2.2-rc.1](#upgrade-v0-2-2-rc-1-archive-worktrees) 中，创建者的沙箱策略为只读时会保留被归档 Session 的检出目录，删除用的 Git 命令也受该策略约束。现在归档即视为用户授权删除该目录：清理不读取任何沙箱策略，无论创建者是什么模式都会删除，`git status` 与 `git worktree remove` 以 Host 用户的权限在沙箱外执行。Git 照常读取仓库配置；hooks 与文件系统监视器仍然关闭。

约束删除的检查不变：目录位于源检出目录配置的池中，登记在记录的分支上，没有锁也不是 detached HEAD，没有已跟踪改动、未跟踪文件或已初始化的子模块；没有未归档 Session 引用它；分支及其提交保留。

依赖只读创建者在归档后保留检出目录、或依赖沙箱约束清理的用户会受影响。

#### 迁移

1. 要在归档时保留所有检出目录，在 `cordis.yml` 中为 worktree 服务设置 `retainOnArchive: true`，或在插件页 Forge 面板的开关中打开。
2. 要保留某一个检出目录，在归档创建者之前让其中留有已跟踪改动或未跟踪文件，或让一个未归档 Session 在其中工作。
3. 归档一个创建过干净 worktree 的测试 Session，再查看 `ctx.worktrees.cleanupOf(sessionId, null)`：`removed` 表示新行为生效，`null` 表示 `retainOnArchive` 生效。

<a id="upgrade-v0-2-2-rc-5-compaction-summary-preview"></a>

### 压缩摘要预览

> **摘要：** 从会话事件读取压缩摘要。

#### 变更

聊天中的压缩标记保留统计值和摘要事件序号。视图数据移除了包含 Markdown 正文的 `summary` 字段。

#### 迁移

使用标记上非空的 `summaryEventSeq` 和会话地址读取对应的 `compaction/summary` 事件。在聊天中点击已完成的压缩行，即可在侧栏查看摘要。切换会话会保留预览。刷新浏览器会关闭摘要标签，可从同一行重新打开。

<a id="upgrade-v0-2-2-rc-5-cua-activity-helper"></a>

### 更新指定路径的 macOS helper

> **摘要：** 更新指定路径的 macOS Computer Use helper，以支持近期活动时长配置。

#### 变更

macOS 连接握手新增字段 `recentActivityWindowMs`，旧版 helper 应用会拒绝这个字段。这影响配置了 `helperPath` 的 profile，以及直接连接原生 helper 的自定义客户端；默认随包或源码准备的 helper 会随提供方更新。

#### 迁移

1. 从对应 profile 补丁中移除 `helperPath`，使用提供方管理的组件；或按照原生构建说明，用相同包版本的源码重新构建指定组件。
2. 自定义原生客户端需要在 `hello.config` 中加入 `recentActivityWindowMs`，默认值为 60000 毫秒。可填写 1 至 2147483647 的整数，或填写 `"off"` 关闭活动检测和提醒。
3. 调用 `cua.getCapabilities()`，确认连接返回权限状态且没有握手错误。操作系统权限仍需满足原有要求。

<a id="upgrade-v0-2-2-rc-5-cua-held-inputs"></a>

### CUA 在程序结束后报告持有输入

> **摘要：** macOS 和 Windows 的 CUA 显式输入跨程序和回合保持，成功结束的程序通过 system reminder 报告持有状态。

#### 变更

macOS 和 Windows 的显式 `sendKeyEvent('down')` 和 `toggleMouse('down')` 跨程序、跨回合保持，直到显式 `up`。正常结束不释放它们。成功结束的 `run_code` 或 `cua_run_code` 通过 system reminder 列出剩余键盘键和鼠标按钮、所属应用或窗口及实际输入方式。程序失败、用户停止、环境重置和销毁时会请求按派发顺序的反序释放。断连时，helper 会最后尝试释放。若失败或超时，Windows helper 会静默丢弃该连接的持有记录。完整的 `pressKey`、`typeText`、`click` 和 `drag` 保持操作内清理。DSH 和 MCP 都在程序成功后保持输入。客户端在两次 MCP 调用之间暂停时，服务端无法观察到，输入可能继续按住。Windows 清理时会为 helper 仍持有的输入发送 up。如果你也按住同一个键或按钮，这次 up 可能打断你的按压。焦点变化后，up 发往当前桌面，原窗口不会被重新激活。

#### 迁移

1. 输入不再需要保持时，将显式 down 与 up 配对。继续操作前阅读提醒；没有持有输入时不添加提醒。
2. 同步升级平台包和 helper。自定义 `helperPath` 必须在派发输入的同一条连接上接受 `getHeldInputs({})` 和 `releaseHeldInputs({})`。
3. 验证成功结束的程序能持有按键、收到提醒，并在后续程序中释放。程序执行中失败或取消时，会等待自身的清理。如果程序执行成功，但后置策略拒绝结果，工具返回策略错误，CUA 单独等待原生释放确认。模型思考期间停止或报错，Agent 可以先结束，原生释放随后确认。后续 CUA 调用会等待清理结果。清理无法确认时，CUA 禁用该任务后续操作；请手动检查桌面后再创建其他任务。

<a id="upgrade-v0-2-2-rc-5-cua-system-input"></a>

### CUA 系统输入

> **摘要：** CUA 系统输入选项取代系统指针选项和授权配置。

#### 变更

CUA 将 `useSystemPointer` 改为 `useSystemInput`，能力字段 `systemPointer` 改为 `systemInput`，配置项 `requireSystemPointerApproval` 改为 `requireSystemInputApproval`。macOS 的 `mouseMove`、`toggleMouse`、`click`、`drag`、`pressKey` 和 `sendKeyEvent` 支持此选项。显式系统点击和拖动同时发送鼠标事件及键盘修饰键的按下、松开事件。省略或传 `false` 保留默认输入方式。Windows 暂不开放此能力。

系统输入授权覆盖键盘和鼠标操作。错误码由 `MOUSE_CONTROL_*`、`MOUSE_APPROVAL_*` 改为 `SYSTEM_INPUT_*`、`SYSTEM_INPUT_APPROVAL_*`。

#### 迁移

1. 将 CUA 程序和原始请求中的 `useSystemPointer` 替换为 `useSystemInput`。单独按下和松开时使用相同选项。键盘选项放在 `pressKey(key, modifiers, options)` 或 `sendKeyEvent(key, direction, options)` 的第三个参数。
2. 将 profile 或 home patch 中的 `requireSystemPointerApproval` 改为 `requireSystemInputApproval`，能力检查改为 `systemInput`，并更新错误码前缀。
3. 随 Host 一起重建或升级 macOS helper。选择系统输入前确认 `cua.getCapabilities().systemInput`，激活并观察目标，验证一次带修饰键的点击或按键并检查结果。`typeText`、`paste`、`scroll` 和 AX 方法不接受此选项。

<a id="upgrade-v0-2-2-rc-5-independent-action-cards"></a>

### Action 卡片在后续轮次仍可操作

> **摘要：** 后续轮次出现新的 Action 卡片时，早先的卡片仍可操作。

#### 变更

过去，新提案会把早先尚未开始的卡片标记为 `replaced`。重新打开会话后，这些卡片会再次提供操作。每张卡片都保留自己的决定记录，包括已忽略的提案和已开始的任务。每轮仍只接纳第一个合法的 `action-card` 代码块。

#### 迁移

1. 打开一个在不同轮次收到过两张提案卡片的会话。Host 遇到版本 3 的检查点时会从会话日志重建 `actionCards` 投影，无需编辑会话文件。
2. 确认每张尚未操作的卡片都有相应的控件。对不再需要的提案选择**暂不需要**。
3. 如果插件读取 `ActionCardView.decisions`，请按提案的 `cardId` 读取决定。没有决定记录表示卡片尚未开始，可以删除对原有共享阶段 `replaced` 的处理。

<a id="upgrade-v0-2-2-rc-5-list-agents-capacity"></a>

### 通过 agents 读取 list_agents 成员

> **摘要：** list_agents 改为返回共享容量和 agents 数组，不再直接返回数组。

#### 变更

`list_agents` 的结构化结果从成员数组改为 `{ running, limit, agents }`。直接遍历结果的调用方须改用 `result.agents`。文本结果在原有成员行前增加一行容量信息。

`running` 统计调用方所在树的已占用子代理槽位，包含启动中、空闲驻留、停止中和外部子代理。它不包含根代理；降低上限后，数值可能超过 `limit`。容量查询仅反映当前情况，不预留名额。

#### 迁移

1. 在消费 `list_agents` 结果的代码中，将遍历 `result` 改为遍历 `result.agents`；成员字段保持不变。
2. 通过 `result.running` 和 `result.limit` 获取容量，不要通过成员行数或 `status` 统计占用量。
3. 确认空树返回 `running: 0`，并在 `agents` 中列出根代理；存在活跃外部子代理时，容量占用增加，即使该子代理不在成员列表中。

<a id="upgrade-v0-2-2-rc-5-office-single-skill"></a>

### 单个内置 `office` 技能取代各 Office 格式技能

> **摘要：** 内置的 office-docx、office-pptx 和 office-xlsx 技能已移除；office 技能内联承载精简的 Word、PowerPoint 和 Excel 指导，tool-office 默认只在加载 office 时激活。

#### 变更

[`@deepseek-ai/dsh-skill-office`](../../packages/skill/skill-office/README.md) 原先注册四个技能：`office`、`office-docx`、`office-pptx` 和 `office-xlsx`，现在只注册 `office`。Word、PowerPoint 和 Excel 的易错点与工具激活精简指导直接内联在 `office/SKILL.md` 中，不再拆分为单独的格式文件。Python 环境说明追加在 `office` 末尾。

受影响的对象：

- 输入过 `/office-docx`、`/office-pptx` 或 `/office-xlsx` 的用户：这些命令已不存在；
- 定义了名为 `office-docx`、`office-pptx` 或 `office-xlsx` 的技能（例如位于 `~/.dsh/skills/` 下）以覆盖内置指导的用户：内置 `office` 技能不再加载这些名字，因此这类定义成为普通的独立技能，不再替换任何内置内容；
- 自定义的 `assetRoot` 目录：现在只需包含 `office/SKILL.md`；
- 依赖 [`@deepseek-ai/dsh-tool-office`](../../packages/document/tool-office/README.md) 默认 `activationSkills` 的组合：默认值由 `[office, office-docx, office-xlsx, office-pptx]` 改为 `[office]`，因此加载名为 `office-docx` 的技能不再激活 `office_render`、`office_convert` 和 `office_recalculate`。

#### 迁移

1. 把 `/office-docx`、`/office-pptx` 和 `/office-xlsx` 改为 `/office`。
2. 如需覆盖内置 Office 指导，改为定义名为 `office` 的技能，例如 `~/.dsh/skills/office/SKILL.md`。删除或重命名旧的 `office-docx`、`office-pptx` 和 `office-xlsx` 定义。
3. 如果配置了 `assetRoot`，在 `<assetRoot>` 下提供 `office/SKILL.md`，并删除 `office-docx`、`office-pptx` 和 `office-xlsx` 目录。
4. 如果 `office` 以外的自定义技能需要激活 Office 工具，把它写入 `cordis.yml` 中 `tool-office` 行的 `activationSkills`。
5. 启动一个 Session 确认：技能目录列出 `office`，不再出现已移除的名字；输入 `/office` 后，下一步声明 `office_render`、`office_convert` 和 `office_recalculate`。

<a id="upgrade-v0-2-2-rc-5-personalized-recommendations-bundle-retired"></a>

### “个性化推荐” bundle 已移除

> **摘要：** “个性化推荐”可选 bundle 已移除；Web 组合自行挂载它的各行，默认开启，开关在“设置 → 通用设置”。

#### 变更

在 0.2.2-rc.4 中，在插件管理页开启“个性化推荐”会把 `@deepseek-ai/dsh-personalized-recommendations` 追加到 `$DSH_HOME/profiles/<name>/package.json` 的 `dsh.profile.bundles`。该 bundle 插入 `action-cards`、`client-ui-action-cards`、`creation-recommendations`、`client-ui-creation-recommendations`、`plugin-recommendations` 和 `client-ui-plugin-recommendations` 六行；没有开启它的 profile 不显示卡片。

下一版本移除该 bundle。`@deepseek-ai/dsh-web-app` 在每个 Web 和桌面端 profile 中以相同的 id 挂载这六行，因此默认会提供卡片。“设置 → 通用设置 → 个性化推荐”写入 `action-cards` 行的 `enabled`：关闭后，之后的请求不再列出这两个卡片 Skill，已经显示的卡片照常可用（[操作卡片](../../packages/interaction/action-cards/README.md)）。

加载 profile 时会从其 `dsh.profile.bundles` 中删除 `@deepseek-ai/dsh-personalized-recommendations` 并重写 `package.json`；其他 manifest 字段保持不变。已有会话中的卡片保持原状态。

`cordis.patch.yml` 和 `--patch` overlay 中的行级覆盖继续生效。例如，`creation-recommendations` 上的 `disabled: true` 会阻止它注册 Skill，即使通用设置里的总开关已经开启。操作总开关不会启用被禁用的组件，插件管理页也不再提供旧 bundle 的组件开关。

#### 迁移

1. 启动升级后的 profile 前，检查 `$DSH_HOME/profiles/<name>/cordis.patch.yml` 和所有 `--patch` overlay 中针对上述六个行 id 的覆盖项。如需恢复全部组件，并通过通用设置的总开关控制推荐，移除其中旧的 `disabled: true` 字段。只有覆盖项仅含 `id`、可选的 `name` 和 `disabled` 时，才删除整个覆盖项；否则保留其他字段及 `config`。
2. 恢复组件后如需继续关闭推荐，在已有 `action-cards` 覆盖项中设置 `config.enabled: false`；没有该覆盖项时，再向 profile 的 `cordis.patch.yml` 加入 `- {id: action-cards, config: {enabled: false}}`。启动后，“设置 → 通用设置 → 个性化推荐”控制的就是这个值。
3. 用每个受影响的 profile 启动一次 `dsh`，自动移除已退役的 bundle 选项。由其他工具写入的 profile 目录需要自行从 `dsh.profile.bundles` 删除该条目。
4. 确认：`dsh.profile.bundles` 不再列出该 bundle，插件管理页不再显示异常的“个性化推荐”条目，且“通用设置”中显示“个性化推荐”开关。六个组件均已启用且总开关开启时，新建的普通模式对话能加载 `official-plugins` 和 `personalized-pages` 两个 Skill。

<a id="upgrade-v0-2-2-rc-5-pi-image-resize-defaults"></a>

### 请求图片的字节限制

> **摘要：** 请求图片在编码后执行字节硬上限，DeepSeek 的软目标改用 imageTargetBytes。

#### 变更

模型请求图片区分编码字节硬上限 `maxImageBytes` 和软目标 `imageTargetBytes`。编码器保留 85/75/60 质量阶梯，只有最小结果仍超过硬上限时才继续缩小尺寸。每次缩放都从已保存的源图开始。连 1×1 图片也无法满足上限时，以 `IMAGE_REQUEST_TOO_LARGE` 失败，不返回超限字节。存储附件保持不变，请求缓存使用新的变换版本重新生成。

pi 只暴露硬上限。继续使用 `requestImageMaxBytes`，它现在限制编码后每张图的字节数。`requestImageBudgetCount` 默认为 20。最终硬上限取该单图上限与 `3 × floor(maxRequestImageBytes / (4 × requestImageBudgetCount))` 的较小值，内部软目标等于硬上限。默认每张图分得 0.75 MiB。宽高跟随目录限制，或由 `requestImageMaxDimension` 用同一个值覆盖；不支持分别配置不同的本地宽高上限。

DeepSeek 将可配置软目标 `imageMaxBytes` 重命名为 `imageTargetBytes`，默认仍为 2 MiB，硬上限固定为 32 MiB。CUA 的固定截图配置 `screenshotTarget.maxBytes` 也改为硬上限。请求图片目标描述最大尺寸，实际输出可能更小。请求总量限制仍按实际编码载荷执行。

#### 迁移

1. 如果 pi 提供方配置已设置 `requestImageMaxBytes`，请检查现有取值。调低编码质量后仍超过该值的图片会继续缩小尺寸。通过 `requestImageBudgetCount` 配置预算分摊张数，它独立于保留图片数量上限。base64 总预算须为每份预算至少提供 4 个字节。若希望每张分配 1 MiB，应使用足够的总预算及分摊张数，例如 32 MiB、20 份，再设置 `requestImageMaxBytes: 1048576`。
2. 在 DeepSeek 的 `models` 和 `modelOverrides` 中，将 `imageMaxBytes` 改为 `imageTargetBytes`，值不得超过 32 MiB。旧字段会被拒绝，并提示迁移方式。
3. `ImageRequestTarget` 调用方将 `maxBytes` 改为 `maxImageBytes`，并提供不大于硬上限的 `imageTargetBytes`。包括坐标换算在内的调用方，都从 `readImageRequest` 获取最终宽高。直接调用 `readRequestImageFile` 和 `requestImageVariantId` 时须传入已解析的缩放参数；DeepSeek 辅助函数调用方改用 `resolveRequestImageTargetBytes` 和 `DEFAULT_REQUEST_IMAGE_TARGET_BYTES`。
4. 附件本地存储可配置 `requestImageMinShrinkFactor`，默认 1.1，必须大于 1；以及 `requestImageByteHeadroom`，默认 0.95，范围为 `(0, 1]`。检查实际编码字节满足硬上限，坐标映射与返回尺寸一致。

<a id="upgrade-v0-2-2-rc-5-ptc-default-scoped-repl"></a>

### Node PTC 默认运行 scoped REPL

> **摘要：** Node PTC 默认使用 persistent-in-memory 执行和 scoped REPL，不再默认使用 per-call 函数体。

#### 变更

`@deepseek-ai/dsh-ptc-runtime-node` 原先的 `executionMode` 默认值是 `per-call`：每个 `run_code` 程序是在新 Node 进程中运行的 async 函数体，可以使用顶层 `return`，调用之间不保留状态。现在默认值是 `persistent-in-memory`，在默认 `replScoped` 下运行 scoped REPL，并报告程序格式 `scoped-repl`。每个存活的 Agent 保留一个 Node 进程，顶层绑定带到之后的调用；顶层 `return` 会被拒绝，最后一条顶层表达式语句是完成值。模型说明描述了新语法。

受影响的是所有省略 `executionMode` 的 `ptc-runtime` 条目，包括默认 profile 的 PTC 模式、在该运行时上运行的 workflow-ptc 脚本，以及不带配置挂载该提供方的直接运行时使用方。显式设置了 `executionMode` 的条目不变。对于省略该项的 profile，Computer Use 详情页显示共享 PTC 运行时已是持久模式，「设为持久化」按钮不可用。

#### 迁移

1. 如果要继续在新进程中运行函数体，在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中设置执行方式。patch 会替换该条目的整个 `config`，所以要把条目已有的字段一并写进去：

   ```yaml
   - id: ptc-runtime
     config:
       executionMode: per-call
   ```

2. 为 scoped REPL 编写的程序，把末尾的 `return value` 改为末尾的 `value` 表达式语句，并用 `await import(...)` 代替 `require`。
3. 重启 profile，在同一会话中先运行 `var probe = 1`，再在下一次调用中运行 `inspect(typeof probe)`。scoped REPL 输出 `number`；`per-call` 输出 `undefined`。

<a id="upgrade-v0-2-2-rc-5-sdk-prompt-time-zone"></a>

### SDK prompt 默认上报进程时区

> **摘要：** 未指定时区的 SDK prompt 现在向模型上报运行时进程时区，而不再是时区不可用。

#### 变更

在早期版本中，每条 SDK prompt 送达模型时都带有 `Browser time zone for this request: unavailable.`，因此模型会请用户澄清未限定时区的日期与时间。现在每条普通 prompt 都像 Web prompt 一样上报时区：使用随 prompt 传入的 `timeZone`，否则使用运行时为这条 prompt 采样的进程时区。模型随后按该时区解释未限定的日期与时间，例如 `Browser time zone for this request: UTC. Interpret otherwise-unqualified dates and times in this zone.`。

受影响的是不传时区的 TypeScript 与 Python SDK 应用，以及直接调用 `session/prompt` 和 `session/query` 的 JSON-RPC 客户端。容器通常运行在 `UTC`，它可能不是用户的时区。进程时区既不是 `UTC` 也不是 IANA Area/Location 名称时（例如 `TZ=GMT` 下的 `+00:00`），仍上报 `unavailable`。不符合这些格式的显式时区现在会让请求失败。原生 slash 命令不变，不记录时区。

#### 迁移

1. 用户时区与运行时进程时区不同时，为每条 prompt 传入用户时区：
   - TypeScript：`session.run(input, { timeZone: 'Asia/Shanghai' })`、`harness.run(input, { timeZone })` 或 `client.prompt(sessionId, blocks, { timeZone })`。
   - Python：`session.run(input, time_zone="Asia/Shanghai")`、`harness.run(input, time_zone=...)` 或 `client.session_prompt(session_id, blocks, time_zone=...)`。
   - JSON-RPC：在 `session/prompt` 或 `session/query` 的 params 中加入 `"timeZone": "Asia/Shanghai"`。
2. 如果一个运行时只服务同一时区的用户，也可以在运行时环境中设置 `TZ`，例如 `TZ=Asia/Shanghai`。
3. 用一条询问当前时间的 prompt 确认：模型请求中包含 `Browser time zone for this request: <你的时区>.`；带非法时区（例如 `CST`）的请求以写明该值的 JSON-RPC 错误失败。

<a id="upgrade-v0-2-2-rc-5-session-query-inspect-session-removed"></a>

### 移除 `ctx.sessionQuery.inspectSession`

> **摘要：** 移除 ctx.sessionQuery.inspectSession，经预备 Session 对象读取冷会话的插件将无法通过编译。

#### 变更

`@deepseek-ai/dsh-session-query` 的 `SessionQueryEngine.inspectSession(sessionId, read, signal?)` 已移除。它为冷会话准备一个未发布的 `Session`，交给同步读取函数，让投影句柄和属主服务可以读取。这个对象不在 Session 存储中，没有 Agent，也不能追加事件。仓库内唯一的调用方 worktree 归档清理，现在经 `observeSession` 读取投影的对外值。

调用 `ctx.sessionQuery.inspectSession` 的第三方插件会受影响：无法通过编译，未标类型的调用会在运行时被拒绝。

#### 迁移

1. 在插件中搜索 `inspectSession(`。
2. 把每处调用改为观察会话，再按 key 读取投影的对外值：`using observation = await ctx.sessionQuery.observeSession(sessionId, { signal })`，然后读 `observation.projections?.values[key]`。活会话与冷会话的值都算到日志末尾，冷会话不会被挂载或恢复运行。
3. 没有对外视图的状态归属方私有；经属主的服务读取，或请属主补上对外视图。
4. 运行类型检查；不再有调用时即可通过。

<a id="upgrade-v0-2-2-rc-5-system-prompt-integrations"></a>

### 系统章节与自定义集成

> **摘要：** 系统消息消费方必须累计章节更新，并识别各来源的通知。

#### 变更

后续 `system/message` 事件包含章节更新，而非完整提示词。消费方必须保留所有仍存活的系统消息。接受的组装会将来源文本和顺序与日志状态比较；仅当来源已提交且没有剩余活跃注册时，清理才会产生退役通知。被拒绝的组装不提交任何内容。不含 `source.sections` 的旧式消息仍可读取；下一次模型尝试会以当前章节替换初始系统节点，并清空后续系统消息，与压缩之后相同。

`section()` 接受重复名称：最近的可见作用域优先，其次是该作用域内最后一个活跃注册。清理覆盖后会恢复下一个定义。Plan mode 保留条件指令，并追加 active/inactive 状态更新。

章节在插值后去除首尾空白，保存为独立文本块；系统服务不插入空白分隔符。每个 active 记录都有指向其实际文本的 `contentIndex`，包括空文本更新；retired 记录不提供该字段。可选的 `noticeIndex` 数组标识属于该来源的替换和退役文本块。整段提示词的替代通知保持无归属。通知也会去除首尾空白；退役通知必须非空。

压缩根据已记录的指令为选中对话生成摘要。下一次模型尝试之前，普通系统消息替换操作先清空后续系统更新，包括选区外的更新，再将当前来源写入初始系统节点。空闲期间的检查视图保留旧指令，直到该次尝试。不需要额外的消息投影或 Session 事件类型。

#### 迁移

1. 保持章节名称稳定，为独立指令使用不同名称。仅在覆盖场景中复用名称。指令适用期间保持注册活跃；清理注册以撤回来源。可选地提供字面量 `retirement` 文本和 `replacement` 通知；空 replacement 会省略该通知。在两次准入之间清理并重新注册且不改变生效文本时，不会产生多余更新。
2. 更新自定义 transcript、SDK、适配器和查看器消费方，以累计章节，并使用上述索引区分实际文本和通知。保留章节内部有意义的空白；不要用纯空白章节充当分隔符。适配器在格式化请求时选择分隔符。已有日志文本不变；此前未裁剪的文本可能收到一次规范化更新。
3. 自定义组合必须在使用 `system-prompt` 前加载 `session-projection`。自定义循环不再消费 `systemMessages`，而是在每次模型尝试前（包括溢出重试）调用 `PromptAssembly.systemUpdates(retry)`，并按顺序、不让出执行地将返回的每个 `{ message, intent }` 追加为 `system/message` 事件。首次尝试传入 `false`，之后的尝试传入 `true`；之后的尝试只会得到压缩所要求的重建。重试复用已有组装。详见[循环准入](../../packages/core/agent-loop/README.md#understand-the-implementation)。
4. 验证未变化的章节不发送消息，变化的章节发送更新，且最后一个可见注册被清理后发送一次退役通知。移除 persona 覆盖后，确认父级 persona 生效。


## v0.2.2-rc.4

<a id="upgrade-v0-2-2-rc-4-forge-rate-limited-failure"></a>

### `ForgeFailure.code` 新增 `rate-limited`

> **摘要：** ForgeFailure.code 新增 rate-limited，forge-github 在 GitHub 按限流拒绝读取时返回它，对该代码做穷尽 switch 的代码因此无法通过编译。

#### 变更

`@deepseek-ai/dsh-experimental-forge` 的 `ForgeFailure['code']` 新增 `'rate-limited'`：托管平台按限流拒绝了读取，限额重置之后再读才会成功。forge-github 遇到 GraphQL `RATE_LIMITED` 错误、HTTP 429，或提到主限流、次级限流的消息时返回它，此前这些情况都报告为 `unavailable`。状态轮询、检查读取、评审读取、diff、文件读取、登录用户的列表与描述读取都可能返回它。

受影响的是对 `ForgeFailure['code']` 做穷尽 switch 的第三方插件：以 `assertNever` 结尾、或声明了 `Record<ForgeFailure['code'], …>` 的代码会编译失败；把文档列出的代码之外的值都当作不可能出现的代码也会受影响。从不返回 `rate-limited` 的提供方无需修改。

#### 迁移

1. 在插件中搜索 `ForgeFailure['code']`、`failure.code`，以及针对 forge 失败的 `assertNever(`，给每个穷尽的 switch 或 record 加上 `'rate-limited'`。没有限流处理时按 `unavailable` 对待；有限流处理时，等一段时间再读取。
2. 能识别主机限流的提供方，可以在任何返回 `ForgeFailure` 的读取中返回 `{ code: 'rate-limited', message }`。
3. 运行类型检查；所有穷尽的 switch 都列出新代码后即可通过。

<a id="upgrade-v0-2-2-rc-4-web-search-deepseek-model-default"></a>

### DeepSeek 模型上的搜索默认使用旧版 Messages 搜索

> **摘要：** 交付的组合不再固定搜索提供方，因此使用 DeepSeek 模型的会话中，网页搜索改用旧版 Messages 搜索而不是 DeepSeek Search API。

#### 变更

过去，共享的基础组合把 `web.searchProvider` 设为 `deepseek-search-api`，因此每次搜索都是一次 DeepSeek Search API 请求。现在基础组合不设置 `searchProvider`，由 `dsh-web` 按模型提供方路由选择。为 `deepseek-official` 或 `deepseek-account` 路由上的模型请求发起的搜索使用 `deepseek-official` 搜索提供方：它向 `web-search-deepseek` 的端点发送一次辅助 Messages 请求，不按次收费，按模型 token 计费，并向会话日志追加一个 `web/deepseek-search-llm-request` 事件。其他路由上的搜索，以及不服务于模型请求的搜索，仍使用 `deepseek-search-api`。

Messages 搜索的端点不跟随模型提供方的基础地址：它是 `web-search-deepseek.baseURL`，其次是 `$DEEPSEEK_SEARCH_BASE_URL`，再次是 `https://api.deepseek.com/anthropic/v1`；在账号会话之外，它收到的是 `web-search-deepseek.apiKeyEnv`（默认 `DEEPSEEK_API_KEY`）下的密钥。因此，DeepSeek 模型提供方指向网关的部署会把该密钥发往官方端点，搜索会失败，直到执行第 2 步或第 3 步。

「网页搜索与获取」设置页的「网页搜索提供方」菜单新增**自动选择**，没有已存选择时即选中它。自行设置了 `web.searchProvider` 的组合或 profile，以及 `DSH_WEB_SEARCH_PROVIDER`，不受影响。Fetch 仍默认为 `http`。

#### 迁移

1. 接受新的默认值时无需修改。确认：「网页搜索提供方」菜单显示「自动选择」，且使用 DeepSeek 模型的会话中的搜索会追加一个 `web/deepseek-search-llm-request` 事件。
2. 要让所有模型继续使用 DeepSeek Search API，在该菜单中选择 DeepSeek Search API 并保存，或在 `@deepseek-ai/dsh-web` 条目的 `config` 中把 `searchProvider: deepseek-search-api` 与 `fetchProvider: http` 一起设置。确认：菜单显示 DeepSeek Search API，且搜索不再追加 `web/deepseek-search-llm-request` 事件。
3. 要通过网关使用 Messages 搜索，在该菜单中选择 DeepSeek 服务端搜索，把网关的 Anthropic 兼容基础地址（到 `/messages` 之前为止）作为其 Base URL 保存，或设置 `web-search-deepseek.baseURL`；如果其他模型应继续使用 Search API，再重新选择「自动选择」。确认：DeepSeek 模型上的搜索返回结果，且其 `web/deepseek-search-llm-request` 事件指向网关端点。

<a id="upgrade-v0-2-2-rc-4-workspace-write-boundary-follows-root"></a>

### `workspace-write` 边界跟随 Session 的工作目录

> **摘要：** workspace-write 边界跟随 Session 的工作目录而不是原始项目，因此 worktree 中的 Session 不再能写入仓库的 Git 目录。

#### 变更

`ctx.sandboxPolicy.resolve({ session })` 返回的 `workspaceRoot` 是 Session 的工作目录，即它所在的检出目录。此前整个 Session 期间返回的都是 Session header 记录的原始项目。通过 `enter_worktree` 或 forge 的"新建工作树"选项进入 worktree 的 Session 现在只能在该 worktree 内写入；原始项目不再可写。Host 每次移动 Session 的目录，边界都随之移动，包括 SDK 的 `setWorkingDirectory`（Python 中为 `set_working_directory`）以及通过 `ctx.subagents.start({ cwd })` 启动的子代理；本版本之前记录的 `working-directory/change` 不移动边界。

仓库的 Git 目录位于链接 worktree 之外。因此在 `workspace-write` 下，`git add`、`git commit` 等写入它的命令在 worktree 内会被拒绝，除非有授权覆盖该目录。此前，位于原始项目内的 worktree 共用项目的边界，其中包含 `.git`。策略不读取任何 Git 文件，也不推导授权。

文件树、目录列举与监听、交付物与变更摘要、在应用中打开操作和 Session 行读取同一个目录。`WorkspaceChangesSummary.cwd` 是该轮次开始时所在的目录，不再是原始项目。

受影响者：在 `workspace-write` 下从 worktree Session 提交的运维人员与模型、依赖 worktree Session 仍可写入原始项目的运维人员，以及把 `WorkspaceChangesSummary.cwd` 当作原始项目读取的 Host 插件。

#### 迁移

1. 要让 worktree Session 在 `workspace-write` 下提交，请在 `cordis.yml` 中把仓库的 Git 目录（例如 `/repo/.git`）加入 `@deepseek-ai/dsh-sandbox-policy` 的 `additionalWritableRoots`，或在 Host 插件中用 `ctx.sandboxPolicy.registerWritableRoot(session, directory)` 为单个 Session 注册。该授权也覆盖 `.git/hooks` 与 `.git/config`，只用于可信任务。Windows 的进程忽略额外可写目录，因此该授权在 Windows 上对 `git` 不生效。没有生效的授权时，在启用审批的环境里模型会为每条这类命令请求提权。
2. 任务在进入 worktree 后仍需写入原始项目时，用 `exit_worktree()` 或 forge 面板的“在项目中继续”离开，或让 Session 留在原始项目中；边界跟随该变更。SDK 客户端若只是为了改变相对路径的解析位置而移动目录，请改传绝对路径或 shell 的 `workdir`。
3. 在消费 `ctx.workspaceChanges.summary` 的 Host 插件中，从 Session header 的 `cwd` 读取原始项目；`WorkspaceChangesSummary.cwd` 是所列 `path` 值相对的目录。
4. `cordis.yml` 若用沙箱策略的 `workspaceRoot` 限定 header 没有目录的 Session，请把 `@deepseek-ai/dsh-working-directory` 的 `defaultDirectory` 设为同一目录；现在由该目录限定这些 Session。
5. 确认：`enter_worktree` 之后，对 worktree 之外原始项目的写入被拒绝；在 macOS 或 Linux 上完成第 1 步的授权后，worktree 内的 `git commit` 成功。


## v0.2.2-rc.3

<a id="upgrade-v0-2-2-rc-3-action-card-blocks"></a>

### 操作卡片改由回答里的代码块提出

> **摘要：** 个性化推荐的卡片改由回答里的 action-card 代码块提出；propose_action 工具、action-cards 的 queuedMessageLimit 字段和卡片的 callId 字段都已移除。

#### 变更

实验性的个性化推荐 Bundle 过去通过 `propose_action` 工具提出卡片。现在模型在最终回答末尾写一个围栏代码块，语言为 `action-card`，内容仍是 `action`、`title`、`brief` 与 `details`，`@deepseek-ai/dsh-action-cards` 从日志里的回答读出卡片。该工具不再声明，服务也不再有 `queuedMessageLimit` 配置字段：profile 的 `cordis.patch.yml` 里 `id: action-cards` 下留下的值会被忽略。

对注册卡片种类或调用该服务的插件：

- `ActionCardKind` 不再接受 `skill` 与 `invitation`；由种类自己的 Skill 告诉模型怎样写代码块、怎样邀请用户。
- `ActionCardProposal`、`ActionCardDecision`、`ctx.actionCards.act()` 与 `actionCards` Remote 用 `cardId`（类型 `ActionCardId`）指代卡片，不再用 `callId`；新写入的决定带 `cardId`。
- 本包不再导出 `ActionCardError`，`Config` 只剩 `enabled`（见[“个性化推荐” bundle 已移除](#upgrade-v0-2-2-rc-5-personalized-recommendations-bundle-retired)）。

用 `propose_action` 录下的会话不再显示这些卡片：这些调用显示为普通工具行，其决定也不再读取。受影响的是有这类会话的用户、改过 `queuedMessageLimit` 的用户和注册卡片种类的插件；随产品提供的 Bundle 无需改动。

#### 迁移

1. 从 profile 的 `cordis.patch.yml` 里 `id: action-cards` 条目中删除 `queuedMessageLimit`；条目里不再有其他内容时，删除整个条目。
2. 在注册卡片种类的插件里，从 `ctx.actionCards.register()` 中去掉 `skill` 与 `invitation`，并把它的 Skill 改为要求在最终回答末尾写一个 `action-card` 代码块、邀请句写在代码块之前，做法同 [`official-plugins.md`](../../packages/extensions/plugin-recommendations/skills/official-plugins.md)。
3. 插件读取提议或决定、记录决定或调用 `act()` 的地方，把 `callId` 改为 `cardId`。
4. 提一个某个种类的 Skill 会以卡片回应的问题；卡片出现在回答下方、过程区没有 `propose_action` 调用，即迁移完成。

<a id="upgrade-v0-2-2-rc-3-client-hmr-plugin-events-stream"></a>

### 插件事件流与浏览器同步配置

> **摘要：** `@deepseek-ai/dsh-client-hmr` 删除 `GET /plugins/events` 和 `EVENTS_ENDPOINT`，改用经过鉴权的 `pluginEvents/follow` Remote 流，浏览器插件在 `apply` 中接收同步配置。

#### 变更

`@deepseek-ai/dsh-client-hmr` 不再注册匿名 Server-Sent Events 路由 `GET /plugins/events`，也不再导出 `EVENTS_ENDPOINT`。图帧与重建帧改由经过鉴权的 Typert Remote 流 `pluginEvents/follow` 传递：每一代流先发一个包含完整图的 `baseline` 帧，之后发送 `graph` 与 `rebuilt` 帧。帧类型来自 `@deepseek-ai/dsh-client-hmr/types`。浏览器半侧在 `remoteAccess` 允许 `pluginEvents/follow` 时，经 Connection 与 API Gateway Client 半侧打开这条流；它不再读取 `window.__DSH_TRANSPORT__.fetch`，也不再使用 `EventSource`。Remote access 不允许 `pluginEvents/follow` 的 Peer 不再收到实时的图更新与重建更新。live share 观看者被授予了该动作，可以跟随插件图；与所有非 owner Peer 一样，它收到的是各插件的 schema 默认值，而不是实际配置的值。

图的每一行携带该插件的[同步配置](../../packages/client/modules/README.md#synced-plugin-configuration)。Client 半侧未导出 `Config` schema 的浏览器插件在 `apply` 中接收一个 `SyncedConfig` 对象，Host 半侧未声明 volatile 字段时该对象为空，此前接收的是 `undefined`。Client 半侧导出自己 `Config` schema 的插件，若其图行同时携带同步值，则激活失败。

受影响者：读取 `/plugins/events` 或导入 `EVENTS_ENDPOINT` 的自定义 shell、脚本和测试；通过 `__DSH_TRANSPORT__.fetch` 提供插件事件传输的 shell；非 owner Peer 未获 `pluginEvents/follow` 授权却需要跟随插件变更的部署；检查 `apply` 配置是否为 `undefined`，或在 Host volatile 字段之外还导出 Client `Config` 的浏览器插件。

#### 迁移

1. 把对 `/plugins/events` 的读取和 `EVENTS_ENDPOINT` 的导入替换为挂载 `@deepseek-ai/dsh-client-hmr/remote` 并跟随 `pluginEvents.follow(signal)` 的 Remote 客户端；与 [`src/client/index.ts`](../../packages/client/hmr/src/client/index.ts) 一样，把每个 `baseline` 帧视为对之前全部状态的替换。
2. 在自定义 shell 中，经 Connection 与 API Gateway Client 半侧提供 Remote carrier，而不是为该端点提供 `__DSH_TRANSPORT__.fetch` 处理函数。
3. 在每个需要跟随插件变更的 Peer 的 Remote access 策略中授予 `pluginEvents/follow`；没有该权限的 Peer 需重新加载页面才能看到变更。
4. 在浏览器插件中，不再把 `undefined` 的 `apply` 配置当作“没有配置”；通过 `@deepseek-ai/dsh-client-config/types` 中的 `SyncedConfig` 读取字段。
5. 对带有 Host volatile 字段的插件，删除 Client 半侧的 `Config` schema 导出，只在 Host 半侧保留 schema，共享接口放在 `src/types.ts`。
6. 确认：打开 Web 页面，启用或禁用一个插件，检查页面无需重新加载即更新，且浏览器不再发出 `/plugins/events` 请求。

<a id="upgrade-v0-2-2-rc-3-cordis-inspect-tool"></a>

### 使用单个 Cordis 检查工具

> **摘要：** cordis_inspect 工具替代 cordis_inspect_list 和 cordis_inspect_query。

#### 变更

`cordis_inspect` 替代 `cordis_inspect_list` 和 `cordis_inspect_query`。引用任一旧工具名称的自定义提示词、skill（技能）和工具调用方必须使用新名称及参数。省略 `query` 时返回 provider 目录；提供 `query` 时选择 provider 方法。

#### 迁移

1. 将 `cordis_inspect_list({})` 调用替换为 `cordis_inspect({})`。
2. 将 `cordis_inspect_query({ platform, provider, method, input })` 调用替换为 `cordis_inspect({ query: { platform, provider, method, input } })`。将 `platform`、`provider` 和 `method` 放在 `query` 内；`input` 仍为可选参数。
3. 确认 `cordis_inspect({})` 返回 provider 目录。从该目录中选择 provider 和方法，在 `query.input` 下提供符合其输入 schema 的参数，并确认查询返回所请求的数据。Client 查询需要已连接的页面。

<a id="upgrade-v0-2-2-rc-3-cordis-loader-entry-validation"></a>

### Loader 校验条目选项，Include 按 YAML 1.2 解析

> **摘要：** Cordis Loader 1.0.0-rc.9 与 Include 1.2.0 按 YAML 1.2 解析、拒绝格式错误的条目，applyEntryPatches 改为返回 PatchResult。

#### 变更

`@deepseek-ai/cordis-plugin-loader` 现在包含上游 Loader 1.0.0-rc.9，`@deepseek-ai/cordis-plugin-include` 包含 Include 1.2.0。受影响的是手写的 `cordis.yml`、`cordis.patch.yml` 与 overlay 文件，以及调用 Include 或 Loader 导出的代码：

- Include 和 `parseEntryYaml` 按 YAML 1.2 core schema 解析，不再使用 js-yaml 的 JSON schema。`0b101` 这样的二进制整数现在读作字符串 `'0b101'`。空的 `!!js` 标量现在读作空表达式，求值结果为 `undefined`，不再解析失败。
- 创建或更新条目前会校验条目选项。`name` 必须是字符串；`group` 必须是布尔值；`disabled` 必须是布尔值或 `!!js` 表达式；`group: true` 的条目必须带有 `config` 列表，空列表也要写出；`inject` 必须是字符串列表或映射；`isolate` 必须是映射，其值为 `true` 或字符串。此前能加载但含有这类值的条目现在会被拒绝，同级条目仍会启动；被拒绝的条目若是 `webserver` 等必需条目，`dsh` 会终止启动，否则输出警告。Include 文件中只要有一个条目不是映射，整个文件都会被拒绝。含 `:` 的 id 仍然可以使用。
- 解析错误、条目选项错误和配置校验错误都会以 `file:line:column` 指出文件位置。条目自身的模块找不到时，错误为 `ModuleNotFoundError`，不含 Node 的 `imported from` 部分；其 `code` 仍为 `ERR_MODULE_NOT_FOUND`。
- 替换 group `config` 的 patch 带来的子条目可以被后续 patch 定位，被替换掉的子条目则不能再被 patch。
- `applyEntryPatches(data, patches, warn)` 返回 `{ data, index }`，不再直接返回条目列表；它会把生成的 id 写入 `patches` 中被替换的 group `config` 里的匿名条目。`parseEntryYaml` 抛出 `yaml` 包的 `YAMLError`，不再抛出 js-yaml 的 `YAMLException`。

#### 迁移

1. 必须保持为数字的二进制整数改写为十进制或十六进制。
2. 对每个 profile 运行 `dsh --dump-config`。解析错误现在会给出行号和列号；按提示修正对应的值。
3. 给每个缺少 `config` 的 `group: true` 条目加上 `config: []`，例如子条目全部来自 patch `insert` 的 group。启动 profile，检查日志中的 `invalid entry options` 和 `invalid config`，在给出的位置修正列出的每个路径。
4. 如果后续 patch 针对的是某个 group 的子条目，而该 group 的 `config` 已被前面的 patch 替换，确认该子条目现在会应用这个 patch。
5. 在代码中读取 `applyEntryPatches(...).data`；如果 patch 列表必须保持不变，传入 `structuredClone(patches)`。捕获解析错误时不要依赖 js-yaml 的类型；`entryYamlErrorPosition(error)` 仍会返回错误位置。
6. 确认 `dsh --dump-config` 输出预期的条目，且 profile 启动时不再出现上述诊断。

<a id="upgrade-v0-2-2-rc-3-create-worktree-tool-merged"></a>

### `enter_worktree` 取代 `create_worktree`

> **摘要：** 模型工具 `create_worktree` 被移除；`enter_worktree` 创建工作树，或进入同名的已有工作树。

#### 变更

实验性包 `@deepseek-ai/dsh-experimental-tool-worktree` 不再注册模型工具 `create_worktree`。取代它的 `enter_worktree({ name?, from? })` 把 Session 移入它所在检出的工作树池（默认 `.agents/worktrees/`）中的工作树：

- 池中已有名为 `name` 的已登记工作树时，调用进入该工作树，不改变 Git 状态和文件。`create_worktree` 在名称已存在时失败。
- 否则调用从 `from`（默认 HEAD）创建新的分支与检出目录并进入，与 `create_worktree` 相同。省略 `name` 时用生成的名称新建。
- `from` 表示要新建工作树：名称已被占用时，调用以 `WORKTREE_ALREADY_EXISTS` 失败。

结果新增 `created`，新建工作树时为 true。进入已有工作树的结果没有 `baseCommit`，其 HEAD 分离时也没有 `branch`。`exit_worktree` 可以离开这两种工作树，把 Session 送回它来自的检出。

`ctx.worktrees.create` 的行为不变；新增的 `ctx.worktrees.enter(agent, { name })` 进入已有的工作树。

受影响的对象：提到 `create_worktree` 的提示词、技能与评测集；调用 `tools.create_worktree` 的 PTC 程序；读取工具结果的 Host 代码。已存储的 Session 中记录的 `create_worktree` 调用仍是历史，新的调用返回 `unknown tool "create_worktree"`。

#### 迁移

1. 在提示词、技能、脚本化的模型轮次和 PTC 程序中，把 `create_worktree` 替换为 `enter_worktree`。参数 `name` 与 `from` 的含义不变。
2. 任务需要全新的工作树而名称可能已被占用时，传入 `from` 或省略 `name`，避免无提示地进入已有的工作树。其他情况读取结果中的 `created`。
3. 读取工具结果的代码要把 `baseCommit` 与 `branch` 当作可选。
4. 确认：启用工作树组合包后，首个请求的工具列表中有 `enter_worktree` 与 `exit_worktree`，没有 `create_worktree`。

<a id="upgrade-v0-2-2-rc-3-deepseek-file-policy"></a>

### 为 DeepSeekFileStore 解析文件上传策略

> **摘要：** 直接调用 DeepSeekFileStore 的代码需要传入解析后的文件上传策略。

#### 变更

已发布的 `DeepSeekFilePolicy` 类型新增四个必填字段，分别为 `uploadConcurrency`、`uploadMaxRetries`、`uploadRetryDelayMs` 和 `uploadTimeoutMs`。自行构造策略并调用 `DeepSeekFileStore` 的 TypeScript 代码需要更新。

#### 迁移

1. 从 `@deepseek-ai/dsh-llm-deepseek` 导入 `resolveAdapterOptions`。将原先手动构造的策略替换为 `resolveAdapterOptions(options).filePolicy`。如果用过自定义的文件有效期、提前刷新时间或清理数量，在 `options` 中分别传入 `fileExpiresAfterSeconds`、`fileRefreshMarginSeconds` 和 `fileQuotaCleanupBatch`。
2. 对调用代码运行类型检查，再用 `ensureUploaded` 上传一张图片。返回的记录中应包含该图片的 Files API ID。

<a id="upgrade-v0-2-2-rc-3-deepseek-refusal-code"></a>

### DeepSeek 内容拒答错误码

> **摘要：** DeepSeek 流式内容拒答的错误码从 MALFORMED_RESPONSE 改为 CONTENT_REFUSED。

#### 变更

当 DeepSeek 以 `stop_reason: "refusal"` 结束模型流时，DSH 在 LLM 的错误终止块和失败轮次的 `turn/end` 错误中报告 `CONTENT_REFUSED`。此前，适配器对这一停止原因报告 `MALFORMED_RESPONSE`。

#### 迁移

1. 在对 LLM 错误终止块或 `turn/end` 错误分类的代码中处理 `CONTENT_REFUSED`，向用户说明提供方已拒绝该请求。
2. 回放一条以 `refusal` 结束的 Messages 流，确认处理程序进入拒答分支。

<a id="upgrade-v0-2-2-rc-3-deepseek-request-auth"></a>

### DeepSeek 消费方通过 ctx.deepseekAuth 鉴权

> **摘要：** DeepSeek 模型路由和 Web 提供方要求挂载新的 dsh-deepseek-auth 插件；移除 llm-deepseek 的凭据辅助函数、dsh-llm 的 API 密钥检查、路由插件的配置导出和账号服务对 Agent 的检查。

#### 变更

`@deepseek-ai/dsh-deepseek-auth` 提供 `ctx.deepseekAuth`，为一次 DeepSeek 请求释放 API 密钥或账号登录凭据。`@deepseek-ai/dsh-llm-deepseek-api-key`、`@deepseek-ai/dsh-llm-deepseek-account`、`@deepseek-ai/dsh-web-deepseek-api` 和 `@deepseek-ai/dsh-web-search-deepseek` 把它声明为对等依赖（peer dependency），并且只在挂载了它的组合中启动。`base` 与 `sdk-minimal` 两个组合包挂载它。

`@deepseek-ai/dsh-llm-deepseek` 不再导出 `resolveDeepSeekApiKey`、`deepSeekApiKeyConfigured`、`resolveDeepSeekAccountToken` 和 `rejectDeepSeekAccountToken`。`DeepSeekAdapterOptions.resolveAuth(connection, endpoint)` 返回 `DeepSeekRequestAuth | undefined`，`DeepSeekRequestAuth` 新增可选的 `revoked` 信号，新增的 `missingCredential` 选项命名凭据缺失的失败。`createModelListingCache` 的 `credential(url)` 返回请求头，其 `load` 变为可选。

`@deepseek-ai/dsh-llm` 不再导出 `normalizeApiKey` 和 `assertUsableApiKey`。`@deepseek-ai/dsh-credentials` 导出 `normalizeApiKey(raw)`、`resolveCredentialRef(ctx, ref)` 和 `credentialRefConfigured(ctx, ref)`。

`@deepseek-ai/dsh-llm-deepseek-api-key` 不再导出 `plainOptions` 和 `resolveAdapterOptions`；`@deepseek-ai/dsh-llm-deepseek-account` 不再导出 `plainAccountOptions` 和 `resolveAccountOptions`。账号路由插件在退登后取消其运行中的 Agent，并注册运行中任务报告。

`@deepseek-ai/dsh-deepseek-account` 新增仅限 Host 的 `resolveRequestCredential(url)` 与 `registerRunningTaskReport(report)`，并将 `resolveToken(url)` 与 `rejectToken(token)` 改为私有；`hasRunningAccountTasks()` 根据注册的报告作答，不再读取 `ctx.agents`。退登会中止已释放凭据的 `revoked` 信号，从而结束在途的账号请求：回合之外的模型请求以 `ACCOUNT_SIGN_IN_REQUIRED` 失败，Search 与 Fetch 以 `WEB_PROVIDER_ERROR` 失败。该包移除 `dsh-agent` 与 `dsh-llm` 对等依赖，并以不变的名字从 `packages/credentials/` 移至 `packages/account/`。

没有账号路由时，Search 与 Fetch API 把账号凭据发往 `DEEPSEEK_BASE_URL` 所指的 origin，并拒绝不是不含内嵌凭据的 HTTP(S) URL 的值。在 `auto` 计费下，`deepseek-account` 或 `deepseek-official` 上的会话在其路由插件未挂载时先尝试 API 密钥，再尝试账号凭据。`DeepSeekSearchProviderOptions` 用 `authorize(endpoint, signal)` 替换 `resolveAccountToken`、`rejectAccountToken` 与 `resolveApiKey`。

#### 迁移

1. 凡是不经 `base` 或 `sdk-minimal` 组合包而挂载上述四个插件之一的组合，都加入 `- name: '@deepseek-ai/dsh-deepseek-auth'`。用 `ctx.plugin()` 挂载它们的代码先挂载该包的默认导出。
2. 用 `ctx.deepseekAuth.authorize({ consumer, accepts, destination })` 替换被移除的 `llm-deepseek` 辅助函数：发送返回的 `headers`，存在 `reject()` 时在 HTTP 401 之后调用它，并在 `revoked` 中止时结束请求。存在性检查使用 `candidates()`。
3. 用 `@deepseek-ai/dsh-credentials` 的 `normalizeApiKey` 替换 `assertUsableApiKey`，并依据它的 `reason` 抛出自己的错误。
4. 在自定义的 `DeepSeekAdapter` 或 `registerDeepSeekProvider` 消费方中，没有凭据时让 `resolveAuth` 返回 `undefined`，并为路由专属的失败提供 `missingCredential`。向 `createModelListingCache` 传递凭据请求头而不是 token。
5. 用路由插件自身的 `Config` 替换对其配置导出的导入。
6. 让 `deepseekAccount` 替身实现 `resolveRequestCredential` 并返回 `revoked` 信号；为 `hasRunningAccountTasks()` 提供 `ctx.agents` 的替身改为注册报告。
7. 把工作区引用更新为 `packages/account/deepseek-account`；npm 包名、Remote 命名空间和配置键均不变。
8. 把 `DeepSeekSearchProviderOptions` 中的 `resolveAccountToken`、`rejectAccountToken` 与 `resolveApiKey` 替换为 `authorize`。
9. 对调用方做类型检查，然后在每个改动过的组合里各发起一次 DeepSeek 模型请求和一次 Web 搜索。

<a id="upgrade-v0-2-2-rc-3-forge-command-rules"></a>

### Forge 提供方注册绑定变更请求的命令

> **摘要：** forge-session 不再自行识别 gh 命令；由 forge 提供方注册绑定变更请求的命令，已有的 forgeChangeRequests 检查点会重新折叠一次。

#### 变更

`@deepseek-ai/dsh-experimental-forge-session` 过去自行识别 `gh pr create`、`gh pr view`、`gh pr edit` 与 `gh pr checkout`。现在它只识别 forge 提供方通过 `ctx.forgeSession.registerCommands(rule)` 注册的命令：`@deepseek-ai/dsh-experimental-forge-github` 注册 `gh`，`@deepseek-ai/dsh-forge-gitlab` 注册 `glab`。加载 forge-session 但不加载 forge-github 的组合，不再从 `gh` 命令绑定 pull request；`git push` 发现、`track` 与已记录的绑定不变。规则注册后，每个 Session 此前执行过的命令同样会绑定。

`forgeChangeRequests` 投影的状态版本现由已注册的规则派生，因此此前版本检查点中的每一行都会被丢弃一次：每个 Session 下次被读取时重新折叠其日志，在此之前 Session 列表不显示它的缓存绑定。绑定不会丢失。对未写明主机的编号，`gh` 查询现在执行 `gh pr view <number> --repo <repository> --json url --jq .url`。

受影响的是自定义 `cordis.yml` 组合与注册命令规则的代码。forge 套件会加载两个提供方，无需改动。

#### 迁移

1. 在加载 forge-session 的组合中，同时加载 `@deepseek-ai/dsh-experimental-forge-github` 以识别 `gh` 命令、加载 `@deepseek-ai/dsh-forge-gitlab` 以识别 `glab` 命令，或两者都加载。
2. 若要绑定其他 CLI 的命令，像 `packages/experimental/forge-github/src/commands.ts` 那样，从注入 `forgeSession` 的插件中通过 `ctx.forgeSession.registerCommands` 注册一条 `ForgeCommandRule`，并在其对任何命令的分类发生变化时提高 `version`。
3. 打开一个执行过 `gh pr create` 的 Session；forge 面板列出该命令打印的 pull request 时，迁移即已生效。

<a id="upgrade-v0-2-2-rc-3-forge-provider-hosts"></a>

### Forge 提供方声明主机、名称、登录方式与评审结论

> **摘要：** ForgeProvider 必须列出所服务的主机并给出名称，ForgeReadiness 带有登录命令，ForgeReviewData 列出读者可提交的评审结论。

#### 变更

`ForgeProvider` 新增三个必需成员：`hosts`，提供方服务的小写主机名；`label`，读者熟知的这些主机的产品名，例如 `GitHub`；`changeRequestNoun`，取值 `'pull-request'` 或 `'merge-request'`。提供方列出的主机（不区分大小写）已被另一个已注册的提供方列出时，`ctx.forge.register` 会抛出错误。`ctx.forge.describe(forge)` 返回 `ForgeDescription`，面板用它在文案中称呼代码托管平台。

`ForgeReadiness` 新增必需的 `signIn: { command } | null`。Forge 面板在登录提示中显示这条命令，不再自行为 `github` 家族拼出 `gh auth login`。

`ForgeReviewData` 新增必需的 `reviewEvents`，即托管平台允许当前用户在提交的评审中记录的结论。评审对话框只提供这些结论，取代它原先内置的规则：拉取请求的作者只能评论。

受影响的是第三方提供方，以及构造这些值的代码。所有类型都来自 `@deepseek-ai/dsh-experimental-forge`。GitHub 提供方按其 `hosts` 设置填写 `hosts`，`label` 为 `'GitHub'`，`changeRequestNoun` 为 `'pull-request'`，`gh` 未登录时给出 `signIn`，拉取请求的作者只得到 `['comment']`。

#### 迁移

1. 为每个 `ForgeProvider` 添加 `hosts`、`label` 与 `changeRequestNoun`。列出提供方会映射其 remote 或变更请求 URL 的每个主机，并确认其他已加载的提供方没有列出其中任何一个。
2. 在每个 `readiness` 结果中返回 `signIn: null`，或带有登录 shell 命令的 `{ command }`。
3. 在 `readReview` 的结果中返回 `reviewEvents`：当前用户可以提交的结论；`viewerCanReview` 为 false 时返回 `[]`。
4. 运行类型检查，再启动加载你的提供方的 profile；类型检查通过且 `ctx.forge.register` 没有抛出错误即完成迁移。

<a id="upgrade-v0-2-2-rc-3-profile-context-overlay-paths"></a>

### 从文件读取命令行 overlay

> **摘要：** ProfileContext 以 overlay 文件路径取代已解析的 overlay，每次组合都会重新读取这些文件。

#### 变更

`@deepseek-ai/dsh-app-boot` 的 `ProfileContext`（以 `ctx.profileContext` 提供）不再包含 `overlays: readonly PatchOptions[]`，改为 `overlayPaths: readonly string[]`：按命令行顺序排列的 `--patch` 文件绝对路径。`readProfilePatches()` 每次调用都会读取这些文件，因此返回当前的 overlay 内容，并在 overlay 文件缺失或无效时抛出异常。启用 `dsh-hmr` 时，编辑 `--patch` 文件会重新组合运行中的 profile。读取 `profileContext.overlays` 的插件，以及构造 `ProfileContext` 的启动器或测试会受到影响。

#### 迁移

1. 将对 `ctx.profileContext.overlays` 的读取替换为 `ctx.profileContext.overlayPaths.flatMap(path => loadOverlayPatches(binName, path))`，它返回相同的 overlay 层。只有需要 bundle、profile、home 与 overlay 各层的完整组合结果时，才调用 `readProfilePatches(binName, ctx.profileContext)`。
2. 在构造 `ProfileContext` 的代码中，将 `overlays: [...]` 替换为 `overlayPaths: [...]`。内存中的 overlay 行需先写入 patch 文件，再传入该文件的绝对路径。
3. 运行类型检查确认迁移完成：`ProfileContext` 值上不再存在 `overlays` 属性。

<a id="upgrade-v0-2-2-rc-3-ptc-mcp-image-values"></a>

### 已接受的 MCP 图片块成为 PTC `Image` 值

> **摘要：** 已接受的 MCP 图片块携带附件引用，并以 Image 值而非 base64 JSON 传给 PTC 程序。

#### 变更

MCP 工具结果保留其规范值 `{ content, structuredContent? }`。每个进入持久模型上下文的图片块现在除原有的 `type`、`mimeType` 和 `data` 字段外，还携带 `attachment` 引用。被拒绝的图片仅保留原有字段。

在 PTC 模式下，形如 `{ type: 'image', attachment }` 且其附件出现在最终工具结果中的每个值条目都会变为 `Image`，与 `read_image` 和 CUA 截图返回的值相同。此前，程序收到的是 base64 图片块，因此 `inspect(result)` 输出 base64 数据，包括文本与图片在内的完整结果内容则自动作为额外模型上下文附加。现在 `inspect` 展示图片，且结果的文本与图片仅在程序 inspect 时进入对话，与原生 CUA 截图相同。返回值未引用最终结果中的每张图片，或程序无法读取某个图片文件时，程序接收原始块，完整的结果内容仍与此前一样自动附加。被输出策略移除的图片块保留 `attachment` 字段，但仍为 JSON。

从已接受的 MCP 图片块读取 `data` 或 `mimeType`、或依赖其结果文本自动附加的 PTC 程序，以及将 MCP 工具值与服务器原始结果比较的代码会受到影响。

#### 迁移

1. 在 PTC 程序中，inspect `Image` 以及模型需要的结果文本，或通过 `path` 读取图片文件：

   ```js
   const result = await tools.mcp__server__screenshot({});
   const image = result.content.find(block => block instanceof Image);
   inspect(image);
   ```

2. 程序需要字节数据时，读取 `image.path`，不要解码 `data`。
3. 在将 MCP 工具值与服务器结果比较的代码中，允许已接受图片块上新增的 `attachment` 字段。
4. 使用接受图片输入的模型路由运行上面的示例。确认 `run_code` 结果包含图片且不含 base64 文本。

<a id="upgrade-v0-2-2-rc-3-ptc-output-limit"></a>

### PTC 输出截断

> **摘要：** PTC 展示输出超限后截断输出，程序继续执行。

#### 变更

Node PTC 运行时在耗尽 `maxOutputBytes` 后丢弃后续展示输出，执行仍遵循原有超时和取消规则。截断本身不再终止进程或清空保留变量，环境初始化也适用。

`PtcRunResult.outputTruncated` 标记捕获输出或诊断被截断，与 `error` 独立。后续异常、超时或取消保留实际失败类型。要求返回的 JSON 完成值优先于捕获输出，并保持无损；无法容纳的完成值仍以 `output-limit` 失败。

`run_code` 和通过 `createRunCodeTool` 创建的工具在程序正常结束时返回成功，携带 `outputTruncated: true` 和可见的截断提示。失败执行保留原有错误码，并说明输出截断。历史 Session 记录保持不变。

#### 迁移

1. 将截断视为输出不完整，而非执行停止的证据。需要遗漏信息时读取当前状态；不要仅为恢复日志而重复已完成的动作。
2. 更新运行时消费者，分别检查 `outputTruncated` 和 `error`。即使捕获输出被截断，成功返回的必需完成值仍然完整。
3. 自定义 Node bootstrap 部署需与宿主一起更新：私有协议版本为 5，包含不取消执行的输出抑制操作。声明版本 3 或 4 的 bootstrap 会在程序分发前被拒绝。
4. 验证超限前后的动作均会完成，保留变量仍可使用，且后续异常、超时和取消仍报告原来的结果。展示 CUA 截图时使用 `inspect(await window.getScreenshot())`。

<a id="upgrade-v0-2-2-rc-3-ptc-tool-result-inspection"></a>

### PTC 工具结果展示与 bootstrap 协议 5

> **摘要：** 直接展示未修改的 PTC 工具对象和数组结果时使用工具渲染文本，自定义 Node bootstrap 须升级到协议 5。

#### 变更

PTC 工具保留声明的 JSON 返回值。无论是否附带展示元数据，字段访问、拷贝和 JSON 序列化都操作原有数据；只供宿主使用的描述符不会暴露给程序。此前，`inspect(result)` 使用 Node 的通用对象格式展示对象或数组。现在，原结果未被修改且其输出仅包含文本时，会展示工具最终渲染的文本。该文本包含已完成的输出策略修改；展示不会重新运行工具或再次调用 `output.render`。仅针对日志的替换不影响此文本。

非空的关联文本独占一个输出组。执行 `inspect('result:', result, 'done')` 时，先输出标签并换行，再输出工具文本，随后另起一组输出 `done`。同组普通值仍以空格分隔。

字段选择、拷贝、修改后的结果，以及嵌套在其他值中的结果，仍使用通用格式。标量结果、Image 和混合文本与图片的输出保持原有行为。依赖完整工具结果展示文本的程序和检查会受到影响。可展示的容器可以保留 Image 字段：直接展示容器时输出附带文本；单独展示图片字段时输出该图片。

Node bootstrap 协议从 3 升至 5。`HostMethods.invoke` 的回复现在使用 `{ value: flatWire, inspection?: string }`。自定义 `launch.bootstrapPath` 部署必须更新 bootstrap；内置 bootstrap 随宿主一同更新。

#### 迁移

1. 保留 `inspect(result)` 可展示工具渲染的文本。如需展示对象结构，改为展示拷贝或选定字段：

   ```js
   const result = await tools.read({ file_path: "README.md" });
   inspect(result);
   inspect({ ...result });
   inspect(result.lines);
   ```

2. 对数组结果，使用 `inspect([...result])` 以通用格式展示元素。更新依赖此前完整结果对象格式的预期输出。
3. 如果实现了第三方 `PtcRuntime`，请识别绑定返回的 `@deepseek-ai/dsh-ptc-runtime` 包中的 `PtcInspectableValue`。将 `.value` 作为程序的对象或数组，并为该未修改的原值关联 `.text`，供直接 `inspect` 使用。不要暴露包装对象，也不要向程序字段添加展示元数据。
4. 如果配置了 `launch.bootstrapPath`，请在执行环境中部署匹配版本的 `@deepseek-ai/dsh-ptc-runtime-node` bootstrap 及其依赖。使用包内构建产物 `lib/process.js`，或默认采用 REPL 的 `lib/persistent-process.js`。自定义协议实现必须处理新的回复信封和[输出抑制](#upgrade-v0-2-2-rc-3-ptc-output-limit)，并声明协议 5；只改版本号并不足够。
5. 运行上面的示例。确认第一次展示工具渲染的文件文本，后两次分别展示对象和数组数据。对于自定义提供方，还须确认字段访问和 `JSON.stringify(result)` 使用原有数据。对于自定义 bootstrap，确认 PTC 程序启动时不再报告协议不匹配。

<a id="upgrade-v0-2-2-rc-3-session-fork-source"></a>

### fork 创建接收父来源

> **摘要：** Agent 工厂调用方在 seed 之外指定共享的父前缀来创建 fork。

#### 变更

fork 在 `seed` 之外传入 `CreateAgentOptions.parentSource: { sessionId, endSeq }`：父会话和子会话共享的父前缀长度（不包含末端位置）。前 `endSeq` 条 seed 事件必须是持久化读取或观察返回的父会话已存储事件。工厂把构造完成的 log 连同该父来源作为 `SessionPersistenceCreateOptions.parentSource` 传给后端，后端在 `create()` 返回前存储：SQLite 排空实时父写者、引用已持久化前缀并只写入 `endSeq` 之后的事件；JSONL 复制整个 log。父会话已存储历史短于 `endSeq` 时，SQLite 以 `SESSION_FORK_PREFIX_NOT_PERSISTED` 拒绝创建。

`session/fork` Remote 请求及其包含截点的 `atSeq` 保持不变。父会话后续事件不会扩展子会话历史。Agent（智能体）工厂调用方仍可通过完整 `seed` 事件直接回放或恢复历史，`ContinuableCreateSpec.seed` 仍提供子代理前缀。

#### 迁移

1. 当历史来自父 Session 时，在 `seed` 之外加上 `parentSource: { sessionId, endSeq }`；保留 `inheritedEventCount` 和 `meta.isSeeded`。
2. 按持久化返回的原样提供父前缀。冷观察的 `persistedEventCount` 限定 `endSeq`；其后的事件（例如中断轮次修复）属于子会话。
3. 从已完成轮次 fork，重新打开子会话并确认其包含所选历史。再向父会话追加一个轮次，确认子会话历史保持不变。来源字段见 [Agent 创建参考](../../packages/core/agent/README.md#use-this-package)，后端存储见[持久化服务](../../packages/session/session-persistence/README.md)。

<a id="upgrade-v0-2-2-rc-3-session-panel-entries"></a>

### 会话标题栏入口移入会话面板

> **摘要：** 后台任务、子智能体与 forge 变更请求从会话标题栏和右侧边栏移入会话面板，子智能体页脚 slot 随之移除，forge 标签页类型退役。

#### 变更

Web 与 Desktop 的会话标题栏此前显示后台任务按钮、子智能体按钮（其菜单末尾是 `conversation.session.header.actions.subagent.footer` slot），以及启用 forge 套件时打开 `forge-panel` 右侧边栏标签页的变更请求按钮。这些入口现在位于由标题栏开关打开的[会话面板](../../packages/client/ui-session-panel/README.md)中：

- [`dsh-client-ui-jobs`](../../packages/client/ui-jobs/README.md) 与 [`dsh-client-ui-subagent`](../../packages/client/ui-subagent/README.md) 注册“后台任务”与“子智能体”分栏；子智能体页脚 slot 已移除，原来填充它的共享任务板现在是独立的“共享任务”分栏。
- `dsh-experimental-client-ui-forge` 注册“变更请求”分栏、“环境”分栏中的检出行与本地变更行，以及开关上的提醒标记。它不再注册 `forge-panel` 标签页类型及其标题，也不再注册 `conversation.session.header.utilities` 条目；变更视图仍使用 `forge-changes` 标签页类型。
- forge 变更视图扩展 API 中，`ctx.forgeChanges.kinds` 只保留 `changes`，因为 `panel` 指的是已退役的标签页类型；`forge.change-request.card.actions` slot 的 owner props 不变，改为渲染在“变更请求”分栏每张卡片的操作菜单之前。
- 类型导出随组件改名：`JobsSection*` 取代 `JobListAction*`/`JobListInjected`，`SubagentsSection*` 取代 `SubagentCatalogAction*`，forge 的 `ChangeRequestsSection*`、`ChangeRequestsActions*`、`CheckoutRow*`、`LocalChangesRow*` 与 `AttentionIndicator*` 类型取代 `ForgeTab*`、`HeaderButton*` 与 `LocalChangesCardProps`。

注册到旧页脚 slot、打开 `forge-panel` 标签页类型、读取 `ctx.forgeChanges.kinds.panel` 或导入已移除类型的 Client 插件与运行时扩展会受影响。恢复右侧边栏时，`forge-panel` 标签页不再显示。Session 数据与配置键不变。

#### 迁移

1. 在 Client 插件与运行时扩展中，把对 `conversation.session.header.actions.subagent.footer` 的注册改为带自己的 `id`、`order` 和 `label` 的 `conversation.session.panel.section` 注册，并移除旧 slot 的子 slot 声明。
2. 把 `ctx.sidebarRight.openTab('forge-panel')` 之类的调用与对 `ctx.forgeChanges.kinds.panel` 的读取改为提示用户打开会话面板；如需在变更请求旁放置内容，按[会话面板 README](../../packages/client/ui-session-panel/README.md) 的说明注册 `conversation.session.panel.section` 条目。
3. 按“变更”中列出的名称更新类型导入。
4. 运行 `pnpm run typecheck`，然后在 Web 中打开一个 Session，点击标题栏中的会话面板开关，在其独立分栏中找到这些内容，即确认迁移完成。

<a id="upgrade-v0-2-2-rc-3-session-retain-conversation-facet"></a>

### 渲染 Session 时请求 `conversation` 子要素

> **摘要：** 渲染 Session Conversation 的 Client 插件需以 conversation 子要素 retain 该 Session。

#### 变更

`@deepseek-ai/dsh-api-session-controller/client` 中的 `sessions.retain()` 接受可选的 `facets` 记录。每个引用仍会保活 Session 的历史流，但 Conversation 组装现在只在某个引用保留了 `@deepseek-ai/dsh-client-ui-conversation` 声明的 `conversation` 子要素时才运行。原有调用签名仍可编译。若 Client 插件以自己的来源 retain Session、并在 `SessionProvider` 中渲染它，却未请求该子要素，它显示的是其他视图上次渲染该 Session 时的 Conversation 快照或空快照，quota 提示也不再出现。内置的主视图、右侧边栏 Session 视图和 subagent 侧栏聊天已经请求该子要素；仅为调用 Session 操作而 retain 的插件不受影响。

`retain()` 还接受 `connection`，默认 `true`；`false` 只保活 Session 对象及其本地状态（如输入框草稿），不保留事件连接和事件窗口。通过 `sessions.retainInfo(id)` 读取的 `SessionRetainInfo` 新增可选的 `retainedFacets` 与 `connectionCount` 计数，为零时字段不存在。

#### 迁移

1. 找出每个把引用交给渲染 Conversation 内容的 `SessionProvider` 的 `sessions.retain(target, { source: ... })` 调用。
2. 为这些调用加上该子要素：

   ```ts ignore-check
   sessions.retain(target, { source: 'myPanel', facets: { conversation: true } })
   ```

3. `sessions.using()` 调用以及只调用 Session 操作的引用保持不变；只有在既不需要事件也不需要历史时才传 `connection: false`。
4. 确认迁移：在你的视图中打开一个主视图未显示的 Session，从中发送一条 prompt，确认回复会在你查看时出现；视图打开期间，`sessions.retainInfo(id).getSnapshot().retainedFacets?.conversation` 读到正数。

<a id="upgrade-v0-2-2-rc-3-settings-section-plugins-page"></a>

### 删除内置插件分区

> **摘要：** 删除「设置 → 内置插件」、它的两个包和 `settings.plugins.tab` slot；插件设置页同时出现在插件页面。

#### 变更

「设置 → 内置插件」及其包 `@deepseek-ai/dsh-client-ui-settings-plugins` 和 `@deepseek-ai/dsh-client-ui-settings-plugin-inventory` 已删除，`settings.plugins.tab` slot 和 `SettingsPluginsTabOwnerProps` 也一并删除。「设置 → 插件管理」改为打开插件页面。`settings.section` 条目仍显示在设置中。当模块与注册包相同的已列出 bundle 行、或该 bundle 本身没有注册自己的 `plugins.row.config` 或 `plugins.bundle.config` 时，插件页面也会在该行或该 bundle 页面上显示这个条目；在插件页面上，条目的 `close` 回到打开它的视图，而不是关闭设置。两处都通过 `settings.section.view` Factory 渲染条目，该 Factory 由 ui-settings-general 注册并声明 `settings.section`。

#### 迁移

1. 从 profile manifest 和 `cordis.yml` 中删除指向这两个已删除包的条目。
2. 把 `settings.plugins.tab` 贡献改为 `settings.section` 页面，或 `plugins.bundle.config` 等插件页面 slot。
3. 调用 `close()` 后必须离开设置的 `settings.section` 页面（例如启动 Session 之后）需要自行导航，因为在插件页面上 `close()` 只回到上一个视图。
4. 在插件页面打开该插件的 bundle，确认其设置页出现在那里（该行或 bundle 注册了自己的配置时除外）和设置中。

<a id="upgrade-v0-2-2-rc-3-subagent-initial-task-source"></a>

### 子 agent 初始任务改为 agent 消息

> **摘要：** 进程内可续聊子 agent 的初始委派任务改为记录成来自父 agent 的 agent-message，不再是 user 消息。

#### 变更

由 `subagent-spawn-in-process` 或 `subagent-fork-in-process` 启动的进程内可续聊子 agent，把初始委派任务记录为来自父 agent 的消息。其 `user/message` 的 source 从 `{ "kind": "user" }` 变为 `{ "kind": "agent-message", "form": "relay", "senderSessionId": "<父级 Session id>" }`，正文在任务内容块之前多一个文本块 `Agent <parent name> sent a message: `。子 Session 日志、SDK Session 事件通知和 Python SDK 结果都使用新形式。升级前写入的 Session 保持旧形式。

把 `user` 来源当作真人输入的使用方不再作用于该任务：任务中的 `$skill` 不再加载 skill，任务中的 Session 引用不再展开，Markdown 导出与 turn 大纲不包含该任务，没有真人消息的子会话不再生成回退标题。真人直接发给子 agent 的消息保持 `user` 来源和原文。

#### 迁移

1. 如果代码把子会话的第一条 `user` 来源消息当作任务，改为匹配 `senderSessionId` 等于子 Session `parentSession` 的 `agent-message` 来源，并去掉第一个内容块后读取任务文本。对升级前写入的 Session 仍接受 `user`。
2. 如果委派任务依赖 `$skill` 加载 skill，改为在任务中写明 skill 名称，由子 agent 调用 `skill` 工具。
3. 启动一个可续聊子 agent，确认其第一条非上下文 `user/message` 使用 `agent-message` 来源并带有发送方前缀。

<a id="upgrade-v0-2-2-rc-3-subagent-model-selection-live-setting"></a>

### 从当前设置读取 subagent 模型选择

> **摘要：** Subagent 模型选择在每次调用时读取当前 Host 设置，不再使用每个 Session 记录的策略。

#### 变更

Host 的 `@deepseek-ai/dsh-tool-subagent/model-selection-settings` 服务在创建 Agent（智能体）时不再追加 `subagent/model-selection-policy`。允许模型选择的 `subagent` 工具在显式选择路由时读取 `ctx.subagentModelSelection.allowedRoutes()`，`list_subagent_models` 在每次调用时读取它，因此设置编辑会对所有运行中、已恢复和子 Session 的下一次调用生效。设置关闭或服务未挂载时，显式选择只允许当前父级路由。早期版本中记录过策略的 Session 会忽略该策略，改用当前设置。

启用但路由列表为空、格式无效或重复的设置不再使 Agent 创建失败；读取它的显式选择和发现调用会抛出错误码为 `INVALID_MODEL_SELECTION_SETTINGS` 的 `SubagentError`。普通委派和关闭模型选择的工具不读取路由列表。Host 设置关闭时会在读取或校验列表之前返回。该服务不再注入 `sessions` 或 `sessionProjections`，`@deepseek-ai/dsh-tool-subagent` 也不再注入 `sessionProjections`。已移除 `subagentModelSelectionProjectionDefinition`、`subagentModelSelectionPolicy` 和 `SubagentModelSelectionSettings` 导出。

#### 迁移

1. 将读取 `subagentModelSelectionPolicy` 投影或 `subagent/model-selection-policy` 事件的代码替换为 `ctx.subagentModelSelection.allowedRoutes()`；它返回已授权路由，选择关闭时返回 `undefined`。
2. 如果已有 Session 需要保留早期的允许列表，在 `subagent-model-selection-settings` 命名空间中设置该列表；已记录的事件不再生效。
3. 确认变更：在已打开的 Session 中启用设置并配置一条路由，然后不带参数调用 `list_subagent_models`，确认它列出该路由的提供方。关闭设置后，确认显式委派到该路由会以 `MODEL_ROUTE_NOT_ALLOWED` 失败。

<a id="upgrade-v0-2-2-rc-3-upstream-skills-base-row"></a>

### 上游技能基础行

> **摘要：** 基础 profile bundle 新增 `upstream-skills` 行；禁用了 `skill` 行的组合中，该行保持等待状态，启动时多出一条警告。

#### 变更

基础 profile bundle 新增 `upstream-skills` 行（`@deepseek-ai/dsh-upstream-skills`），它是注入 `skills` 的 Host 服务。保留 `skill` 行的组合不受影响。禁用了 `skill` 行、又没有禁用 `upstream-skills` 的 `cordis.yml`、patch 或 overlay 会让新行一直处于等待状态，每次启动在 stderr 多输出两行：

```text
dsh: warning: 1 entry did not activate
upstream-skills (@deepseek-ai/dsh-upstream-skills): pending (waiting for service: skills)
```

原本已经报告未激活条目的组合，条目数加一，并把这一行与其他条目一起列出。

#### 迁移

1. 在每个禁用了 `skill` 行的 `cordis.yml`、patch 或 overlay 中，紧挨着它禁用新行：

   ```yaml
   - id: upstream-skills
     name: '@deepseek-ai/dsh-upstream-skills'
     disabled: true
   ```

2. 启动该 profile，确认 stderr 不再出现 `upstream-skills`。

<a id="upgrade-v0-2-2-rc-3-working-directory-tool-removed"></a>

### `working_directory` 工具与子代理的 `cwd` 参数被移除

> **摘要：** 模型工具 `working_directory`、它的包以及子代理工具的 `cwd` 参数被移除；只有 Host 操作移动 Session 的目录。

#### 变更

模型工具 `working_directory` 及其包 `@deepseek-ai/dsh-tool-working-directory` 不再存在；`dsh-base` 与 `dsh-sdk-minimal` 组合包不再挂载 `tool-working-directory` 条目。`@deepseek-ai/dsh-tool-subagent` 注册的委派工具以及 `subagent_oar` 不再接受 `cwd`：子代理从调用方的工作区目录启动。

Session 的目录现在只通过 Host 操作改变：`enter_worktree`、新增的 `exit_worktree`、forge 面板、SDK 的 `setWorkingDirectory`（Python 中为 `set_working_directory`），以及目录消失时的恢复。每次变更都记录为 `workspace-root/change`；[持久化记录](../persistence-changes/CHANGELOG.md#2026-11-13-workspace-root-change)说明已存储日志的读法和早期版本读者的行为。已存储的 Session 在原始项目中恢复：早期版本记录的目录变更被忽略。其中记录的 `working_directory` 调用仍是历史，新的调用返回 `unknown tool "working_directory"`。

受影响的对象：期望工具列表中有该工具或该参数的提示词、技能与评测集；引用 `tool-working-directory` 条目或该包的 profile 与 patch；进入过工作树或模型切换过目录的已存储 Session。

#### 迁移

1. 从 profile、patch 和包清单中移除 `tool-working-directory` 行与 `@deepseek-ai/dsh-tool-working-directory` 依赖。仍然引用该条目的 patch 在加载时报告 `patch: entry "tool-working-directory" not found`。
2. 在提示词、技能和脚本化的模型轮次中，把 `working_directory({ cd })` 替换为相对 Session 目录的路径或绝对路径，命令使用 `bash` 或 `pwsh` 的 `workdir` 参数。读取目录改用用户上下文中的 `Current working directory:` 一行，不再调用 `working_directory()`。
3. 离开工作树时调用 `exit_worktree()`。它把 Session 送回创建或进入该工作树时所在的检出目录。要回到已有的工作树，在创建它的检出目录中调用 `enter_worktree({ name })`；[工作树工具指南](#upgrade-v0-2-2-rc-3-create-worktree-tool-merged)说明该工具。
4. 从 `subagent` 与 `subagent_oar` 调用中移除 `cwd`，把子目录写进任务。需要其他起始目录的 Host 把自己选定的路径传给 `ctx.subagents.start({ cwd })`。
5. 在原始项目中恢复的已存储 Session 里，调用 `enter_worktree({ name })` 回到它的工作树。
6. 确认：`dsh --profile headless --dump-config` 不再列出 `tool-working-directory` 条目，首个请求的工具列表中既没有 `working_directory`，`subagent` 也没有 `cwd` 属性。


## v0.2.2-rc.2

<a id="upgrade-v0-2-2-rc-2-client-module-metadata"></a>

### Client 模块元信息

> **摘要：** Client 产物元信息和静态库 manifest 要求重新构建自定义浏览器 bundle，并更新直接消费静态产物的代码。

#### 变更

Client bundle 注册可在 `id`、`factory` 和可选 `chunk` 之外携带 `meta`。factory 仍返回插件或库的导出。元信息可包含 `stylesheets`，即以样式在所属包内的路径（如 `src/client/App.module.css`）为键的字典；每份描述具有 `text(context)`，由 `context.asset()` 解析载体资源 URL。编译后的样式 import 不再在 JavaScript factory 执行期间安装 DOM 节点。

静态 Client 库的 index 产物保留原有具名导出，并增加一个携带相同 manifest 的导出 `__$dsh_client_module_manifest`；其 factory 返回不含 manifest 的库导出。ESM import 和动态 import 仍留给最终 Web 构建。

`staticLinked` 库（包括 `dsh-client-ui-primitives` 和 `dsh-client-ui-dockkit`）的样式不再进入 Web 外壳的 CSS 文件，改由 renderer 在应用挂载时安装。它们的 CSS Modules 类名从 `_<local>_<hash>` 变为 `<hash>_<local>`。生成的 style 元素仍以 `data-plugin` 携带所属包名，新增以 `data-path` 携带的包内样式路径，不再带 `data-plugin-css`。

用本预设构建的 bundle 可以在较早的 DSH 版本上加载，但没有样式，因为较早版本会忽略 `meta`。用较早预设构建的 bundle 仍自行插入 `<style data-plugin>` 元素，Modules 不再删除它们：禁用或实时替换这类插件后，其样式保留到页面刷新；替换版本同样由较早预设构建时，页面保留旧样式文本。

默认启动顺序不变：Modules 从原有加载 hook 建立 Main 环境，prefetch 在 Loader 激活前运行，renderer 在 React 根之前安装已物化模块的样式。Realm Registry 与 iframe 提供方是可选的；本次没有 Isolation 或 Shadow DOM 配置。

#### 迁移

1. 使用配套版本的 `clientBundle` 预设重新构建自定义 Client bundle。自定义产物生成器通过 `meta` 提供编译 CSS 的描述；没有元信息的产物可省略它。不要把元信息加入 `factory()` 返回的业务导出。
2. 同时重新构建 `staticLinked` 库和消费它的外壳。外壳组装读取 `__$dsh_client_module_manifest` 导出；插件代码保留原有包标识符，通过模块加载器的 `require` 取得导出。枚举静态库命名空间的代码会看到这个新增的键。
3. 生成样式文本时通过 `context.asset()` 保留载体资源解析。DOM 安装交给 renderer，模块 factory 不再拥有生成的 style 标签。
4. 确认登记不会求值元信息、CSS 在应用根渲染前出现、lazy 元信息只在对应模块物化后出现，以及模块替换会移除或更新旧样式。[模块参考](../../packages/client/modules/README.md)和 [renderer 参考](../../packages/client/ui-renderer/README.md)定义所有权与失败行为。
5. 自定义 CSS、用户脚本和测试中匹配生成类名的选择器（如 `[class*="_header_"]`）改用 `data-*` 属性或无障碍角色，`style[data-plugin-css]` 改用 `style[data-plugin][data-path]`。
6. 把重新构建的插件在 `engines.dsh` 中声明的最低版本设为包含本变更的 DSH 版本。禁用或更新用较早预设构建的插件后，刷新页面。

<a id="upgrade-v0-2-2-rc-2-connection-page-peer"></a>

### Token Provider 与路由准入迁移

> **摘要：** WebServer 路由默认要求认证，默认 Token 登录迁入 Provider 插件。

#### 变更

默认 Token 验证与 HTTP 登录交换迁入 `@deepseek-ai/dsh-host-authentication-token`。Connection 移除 BrowserAuth、`authorizeIndex`、`authenticatedUrl`、`requestRejection`、`ConnectionRequestRejection`、`peer(id)`、`createPeer.socketOwned`、`ConnectionAdmission` 与 `admitConnection`。Token 通过准入后的 `webserver/upgrade` waterfall 拥有 `/api/remote.mux` Socket 认领。Cookie 格式与 `/connect` 保持；有效 v2 Cookie 也可认证页面，不再有页面/API `purpose` 字段。

WebServer 注册新增 `auth: 'anonymous' | 'required' | 'deny'` 或同步选择器，默认 `required`。此前公开的 handler、resource、回退与 upgrade 需要显式声明匿名。HTTP 与 upgrade handler 通过可选末尾参数接收准入 Peer；resource 保留已有 Peer 参数。Connection 监听器活动时，来源检查也适用于匿名路由。

#### 迁移

1. 在 Connection 与 Credentials 旁挂载 Token。手动将 `cookieMaxAgeDays` 从 `connection.config` 移到 `authentication-token.config`。旧位置的值不生效，既不会自动迁移，也不会被拒绝；未配置 Token 的值时采用30天。
2. 检查 `webServer.register`、`registerFallback` 与 `registerUpgrade` 调用。直接管理 handler 还必须要求 owner Peer。受保护路由保持认证要求；免凭据资源与登录端点声明 `auth: 'anonymous'`，禁止访问的路由声明 `auth: 'deny'`。改变裸回退 handler 策略时改为 `{ handler, auth }`。为所有预期 authority 检查 `trustedHosts`，包括公开资源。
3. 移除页面适配器的 `purpose` 与重复认证调用。使用 `(req, res, peer?)`、`(req, socket, head, peer?)` 或 `resource(request, peer?)` 传入的 Peer，并为该 Peer 渲染受保护页面。可信进程内 `readResource(request, peer)` 仍使用显式 Peer，不检查来源或 Cookie，但遵守 `deny`。
4. `printUrl`、`openBrowser` 与 `publicUrl` 保留在 WebApp。WebApp 就绪后触发 `webserver/entry-url(baseUrl, entries)`；监听器追加 `{ label, url, open }`。WebApp 按序打印入口，并在非 SSH 下打开首个允许自动打开的入口。没有入口就不输出、不打开。Token 贡献签名 URL，不依赖 WebApp。自定义 HTTP 载体在路由前保留 `webserver/request`。
5. Provider 注入 `connection` 与 `connection.authentication`，保存 `createPeer({ principal, interactions })` 结果，并调用 `ctx.connection.authentication.register(provider)`。`browserPeer` 保留给可信进程内调用。使用 `admit` 替代 `requestRejection`。无人作出准入决策时，`required` 返回503，`anonymous` 允许访问。
6. 发起所有 `webserver/*` 事件时传入 WebServer 作为 thisArg，包括 `index-inject` 与 `entry-url`。普通监听器遵循 `webServer` isolation；`global: true` 跳过过滤。在准入后、协议处理前运行 upgrade 中间件，并等待 `next()`。Token 仅在 `/api/remote.mux` 上认领自己的 API Peer。
7. 验证根 Token 登录、已有 Cookie、v2 页面访问、HTTP/WS、`/connect`、匿名资源及来源拒绝403。重复 mux Socket 仍返回409；所属 Socket 关闭时先撤销凭据，再释放 Peer。只有根 Token query 执行凭据交换。Token 加载失败不授予受保护访问。
8. 自定义 Desktop shell/Host 一同更新：每进程凭据在 ready 前通过私有 IPC 交付；主进程使用 `authenticationCookie` 与普通 Host URL。凭据不得进入 renderer。Desktop 也可挂载 Token。

<a id="upgrade-v0-2-2-rc-2-cordis-root-and-intercept-metadata"></a>

### `ctx[Context.root]` 取代 `ctx.root`，服务拦截元数据 API 重命名

> **摘要：** Cordis 4.0.0-rc.12 用 ctx[Context.root] 取代 ctx.root，并重命名服务拦截元数据 API。

#### 变更

`@deepseek-ai/cordis` 现在包含上游 Cordis 4.0.0-rc.12。针对上一版本编写的第三方插件和服务会受到以下影响：

- `ctx.root` 不再存在。根上下文改为 `ctx[Context.root]`；`Context.root` 是 `Context` 类上导出的 symbol。在插件内读取 `ctx.root` 会抛出 `cannot get property "root" without inject`。
- `Service.config` 改为 `Service.metadata`。服务用 `declare [Service.metadata]: T` 声明其拦截类型。
- `[Service.resolveConfig](base?, head?)` 改为不带参数的 `[Service.resolveIntercept]()`。
- 全局 symbol `Symbol.for('cordis.metadata')` 现在对应 `Service.metadata`。`@Inject()` 等装饰器存储的方法元数据改用 `symbols.decorator`（`Symbol.for('cordis.decorator')`）。
- 服务的 `Config.merge` 钩子不再被调用。改为重写 `[Service.mergeIntercept](...values)`；它按优先级从低到高接收各个值。
- 插件在对象形式的 `inject` 中声明的元数据现在优先级最低，用 `ctx.intercept()` 添加的拦截会覆盖它；此前是注入的值覆盖拦截。
- 用 `ctx.isolate(name)` 创建的上下文不再回退到外层插件注入的 `name`。在其下启动的插件，以及在其自身提供撤回后的读取，都会抛出 `cannot get property "<name>" without inject`。
- `ctx.parallel()` 失败时抛出的 `AggregateError` 的消息会注明事件名；在非活动状态下被销毁的 fiber（例如失败的 fiber）现在会进入 `FiberState.DISPOSED`。

#### 迁移

1. 将所有 `ctx.root` 替换为 `ctx[Context.root]`，并从 `@deepseek-ai/cordis` 以值的形式导入 `Context`。无法导入的纯 JavaScript 可以读取 `ctx[Symbol.for('cordis.root')]`。
2. 在服务类中，将 `declare [Service.config]` 改为 `declare [Service.metadata]`，将对 `[Service.resolveConfig]()` 的调用改为 `[Service.resolveIntercept]()`。原来的 `base` 参数改为在 `inject` 中声明，`head` 参数改为用 `ctx.intercept()` 添加。
3. 如果代码通过 `symbols.metadata` 或 `Symbol.for('cordis.metadata')` 读写装饰器的方法元数据，改用 `symbols.decorator`。
4. 将 `Config.merge` 的实现移到服务类的 `[Service.mergeIntercept](...values)` 方法中。
5. 如果插件依赖其 `inject` 元数据覆盖祖先的 `ctx.intercept()`，改为在该插件的上下文上用 `ctx.intercept()` 设置该值。
6. 如果 `ctx.isolate(name)` 之下的代码需要外层插件的服务，在隔离的上下文中提供该服务，或从未隔离的上下文启动这段代码。
7. 运行 TypeScript 构建：引用 `ctx.root`、`Service.config` 和 `Service.resolveConfig` 的代码会编译失败。启动插件，确认服务可以解析，日志名称保持不变。

<a id="upgrade-v0-2-2-rc-2-cua-agents-without-preset"></a>

### CUA 为未组合 preset 的 Agent 提供 `cua_run_code`

> **摘要：** 以 preset ID 配置的原生 CUA 提供方现在为未组合 Agent preset 的 Agent 提供 cua_run_code 工具。

#### 变更

原生 CUA 提供方的 `agentPreset` 为 preset ID（包括默认值 `ptc`）时，以前不为未组合 Agent preset 的 Agent 注册工具，在不包含 preset 注册表的组合中则完全不注册。这类 Agent 现在获得 `cua_run_code` 及其操作指引。使用所配置 preset 的 Agent 仍获得原始 `cua`，使用其他 preset 的 Agent 仍获得 `cua_run_code`，`agentPreset: false` 仍全局注册原始 `cua`。

受影响的是创建 Agent 时不组合 preset 的 Host：`sdk`、`sdk-minimal`、`headless` 和 `acp` profile，以及自定义组合。Web 和 Desktop 会话都会组合 preset，行为不变。受影响的组合如果直接或通过 Computer Use 组合包以 preset ID 挂载该提供方，会观察到：

- 模型请求增加 `cua_run_code` 的 schema 和 CUA 指引。
- 创建 Agent 时等待提供方的专用程序运行时；该运行时或 `workingDirectory` 服务不可用时创建失败，例如报告 `CUA program tool is unavailable`。
- Host 挂载 `@deepseek-ai/dsh-tool-executor-ptc` 时，程序在 `run_code` 中看到 `tools.cua_run_code`。

#### 迁移

1. 如需保留原始 `cua`（直接调用，或在 PTC 工具执行器下作为 `tools.cua` 调用），在 profile patch 或 overlay 的提供方条目 `config` 下设置 `agentPreset: false`，保留其他字段。
2. 如需让这些 Agent 不使用 Computer Use，禁用提供方条目，或在该 profile 取消选择 Computer Use 组合包。
3. 启动一个会话，确认模型的工具列表：默认包含 `cua_run_code`，执行第 1 步后包含 `cua`，执行第 2 步后两者都没有。

<a id="upgrade-v0-2-2-rc-2-cua-macos-provider"></a>

### macOS Computer Use 提供方名称

> **摘要：** 更新直接依赖和配置中引用的 macOS Computer Use 提供方名称。

#### 变更

Computer Use 组合会自动加载改名后的 macOS 提供方。直接依赖或覆盖配置使用的名称如下。

| 名称 | 旧值 | 新值 |
|---|---|---|
| npm 包 | `@deepseek-ai/dsh-experimental-cua-macos` | `@deepseek-ai/dsh-cua-macos` |
| Cordis 插件 | `experimental-cua-macos` | `cua-macos` |
| 组合配置行 ID | `cua` | `cua-macos` |

#### 迁移

1. 后续版本使用新包名发布。将直接依赖和导入改为 `@deepseek-ai/dsh-cua-macos`，并更新锁文件。如果自定义 Cordis 配置的 `name` 引用了旧包，也要更新。
2. 如果主目录或配置档的 `cordis.patch.yml` 及其他覆盖配置指向组合提供的 macOS 后端，将 `id: cua` 改为 `id: cua-macos`。保留完整的 `config`，包括已设置的 `agentPreset`、`helperPath` 和 `sourceSigning`。如果仍指向组合的旧配置行，`--dump-config` 会提示 `patch: entry "cua" not found`，Loader 会跳过这条覆盖配置。如果其他配置也没有指定 `sourceSigning`，源码构建会使用默认的临时签名，重新构建 helper 后，macOS 可能再次要求授权。自定义组合可以保留自行指定的配置行 ID。
3. 在 macOS 上启用 Computer Use 后，运行 `dsh --profile web --dump-config`，将 `web` 换成实际使用的配置档。检查 `cua-macos` 行是否加载了新包，以及各项配置是否符合预期。

<a id="upgrade-v0-2-2-rc-2-cua-partial-observations"></a>

### macOS CUA 隔离不可用的 AX 分支

> **摘要：** macOS CUA 返回带标记的部分 AX 观察，并区分观察失败与输入快照过期。

#### 变更

此前，macOS `getState` 在一个遍历元素失效时会以 `STALE_SNAPSHOT` 拒绝整次 AX 读取。现在返回可读节点，在 `tree` 中用 `[One child could not be read.]` 标记每个不可用分支，并设置 `hasUnreadableElements: true`。标记没有元素 ID，分支内容未知。`truncated` 仍独立表示遍历上限。未遇到不可读节点或子项列表条目时，macOS 省略 `hasUnreadableElements`；其他 provider 也可以省略此字段。

顶层根节点失效不再阻止读取健康窗口。应用级观察将这些根节点标记为不可读，焦点查询遇到失效根节点时，`focusedWindowId` 为 null。观察准备阶段的失效 AX 对象导致请求范围无法确定时，返回 `AX_OBSERVATION_UNAVAILABLE`。发现未解析的窗口或 sheet 时遇到这类对象，读取会失败，不发布空的完整快照。观察期间 AX 返回 `cannotComplete` 时，此前返回 `NATIVE_ERROR`，现在也返回 `AX_OBSERVATION_UNAVAILABLE`。两类失败均在消息中保留失败的 AX 操作和原生错误码。权限、应用或窗口身份、取消及其他错误仍会拒绝读取。输入操作使用过期或不匹配的快照时，仍返回 `STALE_SNAPSHOT`。

#### 迁移

更新原始工具调用方，保留 `hasUnreadableElements` 并显示分支标记。只使用最新成功树返回的元素 ID。通过窗口截图查看不可用内容；不完整树不能证明某个控件不存在。

将 `AX_OBSERVATION_UNAVAILABLE` 与输入快照过期分开处理。刷新失败仍会使同一范围的旧快照失效。重新读状态或使用截图，不自动重复此前的输入。确认局部元素失效返回带标记的部分状态，而通信和权限失败仍返回错误。

<a id="upgrade-v0-2-2-rc-2-deepseek-files-timeout"></a>

### DeepSeek 图片上传时限

> **摘要：** 为上传较慢的 DeepSeek 网关保留较长的图片上传时限。

#### 变更

`filesApiTimeoutMs` 的默认值从 60,000 毫秒缩短到 20,000 毫秒。上传超时后，下一次需要上传图片的请求直接使用内联图片。连续超时会使跳过的请求次数翻倍，上传成功后清零。

#### 迁移

如果网关需要原先的时限，在当前配置的 `cordis.patch.yml` 中为 DeepSeek 提供方设置 `filesApiTimeoutMs: 60000`。已显式设置的值继续生效。运行 `dsh --profile <profile> --dump-config`，检查提供方条目中的值。

<a id="upgrade-v0-2-2-rc-2-experimental-tool-error-codes"></a>

### Experimental 插件的失败带上错误 code

> **摘要：** Experimental 与 hook 插件的工具失败带上错误 code，NativeError、OarFailure 与 StagehandDrainError 改为 HarnessError 子类，浏览器清理失败改为以 BrowserSessionError 拒绝。

#### 变更

CUA、browser-use、Cua Driver、worktree、Ralph、终端、OAR 子 agent、Liveshare、Claude Code 与 Codex hook，以及 claude-code-mods 插件的工具失败现在会在 `tool/result` 上记录 `error: { name, code }`；此前这些结果大多没有 `error`。各包 README 列出了每个类和 code。

在进程内处理这些失败的代码会看到以下变化：

- `@deepseek-ai/dsh-cua` 的 `NativeError` 与 `@deepseek-ai/dsh-experimental-subagent-oar` 的 `OarFailure` 现在继承 `@deepseek-ai/dsh-error` 的 `HarnessError`。`NativeError` 的 name、code 与 `CODE: message` 文本不变。`OarFailure` 去掉了 `stage` 与 `category` 字段；同样的摘要保留在 `message` 中，`code` 标明阶段。OAR 运行开始前的取消改为以 name 为 `AbortError` 的 `DOMException` 拒绝，不再是 `OarFailure`。
- `@deepseek-ai/dsh-experimental-browser-use-stagehand-native` 的 `StagehandDrainError` 现在继承 `StagehandError`，code 为 `STAGEHAND_CLEANUP_FAILED`。
- `@deepseek-ai/dsh-experimental-browser-use-runtime` 的 `SessionResources.dispose()` 改为以 `BrowserSessionError`（`BROWSER_CLEANUP_FAILED`）拒绝，其 `cause` 是此前直接抛出的 `AggregateError`；`instanceof AggregateError` 不再成立。
- Liveshare 的 guard 函数改为返回 `{ reason, info }`，不再返回原因字符串。
- 改为抛出 `ToolArgsError` 的参数失败，模型看到的 message 前多了 `invalid arguments: `；为不支持图片输入的模型请求 CUA 截图时，message 前多了 `MODEL_DOES_NOT_SUPPORT_IMAGES: `。

#### 迁移

1. 如果分析或重试规则读取 `tool/result` 的 `error`，按包 README 补充新的 name 与 code。较早的 Session 日志中这些结果仍没有 `error`。
2. 把对 `SessionResources.dispose()` 拒绝值的 `instanceof AggregateError` 检查改为 `instanceof BrowserSessionError`，并从 `error.cause.errors` 读取各个失败。
3. 把读取 `OarFailure.stage` 或 `category` 的代码改为读取 `error.code`。
4. 如果代码在 `NativeError`、`OarFailure` 或 `StagehandDrainError` 之前捕获 `HarnessError`，在处理方式不同的地方把具体类的检查移到前面。
5. 用 `pnpm run typecheck` 和自己的失败路径测试确认迁移完成。

<a id="upgrade-v0-2-2-rc-2-package-export-cleanup"></a>

### 更新已移除的包子路径导入

> **摘要：** 更新已移除的包子路径；保留入口上的标识符构造函数仍可用。

#### 变更

从 v0.2.2-rc.2 升级会移除下列七个包子路径。既有字符串恒等构造函数在保留的入口上仍然可用，其实现和品牌类型定义均保留。`/types` 入口仅再导出这些类型，不导出运行时值。持久化字符串、Session 格式、校验和 ID 生成行为不变。

| 已移除子路径 | 类型导入或受支持的替代方式 |
|---|---|
| `@deepseek-ai/dsh-commands/brand` | `@deepseek-ai/dsh-commands/types` |
| `@deepseek-ai/dsh-browser-use/brand` | `@deepseek-ai/dsh-browser-use/types` |
| `@deepseek-ai/dsh-computer-use/brand` | `@deepseek-ai/dsh-computer-use/types` |
| `@deepseek-ai/dsh-jobs/brand` | `@deepseek-ai/dsh-jobs/types` |
| `@deepseek-ai/dsh-llm/brand` | `@deepseek-ai/dsh-llm/types` |
| `@deepseek-ai/dsh-tools/presentation` | 从 `@deepseek-ai/dsh-tools` 导入类型 |
| `@deepseek-ai/dsh-file-reference-local/search` | 使用 `fileReferences` 服务；没有替代的公开搜索辅助值 |

#### 迁移

1. 将标识符类型导入从五个 `/brand` 路径移至对应 `/types` 入口，并使用 `import type`。这些入口不能替代运行时构造函数导入。
2. 对原来从已移除路径调用构造函数的代码，commands、jobs 和 LLM 调用方可以改从包根入口导入保留的构造函数。Browser/computer provider-name 构造函数原本不是根出口，应使用 `brandString<ProviderName>(value)` 并从 `/types` 导入类型。导入这个运行时辅助函数时，应将 `@deepseek-ai/dsh-brand` 加为直接依赖。保留原有位置上的校验和 UUID/计数器生成操作。

   ```ts
   import { brandString } from '@deepseek-ai/dsh-brand'
   import type { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/types'

   const providerName = brandString<BrowserUseProviderName>('my-browser-provider')
   ```

3. 编译并运行插件/SDK 测试，再用 Node 加载纯 JavaScript fixture。检查是否出现 `ERR_PACKAGE_PATH_NOT_EXPORTED` 或缺少具名出口错误；仅靠 TypeScript 检查覆盖不到 `.mjs` 消费者。

<a id="upgrade-v0-2-2-rc-2-python-ptc-removal"></a>

### 移除 Python PTC

> **摘要：** Python PTC 运行时包、外部提供方、SDK 渲染器和 Python 专属绑定 API 均已移除，须迁移到 TypeScript PTC。

#### 变更

`@deepseek-ai/dsh-experimental-ptc-runtime-python` 不再发布，也不再包含于本仓库。选择该包的自定义组合必须迁移到 [`@deepseek-ai/dsh-ptc-runtime-node`](../../packages/ptc-runtime/ptc-runtime-node/README.md)。已发布 profile 已经选择 Node 提供方。`dsh-tool-executor-ptc` 也移除了对报告 `language: 'python'` 的外部 `PtcRuntime` 提供方的支持：通过已选中的执行器组装提示词、执行程序，或使用非 TypeScript 提供方创建 `/run-code` 工具，会以 `ToolContextUnavailableError` / `TOOL_CONTEXT_UNAVAILABLE` 失败。该包不再导出 `jsonSchemaToPy` 或 `renderToolsSdkPy`。

#### 迁移

1. 在选择 Python 提供方的 `cordis.yml` 或 profile patch 中，将对应行的 `name` 替换为 `@deepseek-ai/dsh-ptc-runtime-node`。移除该行的 Python 运行时 `config`；如有需要，单独配置 Node 限制。除了 `sandbox` 和 `sandboxPolicy`，Node 还需要 `fs` 与 `subprocess`。复用已有提供方；本地组合若缺少它们，在同一执行环境中挂载 `@deepseek-ai/dsh-fs-local` 与 `@deepseek-ai/dsh-subprocess-local`。
2. 替换任何外部 Python PTC 提供方，移除 `jsonSchemaToPy` 与 `renderToolsSdkPy` 导入。需要渲染 SDK 时使用 TypeScript 的 `renderToolsSdk` API。`dsh-ptc-runtime` 将 `PORTABLE_RESERVED_WORDS` 替换为 `RESERVED_BINDING_WORDS`，并移除 `DUNDER_MEMBER`；删除 Python 专属的绑定命名检查。
3. 将 Python `run_code` 程序改写为 TypeScript。如需每次调用都使用全新执行环境，设置 `config.executionMode: per-call`；参见 [Node 运行时配置](../../packages/ptc-runtime/ptc-runtime-node/README.md)。
4. 如果仍需使用相关工作流，重新启用仅因 Python 提供方而禁用的 `workflow-ptc`、`tool-workflow`，以及此前启用过的 `tool-ralph` 行。
5. 为受影响的 profile 添加 `--dump-config` 并运行，确认其 PTC 运行时行选择 `@deepseek-ai/dsh-ptc-runtime-node`，且不再保留 Python 提供方行。运行一个 PTC 任务并确认其 TypeScript 程序完成。

`python/sdk` 中的 Harness Python 客户端、其打包运行时 wheel，以及其他工具使用的 Python 环境均不受影响。已有 Session 日志保留其记录的输出。

<a id="upgrade-v0-2-2-rc-2-session-status-package"></a>

### 会话状态移到 `@deepseek-ai/dsh-client-ui-session-status`，完成提醒改由宿主阅读记录提供

> **摘要：** 会话状态类型与 useSessionStatus hook 移到 @deepseek-ai/dsh-client-ui-session-status/client，ctx.uiSession.sessionStatus 改为需要注入的服务，完成提醒改为跟随宿主阅读记录。

#### 变更

`@deepseek-ai/dsh-client-ui-session/client` 不再导出 `SessionStatus`、`SessionStatusSnapshot` 或 `UseSessionStatus`，ui-session 也不再声明或提供根 hook `useSessionStatus`。它们现在属于 Client 插件 [`@deepseek-ai/dsh-client-ui-session-status`](../../packages/client/ui-session-status/README.md)，即 Web bundle 中同时提供宿主阅读服务和前端状态表的一行。只加载 ui-session、不加载 ui-session-status 的 Client 组合没有状态表，也没有 `useSessionStatus` hook。

`ctx.uiSession.sessionStatus` 现在是独立的 `uiSession.sessionStatus` 服务。通过 `ctx.uiSession.sessionStatus.getSnapshot()` 和 `subscribe()` 读取的写法不变，但未注入 `'uiSession.sessionStatus'` 就读取它的插件会报错 `cannot get property "uiSession.sessionStatus" without inject`。未注入该服务的插件，其组件会在状态表卸载后报错 `useSessionStatus is not a function`。`ctx.uiSession` 的类型改为 `UiSessionService`，它在不变的 `UiSession` class 之上加入 `sessionStatus` 等成员；标注为 `UiSession` 的值看不到 `sessionStatus`。

待交互仍归 ui-session：`ctx.uiSession.registerPendingInteraction(precedence)`、`SessionPendingInteractionBase`、`SessionPendingInteractionMap`、`SessionPendingInteraction` 和 `PendingInteractionPublisher` 的名称、行为以及从 `@deepseek-ai/dsh-client-ui-session/client` 的导出都不变。扩展 `SessionPendingInteractionMap` 的声明继续指向该模块。ui-session 另外提供只读的 `ctx.uiSession.pendingInteractions` 数据源。

`completionUnread` 跟随宿主内存中、由所有前端共享的阅读记录，因宿主完成轮次、主动标记和可见主视图的确认而变化；只有主视图切换到该会话（包括刷新后恢复）会自动清除手动标记。正在查看且已打开的会话不显示尚未确认的轮次；宿主启动前已有的历史按已读处理。新增的必填字段 `completionFailed` 标记最近一轮失败的未读会话。新增的 `mark(sessionId, unread)` 在 `readingReady` 报告取得宿主基线之前会拒绝。

受影响的是导入这三个状态类型、构造 `SessionStatus` 值、渲染读取 `useSessionStatus` 的组件，或读取 `ctx.uiSession.sessionStatus` 的 Client 插件和测试。

#### 迁移

1. 从 `@deepseek-ai/dsh-client-ui-session-status/client` 导入 `SessionStatus`、`SessionStatusSnapshot` 和 `UseSessionStatus`。只导入这些类型（例如只在测试中导入）的包，在 `devDependencies` 和 TypeScript 项目引用中声明 `@deepseek-ai/dsh-client-ui-session-status`。
2. 组件调用 `useSessionStatus` 的包，另外在 `dsh.client.inject` 中列出该包；不导入任何上述类型时加入 `import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'`；并在注册这些组件的插件的 Cordis `inject` 中加入 `'uiSession.sessionStatus'`。
3. 每个读取 `ctx.uiSession.sessionStatus` 的插件把 `'uiSession.sessionStatus'` 加入 `inject`；只需要生效待交互请求的插件，可以改为订阅 `ctx.uiSession.pendingInteractions`。
4. 代码把 `ctx.uiSession` 传给标注为 `UiSession` 的参数或字段、之后又读取 `sessionStatus` 时，把标注改为 `@deepseek-ai/dsh-client-ui-session/client` 的 `UiSessionService`。
5. `registerPendingInteraction` 调用和对 `SessionPendingInteractionMap` 的 `declare module '@deepseek-ai/dsh-client-ui-session/client'` 扩展保持不变。
6. 在测试和 fixture 的 `SessionStatus` 值中加入 `completionFailed`，并编排宿主阅读记录来驱动 `completionUnread`。
7. 加载 `@deepseek-ai/dsh-client-ui-session` 的自定义组合同时以插件行加载 `@deepseek-ai/dsh-client-ui-session-status`，使其宿主阅读服务和 `useSessionStatus` 可用。
8. 确认插件通过类型检查、会话行仍显示运行或等待标记，并且在主视图之外结束的会话显示未读提醒。

<a id="upgrade-v0-2-2-rc-2-shared-search-filter"></a>

### 共享搜索过滤器取代 rankByName 和 searchMode

> **摘要：** ui-primitives 不再导出 rankByName，popupSelect 命令不再接受 searchMode。

#### 变更

`@deepseek-ai/dsh-client-ui-primitives` 曾导出 `rankByName(items, query)`，它按 `name` 或 `label` 的有序子序列对条目排序。该函数已移除。`@deepseek-ai/dsh-client-ui-commands` 曾在 `popupSelect` 命令规格上接受 `searchMode: 'substring' | 'fuzzy-label'`，并导出 `PopupSearchMode` 类型；两者均已移除。现在每个弹窗都用同一种方式过滤选项：标签模糊匹配，详情按子串匹配，选项在各自分组内排序。共享搜索是 `@deepseek-ai/dsh-util-text-search` 中的 [`TextSearchIndex`](../../packages/util/text-search/README.md)。受影响的是导入 `rankByName`、设置 `searchMode` 或导入 `PopupSearchMode` 的插件作者。

#### 迁移

1. 把 `rankByName(items, query)` 替换为从 `@deepseek-ai/dsh-util-text-search` 导入的 `TextSearchIndex`：列表变化时构建 `new TextSearchIndex(items, item => ({ fuzzy: [item.name, item.label] }))`，每次查询时调用 `index.search(query)`。把该包加入插件的依赖：Client 插件加入 `devDependencies`，Host 插件加入 `dependencies`。把描述或其他长文本放进 `substring`，并通过 `localizedValues` 传入 `LocalizedText` 的所有语言。
2. 从每个 `popupSelect` 规格中删除 `searchMode`，并移除所有 `PopupSearchMode` 导入。
3. 确认插件通过类型检查，并确认在其弹窗中键入选项标签的一部分仍能找到该选项。

<a id="upgrade-v0-2-2-rc-2-shell-fs-tool-error-codes"></a>

### Shell 与 read_image 的失败改用统一的错误 code

> **摘要：** bash 与 pwsh 把 schema 未公开的 sandbox_permissions 与 run_in_background 报为 ToolArgsError，删除 JOB_BACKGROUND_DISABLED，read_image 改报 MODEL_DOES_NOT_SUPPORT_IMAGES 而非 IMAGE_UNSUPPORTED_MODEL。

#### 变更

v0.2.2-rc.2 记录的三种 `tool/result` 错误标识发生变化：

| 失败 | v0.2.2-rc.2 | 现在 |
| --- | --- | --- |
| 在没有沙箱执行器的组合中，`bash` 或 `pwsh` 收到 `sandbox_permissions` 与 `justification` | `SandboxEscalationError` / `SANDBOX_ESCALATION_UNAVAILABLE` | `ToolArgsError` / `INVALID_ARGS` |
| `enableRunInBackground: false` 时，`bash` 或 `pwsh` 收到 `run_in_background: true` | `JobError` / `JOB_BACKGROUND_DISABLED` | `ToolArgsError` / `INVALID_ARGS` |
| `read_image` 运行在不支持图像输入的模型路由上 | `ImageInputError` / `IMAGE_UNSUPPORTED_MODEL` | `ImageInputError` / `MODEL_DOES_NOT_SUPPORT_IMAGES` |

两个 shell 情形中，被拒绝的参数都没有出现在 schema 里，模型的修正办法是去掉它。在没有沙箱后端时，若 `bash`、`pwsh`、`write`、`edit` 或 `apply_patch` 只收到 `sandbox_permissions` 与 `justification` 之一，此前会在配对校验中以 `SandboxEscalationError` / `SANDBOX_ESCALATION_INVALID_ARGUMENT` 失败；现在同样报 `INVALID_ARGS`。这些调用会在任何审批请求之前被拒绝。

shell 消息现在以 `invalid arguments: ` 开头，升权消息同时点名两个字段：`invalid arguments: sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)`。对于有沙箱执行器、但缺少审批服务、调用方 Agent 或审批通道的组合，`SANDBOX_ESCALATION_UNAVAILABLE` 的含义不变。

`@deepseek-ai/dsh-jobs` 的 `JOB_ERROR_CODES` 与 `JobErrorCode` 类型删除了 `JOB_BACKGROUND_DISABLED`。`@deepseek-ai/dsh-tool-fs` 的 `ImageInputErrorCode` 用 `MODEL_DOES_NOT_SUPPORT_IMAGES` 替换 `IMAGE_UNSUPPORTED_MODEL`，子 agent 附件与 Session 附件拒绝已在使用这个值。

#### 迁移

1. 读取 `tool/result` `error` 的统计或重试规则中，把 v0.2.2-rc.2 的 `JOB_BACKGROUND_DISABLED` 结果视为 `INVALID_ARGS`，把 `IMAGE_UNSUPPORTED_MODEL` 视为 `MODEL_DOES_NOT_SUPPORT_IMAGES`。仅凭 `error` 无法从 `SANDBOX_ESCALATION_UNAVAILABLE` 中分出 shell 情形：只有 v0.2.2-rc.2 的 `bash` 或 `pwsh` 结果的消息含 `no sandboxing executor to escalate` 时，才视为 `INVALID_ARGS`；其余 `SANDBOX_ESCALATION_UNAVAILABLE` 结果保持原义。Session 日志保留写入时的值。
2. 替换 TypeScript 中对 `'JOB_BACKGROUND_DISABLED'` 或 `'IMAGE_UNSUPPORTED_MODEL'` 的引用；`pnpm run typecheck` 会报出剩余的引用。
3. 更新那些期望旧 shell 消息的文本匹配：旧消息没有 `invalid arguments: ` 前缀，且只点名 `sandbox_permissions`。


## v0.2.2-rc.1

<a id="upgrade-v0-2-2-rc-1-account-notification-fields"></a>

### 更新账号通知使用方

> **摘要：** 通用账号通知 API 替换赠金专用方法，通知请求改用 Harness 域名。

#### 变更

`DeepSeekAccount.getNotifications()` 和 `account/getNotifications` 替换 `getUnnotifiedBonuses()`，返回的 `AccountNotificationBatch.notifications` 包含不透明字符串 `id`、`createdAt`、可为 null 的 `displayUntil`、本地化的 `title` 与 `body`、有序的 `actions`，以及可选 JSON `data`。批次还要求提供 `nextPollAfterSeconds`，由接口字段 `next_poll_after` 投影。赠金元数据放入 `data`；赠金专用类型和字段移除。`reportNotificationEvent()` 替换 `ackBonusNotified()`，接收 `(id, event, client)`，以通知 ID 上报 `displayed`、`cta_clicked` 或 `dismissed` 事件。`getNotificationContent()` 按通知 ID 读取本地化内容，支持已消费通知，不改变消费状态。

`DeepSeekAccount.watch()` 和 `account/watch` 发出包含 `type` 和完整 `state` 的 `AccountUpdate`。首次订阅和登录进度使用 `snapshot`；凭据写入和删除使用 `credentials-changed`。

账号提供者新增 `harnessOrigin`，默认值为 `https://harness.deepseek.com`，用于通知 list、content 和 events。`platformOrigin` 保留 `https://platform.deepseek.com` 默认值，用于登录、资料、余额、退出登录、外部导航和原生内嵌页面。授权来源仍按 `platformOrigin` 校验。

`ui-account-notifications` 负责通知；`ui-settings-account` 提供已有账号状态、刷新事件和展示插槽。

#### 迁移

1. 从 `update.state` 读取账号状态。收到 `credentials-changed` 事件或 Remote 流进入新一代连接时，清空通知状态，已登录时重启轮询；进度快照保留当前轮询。更新提供者、Remote 使用方和测试夹具，使用新字段、不透明字符串 ID 和必填的秒数间隔。列表解码逐条跳过格式错误或不支持的通知；列表外层格式错误仍使请求失败。
2. 移除通知方法的账号 ID 参数和批次的 accountId 字段。`getNotificationContent(id, client)` 和 `reportNotificationEvent(id, event, client)` 直接使用当前 token，不前置查询资料。凭据变化后终止旧请求、卡片与轮询，并丢弃迟到的响应。每次事件只上报一次；有效的 `acked: true` 和 `acked: false` 均结束本次尝试。上报失败保留本地卡片状态，不重试。展示后上报 `displayed`，所有非 dismiss 操作点击都上报 `cta_clicked`，不携带 action ID，主动关闭仅上报 `dismissed`。点击业务按钮保留卡片并立即执行操作，不等待上报；尚未展示就关闭时不补报展示事件；过期和账号清理不计为主动关闭。切换语言时，通过 `getNotificationContent()` 刷新当前卡片，保留位置，不重复上报展示事件。
3. 从 `ui-settings-account` 配置中移除 `bonusAckRetryDelayMs` 和 `bonusAckRetryMaxDelayMs`；事件上报没有重试配置。上报失败不撤销当前交互，也不重试该次上报。后续列表再次返回已关闭通知时，客户端会再次展示。
4. 保留已有的 `platformOrigin` 配置。私有部署和本机测试夹具将 `harnessOrigin` 设为各自的通知服务来源。确认仅 list、content 和 events 使用该来源；登录、资料、余额、退出登录和页面保留 `platformOrigin`。
5. 在账号设置旁加载 `@deepseek-ai/dsh-client-ui-account-notifications`。初始十分钟间隔不适用时，设置其新增的 `notificationPollIntervalMs` 选项。将通知状态及上报使用方迁移到新插件。确认两个插件共用一条账号流，包括重载通知插件之后。

<a id="upgrade-v0-2-2-rc-1-account-remote-provider"></a>

### 账号服务与 Remote 导入

> **摘要：** 将账号插件组合与 Remote 导入迁移到具体的 deepseek-account 服务。

#### 变更

`@deepseek-ai/dsh-deepseek-account` 是具体的 `DeepSeekAccount` 服务，拥有浏览器登录、已存储凭证和 `account` Remote 命名空间。抽象账号类、`@deepseek-ai/dsh-deepseek-account-platform` 和 `@deepseek-ai/dsh-api-account-controller` 被移除。已有 `ctx.deepseekAccount` 和 `ctx.remote.account` 操作保留名称和参数。凭据相关的 Host 专用方法不会成为 Remote 操作。`/types` 出口仍可用，且不会加载服务实现。

已存储凭证保留 `deepseek-account-platform/default` 和 `deepseek-account-platform/device` key；这次包变更不要求重新登录。

#### 迁移

1. 将自定义插件行和依赖中的 `@deepseek-ai/dsh-deepseek-account-platform` 替换为 `@deepseek-ai/dsh-deepseek-account`。保留现有 `deepseek-account` 行 id 和配置。移除所有 `account-controller` 行及其包依赖。
2. 将 `PlatformAccount` 导入改为 `DeepSeekAccount`。该类为具体实现；继承原抽象账号定义的自定义子类需要调整。从 `@deepseek-ai/dsh-deepseek-account/types` 导入共享类型的现有代码保持有效。
3. 将旧服务或 controller 的 `/remote`、`/typert` 导入替换为 `@deepseek-ai/dsh-deepseek-account/remote` 和 `@deepseek-ai/dsh-deepseek-account/typert`。
4. 从 `@deepseek-ai/dsh-deepseek-account/client-metadata` 导入 Platform 请求头和 Cookie 辅助函数。从 `DeepSeekAccount.Config` 读取配置 schema。不再直接调用 `installAccountTaskCancellation`：挂载服务时会安装该逻辑。`isRunningAccountTask` 为内部函数。
5. 重新构建自定义组合，验证登录、通知查询、退出和账号状态订阅取消。确认 Remote 导出不包含 `resolveToken`、`rejectToken`、`getPlatformSession` 和 `getDeviceIdentity`。

<a id="upgrade-v0-2-2-rc-1-archive-worktrees"></a>

### 归档时清理工作树

> **摘要：** 归档 Session 可以删除其干净的工作树并保留分支，Forge bundle 只挂载一个工作树服务。

#### 变更

归档 Session 以前会保留检出目录。工作树服务现在把它创建的每个检出目录记录为 `plugin:worktree/created` Session 事件；当创建它的 Session 被归档时，若没有未归档的 Session 引用该目录、创建者的策略不是只读，且 Git 未发现跟踪文件改动、未跟踪文件、已初始化的子模块、锁或分离 HEAD，就用不带 force 的 `git worktree remove` 删除它。`node_modules` 之类被忽略的文件，以及 `git status` 不报告的 skip-worktree 或 assume-unchanged 文件改动，都不会保留目录，Git 会丢弃它们。含已提交内嵌仓库的检出目录会被 Git 拒绝删除，因此保留，归档提示显示清理失败。分支和提交仍会保留。服务的 `retainOnArchive` 设置默认关闭，开启后改为保留所有检出目录。本版本之前创建的检出目录没有该事件，不会被扫描；更早归档的 Session 也不会。参见[工作树服务](../../packages/delta/worktree/README.md)。

Forge bundle 为面板和 `create_worktree` 工具挂载同一个 `worktree` 服务。隔离第二个服务的 `forge-worktree` 行与 `optional-forge-panel` 组已移除；面板是顶层的 `forge-panel` 行。

#### 迁移

1. 如果检出目录必须供 DSH 之外继续使用，请保持其 Session 未归档，在归档前用 `git worktree lock <path>` 锁定它，或在插件页 Forge 套件的 worktree 行上开启**归档时不删除工作树**（`retainOnArchive`），它会保留所有检出目录。被忽略的文件不会保留，skip-worktree 或 assume-unchanged 文件的改动也不会：归档前请提交这些改动，或用 `git update-index --no-skip-worktree` 或 `--no-assume-unchanged` 清除标记。
2. 要继续使用已归档且检出目录已删除的 Session，请取消归档并使用**恢复工作树**。保留的分支会在记录的路径重新检出。
3. 在 profile 的 `cordis.patch.yml` 中，把针对 `forge-worktree` 的覆盖迁到 `worktree` 行，把针对 `optional-forge-panel` 的覆盖迁到 `forge-panel` 行；对 `forge-panel` 设置 `disabled: true` 可以只关闭面板。
4. 用 `git branch --list` 确认分支与提交仍然存在，并确认**恢复工作树**使记录的检出目录重新可用。Session 日志无需迁移。

<a id="upgrade-v0-2-2-rc-1-attachment-error-codes"></a>

### 附件失败保留其错误码

> **摘要：** AttachmentError 现在继承 HarnessError，工具失败与模型请求失败会记录附件错误码，不再丢失或报告为 UNKNOWN。

#### 变更

`@deepseek-ai/dsh-attachment` 的 `AttachmentError` 现在继承 `@deepseek-ai/dsh-error` 中的 `HarnessError`。其 `name`（`AttachmentError`）以及所有 `ATTACHMENT_*` 与图像准入错误码均保持不变。两类持久化结果会变化：

- 适配器无法读取图像附件而导致模型请求失败时，失败 turn 的 `turn/end` 错误过去记录 `code: 'UNKNOWN'`。现在记录 `AttachmentError` 的错误码，例如 `ATTACHMENT_NOT_FOUND`、`ATTACHMENT_CORRUPT`、`ATTACHMENT_READ_FAILED`，或 `INVALID_IMAGE`、`IMAGE_TOO_LARGE` 等图像准入错误码。
- 工具主体让 `AttachmentError` 逸出时，其 `tool/result` 现在记录 `error: { name: 'AttachmentError', code }`；过去结果中没有 `error`。`read_image` 同样记录 `AttachmentError` 的错误码，并在消息中写明文件与下一步。

`instanceof HarnessError` 现在会匹配 `AttachmentError`。`isAttachmentError` 不变。

#### 迁移

1. 如果分析或重试规则把 `UNKNOWN` 模型失败当作兜底类别，请加入导出类型 `AttachmentErrorCode` 中的错误码；代码中用 `isAttachmentError` 识别这些失败。这些错误码没有统一前缀。
2. 如果代码先捕获 `HarnessError` 再捕获 `AttachmentError`，在两者需要不同处理的地方把 `AttachmentError` 检查移到前面。
3. 较早的 Session 日志仍保留 `UNKNOWN`；对比新旧日志的读取方应把附件读取的这两种记录视为同一类失败。

<a id="upgrade-v0-2-2-rc-1-cua-ax-read-limits"></a>

### macOS AX 树读取范围

> **摘要：** macOS 默认读取更多 AX 节点，调用方可为单次读取覆盖配置值。

#### 变更

macOS 的默认节点数从 2000 增至 5000，默认深度从 25 增至 50。窗口中有更多节点可访问时，读取可能耗时更长，输出到模型的文本也可能增加。

`maxElements` 和 `maxDepth` 分别决定省略对应参数时的读取范围。调用方可以为一次读取指定高于或低于配置的值。查找粘贴菜单始终使用配置值。

#### 迁移

1. 如需沿用原先的常规读取范围，在 `cordis.yml` 或配置补丁中找到 `@deepseek-ai/dsh-experimental-cua-macos`，在现有的 `config` 下设置 `maxElements: 2000` 和 `maxDepth: 25`。
2. 重启配置，确认 Computer Use 模型说明中的两个默认值与配置一致。
3. 如果脚本依赖特定的遍历范围，在 `getAccessibilityTree()` 的调用处显式传入这两个参数。一次调用的覆盖值不会影响后续读取。

<a id="upgrade-v0-2-2-rc-1-cua-hover-ax-only"></a>

### macOS 悬停默认保留系统光标位置

> **摘要：** macOS 的 mouseMove 默认要求控件支持 AX 备用界面，否则返回 HOVER_UNAVAILABLE，保留用户的光标位置。

#### 变更

在 macOS 上，`win.mouseMove(target)` 会查找已启用且同时声明 `AXShowAlternateUI` 和 `AXShowDefaultUI` 的控件或祖先。找不到时，旧版会移动系统光标，新版默认在发送输入前返回 `HOVER_UNAVAILABLE`。默认配置下，显式请求移动系统光标时会询问用户是否授权当前会话。

#### 迁移

1. 对已经可用的控件，可执行它声明的动作或直接点击。需要网页悬停时可用浏览器工具。
2. 如果 profile 设置了 `helperPath`，请重新构建该 helper，使其支持按请求读取 `useSystemPointer` 字段，然后重启 profile。
3. 任务确实需要移动鼠标时，在前台未受遮挡的目标上调用 `win.mouseMove(target, { useSystemPointer: true })`。用户同意后，本次移动返回 `systemPointerMoved: true`。之后每次移动系统鼠标仍需显式传 `useSystemPointer: true`。关闭会话或重启 DSH 后需要重新授权。

<a id="upgrade-v0-2-2-rc-1-cua-native-platform"></a>

### 原生 CUA 应用和窗口 API

> **摘要：** 迁移 CUA 脚本和自定义原生提供方，使用显式窗口、字符串元素 ID 和平台能力声明。

#### 变更

截图和指针输入要求显式选择窗口。App（`appHandle`）和 Window（`windowId`）对象共享所属应用句柄的最新辅助功能快照。窗口 ID 是不透明字符串，macOS 应用发现保留运行进程的 PID，权限诊断保留 `helper.pid` 和 `parent.pid`。Windows 权限诊断不提供 PID。

提供方声明启动能力，并实现 `getGuidance(kind)`，不再传入 `guidance` 字符串。`raw` 选择原始 `cua` 工具的指引，`standalone` 选择 `cua_run_code` 的指引。原生 helper 返回运行时权限和会话锁定状态，Host 将其与启动能力合并到 `getCapabilities()` 中。供权限页面使用的响应带有 `darwin` 或 `windows` 平台标记。

#### 迁移

1. 从 `app.getWindows()` 返回的列表选定目标，把原始字符串传给 `app.getWindow(windowId)`。曾以数字保存的窗口 ID 需要重新获取。在窗口上调用 `getScreenshot()`、`click()`、`scroll()` 和 `drag()`，将原有的 `hover` 调用改为 `window.mouseMove()`。在 macOS 上，`window.click(id)` 在元素中心发送鼠标事件。需要执行默认辅助功能动作时，改用 `invoke(id)`。需要打开控件菜单且控件声明了 `AXShowMenu` 时，调用 `performAction(id, "AXShowMenu")`。
2. 将 `getAXState()` 改为 `getAccessibilityTree()`，将 `getAXStateAndScreenshot()` 拆成读取树和截图两次调用。选择应用或窗口不读取 AX。使用元素 ID 前须显式调用 `getAccessibilityTree()`。在 TypeScript PTC 中，将返回值传给 `inspect` 即可展示这棵树。截图不要求 AX 读取成功。所有坐标输入（包括相对坐标）之前都须成功读取覆盖该窗口的 AX 或取得截图；绝对坐标要求截图。[读取上限的迁移说明](#upgrade-v0-2-2-rc-1-cua-ax-read-limits)列出了 macOS 默认值和配置含义的变化。
3. 将数字元素索引改为从最新树中取得的字符串 ID。直接发送请求时使用 `elementId` 和 `snapshotId`。原先调用 `performSecondaryAction` 的地方，先用 `listActions(id)` 取得完整动作名，再调用 `performAction(id, exactName, argument?)`。要执行默认动作，可调用 `invoke(id)`。`setValue` 接受提供方支持的 JSON 值。 在 macOS 上，`performAction(id, 'AXRaise')` 只执行元素声明的抬起窗口动作。需要把应用切到前台时先调用 `app.activate()`。
4. 将 `pressKey('shift+Tab')` 之类的组合键写法改为 `pressKey('Tab', ['shift'])`。调用 `sendKeyEvent` 前检查 `(await cua.getCapabilities()).methods`。在 macOS 上，同一次 `run_code` 或 `cua_run_code` 中可调用此方法跨工具调用保持按键。如果需要一次重复按下，可在这次执行中对已按住的普通键再发一次 `down`。执行返回、异常退出或用户暂停时会释放仍按着的键。如果脚本用 `NATIVE_ERROR` 识别 macOS 上的未知键名，请改为处理 `INVALID_ARGUMENT`，并在重试前修正键名。
5. 从动作结果读取 `dispatched`，再观察应用确认效果。元素没有默认动作时，`invoke` 返回 `dispatched: false`。移除读取旧字段 `verified` 的代码，以及对已选对象和窗口记录中 `pid` 的读取。Windows 应用 ID 原样传递。需要选择某个 macOS 进程时，使用 `getApp(String(row.pid))`。读取权限状态时，将原先判断 `win32` 的代码改为判断 `windows`。
6. 自定义提供方将 `CuaBackend.description` 改为 `capabilities`，将 `guidance` 改为 `getGuidance(kind)`，并向 `installCua` 传入 `permissionParameters`。若 `getApp` 接受进程 ID，设置 `acceptsPidSelector: true`。按操作协议和带平台标记的权限响应重新构建自定义 `helperPath` 对应的 helper。重启后验证两种工具形态的指引、声明的方法、键盘输入范围及 Computer Use 权限页的平台控件。

<a id="upgrade-v0-2-2-rc-1-dsh-doc-skill"></a>

### `dsh-doc` 取代创造模式的 skill

> **摘要：** 创造模式用一个 `dsh-doc` skill 取代原有的四个 skill，仓库文档 skill 更名为 `dsh-doc-writing`。

#### 变更

创造模式原先从 `@deepseek-ai/dsh-agent-preset` 提供四个 skill（技能）：`cordis-plugin-development`、`editing-cordis-compositions`、`cordis-composition-reference` 和 `agent-experience`。现在只提供一个 skill：`dsh-doc`。原有内容位于该包 `skills/dsh-doc/references/` 和 `skills/dsh-doc/templates/` 下的文件中，由 `dsh-doc` 按需读取。旧 skill 名称不再出现在 skill 目录中，按名称加载旧 skill 会失败。

在 DSH 源码 checkout 中，文档编写 skill `.agents/skills/dsh-doc` 现为 `.agents/skills/dsh-doc-writing`，名称为 `dsh-doc-writing`。

受影响的对象包括：提示词、已保存指令或自有 skill 中引用旧 skill 名称的创造模式用户，以及读取旧路径文件的组合或脚本。

#### 迁移

1. 将提示词、指令和 skill 中的每个旧 skill 名称替换为 `dsh-doc`；源码 checkout 中的文档 skill 改用 `dsh-doc-writing`。
2. 按下表替换 `@deepseek-ai/dsh-agent-preset/skills/` 下的文件路径：

   | 旧路径 | 新路径 |
   |---|---|
   | `cordis-plugin-development/SKILL.md` | `dsh-doc/references/plugin-development.md` |
   | `cordis-plugin-development/references/<file>` | `dsh-doc/references/<file>` |
   | `cordis-plugin-development/templates/<name>/` | `dsh-doc/templates/<name>/` |
   | `editing-cordis-compositions/SKILL.md` | `dsh-doc/references/compositions.md` |
   | `cordis-composition-reference/SKILL.md` | `dsh-doc/references/composition-reference.md` |
   | `cordis-composition-reference/references/packages.md` | `dsh-doc/references/packages.md` |
   | `agent-experience/SKILL.md` | `dsh-doc/references/tool-design.md` |

3. 将 `customSkillDirs` 设为该包 `skills` 目录的组合无需修改。
4. 重命名或删除项目 `.dsh/skills/` 或 `.agents/skills/` 中名为 `dsh-doc` 的 skill：项目 skill 优先级更高，会遮蔽随包提供的同名 skill。在 DSH 源码 checkout 中，将该 checkout 更新到包含本变更的修订版本；本变更会重命名仓库 skill。
5. 使用包含本变更的安装或修订版本新建一个创造模式会话，确认 skill 目录列出 `dsh-doc`，且不包含本包此前提供的四个 skill 中的任何一个。

<a id="upgrade-v0-2-2-rc-1-forge-pinned-diff"></a>

### Forge diff 读取指定的 head 提交

> **摘要：** ForgeProvider.diff 与 ctx.forge.diff 需要传入要读取的 head 提交，ForgeFailure 新增 stale 代码，ChangeRequestSnapshot 新增 threadsTruncated。

#### 变更

`ForgeProvider.diff(ref, signal)` 改为 `diff(ref, headSha, signal)`，`ctx.forge.diff(ref, signal)` 改为 `ctx.forge.diff(ref, headSha, signal)`。提供方只在补丁描述 `headSha` 时返回补丁；变更请求的 head 已是其他提交时，resolve 为代码为新增 `stale` 的 `ForgeFailure`。此时若该变更请求正被 watch，`ctx.forge.diff` 会立即重新轮询它。GitHub 提供方在一次 GraphQL 查询中读取 head 与基准提交，head 是其他提交时返回 `stale`，否则不再使用 `gh pr diff`，改经 compare API 读取这两个提交之间的补丁。超过 300 个文件、此前被 `gh pr diff` 判为过大的 GitHub pull request 现在显示完整 diff；只有输出超过 `maxOutputBytes` 或 GitHub 自身拒绝时才仍为 `too-large`。

`ForgeFailure['code']` 新增 `stale`。`ChangeRequestSnapshot` 新增必填字段 `threadsTruncated: boolean`；提供方只统计了部分评审讨论时，它表示 `unresolvedThreads` 只是下限。

`forgePanel.changeRequestDiff` Remote 以 `forgePanel/stale-head` 拒绝，不再返回在其他 head 读到的补丁。

受影响的是用 `ctx.forge.register` 注册的第三方 `ForgeProvider` 实现、调用 `ctx.forge.diff` 或 `forgePanel.changeRequestDiff` 的代码、构造 `ChangeRequestSnapshot` 的代码，以及对 `ForgeFailure['code']` 做穷尽分支的代码。这些类型都来自 `@deepseek-ai/dsh-experimental-forge`。

#### 迁移

1. 在 `ForgeProvider` 的 `diff` 中，于 `signal` 之前加入 `headSha: string` 参数。只有托管平台在 `headSha` 处计算出补丁时才返回补丁，否则返回 `{ code: 'stale', message }`。`GitHubProvider.diff` 先读取当前 head，再读取按提交寻址的 diff。
2. 每次调用 `ctx.forge.diff` 都传入 head 提交，通常是 `ctx.forge.latest(ref)` 的 `snapshot.headSha`。收到 `stale` 时，等待更新的状态并按其 head 重新读取；不要把结果缓存在旧 head 下。
3. 提供方构造的每个 `ChangeRequestSnapshot` 都要设置 `threadsTruncated`：`unresolvedThreads` 统计了全部评审讨论时为 `false`。
4. 凡对 `ForgeFailure['code']` 做穷尽分支的地方都处理 `stale`；凡区分 `forgePanel.changeRequestDiff` Remote 错误代码的调用方都处理 `forgePanel/stale-head`。
5. 运行类型检查；所有 `diff` 实现与调用都传入 head 提交、所有快照都设置 `threadsTruncated`、没有未处理的 `ForgeFailure` 代码时，检查通过。

<a id="upgrade-v0-2-2-rc-1-forge-review-reads"></a>

### Forge 失败代码报告不支持的读取

> **摘要：** ForgeFailure 新增 unsupported 代码；提供方不支持读取评审讨论时，ctx.forge.readReview 返回它。

#### 变更

`ForgeFailure['code']` 新增 `unsupported`。新增的 `ctx.forge.readReview(ref, headSha, signal)` 对应可选的 `ForgeProvider.readReview`；变更请求的提供方不支持读取评审讨论时，它返回 `unsupported`。其他读取的代码不变：提供方未实现 `fetchChecks` 时，`ctx.forge.fetchChecks` 仍返回 `unavailable`。

受影响的是对 `ForgeFailure['code']` 做穷举的代码，例如 `Record<ForgeFailure['code'], …>` 查表，或以 `assertNever` 结尾的 `switch`。所有类型都来自 `@deepseek-ai/dsh-experimental-forge`。提供方无需修改：`readReview` 是可选方法。

#### 迁移

1. 在所有对 `ForgeFailure['code']` 做穷举的地方处理 `unsupported`，把它当作提供方缺少的能力，而不是需要重试的读取失败。
2. 运行类型检查；没有未处理的 `ForgeFailure` 代码时即通过。

<a id="upgrade-v0-2-2-rc-1-package-export-cleanup"></a>

### 替换内部插件根导入

> **摘要：** 三个已发布插件的根入口移除内部辅助实体的值导出。

#### 变更

从 v0.2.2-rc.1 升级后，以下插件根入口不再导出这些值。对应实现在包内保留。从包根入口导入这些值的消费方需要更改导入或改用所属服务。

| 包名后缀（`@deepseek-ai/dsh-`） | 移除的根辅助实体 |
|---|---|
| `file-reference-local` | `DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES`、`DEFAULT_FILE_SEARCH_MAX_ENTRIES`、`DEFAULT_FILE_SEARCH_MAX_RESULTS`、`WorkspaceFileSearch`、`FILE_REFERENCE_PROMPT`、`activeAtToken`、`formatFileMention` |
| `llm-pi-ai` | `recordKeyFor` |
| `lsp-stdio` | `LspConnection`、`LspInstance`、`MessageDecoder`、`canonicalizeWorkspace`、`encodeMessage`、`negotiatePositionEncoding`、`normalizeHover`、`normalizeLocations`、`readHostSource`、`requestMethod`、`supportsOperation`、`supportsTransientOpen` |

品牌构造器、包子路径、持久化值和 Session 格式不变。

#### 迁移

1. 停止从插件根入口导入上表的辅助实体值。包内测试可以相对导入对应内部模块。
2. 应用代码应使用注入的 `fileReferences` 或 `lsp` 服务，而不是提供方的实现类或协议辅助函数。文件引用语法仍在 `@deepseek-ai/dsh-file-reference/grammar`；`FILE_REFERENCE_PROMPT` 仍在 `@deepseek-ai/dsh-file-reference`。`recordKeyFor` 没有替代的公开入口。
3. 编译应用并运行其测试，同时用 Node 加载纯 JavaScript 消费方：仅检查 TypeScript 无法覆盖 `.mjs` 文件中缺少 ESM 命名导出的错误。

<a id="upgrade-v0-2-2-rc-1-plugin-update-method"></a>

### `BundleInfo.update` 取代 `BundleInfo.updatable`

> **摘要：** BundleInfo.updatable 由 BundleInfo.update 取代，ManagementError 新增 unexpected-package 错误码。

#### 变更

`pluginManager.listBundles()` 不再返回 `BundleInfo.updatable: boolean`，改为返回可选的 `BundleInfo.update`：`listVersions` 能读取其较新版本的组合包为 `'registry'`，从固定到完整提交的 Git spec 安装的组合包为 `'git'`，`updateBundle` 无法替换的组合包不含此字段。此前标记为 `updatable: true` 的组合包现在为 `update: 'registry'`。当 `options.spec` 指向同一仓库目录的较新提交时，`updateBundle` 也接受 `'git'` 组合包。

`ManagementError['code']` 新增 `unexpected-package`：带 `InstallBundleOptions.expected` 运行的安装（`updateBundle` 总会传入该选项）在 spec 安装了其他包或其他版本时以此错误码失败。

受影响的代码包括：通过 Host API、`@deepseek-ai/dsh-plugin-manager/types` 或 `@deepseek-ai/dsh-api-remotes/client` 中的远端客户端读取 `listBundles()` 的代码，以及对 `ManagementError['code']` 做穷尽 switch 的代码。`plugin_manager` 工具从未返回该字段，保持不变。

#### 迁移

1. 替换每一处对 `updatable` 的读取。要判断 `listVersions` 能否列出组合包的版本，检查 `bundle.update === 'registry'`；要判断 `updateBundle` 是否能以任何方式替换它，检查 `bundle.update !== undefined`。
2. 如果代码对 `ManagementError['code']` 做穷尽 switch，需要处理 `unexpected-package`。
3. 运行类型检查；当不再有对 `updatable` 的读取，也没有未处理的 `ManagementError` 错误码时，类型检查通过。

<a id="upgrade-v0-2-2-rc-1-ptc-bootstrap-protocol"></a>

### Node PTC bootstrap 协议版本 3 与 scoped-repl 格式

> **摘要：** 自定义 Node PTC bootstrap 必须升级到协议版本 3，才能与新版 Host 一起运行；还要处理新增的 scoped-repl 程序格式。

#### 变更

Node PTC Host 要求 bootstrap 协议版本从 2 升至 3。它会在派发程序前拒绝旧 bootstrap，并报告 `bootstrap protocol mismatch; upgrade launch.bootstrapPath with the host`。这影响所有执行模式下自定义 `launch.bootstrapPath` 的部署，包括使用 `node-script` 启动、设置了 `launch.bootstrapPath` 和 `launch.bootstrapHash` 的 `@deepseek-ai/dsh-ssh` 宿主。DSH 内置 bootstrap 随 Host 更新，无需修改配置。

版本 3 为每个新环境携带可选的 `ProgramBootData.initialization` 源码。bootstrap 安装本次绑定后独立执行初始化，随后等待 Host 对 `initialized()` RPC 的确认，再次检查取消状态后才执行模型程序。初始化失败会丢弃环境并阻止模型代码执行。Node 提供方仅在 `persistent-in-memory` 模式下支持注册初始化程序。

版本 3 还携带 `ProgramBootData.discardCompletion`，用于在 JSON 校验和序列化前丢弃完成值。bootstrap 提供 `inspect`，并通过 `HostMethods.image(id)` 按输出顺序发送选中的图片。自定义 bootstrap 必须同时支持这些字段、方法和环境初始化。

版本 3 还新增了 `scoped-repl` 程序格式。`@deepseek-ai/dsh-ptc-runtime` 的 `PtcProgramFormat` 新增 `'scoped-repl'`；`@deepseek-ai/dsh-ptc-runtime-node` 在 `executionMode: persistent-in-memory` 下设置 `replScoped: true` 时，`PtcRuntime.programFormat` 报告这个值。对这个联合类型做穷尽匹配的代码，处理新值之前无法通过编译。

#### 迁移

1. 如果 Node PTC 配置设置了 `launch.bootstrapPath`，请在其执行环境中部署匹配版本的 `@deepseek-ai/dsh-ptc-runtime-node`。使用包内构建产物 `lib/process.js`，或默认采用 REPL 的 `lib/persistent-process.js`，并保留其依赖。Host 与 bootstrap 版本必须匹配；只修改声明的版本号并不够。
2. 将 `launch.bootstrapPath` 指向匹配的入口并重启提供方。使用 `node-script` 启动的 `@deepseek-ai/dsh-ssh`：把新的 bootstrap 复制到远端的 `launch.bootstrapPath`，并把 `launch.bootstrapHash` 设为它的小写 SHA-256，例如用 `sha256sum` 计算。本地部署若不需要自定义 bootstrap，可以移除此覆盖项以使用安装默认值。[Node 运行时文档](../../packages/ptc-runtime/ptc-runtime-node/README.md#persistent-repl)说明状态保留和远程启动方式。
3. 在按 `PtcProgramFormat` 分支或以它为键的地方处理 `'scoped-repl'`。`scoped-repl` 程序是 REPL 语句，最后一条表达式就是结果；不支持顶层 `return`，末尾的 Promise 不会被等待。
4. 在每种已配置的执行模式中运行一个程序，确认正常完成且没有协议错误。使用 `registerEnvironmentInitializer(program)` 的消费方还须验证：初始化在每个新环境中只执行一次，且初始化出错时模型程序不会产生效果。再对使用 `PtcProgramFormat` 的代码做类型检查。

<a id="upgrade-v0-2-2-rc-1-ptc-inspect-output"></a>

### TypeScript PTC 程序的显式输出

> **摘要：** TypeScript PTC 程序通过 inspect 展示选定的值，并返回有序的文本与图片输出。

#### 变更

TypeScript `run_code` 程序通过 `inspect(...values)` 展示选定的值。此前函数返回值和末尾表达式的值会进入结果，现在会被省略。各个 inspect 参数独立渲染：字符串直接展示，其他值使用 Node 的对象格式，不限制预览深度、数组项数或字符串长度。undefined 属性、Error 对象和循环引用均会展示。

此前，CUA 观察方法默认会输出结果。现在，`getCapabilities()`、`listApps()`、`findApps(query)`、`getState()`、`app.getWindows()` 以及应用或窗口的 `getAccessibilityTree()` 都将结果返回给程序。需要展示哪些值，就把它们传给 `inspect`。

只有 CUA 截图与 `read_image` 在 TypeScript 程序中返回普通 `Image`，其 `path` 指向执行环境可读取的附件文件，`width` 与 `height` 为该文件的像素尺寸。使用 `inspect` 将选中的图片与说明一起展示；图片可嵌入数组、Map 条目、Set 的值以及可枚举的对象属性。嵌套图片的选择遵循 Node 的自定义格式化。CUA 窗口 ID 从窗口对象的 `windowId` 读取。

其他图片工具保留其声明的程序返回值，并将图片自动附加到模型上下文。图片适配要求附件在程序文件系统中有可读路径。`fs-ssh` 未提供这项映射，因此该组合中的 `read_image` 与 CUA 截图绑定会失败。需要程序 Image 时，使用本地文件系统组合。

格式化选定的值所需内存可能大于保留的输出；参见 [Node 格式化的内存限制](../../packages/ptc-runtime/ptc-runtime-node/README.md#known-limitations-and-deferred-work)。

#### 迁移

1. 将依赖完成值的程序，改为显式 inspect 所需的值：

   ```js
   const result = await tools.bash({ command: 'pwd', description: 'Show current directory' })
   inspect(result)
   ```

2. 删除 `connectCua` 和 `createCuaApi` 的输出回调、观察选项 `emit` 和已无作用的 AX 选项 `disableDiffing`。将要展示的观察结果传给 `inspect`，例如 `inspect(await app.getWindows())`。自定义分派器须为截图操作直接返回程序可用的 `Image`。

   ```js
   const { connectCua } = await import("<host-provided bridge file URL>")
   const cua = connectCua(() => tools.cua)
   const app = await cua.getApp("TextEdit")
   const windows = await app.getWindows()
   const win = await app.getWindow(windows[0].windowId)
   const before = await win.getScreenshot()
   await app.pressKey("Tab")
   const after = await win.getScreenshot()
   inspect("before", { windowId: win.windowId }, before, "after", after)
   ```

3. 直接调用运行时的消费方可设置 `discardCompletion: true`，选择相同的显式输出行为。
4. 第三方 `PtcRuntime` 提供方将返回的 `logs` 数组替换为 `output: PtcOutput[]`；直接消费运行时结果的调用方改为读取 `result.output`。文本条目为 `{ type: 'text', text }`，图片条目为 `{ type: 'image', attachment }`，数组顺序就是展示顺序。保留实际输出的换行，相邻文本条目直接拼接，不额外插入分隔符。
5. 使用自定义 `launch.bootstrapPath` 的部署，请按 [Node PTC bootstrap 升级指南](#upgrade-v0-2-2-rc-1-ptc-bootstrap-protocol)更新。
6. 运行更新后的程序，确认 inspect 的值只出现一次，且末尾表达式不额外输出。

<a id="upgrade-v0-2-2-rc-1-ptc-scoped-repl-default"></a>

### 保留状态的 Node PTC 默认使用 scoped REPL

> **摘要：** Node PTC 的 persistent-in-memory 执行默认使用 scoped REPL，replScoped 为 false 时除外。

#### 变更

`@deepseek-ai/dsh-ptc-runtime-node` 在 `executionMode: persistent-in-memory` 下省略 `replScoped` 时，原先用 Node 的 REPL 求值器运行程序；现在按 scoped REPL 语句运行，并报告程序格式 `scoped-repl`。每次调用是独立的严格模式脚本，开始时拿到之前调用留下的顶层绑定的拷贝，因此之后的调用可以再次声明同名的 `let`、`const` 或 `class`。`require`、`_`、`_error`，以及给未声明的名字赋值而产生的全局变量都不可用。模型说明描述了这些行为；包 README 列出了它的[已知限制](../../packages/ptc-runtime/ptc-runtime-node/README.md#known-limitations-and-deferred-work)。

受影响的有：

- `ptc-runtime` 条目设置了 `executionMode: persistent-in-memory` 但没写 `replScoped` 的 profile，包括在该运行时上运行的 workflow-ptc 脚本；
- 在 Computer Use 详情页打开的持久化 PTC，现在会写入 `replScoped: true`；
- Computer Use 的 `cua_run_code` 工具，其专用运行时在没有设置 `standaloneRunCode.runtime.replScoped` 时省略 `replScoped`；
- 合并 `@deepseek-ai/dsh-ptc-runtime-node/configuration` 中 `resolvePersistentExecution` 结果的 profile 编辑器，该函数现在对函数体和 REPL 语句返回 `replScoped: true`。

`per-call` 和 `vm-script` 执行（包括默认 profile）不变，设置了 `replScoped: false` 的条目继续使用 Node 的 REPL 求值器。

#### 迁移

1. 如果保留 scoped REPL，替换只在 REPL 下可用的代码：用 `await import(...)` 代替 `require`，有意的全局变量赋给 `globalThis.name`，不要在 `let` 或 `const` 的初始化表达式里读取同名的旧值，改用新名字。
2. 如果要恢复 Node 的 REPL 求值器，在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 里设置 `replScoped: false`；要让设为 `false` 的条目改用 scoped REPL，删除这个键或改为 `true`。下面每个 patch 都会替换该条目的整个 `config`，所以要把条目已有的字段一并写进去，`cua` 条目还包括 `agentPreset`、`allowedApps` 和 `standaloneRunCode` 的其他字段：

   ```yaml
   - id: ptc-runtime
     config:
       executionMode: persistent-in-memory
       replScoped: false
   ```

   对 `cua_run_code`，在 Computer Use 提供方条目上设置：

   ```yaml
   - id: cua
     config:
       standaloneRunCode:
         runtime:
           replScoped: false
   ```

3. 重启 profile，在连续两次调用里运行 `const probe = 1`。scoped REPL 两次都接受；Node 的 REPL 求值器在第二次报告 `probe` 已经声明过。

<a id="upgrade-v0-2-2-rc-1-runtime-context-reminders"></a>

### 运行时上下文提醒记录

> **摘要：** 运行时上下文日志文本增加提醒包装，清空标记记录空的快照条目。

#### 变更

新写入且 `source.kind: 'runtime-context'` 的 `user/message` 记录会将文本包在 `<system-reminder>` 内。首份快照介绍当前会话，不宣称覆盖更早的上下文；后续快照明确覆盖对话摘要保留的上下文。清空提醒现在携带 `form: 'snapshot'` 和 `sections: []`。

保留的旧快照或清空标记若没有 `source.sections`，会在下一次获准请求时刷新一次。这会增加一条消息，但不改写现有请求前缀。若旧快照的已记录条目未变，则不会仅因文案而刷新。Session 格式及公开的 `renderContextSnapshot()`、`joinContextSections()` 辅助方法保持不变。

#### 迁移

1. 更新按字面匹配运行时上下文文本的消费方，使其识别提醒包装和首次／后续引导语。识别或检查记录时，优先使用 `source.kind` 及可用的 `source.sections`。
2. 将空条目视为上下文已清空，并继续支持不带结构化条目的旧记录。检查恢复会话输出中的首次快照和清空提醒；现有 Session 文件无需改写。

<a id="upgrade-v0-2-2-rc-1-session-append-overloads"></a>

### 更新 `Session.append` 的替代实现

> **摘要：** 替换 Session.append 的代码必须实现单事件和数组两种重载。

#### 变更

在 v0.2.2-rc.1 中，`Session.append` 只有一个调用签名。现在它可接收一个带类型的事件调用，也可接收事件元组数组。普通单事件调用仍可编译。赋值给 `Session['append']` 的测试替身和包装函数必须支持两种重载。

#### 迁移

1. 包装 `Session.append` 时，用 `Proxy` 包装原函数，在 `apply` 拦截器内用 `Reflect.apply` 转发，以保留两种重载。若测试替身只接收单个事件，给该辅助函数单独声明类型并在相应测试中调用。
2. 检查赋值给 `Session['append']` 的代码能通过类型检查。分别以 `append('turn/start', { turn: 1 })` 和 `append([['turn/start', { turn: 1 }]])` 调用替代实现，验证前者返回一个事件，后者返回数组。

<a id="upgrade-v0-2-2-rc-1-subagent-interrupt-default"></a>

### 内置配置关闭 agent 中断

> **摘要：** 内置配置关闭普通 subagent 和 Team 模式的 interrupt_agent。

#### 变更

base 组合包及 Web 的 `standard`、`cordis`、`ptc` preset 现在为各自的 `tool-subagent-control` 行设置 `config.interrupt: false`。使用这些配置的模型不再获得 `interrupt_agent`，也包括 Team 模式。消息、发现、收件箱等待和 subagent 服务的中断 API 仍然可用。插件自身的默认值仍为 `true`；省略该设置的独立组合仍提供中断工具。

#### 迁移

保留 `interrupt: false` 可维持内置行为。如需恢复中断工具：

1. 编辑 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`。对于 `headless`、`sdk`、`acp` 等基于 base 的 profile，追加：

   ```yaml
   - id: tool-subagent-control
     config:
       interrupt: true
   ```

2. 对于 `web` 或 `desktop`，改为覆盖需要启用的声明行：`preset-standard`、`preset-cordis` 或 `preset-ptc`。从已安装的 `@deepseek-ai/dsh-web-app` 组合包的 `presets/<name>.patch.yml` 中复制该声明的完整 `config`（源码：[standard](../../packages/bundle/web-app/presets/standard.patch.yml)、[cordis](../../packages/bundle/web-app/presets/cordis.patch.yml)、[ptc](../../packages/bundle/web-app/presets/ptc.patch.yml)）。如果 profile 已经覆盖该声明，编辑已有覆盖以保留自定义配置。patch 会替换整个 `config`：保留 `id`、`order` 和完整的 `plugins` 列表，包括 `delegation` 组。在该组的 `config` 内，将 `tool-subagent-control` 行的 `config.interrupt` 改为 `true`。以声明的外层 ID 为 patch 目标，写法参见[修改内置 preset](../../packages/preset/agent-preset/skills/dsh-doc/references/compositions.md#change-a-shipped-preset)。顶层以 `tool-subagent-control` 为目标的 patch 无法修改 preset 内的子行，只会修改已禁用的 Host 行。保持该 Host 行禁用。
3. 重启 profile，并使用修改后的 preset 创建新 Session；已有 Session 保留原 preset 修订。确认模型的工具定义包含 `interrupt_agent`、`send_message`、`list_agents` 和 `wait_agent`。

<a id="upgrade-v0-2-2-rc-1-terminal-backend-cleanup-error"></a>

### `TerminalBackendCleanupError` 改为继承 `TerminalError`

> **摘要：** TerminalBackendCleanupError 改为继承 TerminalError 而非 AggregateError，并带 CLEANUP_FAILED 错误码。

#### 变更

`@deepseek-ai/dsh-terminal` 导出的 `TerminalBackendCleanupError` 由 PTY 后端在启动失败且清理部分资源也失败时抛出。它原先继承 `AggregateError`，现在继承 `TerminalError`，因此是带 code `CLEANUP_FAILED` 的 `HarnessError`，携带它的工具结果会记录 `error.name` `TerminalBackendCleanupError` 和 `error.code` `CLEANUP_FAILED`。构造函数、`name`、`spawnError`、`cleanupError` 以及按原顺序排列的 `errors` 列表不变；`errors` 的类型由 `any[]` 改为 `readonly unknown[]`。`cause` 新增为同样两个失败组成的 `AggregateError`。`error instanceof AggregateError` 现在为 `false`。

只构造该错误、读取 `spawnError` 或 `cleanupError`、或检查 `instanceof TerminalBackendCleanupError` 的后端与消费方不受影响。

#### 迁移

1. 把针对该错误的 `error instanceof AggregateError` 检查改为 `error instanceof TerminalBackendCleanupError`，或对 `TerminalError` 检查 `error.code === 'CLEANUP_FAILED'`。
2. TypeScript 代码未经收窄就读取 `error.errors` 元素成员时，先收窄每个 `unknown` 元素，或改为读取 `spawnError` 与 `cleanupError`。
3. 在消费项目中运行 `pnpm exec tsc --noEmit` 确认通过，并检查启动清理失败仍会进入原有的处理路径。

<a id="upgrade-v0-2-2-rc-1-terminal-bundle-sidebar-backend"></a>

### 持久终端改为在 Web 侧栏打开

> **摘要：** 实验终端 bundle 改为在 Web 侧栏打开 Agent 终端，并用 optional-terminal-panel 行替换 optional-terminal-bash 和 optional-terminal-pwsh 行。

#### 变更

**持久终端** bundle（`@deepseek-ai/dsh-experimental-terminal-bundle`）原先通过 `@deepseek-ai/dsh-terminal-bash` 运行 Agent 终端：POSIX 上是不加载配置文件的 Bash，Windows 上是 PowerShell，人看不到这些终端，而且有终端打开时会拒绝切换沙箱模式。现在它的 `optional-persistent-terminals` 分组改为挂载 `@deepseek-ai/dsh-terminal-panel`。每次 `terminal_open` 都会成为一个侧栏标签页，运行执行环境的默认 shell 并加载人的启动文件，Windows 上依次优先 `pwsh` 和 `powershell`；人可以在其中输入并接管。该 bundle 还会注册 `user_terminal_list` 和 `user_terminal_read`，并且需要挂载终端控制器的 Web 或 Desktop 组合。

针对已移除的 `optional-terminal-bash` 或 `optional-terminal-pwsh` 行的 profile patch，以及借这些行配置 `@deepseek-ai/dsh-terminal-bash` 选项（例如 `pollIntervalMs`）的 patch，都不再生效。没有终端控制器的 headless 或其他组合，不再能从这个 bundle 得到可用的 `shell` 后端。

#### 迁移

1. 在 profile patch（`cordis.patch.yml`）中删除针对 id `optional-terminal-bash` 和 `optional-terminal-pwsh` 的条目。如需调整新后端，请以 `optional-terminal-panel` 为目标，使用它的配置字段，例如 `config: { timeoutMs: 60000 }` 或 `config: { readUserTerminals: false }`。
2. 在 headless 中使用时，不要启用该 bundle，而是在自己的 patch 中挂载 `@deepseek-ai/dsh-terminal`、`@deepseek-ai/dsh-terminal-bash` 和 `@deepseek-ai/dsh-tool-terminal`。
3. 确认 `$DSH_HOME/profiles/<name>/package.json` 的 `dsh.profile.bundles` 中保留 `@deepseek-ai/dsh-experimental-terminal-bundle`，重启该 profile，再让 Agent 打开一个终端，侧栏中出现带 **Agent** 徽标的标签页，即说明迁移完成。

<a id="upgrade-v0-2-2-rc-1-web-fetch-transport-error-codes"></a>

### 本地 HTTP 抓取的传输故障使用分类代码

> **摘要：** 本地 HTTP 抓取的传输故障改为抛出分类后的 WEB_FETCH_* 代码，而不是 WEB_PROVIDER_ERROR。

#### 变更

本地 HTTP 抓取提供方（`dsh-web-fetch-http`）以前在响应之前或响应期间遇到任何网络故障时，都会抛出 `WEB_PROVIDER_ERROR`，文本为 `web fetch failed: TypeError: fetch failed`。现在它会抛出 `WEB_FETCH_DNS_FAILED`、`WEB_FETCH_CONNECTION_REFUSED`、`WEB_FETCH_CONNECTION_TIMEOUT`、`WEB_FETCH_CERTIFICATE_INVALID`、`WEB_FETCH_CONNECTION_INTERRUPTED`、`WEB_FETCH_NETWORK_UNREACHABLE` 之一；无法识别的故障则抛出 `WEB_FETCH_NETWORK_ERROR`。错误消息会写明故障类别、系统错误码和底层错误。新的 `web_fetch` 工具结果的 `error.code` 中也会出现相同的代码。受影响的是 `ctx.web.fetch()` 的调用方，以及对网络故障匹配 `WEB_PROVIDER_ERROR` 的工具结果错误码读取方。其他提供方，以及 `dsh-web-fetch-http` 的其他故障，均不受影响。

#### 迁移

1. 如果代码按 `WEB_PROVIDER_ERROR` 路由本地抓取的网络故障，改为匹配上述七个代码。
2. 不要解析错误消息文本；它仅用于诊断，可能会变化。
3. 抓取一个无法解析的主机（例如 `http://example.invalid/`），确认错误码为 `WEB_FETCH_DNS_FAILED`。

<a id="upgrade-v0-2-2-rc-1-web-search-billing"></a>

### DeepSeek 网页搜索与获取按计费方式选择凭据

> **摘要：** DeepSeek Search 与 Fetch 新增按能力选择的计费方式，并将提供方认证字段替换为有序凭据来源。

#### 变更

DeepSeek Search 与 Fetch API（`web-deepseek-api`）过去只在 `deepseek-account` 会话中使用已登录账号；其他会话需要 API 密钥。新增的 `searchBilling` 与 `fetchBilling` 设置接受 `auto`（默认）、`account` 或 `api-key`。在 `auto` 下，DeepSeek 模型路由的行为不变；其他会话与会话之外的操作在没有密钥时改用已登录账号。`account` 只使用账号，`api-key` 只使用密钥。非空的 `*BaseURL` 或 `*ApiKeyEnv` 设置仍然优先。其他提供方（包括本地 HTTP 抓取）不受影响。

在 TypeScript 中，`DeepSeekSearchApiOptions` 与 `DeepSeekFetchApiOptions` 移除了顶层 `baseURL`。其 `auth` 改为 `{ sources, missingCredentialMessage? }`。每个账号或 API 密钥来源携带自己的地址；列表顺序替代隐式的账号优先顺序。直接调用提供方构造函数的代码需要迁移。

传入 `AbortSignal` 时，凭据读取错误现在保留原始 `Error` 作为 `cause`，诊断也保留其名称，不再额外包装一层 `Error:`。解析函数抛出名为 `AbortError` 的 DOMException 时，即使该 signal 未取消，现在也返回 `WEB_ABORTED`，而非 `WEB_PROVIDER_ERROR`。未传 signal 的路径原本就采用此行为。

#### 迁移

1. 要禁用新增的账号回退，在 `web-deepseek-api` 行把两个能力都设为 `api-key`；也可以在**插件 > 内置插件配置 > 网页搜索与获取**中，选中相应的 DeepSeek API 后选择 **DeepSeek API Key**：

   ```yaml
   - name: '@deepseek-ai/dsh-web-deepseek-api'
     config:
       searchBilling: api-key
       fetchBilling: api-key
   ```

   这也会禁用账号会话中的账号计费，并不能完全恢复原来按路由选择的行为。
2. 迁移直接调用 `DeepSeekSearchApiProvider` 与 `DeepSeekFetchApiProvider` 构造函数的代码。下表描述 TypeScript 选项，而非 YAML 设置：

   | 原选项 | 替换方式 |
   |---|---|
   | `baseURL: base`、`auth.apiKey: key` | `auth.sources: [{ kind: 'api-key', baseURL: base, key }]` |
   | `auth.resolveApiKey`、`auth.apiKeyEnv` | API 密钥来源的 `key: { ref, configured, resolve }`。保留原引用（省略时为 `DEEPSEEK_API_KEY`）；`configured()` 只检查是否存在，不读取值，`resolve()` 读取值。 |
   | `auth.account` | `{ kind: 'account', ...account }`；保留其地址和回调。放在 Key 来源之前可保留账号优先行为。 |
   | `auth.missingKeyMessage` | `auth.missingCredentialMessage` |
   | `auth.invalidRoute` | 在无效来源的位置放置 `{ kind: 'misconfigured', message }`；只有轮到该项才失败。 |

3. 更新错误处理，将解析函数的 `AbortError` 识别为取消。不要依赖额外的错误包装层或其诊断前缀。
4. 确认迁移后的构造代码通过类型检查。选中 DeepSeek API 并使用 `api-key` 计费时，缺少密钥会隐藏相应工具；配置密钥后可以发请求。本地 HTTP 抓取不受影响。

<a id="upgrade-v0-2-2-rc-1-window-drag-regions"></a>

### 自定义 Client 浮层显式声明窗口区域

> **摘要：** 依赖 macOS 全局 no-drag 排除的自定义 Client 浮层必须声明自己的窗口区域。

#### 变更

从 0.2.2-rc.1 升级后，macOS Desktop 仅自动排除 `data-window-drag` 行或 `data-window-drag-controls` 范围内的交互控件。此前，应用中任意位置匹配的控件和 ARIA role 都会获得 `no-drag`。自定义 Client 插件若依赖该规则使覆盖可拖动页头的内容保持可交互，现在必须声明排除。未显式声明区域的普通滚动内容不贡献区域，因此被裁剪到视口上方的内容不会再阻挡页头拖动。

该变更影响这些范围之外、覆盖拖动行的自定义浮层。已位于标记行内的控件、使用自带排除的共享原语的浮层，以及已显式声明 `no-drag` 的组件无需迁移。规则仅适用于 macOS Desktop，普通 Web 和 Windows 行为不变。

#### 迁移

1. 检查可能覆盖页头的自定义 Client 浮层的 JSX 与 CSS Modules，确认其交互内容是否依赖此前的自动排除。
2. 对不含嵌套拖动行的交互视口，在可见视口元素上添加 `data-window-drag-exclude`。它仅排除视口自身矩形，使被裁剪的子元素不参与区域计算。若容器内的控件需要分别排除，在承载这些控件的元素上添加 `data-window-drag-controls`。浮层和含嵌套拖动行的容器必须单独声明区域，遵循[窗口区域规则](../../packages/client/web/README.md#understand-the-implementation)。
3. 在可见区域所有者上声明排除，不要逐个排除可聚焦子元素。对应浮层采用共享 `Modal` 或 `MenuSurface`，或显式排除自定义浮层的可见矩形。不产生布局矩形的 body portal 需在可见内容上声明排除。
4. 在 macOS Desktop 加载更新后的插件，将浮层打开到页头上方，确认其控件正常生效且不会拖动窗口。关闭浮层后确认页头空白区域仍可拖动；将插件内容滚出可见区，确认被裁剪内容不会阻挡页头。


## v0.2.2-alpha.3

<a id="upgrade-v0-2-2-alpha-3-chat-process-activity-context"></a>

### Chat `ProcessActivity` 新增 `context`

> **摘要：** Chat 的 ProcessActivity 新增 context 类别，运行中活动改用 RunningProcessActivity。

#### 变更

`@deepseek-ai/dsh-client-ui-chat/client` 导出的 `ProcessActivity` 新增成员 `context`。成员全部为上下文注入的已结束过程组以它作为唯一类别。`ProcessActivitySummary.running` 的类型改为新导出的 `RunningProcessActivity`，该类型不含 `context`。对 `ProcessActivity` 做穷尽 switch 或为每个成员映射文案、图标的扩展受影响。

#### 迁移

1. 在处理全部 `ProcessActivity` 成员的位置补上 `context` 分支，例如 `Record<ProcessActivity, …>` 或以 `assertNever` 结尾的 `switch`。
2. 读取 `summary.running` 且无需覆盖 `context` 的值，类型改为 `RunningProcessActivity`。
3. 运行扩展的类型检查，确认没有缺少成员的编译错误。

<a id="upgrade-v0-2-2-alpha-3-office-kit-package"></a>

### `@deepseek-ai/dsh-office-kit` 取代 `@deepseek-ai/dsh-office-to-pdf`

> **摘要：** `@deepseek-ai/dsh-office-kit` 取代 `@deepseek-ai/dsh-office-to-pdf`，其服务、Remote 方法、导出类型和配置行随之改名。

#### 变更

Office 转换提供方从 `@deepseek-ai/dsh-office-to-pdf` 移到 `@deepseek-ai/dsh-office-kit`。引用旧包、服务、Remote 方法或导出符号的组合、插件和 Client 受到影响：

| 旧名 | 新名 |
|---|---|
| `cordis.yml` 行 `id: office-to-pdf`、`name: '@deepseek-ai/dsh-office-to-pdf'` | `id: office-kit`、`name: '@deepseek-ai/dsh-office-kit'`；配置项不变 |
| `ctx.officeToPdf` | `ctx.officeKit` |
| Remote `officeToPdf/render`、`officeToPdf/generation` | `officeKit/render`、`officeKit/generation` |
| `OfficeToPdf` | `OfficeKit` |
| `OfficeToPdfError`、`OfficeToPdfErrorCode` | `OfficeKitError`、`OfficeKitErrorCode` |
| `OfficeToPdfGeneration` | `OfficeKitGeneration` |
| `OfficeToPdfRequest`、`OfficeToPdfResult`、`OfficeToPdfPriority`、`OfficeToPdfKey` | `OfficeKitRequest`、`OfficeKitResult`、`OfficeKitPriority`、`OfficeKitKey` |

Remote 错误 `document-render/failed`、`RenderedDocumentBytes`、`OfficeSourceKey` 和 `OfficeExtension` 保持原名。`/types` 和 `/remote` 入口仍然保留。

原先 LibreOffice Kit 缺失时提供方加载失败。现在没有 Kit 时提供方照常注册；每次需要转换器的转换都以代码为 `unavailable` 的 `OfficeKitError` 拒绝，并重新定位 Kit，因此之后安装的 Kit 无需重新加载提供方即可生效。

#### 迁移

1. 在 `cordis.yml`、patch 和 overlay 中，把 `id: office-to-pdf` 行改为 `id: office-kit`，并把其 `name` 改为 `'@deepseek-ai/dsh-office-kit'`。`config` 块保持不变。
2. 在 `package.json` 中用 `@deepseek-ai/dsh-office-kit` 替换依赖 `@deepseek-ai/dsh-office-to-pdf`，并更新导入路径，包括 `/types` 和 `/remote`。
3. 按上表重命名 `ctx.officeToPdf`、Remote 方法名和导出符号。
4. 原先把转换行加载失败视为“Kit 缺失”的代码，改为检查转换返回的、代码为 `unavailable` 的 `OfficeKitError`。
5. 在项目中搜索 `office-to-pdf`、`officeToPdf` 和 `OfficeToPdf` 确认已无残留，然后在 Web 文档预览中打开一个 DOCX 文件，确认迁移完成。

<a id="upgrade-v0-2-2-alpha-3-office-operation-tools"></a>

### Office 操作技能由 Office 工具取代

> **摘要：** 删除 `office-render`、`office-recalculate` 和 `office-export-pdf` 技能、skill-office 的 `node` 和 `cli` 配置键，以及两个 Office CLI 环境变量；Office 操作改用由技能激活的工具。

#### 变更

`@deepseek-ai/dsh-skill-office` 不再注册 `office-render`、`office-recalculate` 和 `office-export-pdf` 技能，只注册 `office` 路由技能，以及 `office-docx`、`office-pptx` 和 `office-xlsx` 编写技能。加载 Office 技能后，模型从下一步起调用 [`office_render`、`office_convert` 和 `office_recalculate`](../../packages/document/tool-office/README.md)。

配置变化：

| 已删除 | 替代 |
|---|---|
| `skill-office` 配置键 `node` 和 `cli` | 无；Office 工具在 Host 中转换 |
| `DSH_BUNDLED_OFFICE_CLI` 和 `DSH_BUNDLED_OFFICE_NODE` | 无；不再有组件读取它们 |
| `DSH_BUNDLED_PRIMARY_RUNTIME` | `DSH_PRIMARY_RUNTIME` |

`skill-office` 新增 `pythonEnvironment`。默认值 `'workspace-dependencies'` 让 Python 技能调用 `load_workspace_dependencies`；没有挂载 `@deepseek-ai/dsh-tool-workspace-dependencies` 的组合必须设为 `'user'`。`DSH_BUNDLED_OFFICE_SKILLS` 的删除见 [Office 技能资源](#upgrade-v0-2-2-alpha-3-office-skill-resources)。

Office 工具在 Host 进程内用原生 LibreOffice Kit 引擎解析不可信的文档，不受 shell 沙箱和 PTC 权限约束，并具有 Host 用户的权限；输入仍由文件系统后端授权。`office-kit` 条目新增 `outputDirectory`（默认 `$DSH_HOME/office-kit/outputs`）、`outputRetentionMs` 和 `maxOutputStoreBytes`。

Web profile，以及没有 primary runtime 的 SDK profile，会在首次请求上下文和 `/` 菜单中列出 Office 技能。

受影响的有：使用已删除技能的用户和提示词，设置了已删除配置键或环境变量的组合和启动器，`assetRoot` 技能副本，已保存的 `standard` 或 `ptc` 预设，依赖 shell 沙箱解析文档的部署，以及固定了首次请求上下文或 `/` 菜单的测试。

#### 迁移

1. 把每个已删除的技能替换为加载 `office` 并调用对应工具：
   - `office-render`：`office_render`；
   - `office-recalculate`：`office_recalculate`，`format` 为 `"xlsx"` 或 `"ods"`；
   - `office-export-pdf`：`office_convert`，`format` 为 `"pdf"`。
2. 从 `cordis.yml`、patch 和 overlay 的所有 `skill-office` 行中删除 `node` 和 `cli`。除非组合挂载了 `@deepseek-ai/dsh-tool-workspace-dependencies`，否则设置 `pythonEnvironment: user`。
3. 不使用随发行版 bundle、自行挂载 `@deepseek-ai/dsh-skill-office` 的组合，同时挂载 `@deepseek-ai/dsh-office-kit` 和 `@deepseek-ai/dsh-tool-office`。
4. 在启动器中不再设置 `DSH_BUNDLED_OFFICE_CLI` 和 `DSH_BUNDLED_OFFICE_NODE`，并把 `DSH_BUNDLED_PRIMARY_RUNTIME` 改名为 `DSH_PRIMARY_RUNTIME`。Python SDK 优先使用环境中设置或继承的 `DSH_PRIMARY_RUNTIME`（空值也一样），其次才是下载缓存；要使用缓存，请取消设置该变量。
5. 在 `assetRoot` 引用的副本中，用已安装包 `assets/` 下的对应目录替换其余四个目录，并删除三个已删除技能的目录。
6. 在 Agent 预设编辑器中保存过的 `standard` 或 `ptc` 预设会替换随发行版提供的插件列表，因此其 Session 没有 Office 工具。把下面这一行加入已保存的列表，或加入 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中 `preset-standard` 或 `preset-ptc` 行的 `config.plugins`（`<profile>`：`web` 或 `desktop`）：

   ```yaml
   - id: tool-office
     name: '@deepseek-ai/dsh-tool-office'
   ```

7. 需要在沙箱中解析文档的部署不挂载 `@deepseek-ai/dsh-tool-office`。
8. 更新首次请求上下文和 `/` 菜单的预期结果，使其包含 Office 技能。
9. 确认：在 `standard` 或 `ptc` 的新 Session 中发送 `/office`，再另发一条导出 PDF 的请求；该请求会产生一次 `office_convert` 调用，返回临时 PDF 路径或 `unavailable` 消息。

<a id="upgrade-v0-2-2-alpha-3-office-skill-resources"></a>

### Office 技能从包内 assets 加载

> **摘要：** `DSH_BUNDLED_OFFICE_SKILLS` 和 `office-skills/` 资源目录被删除；Office 技能从 `skill-office` 包的 assets 加载。

#### 变更

Web 和 SDK profile 不再为 `skill-office` 行设置 `assetRoot`，因此 [`@deepseek-ai/dsh-skill-office`](../../packages/skill/skill-office/README.md) 在所有部署中都从包内 `assets/` 读取 Office 技能：

| 已删除 | 替代 |
|---|---|
| `DSH_BUNDLED_OFFICE_SKILLS` | profile patch 中的 `assetRoot`，或同名文件系统技能 |
| Desktop `resources/runtime/office-skills/` | `resources/app.asar` 内的技能包 |
| Python 运行时 wheel 的 `<platform>-<arch>/office-skills/` | 运行时可执行程序内的技能包 |
| `pnpm run prepare:primary-runtime` 输出和下载的创作载荷中与 `primary-runtime/` 同级的 `office-skills/` | 无 |

`pythonEnvironment` 及其取值不变。受影响的有：设置 `DSH_BUNDLED_OFFICE_SKILLS` 的启动器，读取或编辑上述目录中技能文件的工具，以及把 `office-skills/` 复制到 `primary-runtime/` 旁边的容器镜像。

#### 迁移

1. 不再设置 `DSH_BUNDLED_OFFICE_SKILLS`。要继续使用自定义技能目录，在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中设置 `assetRoot`。patch 会替换该行的整个 `config`，因此除非 profile 挂载了 `workspace-dependencies`（Desktop 和 SDK 都要求 `DSH_PRIMARY_RUNTIME` 非空），还要设置 `pythonEnvironment: user`：

   ```yaml
   - id: skill-office
     config:
       assetRoot: /absolute/path/to/office-skills
       pythonEnvironment: user
   ```

2. 也可以在[项目或用户技能目录](../../packages/skill/skill-filesystem/README.md)中放置名为 `office`、`office-docx`、`office-pptx` 或 `office-xlsx` 的技能；文件系统技能优先于同名内置技能。
3. 删除从 Desktop 资源、Python wheel 或准备好的主运行时载荷中复制或读取 `office-skills/` 的步骤。容器只复制 `primary-runtime/`，并让 `DSH_PRIMARY_RUNTIME` 继续指向它。
4. 确认：在新 Session 中加载 `office-docx`，其结果给出的基础目录位于技能包的 `assets/` 下、所配置的 `assetRoot` 下，或覆盖它的技能目录中。

<a id="upgrade-v0-2-2-alpha-3-subagent-names"></a>

### Subagent 工具按名称寻址 agent

> **摘要：** Subagent 控制工具和 Team 任务工具按名称寻址 agent，list_agents 行格式改变，subagent 目录写入第 3 版载荷。

#### 变更

新 subagent（子智能体）在创建者的 `subagent/catalog` 中拥有同级唯一的名称。根为 `lead`；后代名称是 `reviewer/checker` 这样的路径。[subagent 运行时](../../packages/subagent/subagent/README.md#agent-names)定义名称规则。升级前创建的子级继续以 Session id 作为名称。脚本、PTC、SDK 调用方和 transcript（文本记录）需要适配以下变更：

- `send_message({ agent_id, message })` 改为 `send_message({ agent, message })`，`interrupt_agent({ agent_id })` 改为 `interrupt_agent({ agent })`。`agent` 接受名称或 Session id。仍传入 `agent_id` 的调用无法通过参数校验。
- `subagent`、`subagent_fork` 和 `subagent_oar` 接受可选的 `name`。它们返回 `started subagent <name>`，结果为 `{ kind: 'activation', name }`。
- `list_agents` 返回 `{ name, status, description? }` 行，取代含 `kind`、`id`、`label`、`parent`、`depth` 和 `reason` 的行。不可读分支以 `status` 报告 `corrupt`、`unsupported` 或 `unavailable`。文本行格式为 `<name> [<status>] — <description>`。
- Team 任务结果以 `owner`（所有者名称）取代 `ownerId`。`team_task_list` 和 `team_task_update` 的 `owner` 接受名称。查询无所有者任务时，用 `unowned: true` 替代 `owner: "unowned"`。
- 本地创建和父级投递的外部创建写入第 3 版 `subagent/catalog` 载荷。本版本之前的发布会拒绝包含该载荷的目录，因此无法打开升级后创建过 subagent 的 Session。参见[持久化确认记录](../persistence-changes/CHANGELOG.md#2026-11-02-subagent-catalog-names)。
- `SubagentActivation` 新增必需字段 `name`，`SubagentActivationSpec` 接受可选的 `name`。

#### 迁移

1. 在脚本、PTC 程序和 SDK 调用中，将 `send_message` 和 `interrupt_agent` 的 `agent_id` 参数改名为 `agent`。传入 `list_agents` 或启动回执报告的名称；已保存的 Session id 仍可使用。
2. 更新 `list_agents` 输出的解析器，读取 `name`、`status` 和 `description`。只有完整命名路径编码创建者：最后一个 `/` 之前的前缀，不含 `/` 时为 `lead`。未命名的子级或祖先导致回退到 Session id；这些行既不提供创建者，也不提供深度。
3. 更新 Team 任务消费方，读取 `owner` 而非 `ownerId`。调用 `ctx.agentTeams` 的 host 代码仍读取 `ownerId`；展示时读取 `ownerName ?? ownerId`。新分配会持久化可选的 `ownerName`，历史记录保持不变。旧投影会拒绝带名称的任务；参见[确认记录](../persistence-changes/CHANGELOG.md#2026-11-02-team-task-owner-names)。
4. 从委派工具结果读取 `name` 而非 `subagentId`。更新包含 `agent_id` 参数、`started subagent <Session id>` 回执、身份运行时上下文文本、`Agent <Session id> sent a message` 署名、`Background subagent <Session id>` 通知或旧 `list_agents` 行的录制 transcript 或 fixture。署名和通知现在使用名称。
5. 构造 `SubagentActivation` 值时添加 `name`。读取目录行的代码可读取可选的 `name` 字段。
6. 在创建 subagent 之前，升级所有打开同一 Session 存储的进程。旧版本无法打开包含第 3 版目录载荷的 Session。
7. 验证迁移：以 `name: "reviewer"` 启动一个 subagent，确认回执为 `started subagent reviewer`，`list_agents` 列出 `reviewer`，且 `send_message({ agent: "reviewer", message })` 成功。


## v0.2.2-alpha.2

<a id="upgrade-v0-2-2-alpha-2-context-menu-target"></a>

### 右键菜单类型和图标

> **摘要：** Client 插件须使用带前缀的右键菜单类型和 hook，并注册 keyed 图标组件。

#### 变更

`@deepseek-ai/dsh-client-ui-context-menu/client` 导出的 `MenuTarget` 更名为 `ContextMenuTarget`，与 `ContextMenuTargetMap` 保持一致。旧名不保留兼容别名，目标字段和运行时行为不变。工作区与侧栏注入的 `menuTarget` / `useMenuTarget` 改为 `contextMenuTarget` / `useContextMenuTarget`。操作图标改用 `{ key, src? }`，通过 keyed Slot `contextMenu.icon` 渲染，不再接收 React 节点。

#### 迁移

1. 将 `MenuTarget` 导入及类型引用替换为 `ContextMenuTarget`。
2. 将注入源 `menuTarget` 和消费者 `useMenuTarget` 分别改为 `contextMenuTarget`、`useContextMenuTarget`。
3. 将操作图标元素替换为 `{ key: 'my-plugin.action' }`，需要时通过 `src` 携带已捕获的图片 URL。通过 `ctx.slots.inject('contextMenu.icon', ...)` 和 `ctx.slots.register()` 在该 key 下注册图标组件，参见[菜单包](../../packages/client/ui-context-menu/README.md#use-this-package)。
4. 重新构建自定义 Client 插件，确认类型检查通过，并打开菜单验证图标渲染和插件卸载后的清理。

<a id="upgrade-v0-2-2-alpha-2-cordis-loader-entry-trees"></a>

### Loader 条目树变更报告与 Include 持久化

> **摘要：** Loader 条目树通过 commit(change) 报告变更，Include 通过 journal 持久化这些变更。

#### 变更

`@deepseek-ai/cordis-plugin-loader` 跟随 Loader 1.0.0-rc.8，`@deepseek-ai/cordis-plugin-include` 跟随 Include 1.1.1。受影响的是 `cordis.yml` 与 patch 文件、继承 `EntryTree` 的代码，以及调用 `applyEntryPatches` 或依赖 Include 写盘的代码。

- 移除了 `EntryTree.write()`。子类改为实现 `commit(change: EntryChange)`，它会同步收到每一次创建、更新、移动、删除和显式 Fiber 保存。内存树实现为空操作。
- `applyEntryPatches(data, patches, warn)` 总是返回克隆后的条目，没有 patch 时也一样，插入行同样会被克隆。调用方不能再通过结果修改输入。
- Include 通过与最新文件协调的 journal 持久化运行时变更。文件编辑在字段冲突时优先，并记录为冲突。对 patch 所拥有字段和插入行的修改会写入父 Include 的 patch。`flush()` 等待待处理的写入，并在仍有未保存变更时拒绝；`refresh()` 和 `stop()` 返回相同的结果。
- Include 会把生成的 id 写回原本没有 id 的文件行。对 patch 插入行（包括 bundle 行）的运行时修改会写入父级的 patch，而不是被 include 的文件。`dsh` profile 根 Include 的父级是内存中的 Loader，因此这类修改（例如 bundle 行自行释放时写入的 `disabled: true`）重启后不再保留；此前整棵已应用 patch 的树会被写入 `cordis.yml`。

#### 迁移

1. 在 `EntryTree` 子类中把 `write()` 换成 `commit(change)`。根据 `change.options` 和 `change.legacy` 持久化：缺少 `legacy` 表示创建，缺少 `options` 表示删除。
2. 只修改 `applyEntryPatches` 返回的结果。
3. 需要运行时变更落盘时，await `include.flush()`；对于 patch 所拥有的变更，先 flush 子 Include，再 flush 其父 Include。
4. 启动应用，确认 `flush()` 之后运行时编辑已出现在配置文件中。

<a id="upgrade-v0-2-2-alpha-2-css-anchored-menus"></a>

### CSS 锚定菜单

> **摘要：** Client UI 使用方必须将 JavaScript 面板定位和 Menu 矩形回调替换为 CSS 锚点。

#### 变更

`@deepseek-ai/dsh-client-ui-primitives` 移除 `useAnchoredPosition` 值导出和 `AnchoredPositionOptions` 类型导出。`Menu` 将 `getAnchorRect` 替换为指向外部触发元素的 `anchorRef`，或用于按坐标打开菜单的 `anchorPoint`。导入已移除导出或传入已移除 prop 的自定义 Client UI 必须迁移。

使用 portal 的菜单通过 CSS Anchor Positioning 跟随锚点。尺寸限制采用布局视口；浏览器缩放和平移时菜单随页面移动，面板可以超出视觉视口，包括键盘打开时。菜单关闭、键盘导航和内部滚动保持可用。浏览器必须支持组件使用的 CSS 锚点定位属性。

#### 迁移

1. 移除 `useAnchoredPosition` 和 `AnchoredPositionOptions` 导入。自定义面板为触发元素设置唯一的 `anchor-name`，将面板的 `position-anchor` 设置为相同名称，并用 CSS 定义位置和尺寸限制；参见[模型选择器](../../packages/client/ui-model-selection/README.md#understand-the-implementation)。
2. 原 `Menu.getAnchorRect` 返回触发元素矩形时，改为通过 `anchorRef` 传入该元素的 ref。由 `Menu` 渲染的内联 `anchor` 无需外部 ref。
3. 原回调为指针手势返回零尺寸矩形时，改为通过 `anchorPoint` 传入 `{ x, y }`，坐标与 `event.clientX`/`clientY` 或 `getBoundingClientRect()` 使用相同的客户端视口坐标系。`Menu` 在打开或坐标变化时执行 Safari 到布局视口的转换；调用方不要自行叠加视觉视口偏移。
4. 重新构建自定义 Client UI，确认不再使用已移除的导入或 prop。在浏览器缩放前后验证打开、滚动、Escape、焦点恢复和选择。断言应允许超出视觉视口，同时保留布局视口约束及内容访问能力。

<a id="upgrade-v0-2-2-alpha-2-cua-source-dev-helper"></a>

### 源码构建的 Computer Use helper 身份

> **摘要：** 源码构建的 Computer Use helper 使用独立的开发版 Bundle ID，需要重新授予一次 macOS 权限。

#### 变更

源码检出原先以临时签名构建 `DSH Computer Use.app`，使用正式版 Bundle ID `com.deepseek.harness.computer-use`。现在构建 `DSH Computer Use Dev.app`，使用 `com.deepseek.harness.computer-use.dev`。旧条目的辅助功能和屏幕录制授权不能沿用。Desktop 和 npm 安装版不变。源码构建默认仍为临时签名；固定身份由开发者在 DSH home 之外生成和维护，再通过配置指定。

#### 迁移

1. 保持默认 `sourceSigning: ad-hoc` 即可使用临时签名。需要减少重新编译和跨 worktree 的授权次数时，按开发者签名 skill生成或复用证书，并将 `sourceSigning: { identity, keychain }` 写入 DSH home 的 `cordis.patch.yml`；`keychain` 必须为绝对路径。
2. 从源码检出启动 DSH，调用 Computer Use，在系统设置中给 `DSH Computer Use Dev` 授予辅助功能和屏幕录制权限。
3. 确认 `getCapabilities` 的两项权限均为 `true`。使用固定签名时，在修改 Swift 源码重建和另一个 worktree 中分别复查。只有确认没有安装版 DSH 使用旧条目时，才移除旧 `DSH Computer Use` 条目。
4. 钥匙串锁定后，按 skill 重新运行 setup 解锁并复用现有身份。停止使用时改回 `ad-hoc` 或移除该配置，再按 skill 删除身份；删除 DSH home 不会删除开发者钥匙串。

<a id="upgrade-v0-2-2-alpha-2-desktop-stable-channel"></a>

### 桌面正式渠道名称

> **摘要：** 桌面正式更新渠道由 latest 更名为 stable。

#### 变更

桌面安装包、更新清单及渠道配置使用 `stable`，不再使用 `latest`。`nightly` 渠道不变。旧渠道值会被拒绝，不提供别名。网站名为 `dsh-latest-*` 的固定下载文件保持不变。

#### 迁移

1. 在打包工作流中选择 `stable`，或在构建正式渠道包时设置 `DSH_DESKTOP_UPDATE_CHANNEL=stable`。使用不含预发布后缀的稳定版本号。
2. 如果本地桌面配置文件包含 `updates.channel: "latest"`，将该值改为 `"stable"` 并重启桌面应用。省略该字段时使用安装包默认值。
3. 使用更新后的工具发布：在各架构的清单目录内，Windows 写入 `stable.yml`，macOS 写入 `stable-mac.yml`；正式渠道二进制位于 `stable/` 下。在正式发布前，通过测试部署核对选定渠道和请求的清单。仍请求 `latest` 清单的旧包不会自动迁移。

<a id="upgrade-v0-2-2-alpha-2-forge-git-permissions"></a>

### Forge Git 查询权限与内容转换

> **摘要：** Forge Git 查询使用 Session 权限并禁用已配置的 diff 辅助程序。

#### 变更

Forge Git 查询使用 Session 的沙箱模式，不再强制 `read-only`。`danger-full-access` 无需沙箱后端；`workspace-write` 允许在其配置的根目录内写入。受限模式的后端不可用时仍拒绝执行。

在 Git 2.31 或更新版本中，本地 diff 与统计仅对每次命令禁用已枚举的 clean/process filter。Git 内置的换行、ident 与编码转换仍然生效。已物化的 LFS 文件及其他过滤文件可能显示为变更，即使普通 Git 认为它们未变。面板不请求下载 LFS 对象。旧 Git 或并发新增的过滤器仍可能按 Session 权限执行辅助程序。子模块提交变化仍可见，但内部未提交修改不显示。

过滤器配置读取失败（包括输出被截断）时，在任何比较之前报告 `forgePanel/filter-config-failed` 并提供重试，与 `forgePanel/diff-too-large` 区分。

#### 迁移

1. 如果 Git 查询需要操作系统强制禁止写入，请将 Session 保持为 `read-only`。通过现有权限选择器选择所需的 Session 模式；配置键没有变化。
2. 对于需要内容转换或检查子模块工作区的仓库，请在所需的 Session 权限下显式运行 Git 命令检查这些变化。面板的本地比较在受支持的 Git 版本中绕过 clean/process filter。
3. 在没有沙箱后端的主机上选择“完全权限”，然后刷新 Forge 面板。检出信息和普通本地变更应可加载；切回受限模式后仍须报告后端不可用。

<a id="upgrade-v0-2-2-alpha-2-forge-worktree-entry"></a>

### 变更请求与工作树使用同一个插件入口

> **摘要：** 插件页将独立的 Git 工作树卡片合入变更请求与工作树。

#### 变更

Web 和 Desktop 通过**变更请求与工作树**同时启用评审面板、新会话的工作树选项和模型的 `create_worktree` 工具。独立的 **Git 工作树**卡片被隐藏。已经启用 Forge 组合包的 profile 也会新增模型工具。

已有 profile 不会自动迁移。选中的 `@deepseek-ai/dsh-experimental-tool-worktree` 组合包仍会运行，即使其卡片已隐藏，因此关闭 Forge 不会停用这个独立工具。同时选择它和 `@deepseek-ai/dsh-experimental-forge-bundle` 会插入重复的 `worktree` 与 `tool-worktree` id，使对应组件控件变为只读。使用统一开关前，请移除独立组合包的选择。

#### 迁移

1. 停止 Web 或退出 Desktop。备份 `$DSH_HOME/profiles/<name>/package.json` 及同目录下的 `cordis.patch.yml`。未设置 `DSH_HOME` 时使用 `~/.dsh`；标准 profile 名称为 `web` 和 `desktop`。自定义 profile 使用其自身名称。
2. 编辑该 `package.json` 的 `dsh.profile.bundles`。移除所有 `@deepseek-ai/dsh-experimental-tool-worktree` 条目。若要通过统一开关保留工作树功能，添加一次 `@deepseek-ai/dsh-experimental-forge-bundle`；若已选中它，则保留该条目。若要关闭两项功能，则移除这两个组合包名称。保留其他所有条目和字段。
3. 保留现有的 `cordis.patch.yml` 覆盖配置：`worktree`、`tool-worktree` 和 `optional-forge-panel` 的 id 均未改变。若只使用 Forge 面板，不向模型提供工作树工具，在现有 patch 列表中添加或更新以下条目：

   ```yaml
   - id: tool-worktree
     disabled: true
   ```

4. 重启应用。在插件页确认**变更请求与工作树**的状态符合你的选择。没有禁用插件行的覆盖配置时，启用它会提供面板与 `create_worktree`，关闭后两者均移除。确认 profile 不再列出独立的工作树组合包。已有工作树、分支和 Session 记录均保留。

仅需要独立工具的 Headless profile 和自定义组合可以继续保留它，但不要同时选择 Forge 组合包。在 Web 或 Desktop 中，该独立选择仍然隐藏，需要通过 profile 文件管理。

<a id="upgrade-v0-2-2-alpha-2-fs-observation-policy-default-off"></a>

### 文件系统修改默认不再要求先读

> **摘要：** fs-observation-policy 行随发行版禁用，write、edit 与 apply_patch 不再要求先读，dsh-base 与 Web standard preset 新增 apply_patch。

#### 变更

在 0.2.2-alpha.2 中，`dsh-base` 挂载了 `@deepseek-ai/dsh-fs-observation-policy`，因此所有叠加 base 的 profile 中，`write` 拒绝覆盖模型未读过的文件，`edit` 拒绝未读或被外部修改的文件，模型提示语也点名该策略。现在 `fs-observation-policy` 行以 `disabled: true` 交付：`write` 直接覆盖，`edit` 直接替换字面文本，新增的 `apply_patch` 只凭上下文匹配应用 hunk，三者均无条件执行。`write` 与 `edit` 的提示语仍要求先读，但不再引用该策略。Review 采集、沙箱围栏与 `fs/observed` 事件不变。

`dsh-base` 的 `tool-fs` 行（headless、SDK、ACP）与 Web 的 `standard` preset 现在列出 `apply_patch`（`applyPatch: true`）；Web 的 `ptc`、`cordis` preset 保持 `applyPatch: false`。

受影响范围：叠加 base 的 profile（`headless`、`web`、`sdk`、`acp`；`sdk-minimal` 不叠加 `dsh-base`，从未挂载该策略，文本工具保持关闭），按 id 覆盖 `fs-observation-policy` 或 `tool-fs` 行的 profile patch，以及包含 `FS_NOT_OBSERVED` 或 `FS_STALE_VERSION` 拒绝的录制期望。

#### 迁移

1. 要保留先读后写行为，在 profile 的 `cordis.patch.yml`（`$DSH_HOME/profiles/<profile>/cordis.patch.yml`）中加入：

   ```yaml
   - id: fs-observation-policy
     disabled: false
   ```

   已带有该行且 `disabled: false` 的 profile patch 无需改动；为退出策略而写 `disabled: true` 的可以删掉该覆盖。
2. 要在没有 `apply_patch` 的情况下运行，为 `headless`、`sdk`、`acp` 在 profile 的 `cordis.patch.yml` 中加入 `- {id: tool-fs, config: {applyPatch: false}}`（随发行版交付的 [PTC overlay](../../apps/cli/config/examples/ptc.yml) 已这样做，与 Web `ptc` preset 一致）；对 Web `standard` preset，在 Agent presets 设置页编辑它，或在 `packages/bundle/web-app/presets/standard.patch.yml` 的 `tool-fs` 行上设置 `applyPatch: false`。
3. 用 `dsh --profile <profile> --dump-config` 确认：`fs-observation-policy` 行显示预期的 `disabled` 值，`tool-fs` 行显示预期的 `applyPatch` 值。在会话中，行禁用时对未读文件执行 `edit` 成功，启用时以 `FS_NOT_OBSERVED` 失败。

<a id="upgrade-v0-2-2-alpha-2-llm-error-builtin-codes"></a>

### `new LlmError` 只接受内置失败 code

> **摘要：** `new LlmError` 只接受内置失败 code；其他 code 改用 `LlmError.fromFailure`。

#### 变更

在 `@deepseek-ai/dsh-llm` 中，`LlmError` 构造函数的 `code` 参数原为 `string`，现为 `BuiltinLlmFailureCode`：`LLM_FAILURE_CODES` 的键或 `HTTP_<status>`。运行时行为和 `LlmFailure.code` 不变。用其他 code 构造 `LlmError` 的 TypeScript 代码（例如仓库外的提供方适配器或测试替身）将无法通过编译。

#### 迁移

1. 把每个 `code` 不是内置值的 `new LlmError(message, code, options)` 改为 `LlmError.fromFailure({ message, code, ...facts }, { cause })`，其中 `facts` 包含需要的 `status`、`providerRetryAfterMs`、`requestId` 或 `offloadImages`。
2. 重新抛出从流中收到的失败时，使用 `LlmError.fromFailure(finish.failure)`，而不是把 `finish.failure.code` 传给构造函数。
3. 用 `tsc` 确认没有任何 `LlmError` 构造报告 code 不能赋值给 `BuiltinLlmFailureCode`。

<a id="upgrade-v0-2-2-alpha-2-llm-request-purpose-declarations"></a>

### 声明辅助 LLM 请求用途

> **摘要：** 辅助 LLM 请求用途改为生产方拥有的类型声明，不再使用共享固定联合。

#### 变更

`GenerateOptions.purpose` 由 `@deepseek-ai/dsh-llm/types` 导出的可声明合并的 `LlmRequestPurposeMap` 派生。共享包不再声明 `compaction` 或 `session-title`。构造辅助请求的插件必须加载生产方的声明，或声明自己的用途。现有运行时用途字符串保持原有含义。

#### 迁移

1. 直接构造压缩请求时导入 `@deepseek-ai/dsh-compaction-basic`，构造标题请求时导入 `@deepseek-ai/dsh-session-title-llm`；只需要声明时使用仅类型导入。
2. 对插件拥有的用途，在插件公开类型入口中扩展 `LlmRequestPurposeMap`，将用途键映射到 `true`：

   ```ts
   import type {} from '@deepseek-ai/dsh-llm/types'

   declare module '@deepseek-ai/dsh-llm/types' {
     interface LlmRequestPurposeMap {
       'my-plugin-purpose': true
     }
   }
   ```

3. 使用新包的声明编译插件，确认请求接受已声明用途，并拒绝未声明的键。

<a id="upgrade-v0-2-2-alpha-2-pi-ai-request-image-count"></a>

### pi-ai 请求图片数量

> **摘要：** 当请求保留的图片超过 50 张时，pi-ai 路由现在会省略历史中最老的图片。

#### 变更

`llm-pi-ai` 原先只用 `maxRequestImageBytes` 限制请求图片，因此在达到该字节上限前会重发每张保留图片。现在每条提供方路由还有 `maxRequestImages`（默认 50）和 `imageOffloadCountQuantum`（默认 10）。请求保留的图片多于 `maxRequestImages` 时，`dsh-compaction-image-offload` 把最老的 `imageOffloadCountQuantum` 张图片替换为占位文本并重试。该省略记录在 Session 中，不会回退。这会影响任何 pi-ai 路由上超过 50 张图片的 Session，包括单次请求接受更多图片的提供方。

#### 迁移

1. 核对每个 pi-ai 提供方的单次请求图片上限。上限高于 50 时，在 `cordis.patch.yml` 的 `llm-pi-ai` 配置中把 `providers.<provider>.maxRequestImages` 设为该上限。
2. 如需改变每次超限省略的图片数，设置 `providers.<provider>.imageOffloadCountQuantum`；它不得超过 `maxRequestImages`。
3. 重新打开 profile 配置，确认保存的数值。参见[提供方配置参考](../../packages/llm/llm-pi-ai/README.md)。

<a id="upgrade-v0-2-2-alpha-2-projection-event-frames"></a>

### Projection 帧列出一个事件改变的全部 key

> **摘要：** 实时 Session projection 帧改为列出一个已提交事件改变的全部 key，不再每帧只带一个 key。

#### 变更

`session/control` 流上的实时 `projection` 帧与 `session/observeProjections` 流上的变更帧，原先每帧只带一个 projection key：`{ type: 'projection', sessionId, key, value, seq }`。一个事件改变多个 key 时，会产生多帧 `seq` 相同的帧。现在每帧携带一个已提交事件改变的全部 key：`session/control` 上是 `{ type: 'projection', sessionId, seq, changes }`，`session/observeProjections` 上是去掉 `sessionId` 的同样字段。`changes` 中每个变化的 key 一项 `{ key, val }`，key 不重复，`val` 是该 key 的新值。未出现在 `changes` 中的 key 没有变化。`@deepseek-ai/dsh-api-session-controller` 导出的 `SessionProjectionUpdate`、`SessionProjectionChange`、`SessionControlFrame` 与 `SessionProjectionFrame` 类型随新字段更新。

baseline 帧、`session/projections` 读取以及 Host 监听器 `ctx.sessionProjections.onChanged` 的行为不变。Host 新增 `ctx.sessionProjections.onEventChanged`，按每个已提交事件调用一次。

受影响的是直接读取这两条流的 Remote 客户端，例如测试 harness、代理和外部看板。内置 Web 客户端与 `@deepseek-ai/dsh-api-session-controller/client` 已读取新帧。

#### 迁移

1. 把 `apply(frame.key, frame.value, frame.seq)` 这类调用改为遍历 `frame.changes`：

   ```ts
   import type { SessionControlFrame } from '@deepseek-ai/dsh-api-session-controller'

   declare const frame: Extract<SessionControlFrame, { type: 'projection' }>
   declare function apply(key: string, value: unknown, seq: number): void

   for (const change of frame.changes) apply(change.key, change.val, frame.seq)
   ```

2. 把 `frame.key === 'inbox'` 这类 key 判断改为 `frame.changes.find(change => change.key === 'inbox')`，并从该项的 `val` 读取值。
3. 确认一个已提交事件对每个 Session 至多产生一个 `projection` 帧，且客户端持有的值与重新调用 `session/projections` 读到的一致。

<a id="upgrade-v0-2-2-alpha-2-projection-released-checkpoint"></a>

### 已释放的投影单元保留在检查点中

> **摘要：** `ctx.sessionProjections.checkpoint(session)` 保留已释放单元的最后一行，而不再省略它。

#### 变更

此前，投影 key 的最后一个注册方通过 `handle.dispose()` 或卸载所属 fiber 释放它时，注册表会删除该单元，`ctx.sessionProjections.checkpoint(session)` 也不再返回它的行。

现在，已释放的单元作为前任留在注册表中。它退出事件推进、`snapshot()`、`summaryKeys()`、`restoreFloor()`、`restore()`、`viewCheckpoint()` 和 `hydrate()`，此后新建的 Session 也不会为它建立 cell。`checkpoint(session)` 仍为每个已有 Session 返回该单元最后折叠出的行，注册表不再推进这一行。同一 key 再次注册时会替换前任并重新折叠日志；参见[注册生命周期](../../packages/session/session-projection/README.md)。

这会影响在投影所属方卸载后读取 `checkpoint()` 的插件代码和测试，例如断言已释放 key 不存在的 HMR 测试。`@deepseek-ai/dsh-session-projection-cache` 会存储这些行，因此正常关停不再丢掉 Web 层插件在其 Session detach 之前已折叠出的值。

#### 迁移

1. 找出在投影所属方卸载后执行的 `sessionProjections.checkpoint(...)` 读取，包括通过 `ctx.sessionProjections` 别名的调用。
2. 把「已有 Session 中不存在已释放 key」的断言，改为断言它的行保持卸载前的值：

   ```ts ignore-check
   const row = ctx.sessionProjections.checkpoint(session).myKey
   await owner.dispose()
   expect(ctx.sessionProjections.checkpoint(session)).toHaveProperty('myKey', row)
   ```

3. 如需证明该单元已退出实时参与，可断言卸载后新建的 Session 没有这一行，即 `expect(ctx.sessionProjections.checkpoint(ctx.sessions.create())).not.toHaveProperty('myKey')`，或断言卸载后追加的事件不会改变这一行。客户端可见的 key 也不会出现在 `snapshot(session).values` 中。
4. 运行受影响的测试；当没有断言要求已释放 key 从已有 Session 的检查点中消失时，测试即通过。

<a id="upgrade-v0-2-2-alpha-2-projection-snapshot-scope"></a>

### 投影 snapshot 的计算范围

> **摘要：** 投影 snapshot 读取只计算返回的单元，注册表的 cached snapshot 读取已废弃，Session 列表摘要不再包含 context pressure 和 breakdown。

#### 变更

`@deepseek-ai/dsh-session-projection` 的 `ctx.sessionProjections.snapshot(session, keys)` 只计算它返回的单元：传 `keys` 时只计算选中的单元，不传时计算每个定义了 `wire` 的单元、不计算 Host 专用单元。插件不能再依赖调用 `snapshot` 之后其他单元已经算好。注册表的 `cachedSnapshot(session, keys)` 已废弃，它只返回其他读取已经算好的值，可能缺少 key。持久化缓存的读取 `ctx.sessionProjectionCache.cachedSnapshot(header, keys)` 不变。`session.list` 摘要的 `projections` 不再携带 `contextBreakdown` 和 `contextPressure`，`@deepseek-ai/dsh-token-meter` 的这两项改为 `SessionProjectionSummaryExcluded`。读取这些值的插件以及 SDK 或 wire 客户端受影响。

#### 迁移

1. 通过 `await ctx.sessionProjections.register(definition)` 返回的句柄，用 `handle.stateOf(session)` 读取自己单元的 Host 状态，不要先调用 `snapshot` 再读取 cell。
2. 把对注册表 `cachedSnapshot(session, keys)` 的调用替换为 `snapshot(session, keys)`。
3. 从打开的 Session 读取 `contextBreakdown` 和 `contextPressure`，例如 Session 投影 snapshot 或 follow 基线，不要从 `session.list` 行读取。
4. 重新构建插件和客户端，确认类型检查通过、`cachedSnapshot` 没有 `no-deprecated` 告警，并确认打开的 Session 仍显示上下文用量。

<a id="upgrade-v0-2-2-alpha-2-retained-ptc-timeout"></a>

### 保留状态的 PTC 超时恢复

> **摘要：** 保留状态的 Node PTC 在超时或取消时协作式停止，确认失败时终止进程兜底。

#### 变更

`persistent-in-memory` 模式及启用 `scriptPersistence: true` 的 `vm-script` 在超时或取消时请求协作式停止。此前这两种情况总会清空环境；现在取消的工具调用正常抛错，允许 `catch` 和 `finally` 运行。停止确认等待本次执行结束，并保留变量及此前修改。宿主最多等待 `stopGraceMs`（默认 `3000`）取得确认，未收到确认或确认失败时终止受管进程范围。因此阻塞的死循环仍会丢失状态。临时执行仍终止进程。

运行时在收到确认或兜底清理完成后返回，保留原来的 `timeout` 或 `abort` 类型，并在诊断中说明变量是否保留。确认终止后，下一次调用可创建空环境。清理失败返回 `worker-exit`，并阻止复用，直到宿主释放成功。定时器、任意用户 Promise、I/O 回调、Worker 和子进程不承诺按执行取消；收到确认不表示所有 Node 活动均已停止。

#### 迁移

1. 检查报告的状态结果，不再假定超时或取消会清空变量。复用保留的绑定；兜底终止后重新创建。此前的效果不会回滚。
2. 清理失败或保留资源不可信时，使用宿主的 `PtcExecutor.reset(agent)` 或运行时 `release(owner)`。模型不会获得重置工具。等待重置完成后再执行代码。
3. 按需在 `@deepseek-ai/dsh-ptc-runtime-node` 配置中设置 `stopGraceMs`。它限制确认等待时间，与现有进程清理的 `graceMs` 独立。验证异步等待会保留此前变量，阻塞的死循环会清空变量。参阅[运行时参考](../../packages/ptc-runtime/ptc-runtime-node/README.md)。
4. 如果 `launch.bootstrapPath` 指向单独安装的 Node bootstrap，随宿主一起升级它。派发前的就绪握手会检查协议版本；旧 bootstrap 报告 `bootstrap protocol mismatch`，不会执行代码。

<a id="upgrade-v0-2-2-alpha-2-schedule-agent-tools"></a>

### Schedule 工具按 RRULE 与目标管理宿主的全部任务

> **摘要：** Schedule 的模型工具改为面向宿主全部任务的 `schedule_create`、`schedule_list`、`schedule_view` 与 `schedule_edit`，并移除 `schedule_update` 与 `schedule_delete`。

#### 变更

较早时，`@deepseek-ai/dsh-tool-schedule` 注册 `schedule_create`、`schedule_list`、`schedule_update` 与 `schedule_delete`。它们只管理调用方 Session 的提醒，`schedule_create` 接受一个时间选择参数：`after_seconds`、`at`、`every_seconds`、`daily`、`weekly` 或 `cron`。

现在本包注册 `schedule_create`、`schedule_list`、`schedule_view` 与 `schedule_edit`：

- `schedule_create` 接受 `title`、`prompt`、`rrule`（一行 `DTSTART` 与一行 `RRULE`）和 `target`（`this_session`、`new_once` 或 `new`）。它不接受任何时间选择参数。
- `schedule_list` 返回一页 `{ items, shown, total, limit, offset }`，包含活动、暂停与已结束的任务，而不是活动提醒的数组。
- `schedule_view` 按 id 读取一个任务。
- 带 `action: "update"` 的 `schedule_edit` 取代 `schedule_update`，并且还能改变 `rrule` 与 `target`，或暂停与恢复任务；`action: "delete"` 取代 `schedule_delete`。
- 每个工具都按 id 读取、改变和删除宿主的任意任务，而不只是调用方 Session 的任务。
- 被委派的子 agent 发起的调用返回 `subagent_session`，消息为 `A delegated subagent cannot use scheduled tasks.`

已有提醒保留其时间规则与投递方式。已录制的 Session 保留较早的调用与结果，Web transcript 仍会渲染它们。

受影响的对象：

- 让模型调用 `schedule_update`、`schedule_delete` 或某个时间选择参数的提示词、skill 与脚本；
- 依赖“每个 Session 只看到自己的提醒”的部署；
- 从 `@deepseek-ai/dsh-schedule` 根入口导入 `scheduleView`，或从根入口或 `/client` 入口导入 `ScheduleView`、`ScheduleState`、`ScheduleDeliveryMode`、`ScheduleCreateValue`、`ScheduleListValue`、`ScheduleDeleteRequest`、`ScheduleDeleteValue`、`ScheduleTimingChange`、`ScheduleUpdateContent`、`ScheduleUpdateMiss`、`ScheduleUpdateRequest`、`ScheduleUpdateResult` 或 `ScheduleUpdateValue` 的 TypeScript 代码。

#### 迁移

1. 在提示词、skill 与脚本中，把 `schedule_update` 与 `schedule_delete` 替换为 `schedule_edit`，把每个时间选择参数替换为 RRULE，并在创建时提供必填的 `target`。例如，`daily: { time: "09:00:00", time_zone: "Asia/Shanghai" }` 变为 `rrule: "DTSTART;TZID=Asia/Shanghai:20261013T090000\nRRULE:FREQ=DAILY"`；使用 `target: "this_session"` 将投递保留在调用方 Session。
2. 如果某个 preset 的 agent 不应管理其他 Session 的任务，从该 preset 中移除 `@deepseek-ai/dsh-tool-schedule` 这一行。
3. 在 TypeScript 代码中，写入使用 `ScheduleCreateRequest`、`ScheduleTiming`、`SchedulePatch` 和 `ScheduleEditRequest`，读取与编辑结果使用 `ScheduleViewResult`、`ScheduleListResult` 和 `ScheduleEditResult`。调用 `ScheduleService.view`、分页的 `list` 和 `edit`，替换 `scheduleView`、`update` 和 `delete`。根入口与 `/client` 仍导出 `ScheduleDeleteResult`、`ScheduleDeleteChange` 和 `ScheduleDeleteInactiveResult`，但不再导出上述旧请求／结果值类型。[Schedule 服务 README](../../packages/schedule/schedule/README.md) 描述了这些 API。
4. 自定义组合须先提供 `tools` 和 `systemPrompt`，再挂载此消费者；注册还会等待 `schedule`。`tool:schedule` 区段提供共用授权指令。使用 `complete: true` 的提示词覆盖时，须自行保留该指令。
5. 在每个改动过的 preset 下打开一个 Session，确认其工具列表显示这四个工具名。委派一个任务，确认子 agent 调用 Schedule 工具时返回 `subagent_session`；子 agent 的工具列表包含这四个工具名，详见[通过 preset 配置子 Agent 组装](#upgrade-v0-2-1-alpha-1-subagent-preset-composition)。

<a id="upgrade-v0-2-2-alpha-2-schedule-remote-host-tasks"></a>

### Schedule 使用统一的宿主管理 API

> **摘要：** Schedule 客户端改用统一的宿主管理 API 和带类型时间记录；已有宿主任务保留现有领域和布局。

#### 变更

Schedule 管理按 id 寻址宿主全部任务。原生与 Remote API 共用一个服务；移除先前按 Session 绑定的 `delete` 和 `update` 方法。原生创建接收带类型的 `timing`，目录结果通过 `kind` 区分 After、At、Every、Daily、Weekly、Cron 和 RRULE。

现有 `schedule` 领域写入版本 2，读取版本 1 时不进行启动写入，保留路由、封套和布局。SQLite 物理 schema 保持版本 1。升级前备份存储：首次成功的 v2 写入将单元标记为 v2，v1 程序会拒绝打开。降级需要恢复该备份。编辑和投递保存当前行，无需独立迁移命令。插件 README 拥有[存储 schema、升级时机与成本](../../packages/schedule/schedule/README.md#storage-format)。

#### 迁移

1. 原生调用方使用 `create({ title, prompt, timing, target? }, actorSessionId?, signal?)` 和 `edit(request, actorSessionId?, signal?)`。Remote 调用方使用带 `request` 参数的 `schedule/create` 和 `schedule/edit`。Cron 选择器包装为 `{ kind: "cron", cron: { expression, time_zone } }`，RRULE 包装为 `{ kind: "rrule", rrule }`。模型工具参数继续暴露 RRULE。
2. 将按 Session 绑定的删除替换为 `edit({ id, action: "delete" })`；更新替换为 `edit({ id, action: "update", patch, expectedUpdatedAt? })`。时间编辑使用 `patch.timing`。提供读取的版本，或以 `null` 比较缺失版本；遇到 `schedule_conflict` 时重新读取。
3. `list({ active?, limit?, offset? })` 返回宿主范围的 `{ items, shown, total, limit, offset }`。`catalog()` 返回全部任务；`view({ id })`、`history({ id, limit, before? })` 和 `run({ id })` 无需所有者 Session。从 `target` 读取可复用目的地，从 `targetSessionId` 读取每条回执目的地。
4. 使用包根入口或 `/client` 导出的无前缀类型，包括 `ScheduleRecord`、`ScheduleTiming` 和 `ScheduleCatalogEntry`。读取时间字段前先按 `kind` 收窄。用 `paused` 和 `ended` 替代 `inactive`，并允许创建/变更时间戳缺失。根入口助手 `scheduleView`、`decodeScheduleChange`、`foldScheduleEvents` 和 `SCHEDULE_CHANGE_VERSION` 已移除；历史事件类型仍是冻结的数据声明。[工具升级指南](#upgrade-v0-2-2-alpha-2-schedule-agent-tools)列出已移除类型及其替代方式。
5. 确认自动化任务显示已有 Cron 和日历任务，且元数据编辑保留其时间规则与历史。历史 Session 日志提醒仍需显式重建；它们不属于本次宿主任务变更。

<a id="upgrade-v0-2-2-alpha-2-sdk-run-commands"></a>

### SDK run 接受原生命令

> **摘要：** SDK run 识别原生命令，并在本次输入完成后返回 RunResult。

#### 变更

Python 和 TypeScript 的 `run()` 通过原有入口接受字符串和内容块数组，始终返回 `RunResult`。受支持原生命令按定义身份和实际注册名识别。中英文别名跟随重命名的定义；无关的同名替代命令仍作为普通输入。见[支持的命令规则](../../packages/sdk/server/README.md#command-input)。

`final_response` / `finalResponse` 包含最终助手文本；活动未输出助手文本时为空字符串。仅改变状态的命令返回原生 handler 的结果文本。`finish_reason` / `finishReason` 表示结束结果。每份结果都保留 Session id、根会话事件和会话树通知。仅改变状态的命令无需等待模型 turn；`/plan <task>` 等待其提交的活动，包括原生审阅及获批后的后续执行。目标创建和恢复跨越自动轮次等待，直到目标停止及最后的活动结束。底层严格命令调用仍在原生 handler 完成后返回 `CommandExecution`。

内容块数组不再绕过原生命令路由。已识别命令要求一个文本块及可选的编码位图；原生 handler 执行图片准入。`/plan off` 带图片会失败且不改变计划状态。空数组和纯空白输入在创建 Session 前拒绝；纯图片输入仍然接受。严格端点拒绝命令身份时保留已经初始化的 Session，不执行 handler 或提交提示词。

#### 迁移

1. 普通提示词和命令均继续使用 `result.final_response` / `result.finalResponse`。通过 `finish_reason` / `finishReason` 检查失败；命令 id 和原生结果保留在 `command/run` 与 `command/done` 事件中。保存结果的 Session id，以便继续或恢复会话。
2. 计划审阅期间保持用户问题回调可用。状态变更命令的失败体现在 `RunResult` 中；路由、协议数据格式和传输失败仍抛出或拒绝。超时或观察回调失败不会回滚运行时工作。
3. 需要按原文排队输入时，使用 Python `client.session_prompt(session_id, blocks)` 或 TypeScript `client.prompt(sessionId, blocks)`，并管理后续活动。运行时技能识别仍然适用。
4. 自定义 `session/query` 客户端发送 `{ sessionId, contentBlocks }`。命令响应确认原生 handler 完成；对应的 `session.query.completed` 通知携带本次输入的最终结果。保持通知顺序，并在发送前订阅。
5. 调用 `run()` 前过滤空输入。图片使用支持图片的模型及原有 `run([text_block, image_block])` 形式。Python 对格式错误的原生命令响应抛出 `SdkProtocolError`，保留校验原因；调用者自行选择的通用响应模型保留原有校验行为。

<a id="upgrade-v0-2-2-alpha-2-session-header-menu"></a>

### 会话头部菜单与导出弹窗

> **摘要：** 自定义 Web 组合必须为会话操作提供右键菜单服务，导出弹窗在切换 Session 后仍保持显示。

#### 变更

`@deepseek-ai/dsh-session-log-export` 的浏览器半包需要 `contextMenus` 提供复制、下载和反馈操作。没有右键菜单提供者的自定义 Web 组合必须补充，否则这些客户端操作无法激活。默认 Web 组合已包含提供者。头部更多按钮由 `ui-conversation` 持有，因此移除导出插件不会移除其他已注册的头部操作，例如在应用中打开。没有注册任何头部菜单提供者时，按钮隐藏。

下载弹窗挂载于根级 `shell.overlay`，不再位于 Session Header。弹窗标明正在导出的 Session，切换 Session 后仍然显示。多个下载可以并行进行，但弹窗按发起顺序一次展示一个；关闭当前弹窗会展示下一个，不取消其下载。Host 导出路由及 `/export` 命令不变。

#### 迁移

1. 自定义 Web 组合缺少提供者时，添加 `@deepseek-ai/dsh-client-ui-context-menu` 并提供菜单包要求的服务。参见[右键菜单组合](../../packages/client/ui-context-menu/README.md#use-this-package)。保留 `ui-conversation` 以提供会话头部，以及 shell 的根级 overlay 以展示下载反馈。默认 Web profile 无需修改配置。
2. 使用 `SessionLogDownloadDialogProps` 的自定义客户端代码需改用根级 overlay runtime props，不再使用 Session Header props，并移除 `request` 注入。`SessionLogDownloadEntry` 包含 `order` 值；弹窗从 `bySession` 读取 Session 身份与顺序。
3. 重启 profile，确认头部更多菜单包含已注册的操作，禁用导出插件后仍可在应用中打开，并确认两个 Session 的下载弹窗按发起顺序显示，切换 Session 后仍然保留。

<a id="upgrade-v0-2-2-alpha-2-subagent-explicit-reasoning"></a>

### subagent 推理强度覆盖要求显式路由

> **摘要：** subagent 推理强度覆盖要求显式指定提供方和模型，显式路由省略强度时使用模型默认值。

#### 变更

启用模型选择的委派工具要求同一次调用同时提供 `provider` 和 `model`，否则拒绝 `reasoning_effort`。此前，仅指定强度的调用可以使用配置或继承的路由。拒绝发生在创建子级之前。

显式提供提供方／模型组合但省略 `reasoning_effort` 时，使用所选模型的默认强度，即使该组合与父级或配置的子级路由相同。此前，路由不变时可能保留配置或父级强度。省略全部三个工具字段时，仍保留配置的子级默认值与现有回退行为。

#### 迁移

1. 更新仅发送 `reasoning_effort` 的提示、skill 和工具调用生成方：补齐已授权的 `provider` 和 `model`，或省略全部三个字段以使用默认子级选择。通过 `list_subagent_models` 查询已授权路由与支持的强度 ID。
2. 选择路由时若要保留某个强度，显式传入 `reasoning_effort`。
3. 确认仅指定强度的调用返回缺少路由的错误，且没有启动子级。对于完整路由，检查子级日志中的 `request/header` 配置：省略强度时应采用该模型的默认值，而不是父级选择的强度。

<a id="upgrade-v0-2-2-alpha-2-web-search-credential-modes"></a>

### DeepSeek 网页搜索与获取跟随 DeepSeek 模型路由

> **摘要：** DeepSeek 网页搜索与获取从 DeepSeek 模型路由取得端点；共享的 baseURL、apiKeyEnv 与 apiKey 字段已移除，改用按能力区分的字段。

#### 变更

过去，DeepSeek Search API 与 Fetch API（`web-deepseek-api`）把凭据发往同一个共享的 `baseURL`（默认 `https://api.deepseek.com/v1/tools`）：会话最近一次模型请求使用 `deepseek-account` 路由且用户已登录时发送账号令牌，否则发送 `apiKeyEnv`（默认 `DEEPSEEK_API_KEY`）下的密钥或字面 `apiKey`。现在每个能力沿用相同的路由规则，但端点取自路由：在 `deepseek-account` 上把账号令牌发往账号路由的 origin 加 `/v1/tools`；其他情况（包括未登录的账号会话）把 `deepseek-official` 路由 `apiKeyEnv` 下的密钥发往该路由的 origin 加 `/v1/tools`，因此 `DEEPSEEK_BASE_URL` 现在也会改变 Search 与 Fetch 的端点。没有 `deepseek-official` 路由时，把 `DEEPSEEK_API_KEY` 发往 `https://api.deepseek.com/v1/tools`；已挂载的路由设置无法解析时，操作直接失败。`baseURL`、`apiKeyEnv` 与 `apiKey` 字段已移除；已保存的值可以正常加载，但会被忽略。只要设置 `searchBaseURL` 或 `searchApiKeyEnv` 中的任一项（Fetch 为 `fetchBaseURL` 或 `fetchApiKeyEnv`），就会把该能力固定到其自己的端点（默认 `https://api.deepseek.com/v1/tools`）和密钥（默认 `DEEPSEEK_API_KEY`），且从不发送账号令牌。这些字段只能在 YAML 中设置。没有设置这些 YAML 字段、没有设置 `DEEPSEEK_BASE_URL`、也没有自定义模型基础地址的用户不受影响。

#### 迁移

1. 在 `web-deepseek-api` 条目上设置过 `baseURL`、`apiKeyEnv` 或字面 `apiKey` 的用户：对 Search 与 Fetch 分别比较原端点和密钥与路由现在发送的值，即 DeepSeek 模型提供方基础地址的 origin 加 `/v1/tools`，以及该提供方的 `apiKeyEnv`。两者都一致时，删除旧字段。否则把成对字段 `searchBaseURL` 与 `searchApiKeyEnv`（Fetch 为 `fetchBaseURL` 与 `fetchApiKeyEnv`）设为原端点和原密钥引用；即使其中一个原值与路由的值相同，也要两个字段都设置：成对字段中未设置的一项回退到 `https://api.deepseek.com/v1/tools` 或 `DEEPSEEK_API_KEY`，不会继承路由的值。设置过字面 `apiKey` 时，把该值以某个引用存入凭据存储或启动环境，并使用该引用。单独配置的能力从不发送账号令牌。确认：`dsh` 正常启动，且搜索和抓取都到达预期端点，没有凭据错误。
2. 设置了 `DEEPSEEK_BASE_URL` 或为 DeepSeek 模型提供方设置了自定义基础地址、且该主机不提供 `/v1/tools` 的用户：把同一对字段设为 `https://api.deepseek.com/v1/tools` 和该端点接受的密钥引用。确认：搜索返回结果。

<a id="upgrade-v0-2-2-alpha-2-web-search-default-provider"></a>

### Search 默认使用 DeepSeek Search API；Exa 与 Perplexity 已移除

> **摘要：** 交付的 Search 默认值从旧版 Messages 搜索改为 DeepSeek Search API，可选的 Exa 与 Perplexity 搜索包已移除。

#### 变更

过去，共享的基础组合把 `web.searchProvider` 设为 `deepseek-official`：每次搜索都是发往 `web-search-deepseek` 端点的一次辅助 Messages 请求，以 `Perform a web search for the query: <query>` 调用带服务端 `web_search` 工具的 `deepseek-v4-flash`，按模型 token 计费。现在它设为 `deepseek-search-api`：每次搜索是一次直接发往 DeepSeek Search API 的请求，不调用模型，可能产生 Search API 费用而非模型 token 费用。该请求发送 `query`、`count`、`need_content: false`，并且除非 `web-deepseek-api.sendOriginalQuestion` 为 `false`，还会把用户最近一条提示截取前 128 个字符作为 `ori_question` 发送。其凭据和端点跟随 [DeepSeek 模型路由](#upgrade-v0-2-2-alpha-2-web-search-credential-modes)。自行设置了 `web.searchProvider` 的组合不受影响，Fetch 仍默认为 `http`。

可选包 `@deepseek-ai/dsh-web-search-exa`（提供方 `exa`）与 `@deepseek-ai/dsh-web-search-perplexity`（提供方 `perplexity`）已移除。指名任一包的条目不再能加载，`searchProvider: exa` 或 `searchProvider: perplexity` 也不再对应任何提供方。

#### 迁移

1. 要继续使用旧版 Messages 搜索，在 `@deepseek-ai/dsh-web` 条目的 `config` 中设置 `searchProvider: deepseek-official`，或在「网页搜索与获取」设置页的「网页搜索提供方」菜单中选择 DeepSeek（旧版）。确认：该菜单显示 DeepSeek（旧版），且每次搜索都会向会话日志追加一个 `web/deepseek-search-llm-request` 事件。
2. 挂载过 Exa 或 Perplexity 的部署：从 `cordis.yml` 或 profile 补丁中删除 `@deepseek-ai/dsh-web-search-exa` 或 `@deepseek-ai/dsh-web-search-perplexity` 条目；若 `EXA_API_KEY` 或 `PERPLEXITY_API_KEY` 不再被其他地方使用，一并移除；再把 `searchProvider` 设为 `deepseek-search-api` 或 `deepseek-official`，或删除该字段以采用默认值。确认：`dsh` 启动时没有这两个包的加载错误，「网页搜索提供方」菜单显示所选提供方，且搜索返回结果。


## v0.2.1-rc.4

<a id="upgrade-v0-2-1-rc-4-model-listing-refresh"></a>

### 模型列表自动刷新

> **摘要：** DeepSeek 模型列表首次使用后自动刷新，自定义列表缓存的持有者必须提供实时配置与变化通知。

#### 变更

DeepSeek 账号与 API key 路由首次使用模型列表后会自动刷新，空闲时也会刷新。`modelsMaxAgeMs` 保留十分钟默认值，现在会安排后台请求，无需等待下一次访问。刷新失败时保留上次成功加载的列表及其角标。刷新成功时替换角标元数据，省略或 `null` 也会生效，并通知已打开的 Web 选择器。

`ModelListingCache` 的消费方必须提供 `settings` 与 `changed` 回调。其 `dispose()` 现在返回一个 promise，等待进行中的加载与自动凭据查询结束后才完成。`ListedCatalog` 还要求提供 `badges` 映射，`ModelSelectInjected` 要求提供 `resolveText` 回调。

#### 迁移

1. 保留现有 `modelsMaxAgeMs` 值即可按相同间隔自动刷新。只有需要每次访问都刷新、且不运行自动定时器时，才使用 `0`。
2. 自定义 `ModelListingCache` 持有者必须提供 `settings: () => ListingSettings | undefined` 以读取最新路由配置，并通过 `changed: () => void` 通知目录消费方。路由停止跟随列表时，`settings` 返回 `undefined`。
3. 在持有该缓存的插件清理函数中返回或等待 `cache.dispose()`。
4. 构造 `ListedCatalog` 的代码在没有角标时必须提供 `badges: new Map()`，否则提供模型 id 到 `LlmModelBadge` 的映射。优先使用 `resolveListedCatalog` 从已解码的列表条目构造该结果。
5. 构造 `ModelSelectInjected` 的代码必须通过所属的 locale 服务提供 `resolveText: text => ctx.locale.resolveText(text)`。明确使用英语渲染的测试替身可以使用 `text => typeof text === 'string' ? text : text.en`。
6. 下一次刷新后，确认已打开的模型选择器无需重新加载页面就显示当前角标。移除角标字段或将其设为 `null` 即可清除角标。

<a id="upgrade-v0-2-1-rc-4-reasoning-body-props"></a>

### 推理 Body Slot 的文本字段

> **摘要：** 推理 Body Slot 的 text 提供显示文本，rawText 保留原始输出。

#### 变更

`conversation.chat.reasoning.body` 扩展通过新增的 `rawText` 字段接收模型输出。现有的 `text` 字段提供 Chat 处理后的显示文本，替代原始输出。`running` 保持不变。这会影响自定义推理渲染器和翻译包装组件。

`conversation.chat.reasoning.content` Factory 仍接收 `text`、`running` 和可选的 `labels`。它渲染调用方选定的 Markdown。[Chat README](../../packages/client/ui-chat/README.md#grouped-rendering) 介绍了该 Slot。

#### 迁移

1. 在普通渲染、翻译请求和未翻译视图中继续读取 `text`。需要完整模型输出的扩展改为读取 `rawText`。
2. 向 Content Factory 传入选定的 `text` 或其译文，不要重复执行 Chat 的显示处理。
3. 重新构建扩展，使用每种支持的模型格式验证流式与完成后的渲染、翻译和未翻译视图。

<a id="upgrade-v0-2-1-rc-4-sandbox-unsupported-policy-error"></a>

### 移除 SandboxUnsupportedPolicyError 导入

> **摘要：** sandbox 包移除 SandboxUnsupportedPolicyError；Windows 进程忽略额外可写根目录。

#### 变更

`@deepseek-ai/dsh-sandbox` 不再导出 `SandboxUnsupportedPolicyError`。Windows 子进程隔离忽略额外可写目录，不再以 `SANDBOX_UNSUPPORTED_POLICY` 拒绝执行。Harness 的 `write` 与 `edit` 工具仍执行这些目录的授权；Windows 进程在 `workspace-write` 下保留工作区与私有临时目录访问权限。

#### 迁移

1. 移除针对 `SandboxUnsupportedPolicyError` 或 `SANDBOX_UNSUPPORTED_POLICY` 的导入与错误处理。
2. 在 Windows 上使用 Harness 文件工具写入额外目录。不要假定进程启动成功就意味着这些目录已获授权。
3. 重新构建消费方，验证工作区命令可以运行，额外目录仍仅能通过文件工具访问。


## v0.2.1-rc.3

<a id="upgrade-v0-2-1-rc-3-attachment-read-access"></a>

### 图片读取请求需携带完整附件引用

> **摘要：** 图片读取请求必须携带完整附件引用，并且不再检查 Session 关联。

#### 变更

在 0.2.1-rc.3 中，`session/attachment` 接收 `{ sessionId, attachmentId }`，并在请求中的 Session 历史里查找完整图片引用。现在，请求必须使用 `{ sessionId, attachment: ref }`，其中 `ref` 是包含 `attachmentId`、`mediaType`、`bytes`、`width` 和 `height` 的 `ImageAttachmentRef`。Client 的 `session.readAttachment()` 也改为接收完整引用，不再只接收 ID。

Host 把该引用交给已有的 `AttachmentStore.readImage(ref)`，将 ID、实际格式、字节数、宽度和高度与存储对象校验。响应仍为 `{ attachment, data }`，`data` 包含 base64 字节。响应保留传入引用，包括可选的 `name` 和 `originalDimensions`；这两个字段是调用方提交的显示信息，不根据文件校验。对象缺失、损坏或与引用不符时会明确失败。

连接身份认证和 Gateway 权限检查仍然适用。任何有权为请求中的 `sessionId` 调用该接口的身份，都可以读取同一存储中的图片，包括仅被其他 Session 引用或未被任何 Session 引用的图片。处理函数不检查图片关联或 Session 是否存在，授权通过后不再因 Session 不存在而返回 `session/not-found`。

#### 迁移

1. 把 wire 调用从 `{ sessionId, attachmentId: ref.attachmentId }` 改为 `{ sessionId, attachment: ref }`，使用消息图片块中的完整引用。把 Client 调用从 `session.readAttachment(ref.attachmentId)` 改为 `session.readAttachment(ref)`。
2. 把返回的 `name` 和 `originalDimensions` 视为调用方的显示信息。只有 ID、媒体类型、字节数、宽度和高度会与存储对象校验。
3. 如果部署依赖 Session 关联来隔离图片，请在升级前改用独立 Host 实例及各自的 `DSH_HOME` 目录。随附组合不会在一个 Host 内按 Session 选择独立存储。Gateway 权限约束接口调用，不约束图片的 Session 关联。
4. 确认获准调用的请求可以凭完整引用读取其 Session 中没有记录的图片，即使该 Session 不存在也可以读取。Gateway 拒绝的请求、缺失图片和固有元数据不符的引用必须失败。已有 Session 日志和存储图片无需迁移。

<a id="upgrade-v0-2-1-rc-3-computer-use-helper-permissions"></a>

### 给 Computer Use helper 授权

> **摘要：** Computer Use 需要给自己的 helper 应用授权，启动 DSH 的终端授权不再适用。

#### 变更

macOS Computer Use 通过 LaunchServices 以 `DSH Computer Use.app` 运行。终端或 Desktop 启动器的辅助功能和屏幕录制授权不赋予 helper 权限。源码准备会构建并签名应用；安装版需要预构建的应用及 `current.json` 记录。自定义 `helperPath` 指向裸原生二进制的启动方式不再受支持。

#### 迁移

1. 升级 Computer Use 包后重启 DSH。在 Computer Use 插件页按 macOS 提示，给 `DSH Computer Use.app` 授予辅助功能和屏幕录制权限。
2. 删除过时的 `helperPath` 覆盖配置或 `DSH_CUA_HELPER` 值，使用自动准备。使用自定义构建时，将其指向完整应用包内的 `DSH Computer Use.app/Contents/MacOS/dsh-cua-native` 可执行文件。
3. 恢复原生应用任务前，确认权限页显示 `DSH Computer Use.app`，且两项权限均已允许。具体目标应用仍需另行许可。
4. 若终端或 Desktop 启动器的这两项权限只用于 Computer Use，可在系统设置中撤销这些旧授权。给 helper 授权不会撤销其他应用已有的权限；模型运行的程序仍遵循启动器的系统权限和 DSH 沙箱策略。

源码构建使用临时签名，代码变化后可能需要重新授权。正式发布需要保持稳定的 Developer ID 签名身份，并完成分发公证。参见原生构建说明。

<a id="upgrade-v0-2-1-rc-3-cua-bundle-id-consent"></a>

### macOS Computer Use 应用身份

> **摘要：** macOS Computer Use 授权改用 Bundle ID，旧应用身份需要重新授权。

#### 变更

应用授权使用原生应用提供的、区分大小写的 Bundle ID。不同路径的版本和副本共用许可与撤销决定，不受签名状态影响。缺少 Bundle ID 的应用使用规范化可执行路径，也可以“始终允许”。在该路径重启或替换可执行文件会沿用许可，移动文件则需重新授权。运行中的有效 Bundle ID 不依赖可执行路径。授权记录可以省略 executablePath，权限页此时显示名称，不显示路径提示或图标。已有记录仍可读取，要求该字段的旧版本无法读取缺少路径的新记录。profile 存储位置和对话范围保持不变。

受影响的是保存过路径和签名授权的 macOS 用户，包括通过旧 `allowedApps` 配置导入授权的用户。这些授权不匹配新身份。旧记录仍可查看和撤销，但不会自动授权其他安装副本。新旧条目可能显示相同名称和路径，权限页没有区分它们。其他程序声明已批准的 Bundle ID，或替换路径授权对应的可执行文件时，也会继承许可，这项规则不验证发布者身份。

#### 迁移

1. 重新选择应用前，在 Computer Use 应用管理中撤销该应用的所有“始终允许”条目。如果升级后已经批准过，也移除该应用的全部条目，无须判断哪条是旧记录。
2. 在“不允许访问的应用”中，对该应用点击“允许再次询问”，避免先前的拒绝或撤销阻止下次提示。重新选择应用并批准所需范围。“始终允许”覆盖当前 profile 中相同 Bundle ID 的所有版本和副本。
3. 选择具有相同 Bundle ID 的另一个已安装副本，确认在许可范围内不再询问。需要停止所有副本的访问时，撤销共用许可。使用不同 Bundle ID 的版本仍需分别批准。

<a id="upgrade-v0-2-1-rc-3-generated-worktree-names"></a>

### 更新依赖自动生成 worktree 名称的使用方

> **摘要：** 自动生成的 worktree 名称将 worktree- 前缀和完整 UUID 后缀改为 dsh- 前缀与基于 Session 的名称。

#### 变更

在 v0.2.1-rc.3 中，调用 `create_worktree` 或 `ctx.worktrees.create` 时省略 `name`，默认生成 `worktree-<UUID>`。下一版本默认生成 `dsh-<Session id 中 UUID 的前八位十六进制数>-<四位随机十六进制数>`，例如 `dsh-6b1f02c4-9a3e`。Session id 不含 UUID 时，生成 `dsh-<八位随机十六进制数>`。

依赖 `worktree-` 前缀或完整 UUID 后缀的脚本和忽略规则需要更新。显式名称、配置的检出父目录以及已有的检出目录和分支保持不变。`namePrefix` 配置项仍然可用，但只控制前缀，不控制后缀格式。

#### 迁移

1. 更新识别自动生成名称的脚本和忽略规则。优先使用返回的 `path` 与 `branch` 字段，不要按旧模式重新拼接；[worktree 服务参考](../../packages/delta/worktree/README.md)说明了这些字段。
2. 如需保留旧前缀，在现有的 `@deepseek-ai/dsh-experimental-worktree` 配置行中将 `config.namePrefix` 设为 `worktree-`。这不会恢复完整 UUID 后缀；集成要求特定完整名称时，请显式传入 `name`。
3. 创建一个省略 `name` 的 worktree，检查返回的 `branch` 与 `path`，确认更新后的自动化能识别它。已有 worktree 无需改名或迁移数据。

<a id="upgrade-v0-2-1-rc-3-inbox-only-agent-wait"></a>

### Agent 等待需要收件箱输入

> **摘要：** 任务板变更不再结束 wait_agent 调用；需要继续工作时发送消息。

#### 变更

`wait_agent` 仅等待调用 Agent 的下一步收件箱。任务创建、分配、完成和其他任务更新不再结束正在进行的等待，也不添加收件箱消息或启动空闲 Agent。排队的下一轮输入和其他 Agent 的状态变化同样不会结束等待。

已有下一步输入时立即返回；新消息、完成通知和用户引导会结束等待，但不消费输入。超时和取消行为保持不变。

#### 迁移

1. 修改任务后，需要任务所有者或其他成员处理更新时使用 `send_message`。不要依赖任务修改来结束 `wait_agent`。
2. 行动前读取当前任务状态；任务更新不是消息，也不是开始新轮次的指令。
3. 验证任务更新不会结束空收件箱上的等待，然后发送消息，确认等待返回 `timedOut: false`。

<a id="upgrade-v0-2-1-rc-3-independent-session-forks"></a>

### 普通 fork 是独立 Session

> **摘要：** 普通 Session fork 停止记录来源关系，也不再显示为子代理。

#### 变更

普通 fork 复制选定历史并独立继续运行。它们省略 `SessionHeader.parentSession` 及客户端的 `parentSessionId`，不写入替代来源字段。子代理（包括使用 fork backend 的子代理）保留直接创建者。已有日志保留记录中的元数据。

SDK 的 `subagent.started` 排除普通 fork，包括携带父 ID 的历史会话。ACP 列表和恢复允许普通 fork；通过 cwd 和 preset 检查的普通 fork 也可由 headless 沿用。客户端列表不再将它们缩进，也不再把新发现的 fork 插到来源之前；已保存的手动位置保持不变。基于来源的追踪查询、父关系筛选、遥测和远端日志无法还原新普通 fork 的来源。工作区绑定、可选标题递增、继承历史和 seed 边界仍然可用。

Session 格式保持 V4。旧 V4 reader 可能将包含继承投递确认的无父关系 fork 作为损坏日志拒绝，报错为 `current-generation delivery marker names the wrong Session`。已测试的 reader 在授予句柄或截断文件之前拒绝，不提供专门的升级诊断。参见兼容性决策。

#### 迁移

1. 在恢复新建 fork 之前，升级共享 Session 目录的全部 reader 和 writer。不要编辑旧 header 或删除投递记录来绕过旧 reader 的拒绝。
2. 将消费方中把任意 `parentSession` 视为子代理的检查替换为 `origin === 'subagent'`。继续运行仍要求来自 Session 自身事件区间的有效 descriptor；继承的 descriptor 不建立其身份。
3. 移除依赖持久化来源追踪的普通 fork 工作流。工作区选择等依赖来源的动作保留在 fork 操作期间。
4. 确认普通 fork 不含父字段、携带继承投递记录也能在重启后恢复，且不产生 `subagent.started`；确认真正子代理保留创建者及通知。

<a id="upgrade-v0-2-1-rc-3-ptc-caller-cancellation"></a>

### PTC 调用方取消使用标准工具错误码

> **摘要：** 调用方取消的 run_code 结果使用 ABORTED，取代 CODE_RUN_FAILED。

#### 变更

运行中的 `run_code` 被调用方取消且运行时报告 `abort` 时，其 `tool/result` 错误从 `CodeRunFailedError` / `CODE_RUN_FAILED` 变为 `AbortError` / `ABORTED`。结果内容为 `Error: tool call aborted`，取代运行时诊断、捕获输出和沙箱摘要。按这些结果分类的 SDK 客户端和 Session 消费方受到影响。

Agent 继续在 `turn/end` 中记录具体取消原因，包括 hook 的 `reason`。超时、清理失败等运行时失败，以及没有调用方取消的运行时内部取消，保留 `CODE_RUN_FAILED`。取消仍等待清理完成；它不会回滚已完成的工具操作，保留的运行时变量可能被清空。

#### 迁移

1. 在新 `tool/result` 事件的消费方中，通过 `data.error.code === 'ABORTED'` 识别调用方取消。当对应 `turn/end` 事件的 `data.reason.kind === 'aborted'` 时，从 `data.reason.reason` 读取 Agent 取消原因。
2. 读取历史 PTC 取消结果时，继续支持 `CODE_RUN_FAILED`。已有 Session 日志不会被重写。
3. 取消运行中的 `run_code`，确认其结果错误码为 `ABORTED`，随后的 `turn/end` 事件包含原始 Agent 取消原因。确认普通运行时失败仍报告 `CODE_RUN_FAILED`。

<a id="upgrade-v0-2-1-rc-3-session-follow-activation"></a>

### 跟随 Session 时显式请求激活

> **摘要：** Session follow 调用方必须显式请求后台 Agent 激活。

#### 变更

`session.follow` 在省略 `activate` 时不再自动恢复冷普通 Agent。它只读取开场快照并跟随后续事件，不进行激活。这会影响通过打开历史流使 Agent 可用的集成。随产品提供的 Web Client 显式发送 `activate: true`，保留原有打开行为。

设置 `activate: true` 时，激活在开场快照计算完成后、交付之前开始；该快照不确认 Agent 已就绪。子会话仍不走普通 Agent 激活。

#### 迁移

1. 为需要恢复冷普通 Agent 的 `session.follow` 请求添加 `activate: true`，保留原有 `address` 和历史窗口字段。
2. 被动查看器可以省略 `activate` 或设为 `false`。
3. 确认启用激活的流仍返回开场快照，再单独检查 Agent 是否可用。不要把收到快照当作激活完成。

历史与状态观察行为见 [Session Controller 参考](../../packages/api/session-controller/README.md)。

<a id="upgrade-v0-2-1-rc-3-subagent-runtime-ownership"></a>

### Subagent 运行时归属

> **摘要：** Agent 工厂归属参数和注册表树查询已删除；subagent Activation 拥有运行时树成员关系。

#### 变更

`@deepseek-ai/dsh-agent` 删除 create/resume 的运行时归属参数（`parentAgent` 或 `ownerAgent`）、`AgentRegistry.isOwnedBy()`、`AgentRegistry.roots()` 以及 `enter()` 的 owner 参数。直接通过工厂创建 Agent 不再将其加入托管 subagent 树。自定义工厂不再实现运行时树归属。

subagent 服务通过 `rootOf(agent)` 从已有 Activation 解析运行时成员关系。Session 格式和 Cordis 上下文对句柄的所有权不变。

#### 迁移

1. 通过 `ctx.subagents.startActivation()` 和已注册提供方创建委派工作。删除直接调用 `ctx.agents.create()` 与 `resume()` 时的归属参数；这些操作创建独立的运行时实例。
2. 通过 `ctx.agents.get(id)` 与 `list()` 查询存活实例。筛选普通存活 Agent 时，用 `agent.session.header.origin !== 'subagent'` 过滤 `list()`；历史普通 fork 仍可能包含 `parentSession`。
3. 通过 `ctx.subagents.rootOf(agent)` 查询存活树根，并比较 Agent 对象，而非仅比较 id。普通存活 Agent 返回自身；非托管的委派实例或失效实例抛出代码为 `UNAUTHORIZED` 的 `SubagentError`。直接创建者读取 `session.header.parentSession`；遍历离线创建祖先时使用持久化 subagent 目录。
4. 更新自定义工厂，在 setup 后调用 `ctx.agents.enter(agent)`。保留调用方上下文释放、初始化回滚和确切实例注册检查。运行时树成员关系在托管 activation 发布后可用；`agent/created` 早于该时点。验证失效实例不能复用已释放实例的归属。

<a id="upgrade-v0-2-1-rc-3-team-mode-menu"></a>

### 从会话菜单选择 Team 模式

> **摘要：** Team 模式斜杠命令已移除，请使用根会话菜单。

#### 变更

`/team on` 和 `/team off` 不再注册。根会话的**使用智能体团队**开关直接调用 `remote.agentTeams.setEnabled`。保存的选择、任务保留以及仅允许根会话修改的授权规则不变。

#### 迁移

1. 在根会话的模型与推理等级菜单中打开或关闭**使用智能体团队**。
2. 执行该命令的插件改为调用 `ctx.agentTeams.setEnabled(rootAgent, enabled)`；浏览器客户端调用 `remote.agentTeams.setEnabled(rootSessionId, enabled)`。
3. 重新加载 Session，确认开关反映已保存的选择。

<a id="upgrade-v0-2-1-rc-3-team-projection"></a>

### Team 投影保留任务与模式

> **摘要：** Team 投影停止恢复历史队友与邮箱状态，同时保留任务和保存的模式。

#### 变更

`agentTeam` 投影不再从历史 `team/member` 和 `team/message/*` 事件恢复 `members`、`messages` 或 `delivered`。投影忽略这些载荷，因此历史名册或邮箱校验失败不再阻止任务读写。不恢复历史队友，也不投递排队邮件。

任务修订、任务所有者、已删除任务记录和保存的 Team 模式仍受支持。普通子代理发现与通信保持不变。Session 格式和已提交日志文件不变；投影检查点版本 7 从日志重建旧缓存状态。

#### 迁移

1. 无需转换数据或修改配置。正常打开 Session 即可重建不兼容的投影检查点。
2. 使用 `list_agents` 和 `send_message` 与当前队友协作。需要归档信息时，从原始 Session 日志读取历史名册或邮箱事件；Team 投影不再提供这些集合。
3. 确认任务板和保存的 Team 模式已恢复。历史名册与邮箱记录不授予任务分配权限。

<a id="upgrade-v0-2-1-rc-3-web-file-downloads"></a>

### Web 文件下载

> **摘要：** 自定义文件动作菜单应仅在 Desktop 提供另存为，在 Web 使用浏览器下载。

#### 变更

Web 文件动作服务不再通过浏览器文件选择器提供另存为。Web 的 `canSaveAs` 始终为 false，`save(source, 'saveAs')` 会在读取来源前拒绝。内置 Web 文件和图片菜单提供「下载」，不显示「另存为」。Desktop 仍提供两种操作；保存成功后返回目标绝对路径 `path`，不再返回不透明文件 ID。

#### 迁移

1. 自定义 Client 菜单仅在 `ctx.fileActions.canSaveAs` 为 true 时添加「另存为」。
2. Web 端调用 `ctx.fileActions.save(source, 'download')`。浏览器处理原始内容和建议文件名；`requested` 结果仅表示下载已开始，不代表完成。不要报告本机保存路径。
3. 将 `savedFile(url)` 和 `reveal(id)` 调用替换为完成后 `saved` 结果上的操作，使用其中的 `path` 调用 `session.openWorkspacePath`。原文件右键定位应独立于保存目标。
4. 验证 Web 文件和图片菜单只有「下载」而没有「另存为」，包括支持 `showSaveFilePicker` 的浏览器；验证 Desktop 图片菜单保留两种操作。保存结果与提示的归属参见[文件动作参考](../../packages/client/ui-file-actions/README.md)。

<a id="upgrade-v0-2-1-rc-3-web-search-defaults"></a>

### Web 搜索默认值

> **摘要：** 一次 web_search 调用默认接受 10 个查询并返回 10 个来源，DeepSeek Search API 提供方会为请求限速。

#### 变更

在 `dsh-tool-web` 中，`searchMaxQueries` 默认值从 4 提高到 10，`searchMaxResults` 默认值从 8 提高到 10。`web_search` 的 schema 现在公布 `1–10 search queries`，因此含 5–10 个查询的调用会执行，而不是校验失败；每次调用最多返回 10 个来源。因此一次调用可能发起更多提供方搜索，并向上下文加入更多来源文本。使用内置的 Messages 搜索提供方时，每个查询都是一次辅助模型请求。`dsh-web-deepseek-api` 新增 `searchRequestsPerSecond`，默认 5：其 Search 提供方在任意一秒窗口内最多发送这么多请求，因此 10 个查询的调用中后五个查询比前五个晚一秒开始，而不会超过账号的 5 QPS 限制。部署已设置的值保持不变。

#### 迁移

1. 如需保留原上限，在 `cordis.patch.yml` 的 `tool-web` 条目 `config` 中设置 `searchMaxQueries: 4` 和 `searchMaxResults: 8`。
2. 如果多个进程通过 Search API 共享同一个 DeepSeek 账号，在 `web-deepseek-api` 条目中调低 `searchRequestsPerSecond`，使它们的合计速率不超过 5。
3. 运行一个在一次 `web_search` 调用中发送 10 个查询的任务来确认：调用返回结果，而不是 `Error: queries must contain at most 4 queries`。参见 [tool-web 配置](../../packages/web/tool-web/README.md)。


## v0.2.1-rc.2

<a id="upgrade-v0-2-1-rc-2-agent-runtime-owner"></a>

### Agent 运行归属使用 `ownerAgent`

> **摘要：** Agent 创建和恢复选项将表示运行归属的 parentAgent 改名为 ownerAgent。

#### 变更

`@deepseek-ai/dsh-agent` 中的 `CreateAgentOptions` 和 `ResumeAgentOptions` 将 `parentAgent` 替换为 `ownerAgent`。这影响调用 `ctx.agents.create()` 或 `ctx.agents.resume()` 的插件与自定义工厂。该字段指定拥有运行实例的在线 Agent；省略时创建运行时根。

Session 创建来源仍由 `meta.parentSession` 记录。嵌套子代理的运行归属者可以是树根，而直接创建者是另一个后代。持久化 Session 字段和格式保持不变。

#### 迁移

1. 将创建和恢复调用中的 `parentAgent` 选项改名为 `ownerAgent`，并更新读取或透传该字段的自定义 `AgentFactory` 实现。继续传入原来的 Agent。
2. 保持 `meta.parentSession` 和存储的 `parentSession` 值不变。不要用运行归属者替换直接创建者。
3. 针对更新后的包对消费者运行类型检查，再验证创建和恢复后的 `ctx.agents.isOwnedBy(id, owner)` 与 `ctx.agents.roots()` 仍报告相同的运行归属关系。

<a id="upgrade-v0-2-1-rc-2-agent-team-subagents"></a>

### Agent Teams 使用子代理和 Session id

> **摘要：** Agent Teams 使用标准 subagent 工具和 Session id；移除 Team 专属创建、消息、列举、中断操作及其配置键。

#### 变更

描述标注职责；仅 Session id 标识接收者。

- 移除 `spawn_teammate` 以及 Team 作用域的 `send_message`、`list_agents` 和 `interrupt_agent`。标准控制工具使用 `agent_id` 而非 `target`。同一根下的成员可以通过 id 跨分支互发消息；中断仍只允许祖先执行。
- `list_agents` 不接受参数，列出整棵树。移除脚本中的 `scope` 参数。行使用 `kind: root`、`kind: child` 或 `kind: diagnostic`；后代包含父 id 和相对根的深度。
- Team 提供四个任务工具和策略；控制工具提供必需身份。`wait_agent` 移至普通 subagent 控制工具，等待调用者的下一步收件箱，包括待处理输入。状态变化和其他收件箱不会唤醒它；移除 `noProgress`。超时范围和默认值不变。
- `agent-team` 拒绝 `maxMembers`、`maxMessageBytes` 和 `disposalTimeoutMs`；`tool-agent-team` 拒绝 `interrupt`、`freshProvider` 和 `forkProvider`。
- `ctx.agentTeams` 移除创建、通信、中断、名册、成员关系和等待 API。`TeamMembership`、`TeamMemberView`、spawn/send 请求和结果类型以及 `TeamWaitResult` 被移除。任务归属使用 `ownerId`，包括根的 Session id。
- 运行时实例共享根所有权，不改变创建祖先关系。成员收尾不释放后代。消息仅恢复目标。根关闭时 host 关闭整棵树；成员显式获取所需结果。
- 冷恢复使用已保存的 preset 和权限，而非创建者当前代次。缺失 preset 会导致恢复失败；历史目标没有保存 preset 时，使用 host 组合及描述符覆盖。生命周期分派使用根作用域，同时在 `parentSessionId` 中保留直接创建者。浏览器继续执行需要根在线；失败使用 `subagent/delivery-unavailable`。
- 历史 Team 名册和邮箱记录仍可读取。其中的名字仅作为历史数据，不用于解析消息收件人或任务所有者。Subagent catalog 载荷不变。
- Web Team 面板仅显示任务；subagent 导航负责浏览成员。线上 `agentTeam.members` 字段与 `TeamMemberProjection` 被移除；持久化成员状态仍可解码。任务提交不结束等待、不投递消息，也不启动空闲 Agent。需要另一个 Agent 处理任务变更时，应发送消息。

#### 迁移

1. 将 `interrupt: false` 从 `tool-agent-team` 移到 `tool-subagent-control`。删除其余废弃键，以及仅为支持 Team 而禁用 subagent 工具的 patch 行。
2. 将 `spawn_teammate({ name, description, prompt, context })` 替换为 `subagent({ description, prompt })`；继承对话历史时使用 `subagent_fork`。保存返回的 agent id。
3. 使用 `send_message({ agent_id, message })` 和 `interrupt_agent({ agent_id })`。通过 `list_agents` 查询所有 Team 成员的 id。
4. 任务的 `owner` 字段传入成员 Session id，结果读取 `ownerId`。以 Lead 的 Session id 取代 `lead` 别名。
5. 将 `spawnTeammate`、`sendMessage` 和 `interrupt` 替换为 `ctx.subagents.startActivation`、`sendMessage` 和 `interrupt`。将 `membership`/`tryMembership` 替换为 `rootOf`，将 `listMembers` 替换为 `listDescendants`。将 `waitForChange` 替换为 `wait_agent`，随后重新读取任务。
6. SDK `session/resume` 拒绝子代理会话。改为恢复根 Session。验证导航、嵌套任务分配，以及消息结束收件箱等待而任务提交不会。

<a id="upgrade-v0-2-1-rc-2-approval-projection-dependency"></a>

### 审批服务要求 Projection 注册表

> **摘要：** 自定义 ApprovalService 组合必须提供 sessionProjections 并等待服务激活。

#### 变更

`ApprovalService` 要求 `sessionProjections`。它在激活时等待 Projection 注册，不再在注册表缺失或尚未就绪时读取事件日志。原先只挂载审批服务的自定义组合必须补上注册表。发布的配置已提供该服务。

审批结果、审计事件、策略默认值和同步业务方法保持原有行为。会话日志和检查点格式不变。私有注册句柄仅在进程内有效；检查点只保存策略覆盖值和轮次状态。

#### 迁移

1. 在自定义 `cordis.yml` 中，先挂载 `@deepseek-ai/dsh-session-projection`，再挂载 `@deepseek-ai/dsh-user-approval`。不要向发布的配置重复添加注册表。
2. 在直接挂载服务的宿主中，使用 `ctx.plugin(ApprovalService)` 并等待激活完成，再使用 `ctx.approval`。不要用 `new ApprovalService(...)` 直接构造服务；这不会执行 `Service.init`。

   ```ts
   import { Context } from '@deepseek-ai/cordis'
   import SessionStore from '@deepseek-ai/dsh-session'
   import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
   import ApprovalService from '@deepseek-ai/dsh-user-approval'

   const ctx = new Context()
   await ctx.plugin(SessionStore)
   await ctx.plugin(SessionProjectionRegistry)
   await ctx.plugin(ApprovalService)
   ```

3. 由宿主和注册表完成会话恢复，再向同步读取方交付历史状态。遵循[注册表生命周期](../../packages/session/session-projection/README.md)；不要在审批 getter 中加载历史，也不要在回放时触发运行时钩子。
4. 确认激活完成，原有审批测试仍产生相同的结果和审计记录。注册错误必须使激活失败，不能切换到全日志回退路径。

<a id="upgrade-v0-2-1-rc-2-auto-review-shutdown"></a>

### 关闭后重新打开 Auto review Session

> **摘要：** Auto review Session 在应用关闭时保留权限预设，重新打开时需要对应集成。

#### 变更

此前，应用关闭可能会将存活的 Auto review Session 改为 Full access，结果取决于资源释放顺序。现在关闭会保留 Auto 及其审批策略。在运行中的应用内移除 Auto review 插件，仍会将其存活的 Auto Session 改为 Full access。

已保存的 Auto Session 必须在 Auto review 集成存在时才能重新打开。即使 headless 调用请求另一权限预设也一样：恢复会先验证已保存的选择，再应用新参数。既有策略记录不会被改写。

#### 迁移

1. 在重新打开 Session 的 profile 中保持 Auto review 集成启用。如果通过一次性的 `--patch` overlay 加载集成，恢复时再次传入该 overlay。
2. 要将已保存的 Auto Session 改为另一预设，先在集成存在时重新打开它，再选择新预设。Headless 调用方可以在传入同一 Auto overlay 时提供 `--session-id <id> --permission-mode <preset>`。
3. 在集成存在时关闭并重新打开 Session。确认其所选预设仍为 Auto，除非你显式进行了更改。

<a id="upgrade-v0-2-1-rc-2-auto-review-user-sources"></a>

### Auto review 识别 user-source 指令

> **摘要：** Auto review 跨输入传输与已有历史识别 user-source 任务指令。

#### 变更

实验性 Auto review 将 `source.kind: 'user'` 的文本识别为任务指令，不再要求浏览器 `rpcId`。这包括 Headless、SDK、ACP、以用户身份提交内容的自定义生产者，以及已有的 user-source 历史。显式指令可在其声明范围内授权 medium 风险动作。Child 自身的创建 prompt 和直接父级消息保留从属角色；继承的创建 prompt 与无法验证的创建 prompt 仍是事实。

#### 迁移

1. 检查自定义的 `createUserMessage` 调用。仅对作为用户任务提交的输入使用 user source。为后台或注入内容声明生产者自己的 `MessageSourceMap` 成员。
2. 恢复 Auto 前，检查已有 user-source 指令中可能授权 medium 风险动作的内容。在下一个任务中明确替换已失效的范围。
3. 验证 Auto 筛选历史将注入内容归为 `fact` 或 `constraint`，将接纳的用户文本归为 `user-instruction`。文件、工具结果和 checkpoint 不能授权动作。

<a id="upgrade-v0-2-1-rc-2-built-in-japanese"></a>

### 内置语言取代重复的语言包

> **摘要：** 内置语言注册会与使用相同 id 的第三方语言包冲突。

#### 变更

locale 插件注册 `ja`、`es`、`fr`、`de`、`ru` 和 `pt`，并提供 `common`、`settings.locale` 以及内置 UI 插件的字典。使用这些 id 的第三方语言包会因语言或字典已注册而加载失败，包括按此前 README 日语或法语示例编写的语言包。

#### 迁移

1. 在语言包的 client 入口中，删除这些 id 的 `ctx.locale.addLanguage(...)`，以及内置插件已提供的命名空间下的字典注册。保留自己插件所拥有命名空间的翻译。
2. 如果语言包代表不同的语言变体，为语言定义及其字典注册独立的 BCP 47 风格 id，例如 `fr-CA`，代替内置 id。
3. 启用语言包并重新加载应用。确认启动时没有重复注册错误，且选择目标语言后显示对应译文。

<a id="upgrade-v0-2-1-rc-2-conditional-tools"></a>

### 通过步骤准入声明条件工具

> **摘要：** 工具声明只来自步骤准入的注册：`system-prompt/assemble` 不再携带工具，条件工具需要已解析的步骤集合，`exit_plan_mode` 只在会话首次进入计划模式后声明。

#### 变更

`ctx.tools.register(definition, { when })` 可以附加同步或异步条件。AgentLoop 在提示词组装与 `agent/pre-step` 之前，以 `{ agent, modelSelection, signal }` 为每个拟议步骤计算一次条件，并在该步骤及其重试中用得到的 `ResolvedToolSet` 决定工具声明、原生分发、PTC 绑定和嵌套调用。条件返回 false 时，工具从以上所有位置移除；条件抛错时，轮次以 `TOOL_ACTIVATION_FAILED` 结束。

`system-prompt/assemble` waterfall 现在接收不含工具数组的段落、上下文与变量（`PromptPresentation`），返回的 `tools` 字段会被忽略。在这个 waterfall 中删除或添加工具声明的插件会受到影响：它们做的删除不再进入请求；读取 `assembly.tools` 的监听器会拿到 `undefined`，并在运行时出错。

模型的工具调用只通过所属步骤的准入集合执行。没有已解析集合的条件工具调用、集合释放之后的调用，以及注册在步骤内被替换或移除时尚未开始的调用，都会返回 `UNKNOWN_TOOL`，不会执行。替换规则适用于所有工具，因此在步骤中途重新注册工具的热重载、MCP 重连或 skill 重载会让该步骤里这个工具尚未开始的调用失败。不传集合的调用方（例如实验性 `claude-code-mods` 的 `$.tool.call`）无法调用条件工具。

`exit_plan_mode` 从已选计划状态首次为激活的步骤起声明，并在会话剩余部分保持声明，因此从未进入计划模式的会话，其请求不再列出它。现有 Session 无需格式迁移。

#### 迁移

1. 把 `system-prompt/assemble` 监听器中的工具过滤和对 `assembly.tools` 的读取改为注册时的 `when` 条件；从条件的 `modelSelection` 读取该步骤的提供方、模型与推理强度。waterfall 中只保留段落、上下文与变量的修改。
2. 让工具指引跟随同一准入：段落回调把 `context.toolSet` 传给 `ctx.tools.get()` 或 `ctx.tools.schemas()`。
3. 程序化调用条件工具时，调用 `ctx.tools.resolve({ agent, modelSelection, signal })`，把返回的 `toolSet` 传给 `assemble()` 与 `ctx.tools.execute()` 批次，并在批次结束后释放。不使用共享 pipeline 的自定义执行器用 `ctx.tools.executable(name, agent, toolSet)` 查找每次调用。
4. 更新在会话进入计划模式之前仍列出 `exit_plan_mode` 的期望。验证被禁用的工具不出现在请求中，用其名称调用会返回 `UNKNOWN_TOOL` 且不进入实现，条件失败时轮次以 `TOOL_ACTIVATION_FAILED` 结束。

<a id="upgrade-v0-2-1-rc-2-context-menu-services"></a>

### 自定义 Client 组合中的右键菜单服务

> **摘要：** 自定义 Client 组合必须提供 GUI 插件所需的右键菜单与文件动作服务。

#### 变更

GUI 插件现在注入 `contextMenus` 以打开共享对象菜单。open-in-app 插件还注入 `fileActions`、`sidebarRight`、`sidebarRightTabs` 和 `remote.workspaceFiles`。自定义组合若挂载这些 GUI 插件却没有新服务，将无法激活它们。随附 Web 应用 bundle（插件包）已包含提供方；现有 Session 和标签页菜单 Slot 名称仍可使用。

#### 迁移

1. 在自定义组合所属的包清单中，添加与 Harness 版本一致的 `@deepseek-ai/dsh-client-ui-context-menu` 和 `@deepseek-ai/dsh-client-ui-file-actions` 依赖。
2. 在自定义 Client 组合中将两个包名添加为插件行，与已有 locale、slots、shortcuts、侧栏和工作区文件提供方并列。默认 `@deepseek-ai/dsh-web-app` bundle 已包含这些行。
3. 将 `ctx.menus` 改为 `ctx.contextMenus`，将 `MenuTargetMap` 改为 `ContextMenuTargetMap`，旧名均无兼容别名。挂载菜单插件，由其 `ctx.slots.provideRoot` 贡献向每个 Slot 提供 `useContextMenu`。组件调用一次 hook，将 `getTriggerProps(target, handlers?)` 展开到每个元素，包括循环生成的元素。处理器组合和外部动作注册见[菜单参考](../../packages/client/ui-context-menu/README.md)。
4. 重新构建并启动自定义 profile（配置档）。确认 GUI 插件正常激活、右键后台 Session 不改变选择，且现有 Session/标签页 Slot 贡献仍然显示。
5. 自定义 Slot 宿主应移除对 `sidebar.workspaces.session.menu.item` 和 `sidebar.right.tab.menu.item` 的声明；现在由工作区和右侧栏适配器在 `contextMenu.content` 下拥有它们。会话行继续接收 `[open, setOpen]` hook context，标签行在所点击会话的 provider 内接收 `{ tab, dismiss }`。替换这些适配器的自定义宿主须自行声明相同的子 Slot 并提供这些 owner。使用 `getTabTriggerProps` 的 Dockkit 嵌入方负责弹窗和关闭，`renderTabMenuItems` 仅供组件自身的弹窗使用。通过响应式 `tabMenuOpen` 在自定义菜单准备或显示时禁用关闭按钮的 Tooltip。

6. 内置 Session 菜单项改为数据贡献。旧 React Slot 将外部条目集中显示在归档之前，Slot priority 不再覆盖内置动作。新增动作用 `ctx.contextMenus.register`，可通过 `commandId` 展示已有命令的当前绑定。针对捕获目标的执行仍放在 `run`，不增加命令调度。
7. 菜单贡献使用 `icon?: ReactNode`：将 `symbol` 改为图标元素，并用 `<img>` 包装图标 URL。在每个实际 Slot 入口获取 `useContextMenu`。普通子组件接收 `getTriggerProps` 或绑定后的 `contextMenuProps`；ToolRow 使用 `fileContextMenuProps` 和 `urlContextMenuProps`。删除 Chat 消息流和节点 owner 的菜单字段。助手入口向 `forClosing()` 传入普通文件适配函数，Markdown 则在 `MarkdownDelegateProvider.getTriggerProps` 处适配目标类型。业务注册保留 Session 归属和触发时路径解析。删除 `contextMenuTrigger` 和 `menuPoint` 导入，其独立工具包已删除。不要向 ui-primitives 增加手势导出。

<a id="upgrade-v0-2-1-rc-2-cua-consent-storage"></a>

### Computer Use 授权存储

> **摘要：** Computer Use 应用授权从 profile 配置迁移到按 profile 隔离的持久存储。

#### 变更

Computer Use 通过 `storageDomain` 保存应用授权。使用默认 JSON 后端时，每个 profile 的真实目录对应独立的 `$DSH_HOME/storages/cua_permissions_<sha256>.json`。“本会话允许”现在按对话 ID 跨 DSH 重启和 Computer Use 启停保留，不授权其他对话。无法验证签名的应用仍需匹配本机进程身份，应用重启后可能需要重新授权。

`allowedApps` 作为旧数据来源，只在首次访问存储时导入一次。此后修改配置不会授予或撤销访问权限，重新加载旧配置也不会恢复已撤销的许可。权限页继续提供授权管理和清除拒绝的操作。macOS 系统权限保持原样。

#### 迁移

1. 保留 profile 的现有存储服务。随附 profile 已包含 `storageDomain` 和 JSON 后端，自定义 profile 需要挂载相同服务。有 profile 但没有域存储时，授权操作会被拒绝。
2. 启用 Computer Use 并打开详情页，初始化存储。确认始终允许的应用显示正确。
3. 确认后，从 profile 配置及其他覆盖层的 CUA 条目中删除 `allowedApps`，保留其他 CUA 配置。
4. 在权限页撤销应用授权或允许再次询问。旧进程内已有的会话许可无法恢复，升级后需要重新授予一次；新授予的会话许可随后可跨重启保留。
5. 将存储文件作为该 profile 的状态保留。把 profile 移到另一个真实目录后会使用不同存储。文件锁协调同一电脑上的进程，不支持多台电脑共用网络文件系统。

<a id="upgrade-v0-2-1-rc-2-cua-preset-scope"></a>

### CUA 默认使用 PTC 会话作用域

> **摘要：** 独立原生 CUA 组合需要显式选择全局工具注册。

#### 变更

原生 CUA 提供方的 `agentPreset` 默认为 `ptc`。工具注册到已有和新建 PTC Agent，即使保存的应用授权配置没有这个新字段也会生效。不包含 Agent preset 注册表的自定义组合不再默认获得全局 CUA 工具。

#### 迁移

1. 使用标准 Computer Use 开关时保持默认值，已有应用授权仍可使用。
2. 独立组合若需要全局工具，在 profile patch 或 overlay 的原生 CUA 条目 `config` 下添加 `agentPreset: false`，保留 `allowedApps`、`helperPath` 等其他字段。
3. 重启或等待 HMR 应用后，确认目标 Agent 能在原生模式或 PTC SDK 中使用 `cua`。

<a id="upgrade-v0-2-1-rc-2-cua-relative-coordinates"></a>

### CUA 相对坐标使用 0～999

> **摘要：** CUA 相对坐标接受 0～999 的整数，并拒绝原端点 1000。

#### 变更

`cua` 工具和应用或窗口对象方法在 `relative: true` 时接受 0～999 的整数，原范围为 0～1000。坐标仍使用千分比：除以 1000 后按窗口尺寸缩放，并限制在窗口内。0～999 的坐标保持原有落点。这影响 `click`、`hover`、`scroll` 和 `drag` 的起终点。绝对截图像素和 AX 元素编号保持原有行为。

#### 迁移

1. 更新生成相对坐标的脚本和提示。0～999 的现有数值保持不变。将旧端点 1000 改为 999，例如对原本合法的旧坐标使用 `Math.min(oldValue, 999)`。在较大的窗口中，999 可能比原端点 1000 更靠内。
2. 读取新的窗口状态后，使用 0～999 的整数坐标调用相应动作，再读取新状态验证结果。相对坐标为 1000、负数或小数时，会在原生输入前被拒绝。

<a id="upgrade-v0-2-1-rc-2-file-drag-callbacks"></a>

### 为图片视图提供文件准备回调

> **摘要：** 自定义图片 Factory 和 Markdown 图片委托必须提供文件准备回调。

#### 变更

已发布的 `conversation.images.content` Factory 现在要求 `fileDrag` 注入成员，`MarkdownDelegate.fileImages` 也要求相同回调。`ChatViewInjected` 同样新增 `fileDrag`。构造这些值的自定义注册必须更新才能通过编译。内置 Web 和 Desktop 组合提供 `@deepseek-ai/dsh-client-ui-file-drag`；自定义组合必须提供该服务及其反馈插槽。已有图片文案字段不变。

#### 迁移

1. 在自定义客户端组合中加载 `@deepseek-ai/dsh-client-ui-file-drag`，同时提供 locale、插槽渲染器和声明 `shell.overlay` 的外壳。在每个消费插件的 `inject` 列表中声明 `fileDrag`。
2. 注册 `conversation.images.content`、组装 `ChatViewInjected` 或构造 `MarkdownDelegate.fileImages` 时，将 `ctx.fileDrag.actions` 作为 `fileDrag` 传入。回调负责准备 Blob 或 URL 内容及报告本地化失败；组件显式接收它们。可选的 `resourceAddress(path)` 提供 Session 资源引用，以便 Desktop 经授权后复用源文件。
3. 自定义输入框实现可通过自己的注入接口接收 `ctx.fileDrag.read`，以接受应用内令牌。`conversation.input.attachments` 插槽的公开 props 不变；只有内置附件实现要求该回调。内部投放仅在输入框范围接受，外部文件保留普通 `dataTransfer.files` 处理。
4. 重新构建自定义包，验证图片拖入输入框后的原始文件名和字节，并确认拖回源图不会增加附件。所有权和浏览器限制见[文件拖放插件](../../packages/client/ui-file-drag/README.md)。

<a id="upgrade-v0-2-1-rc-2-headless-policy-composition"></a>

### 替换 headless startup 时配置策略

> **摘要：** 禁用命令行提供方的 Headless 组合必须直接提供沙箱策略配置。

#### 变更

headless 组合包在激活沙箱策略前，通过 `headlessStartup` 读取 `--add-dir`。禁用 `headless-startup` 的 overlay 也必须从 `sandbox-policy` 移除该依赖，否则策略及其依赖工具会保持 pending 状态。普通 `dsh headless` 调用无需修改配置。

#### 迁移

1. 在禁用 `headless-startup` 的 overlay 中直接提供策略。在此替换配置中保留已有策略设置：

   ```yaml
   - id: sandbox-policy
     inject: []
     config:
       mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'
       workspaceRoot: !!js process.cwd()
   ```

2. 如果 overlay 保留命令行 startup，但替换了 `headless-runner` 或 `sandbox-policy`，请保留 [headless 组合包](../../packages/bundle/headless/cordis.patch.yml)中的 `headlessStartup` 绑定。
3. 通过自定义配置档运行一个小任务并确认工具已激活。如果保留 startup，请传入 `--add-dir`，并检查对所选目录的写入是否成功。

<a id="upgrade-v0-2-1-rc-2-model-badge-package-removal"></a>

### `ui-deepseek-model-label-1017` 包已移除

> **摘要：** 固定的 1017 模型角标包已移除，模型角标改由 DeepSeek 模型列表下发。

#### 变更

`@deepseek-ai/dsh-client-ui-deepseek-model-label-1017` 及其在 Web bundle 中的 `ui-deepseek-model-label-1017` 条目已移除，该包不再发布新版本。composer 模型选择器显示 DeepSeek `GET /models` 列表为模型声明的角标；列表没有声明角标时，`DeepSeek-V4.1-Flash` 不再显示 `1017`。停用或修改该条目的 profile patch 不再匹配任何条目，启动时会警告找不到该条目并跳过这条 patch。

#### 迁移

1. 从 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 以及通过 `--patch` 传入的 overlay 中，删除 `id` 为 `ui-deepseek-model-label-1017` 的 patch，连同其中的 `disabled` 或其他字段。
2. 若有包在依赖中列出 `@deepseek-ai/dsh-client-ui-deepseek-model-label-1017`，将其删除。
3. 如需改变模型名称或角标的显示方式，向 `conversation.input.model.label` slot 注册组件；其 owner props 携带目录中的 `model.badge`（[名称扩展](../../packages/client/ui-model-selection/README.md#use-this-package)）。
4. 重启 DSH，确认启动输出中没有找不到 `ui-deepseek-model-label-1017` 条目的警告。

<a id="upgrade-v0-2-1-rc-2-new-session-blank-reuse"></a>

### 新会话回到其空白 Session

> **摘要：** 新会话重新复用工作区内的空白 Session，不再每次都创建新的 Agent。

#### 变更

在 0.2.1-rc.2 中，Web 和 Desktop 的新会话，以及不带选项的 `uiWorkspace.startSession(workspaceId)`，每次调用都创建新的 Session 和 Agent（[此前的指南](#upgrade-v0-2-1-alpha-1-new-session-generations)）。被留下的空白 Session 不在 Session 树中显示，因此其中未发送的草稿无法再回到。

现在新会话复用工作区内第一个未开始、未归档的空白 Session，由 Host 切换到其默认 preset，没有空白 Session 时才创建。带选项的 `startSession`、`openWorkspace` 和 `connectWorkspace` 采用相同规则；指明 Agent preset 的请求会跳过列出其他 preset 的空白会话，因此创造模式入口等 preset 流程不会接管其他 preset 的草稿。

被复用的空白会话若其 Agent 仍在加载状态，会保留创建时的 preset 装配。新会话不再保证使用当前的 preset 定义。

#### 迁移

1. 更改 preset 定义后，在 Agent 于更改之后装配的 Session 中开始对话，例如先重启 Host 再使用新会话；重启后恢复的空白会话会按当前定义装配。
2. 不能接管列出其他 preset 的空白会话的客户端集成，向 `startSession`、`openWorkspace` 或 `connectWorkspace` 传入 `{ agentPreset }`。
3. 确认方式：新会话中输入草稿，打开另一个 Session，再使用新会话，应打开同一个空白会话并显示该草稿。

<a id="upgrade-v0-2-1-rc-2-node-24"></a>

### 必须使用 Node.js 24

> **摘要：** DSH 要求 Node.js 24.9 或更高版本，不再支持 Node.js 22。

#### 变更

DSH 要求 Node.js 24.9 或更高版本。上一版本还支持 Node.js 22.19 及 22.x 系列中的后续版本。此变更影响 npm 安装、源码检出，以及 Python SDK 显式指定 `DSH_RUNTIME_MODE=node` 的开发载体。打包的桌面应用和 Python SDK 的内置可执行文件自带运行时。

#### 迁移

1. 将用于启动 DSH 的 Node.js 安装升级至 24.9 或更高版本。更新开发环境、容器和 CI 任务中固定的 Node 版本。
2. 在同一环境中运行 `node --version`，确认版本为 24.9 或更高版本。
3. 对于源码检出，运行 `pnpm install`。使用平常的 profile 启动 DSH，确认它能成功启动。

<a id="upgrade-v0-2-1-rc-2-official-bundle-lists"></a>

### 从 `@deepseek-ai/dsh-official-bundles` 导入组合包列表

> **摘要：** 组合包列表和 profile 模板从 @deepseek-ai/dsh-app-boot 移至 @deepseek-ai/dsh-official-bundles。

#### 变更

`@deepseek-ai/dsh-app-boot` 不再导出 `PROFILE_TEMPLATES`、`ProfileTemplate`、`DEFAULT_PROFILE_BUNDLES`、`OPTIONAL_BUNDLES`、`ON_DEMAND_BUNDLES`、`OFFICIAL_ON_DEMAND_CATALOG` 和 `OfficialBundleCatalogEntry`。新发布的包 `@deepseek-ai/dsh-official-bundles` 导出它们，值和类型不变。从 `@deepseek-ai/dsh-app-boot` 导入这些名称的代码将无法编译或加载。`dsh` 启动器、profile 和组合包选择的行为不变。

#### 迁移

1. 在每个导入这些名称的包的 `dependencies` 中加入 `@deepseek-ai/dsh-official-bundles`。
2. 把这些导入从 `@deepseek-ai/dsh-app-boot` 改为 `@deepseek-ai/dsh-official-bundles`，例如 `import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'`。其他名称（如 `initProfile` 或 `loadProfile`）仍从 `@deepseek-ai/dsh-app-boot` 导入。
3. 运行类型检查或构建；不再有从 `@deepseek-ai/dsh-app-boot` 导入已移动名称的代码时即通过。各列表的说明见[包 README](../../packages/util/official-bundles/README.md)。

<a id="upgrade-v0-2-1-rc-2-persistent-terminal-controls"></a>

### 通过 profile 配置管理持久终端

> **摘要：** 持久终端组合包开关移出插件页，仍可通过 profile 配置启用或关闭组合包。

#### 变更

Web 和 Desktop 的插件列表和详情页不再显示持久终端组合包，包括此前已启用它的 profile。包及已有启用状态保持不变。minimal 预设自带的持久 shell 独立于此组合包。

#### 迁移

1. 保留已有选择无需操作。如需更改，打开 `$DSH_HOME/profiles/<name>/package.json`，home 默认为 `~/.dsh`，`<name>` 是运行中的 profile，例如 `web` 或 `desktop`。
2. 从 `dsh.profile.bundles` 中移除 `@deepseek-ai/dsh-experimental-terminal-bundle` 即可关闭，加入即可启用。保留其他条目和依赖。
3. 重启同一个 profile 后生效。对于 CLI 管理的 profile，运行 `dsh --profile <name> --dump-config`：只有选中此组合包时，配置才包含 `optional-persistent-terminals` 分组。详见 [profile 参考](../../apps/cli/reference/README.md#profile-boot)。

<a id="upgrade-v0-2-1-rc-2-pi-ai-default-capacities"></a>

### pi-ai 默认模型容量

> **摘要：** 配置和目录均未描述容量的 pi-ai 模型会继承更大的上下文与输出容量，除非提供方显式配置默认值。

#### 变更

对于配置和已安装目录均未提供容量的模型，`llm-pi-ai` 将 `defaultContextWindow` 从 262,144 提高到 1,000,000 tokens，将 `defaultMaxTokens` 从 32,768 提高到 128,000 tokens。更大的假定上下文窗口可能推迟自动压缩。显式模型容量、目录值和提供方默认值仍保留原有优先级。输出容量回退值不会成为 Harness 请求级 `maxTokens` 默认值。

#### 迁移

1. 核对自定义端点的实际限制。如果限制不同，在 `cordis.patch.yml` 的 `llm-pi-ai` 配置中设置 `providers.<provider>.defaultContextWindow` 和 `providers.<provider>.defaultMaxTokens`。如需保留原默认值，分别填写 `262144` 和 `32768`。
2. 同一提供方的模型限制不同时，在相应 `providers.<provider>.models` 条目上设置 `contextWindow` 和 `maxTokens`。显式配置的模型 `maxTokens` 同时提供 Harness 请求默认值。
3. 重新打开 profile 配置，确认保存的数值。参见[提供方配置参考](../../packages/llm/llm-pi-ai/README.md)。

<a id="upgrade-v0-2-1-rc-2-pi-ai-model-catalog"></a>

### pi-ai 1.3.0 模型目录变更

> **摘要：** pi-ai 1.3.0 目录移除了部分模型 ID，并降低了部分模型容量。

#### 变更

pi-ai 依赖从 1.1.0 升级到 1.3.0。以下聊天模型 ID 不再包含在目录中。已保存的 `modelOverrides` 会报告目录条目缺失诊断；新的覆盖配置会被拒绝。显式 `models` 条目会失去目录默认值。

| 提供商 | 已移除的模型 ID |
|---|---|
| `google-vertex` | `gemini-flash-latest`, `gemini-flash-lite-latest` |
| `nvidia` | `moonshotai/kimi-k3`, `nvidia/nemotron-3-super-120b-a12b` |
| `opencode` | `exo-free`, `fledge-alpha-free`, `ling-3.0-flash-fin-free`, `ling-3.1-flash-free` |
| `opencode-go` | `deepseek-v4-flash`, `deepseek-v4-flash-vision-exp`, `grok-4.6`, `minimax-m2.7` |
| `openrouter` | `anthropic/claude-sonnet-4`, `apodex/apodex-1.1-mini:free`, `inclusionai/ling-3.0-flash-fin`, `inclusionai/ling-3.0-flash-sante:free`, `qwen/qwen-plus-2025-07-28`, `qwen/qwen3-235b-a22b`, `qwen/qwen3-30b-a3b-thinking-2507`, `qwen/qwen3-8b`, `qwen/qwen3-coder-plus`, `qwen/qwen3-max`, `qwen/qwen3-max-thinking`, `qwen/qwen3-vl-235b-a22b-thinking`, `qwen/qwen3-vl-32b-instruct`, `qwen/qwen3-vl-8b-thinking`, `qwen/qwen3.6-max-preview`, `sao10k/l3.1-euryale-70b`, `unbiased/pareto`, `unbiased/pareto-26.10-preview` |
| `vercel-ai-gateway` | `alibaba/qwen-3.6-max-preview`, `alibaba/qwen3-235b-a22b-thinking`, `alibaba/qwen3-coder-plus`, `alibaba/qwen3-max`, `alibaba/qwen3-max-preview`, `alibaba/qwen3-vl-235b-a22b-instruct`, `alibaba/qwen3-vl-thinking`, `anthropic/claude-3-haiku`, `anthropic/claude-opus-4`, `inclusionai/ling-3.1-flash-free` |

以下目录限制降低。数值以 token 为单位；`—` 表示该限制未降低。显式覆盖值仍然优先。`maxTokens` 描述模型容量，不是隐式的请求限制。

| 提供商/模型 | 新 contextWindow / maxTokens |
|---|---|
| `anthropic/claude-sonnet-4-5` | 200000 / — |
| `anthropic/claude-sonnet-4-5-20250929` | 200000 / — |
| `openrouter/deepseek/deepseek-v4-flash` | 1048575 / 943717 |
| `openrouter/inclusionai/ling-3.0-flash-vl` | 131072 / — |
| `openrouter/meta-llama/llama-4-scout` | 131072 / — |
| `openrouter/minimax/minimax-m2` | — / 131072 |
| `openrouter/minimax/minimax-m2.5` | 198000 / 32768 |
| `openrouter/minimax/minimax-m2.7` | — / 131072 |
| `openrouter/moonshotai/kimi-k2-thinking` | — / 98304 |
| `openrouter/nvidia/nemotron-3-ultra-550b-a55b` | 202800 / — |
| `openrouter/openai/gpt-oss-120b` | — / 65536 |
| `openrouter/qwen/qwen3-235b-a22b-thinking-2507` | 128000 / 16384 |
| `openrouter/qwen/qwen3.5-35b-a3b` | 256000 / 16384 |
| `openrouter/qwen/qwen3.8-2.4t-a95b` | 1000000 / — |
| `openrouter/qwen/qwen3.8-27b` | 262144 / — |
| `openrouter/~z-ai/glm-latest` | — / 131072 |
| `radius/claude-sonnet-4-5` | 200000 / — |
| `vercel-ai-gateway/alibaba/qwen3-coder` | — / 32768 |
| `vercel-ai-gateway/deepseek/deepseek-v4.1-flash-fast` | — / 32768 |

`vercel-ai-gateway` 的 `alibaba/qwen-3-235b` 模型现在被声明为非推理模型。协议与推理强度变更见[单独的指南](#upgrade-v0-2-1-rc-2-pi-ai-protocol-replay)。

#### 迁移

1. 在“设置 → 模型”中，将已移除的 ID 替换为受支持的模型。检查端点、能力和价格；ID 没有自动替代项。
2. 更新 `cordis.patch.yml`、preset patch 和受影响 Session 中的模型选择。移除过时的 `providers.<provider>.modelOverrides.<id>` 条目，并替换 `providers.<provider>.models` 列表中已移除的 ID。参见[配置参考](../../packages/llm/llm-pi-ai/README.md)。
3. 根据端点支持的值检查容量与推理覆盖配置。启动 profile，确认模型没有配置诊断，再发送一个简短提示。

<a id="upgrade-v0-2-1-rc-2-pi-ai-protocol-replay"></a>

### pi-ai 1.3.0 协议与回放变更

> **摘要：** pi-ai 1.3.0 改变了提供方协议、推理选项、历史回放以及无效工具参数的处理方式。

#### 变更

pi-ai 从 1.1.0 升级到 1.3.0 时改变了以下默认行为。显式 profile 覆盖值仍然优先。

| 路由或行为 | 新行为 |
|---|---|
| `kimi-coding` | 使用 `https://api.kimi.com/coding/v1` 上的 `openai-completions`，替代 `/coding` 上的 `anthropic-messages` |
| `opencode`、`opencode-go` | 端点将 `/zen` 替换为 `/inference`；`/go` 和 `/v1` 后缀仍由模型决定 |
| Xiaomi MiMo 目录，包括 token-plan 路由 | 只提供 `off` 和 `high` 推理选项 |
| `kimi-coding/kimi-for-coding-highspeed` | 不提供推理 `off` 选项 |
| assistant 推理历史 | 发出的请求会省略来自另一提供方、API 或模型的思考，而不再将其转换为文本；缺少原生元数据的降级回放也会省略思考 |
| 已完成调用的工具参数无效 | 本次尝试以 `MALFORMED_RESPONSE` 失败，不执行任何工具，也不发布成功的回放状态。默认的普通重试策略不重试此错误码 |

存储的历史保持不变。切回原模型时会恢复其有效的原生回放元数据。达到 token 限制而截断的输出仍会丢弃未完成的工具调用，并可正常续写。凭据无需迁移。

#### 迁移

1. 检查 `cordis.patch.yml` 中的 `providers.<provider>.baseURL`、`api` 和 `compat` 覆盖配置。对于跟随上游 Kimi Coding 端点的覆盖配置，使用 Completions 协议和 `/v1` 路径。自定义网关必须显式保留其实际协议和路径。按需将 OpenCode URL 更新为 `/inference`。若希望使用目录默认值，请省略覆盖配置。
2. 将 profile、preset 和 Session 中不受支持的推理选项替换为当前模型元数据列出的级别。
3. 将切换模型后仍需要的事实放入用户消息或普通 assistant 回复；不要依赖先前的私有推理转换为可见文本。
4. 出现 `MALFORMED_RESPONSE` 时，检查诊断中的无效参数，并修正模型或网关输出。用一个简短提示和一次工具调用验证受影响的路由。参见[配置参考](../../packages/llm/llm-pi-ai/README.md)。

<a id="upgrade-v0-2-1-rc-2-ptc-script-format"></a>

### 处理 Script 程序与显式状态保留

> **摘要：** PTC programFormat 新增 Script 语法，消费者通过 retainsState 判断跨调用内存保留。

#### 变更

已发布的 `@deepseek-ai/dsh-ptc-runtime` 服务将 `PtcRuntime.programFormat` 从 `'function-body' | 'repl'` 扩展为包含 `'script'`。对旧联合类型做穷举匹配的外部消费者必须处理新值。`retainsState` 表示提供方是否为 `stateOwner` 保留内存；基类实现返回 `false`，因此自定义保留状态的提供方必须覆盖该 getter。

Node 仍默认使用 `per-call`。显式启用的 `executionMode: vm-script` 接受 Script 语句和顶层 await，`scriptPersistence` 独立选择是否跨调用保留内存。已有 Node 函数体和 REPL 配置仍然有效。

#### 迁移

1. 从 `@deepseek-ai/dsh-ptc-runtime` 导入已导出的 `PtcProgramFormat`，不复制其联合类型字面量。更新自定义工具或工作流适配器中的 `programFormat` 分支。使用语句或末尾表达式处理 `'script'`，不使用顶层 `return`；参见 [Node 语法参考](../../packages/ptc-runtime/ptc-runtime-node/README.md#use-this-package)。
2. 将通过 `programFormat === 'repl'` 推断内存保留的检查改为读取 `runtime.retainsState`。自定义 `PtcRuntime` 提供方若按所有者保留内存，应覆盖 `retainsState` 并返回 `true`，同时继续实现 `release(owner)`。
3. 使用新的包声明重新构建外部消费者。确认所有支持的格式均可编译，并且持久化控制对 REPL 和 Script 提供方都按 `retainsState` 判断。

<a id="upgrade-v0-2-1-rc-2-sdk-desktop-context"></a>

### SDK 桌面工具与上下文

> **摘要：** 现有 SDK profile 包含原生桌面工具和模型上下文。

#### 变更

现有 `sdk` profile 现在包含 `present`、`ask_user_question`、定时任务工具、文件引用说明和时间上下文。它不启动 Web server。默认仍使用原生工具执行；通过[执行器 overlay](#upgrade-v0-2-1-rc-2-tool-executor-plugins) 选择 PTC。`sdk-minimal` 保持不变。

#### 迁移

1. 继续选择 `sdk`。通过 `onUserQuestion`（TypeScript）或 `on_user_question`（Python）使用原生协议回答内建问题，或保留进程内的 `user-questions/request` 回答方；没有回答方时，工具报告 `NO_PROVIDER`。
2. 工作目录和模型仍来自 SDK 初始化。SDK profile 不挂载 Web 专用的 checkout 和 GUI 开发上下文。
3. 需要保留之前模型可见工具/上下文组合的自定义配置，可以禁用 `present`、`tool-ask-user`、`tool-schedule`、`file-reference-local`、`deliverable-file-references` 和 `time-context` 配置项。升级前请检查固定的提示词和工具 schema。

<a id="upgrade-v0-2-1-rc-2-sdk-minimal-checkpoints"></a>

### SDK-minimal 要求持久化检查点

> **摘要：** sdk-minimal profile 现在会在会话持久化无法完成检查点时停止模型和工具调度。

#### 变更

`sdk-minimal` profile 启用 `session-checkpoint-policy`，在模型请求、顶层工具执行和 agent step 之前等待会话历史刷盘。此前，JSONL 写入尚在缓冲时这些操作也可以继续，持久化错误可能只记录为后台警告。现在，检查点失败会停止依赖它的操作。首次文件锁初始化发生在第一次模型请求之前，检查点写入也计入请求延迟。此变更不修改 Session 格式，也不保证强制终止时保留最后尚未刷盘的回复。

#### 迁移

1. 确保选定的 `dsh_home` 可写，并让请求超时覆盖存储初始化和检查点写入。仅延长关闭超时不会影响请求前的检查点。
2. 检查 profile 和调用级 patch 是否覆盖了 `session-checkpoint-policy`。要使用此持久化策略，应在 `sessions` 旁保留其默认启用状态。
3. 运行一轮 SDK 短对话，正常关闭，再使用相同 home 和会话 ID 调用 `resume_session()` 验证恢复。重试模型或工具操作前，先排查检查点失败；只有检查点成功后，操作才会执行。

<a id="upgrade-v0-2-1-rc-2-session-projection-handles"></a>

### Session 投影注册句柄

> **摘要：** Session 投影注册异步解析为保留读取能力的句柄；可调用的注册结果与注册表级状态读取已弃用。

#### 变更

`@deepseek-ai/dsh-session-projection` 的 `SessionProjectionRegistry.register(definition)` 从同步释放函数改为 `Promise<ProjectionHandle<S>>`。定义同步安装；等待结果得到带 `stateOf(session)` 与 `dispose()` 的句柄，注册错误使结果拒绝。运行时返回值是可调用的 thenable，而非原生 Promise：调用它仍会释放注册，但该调用已弃用。`typeof registration` 为 `"function"`，`registration instanceof Promise` 为 false，因此按这些检查分支或把函数视为回调的代码会受影响；Vitest 的 `.rejects` 会调用它，而不是观察拒绝。

注册表级 `stateOf(session, key): unknown` 已弃用。当前没有任何插件注册该 key 时它返回 `undefined`：所属插件未组合、尚未执行到注册，或已释放最后一次注册。`SessionProjectionStateMap` 已移除；宿主状态类型保留在各自的 `ProjectionDefinition<K, S>` 中，并从 `stateSchema` 推导。最后一次注册释放后，该投影单元不再参与快照、检查点和实时通知，但保留的句柄仍可按需折叠 Session 事件。[运行时兼容说明](../../packages/session/session-projection/README.md#deprecated-plugin-compatibility)详述这些已弃用调用。

`@deepseek-ai/dsh-agent` 与 `@deepseek-ai/dsh-subagent` 依赖 `sessionProjections`。AgentRegistry 持有轮次和步骤状态，并提供 `ctx.agents.turnBoundaryOf(session)`；`@deepseek-ai/dsh-agent-loop` 不再导出 `turnBoundaryProjectionDefinition`。包括 Claude Code mods 桥接在内的轮次状态消费方依赖 `agents`。预设与上下文压力分别通过 `ctx.agentPresets.presetForSession(session)` 和 `ctx.tokenMeter.contextPressure(session)` 读取。API 控制器与 mods 桥接不再独立注册这些定义；所属服务缺席时采用各自的可选服务行为。`@deepseek-ai/dsh-api-session-controller` 移除了 `installModelSelectionProjection`。

#### 迁移

1. 在自定义组合中，先挂载 `SessionProjectionRegistry`，再挂载 `AgentRegistry`、`SubagentRuntime` 及其他投影所有者。组合中的插件依赖 `agents` 时，加入 `@deepseek-ai/dsh-agent`。
2. 对插件自己的定义，在异步 `apply()` 或 `[Service.init]()` 中等待 `ctx.sessionProjections.register(definition)`，并在提供依赖操作前保存句柄。删除 `SessionProjectionStateMap` 的声明合并，将状态类型作为 `ProjectionDefinition<K, S>` 的第二个类型参数。保留 `SessionProjectionMap` 中的客户端值声明。
3. 将 `registry.stateOf(session, key)` 替换为所属服务的方法（例如 `ctx.agents.turnBoundaryOf(session)`），或所有者内部的 `handle.stateOf(session)`；替换之前须处理其 `undefined` 结果。将对注册结果的调用替换为等待 `handle.dispose()`；fiber 释放仍会自动释放注册。
4. 需要原生 Promise 时传入 `Promise.resolve(registration)`，包括在 Vitest 中写 `await expect(Promise.resolve(registration)).rejects.toThrow(...)`。将对结果的 `typeof` 或 `instanceof Promise` 检查改为直接等待。
5. 将 `installModelSelectionProjection(ctx)` 替换为 `await ctx.sessionProjections.register(modelSelectionProjection)`，从 `@deepseek-ai/dsh-api-session-controller/src/model-selection-projection.ts` 导入该定义。
6. 对自定义插件执行类型检查，再验证激活、Session 状态读取、注册被拒绝以及 owner 释放。

<a id="upgrade-v0-2-1-rc-2-session-store-writes"></a>

### Store 接管的 Session 在发布后开放写入

> **摘要：** Store 接管的 Session 拒绝创建宣告完成前和移除后的写入。

#### 变更

Store 接管的实例仅在进入 `SessionStore` 且同步 `session/created` 分发完成后，才能通过 `Session.append()` 和 `appendPluginRecord()` 写入，离开 Store 后再次拒绝写入。Store 从 `prepare()` 或 `enter()` 开始接管实例。创建监听器不能追加，宣告失败后仍不能写入。独立的 `Session.create()` 和 `Session.fromRestore()` 实例仍可写入，且不通知 Store 观察者。构造、恢复和 fork 历史仍可正常加载。Agent 工厂在调用 setup 前完成 `session/created`，`agent/created` 仍在 setup 后执行。在 `session/created` 期间，`ctx.agents.get(session.id)` 现在返回 `undefined`。setup 内注册的监听器会错过其所属 Session 的创建宣告。setup 事件现在除了进入持久化历史，也会传递给 Session 的实时订阅方。

setup 失败后会保留已经写入持久化存储的构造历史和 setup 事件。因此，带 seed 的创建（包括 fork）失败后可能留下已存储的 Session，其标识不能再用于新建。

权限默认值在 `agent/created` 中初始化，因此只创建 Session 不再固定这些默认值。`dsh-permission-presets` 除既有依赖外，现在还要求 `agents` 服务。

#### 迁移

1. 使用 `ctx.sessions.create()` 创建由调用方 fiber 拥有的可写 Session。若显式拥有生命周期，依次调用 `prepare()`、`enter()` 和 `announce()` 后再追加；保留返回的 disposer，直到所有收尾事件完成。
2. 独立日志构造继续使用 `Session.create()` 和 `Session.fromRestore()`。在把实例交给 `enter()` 前构造历史，或把历史作为 seed 传给 `prepare()`。移除不会恢复独立写入权限。冷日志的持久化写入使用持久化写句柄。
3. 将写入和依赖 Agent 的工作移出 `session/created` 监听器。在 setup 或 `agent/created` 中写入；使用 setup 提供的 Agent 或 `agent/created` 载荷，不要在 Session 宣告期间查找 Agent。
4. 将 setup 内监听所属 Session 的 `session/created` 的代码改为监听 `agent/created`。需要观察 Session 创建时，应在工厂创建开始前安装监听作用域。
5. 创建失败但已持久化历史时，使用 `ctx.agents.resume({ resumeSessionId })` 重试，不要对同一 id 再次调用 `create()`；保留存储历史用于恢复。
6. 挂载 `dsh-permission-presets` 的自定义 profile 也必须挂载提供 `agents` 的 `dsh-agent`，并等待权限插件激活后再创建 Agent。
7. 验证创建观察者看到预期的注册表状态、权限完成初始化、创建失败后能恢复存储历史，以及被拒绝的追加不会改变历史。

<a id="upgrade-v0-2-1-rc-2-session-team-mode"></a>

### 按 Session 选择智能体团队

> **摘要：** Agent Teams 在新 Session 中默认关闭，并使用按 Session 保存的选择。

#### 变更

Agent Teams 随基于 base 的 profile 提供；新 Session 默认关闭。插件页不再提供独立的智能体团队开关。根 Session 的选择控制整棵子代理树中的任务工具和 Team 提示词。模型与推理等级菜单提供**使用智能体团队**开关，开启后通过根会话的 Subagent 页头入口，在同一面板中查看上方成员与下方共享任务。子会话保留导航，不显示共享任务板。

关闭 Team 保留任务和子代理。已经进入执行的任务操作继续完成；排队中的操作在开始时检查当前模式。选择在重启后仍有效。没有保存选择的历史任务板保持开启。必读事件 `team/mode` 记录选择；旧读取器会拒绝该未知事件。参见[持久化变更确认](../persistence-changes/CHANGELOG.md#2026-10-19-session-team-mode)。

#### 迁移

1. 启动每个已有 profile 一次。加载时会移除已停用的 `@deepseek-ai/dsh-experimental-agent-team-profile` 组合选项；base 与 Web 组合提供对应插件。保留 `agent-team`、`tool-agent-team` 与 `ui-agent-team` 行覆盖。自定义组合将包名 `@deepseek-ai/dsh-experimental-agent-team`、`@deepseek-ai/dsh-experimental-tool-agent-team`、`@deepseek-ai/dsh-experimental-client-ui-agent-team` 分别替换为 `@deepseek-ai/dsh-agent-team`、`@deepseek-ai/dsh-tool-agent-team`、`@deepseek-ai/dsh-client-ui-agent-team`。
2. 在根会话的模型与推理等级菜单中切换**使用智能体团队**。`/team on` 与 `/team off` 命令已移除。
3. 在根会话中确认开启后通过 Subagent 入口在树下方查看共享任务板，并提供四个任务工具。重新加载 Session，确认选择已保存。关闭后再开启会恢复已有任务。

Client 插件消费者将 `TeamActionProps` 替换为 `TeamBoardProps`；任务内容注册到 `conversation.session.header.actions.subagent.footer`，而非页头操作插槽。

<a id="upgrade-v0-2-1-rc-2-subagent-activation-options"></a>

### 子代理 activation 选项

> **摘要：** SubagentActivationSpec 直接接受任务选项，不再使用嵌套的 request 对象。

#### 变更

调用 `ctx.subagents.startActivation()` 的插件代码必须将 `prompt`、`parent` 和可选执行设置直接放在 `SubagentActivationSpec` 上。嵌套的 `request` 字段已移除。类型名称、提供方请求、取消和结果投递保持不变。

#### 迁移

1. 在每个 `startActivation()` 调用中，将 `request` 内的字段移到外层对象。已有任务对象时，将 `request: task` 替换为 `...task`；将 activation 的 `label` 和 `signal` 放在展开操作之后，以确保它们优先生效。
2. 将 `spec.request.prompt` 等读取替换为 `spec.prompt`。保持后端的 `SubagentStartRequest` 实现不变。
3. 对插件运行类型检查和委派测试，验证更新后的调用。

<a id="upgrade-v0-2-1-rc-2-subagent-service-methods"></a>

### 子代理服务方法移除

> **摘要：** 子代理服务移除 drainChildren、listChildren 和 list。

#### 变更

`ctx.subagents` 移除 `drainChildren(parent, childIds)`、`listChildren(parentSessionId, signal?)` 和 `list()`。这会影响按 id 释放驻留子代理、通过服务读取直接子级目录或枚举已注册 provider 名称的插件。

#### 迁移

1. 保留 `startActivation()` 返回的 activation，并等待其 `dispose()` 完成以释放那一次执行。旧 activation 不能释放同一 Session 后来恢复的执行。按 id 释放当前驻留子代理没有替代方法；仅在关闭整棵树时使用 `drainDescendants([root])`。`interrupt()` 停止当前工作，但保留本地 Activation。
2. 读取直接子级条目时，使用 `ctx.sessionQuery.observeSession(parentSessionId, { signal })`，读取 `observation.projections?.values.subagentCatalog`，并通过 `using` 释放观察对象。加载 Session Query 和子代理服务，并将缺失的目录投影视为不可用。递归发现继续使用 `listDescendants()`；它返回的行与直接目录条目不同。
3. 使用 `getProvider(name)` 检查已知 provider 名称。服务不再枚举全部已注册名称。
4. 根据更新后的服务声明重新构建插件，验证注册和卸载检查、指定 activation 的释放以及目录观察对象的清理。

<a id="upgrade-v0-2-1-rc-2-subagent-user-controls"></a>

### 子代理用户控制按目标 Session 寻址

> **摘要：** 子代理用户控制仅按目标 Session 寻址，重命名中断端点，并以目标 Session 权限替代 global 权限。

#### 变更

浏览器和自定义 Remote 调用方发送子代理提示词时，不再提供 `parentSessionId` 或 `mode`。`subagents/interruptByParent(childSessionId, parentSessionId, mode)` 替换为 `subagents/interruptByUser(childSessionId)`。创建祖先、历史地址、完成通知接收者和持久化 Session 数据保持不变。

两个操作都将子会话声明为 `session` 访问资源。非 owner 策略必须授予该 Session 上对应操作的权限；`global` 绑定或父会话上的绑定不授予访问权。owner 行为保持不变。模型消息仍限于同一棵子代理树，模型中断仍仅允许祖先发起。

同进程 `SubagentInterruptAuthority` 的用户分支为 `{ kind: 'user' }`。已发布的 `@deepseek-ai/dsh-subagent/internal` 入口已删除，包括宿主 prompt 适配器和工具身份标记。远程授权由 Gateway 执行。

旧提示词载荷在 `request` 内多带字段时，可以在新 Host 上解码，但须满足新的访问规则。旧中断调用因端点已移除而失败。新调用方要求新 Host。自定义客户端和宿主应一起升级；内置 Web 客户端随 Host 一起交付。

#### 迁移

1. 从子代理提示词请求中移除 `parentSessionId` 和 `mode`。保留 `childSessionId`、`requestId`、`delivery`、`content` 和可选的 `clientTimeZone`。
2. 将 `interruptByParent(childId, parentId, 'continuable')` 调用替换为 `interruptByUser(childId)`。
3. 更新非 owner 策略，在 `{ kind: 'session', id: childId }` 上授予 `subagents/prompt` 和／或 `subagents/interruptByUser` 权限。父会话到子会话的授权仍由策略显式决定。
4. 从 `{ kind: 'user' }` 中断授权中移除 `parentSessionId`。替换 `@deepseek-ai/dsh-subagent/internal` 的导入：经过认证的用户 prompt 使用 `subagents/prompt`；模型编写的消息使用 `ctx.subagents.sendMessage()`。不再提供允许任意来源的公开宿主 prompt 适配器。自定义工具通过工具描述和 `systemPrompt.context()` 提供说明，无需身份标记。历史地址和创建记录仍保留父级 id。
5. 验证获准操作目标的用户能够发送和中断，而仅获准操作父会话或 global 资源的用户在输入或取消被接纳前遭到拒绝。

<a id="upgrade-v0-2-1-rc-2-tool-executor-plugins"></a>

### 挂载工具执行器

> **摘要：** 工具执行模式从 dsh-tools 配置移至显式执行器插件。

#### 变更

`@deepseek-ai/dsh-tools` 保留工具注册和执行器选择，但加载时会拒绝已移除的 `mode` 和 `maxParallelSubCalls` 配置字段。原生和 PTC 执行分别要求 `@deepseek-ai/dsh-tool-executor-native` 或 `@deepseek-ai/dsh-tool-executor-ptc`。内置 profile 已挂载执行器，自定义组合必须添加一个。现有 `dsh-agent-tool-presentation` 选择器仍受支持，但已弃用。启用的 `tool-executor-native` 和 `tool-executor-ptc` 条目属于启动必需项；无效的执行器配置会终止启动。Web、headless 与 SDK 不再读取 `DSH_TOOLS_MODE`，均继承 base 的原生执行。

#### 迁移

1. 保留 `dsh-tools` 条目并移除其执行配置。在目标部署或预设作用域挂载一个原生或 PTC 执行器。内置 profile 的补丁应修改执行器条目，而非 `tools` 条目。
2. 把 `maxParallelSubCalls` 移到 PTC 执行器配置，并挂载兼容的 `ctx.ptcRuntime` 提供方。执行器将该服务声明为必需注入；缺少运行时会阻止启动，卸载运行时会撤回执行器。`agent-loop.maxParallelToolCalls` 和已保存的覆盖值保留原位，默认值为 `10`。循环向每个批次传入当前上限；实时修改从下一个批次生效，不再从下一个工具组生效。
3. 自定义执行器实现 `describe` 和 `execute`。程序调用方传入原始 `calls` 和 `signal`，以及可选的 `agent` 和 `log: { turn, step }`；从 `results` 读取单次结果。不属于已提交模型步骤的调用应省略 `log`。
4. 从 `@deepseek-ai/dsh-tool-executor-ptc` 导入 PTC SDK 渲染器和 `CodeRunFailedError`。用所选交互模式运行任务，确认工具结果出现在 Session 中。
5. 从 `@deepseek-ai/dsh-tools/pipeline` 导入 `ToolExecutionPipeline` 和 `executeToolBatch`。完整执行（包括单次调用）使用批次；自定义调度器直接调用 `prepare`、`dispatch` 和 `complete`。把 `@deepseek-ai/dsh-tool-testkit` 添加为开发依赖，并从该包导入工具 fixture。工具注册表主入口不再导出这些成员。
6. 从 `@deepseek-ai/dsh-tool-executor-ptc/types` 导入共享分派事件与 `ptc-mode` 消息来源声明；Client 代码使用其 `/client` 重导出。Host 策略扩展通过 `@deepseek-ai/dsh-tool-executor-ptc` 的 `import type` 获取 `PtcDispatchLog` 与 `tools/ptc-dispatch-log`。

7. 从启动环境中移除 `DSH_TOOLS_MODE`。需要 PTC 时，将以下内容保存为 `ptc.yml` 并通过 `--patch` 加载；原生执行无需 overlay。同一补丁也适用于 `--profile web` 和 `--profile sdk`；TypeScript 和 Python SDK 客户端通过 `patches` 传入其路径。确认 PTC 模式下模型只收到 `run_code`。

```yaml
- id: tool-executor-native
  disabled: true

- id: tool-executor-ptc
  disabled: false
```

```bash
dsh --profile headless --patch ./ptc.yml "task"
```

<a id="upgrade-v0-2-1-rc-2-web-fetch-private-destinations"></a>

### `web_fetch` 可以访问私有目标

> **摘要：** HTTP 抓取提供方不再拒绝非公开目标，HttpFetchProvider 也不再接受地址解析器。

#### 变更

`@deepseek-ai/dsh-web-fetch-http` 以前会解析每个主机名，以 `WEB_BLOCKED_URL` 拒绝任何 loopback、私有、link-local 或保留地址，并把连接固定到已校验地址。现在它通过已安装的代理策略和系统解析器发送每个请求，因此 `web_fetch` 可以访问 loopback、内网与云元数据主机。使用 fake-IP DNS 的 TUN 模式代理之后，抓取无需配置即可工作。

本包不再导出 `HttpFetchResolver`，`HttpFetchProvider` 构造函数只接受 `HttpFetchLimits`。

依赖该提供方阻止模型访问私有服务的部署会受影响；向 `HttpFetchProvider` 传入解析器的代码也会受影响。

#### 迁移

1. 如果模型不得访问私有目标，请限制进程的网络访问、添加拒绝这些 `web_fetch` URL 的 `tools/pre-execute` 策略，或从组合中移除 `@deepseek-ai/dsh-tool-web` 的抓取工具。
2. 把 `new HttpFetchProvider(limits, resolveAddresses)` 替换为 `new HttpFetchProvider(limits)`。如需把测试请求指向本地服务器，请把服务器地址写进 URL，而不是覆盖解析。
3. 用 `pnpm run typecheck` 确认迁移完成，且不再引用 `HttpFetchResolver`。

<a id="upgrade-v0-2-1-rc-2-webserver-index-peer"></a>

### WebServer 渲染 index 需要传入 Peer

> **摘要：** WebServer 渲染 index 时需要传入页面所代表的 Peer，`webserver/index-inject` 事件会把该 Peer 传给监听方。

#### 变更

`@deepseek-ai/dsh-host-webserver` 中 `ctx.webServer` 的 `renderIndex(html)` 与 `collectIndexInjections()` 不接收 Peer，每个 index 携带的都是 owner 的访问快照。现在它们改为 `renderIndex(html, peer)` 与 `collectIndexInjections(peer)`，`webserver/index-inject` 事件以第二个参数传入同一个 Peer，index 中的 remote-access 快照因此属于该 Peer。调用这两个方法的代码会在编译时报错；只读取表格的监听方不受影响。

#### 迁移

1. 每处 `ctx.webServer.renderIndex(html)` 与 `ctx.webServer.collectIndexInjections()` 调用都传入页面所代表的 Peer。提供给 owner 浏览器的页面传入 `ctx.connection.browserPeer`。
2. 自行 emit `webserver/index-inject` 的测试在表格之后传入一个 Peer：`ctx.emit('webserver/index-inject', table, peer)`。
3. 运行 TypeScript 构建，确认这两个方法的调用都不再报缺少参数。


## v0.2.1-rc.1

<a id="upgrade-v0-2-1-rc-1-agent-instructions-chain-budgets"></a>

### 按指令链设定 `@deepseek-ai/dsh-agent-instructions` 的 `maxBytes`

> **摘要：** @deepseek-ai/dsh-agent-instructions 的 maxBytes 分别限制每条指令链，因此同时包含两条链的基线最多可达配置值的两倍。

#### 变更

`@deepseek-ai/dsh-agent-instructions` 的 `maxBytes` 原先限制完整的工作区指令基线和每条对账消息。现在它分别限制用户全局指令链（`$DSH_HOME/AGENTS.md` 与共享 agents 根目录）和项目指令链，因此同时包含两条链的消息最多可达配置值的两倍。导出的 `loadBaselineInstructions` 与 `renderAgentInstructions` 遵循同一上限。把 `maxBytes` 当作总提示词预算设定的部署会看到更大的上限。

#### 迁移

1. 若仍须遵守原来的总量，在部署的 `cordis.yml` 或 patch 中 `@deepseek-ai/dsh-agent-instructions` 配置行里把 `maxBytes` 减半；`dsh-base` 保持 `65536`。`maxBytes` 属于基线标识，因此修改后恢复的每个会话都会收到一次完整的替代基线。

   ```yaml
   - name: '@deepseek-ai/dsh-agent-instructions'
     config:
       maxBytes: 32768
   ```

2. 启动新会话，在其会话日志中读取第一条 `source.kind` 为 `agent-instructions` 的 `user/message`：其文本不超过 `maxBytes` 的两倍，且一行 `Workspace instruction budget ...` 会指名所有被省略或截断的文件。

<a id="upgrade-v0-2-1-rc-1-subagent-control-tools"></a>

### 更新 subagent 模型选择与控制工具

> **摘要：** 自定义 subagent 组合必须更新模型选择配置，并通过主入口注册发现工具。

#### 变更

`@deepseek-ai/dsh-tool-subagent` 将 `modelSelectionSettings` 替换为 `modelSelection`，用于控制可选子级路由字段。发现功能要求每个工具作用域的一个实例设置 `modelDiscovery: true`。两个选项均默认 false。该包不导出 `/list-models` 插件。随附 Web 与 Desktop preset 为 spawn 启用两个选项，并为 fork 保持路由字段关闭；自定义 fork 工具可以启用选择。headless、SDK 和 ACP 的默认工具集保持不变。

Host 的 `/model-selection-settings` 服务在 Agent（智能体）创建时记录授权，包括在委派工具挂载前创建的 Session。子 Session 继承策略，恢复的 Session 保留策略，之后安装工具或编辑设置均不会重新采样已有 Session。没有已记录策略时，发现和显式选择只允许当前父级路由。Host 设置启用但允许模型列表为空时，会拒绝创建所有新的顶层 Session，即使未挂载委派工具；设置界面不允许保存这种组合。

`@deepseek-ai/dsh-tool-subagent-control` 一起注册 `send_message`、`interrupt_agent` 和 `list_agents`，要求 `tools`、`subagents` 和 `agents`。独立的 `/list-agents` 导出已移除。模型发现随配置该选项的委派工具实例存续，与委派提供方无关；卸载该实例会移除发现，即使其他实例仍然存在。`llm` 不可用时，发现调用会失败。

#### 迁移

1. 在自定义 `cordis.yml`、patch 或直接插件配置中，将 `modelSelectionSettings: true` 改为 `modelSelection: true`。在每个需要 `list_subagent_models` 的工具作用域中，为一个委派实例设置 `modelDiscovery: true`；同一作用域的多个发现工具所有者会注册失败。
2. 自定义组合需要用户授权其他路由时，在创建 Agent 前将 `@deepseek-ai/dsh-tool-subagent/model-selection-settings` 挂载到 Host，并提供必需的 `sessions` 和 `sessionProjections` 服务。设置启用时，须提供非空的允许模型列表。直接调用 `apply(ctx, config)` 时不再传入 Session 参数。
3. 将 `/list-agents` 配置行替换为每个工具作用域一条 `@deepseek-ai/dsh-tool-subagent-control`，已有该行时则删除它们。移除针对已停用的 `tool-subagent-list-agents` 行的 patch。禁用共享控制行现在会禁用全部三个工具；使用工具限制隐藏单个工具。
4. 创建新 Session，确认所需工具各有一份定义。用户偏好启用时，发现必须返回授权路由，否则仅返回父级路由；显式选择未授权路由的委派必须失败。卸载负责发现的实例，确认其发现工具消失。


## v0.2.1-alpha.4

<a id="upgrade-v0-2-1-alpha-4-account-notification-fields"></a>

### 更新账号通知使用方

> **摘要：** AccountBonusNotification 提供未经校验的可选元数据，并允许通知永不过期。

#### 变更

`DeepSeekAccount.getUnnotifiedBonuses()` 和 `account/getUnnotifiedBonuses` 返回的公开类型 `AccountBonusNotification` 保留 `campaign`、`amount`、`currency` 和 `grantedAt`，作为类型为 `JsonValue` 的可选元数据，不做校验。通知保留 `orderId`、`message` 和 `expiresAt`，并新增可选的 `title`。空字符串 `expiresAt` 表示通知永不过期。`orderId` 接受任意字符串，不再要求 UUID 格式。

#### 迁移

1. 使用可选元数据前先收窄类型；这些值不再保证存在或符合原有格式。展示 `message`，在 `title` 缺省时使用客户端默认标题。
2. 解析时间戳前，将空字符串 `expiresAt` 视为永不过期。确认通知时原样传递 `orderId`。
3. 更新提供者测试夹具以使用当前字段。确认非 UUID 标识、空过期时间的通知可以展示并确认。

<a id="upgrade-v0-2-1-alpha-4-model-switch-compaction"></a>

### 模型切换检查目标上下文压力

> **摘要：** 自动模型切换要求有效的目标压力预算与成功的压缩。

#### 变更

启用 `compaction-basic` 自动模式时，提供方／模型切换会在记录新请求 header 前检查目标压力。此前，主动压力检查使用上次已提交路由，并对配置或摘要失败记录警告。现在，无法解析目标容量、压力预算无效或压缩无法将历史降至阈值以下时，切换会以 `MODEL_SWITCH_COMPACTION_FAILED` 失败。这也影响目标预算无效的短会话。已完成的剪枝与之前的检查点仍保留；先前请求 header 也保持不变。

#### 迁移

1. 确保每个可选路由都有已注册的适配器，且其 `resolveModelInfo()` 声明了 `context.contextWindow`。对于缺少此元数据的中间件路由，通过适配器暴露容量，或设置 `auto: false` 仅使用手动压缩；这也会关闭自动压力压缩与溢出恢复。

2. 对于小窗口，在 `cordis.yml` 的精确提供方／模型策略下配置 `headroomTokens`。默认值为 65,536 token，必须与路由请求的输出预留共同适配窗口。对于 65,536 token 窗口与 4,096 token 的请求输出上限，下列策略会留下正数压力预算：

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       modelPolicies:
         - provider: local
           model: small-context
           headroomTokens: 4096
           maxTokens: 4096
   ```

3. 将 `local` 与 `small-context` 替换为已注册路由。策略的 `maxTokens` 限制摘要输出；目标请求自身的输出上限单独设置。解析后的保留预算必须低于触发阈值。先用短历史切换一次以验证配置，再用长历史验证压缩。切换失败时，修正所报原因后重试，或选择更大的模型。详见[包配置参考](../../packages/compaction/compaction-basic/README.md#use-this-package)。

<a id="upgrade-v0-2-1-alpha-4-session-model-selection"></a>

### Session 模型选择从下一个步骤开始生效

> **摘要：** Session 模型选择在步骤准备时固定，投影类型移至其所属包。

#### 变更

ACP（Agent Client Protocol）的模型与推理强度变更从下一个模型步骤开始生效，包括当前轮次的工具后续步骤。此前，ACP 会在整个提示词轮次中固定选择。已准备的步骤及其重试保留捕获的选择。图片准入检查准入开始时选择的路由；后续选项变更可能在步骤开始前选中另一条路由。

`AgentLoop` 拥有持久 `modelSelection` 投影，并为每个 Agent 的 `model` 属性构建一个 `AgentModel` 实例。API Session 控制器不再注册该投影。程序化恢复优先还原记录中的选择，包括尚未使用的选择，然后才回退到 `AgentOptions`。配置式 Agent-loop 恢复、headless 接管与 SDK 恢复会记录各自的部署路由；省略推理强度时，仅在路由相同的情况下保留已保存的显式强度。

插件必须在提示词组装前选定提供方、模型及可选的显式推理强度。`agent/request` 已弃用。现有监听器仍在主循环的每次请求尝试中运行，可以调整其他控制参数，但不能改变提供方或模型，也不能添加、修改或清除推理强度。未指定的强度仍在每次尝试时通过适配器默认值解析。压缩等辅助调用不会分发该事件。`installModelSelection` 现在只安装切换提示监听器；其选择参数与 `ModelSelectionRef` 已移除。

客户端投影与 Host 状态类型移至 `dsh-agent/types`；API 包不再导出这些类型。

#### 迁移

1. 在自定义 Cordis 组合中将 `dsh-session-projection` 与 `dsh-agent-loop` 一起挂载。循环构建 `agent.model`；消费方不需要独立的模型选择服务。
2. 将可变引用与选择 hook 替换为校验后的 `agent.model.select(selection)`，使用 `current()` 读取选择。在 Agent setup 中保留 `installModelSelection(agentCtx)` 以提供切换提示，并移除原来的选择参数。不要添加 `agent/request` 监听器。
3. 通过 `AgentOptions.maxTokens` 设置输出上限。其他逐请求控制参数覆盖没有替代 API；仍需要该行为时，保留现有监听器。
4. 要在程序化恢复时覆盖已保存路由，先形成配置选择，仅在路由不变且配置省略强度时保留已保存的显式强度，再在 Agent setup 回调中调用 `agent.model.select(selection)`。仅提供 `agentOptions` 时，它只为没有选择或请求记录的 Session 提供回退值。
5. 通过 `agent/pre-step.modelSelection` 传入捕获的 `Readonly<ModelSelection>`，包含已选定的显式强度；`AssembleContext.modelSelection` 携带同一选择。直接调用 `SessionReferenceResolver.prepare()` 时，将路由作为第四个参数，放在可选信号之前。
6. 要求整轮使用同一个模型的 ACP 控制器，必须等待活跃提示词完成后再更改选项。验证轮次中的变更被记录为 `model/selection`、下一个步骤使用该选择，且恢复保留尚未使用的选择。
7. 从 `@deepseek-ai/dsh-agent/types` 导入 `ModelSelectionProjection`，替换 API 包别名。`ModelSelection` 仍位于 `dsh-agent/types`。仅在实现驱动器时从 `@deepseek-ai/dsh-agent` 导入 `ModelSelectionProjectionState`；普通读取使用 `agent.model.current()`。强度值使用 `dsh-llm/brand` 中的 `ReasoningEffortId`。


## v0.2.1-alpha.3

<a id="upgrade-v0-2-1-alpha-3-plugin-engines-dsh"></a>

### 插件兼容性先读 `engines.dsh`

> **摘要：** 插件兼容性检查先读 engines.dsh，再读 DSH peerDependencies；拒绝记录改用 requirements 代替 peers。

#### 变更

在 v0.2.1-alpha.3 中，安装和 profile 启动只依据插件或组合包在 `peerDependencies` 中对 `@deepseek-ai/dsh` 和 `@deepseek-ai/dsh-*` 的声明判定兼容性，忽略 `engines.dsh`。下一版本中，包自身的 `engines.dsh` 范围单独决定结果，并忽略这些 peer；只有缺少 `engines.dsh` 时才使用 peer 规则。`workspace:` 值只在 peer 中有效；出现在 `engines.dsh` 中时视为不兼容。`engines` 不是对象或 `engines.dsh` 不是字符串时，兼容性检查无法读取清单，该包会被拒绝。受影响的是声明了 `engines.dsh`，或把 `engines` 声明为非对象值的插件作者。

插件管理器返回给客户端的 `incompatible-version` 拒绝记录 `IncompatiblePlugin`，以及 app-boot 的 `PluginCompatibility` 结果，将 `peers` 重命名为 `requirements`。按 engines 规则判定时键为 `engines.dsh`，回退到 peer 规则时键为 peer 包名。读取这些记录的代码受影响。

#### 迁移

1. 如果包声明了 `engines.dsh`，让该范围覆盖包支持的所有 DSH 版本，因为 DSH peer 范围不再放宽或收窄它。删除 `engines.dsh` 可保留基于 peer 的检查。
2. 将 `engines.dsh` 中的 `workspace:` 值替换为语义化版本范围。
3. 从 `IncompatiblePlugin` 和 `PluginCompatibility` 读取 `requirements`，不再读取 `peers`。
4. 用 `dsh plugin --profile <profile> add <package@version>` 或插件管理器安装该包确认迁移：不匹配时，拒绝信息会列出 `engines.dsh` 或对应 peer 包。


## v0.2.1-alpha.2

<a id="upgrade-v0-2-1-alpha-2-cordis-timer-wrappers"></a>

### Timer 包装函数的返回类型与资源释放

> **摘要：** Timer 包装函数的 TypeScript 返回类型为 void，释放后忽略后续调用。

#### 变更

`ctx.throttle()` 和 `ctx.debounce()` 返回的函数现在声明 `void` 返回类型。此前这些函数继承回调的返回类型，但运行时已经返回 `undefined`。使用包装函数返回值或将包装函数赋给回调类型的 TypeScript 代码可能需要更新。Host 与浏览器使用同一份 `TimerService` 实现。

调用 `.dispose()` 或释放所属 fiber 会取消待执行的工作，并使后续包装函数调用不再执行。此前已释放的 throttle 包装函数仍可能执行前沿调用；debounce 包装函数在释放后已经会忽略调用。

`@deepseek-ai/dsh-cordis-client-runner/client` 入口不再导出 `ClientTimerService`。runner 安装的是 `@deepseek-ai/cordis-plugin-timer` 中的共享 `TimerService`。

#### 迁移

1. 让 TypeScript 推断包装函数的类型，或将其调用签名声明为返回 `void`，并按需保留 `.dispose()`。
2. 在回调内部使用回调结果。对包装函数使用 await 不会等待异步回调完成。
3. 将必须执行的工作移到资源释放之前，或在活动插件中创建新的包装函数。
4. 移除从 runner 导入 `ClientTimerService` 的代码。消费插件声明 `inject: ['timer']` 并使用 `ctx.timer`；负责安装服务的代码从 `@deepseek-ai/cordis-plugin-timer` 导入 `TimerService`。
5. 运行扩展的类型检查，并验证释放后的调用既不会执行回调，也不会安排工作。

<a id="upgrade-v0-2-1-alpha-2-deepseek-account-identity-watch"></a>

### 显式订阅账号身份变化

> **摘要：** DeepSeekAccount.watch 默认不再通知 Platform 身份变化，订阅者必须显式启用。

#### 变更

公开方法 `DeepSeekAccount.watch(signal)` 原先会在资料查询首次补齐或改变缓存的 Platform 用户 ID 时发出快照。现在默认仅通知账号状态变化。通过该流刷新 `getPlatformSession()` 的插件必须显式订阅身份变化。凭证替换和登录状态变化仍会通知所有订阅者。

#### 迁移

1. 在刷新 Platform 会话或同步其用户 ID 的插件中查找 `deepseekAccount.watch(signal)` 调用。
2. 将这些调用改为 `deepseekAccount.watch(signal, true)`。只需要登录和凭证状态的账号界面订阅保持不变。
3. 确认 `getProfile()` 返回 ready 结果且用户 ID 首次出现或变化时，订阅被唤醒并重新读取 `getPlatformSession()`。重复读取同一 ID 不会再次发出身份通知。

<a id="upgrade-v0-2-1-alpha-2-deepseek-account-model-catalog"></a>

### DeepSeek 账号模型改由账号的模型列表提供

> **摘要：** DeepSeek 账号路由不再接受 models 目录；模型由账号的模型列表提供，单个模型通过 modelOverrides 调整。

#### 变更

`deepseek-account` 路由此前从 `llm-deepseek-account` 条目的 `models` 字段读取模型目录，模型页可以为账号编辑这份目录。现在该路由从账号的 `GET /models` 端点列出模型，在列表加载之前使用内置目录，单个模型只能通过 `modelOverrides` 调整；模型页不再为该路由提供编辑器。列表中的模型可以要求更新版本的 DeepSeek Harness，这样的模型会被隐藏，请求它时以 `CLIENT_UPGRADE_REQUIRED` 失败。条目中遗留的 `models` 字段，包括早先模型页编辑器保存的，会让插件在加载时报 `llm-deepseek-account: models is no longer configurable` 并停止，删除该字段之前桌面端和 Web 都不显示账号模型。没有保存过账号目录的已登录账号无需操作。

#### 迁移

1. 打开 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`，找到 `id: llm-deepseek-account` 的条目。
2. 删除其中的 `models` 字段。对改过字段的模型，只把改过的字段移到 `modelOverrides.<模型 id>` 下：

   ```yaml
   - id: llm-deepseek-account
     config:
       modelOverrides:
         deepseek-flash:
           maxTokens: 131072
   ```

3. 重启 DeepSeek Harness 并登录 DeepSeek 账号，确认模型选择器列出账号模型、模型页显示账号已登录。被列出的模型拒绝的覆盖，或指向未知模型的覆盖，会作为该账号的诊断信息显示在模型页上。

<a id="upgrade-v0-2-1-alpha-2-desktop-font-size-shortcuts"></a>

### 桌面端字号快捷键占用部分自定义组合键

> **摘要：** 桌面端字号快捷键占用了原先可用于自定义快捷键的组合键。

#### 变更

桌面端保留 `Cmd`/`Ctrl` + `=`（包括输入 `+` 的 `Shift` + `=`）和 `Cmd`/`Ctrl` + `-`，用于一起调整正文、代码和终端字号。macOS 使用 `Cmd`，Windows 和 Linux 使用 `Ctrl`。使用这些组合键的自定义绑定，包括与其重叠的双键序列，仍会保存，但不再执行。Web 端快捷键行为不变。

#### 迁移

1. 在桌面端打开「设置 → 通用 → 键盘快捷键」，找到标记为与字号快捷键冲突的自定义绑定。
2. 为该操作录制不冲突的组合键，或选择「移除」禁用其快捷键。操作的默认快捷键不冲突时，也可以选择「恢复默认」。
3. 尝试重新绑定的操作，再按 `Cmd`/`Ctrl` + `=` 和 `Cmd`/`Ctrl` + `-`。确认设置中的三组字号一起变化，并在重新打开桌面端后仍保留。

<a id="upgrade-v0-2-1-alpha-2-from-default-profile-replaces-target"></a>

### `--from-default-profile` 会替换已存在的 profile

> **摘要：** `--from-default-profile` 现在会替换已存在的自定义 profile，而不是拒绝执行。

#### 变更

此前目标 profile 已存在时，`dsh --profile <name> --from-default-profile <template>` 会以 `profile "<name>" already exists` 失败，残留的目标目录也会被拒绝。现在每次执行都会用模板的全新副本替换目标目录，然后启动它；带配置 dump flag 时则打印组合结果。原有目录会被删除，包括 `package.json` 中的依赖、已安装的 `node_modules` 和 `cordis.patch.yml`。任何大小写形式的随附 profile 名称仍不能作为目标。

受影响的是在脚本或快捷方式中重复执行该命令（例如 `dsh rescue --from-default-profile web`），并期望后续执行保留该 profile 插件或 patch 的用户。

#### 迁移

1. 要在不重置的情况下启动已存在的 profile，去掉该选项：运行 `dsh rescue`，而不是 `dsh rescue --from-default-profile web`。
2. 要在重置后保留本地修改，先复制 `$DSH_HOME/profiles/<name>/cordis.patch.yml`，执行命令后用 `dsh plugin --profile <name> add <package>` 重新安装该 profile 的插件，再恢复该 patch。
3. 确认迁移结果：执行 `dsh rescue --from-default-profile web --help` 后，`$DSH_HOME/profiles/rescue/package.json` 中没有任何依赖。

<a id="upgrade-v0-2-1-alpha-2-operator-connect"></a>

### 为非页面客户端选择交互参与模式

> **摘要：** 非页面 Client 默认不参与转发交互，并使用不带浏览器恢复的原始流。

#### 变更

非页面 Connection 安装默认 `interactions: 'none'`。该模式不打开 `$events`，也不提供 `$on()` 和代际恢复辅助方法 `$stream()`；生成的 unary 和原始流方法仍可使用。浏览器认证、既有 Cookie、共享 Peer 与恢复行为均不变，无需重新认证。

#### 迁移

1. 使用手动重定向处理，在 `GET /connect?token=<launch-token>&interactions=none` 交换 launch token。将返回的 API Cookie 放在客户端独立存储中，供 HTTP 和返回的 302 Location 所指的生命周期 WebSocket 使用；HTTP 无需等待 socket 打开。
2. 被动流调用直接使用生成的原始流方法，不使用 `$stream()`。生命周期连接关闭或 Host 重启后，重试前先重新 connect。
3. 如果调用方确实要回答转发交互，请请求 `interactions=answer`，并用相同模式安装 Connection。确认被动调用方在两个事件端点被拒绝，而回答型调用方可以订阅。

<a id="upgrade-v0-2-1-alpha-2-pi-ai-azure-provider"></a>

### Azure 提供方路由更名

> **摘要：** pi-ai 的 Azure 提供方路由从 azure-openai-responses 更名为 azure。

#### 变更

已安装的 pi-ai 目录使用 `azure` 标识 Azure 提供方，替代 `azure-openai-responses`。`azure` 路由同时包含 Responses 和 Chat Completions 模型。Responses API 标识仍为 `azure-openai-responses`，`AZURE_OPENAI_*` 环境变量名称也保持不变。使用旧提供方键的配置和模型选择无法再解析 Azure 目录。

#### 迁移

1. 在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 或其他提供配置的层中，找到 `llm-pi-ai` 配置，将 `config.providers.azure-openai-responses` 改为 `config.providers.azure`。保留原有字段及任何 `apiKeyEnv` 引用。
2. 在 `models` 中使用目录模型 ID；自定义 Azure 部署名称通过 `AZURE_OPENAI_DEPLOYMENT_NAME_MAP` 映射。混合协议目录无法为目录外的模型 ID 推断协议。显式设置路由级 `api` 会覆盖该路由所有模型的协议，并不表示选择 Azure 提供方。
3. 将显式请求及默认模型配置中的提供方改为 `azure`，继续现有 Session 时重新选择 Azure 模型。若密钥存储在旧条目下，请在“设置 → 模型”中配置新的 Azure 条目。不要修改历史 Session 事件。
4. 确认“设置 → 模型”提供 `azure` 且列出预期模型，再向所配置的部署发送一条简短请求。

<a id="upgrade-v0-2-1-alpha-2-pi-ai-model-discovery"></a>

### pi-ai 路由缺少凭据时的模型可见性

> **摘要：** 指定了凭据的 pi-ai 路由在凭据配置之前隐藏其模型。

#### 变更

通过 `apiKeyEnv` 指定凭据的 pi-ai 路由，此前在凭据缺失时也会列出配置的模型，请求随后以 `MISSING_CREDENTIAL` 失败。现在凭据解析到之前，模型发现对这样的路由返回空目录，因此桌面端和 Web 隐藏它的分组。其他凭据错误（例如密钥格式错误）仍会让模型发现失败。使用提供方原生认证或未指定凭据的路由保留配置的目录。已保存或默认的选择不在目录中时，界面显示“请选择模型”，保存的选择保持不变。

#### 迁移

1. 要使用这样的路由，请在设置 → 模型中配置密钥，或通过启动环境提供 `apiKeyEnv` 指定的凭据引用。
2. 重新打开模型选择器，确认该路由的分组出现。自定义模型发现消费者必须处理配置凭据前的空目录；列出目录不代表远端 API 已接受密钥。

<a id="upgrade-v0-2-1-alpha-2-plugin-install-over-installed"></a>

### 启用 HMR 时拒绝在已安装的插件包上再次安装

> **摘要：** 启用 HMR 时，安装已安装的包会以 already-installed 失败；升级需要先移除该包。

#### 变更

在运行 HMR（热模块替换）的 profile 中（随附的 profile 都运行 HMR），`pluginManager.installBundle(spec)` 此前会对 profile 已依赖的包运行 pnpm，并在旧版本继续运行时报告 `restart-required`。现在当 spec 指向已安装的包时，它会在运行 pnpm 之前失败，返回 `application: 'failed'` 和 `error.code: 'already-installed'`，且不修改任何 profile 文件。这里的 spec 包括带或不带版本的注册表包名、本地目录，以及保存依赖时使用的 git 或 tarball spec。重复安装同一个 spec 也会以同样方式失败，不再报告 `changed: false`。

受影响的调用方包括：通过 Host API 调用 `installBundle()` 的代码、`@deepseek-ai/dsh-api-remotes/client` 中的远端客户端，以及 agent 的 `plugin_manager` 工具（`install_bundle`）。启用 HMR 时，不能再在无法移除的已安装包（例如带有插件管理的组合包）上安装。Web 页面上官方插件的“更新”操作会自行移除该包并安装新版本。未启用 HMR 时，在已安装的包上安装仍会运行 pnpm 并报告 `restart-required`。

#### 迁移

1. 要安装已安装包的其他版本或其他位置，先调用 `removeBundle(name)`，再调用 `installBundle(spec)`。使用 agent 工具时，先调用 `remove_bundle`，再调用 `install_bundle`。移除操作会停止该 bundle 的插件，并删除其各个包的映射，因此新版本会重新建立映射，无需重启即可启动。
2. 如果代码对 `ManagementError['code']` 做穷尽 switch，需要处理 `already-installed`。
3. 确认迁移结果：再次安装该包返回 `already-installed`；执行 `removeBundle` 后，同样的 `installBundle` 调用返回 `applied` 和新的 `version`。

<a id="upgrade-v0-2-1-alpha-2-plugin-manager-view-fields"></a>

### `viewProfilePackage` 接收它打印的字段

> **摘要：** @deepseek-ai/dsh-plugin-manager/operations 的 viewProfilePackage 需要传入它打印的清单字段。

#### 变更

`@deepseek-ai/dsh-plugin-manager/operations` 的 `viewProfilePackage(dir, spec, options)` 原先打印固定的字段列表：`name`、`version`、`description` 与 `dsh`。`PackageViewOptions` 现在要求 `fields`，即 `pnpm view` 打印的清单或注册表字段，使同一查询可以读取版本列表和各版本的 peer。直接调用 `viewProfilePackage` 的代码缺少 `fields` 时无法通过类型检查，省略它的 JavaScript 调用方会让 `pnpm view` 不带字段运行。

#### 迁移

1. 传入调用原先打印的字段：

   ```ts
   import { viewProfilePackage } from '@deepseek-ai/dsh-plugin-manager/operations'

   declare const dir: string, spec: string, timeoutMs: number
   await viewProfilePackage(dir, spec, { fields: ['name', 'version', 'description', 'dsh'], timeoutMs })
   ```

2. 运行类型检查；缺少 `fields` 属性的每处调用都会被报告。

<a id="upgrade-v0-2-1-alpha-2-sdk-minimal-image-compaction"></a>

### SDK-minimal 图片读取与自动压缩

> **摘要：** sdk-minimal 默认工具清单新增 read_image，并自动生成较早上下文的摘要。

#### 变更

`sdk-minimal` 在持久 shell 和 `working_directory` 之外公布 `read_image`。上下文压力达到配置阈值时，自动压缩会额外发起模型请求，生成较早历史的摘要。完整 Session 日志仍存储为未压缩 JSONL。图片超出路由预算时会被永久替换为包含附件与路径的占位文本，以便重试请求。SDK 提示词文本不会执行 `/compact`。

固定工具名称、基准提示词大小或统计模型请求数的客户端必须考虑这些默认行为。图片读取需要适配器路由声明支持图片输入。配置与模型影响见[组合包参考](../../packages/bundle/sdk-minimal/README.md)。

#### 迁移

1. 接受新增默认能力，或将以下 patch 写入 `$DSH_HOME/profiles/sdk-minimal/cordis.patch.yml`，保留原有默认工具并关闭自动压缩：

```yaml
- id: tool-fs
  config:
    read: false
    readImage: false
    write: false
    edit: false
- id: compaction-basic
  config:
    auto: false
```

2. 启动新的 SDK 运行时。未额外配置用户插件时，模型请求包含持久 `bash` 或 `pwsh` 工具及 `working_directory`；不会发起自动摘要请求。

<a id="upgrade-v0-2-1-alpha-2-stored-credentials-precedence"></a>

### 存储的密钥优先于导出的变量

> **摘要：** 挂载存储时，已保存凭据现在优先于环境后备；随附 headless profile 不挂载存储认证。

#### 变更

早期版本会先使用导出的环境变量，再使用 `$DSH_HOME/.credentials.yaml`（默认为 `~/.dsh/.credentials.yaml`）中同名的 `refs` 条目。这适用于 `DEEPSEEK_API_KEY=… dsh`、shell 配置文件中的导出、CI 机密和容器 `-e` 值。该名字被导出期间，Models 页面无法为其保存密钥。

现在存储的条目优先。只有当文件没有为该名字存储值时，导出的变量才会生效；`$cwd/.env` 和 `$DSH_HOME/.env` 仍排在两者之后。即使该名字已被导出，Models 页面也可以保存和替换密钥。

随附的 `headless` profile 则禁用凭据存储、authorization 和 DeepSeek account 提供方。它依次使用启动环境、项目 `.env` 和 Harness home `.env`，并保持 `.credentials.yaml` 原样。已保存 API 密钥和登录凭据默认不再为 headless 任务提供认证。Web、SDK 和 ACP 保留存储。

如果某个 harness home 在 `refs` 下存储了值，而启动 `dsh` 的进程导出了同名变量，你就会受到影响。挂载了这类 home 的容器也包括在内。请求现在使用存储的密钥，而不是导出的密钥。以全新 harness home 启动、没有 `.credentials.yaml` 的 CI 作业或容器不受影响。存储凭据优先级 Agent Note 记录了原因。

#### 迁移

1. 将 `$DSH_HOME/.credentials.yaml` 中 `refs` 下的名字，与 shell、CI 作业或容器导出的变量进行比较。只出现在其中一处的名字无需处理。
2. 对同时出现在两处的名字，如果存储的密钥正是你要使用的账户，就保留它。否则，删除 `refs` 下该名字所在的行。运行中的 harness 会重新加载该文件，因此下一次请求无需重启即可读取导出的变量。
3. 对 headless 任务，导出所需密钥并运行 `dsh headless "<task>"`。要继续使用已保存密钥或登录凭据，请应用三行配置的 [headless 恢复 patch](../../packages/bundle/headless/README.md#credentials)；恢复存储也恢复已保存凭据优先。现有 profile、home 或命令覆盖可以覆盖随附行，因此核对有效组合时请查看 `dsh headless --dump-config`。
4. 确认请求使用预期账户，并在需要时确认启动进程导出了非空值。只检查名字和是否存在，不要打印凭据值。仅依赖已保存凭据的 headless 运行现在会失败；恢复存储或提供受支持的环境认证即可解决。


## v0.2.1-alpha.1

<a id="upgrade-v0-2-1-alpha-1-deepseek-model-discovery"></a>

### DeepSeek API Key 模型可见性

> **摘要：** DeepSeek API Key 模型发现要求已配置凭据。

#### 变更

`deepseek-official` 路由此前在没有 API Key 时也会列出配置的模型。现在凭据缺失时返回空目录，因此桌面端和 Web 隐藏 DeepSeek 分组。模型发现会报告凭据格式错误和凭据读取失败。已保存或默认的选择不在目录中时，界面显示“请选择模型”，保存的选择保持不变。独立的 DeepSeek 账号路由仍使用账号登录。

#### 迁移

1. 要使用 API Key 路由，请在设置 → 模型中配置密钥，或通过启动环境提供 `apiKeyEnv` 指定的凭据引用（默认为 `DEEPSEEK_API_KEY`）。
2. 重新打开模型选择器，确认 DeepSeek 分组出现。自定义模型发现消费者必须处理配置凭据前的空目录；模型列出不代表远端 API 已接受密钥。

<a id="upgrade-v0-2-1-alpha-1-desktop-test-auth-popup"></a>

### 在本地开启测试更新策略鉴权弹窗

> **摘要：** 桌面测试包需要在本地显式开启后，才能显示飞书更新策略鉴权弹窗。

#### 变更

测试包此前会在启动或手动检查更新策略未通过鉴权后提供飞书登录入口。现在所有测试鉴权弹窗默认关闭，包括手动检查和强更刷新。测试网关 Cookie 不跨重启保存。禁止登录时，需要鉴权的网关无法提供新的强更决策；需开启设置、重启并登录后才能获取。鉴权失败仍保留同一进程中已知的强更阻塞；正式环境策略请求和产品账号登录保持不变。

#### 迁移

1. 启动更新后的应用一次，在 `app.getPath('userData')/desktop/settings.json` 缺失时生成该文件。已有文件会保留，字段缺失时默认为 `false`。平台路径和错误恢复方法见[本地桌面设置](../../apps/desktop/README.md#local-desktop-settings)。
2. 如需允许飞书登录，在文件中将 `updates.allowTestAuthPopupWindow` 设为 `true`，然后完全退出并重启 Desktop。此时测试策略的未鉴权响应可以提供登录入口。不需要登录弹窗时保持默认值即可。
3. 如需再次关闭弹窗，将字段设为 `false` 并重启。启动和手动检查均不得显示飞书鉴权弹窗。更新仍会查询策略，鉴权失败不会解除已知强更阻塞。

<a id="upgrade-v0-2-1-alpha-1-experimental-package-composition"></a>

### 可选能力的显式安装与组合

> **摘要：** 可选 hooks、webhooks、工具与技能所需的显式安装、peer 依赖和配置。

#### 变更

CLI 与 Python 运行时的安装依赖不再包含 hook 桥接，CLI 也不再包含 webhook 包对。Base 与完整 Web 预设省略休眠的 Ralph 行，base 也省略休眠的徽章行。仅启用已移除行的 patch 不会插入其插件。默认活动行为、插件注册名称、工具名称与已记录的 Session 事件名称保持不变。

包归属和命名遵循[实验包策略](../../scripts/experimental-package-policy.ts)。安装与组合相互独立：安装插件包不会挂载它，必须先选择 bundle 才能配置其贡献的行。

#### 迁移

1. 将目标 profile 缺少的包与所需 peer 一起安装。Profile 禁用自动 peer 安装。例如，运行 `dsh plugin --profile web add @deepseek-ai/dsh-hooks-claude-code @deepseek-ai/dsh-hook-protocol`。Codex 桥接需要相同的协议 peer；GitHub 适配器需要同时安装 `@deepseek-ai/dsh-webhook` 与 `@deepseek-ai/dsh-webhook-github`。
2. 覆盖 bundle 的行之前先选择可用的 bundle。对于手动组合的能力，将覆盖已移除行的 patch 替换为完整插入。在预设的 `config.plugins` 中添加预设内工具及其所需服务。Host 徽章插入示例：

   ```yaml
   - insert:
       - id: skill-badge
         name: '@deepseek-ai/dsh-skill-badge'
   ```

3. GitHub review 使用适配器随附的示例，替代已删除的 CLI 示例。遵循[安装版 profile 说明](../user/guide/github-review.md)；将定制规则模块保留在 profile 内，使其导入能解析该 profile 安装的包。
4. 启动 profile，确认配置的插件激活时没有缺包、缺 peer 或缺行错误。确认预期工具或技能在目标 Agent 预设中可用。

<a id="upgrade-v0-2-1-alpha-1-instruction-home-override"></a>

### 指令加载只解析一个 harness home

> **摘要：** `agent-instructions` 行不再接受 `dshHome`；指令加载始终从 `$DSH_HOME` 或 `~/.dsh` 解析 harness home。

#### 变更

`@deepseek-ai/dsh-agent-instructions` 移除了 `dshHome` 配置字段。该插件通过 `@deepseek-ai/dsh-home-paths` 的 `resolveDshHome()` 解析 harness home，与 harness 其他消费方一致：`$DSH_HOME` 已设置且非空白时以它为准，否则使用 `~/.dsh`，并展开波浪号。

`cordis.yml`、profile patch 或 `--patch` overlay 中 `agent-instructions` 行上残留的 `dshHome` 不再有任何效果：该行会保留这个多余键，插件忽略它，指令加载跟随进程 home。其他 provider（如 `dsh-skill-filesystem`、`dsh-shell-env`）保留各自的 home 字段；本次删除只覆盖指令加载器。

#### 迁移

1. 从 `cordis.yml`、`$DSH_HOME/cordis.patch.yml`、`$DSH_HOME/profiles/<profile>/cordis.patch.yml` 以及任何 `--patch` overlay 的 `agent-instructions` 行中删除 `dshHome`。
2. 若该覆盖原本指向非默认 home，改为在进程中导出 `DSH_HOME`，让所有 harness 消费方读取同一个 home。
3. 用 `dsh --profile <profile> --dump-config` 确认 `agent-instructions` 行只剩其余字段，并确认新会话的首次请求在该文件存在时显示 `Instructions from: $DSH_HOME/AGENTS.md`（或 `~/.dsh/AGENTS.md`）。

<a id="upgrade-v0-2-1-alpha-1-job-id-identity"></a>

### 后台 job id 标识一次执行

> **摘要：** JobId 现在跨注册表生命周期标识一次后台执行。

#### 变更

job 注册表返回 `<kind>-<short-uuid>`，不再返回 `<kind>-N`；后缀是 UUID 的 16 位小写十六进制字符。运行期控制、`job/registered` 和 `job/settled` 使用同一个 `JobId`；生命周期记录不再携带 `executionId`。访问仍按所有者授权。已有 Session 历史保持原样，不会恢复其中的 job。

#### 迁移

1. 把启动结果或 `jobs.list()` 返回的原始 id 传给 `job_output` 和 `job_kill`；等待时为 `job_output` 设置 `wait: true`。移除按 kind 和序号构造 id 的代码。
2. 使用 `data.jobId` 配对 SDK 生命周期事件。移除 `JobExecutionId` 导入，以及将它映射为进程内 `jobId` 的代码。
3. 核对新 job 的注册与结算含有相同 `jobId`，后续注册表实例发放不同 id。

<a id="upgrade-v0-2-1-alpha-1-jsonl-persistence-plugin"></a>

### 通过插件挂载 JSONL 持久化

> **摘要：** JSONL 持久化使用插件命名空间导入；直接构造服务类和类类型标注需要改用持久化服务。

#### 变更

`@deepseek-ai/dsh-session-persistence-jsonl` 通过命名导出的 `name`、`Config` 和 `apply` 提供函数插件，没有默认导出。默认导入、直接构造、继承、`instanceof` 和类类型标注会受到影响。插件会保留监听器和句柄，直到移除该提供者所触发的消费者卸载完成；根作用域的并发卸载仍不保证顺序。`sessionPersistence` 服务 API、YAML 配置和存储文件保持不变。

#### 迁移

1. 将默认导入替换为 `import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'`。现有的 `ctx.plugin(JsonlSessionPersistence, config)` 调用仍然有效；将直接构造改为该挂载调用。动态导入直接使用 `await import(...)` 返回的模块命名空间，不再取其 `.default`。消费者声明 `inject: ['sessionPersistence']` 并访问 `ctx.sessionPersistence`。
2. 服务类型标注使用 `@deepseek-ai/dsh-session-persistence` 的 `SessionPersistence` 类型。将针对具体类的 `instanceof` 检查和子类改为消费该服务；具体 JSONL 类是私有的。
3. 等待插件启动完成，确认能够创建、flush 并重新打开会话。将消费者的异步清理注册到注入 `sessionPersistence` 的作用域中，以便后端卸载时等待它完成。

<a id="upgrade-v0-2-1-alpha-1-mock-messages-events"></a>

### 读取 Messages 模拟服务器的具名事件

> **摘要：** Messages 模拟流为原生 SDK 消费方发布具名 SSE 事件。

#### 变更

下一版本的 `@deepseek-ai/dsh-llm-mock-server` 在每个结构化 SSE 载荷旁发送 Messages 事件名。原生 SDK 需要这些名称才能处理消息与内容块事件。只接受无名 SSE 消息的消费方必须更新事件处理。脚本载荷、顺序、请求捕获与分片计数保持不变；刻意生成畸形 JSON 的行为仍直接发送无效数据。

#### 迁移

1. 消费具名 Messages 事件并解析其 `data` 字段。不要将流过滤为仅含无名事件。
2. 验证完整文本响应、工具调用响应和测试使用的故障行为。[模拟服务器参考](../../packages/test-support/llm-mock-server/README.md)说明了可用脚本。

<a id="upgrade-v0-2-1-alpha-1-native-subagent-bundle-tools"></a>

### 原生子代理 bundle 包含全局工具

> **摘要：** Claude Code 与 Codex bundle 添加全局委派工具，同时保留包名和行标识。

#### 变更

`@deepseek-ai/dsh-subagent-claude-code` 和 `@deepseek-ai/dsh-subagent-codex` 保留包名、bundle 选择、提供方行 ID、配置及原生认证。已选中的 bundle 现在还会把委派工具注册为 Host 全局工具，包括 minimal 在内的所有预设都可见；此前 bundle 只注册提供方。启用 bundle 后，运行中的 Agent 从下一次请求起即可看到该工具；关闭后则不再可见。

贡献的 Host 行为 `tool-subagent-claude-code` 和 `tool-subagent-codex`。后续用户层可以按行 ID 覆盖其配置或禁用状态。覆盖不会选中未选中的 bundle。预设自行注册的同名工具会为其 Agent 遮蔽该全局工具。

委派遵循共享的托管 activation API：工具返回子级 ID，完成结果通过已记录的通知发送给父 Agent。移除已废弃的 `backgroundMode` 设置；这些原生提供方仍支持 `maxDepth: provider-managed`。

#### 迁移

1. 保留已选中的 bundle 名称、提供方配置和认证。已有仅提供方的包需要在插件 → 官方中**更新**才能获得贡献工具的 bundle；按提示重启。要使用新的提供方，启用其卡片。[安装目标](../../packages/boot/plugin-manager/README.md#use-this-package)对应已发布的 DSH 版本或源码 checkout；版本字符串相同不代表旧注册表包等同于开发链接。关闭只取消选择；删除仍为独立操作。
2. 使用普通行补丁配置该工具。配置覆盖仍会替换整份配置。例如，以下补丁在保留提供方注册的同时禁用 Codex 工具：

   ```yaml
   - id: tool-subagent-codex
     disabled: true
   ```

3. 如果手动的 Host 行注册了同名工具，移除该重复行，或禁用 bundle 的贡献行。在 Session 中验证有效工具目录。
4. 插件客户端收到必填的 `BundleInfo.official` 和 `BundleInfo.availability` 字段；详情 slot 的 `PluginPackageRef` 也会收到它们。`official` 标识项目维护，`availability` 表示 `installation`、`profile` 或 `missing`，`installed` 仍表示 profile 的依赖声明。只展示已有字段的详情 slot 读取方无需修改；构造方和精确校验器必须包含新增字段。可选的 `installTarget` 标识所提供的版本及注册表或本地链接 spec。

**其他 profile。** 这些 bundle 层只插入 Host 行，因此 headless、SDK、ACP 和自定义 profile 也可以选择它们。保留提供方包而不选择其 bundle 的 profile，可以参考 Codex 或 Claude Code 示例组合相同的行。

<a id="upgrade-v0-2-1-alpha-1-new-session-generations"></a>

### 通过新会话创建新的 Agent

> **摘要：** 新会话会创建新的 Agent，不再复用已有空 Session。

#### 变更

在 Web 和 Desktop 中，新会话按当前预设定义创建新的 Session 和 Agent。此前该操作会复用工作区内已有的空 Session，因而可能保留较早的预设定义。

客户端调用 `uiWorkspace.startSession(workspaceId)` 采用相同行为。通过 `openWorkspace` 或 `connectWorkspace` 重连工作区时仍复用符合条件的空 Session。带草稿准备选项的调用保留已有复用与内容规则。已有 Agent 保留其预设组合；切换组合包后，全局可选工具会在其下一次请求时更新。

#### 迁移

1. 更改预设定义后，通过新会话创建使用当前定义的 Agent。需要保留原预设组合时，继续使用已有 Session。
2. 重连工作区的客户端集成应使用 `openWorkspace` 或 `connectWorkspace`。准备已有草稿时保留显式草稿准备选项。
3. 确认新 Agent 使用更新后的预设定义；无需重写持久化 Session 文件或 profile patch。

<a id="upgrade-v0-2-1-alpha-1-plugin-option-placement"></a>

### `dsh plugin` 选项位置

> **摘要：** dsh plugin 只在被转发的 pnpm 参数之前读取 --profile，并提供自己的帮助。

#### 变更

`dsh plugin` 只在被转发的 pnpm 参数之前读取 `--profile`，被转发的参数从它无法识别的第一个 token 开始；它还提供自己的帮助。此前它接受出现在命令行任意位置的 `--profile <name>`，没有自己的帮助，并且无论 `-h` 和 `--help` 位于何处都会转发给 pnpm。

被转发的参数以 pnpm 命令开头时，该命令之后的所有内容现在都会原样交给 pnpm，包括 `-h`、`--help` 和 `--profile`。在其他任何位置，包括位于 `--filter <selector>` 等开头的 pnpm 选项之后，`-h` 或 `--help` 都会打印 `dsh plugin` 的帮助并以 0 退出。把 `--profile` 写在 pnpm 命令或开头的 pnpm 选项之后的脚本会因 `required option '--profile <name>' not specified` 而失败，`dsh plugin --profile <name> --help` 也不再打印 pnpm 的帮助。

#### 迁移

1. 把 `--profile <name>` 移到所有 pnpm 参数之前：将 `dsh plugin add <package> --profile <name>` 改为 `dsh plugin --profile <name> add <package>`。
2. 查看某个 pnpm 命令的帮助时，把帮助选项和其他 pnpm 选项都写在该命令之后，例如 `dsh plugin --profile <name> add --help`。查看 pnpm 的总体帮助时转发 `help`：`dsh plugin --profile <name> help`。
3. 确认 `dsh plugin --help` 打印 `Usage: dsh plugin [options] [args...]`，并且第 1、2 步中的命令能够到达 pnpm。

<a id="upgrade-v0-2-1-alpha-1-python-optional-resources"></a>

### 显式下载可选 Python 运行时资源

> **摘要：** Python 运行时 wheel 的 Office 转换与内置创作环境需要显式下载。

#### 变更

Python 运行时 wheel 不包含 Office sidecar、创作解释器和库。SDK 启动不会下载这些资源。Office 操作需要显式下载；创作环境和转换引擎可以独立选择。SDK 仍打包常规 `dsh` CLI，无需系统 Node.js。

#### 迁移

1. 处理 Office 文件前调用 `deepseek_harness_runtime.download_office()`。使用内置创作环境前调用 `deepseek_harness_runtime.download_primary_runtime()`。两者复用完整缓存并返回绝对路径。
2. 离线部署时，在目标平台使用匹配的运行时发布版本准备缓存，并将其复制到该平台的部署环境。下载和启动 SDK 前，将 `DSH_RESOURCE_CACHE` 设为缓存的绝对根目录。详见运行时参考。
3. 启动 SDK 并确认所需资源可用。`deepseek_harness_runtime.resolve_office_launch_args()` 检查 Office CLI 路径，不执行下载。既有 `DSH_PRIMARY_RUNTIME` 路径仍受支持；空值禁用创作环境查询。Profile patch 可独立禁用 `skill-office`。

<a id="upgrade-v0-2-1-alpha-1-python-ptc-sandbox"></a>

### Python PTC 应用共享文件沙箱

> **摘要：** Python PTC 组合需要沙箱服务，且直接 Python 文件操作遵循已解析文件策略。

#### 变更

`@deepseek-ai/dsh-experimental-ptc-runtime-python` 需要 `sandbox` 和 `sandboxPolicy`。此前，直接 Python 文件操作不受约束，提供方拒绝显式 `sandboxPolicy` 输入。现在，它为每个程序应用共享策略，并通过 `PtcRunResult.sandbox` 报告约束情况。无法建立约束时，受限运行以 `sandbox-unavailable` 失败。

这影响选择 Python 运行时的自定义组合。已发布 profile 继续使用 Node 运行时。Python 仍限于本地 macOS 或 Linux；其配置的资源预算保持不变，仍不支持单次 timeout 覆盖。

#### 迁移

1. 在选择 Python 运行时的 `cordis.yml` 或 profile patch 中，保留已有共享沙箱服务。若尚未提供，挂载 `@deepseek-ai/dsh-sandbox-local` 和 `@deepseek-ai/dsh-sandbox-policy`，以及后者所需的 `@deepseek-ai/dsh-session-projection` 服务。参见 Python 运行时要求（[English](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-alpha.2/packages/experimental/ptc-runtime-python/README.md#use-this-package), [中文](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-alpha.2/packages/experimental/ptc-runtime-python/README.md#use-this-package)）。
2. 为无 Agent 调用设置共享 `sandbox-policy` 行的 `mode` 和 `workspaceRoot`。默认模式是 `read-only`；`workspace-write` 允许工作区写入。PTC 工具调用使用 Session 的已解析策略和目录。不要新增 Python 专用沙箱设置。
3. 直接服务调用方使用 `runtime.run(runtime.resolve(request))`；仅在需要显式覆盖时传入可信 `sandboxPolicy`。面向模型的 `run_code` 通过现有审批流程为一次调用扩大权限，不改变嵌套工具的权限，也不自动重放程序。
4. 验证程序在 `workspace-write` 下可以写入预期工作区、写入工作区外时失败，并返回 `result.sandbox.mode` 和 `result.sandbox.enforcement`。在 `read-only` 下，直接文件写入失败。将 `sandbox-unavailable` 与文件操作被拒绝区分处理，修复本地沙箱安装后再重试。

<a id="upgrade-v0-2-1-alpha-1-session-title-adapters"></a>

### 准备自定义标题路由

> **摘要：** 自定义标题路由要求注册适配器，并按递增顺序排列推理强度。

#### 变更

模型生成的会话标题通过 `ctx.llm.prepareCall()` 准备请求。仅通过 `llm/stream` 中间件提供标题路由的组合还必须注册适配器。自定义适配器必须将可选推理强度从低到高排列，而不是使用任意显示顺序。标题策略通过配置函数选择首个条目。现有具体 `prepareCall()` 输入仍然有效。

#### 迁移

1. 通过 `ctx.llm.registerAdapter()` 注册标题路由。回放组合可配置现有 `llm-replay` 插件的 `providers` 列表。
2. 在适配器的模型元数据中，将 `reasoning.efforts` 按可选强度从低到高排列。回放模型的 `reasoningEfforts` 使用同一顺序。配置默认值保持独立于列表顺序。路由没有可选控制时省略推理元数据。
3. 生成标题，确认 `session/title-llm-request` 记录了所选强度，且提供方标题已保存。不含该可选字段的现有 Session 记录仍可读取。

<a id="upgrade-v0-2-1-alpha-1-session-title-provider-strategy"></a>

### 迁移会话标题提供方

> **摘要：** 会话标题提供方直接注册、拥有自己的策略设置，并只共享准备好的执行。

#### 变更

`@deepseek-ai/dsh-session-title-llm` 不再导出 `registerSessionTitleLlmProvider`、`generateSessionTitleWithLlm` 或 `SessionTitleLlmMessageSelector`。`SessionTitleLlmConfig` 现在只包含执行控制（`maxInputBytes`、`maxOutputTokens`、`timeoutMs` 以及可选的 `provider`/`model` 对）；`targetWords` 与 `targetCjkCharacters` 已移入各提供方自己的 `Config`。各提供方拥有自己的系统指令、消息封装、标题解析、推理选择与输出解释，直接通过 `ctx.sessionTitle.register()` 注册，并调用 `executeSessionTitleLlm(ctx, config, request, providerId, { system, input, messageSeqs, selectReasoningEffort })`。该函数返回组装后的内容块、终止结束原因与所用模型路由。`SessionTitleProviderRequest` 新增可选的 `currentTitle` 快照。

#### 迁移

1. 把 `registerSessionTitleLlmProvider(...)` 调用替换为直接 `ctx.sessionTitle.register({ id, automatic, generate })`；保持相同的 `id` 与节奏。
2. 在 `generate(request)` 中构建自己的系统提示词与用户输入，传入 `selectReasoningEffort` 函数，然后用 `{ system, input, messageSeqs, selectReasoningEffort }` 调用 `executeSessionTitleLlm`。
3. 拒绝 `tool-calls` 或 `max-tokens` 终止结束原因与工具调用块；从文本块派生标题。
4. 当策略需要保留已接纳的提供方标题时读取 `request.currentTitle`；任何标题被接纳前该值为缺省。
5. 生成一次标题，确认保存的结果以及确切的 `session/title-llm-request` 记录。

<a id="upgrade-v0-2-1-alpha-1-ssh-helper-launch"></a>

### SSH helper 与 PTC 启动配置

> **摘要：** SSH 和 Node PTC 配置改用显式启动模式，SSH 客户端要求使用匹配的协议 2 helper。

#### 变更

自定义 SSH 组合必须一起更新 `cordis.yml` 和已安装的 helper。`dsh-ssh` 将顶层 `node`、`bootstrapPath` 和 `bootstrapHash` 替换为 `launch`，并要求 SSH 协议 2。`dsh-ptc-runtime-node` 将 `nodeExecutable` 和 `bootstrapPath` 替换为 `launch`。连接的 `nodeExecutable` 和 `bootstrapPath` getter 替换为 `ptcLaunch`。

#### 迁移

1. 使用脚本 helper 时，将 `node`、`bootstrapPath` 和 `bootstrapHash` 移入 `launch: { kind: node-script }`。`helper`、`helperHash`、`host` 和 `workspace` 保持原位置。安装匹配的 helper 脚本并更新 `helperHash`；配置了 bootstrap 时，一起更新该文件及其摘要。
2. 使用打包后的 helper 时，解压完整发行包，设置 `launch: { kind: executable }`，将 `helper` 设为可执行文件的远端绝对路径，将 `helperHash` 设为 `manifest.json` 中该文件的摘要。
3. 在组合现有的 JavaScript 配置中，通过 `launch: ctx.ssh.ptcLaunch` 配置远端 PTC 提供方。显式配置本地 Node worker 时，使用 `launch: { kind: 'node-script', executable: previousNodeExecutable, bootstrapPath: previousBootstrapPath }`。省略本地启动配置时，仍选择当前进程的运行时。
4. 启动配置好的 profile，执行一次远端文件读取、进程命令和 PTC 调用。出现协议或摘要不匹配时，需要一起更新已安装的 helper 及其配置。参见 SSH 部署要求。

<a id="upgrade-v0-2-1-alpha-1-subagent-activations"></a>

### 将委派迁移到受管理的子 agent activation

> **摘要：** 受管理的子 agent activation 替代前台与 Job 后台委派、相关配置键和已发布的进程内驱动包。

#### 变更

`@deepseek-ai/dsh-tool-subagent` 移除了 `backgroundMode`、`enableRunInBackground` 和模型参数 `run_in_background`。每次委派现在都会在接纳子 agent（智能体）后返回 `{ kind: 'activation', subagentId }`，运行时通过父级完成通知交付最终答案。前台结果和 `{ kind: 'background', jobId }` 结果已移除；子 agent 不再通过 `job_output` 或 `job_kill` 收集结果或停止。

已发布的 `@deepseek-ai/dsh-subagent-in-process-driver` 包被移除。本地提供方通过 `prepareContinuable()` 提供创建输入，由子 agent 服务拥有执行过程。Spawn 和 Fork 子级可以接收后续消息；组合了持久化和 Session 查询服务时，结算后也能接收。外部提供方只执行一次，不接受后续消息。

#### 迁移

1. 从 `cordis.yml`、配置文件补丁和覆盖文件中的 `tool-subagent` 配置项删除 `backgroundMode` 和 `enableRunInBackground`。保留提供方和其余配置。例如：

   ```yaml
   - name: '@deepseek-ai/dsh-tool-subagent'
     config:
       provider: spawn
       toolName: subagent
   ```

   本地工具委派需要 Session 持久化。将其与[子 agent 服务及提供方](../../packages/subagent/subagent/README.md#use-this-package)一起组合。

2. 从工具调用中删除 `run_in_background`，并将结果消费方改为读取 `subagentId`。收集完成通知，替代前台输出或 Job 结果。组合了相应控制工具时，使用 `interrupt_agent` 停止当前执行；`send_message` 仅用于本地子级。

3. 对于必须等待结果的宿主代码，将 `ctx.subagents.start()` 或 `startContinuable()` 替换为 `startActivation()`，并选择调用方投递。以下示例假设服务已组合且父 agent 在线：

   ```ts
   import type { Agent } from '@deepseek-ai/dsh-agent'
   import type SubagentRuntime from '@deepseek-ai/dsh-subagent'

   async function collect(subagents: SubagentRuntime, parent: Agent, signal: AbortSignal) {
     const activation = await subagents.startActivation({
       provider: 'spawn',
       label: 'Review changes',
       request: { parent, prompt: [{ type: 'text', text: 'Review these changes.' }] },
       signal,
       delivery: 'caller',
     })
     const result = await activation.result
     await activation.dispose()
     return result
   }
   ```

   调用方投递不会发送父级完成通知。`result` 在清理结束后结算，包含 `output`、`stopReason` 以及可选的 `structured` 和 `diagnostic` 值；将结果视为成功前先检查 `stopReason`。发布后，启动信号不再控制取消：保留回执，通过 `dispose()` 取消该次 activation。`dispose()` 单独报告清理失败，不替换已捕获的执行结果。

4. 删除驱动包依赖及其导入，包括 `startInProcessRun`。挂载现有的 Spawn 或 Fork 提供方，并按上例调用服务。自定义本地提供方按[提供方 API](../../docs/subsystems/subagent.md)实现 `prepareContinuable()`；没有替代的独立驱动包。

   外部提供方保留 `start()`，但每次返回的 `SubagentRun.id` 必须在运行时内跨父级、提供方和本地 Session 保持唯一。为每次执行生成新的 id，替代父级独立计数器。

   使用 `dsh-subagent-dsh-sdk` 时，将单独配置的 `dshBin` 运行时更新到支持 `session/wait` 的版本。 目录配置按照[工作目录迁移指南](#upgrade-v0-2-1-alpha-1-working-directory)调整。

5. 确认委派返回 activation 结果变体，完成通知包含最终答案，且调用方投递返回结果而不添加该通知。确认本地子级在完成后仍可列出，外部子级不支持继续执行。

<a id="upgrade-v0-2-1-alpha-1-subagent-preset-composition"></a>

### 通过 preset 配置子 Agent 组装

> **摘要：** Subagent 的 persona 与 toolFilter 配置由 Agent Preset 组装替代。

#### 变更

`dsh-tool-subagent` 拒绝 `persona` 与 `toolFilter` 配置。新的 `SubagentStartRequest` 和提供方能力声明也不再暴露这两个字段。进程内 spawn 通过 `agentPreset` 选择 preset，其 persona 与工具来自该 preset 的插件。fork 继承父方 preset，不能独立改变 persona 或限制工具。模型与推理强度选项保持不变。

出货的 `standard`、`ptc` 和 `cordis` 委派工具不再隐藏 `schedule_*` 工具。委派调用方仍会收到已有的执行拒绝。历史子 Session 的 descriptor 在恢复时仍应用其 persona 与工具限制。

#### 迁移

1. 从 profile patch 和自定义 preset 的 `dsh-tool-subagent` 行中移除 `persona` 与 `toolFilter`。同步从程序化调用方和提供方能力声明中移除这两个字段。
2. 对于 spawn，定义包含 `dsh-persona` 和所需工具插件的 Agent Preset，再将委派工具的 `agentPreset` 设为其 id。使用 `allowedAgentPresets` 向父模型开放多个已声明 preset。preset 选择插件组合，不提供替代的逐子级工具名过滤器。
3. 对于 fork，移除覆盖并接受继承的组合。如果任务需要不同组合，使用带 preset 的 spawn；它不继承父方对话。
4. 启动新 Session 并委派任务，确认子级使用所选 preset 的 persona 与工具。已有持久化子 Session 无须手动修改。

<a id="upgrade-v0-2-1-alpha-1-team-direct-inbox"></a>

### Agent Teams 消息使用目标收件箱

> **摘要：** Agent Teams 移除待投递消息数量限制，并停止投递历史排队消息。

#### 变更

实验性 Agent Teams 插件将新消息直接发送到目标 Agent 收件箱，不再保留独立的 Team 邮箱。`send_message` 仅返回 `{ "sent": true }`，不暴露消息 ID，也不返回 `accepted` 或 `queued` 状态。接收成功不表示模型已处理消息，也不保证同步刷新到存储。失败的发送不会保留以供重试，显式重发也不会去重。

配置键 `maxPendingMessagesPerMember` 已移除。历史 `team/message/queued` 和 `team/message/delivered` 记录仍可读取，但升级前尚未投递的排队消息永远不会被派发。成员名单与任务状态仍然持久保存。

#### 迁移

1. 升级前，让待投递的 Team 消息完成投递，并确认目标已收到。升级后，显式重发仍需处理的未投递消息；先检查目标历史，避免重复。不要编辑历史 Session 记录。
2. 从 `cordis.yml` 或覆盖配置中 `@deepseek-ai/dsh-experimental-agent-team` 插件的配置移除 `maxPendingMessagesPerMember`。没有替代的 Team 队列限制；`maxMessageBytes` 仍限制包含发送者标识的完整消息大小。
3. 更新所有读取 `send_message` 结果的调用方，改为读取 `sent` 而非消息 ID 或投递状态，并显式处理发送错误。不要把发送成功视为目标工作已完成。`ctx.agentTeams.sendMessage()` 服务仍返回 `messageId`。
4. 启动启用 Team 的 profile，向其他成员发送消息，确认工具返回 `{ "sent": true }` 且目标收到消息。投递语义参见[包参考](../../packages/team/agent-team/README.md#use-this-package)。

<a id="upgrade-v0-2-1-alpha-1-terminal-command-labels"></a>

### 终端命令标签

> **摘要：** 自定义 TerminalBlock 消费者必须为横向溢出的命令行提供本地化的无障碍名称。

#### 变更

`@deepseek-ai/dsh-client-ui-primitives` 的 `TerminalBlockLabels` 要求提供 `commandLine(line: number): string` 格式化函数。此前，调用者不提供命令行的无障碍名称。现在，每条横向溢出的命令行使用这个名称标识可通过键盘聚焦的分组；能够完整显示的行（包括折行后的行）不会增加 Tab 停靠点。这会影响渲染 `TerminalBlock` 的自定义 UI 插件。

#### 迁移

1. 为传给 `TerminalBlock` 的每个 labels 对象添加 `commandLine`。参数是原始命令文本的行号，从一开始。
2. 通过插件的语言字典返回本地化名称，例如“命令第 1 行”。名称与原始命令文本分开保留。
3. 重新构建插件。确认长命令可通过键盘聚焦并使用方向键滚动，短命令或折行后的命令则不会增加 Tab 停靠点。

<a id="upgrade-v0-2-1-alpha-1-tool-presentation-mode"></a>

### 选择原生或 PTC 工具呈现方式

> **摘要：** 工具呈现方式仅接受 native 或 ptc；混合的 both 模式会被拒绝。

#### 变更

`@deepseek-ai/dsh-tools` 和 `@deepseek-ai/dsh-agent-tool-presentation` 的 `mode` 字段仅接受 `native` 或 `ptc`。`both` 值会被拒绝。这也影响 `DSH_TOOLS_MODE=both`，该环境变量通过随附的 profile 补丁提供工具配置。

`native` 将可见工具公开为直接函数调用。`ptc` 公开 `run_code`，程序通过生成的 SDK 调用可见工具。同一应用中的不同 agent preset 仍可使用不同模式。

#### 迁移

1. 在 `cordis.yml`、profile 的 `cordis.patch.yml` 或自定义覆盖文件中，将 `mode: both` 替换为用于直接调用的 `mode: native`，或用于程序调用的 `mode: ptc`。
2. 将 `DSH_TOOLS_MODE=both` 替换为 `DSH_TOOLS_MODE=native` 或 `DSH_TOOLS_MODE=ptc`。若需按 preset 选择，请改为更新该 preset 的 `@deepseek-ai/dsh-agent-tool-presentation` 行。
3. 将调用 `ctx.tools.presentAs('both')` 的代码改为选择 `native` 或 `ptc`。在 PTC 程序中，将调用保留在 `run_code` 内；不要将 SDK 函数名称作为模型的直接工具调用发出。
4. 启动受影响的 profile，确认配置可加载。原生请求公开获准的直接工具；PTC 请求公开 `run_code` 及其 SDK 说明。

<a id="upgrade-v0-2-1-alpha-1-web-listener-trust-config"></a>

### Web 监听与信任配置迁移到 `webStartup`

> **摘要：** Web profile 用 `webStartup` 取代 `webRuntime` 服务与 `web-runtime` 行的 `trustedHosts` 配置，并拒绝通配监听地址。

#### 变更

Web profile 不再提供 `webRuntime` 服务，`web-runtime` 行也不再声明 `trustedHosts` 配置值。仍注入 `webRuntime` 的 profile、overlay 或 `--patch` 文件会等待一个永不挂载的服务，读取 `ctx.webRuntime.trustedHosts` 的表达式则会求值失败，导致必需的 Connection 无法启动。

`web-startup` 行提供唯一的 `webStartup` 服务，携带本次调用的 `--trusted-host` authority；`connection` 行通过 `ctx.webStartup.trustedHosts` 读取它们。监听 host 现在也必须是本机网卡的一个具体 IPv4 或 IPv6 地址：`host: 0.0.0.0`、`--host ::` 及其他未指定地址都会在加载时被拒绝，因为绑定所有接口会把端口暴露到网络。

#### 迁移

1. 将所有需要调用信任的行的 `inject: [webRuntime]` 换成 `inject: [webStartup]`。
2. 将 `ctx.webRuntime.trustedHosts` 表达式换成 `ctx.webStartup.trustedHosts`，并删除已不存在的 `ctx.webRuntime.lanAddresses`。
3. 按 `webStartup` 改写 `connection` overlay，并把原先由 `web-runtime` 行携带的 `trustedHosts` 值并入其表达式。patch 会整体替换所匹配行的 `config`，因此必须完整重述该配置；数组值的 `!!js` 表达式要写成带引号的标量：

   ```yaml
   # before
   - id: connection
     inject: [webRuntime]
     config:
       trustedHosts: !!js "['app.internal', ...ctx.webRuntime.trustedHosts]"
   # after
   - id: connection
     inject: [webStartup]
     config:
       trustedHosts: !!js "['app.internal', ...ctx.webStartup.trustedHosts]"
   ```

4. 将通配 `host` 换成本机网卡的一个具体地址。所绑定的 IP 会被 Host 栅栏直接接受，无需 `--trusted-host`；代理或 DNS authority 仍需显式配置。
5. 使用迁移后的 overlay 启动：`dsh --profile web --patch ./extra.yml --no-open` 必须打印 `dsh web:` URL 行并正常服务。仍在等待 `webRuntime` 的行会让必需的 Connection 保持 pending 并报告激活失败；被拒绝的 `host` 会在加载时失败。`dsh --profile web --patch ./extra.yml --dump-config` 可在启动前打印组合后的 patch。[Web 组合包 README](../../packages/bundle/web-app/README.md)说明这些行。

<a id="upgrade-v0-2-1-alpha-1-working-directory"></a>

### 迁移工作目录配置与工具展示

> **摘要：** Session 工作目录替代内置 cwd 配置，工具展示元数据也会在嵌套 PTC 调用中生成。

#### 变更

下一版本移除 loop 的内置 `{{cwd}}` 提示词变量，以及 `@deepseek-ai/dsh-subagent-acp` 和 `@deepseek-ai/dsh-subagent-dsh-sdk` 的 `cwd` 配置键。自定义提示词模板保留未解析的 `{{cwd}}` 时，会在模型请求发出前失败。Session 当前执行目录作为必需的 user context 提供，并与原始 `Session.header.cwd` 分开持久化。

新子代理使用启动请求中显式提供的 `cwd`，未提供时捕获父代理的当前目录。已有进程保留各自的目录。切换执行目录不会改变原始项目，也不会授予额外写权限。

工具 `output.presentationMeta` 也会在成功的嵌套 PTC 调用中运行。投影仅假设原生顶层调用的作者需要调整实现。投影异常会使该次嵌套调用以 `ToolOutputError` 失败；程序读取的规范值与模型内容不变。

#### 迁移

1. 在 home、profile 或本次调用的 `personaSuffix` 配置，以及 preset 的 `suffix` 字段中，移除引用 `{{cwd}}` 的目录语句，保留其他文本。suffix 变为空时省略或清空该字段。[工作目录服务](../../packages/session/working-directory/README.md)负责提供目录上下文。
2. 从 profile patch 中的 ACP 与 DSH-SDK 子代理 provider 行移除 `config.cwd`。为单个子代理选择目录时，在其[启动请求](../subsystems/subagent.md)中传入 `cwd`。改变父代理执行目录时，先调用 `working_directory({ cd: "/absolute/project" })`，再启动子代理。
3. 在相关 Session 中调用 `working_directory({})` 并确认报告的目录。启动一个不带目录覆盖的子代理并检查其执行目录；子代理需要另一个 checkout 时，显式提供启动 `cwd`。仅用 `Session.header.cwd` 读取原始项目标识或权限根目录，当前目录操作使用工作目录服务。
4. 保持自定义 `output.presentationMeta` 投影纯净，并从调用参数和规范结果返回可用于 JSON 的元数据。分别执行原生调用和嵌套 PTC 调用，确认记录的元数据指向操作的实际目标，同时不改变调用结果。

动态上下文 provider 会在请求准入时再次求值，晚于 pre-step 监听器与路由准备。返回当前状态，不依赖每个步骤只求值一次。对已注册上下文的转换应在其 provider 内完成；准入刷新会替换缓存文本，同时保留仅由组装添加的上下文，以及已接纳的系统提示词、工具 schema 与变量。


## v0.2.0-rc.2

<a id="upgrade-v0-2-0-rc-2-account-sign-in-errors"></a>

### 账号登录错误码

> **摘要：** 账号登录传输失败现在报告 no-response，而非 network。

#### 变更

`SignInErrorCode` 新增 `no-response`。当 fetch 在返回 Response 前失败（包括单次请求超时）时，`account/getState`、`account/startSignIn` 和 `account/watch` 返回的账号状态报告此代码。这些失败此前报告 `network`。HTTP 响应错误仍报告 `network`；授权尝试到期仍报告 `expired`。

#### 迁移

1. 在账号 API 或 `@deepseek-ai/dsh-deepseek-account` 的客户端中，为 `SignInAttemptView.errorCode` 的校验器和穷尽处理逻辑添加 `no-response`。
2. 对 `no-response` 提示检查网络。对 `network` 保留通用失败处理；该代码也涵盖 HTTP 和账号详情获取失败。
3. 确认客户端接受 `errorCode: 'no-response'` 的登录失败状态并提供重试，同时 HTTP 错误响应仍使用通用失败处理。

<a id="upgrade-v0-2-0-rc-2-bundled-python-tests"></a>

### NumPy 和 pandas 上游测试需要独立环境

> **摘要：** 内置 NumPy 和 pandas 不包含其上游测试套件。

#### 变更

Desktop 和 Python SDK 运行时分发包此前包含 NumPy 和 pandas 测试目录。内置分发包现在裁剪这些目录，因此导入其测试模块或运行其完整上游测试套件的脚本需要独立安装环境。数据处理、Office 创作、`numpy.testing`、`pandas.testing` 和 `pandas._testing` 仍然可用。

#### 迁移

1. 如果脚本导入 `numpy.*.tests` 或 `pandas.tests`，请在独立 Python 环境中安装原始 NumPy 和 pandas 分发包及其上游测试依赖。请将该环境放在 Harness 托管运行时目录之外，升级会替换托管目录。
2. 使用该环境的解释器运行受影响的脚本或上游测试套件。仅使用库功能或保留的 testing 辅助 API 的脚本无需修改。
3. 确认先前失败的测试模块导入及相关脚本均可在独立解释器中成功运行。随包版本记录在[运行时锁文件](../../scripts/primary-runtime/lock.json)中。

<a id="upgrade-v0-2-0-rc-2-primary-runtime-python-aliases"></a>

### 自定义 Python 运行时别名必须指向同目录解释器

> **摘要：** 自定义 primary-runtime payload 的 Python 解释器别名必须支持目录迁移。

#### 变更

在 macOS 和 Linux 上，`DSH_PRIMARY_RUNTIME` 之前接受指向 payload 外部或经过其他链接的解释器链接。现在，payload 校验要求 `dependencies/python/bin/python` 或 `python3` 的链接直接指向同目录的普通解释器文件，文件名由 `runtime.json` 中 Python 的主版本号和次版本号决定，例如 `python3.12`。普通命令文件仍受支持，包括 Python wheel 中分发的文件。Windows 不变。

#### 迁移

1. 对于自定义 payload，将版本化解释器保留在 `dependencies/python/bin/` 中，并让 `python` 和 `python3` 以该文件名为目标建立相对链接。[运行时准备说明](../../packages/skill/tool-workspace-dependencies/README.md)列出了必需的目标与输出参数。
2. 复制准备好的资源时保留相对链接。使用 Node `fs.cp` 时设置 `verbatimSymlinks: true`；wheel 构建器必须将命令展开为普通文件，因为 pip 不会还原链接。本机构建冒烟检查要求准备好的资源目录保留两个别名。
3. 确认 `readlink` 对两个别名都只返回同目录解释器的文件名，再将 payload 移离构建目录，将 `DSH_PRIMARY_RUNTIME` 指向新目录，验证 `load_workspace_dependencies` 和返回的 Python 命令均可成功执行。

<a id="upgrade-v0-2-0-rc-2-remove-runtime-invariants"></a>

### 运行时不变式插件被移除

> **摘要：** 运行时不变式注册表包和每个包的 `./invariant` 子路径导出均被移除。

#### 变更

在 v0.2.0-rc.2 中，`@deepseek-ai/dsh-invariants` 提供 `ctx.invariants` 服务，`@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-agent-loop` 等 workspace 包发布向该服务注册检查的 `./invariant` 配套插件。`sdk-minimal` profile 挂载其中五行，id 为 `invariants`、`session-invariant`、`agent-invariant`、`scope-invariant` 和 `agent-loop-invariant`。

下一版本不再发布 `@deepseek-ai/dsh-invariants`、`InvariantRegistry`、`InvariantInstaller`、`InvariantFailure`、`InvariantError`，也不再发布任何 `<package>/invariant` 子路径。`sdk-minimal` profile 不再包含这五行。`credentials/reference-updated`、`credentials/record-updated`、`authorization/settled` 和 `llm/adapters-updated` 的发出方会隔离并记录每个监听器失败，包括 `code: 'INVARIANT'` 的错误，不再重新抛出。

引用已移除模块的 `cordis.yml`、patch 或 overlay 无法加载该模块。指向上述五个 `sdk-minimal` id 之一的 patch 会记录 `patch: entry <id> not found`。导入已移除模块或符号的 TypeScript 代码无法编译。

#### 迁移

1. 从 `cordis.yml`、`$DSH_HOME/profiles/<name>/cordis.patch.yml` 和 `--patch` overlay 中删除 `name` 为 `@deepseek-ai/dsh-invariants` 或以 `/invariant` 结尾的行。
2. 删除指向 id `invariants`、`session-invariant`、`agent-invariant`、`scope-invariant` 或 `agent-loop-invariant` 的 patch 条目。
3. 从 `package.json` 依赖中移除 `@deepseek-ai/dsh-invariants`，并删除对它和 `<package>/invariant` 子路径的导入。依赖上述四个发出方重新抛出 `INVARIANT` 失败的插件，必须通过自己的通道报告该失败。
4. 确认：`dsh` 启动该 profile 时没有模块未找到错误或 `patch: entry ... not found` 警告，`tsc` 不再报告缺失的模块或导出。

<a id="upgrade-v0-2-0-rc-2-schedule-bundle-retired"></a>

### “自动化任务” bundle 已移除

> **摘要：** “自动化任务”可选 bundle 已移除；Web 组合自行挂载 Schedule。

#### 变更

在 v0.2.0-rc.2 中，在插件管理页开启“自动化任务”会把 `@deepseek-ai/dsh-experimental-schedule-bundle` 追加到 `$DSH_HOME/profiles/<name>/package.json` 的 `dsh.profile.bundles`。该 bundle 插入 `time-context`、`schedule` 和 `ui-schedule` 三行。

下一版本移除该 bundle。`@deepseek-ai/dsh-web-app` 在每个 Web profile 中挂载 `schedule` 和 `ui-schedule`，`standard`、`cordis` 和 `ptc` preset 声明时钟读数和四个 `schedule_*` 工具；`minimal` 两者都不声明（[详情](../subsystems/schedule.md)）。

加载 profile 时会从其 `dsh.profile.bundles` 中删除 `@deepseek-ai/dsh-experimental-schedule-bundle` 并重写 `package.json`；其他 manifest 字段保持不变。已存储的任务和投递记录仍保留在磁盘上并继续使用。

#### 迁移

1. 用每个受影响的 profile 启动一次 `dsh`，无需手动编辑。由其他工具写入的 profile 目录需要自行从 `dsh.profile.bundles` 删除该条目。
2. 保留 `cordis.patch.yml` 或 `--patch` overlay 中针对 `schedule` 和 `ui-schedule` 的覆盖项；Web 组合包含这两行。顶层针对 `time-context` 的覆盖项不再匹配任何行，因为时钟行属于 preset（[time-context](../../packages/context/time-context/README.md)）；请删除它。
3. 确认：`dsh.profile.bundles` 不再列出该 bundle，插件管理页不再显示异常的“自动化任务”条目，且侧栏显示“自动化任务”并列出之前存储的提醒。

<a id="upgrade-v0-2-0-rc-2-subpath-plugin-display-manifest"></a>

### 子路径插件改读 `<子路径>/icon`，不再读 `<子路径>/package.json`

> **摘要：** 子路径插件不再从导出的 <子路径>/package.json 读取展示文本和图标，改用 locale meta 和 <子路径>/icon。

#### 变更

在 v0.2.0-rc.2 中，插件管理页和设置页会在包导出 `my-plugins/search/package.json` 时，通过它读取 `my-plugins/search` 这样的子路径插件：`name` 和 `description` 补全缺失的 locale 字段，`icon` 提供行图片。子路径不是包，因此下一版本不再为它读取任何 `package.json`。其标题和描述只来自 `my-plugins/search/locale/*.json`，图片来自导出的 `my-plugins/search/icon` 资源。包根插件保留 `package.json` 文本和 `icon`；省略 `icon` 时，导出的 `./icon` 提供图片。受影响的是导出子路径 `package.json` 的包作者。

#### 迁移

1. 将子路径清单的 `name` 和 `description` 移到子路径 locale 文件的 `meta.title` 和 `meta.description`，并导出这些文件，例如 `"./search/locale/*.json": "./locale/search/*.json"`。
2. 用图标导出替换子路径清单的 `icon`，并发布其目标文件：

   ```json
   {
     "exports": { "./search/icon": "./assets/search.svg" },
     "files": ["assets/search.svg"]
   }
   ```

3. 删除 `./search/package.json` 导出及其文件。
4. 在 DSH 仓库中运行 `pnpm run verify-package-meta`，或打开插件管理页，确认子路径行显示标题、描述和图片。


## v0.1.7-rc.2

<a id="upgrade-v0-1-7-rc-2-schedule-optional-bundle"></a>

### Schedule 移入“自动化任务”可选 bundle

> **摘要：** Web 组合不再包含 Schedule 的三行；改由“自动化任务”可选 bundle 插入。

#### 变更

在 v0.1.7-rc.2 中，`@deepseek-ai/dsh-web-app` 以 `disabled: true` 包含 `time-context`、`schedule` 和 `ui-schedule` 三行。在插件管理页或手动开启 Schedule，会向 `$DSH_HOME/profiles/<name>/cordis.patch.yml` 或 `--patch` overlay 写入按 id 定位的覆盖项，例如 `- id: schedule` 加 `disabled: false`。

下一版本从 Web 组合中移除这三行。插件管理页“官方”分组中的“自动化任务”，即 `@deepseek-ai/dsh-experimental-schedule-bundle`，负责插入它们。每个安装都自带该 bundle，默认关闭。

按 id 开启 Schedule 的 profile 升级后会失去 Schedule：loader 警告 `patch: entry schedule not found`（`time-context` 和 `ui-schedule` 同理），`schedule_*` 工具和自动化任务页面消失，已存储的提醒不再投递。已存储的任务和投递记录仍保留在磁盘上。

#### 迁移

1. 打开插件管理页，在“官方”分组中找到“自动化任务”并开启。开关会把 `@deepseek-ai/dsh-experimental-schedule-bundle` 追加到 `$DSH_HOME/profiles/<name>/package.json` 的 `dsh.profile.bundles`；手动维护的 profile 需自行添加该条目。
2. 保留为 `schedule`、`time-context` 或 `ui-schedule` 设置其他字段的覆盖项，例如 `deliveryHistoryDays`；bundle 插入这些行后它们重新生效。只设置 `disabled: false` 的覆盖项已无作用，可以删除。
3. 确认：重启 `dsh web`，检查启动日志中这三个 id 不再出现 `patch: entry ... not found` 警告，且侧栏显示“自动化任务”并列出之前存储的提醒。

<a id="upgrade-v0-1-7-rc-2-transcript-view-legacy-normal"></a>

### 旧值 `normal` 的工作步骤展示改为“详细”

> **摘要：** 旧值 ui-chat.transcriptView: normal，以及非 Desktop Web 中未设置的值，改为按“详细”而非“标准”展示。

#### 变更

Host 设置 `ui-chat.transcriptView` 对应设置 → 通用设置 → 工作步骤展示。在 v0.1.7-rc.2 中，客户端把旧保存值 `normal` 按 `standard` 展示；设置缺失、为 `null` 或无效时，所有客户端都使用 `standard`。

从下一版本起：

- 保存的 `normal` 在 Desktop 和 Web 中均按 `detailed` 展示，磁盘中的保存值不会被改写。
- 设置缺失、为 `null` 或无效时，非 Desktop Web（npm 安装的 `dsh web`）按 `detailed` 展示；Desktop 仍使用 `standard`。
- 已保存的 `compact`、`standard`、`detailed` 和 `verbose` 保持不变。

依赖旧读取方式的用户会看到运行中轮次的过程组正文直接展开，而不是收起的摘要。

#### 迁移

1. 如需保留原有展示，打开设置 → 通用设置 → 工作步骤展示并选择“标准”。客户端会把 `standard` 保存到 `ui-chat.transcriptView`，此后的默认值变化不影响该值。
2. 确认：发起一个调用工具的轮次，检查其过程组显示收起的摘要和实时任务详情。
