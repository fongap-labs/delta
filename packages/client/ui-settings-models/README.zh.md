---
description: 模型设置页面：自定义 API 配置、API 密钥管理和模型列表。
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-models

[English](README.md) | 中文

## 概述

dsh-client-ui-settings-models 提供模型设置页面：用户配置自定义 API 地址与密钥，并编辑模型列表。页面将已声明路由、设置文档与脱敏凭据状态合并为同一快照。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

分区标题与说明在提供商列表上方组成一组。模型展开字段的组间距大于标签与控件间距，模型列表操作沿用统一的控件圆角尺度。

保存凭据或自定义提供方时保留已选模型。用户可在 composer 中选择可用模型。


打开模型设置可查看已配置的自定义 API 路由。每个路由有一个编辑器；添加操作只打开自定义 API 表单。关闭编辑器只放弃当前草稿。

设置地址无效的已配置路由仍会显示诊断、编辑和删除入口。仅当自定义 API 命名空间可用时才显示添加操作。保存被拒绝时，编辑器保持打开并展示 Host 诊断。

应用设置并关闭编辑器后，当前提供商、settings 与凭据快照就绪时才显示保存状态。打开任一行的编辑器、添加提供商和打开移除确认都会等待该刷新。新打开的 Models 区域或页面加载失败后的重试会等到 ready 快照后才挂载编辑器。后台刷新期间，只要编辑器仍挂载，已打开的草稿就会保留用户的修改；页面加载失败或提供商被移除可能关闭编辑器。


### API 密钥

API 密钥输入框通过 `autocomplete="new-password"` 请求浏览器不要自动填入已保存的登录密码。可编辑的草稿非空时，显示与会话密钥遮罩一致的眼睛按钮：**显示密钥**展示当前输入，**隐藏密钥**重新遮住输入。修改或清空输入后会重新遮住密钥。已保存密钥以 Host 生成的脱敏预览作为占位文字；实际输入值保持为空，完整密钥不进入 Client。提供方未提供预览时，仅显示使用已保存密钥的提示。本地提供方的[预览规则](../../credentials/credentials-local/README.zh.md)保留部分识别字符和 Unicode 码点数。已保存密钥隐藏显示按钮，并阻止复制和剪切。键入或粘贴会整项替换，Backspace 或 Delete 会暂存整项删除。已保存凭据从不读入输入框。原生密码框不提供剪切；可选中后按 Backspace 清空草稿，或显示明文后再剪切。

编辑器只有一个 API 密钥输入框。键入的密钥经 credentials.set 以只写方式保存；profile 没有引用时会从路由标识派生 ROUTE_API_KEY。profile 只保存引用，不保存密钥值。

编辑器使用脱敏 `CredentialInfo` 选择已保存凭据的占位文字或环境检测，不显示凭据来源标签。快照刷新会更新打开的编辑器，无需单独探测。提示从不接收凭据值，也不改变字段的可写性。

### 编辑提供商

保持已保存掩码不变会保留现有 API 密钥。替换或清空密钥会暂存对应的凭据写入或删除，直到点击保存。密钥通过现有凭据服务处理；设置写入失败时编辑器保持打开并显示可操作的诊断。

profile 中已保存的地址会作为端点占位符。自定义 API 表单要求填写 HTTP 或 HTTPS 地址。

收起的「自定义设置」折叠区包含 API 地址、重试策略和模型列表，以及自定义路由的显示名称与 API 协议。Profile headers 仍由 cordis.patch.yml 或 Cordis 配置管理，不在模型设置页编辑。API 标识创建后固定，因为它是路由键和凭据引用名称的来源。

自定义 API 路由可在同一折叠区编辑 retryPolicy。重试策略默认沿用继承配置；用户可选择仅重试临时错误或持续重试所有错误，并配置错误码、重试次数和退避参数。


拖动模型的排序手柄可调整它在当前提供商内的位置，也可以聚焦手柄后使用上下方向键。保存会保留顺序，取消会放弃修改。移动时，每个模型的参数、已展开选项和未完成的容量输入都会随模型保留。整行拖拽预览及遵循减少动态效果设置的行动画，与工作区排序共用基础组件；前后插入标记沿用相同样式。行距与相邻拖放区域共用同一个间距值，行间空白也可接收放置。

展开「自定义设置 → 模型选项」可编辑自定义 API 模型。窄行优先显示模型 ID，宽行同时显示 ID 与显示名称。输入类型及可选上下文、输出容量始终属于各自模型行。

自定义 API 模型行可编辑路由适配器的 reasoningEfforts 设置。模型选择器只提供该模型已配置的推理等级；保存前会校验协议要求。

pi-ai 容量字段为空时，上下文窗口显示 `1M`，最大输出 token 数显示 `128K`。这些提示使用十进制 K/M 单位；保留空值会继续继承适配器配置。提供方级默认值可能与提示不同。

### 新增与删除提供商

**添加 API** 打开唯一的自定义 API 表单。表单要求唯一 API 标识、HTTP(S) 地址、受支持的协议和至少一个模型；Gemini 路由还要求 API 密钥。profile 通过 settings.mutate 写入，用户提供的密钥则单独交给凭据服务保存。



### 扩展 slot

本分区在 src/client/slot-contract.ts 声明两个扩展席位：settings.models.provider-card 用于路由卡片扩展，settings.models.footer 用于页面级扩展。本页不提供账号登录或提供商选择席位。


-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

模型标识与容量字段共用列，窄卡片中字段纵向排列。每个提供商编辑区在滚动边缘保留取消与保存操作组，聚焦控件与该操作组保持避让。

页面只持有脱敏后的描述符，从不持有完整设置分区：因此每次编辑都以 `settings.mutate` 路径操作落到已存分区上——每个改动字段一次 set、每个清除字段一次 unset、删除提供商行则一次 unset。

### 校验

键入的 API 密钥按其自身字段判定：去除首尾空白后必须非空，且每个字符都必须是可打印 ASCII（`[\x21-\x7E]`），这正是 HTTP 头值能够携带的字符集——与 `@deepseek-ai/dsh-credentials` 中的 `normalizeApiKey` 互为镜像，此处复刻是因为源平面拆分禁止导入它。与粘贴的 `NAME=value` 环境行一致或包裹在匹配引号内的值，会作为同样的格式失败被拒绝。空 id、重复 id、空显式名称以及不可读、非正数或小数的容量都会在任何写入之前失败。重试字段来自命名空间发布的 `retryPolicy` schema：每个 union 分支是一种模式，数字字段成为输入框，其整数步长、最小值和最大值按 schema 检查，字符串列表成为错误码勾选列表，嵌套对象成为折叠区，其他类型的字段不显示。标签、提示、错误消息和错误码名称是本页面拥有的文案；没有标签的字段显示其 schema 键名。`@deepseek-ai/dsh-llm` 中 `resolveRetryPolicy` 在字段上限之外还强制执行两条规则：初始延迟不大于最大延迟、错误码不重复，出于同样原因在此复刻，因为 `llm-deepseek` 对它拒绝的实时策略只记录警告。卡片按字段写入策略，因此未修改的继承字段保持继承。DeepSeek 的 `models` 是一个按值整体替换的数组：编辑器先显示继承的有效行，直到第一次模型编辑把完整数组物化进用户层，重置则取消该覆盖。

### 并发与凭据

每次 settings 写入都携带卡片当前的 `revision`，因此来自另一个标签页或外部 `cordis.patch.yml` 编辑的并发写入会以 `settings/conflict` 被拒绝。settings 提交后，卡片会在存储凭据前采纳返回的脱敏用户子树与 revision，因此失败的凭据阶段只重试该阶段。删除只会在 profile 指名本页派生的 `<ROUTE>_API_KEY` 目标时移除已配置且可写的凭据，然后 unset 该 profile；两个操作都幂等。加载完成后，页面订阅转发的 `settings/document-updated`、`credentials/reference-updated` 与 `llm/adapters-updated` 属主事件，以及本地 `connection/reset`，因此外部编辑无需轮询即可收敛。

并发的 `ModelsSettingsStore.load()` 调用会在当前刷新发布 ready 或 error 快照后 resolve，包括读取已被后续刷新取代的调用。旧响应不能发布快照或完成等待中的调用；快照订阅者同步发起的刷新负责等待中的调用。预期的 Remote 失败仍作为快照诊断展示，当前读取的意外拒绝则会拒绝所有等待中的调用。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖设置底座、本页所合并的 seam 与设计依据。

- [ui-settings](../ui-settings/README.zh.md)——本页所依赖 scope 与 schema 服务所在的领域底座。
- [settings](../../settings/README.zh.md)——持久化用户设置 seam 及其文件提供方。
- [credentials](../../credentials/README.zh.md)——本页写入密钥所经的凭据引用 seam。
- [llm](../../llm/README.zh.md)——本页所配置提供商所在的适配器注册表。
- [Web 配置平面](../../../.agents/notes/archived/architecture/2026-07-30-web-config-plane.md)——手写编辑器的设计依据。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供商请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制定义编辑器的字段覆盖范围与本页的触达范围；它们是当前包约束，不是设置路线图。

- **卡片只编辑 API 密钥与精选折叠字段**：高级适配器配置仍留在 cordis.patch.yml；编辑器未展示的字段会保留。
- **凭据清理范围刻意保持狭窄**：删除一行时，仅当其引用与页面派生的 `<ROUTE>_API_KEY` 目标完全一致，才会清除已配置且可写的凭据。自定义引用、环境凭据与无法识别的目标会保留，因为该行无法证明自己拥有它们。
- **自定义 API 路由由 llm-pi-ai 提供**：本页只创建自定义 API 适配器支持的路由；其他模型适配器仍可由明确装配它们的 DSH 组合使用。
- **询问覆盖 OpenAI 兼容、Anthropic Messages 与 Gemini API 端点**：OpenAI 协议接受标准 `data` 数组或富信息 `models` 对象，Anthropic 与 Gemini 则使用各自的原生模型列表路由；其余协议会报告自己无法被询问，其模型需手工填写。
- **未声明的存活路由无处渲染**：未附带可配置提供方声明即注册的路由没有 settings 地址；它在各选择器中仍然可见，但不会出现在本页的行里。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
