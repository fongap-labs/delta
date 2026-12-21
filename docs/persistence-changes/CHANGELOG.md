---
description: "按日期记录会话持久化类型变更及兼容性确认。"
kind: persistence-change-changelog
---

# 持久化变更记录

本时间线按日期倒序排列。每条记录保留兼容性决策和验证证据，并对应同 ID 的机器 schema 快照。

## 2026-12-21-context-source-kinds

### 概述

新增 latest-reminder 与 plugin-reference 两种 user 消息来源，均为宿主侧上下文插件在真人输入之后追加的 user 角色消息。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-context-source-kinds
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-11-side-chat-return-source"
    after: "9f1e0377c463d5b0bcbfd03feceb185fbc1a3f9292349fdc95187c37a7f4df94"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-11-side-chat-return-source"
    after: "4b5c9bc00d1a2127a0016612b5e1228a33162af8bf479ffc4f777c32a141c79b"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-11-side-chat-return-source"
    after: "fc78dbd77be10cbec7453bd05335b4ead29d5faabd5dab93264056d839765e46"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-11-side-chat-return-source"
    after: "776a0b66cc7acee9ff513942cf7fbdfef6c9b380c04c46183d23b07d408c9df8"
    decision: same-version
```

### 兼容性

旧读取方把未知来源当作普通用户文本处理，不会丢失或误解已有事件；本轮没有字段删除、重命名或类型收窄，因此选择同版本兼容（same-version）。

### 验证

node scripts/delta-task-verify.mjs --validate 通过；pnpm run verify-persistence-changes 通过；相关包测试（latest-reminder 14/14、plugin-manager 含 plugin-reference 15/16，唯一失败为符号链接权限）。

### 开发备注

无。

## 2026-12-11-side-chat-return-source

### 概述

Side Chat 结果回传把新的 `side-chat-return` 来源变体加入 user 消息源组，新增 `action` 字段，标题请求的消息联合也随之扩展。本记录确认该扩展可在同一 Session 版本内读取。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-11-side-chat-return-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-08-permission-approval-modes"
    after: "f0c88d8bc32579e46cc56648e6b7a772808f6352b4730d0fa1789b664c295b0c"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-08-permission-approval-modes"
    after: "2f7aa654e6063f76e7701662abd86aa03c0f06ed67b071f183451b72737c4d47"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-08-permission-approval-modes"
    after: "140a78b9e780e9c96ab84966bc75bcfef3a8c9ee843548f3d4341bb1384d2b51"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-08-permission-approval-modes"
    after: "c5edb9294599e3281d69dcf38709245ccb0e2ccee854bbd8bb30f97e4343389b"
    decision: same-version
```

### 兼容性

旧读取器读取新记录时，`side-chat-return` 仍是 `kind: "user"` 的消息来源，来源 JSON 原样保留；`action` 只被 Side Chat 界面用于区分发送到主会话与引导主会话，旧构建没有该功能时按普通用户消息呈现，历史、回放与恢复语义不变。新读取器读取旧记录时 `action` 缺失，按普通用户消息处理，不推断回传语义。标题请求的消息数组只是多出该来源变体，其余分支保持可读，因此保留 Session 版本。

### 验证

由 `pnpm run persistence-changes --record` 生成声明与 schema 快照后，持久化变更记录、目录与 schema 校验通过；Session Controller 与 ui-chat 套件此前已通过。

### 开发备注

无。

## 2026-12-08-permission-approval-modes

### 概述

为三级权限及审批授权新增的会话事件更新持久化目录，同时记录 dev 已包含但此前未入目录的 Side Chat 事件和事件来源变体。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-08-permission-approval-modes
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-06-v4-schema-history"
    after: "6d19d904061aab1c636790132b261827e305c1be802c3a582e488b7771a6513c"
    decision: same-version
  - root: "event:approval/decided"
    previous: "2026-09-11-initial"
    after: "0fcd6ca422d3570cca784e90ef8c66c9f54d832ca33e804cfc85d03a580ef4a4"
    decision: same-version
  - root: "event:approval/mode"
    previous: null
    after: "b0956f191c64e6277876b66b88a90a390eddfddaf3aa7563ecda3792ec208ca8"
    decision: same-version
  - root: "event:approval/policy"
    previous: "2026-09-11-initial"
    after: "e2a5591dbebfafb6ca6a6b2f5e41d40fc0aee2a2f78f6c162874293eaa663050"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-06-v4-schema-history"
    after: "ba16ffeb96a9e95612a3ea4bb1ff7e1a555a36b4c12fb97cf5e0fdda39e2c404"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-06-v4-schema-history"
    after: "7f2ffae1edcf17c8dfe26b02e78d93f30f390813e89171b8c387a94e71e44074"
    decision: same-version
  - root: "event:side-chat/context-mode-changed"
    previous: null
    after: "123eba6ccd53a63c0060feeebe9e72de2618e8a8b7655288a9f0201810843918"
    decision: same-version
  - root: "event:side-chat/created"
    previous: null
    after: "9c7b1ec595a8cf46f1acec6dec0825152088654cd6ff89f911909e771b29e137"
    decision: same-version
  - root: "event:side-chat/promoted"
    previous: null
    after: "03e5454fd7faa04980458ad94592187bb0d5f72b05d511728fdc649144daa3e9"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-06-v4-schema-history"
    after: "7e857efd29a8d0c890bad2950d6c18c8c3522b0399b0d604c33b68fd2eba2d48"
    decision: same-version
```

### 兼容性

Side Chat 事件根与来源变体已存在于 dev，本记录补齐其持久化目录；保留旧 approval/policy 的读取，本次扩展按 same-version 处理。

### 验证

持久化变更记录和目录校验、配置目录校验、Cordis 目录校验、子系统页面校验均已通过；12 个权限相关 Vitest 文件中的 176 项测试全部通过。浏览器端 E2E 未运行。

### 开发备注

无。

## 2026-12-06-v4-schema-history

### 概述

补齐当前 V4 Session schema 的未登记变化，并同步生成目录与 schema 清单。这是历史记录对账，不更改写入器、读取器、现有日志或 Session 格式。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-06-v4-schema-history
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-19-cua-input-notices"
    after: "dd37a917b6ac97043b5615530302a2c0ab6a65d8589ea412028e9671f08d4fd8"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-19-cua-input-notices"
    after: "0baf50992c04ba0a65e9d2704a472c328f496836f75a8a31ac9eaa0629bf1958"
    decision: same-version
  - root: "event:feedback/message-delete"
    previous: "2026-09-11-initial"
    after: null
    decision: same-version
  - root: "event:feedback/message-put"
    previous: "2026-09-11-initial"
    after: null
    decision: same-version
  - root: "event:feedback/record"
    previous: "2026-09-11-initial"
    after: null
    decision: same-version
  - root: "event:hook/invoked"
    previous: "2026-09-11-initial"
    after: null
    decision: same-version
  - root: "event:hook/result"
    previous: "2026-09-11-initial"
    after: null
    decision: same-version
  - root: "event:session-log-deepseek/delivery-accepted"
    previous: "2026-09-11-initial"
    after: null
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-19-cua-input-notices"
    after: "744afc8c3a2685e93dd95d926a515138631e3c78130c096b8e1fd755d9d2b537"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-19-cua-input-notices"
    after: "a651701ea77829cb2471c7e7cac96a11bc5a06340fb7d30ea0464d771b097dc6"
    decision: same-version
```

### 兼容性

当前 SessionHeader.version 仍为 4。当前 SessionEventMap 不再声明 feedback/message-delete、feedback/message-put、feedback/record、hook/invoked、hook/result 和 delivery marker 根；冻结的 V3 事件词汇与 V3→V4 转换仍保留这些历史事件。迁移代码对已识别事件保留原事件与载荷，相关目录迁移测试覆盖 feedback/record 与 delivery marker。消息来源检查只要求对象包含非空 kind，并拒绝已退役的 plugin 包装；不会解析来源的其他字段，来源 kind 和附加 JSON 会原样保留。新增来源形态及可选 principal 元数据因此不改变 V4 读取语义。此次对账没有新的写入格式转换，Session 格式仍为 V4。

### 验证

已运行 gen-persistence-catalog.ts --check，生成目录与当前源码一致；doc-standard.spec.ts 通过 16 项测试。persistence-changes.ts --check --json 在补记前报告本条记录中的未登记类型差异。V3→V4 来源、可忽略事件及 JSONL 目录迁移测试尝试启动，但工作区缺少 @js-temporal/polyfill，Vitest 未能加载测试；这些行为测试仍须由本仓库 PR CI 执行。

### 开发备注

无。

## 2026-12-05-goal-task-budgets

### 概述

Goal 的 goal/change 事件新增版本 2 快照，包含可选的累计输出 token、工具调用与活跃执行时间上限；每次后续写入都保留完整 Goal 快照。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-goal-task-budgets
baseline: false
changes:
  - root: "event:goal/change"
    previous: "2026-09-11-initial"
    after: "e347c309d1a105d2a663b0de4631864f4dd64db59e3fc0f0f47e9c08baf19388"
    decision: same-version
```

### 兼容性

Session V4 文件头和事件封装不变。新读取器继续严格读取不含预算的版本 1 历史事件，并只在版本 2 分支接受预算字段；不支持的版本会显式报错。仅支持版本 1 的旧 Delta 读取器可能拒绝含版本 2 事件的新日志，不能把它当作版本 1 重解释。没有配置预算时，Goal 行为保持不变。

### 验证

Action Worker 中央 Delta 预算测试包已随 PR #2323 的 CI run 47367175067 全部通过，覆盖版本 1/2 解码、累计 token/工具/时间回放、缺失 token 用量和未配对轮次的 fail-closed。Delta 包级回归测试已加入本次变更，尚待本仓库 PR CI 执行。

### 开发备注

无。

## 2026-11-19-cua-input-notices

### 概述

新增 cua-held-inputs 和 cua-inputs-released 来源标识，使用现有 notice 形式和文本内容。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-19-cua-input-notices
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-18-cua-activity-context"
    after: "41b562e6d6c59ac22c023d14fa1ae878bfb4573fe1b1dcb021e58ac2ee6bf049"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-18-cua-activity-context"
    after: "8ecc75abd481f9eadd4bbe834120662d870e07d0ecc889e8631b03be5089e710"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-18-cua-activity-context"
    after: "64b6ec45d21f5aed32624819c44ba5c918bbe11ca9c464496d9dbe0606dcb829"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-18-cua-activity-context"
    after: "b9bcecf9562bc66102dad311fff56c8c0e694d39afa17b39f87a7b88992011c8"
    decision: same-version
```

### 兼容性

保持 Session 格式 V4。新读取器保留此前所有来源种类和事件字段。已发布的 V4 读取器允许用户或开发者消息使用非空的未知来源种类，保留其元数据和文本，并已支持 notice 摘要。收件箱排队消息和已记录的标题请求消息使用相同的来源对象。这两个种类描述输入状态；恢复或派生 Session 不会重放原生输入，也不会重新建立持有状态。事件判别字段、文件头、消息角色和既有来源含义均不改变。

### 验证

pnpm run test packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts：12 项测试通过。7 个定向 headless/TypeScript SDK CUA 快照、发行配置 cua-mcp 的预期输出、Web CUA 回放及 Python SDK 回放通过。CUA 行为测试覆盖持有提醒入日志、暂停后确认的释放提醒，以及迟到旧提醒的移除。

### 开发备注

无。

## 2026-11-18-cua-activity-context

### 概述

记录模型请求前收到的 macOS 窗口活动提醒。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-18-cua-activity-context
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-21-system-section-admissions"
    after: "41586248fbed6edc749e789f57533377519bb1f5941f8a53149a31e4a3a984d7"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-21-system-section-admissions"
    after: "54588f397f0f084fbde634df6be453defaf348a21fdbec869031951f2d9974d8"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-21-system-section-admissions"
    after: "9a8fdf1cc2efb1e06832a5191db0636146cd6f073cc4acc61d6ff8fa813def9f"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-21-system-section-admissions"
    after: "94e41fc6c2fc24fb9dd979f52c2842d385a89ea92ad9ae52315b6420f523f00d"
    decision: same-version
```

### 兼容性

cua-activity 增加来源判别值，不修改已有消息载荷。已发布的 V4 读取器保留未知来源的元数据和消息正文，当前读取器继续接受已有来源。活动提示属于 user 角色的参考上下文，不增加控制事件，因此 Session 格式版本保持不变。

### 验证

已发布的 V4 来源测试覆盖 user 和 developer 消息。cua-native 和 cua-ptc 回放覆盖模型请求前记录的活动提醒。

### 开发备注

无。

## 2026-11-17-action-card-decision-event

### 概述

新增 action-cards/decision 事件，记录操作卡片的关闭和卡片种类的进度，取代原来的实验性插件记录。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-17-action-card-decision-event
baseline: false
changes:
  - root: "event:action-cards/decision"
    previous: null
    after: "492fa1aa4c50b0476e236570fe9865de7959d2a4eeffc044ec47dcedf02909ec"
    decision: same-version
```

### 兼容性

在同一会话格式版本内新增一个根。已有日志不含此事件，仍然有效；早于此变更的读取端遇到含此事件的日志会拒绝，与所有读取时必需的事件一致。此前写下的决定仍是可忽略的 plugin:action-cards/decision 记录，actionCards 投影继续读取它们，已关闭和已创建的卡片保持原状态。只有用户操作卡片或卡片种类记录进度时才追加此事件。它不发给模型；向模型报告决定的状态通知是单独的 user/message 事件。

### 验证

pnpm exec vitest run packages/interaction/action-cards packages/extensions/creation-recommendations packages/extensions/plugin-recommendations：110 个测试通过，包括投影读取旧插件记录的用例。

### 开发备注

无。

## 2026-11-13-workspace-root-change

### 概述

新增 workspace-root/change 事件，它记录 Host 对 Session 目录的一次移动。working-directory/change 的内容不变，不再有写入方。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-13-workspace-root-change
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: null
    after: "025f11632cd02aaecc23a46c3b5bf43b9009d88293ed9b35ccbc1139d73334dc"
    decision: same-version
```

### 兼容性

新读者依据 workspace-root/change 设置 Session 的目录，并忽略 working-directory/change。这改变了已存储的 working-directory/change 的含义：早期读者把当前目录移到它记录的目录，本读者让 Session 留在原始项目，或留在最近一条 workspace-root/change 的目录。该事件既记录模型的 cd，也记录进入工作树，两者无法区分；而消费方以 Session 的目录限定写入，所以模型选择的目录不能成为这条边界。进入过工作树的 Session 在原始项目中恢复，通过 enter_worktree 回到工作树。下一次请求的上下文向模型报告该目录。从未移动的 Session 不含这两种事件，旧读者照常读取。旧读者不认识 workspace-root/change，它不带 ignorable 标记，所以旧读者在解码该行时拒绝含有它的日志，不会重建出缺少这次移动的目录。

### 验证

pnpm exec vitest run packages/session/working-directory/tests：29 个测试通过，包括回放位于项目之内与之外、Host 移动之前与之后、以及没有来源元数据的 Session 中的已存储 working-directory/change 事件，它们都不移动目录。pnpm exec vitest run packages/session/session-format-catalog/tests/catalog.spec.ts：拒绝读者词汇表之外的必需事件类型。

### 开发备注

无。

## 2026-11-09-sdk-prompt-time-zone

### 概述

新增 sdk-user 消息来源：SDK prompt 在不带 rpcId 的 user 来源上记录可选的规范化 clientTimeZone。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-09-sdk-prompt-time-zone
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-05-timeline-priority-notice"
    after: "5509e694e7b11c54a7b7b1730ad09fd46986a1aeaa45a713a69b9247f5861efb"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-05-timeline-priority-notice"
    after: "53538b9e2b974a81f1248a4505482f8ab5c91bdf59b24cb3bd8e908bf8dd278e"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-05-timeline-priority-notice"
    after: "5d8b5283839b93371885639068f7df86ab6d3134faf186456bdd4f4bdcb42260"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-05-timeline-priority-notice"
    after: "3a34ff4c0c404f4b674b06d4d567953b4dee24c35dd72b03ee5b89553326bb3a"
    decision: same-version
```

### 兼容性

kind 仍为 'user'，字段可选，因此所有既有 Session 日志都不变；没有可用时区的 SDK prompt 仍写入与之前相同的 { kind: 'user' } 来源。写入方在提交前规范化时区，请求准备阶段仍拒绝非规范值。当前读取方读取旧日志时，SDK prompt 上没有 clientTimeZone，与之前一样报告时区不可用。早于本更改的读取方忽略不带 rpcId 的 clientTimeZone，同样报告时区不可用；已记录请求的模型可见时间上下文从其自身记录的事件回放，不从来源重新计算。该字段不进入任何模型请求：provider 适配器只读取模型可见的消息内容。SESSION_FORMAT_VERSION 不变。

### 验证

pnpm exec vitest run packages/sdk/server/tests/time-zone.spec.ts packages/context/time-context/tests：SDK prompt 持久化规范化后的显式或采样时区，采样时区不可用时不写该字段，原生命令不记录时区，不带 rpcId 的 user 来源向时间上下文提供其时区；全部测试通过。

### 开发备注

无。

## 2026-11-05-timeline-priority-notice

### 概述

记录用户添加或取消紧急优先级时的时间线通知。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-05-timeline-priority-notice
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-27-retry-control-input"
    after: "f5d843edb0eeef61c9f5328599d5f92b61112b7710b0310b043196b15b390d64"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-27-retry-control-input"
    after: "7ee5a828196d9e4b1672f94f977e68f37125da4297c23029dd682823c09e12fd"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-27-retry-control-input"
    after: "4ee17e4219bd5fab6148ec0a8b3ec0fb939edb8f211374cf779bc8135ef9bed2"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-27-retry-control-input"
    after: "fb6a6e338625067ac582f55dde412a583040cd738bb8fc6820cb0b941c59f05a"
    decision: same-version
```

### 兼容性

已有消息保留原有来源和含义。时间线通知包含普通文本和来源标签。未加载时间线的读取方可保留未知来源并读取文本，无需应用任务更新。时间线将任务树、报告和讨论保存为会话日志中可忽略的 `plugin:timeline/*` 记录。未加载时间线的读取方会跳过这些记录。

### 验证

时间线优先级测试验证仅用户修改紧急优先级时才排入通知。进程恢复测试验证写入进程意外退出后仍可恢复时间线状态。

### 开发备注

无。

## 2026-11-02-team-task-owner-names

### 概述

为持久化 Team 任务快照增加可选的 ownerName，在认领或重新分配时与 ownerId 一起记录，并在结束归属时一起清除。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-02-team-task-owner-names
baseline: false
changes:
  - root: "event:team/task"
    previous: "2026-09-11-initial"
    after: "bca0f9cb63d8620b6954bb045b07bb07cb557513a7f0e2e177f5e87f704e7ba7"
    decision: same-version
```

### 兼容性

当前读取方接受没有 ownerName 的已有任务载荷，直接显示 ownerId，不改写或回填历史日志。新任务记录保留相同的 ownerId 授权和第 2 版任务语义。旧 Team 投影使用严格任务 schema，会拒绝包含 ownerName 的记录，保留最后的有效任务并报告投影失败，不会静默误读归属。Session 格式版本保持不变。agentTeam 投影状态版本保持为 7：缺少 ownerName 的第 7 版检查点仍可复用，后缀回放保留后续任务事件中的名称。第 6 版检查点仍从事件重建。

### 验证

聚焦的 Agent Teams 投影、任务板、工具及 JSONL/SQLite 恢复测试通过，覆盖保存的根与嵌套所有者名称、清除归属、历史 ID 回退、拒绝没有 ownerId 的 ownerName、检查点重建，以及不查询后代目录的任务读取和编辑。

### 开发备注

无。

## 2026-11-02-subagent-catalog-names

### 概述

为父 Session 拥有的 subagent/catalog 载荷增加 version 3，记录每个 continuable 子代理或父级交付的 external 子代理在其创建者子代理中唯一的名称。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-02-subagent-catalog-names
baseline: false
changes:
  - root: "event:subagent/catalog"
    previous: "2026-09-19-external-subagent-catalog"
    after: "d49164d37eab0f0f70fa787c65d887abbea869c010ccb103d717fab3519c3a41"
    decision: same-version
```

### 兼容性

version 0、1、2 载荷的 schema 和含义保持不变；当前读取方将其恢复为按 Session id 寻址的无名子代理。新的本地创建和父级交付的 external 创建写入 version 3。投影 stateVersion 保持为 6：无名检查点仍可复用，后缀回放与包含具名事件的全量回放一致。较早版本在原生 V4 准入和目录投影恢复时拒绝未知载荷版本，而不会误读条目，因此记录了具名子代理的父 Session 会明确失败，而不是丢失子代理。

### 验证

pnpm exec vitest run packages/subagent/subagent/tests：495 个测试通过，覆盖具名目录恢复、无效 version 3 事实、同级唯一预留、冷恢复路径还原以及父级交付 external 子代理的名称。pnpm exec vitest run packages/session/session-format-v3-to-v4/tests：397 个测试通过，覆盖原生 version 3 准入与拒绝。

### 开发备注

无。

## 2026-10-27-subagent-settlement-attribution

### 概述

为持久化的子代理结算通知增加可选 stopReason 归属信息，保持 Session 格式版本不变。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-27-subagent-settlement-attribution
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-13-liveshare-share-viewer-principal"
    after: "ddce54a3873dc57113b0cd38ad9b23b3c259186139e8847e5e5f415d86f52482"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-13-liveshare-share-viewer-principal"
    after: "70ea8e7943c5e2d76905bcc2e694e8c3d5b138aaae3609f3e261b8d369a6e35a"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-13-liveshare-share-viewer-principal"
    after: "d95c624eddecdacf1ee74356196c09d2f3fcd625714be5e852a6b643fa12a7ca"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-13-liveshare-share-viewer-principal"
    after: "dcb07e04496586d2664d72dab0e94312917da56927b2a0dc3ee53d6a33e32450"
    decision: same-version
```

### 兼容性

新读取方接受缺少 stopReason 的历史通知，不得从英文摘要推断该字段。写入方始终记录已捕获执行的确切 stopReason。旧读取方保留额外的 source 元数据，继续使用已有 kind、notice form、summary、senderSessionId 和未改变的内容；原生 V4 source 准入校验生产方 kind，不拒绝额外归属字段。新元数据只影响展示，不影响回放、权限或恢复。无需迁移或提升 Session 版本。

### 验证

定向 Vitest 运行通过：continuation-messages.spec.ts（14 个测试）、external-activation.spec.ts（19 个测试）、continuation-messages-adapter.spec.ts（1 个测试）和 continuation.spec.ts（166 个测试），均位于 packages/subagent/subagent/tests。命令为 node node_modules/vitest/vitest.mjs run，后接上述测试文件路径。覆盖全部五种终止原因、历史归属信息不作推断、外部清理失败保留已捕获的执行原因、冷恢复，以及不变的 DeepSeek Messages 线协议内容。历史 Session 代际保持不变；受影响的当前格式快照预期包含 stopReason。

### 开发备注

无。

## 2026-10-27-retry-control-input

### 概述

为空 Session API 继续提示词增加 retry 消息来源；普通 user/message 记录保留输入身份和调用方元数据。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-27-retry-control-input
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "1682631f010d5ea717d181ed6f4ef46cde08d92a31ab461e7e98edfc98461f85"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "510826cf4e1f9220d75c1efd90b349dd9a77fc5ba15d19e16f87e85a48db5f99"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "3bca25b2baa6b22be9b577621a7603497f40870ed88a8dac4383d37dc2bb6e18"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "50a15408d511e9be3fa93abff37a38ae770f3ab905fc6849fee0d989200d2b97"
    decision: same-version
```

### 兼容性

retry 来源是现有空 UserMessage 表示中的生产方元数据。AgentLoop、模型历史派生与 SDK 提示词行为保持不变。旧读取方保留可扩展来源元数据，并按普通用户消息准入消费；旧界面可能显示空上下文行。更新后的读取方保留历史普通消息，Chat 仅隐藏空重试消息。现有事件判别标签与当前 Session 版本不变，不新增必读事件。

### 验证

Session API 测试通过：51 个文件、1112 个测试，continuation.ts 的语句、分支、函数和行覆盖率均为 100%。Chat 与 conversation 测试通过：113 个文件、1875 个测试；最终定向 Chat 与输入回归分别通过 96 和 31 个测试。浏览器继续回放通过，断言日志保留空 retry 用户消息、Chat 无空气泡且轮次正常闭合。构建 10 项全部通过，类型感知 lint 退出码为 0，doc-sync 的 43 项全部通过。与 PR 基线的 Git 比较确认 AgentLoop、Core Agent、Core Session 和 SDK 无改动。

### 开发备注

无。

## 2026-10-25-skill-catalog-incomplete

### 概述

当技能发现仅返回当前可读技能时，为 skill-catalog 消息来源添加可选的 incomplete: true 元数据。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-25-skill-catalog-incomplete
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-22-action-card-status"
    after: "9e8043098fb89db6d7c92a92c70146c5c8d24fa88f733c687fa29e5e7a58ab30"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-22-action-card-status"
    after: "95acdbd066cf445d37092e5fdfe2e8717ef6ca1aed50f70e2e6037a6989a1f2f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-22-action-card-status"
    after: "eaa9125aec0fb28478096c46e73e21bf512ab0d84d826bfb41e7308707734cb5"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-22-action-card-status"
    after: "39adb7fce8475af6402acd925ea79697b3341c22422ac32833d71217d84e987f"
    decision: same-version
```

### 兼容性

已有目录不含此标记，仍按完整目录读取。新读取方同时比较条目与完整性。旧读取方接受未变的来源判别值与条目字段，保留消息正文中已渲染的发现警告，并忽略可选标记。不改变事件判别值、必填字段或 Session 格式版本。

### 验证

skill-filesystem 与 tool-skill 定向测试共 71 项通过，两个修改源文件覆盖率均为 100%。无密钥 headless skill-root-isolation 与 skill-load 快照共 2 项通过；隔离夹具记录部分目录，并在一个根失败时成功加载可读技能。

### 开发备注

无。

## 2026-10-22-action-card-status

### 概述

为写入日志的模型上下文新增操作卡片状态的来源标识。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-22-action-card-status
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-13-user-rpc-principal"
    after: "b36fd842cd004b532ce96fd5d6f5be28e017eda043131aa3cf5e69edc436108e"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "5ef58f2a1bdc576c1f12fa1f4da1920ece020b13c0f991a578cddcbeb28bc5be"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-13-user-rpc-principal"
    after: "efa1a091017ce533e38b0ef3e14d11a5c102ff1793229b18dad719a4268d9adc"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "58b122df513aeaf7ddc5783dbb1fd844e2979bb273964e30ae351a8db6510019"
    decision: same-version
```

### 兼容性

已有消息和记录不变。没有操作卡片插件的读取方保留新的 action-cards 来源类型及其 JSON 元数据，并把记录的文本当作普通上下文。只有写入方使用 through 序号确认已送达的决定；它不授予任何权限，也不改变回放的解释。

### 验证

对 action-cards、creation-recommendations、client-ui-action-cards 和 client-ui-creation-recommendations 的测试运行 pnpm exec vitest run：120 个测试通过，源码覆盖率 100%。Web creation-recommendations 回放在下一次回答之前记录了已忽略卡片的状态通知。

### 开发备注

无。

## 2026-10-21-system-section-admissions

### 概述

系统消息按来源 ID 标记规范文本及可选通知。活跃记录包含 order 和 contentIndex，包括空文本；退役记录省略这两个字段。压缩后，下一次模型尝试通过普通单节点替换清空后续系统消息并重置初始系统消息。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-21-system-section-admissions
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-09-sdk-prompt-time-zone"
    after: "2719cd69e8ef5794adcb6ff3df522c33eff0b2677a122a0568d207a8e0147498"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-09-sdk-prompt-time-zone"
    after: "ce9404e050df94628d8c18d9dbae6e26503a072a7a3ddcff0a43e87f0ec8b6f4"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-09-sdk-prompt-time-zone"
    after: "1127571148780ee147ee31292fb43e0637b8e035e88f8759036458dfaae06545"
    decision: same-version
  - root: "event:system/message"
    previous: "2026-09-16-session-format-v4"
    after: "ed3b0ee800e0ef9ab6ddd10cb18ac8ea2e866f624e599a5201ff7ddc74780c5d"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-09-sdk-prompt-time-zone"
    after: "8fc8f70451996be0a0d33a548f23562ccb258fd7fed18c8e51b380e8d6777950"
    decision: same-version
```

### 兼容性

已有未归属消息仍可读取。不解释来源归属的读取方仍可保留段元数据对应的模型可见文本。延迟重建使用开放步骤内已有的 system/message 事件和已有的单节点替换操作。不需要额外事件、消息投影或关系校验例外；已发布的 V4 读取方可以接受这些写入。Session 格式版本仍为 V4。系统准入投影状态版本递增，以从日志恢复待执行的压缩重建及当前头节点。 退役记录按名称移除来源，不读取 order；包含 order 的旧退役记录仍可读取。

### 验证

[规范信封测试](../../packages/core/session/tests/canonical-envelopes.spec.ts)覆盖来源元数据校验。[JSONL 准入测试](../../packages/session/session-persistence-jsonl/tests/system-rebuild-admission.spec.ts)验证普通及压缩原生读写、已发布 V4 的关系校验、中断的清理前缀，以及拒绝开放步骤之外的系统替换。这些专项测试已在本地通过。

### 开发备注

无。

## 2026-10-19-session-team-mode

### 概述

通过必读的 team/mode 事件记录根 Session 的智能体团队选择。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-19-session-team-mode
baseline: false
changes:
  - root: "event:team/mode"
    previous: null
    after: "920d87e22b7409bcc7224f8b1dc7f5101c33574c75627c65baab12b85cc96e75"
    decision: same-version
```

### 兼容性

已有 V4 日志仍可读取。没有显式选择时，历史任务使 Team 开启；没有历史任务时保持关闭。旧读取器拒绝未知的必读 team/mode 判别值，避免静默恢复错误模式。普通分叉忽略继承的模式选择，初始保持关闭。不修改已有载荷或 Session 头部版本。

### 验证

197 个 Team、工具、模型菜单和客户端定向测试通过；Web 开关与任务板场景的 8 个测试通过。team-session-mode 的 headless 和 TypeScript SDK 人工编写快照覆盖开关命令；Python SDK 原始事件投影保留两次选择。

### 开发备注

无。

## 2026-10-13-user-rpc-principal

### 概述

为 owner 以外的调用方提交的 prompt，在 user-rpc 消息来源上增加可选的 principal。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-13-user-rpc-principal
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-05-working-directory-attribution"
    after: "0755b7d1128319ba2e389619cbbf2c961ad648882b4e91da7f3e9582cc8a2034"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-05-working-directory-attribution"
    after: "97e0162f983c27456ec71269fb4976b1851588b8c1aeac5d071d43e11f95e03c"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-07-title-reasoning-effort"
    after: "79a4c87f8bfb4d6d05cd9952b99210d6a7db3b478c4a01d94b4c50602308c056"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-05-working-directory-attribution"
    after: "2ae8594a998c9862a597129e782277bcc518266712a703b5c3161bdf552d13b8"
    decision: same-version
```

### 兼容性

owner 的 prompt 不写该字段，因此其来源与所有既有 Session 日志都不变；缺少 principal 即为 owner。早于该字段的读取方会忽略它，并因 kind 仍为 'user' 而把消息当作普通用户消息。当前读取方读取旧日志时找不到 principal，把每条消息都视为 owner 的消息。该字段不进入任何模型请求：provider 适配器只读取模型可见的消息内容。SESSION_FORMAT_VERSION 不变。

### 验证

pnpm exec vitest run packages/api/session-controller/tests/remote-access.host.spec.ts packages/subagent/subagent/tests/control.spec.ts packages/api/session-controller/tests/session-cold.host.spec.ts：非 owner 的 prompt 在 agent/inbox/spliced 中持久化 source.principal，owner 与既有时区来源保持逐字节不变；全部测试通过。

### 开发备注

无。

## 2026-10-13-liveshare-share-viewer-principal

### 概述

为分享读者提交的提示词，在 user-rpc 消息来源中加入 LiveShare 的 share-viewer principal；Relay 断言了显示名时一并保存。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-13-liveshare-share-viewer-principal
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-25-skill-catalog-incomplete"
    after: "cdf988172b589b230f2bce868489def1bb575eb0501076ac757a8f369ac5c64e"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-25-skill-catalog-incomplete"
    after: "70d2acdec1ebcfea56d02f7233ebb9ec0f7f494447fb952884c22c3afdc01d6f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-25-skill-catalog-incomplete"
    after: "2e505098f9209e52eebd577f1a6f9d4e773ec4d78987aff28a7c786442b9f54c"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-25-skill-catalog-incomplete"
    after: "5bb231bc5afdb532a6898a20604e76bf0c1db438bfcdc17d4847dceaddc02451"
    decision: same-version
```

### 兼容性

只有 LiveShare 分享读者的 Peer 提交提示词时才写入 share-viewer 变体；所有者的提示词仍不写 principal，因此其来源与所有已有会话日志都不变。该值含分享 ID 和 Relay 断言的 provider、tenant、subject ID；Relay 断言了显示名时还包含可选的 displayName，仅供展示。凭据与头像永不持久化，授权仍只使用身份三元组；不认识该可选字段的读取方继续显示持久化的 subject id。LiveShare Host 在两个地方消费它：`agent/pre-step` 准入校验会为每条带分享查看者 principal 的进入消息重新读取 Relay 授权，授权不再成立时拒绝该步骤；同一步骤还会在当前轮次的内存状态中记录该轮次由查看者发起，使该轮次只运行共享工具面，而所有者自己发起的轮次保留会话原生工具。该标记不写入会话日志，并从下一个准入步骤重新计算。未装 LiveShare 的构建因 kind 仍为 'user' 而照常把它当作普通用户消息；本包不驱动的 principal 种类交由驱动它的插件处理。当前读取方读取旧日志时找不到 share-viewer principal，与以往一样把这些提示词当作普通输入放行。该字段不进入任何模型请求。SESSION_FORMAT_VERSION 不变。

### 验证

pnpm exec vitest run packages/experimental/liveshare/tests/relay-target-admission.host.spec.ts packages/experimental/liveshare/tests/relay-pre-step-admission.host.spec.ts packages/experimental/liveshare/tests/share-host-listeners.spec.ts packages/experimental/liveshare packages/experimental/liveshare-protocol：分享读者的提示词在 agent/inbox/spliced 中持久化 source.principal，恢复的读者输入在 `agent/pre-step` 准入校验中被拒绝，已准入的输入进入模型，本包不驱动的 principal 种类不受影响；可选 displayName 仅用于展示，只接受非空字符串，缺失或非法值回退 subject id；35 个测试通过，另有 LiveShare 与协议两个包的全量测试。

### 开发备注

无。

## 2026-10-13-deepseek-search-thinking

### 概述

为记录的 DeepSeek 搜索请求体新增可选成员 `thinking`，记录辅助搜索回合关闭了思考模式。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-13-deepseek-search-thinking
baseline: false
changes:
  - root: "event:web/deepseek-search-llm-request"
    previous: "2026-09-11-initial"
    after: "0c556c9b9f2a96238a6b9bbb99e748206cbff2ed6203041c9571f04ae5802f52"
    decision: same-version
```

### 兼容性

已有记录仍然有效：缺失表示请求省略了该字段，由 DeepSeek 使用默认值。该事件仅用于日志；没有读取方为行为回放或解释请求体，提供方在每个新请求中写入该成员。

### 验证

pnpm exec vitest run packages/web/web-search-deepseek/tests/deepseek.spec.ts：59 个测试通过。

### 开发备注

无。

## 2026-10-07-title-reasoning-effort

### 概述

记录辅助会话标题请求选择的具体推理强度。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-07-title-reasoning-effort
baseline: false
changes:
  - root: "event:session/title-llm-request"
    previous: "2026-10-05-working-directory-attribution"
    after: "b33545b3244861bcbf73b407d24b53402710f5acacab7ae939537e5504a68dc6"
    decision: same-version
```

### 兼容性

新增 reasoningEffort 字段为可选。现有 V4 记录仍有效，继续保留其未记录强度的事实。路由提供可选推理强度时，已准备的标题请求写入解析后的强度；无需提升 Session 格式版本。

### 验证

LLM、适配器、标题提供方与回放的定向测试通过：50 个文件、1960 个测试。session-title-after-turn SDK 快照通过，记录从默认 high 的路由中选出的 low 强度。

### 开发备注

无。

## 2026-10-05-working-directory-attribution

### 概述

新增由工作目录组件拥有的通知来源标记。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-05-working-directory-attribution
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-09-21-user-question-reply"
    after: "9a36727716d0e73f681f3b725e7f28f89417c68174c8af0ff2b1ef52b08326a0"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-09-21-user-question-reply"
    after: "ba5b10ea77d68f4a29439a9bd2a14f6a560acf55731749d57237757cc72fbc06"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-09-21-user-question-reply"
    after: "19fab83e64cf84ee8a6caf62c592e85c9b195bfd19e84a2667c6693a395681fd"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-09-21-user-question-reply"
    after: "2ace3b8059b82b6d9837fed518ca97a99eb37c4482df7aad0e71c85489428ade"
    decision: same-version
```

### 兼容性

已有记录仍然有效。新增的 working-directory 来源种类只提供来源标记；已声明的来源策略保留未知标记而不解释其含义。Session 格式保持不变。

### 验证

pnpm exec vitest run packages/session/working-directory/tests packages/shell/tool-bash/tests/tools.spec.ts packages/shell/tool-pwsh/tests/tools.spec.ts packages/subagent/subagent/tests/schedule-tools.spec.ts：5 个文件、207 个测试通过。

### 开发备注

无。

## 2026-10-05-ptc-operation-metadata

### 概述

为持久化的嵌套 PTC 工具结果增加可选的纯展示元数据，使历史保留操作时的目录和文件目标。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-05-ptc-operation-metadata
baseline: false
changes:
  - root: "event:tool/ptc-dispatch"
    previous: "2026-09-16-session-format-v4"
    after: "d66e11dddf5dfa3c71547e2cbd7b0608824cd8d6243fc16f532017ff28e8fba5"
    decision: same-version
```

### 兼容性

没有 meta 的已有 tool/ptc-dispatch 记录仍然有效。可选 JsonValue 字段不改变程序读取的规范值、模型可见内容、工具标识或消息顺序。没有记录相对文件目标的历史调用仍安全地禁用导航。写入版本和已接受基线保持 V4。

### 验证

963 个定向测试通过，六个受影响 runtime/UI 源文件逐文件覆盖率 100%；实际嵌套 shell 与相对文件操作回归、冻结元数据控制、TypeScript SDK 45 个测试、Python SDK 29 个测试及三个 owning keyless refresh/replay 通过。

### 开发备注

无。

## 2026-09-30-job-session-lifecycle

### 概述

以唯一 JobId 将有所有者 job 的注册与结算记录为 Session 事件，包含原始时间戳、创建工具调用和生产方完成报告。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-30-job-session-lifecycle
baseline: false
changes:
  - root: "event:job/registered"
    previous: null
    after: "f5520c1d261ca86ea03735799c311a0a9ede8babb588cf0a65422576d2ee0ad1"
    decision: same-version
  - root: "event:job/settled"
    previous: null
    after: "edd37b1e4974af648633014435572089b1e8fb71910468a0767a7e28fdd22abf"
    decision: same-version
```

### 兼容性

增加必需的 job 事件类型，不改变 Session 封装。新 JobId 用带 kind 前缀的 UUID 同时进行运行期控制与持久化配对；不为历史会话补造 job 事件。旧构建拒绝未知的必需事件。producerReported 表示完成 promise 兑现，不确认资源已释放。

### 验证

注册表和快照归一化测试覆盖因果顺序与唯一 JobId。CLI 和 SDK 快照验证运行中的注册、结算和通知；[job 生命周期约定](../subsystems/jobs.md#session-lifecycle-records)允许应用销毁时留下不完整的终态历史。

### 开发备注

无。

## 2026-09-21-user-question-reply

### 概述

新增受限定的 user-question-reply 消息来源，将已继续的 ask_user_question 调用的迟到回答送入 agent inbox。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-21-user-question-reply
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-09-16-session-format-v4"
    after: "6178f1edcb23f361f2a6cb2c859b1c2187220d5695ece4a3400e0d92845a7178"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-09-16-session-format-v4"
    after: "186159f5f6f67a0b8cd095b8fe55bef42d4f25ca1a1c248f859867af2ece0467"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-09-16-session-format-v4"
    after: "ae84c5e493f94acc63cfb70389073ba616ed7ae7aa4fadde048bdcc64d49bb46"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-09-16-session-format-v4"
    after: "b83ed1b1cfffbd7bd5cca06ea72e44be57beb68b39e5a96660ce42a9e21aa411"
    decision: same-version
```

### 兼容性

已有日志不含该来源，仍然有效。新来源是普通用户消息上的受限定归属；没有 dsh-user-questions 的读取方保留消息，并从内容推导历史。只有 userQuestions projection 读取该来源，关闭指定的问题并记录答案。answer RPC 是唯一生产方，只写入 outcome answered；关闭 Client 面板不会持久化回复。不新增事件类型，也不改变 Session header。

### 验证

pnpm exec vitest run packages/interaction/user-questions/tests packages/interaction/tool-ask-user/tests：81 个测试通过。projection、reply、view 和 process-group 的定向测试共 70 个通过。pnpm run typecheck 通过。pnpm run doc-sync 的 42 项检查全部通过，包括持久化历史和翻译配对。

### 开发备注

无。

## 2026-09-20-unknown-child-catalog

### 概述

在 subagent/catalog 中使用 unknown 模式保留不可读的历史子会话。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-20-unknown-child-catalog
baseline: false
changes:
  - root: "event:subagent/catalog"
    previous: "2026-09-11-initial"
    after: "3abae7324356f155cb42450c00b806d134ec93bd6439d2063b8d724162d58604"
    decision: same-version
```

### 兼容性

Catalog 载荷 v0 保持不变。载荷 v1 增加 unknown 模式，当前读取器支持 v0 和 v1。完整事实继续使用 v0；迁移为未知子会话写入 v1。已有日志无需改写，Session header 保持 V4。旧读取器拒绝 v1。分类器仅在所有旧载荷分支保持不变时允许增加更高的事件载荷版本；同版本扩展和移除旧版读取支持仍属于破坏性变更。

### 验证

迁移、恢复、投影和 Web 回归覆盖未知成员保留与子会话局部报错。分类器测试接受保留前代的更高载荷版本，并拒绝同版本新增、无效版本、旧分支修改或删除，以及 header/model-surface 变更。

### 开发备注

无。

## 2026-09-19-external-subagent-catalog

### 概述

为父级目录中没有本地 Session 的子级添加 external 模式。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-19-external-subagent-catalog
baseline: false
changes:
  - root: "event:subagent/catalog"
    previous: "2026-09-20-unknown-child-catalog"
    after: "53750b9abf61efb7992b0aadc3e247ec927449c63266df28230fd1139f5590ac"
    decision: same-version
```

### 兼容性

已有 version-0 和 version-1 的 one-shot 与 continuable 事实仍然有效；version 1 还保留 unknown 模式。新外部执行写入 payload version 2 和 external 模式，不使用单独的标记。创建时写入一次成员事实，执行和清理不更新它。重复的子 id 仍然无效。这不改变已发布的代际或 Session 格式版本。

### 验证

定向 catalog、外部 activation、原生 V4 恢复、客户端导航和控制工具测试通过，覆盖外部成员关系、历史本地模式、非法标记拒绝、不可导航的外部叶节点，以及重复子级拒绝。

### 开发备注

无。

## 2026-09-18-schedule-optional-title

### 概述

将持久化的 schedule/change create 记录中 after、at、every 三个变体的已存 title 改为可选。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-18-schedule-optional-title
baseline: false
changes:
  - root: "event:schedule/change"
    previous: "2026-09-11-initial"
    after: "a0a2e5c42e1c929445ecd1cd70f49be6b66441894ec72c08e8ae332821d4a3cb"
    decision: same-version
```

### 兼容性

在 title 出现之前写入的版本 1 Session 事件没有 title 成员，因此这些日志可以在没有该成员的情况下解码与折叠，而不会被拒绝。需要名称的读取方将缺失的 title 视为未命名任务。宿主任务记录仍然要求该成员：存储解码器拒绝没有它的已存任务，创建、更新与 schedule 工具也仍然要求它。

### 验证

pnpm exec vitest run packages/schedule/schedule/tests：18 个文件、789 个测试通过。

### 开发备注

无。

## 2026-09-16-session-format-v4

### 概述

将 已定稿 V4 写入方声明的 SessionHeader.version 从 3 推进到 4，记录一等 tool 角色结果与生产者拥有的 source，并向 turn/end.reason 添加 forked 变体。 添加 developer 角色的 Session 变更，工具添加仅记录名称并绑定历史请求头，另含工具移除和延迟加载模式标记。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-16-session-format-v4
baseline: false
changes:
  - root: "SessionHeader"
    previous: "2026-09-11-initial"
    after: "1a3440e3577382704d42a6263aa463504eb74c566734a55e9503a63efcd02445"
    decision: version-bump
  - root: "event:agent/inbox/spliced"
    previous: "2026-09-14-image-offload"
    after: "1506a9b8224986c83015ae99d2cb5ede705538c58c063d6a48ef6d761a31ba6c"
    decision: version-bump
  - root: "event:assistant/attempt"
    previous: "2026-09-14-image-offload"
    after: "15d5dfdd822aa35e115afd74a8982825a493880457774e6850bc1520b50875e4"
    decision: version-bump
  - root: "event:assistant/message"
    previous: "2026-09-14-image-offload"
    after: "1033093edd0db80ff410e00830b523405e00bb0c7684948e531ff65095799625"
    decision: version-bump
  - root: "event:compaction/summary"
    previous: "2026-09-14-image-offload"
    after: "e2f9a41e0989f54ed8cee80f8db2bcf9d60a5c810dc9d45b83fa050b9dce7602"
    decision: version-bump
  - root: "event:developer/message"
    previous: null
    after: "eef4ef54dc7a133d47448a4ee822e45a351314923ef5f66db34c8b24e4b32d80"
    decision: version-bump
  - root: "event:request/header"
    previous: "2026-09-11-initial"
    after: "4208123b50df5006b181481ab45fcf1cde807b88d3fd4d340090bc2e202fac41"
    decision: version-bump
  - root: "event:session/title-llm-request"
    previous: "2026-09-14-image-offload"
    after: "fa8f7d3ebf08a76c7f7a8b0781873c4d819b964da5dbb52cd3cdfa5da34f452d"
    decision: version-bump
  - root: "event:system/message"
    previous: "2026-09-14-image-offload"
    after: "69081694be231d56fd9580ba14645fd5e35373202605d5c5c841a9435b5fa3b1"
    decision: version-bump
  - root: "event:team/message/queued"
    previous: "2026-09-14-image-offload"
    after: "21fb6a90d5068f6a0003b7ab316ed2f56342477146a65c00db0f13c4d8df667d"
    decision: version-bump
  - root: "event:tool/ptc-dispatch"
    previous: "2026-09-14-image-offload"
    after: "100f6dca1468538239522cde3533e5bd721d0f1a7b50bea8b0eb533ea6c96163"
    decision: version-bump
  - root: "event:tool/result"
    previous: "2026-09-14-image-offload"
    after: "7c9f44e90a0058f4cc532ae20dad0c10afa6eba22e70a6c79fc79490bad64397"
    decision: version-bump
  - root: "event:turn/end"
    previous: "2026-09-14-image-offload"
    after: "0f8512903d94f57a4748fa1a2092e64342856796684e6b8343db685b192745ce"
    decision: version-bump
  - root: "event:user/message"
    previous: "2026-09-14-image-offload"
    after: "3f72db3d87a0c5c43e68be467b4cca728eaf5adc1d5d2b6975ff42bfbd961761"
    decision: version-bump
```

### 兼容性

工具角色声明会改变十个事件根，因为 inbox 条目、消息事件、compaction 摘要、标题请求、团队消息和 PTC dispatch 嵌入了共享的 `Message` 或 `ContentBlock` 声明。从联合中移除 `tool-result` 并按角色细化消息，会改变这些可达 schema，并非新增十套独立事件协议。`turn/end` 的变更单独记录 forked reason；`SessionHeader` 记录版本递增。

原生 V4 校验决策 负责说明这些当前字段所需的读取接纳规则。

V3-to-V4 迁移将已发布的 user 角色工具结果提升为 tool 角色消息，包含必需的 toolCallId 和可选的 isError。工具结果包装不再属于内容块联合。迁移保留每个已接纳源事件和继承切分点，并根据同一持久化根目录中保留的直属子 Session 日志追加缺失的父级 subagent/catalog 记录。历史正文恢复要求显式提供子日志证据集合；没有可供补全的子日志时也须传入空集合。子日志的 descriptor 缺失、多条或版本未知时，跳过该子项的补全；身份、时间戳或模式冲突会拒绝迁移且不发布后继。已有 catalog 事实保持不变。历史读取打开在内存中准备结果。写入打开在重新校验子项成员与修订后，将当前后继发布到未修改的前代文件旁。Delivery generation 校验防止历史确认成为有效的 V4 水位。V3 读取方拒绝更新的 generation。已定稿迁移向 turn/end.reason 添加 forked。精确切点的 fork 在继承标记之后追加子会话自有的错误结果和结束事件。V4 接纳经过校验、使用确定性分支 ID 和文案的未启动 fork 结果；已发布的 V0–V3 校验器和已记录的前驱代际保持不变。

`request/header` schema 还将退役的 `system` 键记录为禁止字段。这项声明记录已有的原生读取拒绝规则，不改变存储数据或提示词重建；以后允许该字段携带值时，同版本变更必须经过兼容性评审，或显式提升格式版本，而不能归类为普通可选字段添加。

生产者拥有的 source 通过 [V3→V4 迁移](../../packages/session/session-format-v3-to-v4/README.md#v3-to-v4-specification)替代已发布的 plugin wrapper。冻结的重命名表和冲突规则保留 source 字段与事件坐标；未知生产者归属保留每个自有 JSON 属性。原生读取和写入打开在公开 Session 之前校验 source 字段。已有 V4 文件不会重新运行迁入边。

核心拥有的 user source 属性记录归属保留策略；tmux-context 将位置归属标记为符合条件，同时保留生产者内部的去重。Auto Review 和压缩摘要器使用仅供请求使用的 user 输入，移除其活动 source 注册，同时保留历史迁移支持。这些输入不能写为持久化 Session 消息。目录 formatVersion 2 保存策略元数据，不改变 Session 版本，也不重写冻结的 schema 记录。System、model 和 tool source 保持严格的语义规则。

Developer 事件保留原始角色，并要求处于打开的 step。每个添加块存储 toolName；developer/message.headerSeq 指向更早且已知的 request/header，其中必须恰好包含一个完整同名 ToolSchema。同一事件的所有添加共用该历史请求头版本，仅移除或其他 developer 消息省略 headerSeq。原生与 Session 接纳拒绝缺失、前向、非请求头、未知请求头、歧义、不完整定义及已退役内嵌定义形式，不解释未知且可忽略的记录，也不丢弃无关 JSON 元数据。同名替换、重启、fork、surface 替换和压缩保留历史模式身份，不查询最新请求头或注册表。通用 sourceEventSeqs 保持独立。Developer source 使用与 user source 相同的已记录归属保留策略。可选的 deferLoading 标记独立于添加历史。已提供的 profile 不发出 developer 记录；提供方序列化、自动发出及 UI 支持仍未启用。

PTC 生产者写入 `source.kind: 'ptc-mode'`。V3→V4 迁入边保留 `tools-code-mode` 和 `tools-ptc` 作为历史 plugin 查找键，并将二者映射到该当前 kind。source 策略保留 `ptc-mode`，不允许将其声明为仅用于归属。

### 验证

精确切点 fork 集成后，聚焦的 Session、agent-loop、Session Controller、V4、chat-view 和 compaction 测试共 63 个文件、1,523 个测试通过。V4 fork 测试确认编码、解码和恢复保留原始 ID 与文本，拒绝格式错误的结果，并验证嵌套继承切点。工具角色迁移测试和 SDK 快照刷新也在原始变更中通过；构建后的 Python runtime sdk-snapshot 场景通过，定向 pi-ai 与 auto-review 覆盖率检查通过 351 个测试，三个受影响模块覆盖率均为 100%。

生成的请求头保留字段回归测试以及已有的退役语法和 Session surface 测试曾通过三个文件中的 65 项测试。生成字段保留可选的 `never`；当前分类器将允许可选字符串标记为需要兼容性评审，而原生读取方仍拒绝该退役键。

Producer-source 与 request-input 检查共通过 12 个文件中的 447 项测试，覆盖 provider 等价性、仅供请求使用的输入的类型拒绝、user 归属保留、source 迁移及原生 source 准入。与 tool-role 父层的生成目录相比，有四个 root 发生变化，447 个类型指纹保持不变。

聚焦的 Session、V4 和 request-input 测试共 38 个文件、884 项通过，完整 V3-to-V4 包与 Session surface 的语句、分支、函数及行覆盖率均为 100%。覆盖历史同名模式绑定、复合添加/移除、畸形引用与定义、未知请求头拒绝、未知记录不透明性、元数据保留、fork、替换、压缩引用，以及不重写 generation 的原生 plain/zstd 读写接纳。

### 开发备注

无。

## 2026-09-14-workspace-changes-event

### 概述

新增仅写日志的 workspace/changes 事件，记录顶层轮次改动的文件。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-14-workspace-changes-event
baseline: false
changes:
  - root: "event:workspace/changes"
    previous: null
    after: "e308ccf867a5398e316e0af8cb6ce238a8d33a63b9b384c8250a686786285f72"
    decision: same-version
```

### 兼容性

同一 Session 格式版本内的新根类型。已有日志没有该事件，保持有效；早于它的读取方遇到它会拒绝该日志，与所有读取时必需的事件一致。该事件只由 Web bundle 的 workspace-changes 插件追加，模型永远看不到；Web 的改动文件卡片是唯一消费者，读取每轮最新的一条。

### 验证

pnpm exec vitest run packages/deliverables/workspace-changes packages/client/ui-deliverables：165 个测试通过；snapshots/web/changed-files-turn 通过 Web profile 回放了记录的事件。

### 开发备注

无。

## 2026-09-14-image-offload

### 概述

用 image/offload 事件记录选中的图片出现位置，通过所属插件的消息投影派生 offloaded 标记。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-14-image-offload
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-09-11-initial"
    after: "646c2f1d243d3a78c5bc9305786fb340f5209c48a97e65f2a186cc5195491f3f"
    decision: same-version
  - root: "event:assistant/attempt"
    previous: "2026-09-11-initial"
    after: "c80c89da83c46db7a454f034c10f969e03cfb574859c7316e5bff683f5a14b0e"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-11-initial"
    after: "1169b301aaabcd992657b93ec93750c43175dda81ada5cac086f14f2eaaeed6d"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-09-11-initial"
    after: "f6f3f30109e9008fccf7da2a3268a63da8646b59dd7cf7b75bcd9cf08ac08a59"
    decision: same-version
  - root: "event:image/offload"
    previous: null
    after: "b222069eea2d768065161c1147b1f2c78c1b54328c84b3586ae5c8f91b8ed35e"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-09-11-initial"
    after: "525254db03b1d1e6b74cf55aced52817568331ac1f96c0818728910b6692e336"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-09-11-initial"
    after: "e0b5bf44c27bbfc6ab144239e3e4169c4d21146645e0e3121bbb359c3bc8591d"
    decision: same-version
  - root: "event:system/message"
    previous: "2026-09-11-initial"
    after: "69becfb6b2d3fd5da91518089454cae8ef33f1835637ec44dde35dd077fd4bae"
    decision: same-version
  - root: "event:team/message/queued"
    previous: "2026-09-11-initial"
    after: "443371ec07a03a82a0e93d93abca3e70b03bca55ba5b01d507030fcb66e8fbb4"
    decision: same-version
  - root: "event:tool/ptc-dispatch"
    previous: "2026-09-12-auto-review-error-metadata"
    after: "b33142af8176323ffbb20762541be81c1d51b60a60887803836e0b146e5bef0c"
    decision: same-version
  - root: "event:tool/result"
    previous: "2026-09-12-auto-review-error-metadata"
    after: "29af48b840d0cd9e48b6f50bf3b354f8f6340607c5b99220a48e74f60beac9e2"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-09-11-initial"
    after: "bab768260853e13a7cf2e22e65af572a1e76a5b2c01f3cdc2ce09d39b87fb70b"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-09-11-initial"
    after: "314765bdff29c7862fb6ce820f1773563ba3094a680d163ea21180a2591b8578"
    decision: same-version
```

### 兼容性

现有日志仍可读取。可选的图片字段 offloaded 使未标记的出现位置保持保留状态。新事件在读取时必须被识别：不认识 image/offload 的旧版本拒绝读取这些日志，当前读取器需要对应的消息投影。事件信封和结构性的 Session 格式版本不变。

### 验证

Session 和图片省略测试覆盖事件校验、不可变消息投影、缺少处理器、恢复和重试。所选的 1,144 项测试和两项 TypeScript 图片快照通过。Python advanced SDK 录制已通过构建后的 dsh profile 刷新，包含独立的 image/offload 事件。

### 开发备注

无。

## 2026-09-13-working-directory

### 概述

增加每个 Session 的持久化工作目录变更。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-13-working-directory
baseline: false
changes:
  - root: "event:working-directory/change"
    previous: null
    after: "124aa62078ca3311353b39cc3bf6c75da281338be6bbf672f8b361d828cddca3"
    decision: same-version
```

### 兼容性

已有 Session header 和事件继续有效。新事件在读取时为必需：不认识 working-directory/change 的旧版本拒绝包含它的日志。事件词汇扩展不改变 Session 的结构格式。

### 验证

工作目录和系统提示词定向套件通过 113 个测试，各源码文件覆盖率达到 100%。无密钥 headless 回放验证变更、恢复、用户上下文通知和稳定的系统提示词。

### 开发备注

无。

## 2026-09-12-auto-review-error-metadata

### 概述

为持久化的 PTC dispatch 增加可选的结构化错误元数据，并为持久化的原生工具错误增加可选的用户可见理由。两项新增字段均保持 Session 格式版本。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-12-auto-review-error-metadata
baseline: false
changes:
  - root: "event:tool/ptc-dispatch"
    previous: "2026-09-11-initial"
    after: "b5d66eaebed4da391b13498623b11142222149fbf5e025975dbc6d94f0d06796"
    decision: same-version
  - root: "event:tool/result"
    previous: "2026-09-11-initial"
    after: "3a803805bdeb805f32b229e399fb7258be8e32a89f89063a7c99957cfea942f7"
    decision: same-version
```

### 兼容性

已有 tool/ptc-dispatch 事件可以省略 error，已有 tool/result 错误可以省略 reason。PTC dispatch 事件不进入模型历史；原生工具结果回放只投影 data.message，不包含错误元数据。旧读取方可以忽略新增字段，不改变模型回放。当前 Web 读取方接受缺失的理由，并且只有记录中的错误标识匹配时才显示 Auto review 拒绝详情。权限模式在已有事件中仍为字符串；选择 auto 不引入已声明持久化类型的变更。Session header、事件信封和已有值类型均未改变，无需相邻迁移。

### 验证

pnpm exec vitest run scripts/persistence-changes.spec.ts scripts/persistence-schema.spec.ts 通过 64 个测试。权限、Auto review、工具执行、agent loop（智能体循环）、subagent 继承和 TypeScript SDK 的定向测试共 10 个文件、390 个测试通过，覆盖原生与 PTC 拒绝元数据。uv run --python 3.10 --group test --project python/sdk pytest python/sdk/tests/test_client.py -k preserves_auto_review_errors 通过 1 个测试。持久化预览仅识别出这两项可选字段新增，均无需提升版本。

### 开发备注

无。

## 2026-09-11-initial

### 概述

此基线记录当前源码声明的完整持久化类型目录，为后续类型转换提供保存在本源码树内的起点。

### 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-09-11-initial
baseline: true
changes:
  - root: "JsonlHeaderLine"
    previous: null
    after: "18ee62b8900a4c3d046700f05d7a4d49d6cab2a660a020c87481d1603dd8bd4f"
    decision: same-version
  - root: "SessionEventEnvelope"
    previous: null
    after: "5776e5553ff2dfe3f5bc202dbb1e7c9f93e35a531aebb7764c23b2b6153b2ccc"
    decision: same-version
  - root: "SessionHeader"
    previous: null
    after: "2a8b114637e66faab5fae1c6e2fba65320db6224c80f5f36c5bf32f937154d03"
    decision: same-version
  - root: "event:agent-preset/selected"
    previous: null
    after: "a10c17474eaf2ddab7095a099e0fe3d046fc18e56c3e344fc8894c05ff9ef97b"
    decision: same-version
  - root: "event:agent/inbox/spliced"
    previous: null
    after: "f757322e25914d63799c6235af4ed4b4f36d7d083fef40d6873a45e94fe6ad65"
    decision: same-version
  - root: "event:approval/asked"
    previous: null
    after: "3bfeb47b58606f4661904bc723da612782214c463d01e6d61cd6d6193d7374e1"
    decision: same-version
  - root: "event:approval/decided"
    previous: null
    after: "bb1ab3d08f49a9f3b265f844cd78d5c49813062a7b34b54904b426f85d0ff6e3"
    decision: same-version
  - root: "event:approval/policy"
    previous: null
    after: "26718e15e7e395bce9642dba5bbe09b3b1a4ce2213d20d566cd9207d7fc5fb78"
    decision: same-version
  - root: "event:assistant/attempt"
    previous: null
    after: "3516f54b427775f483febe8e938e4e10f9afd3583610861547bbe2999ed4d8d9"
    decision: same-version
  - root: "event:assistant/message"
    previous: null
    after: "a58ca1bed502d425a8b65cac02f59717498cd296de9513c6f81b83b791c20e9b"
    decision: same-version
  - root: "event:command/done"
    previous: null
    after: "15196447222782e773eb943c92b18316ce96b9af0f0cfddb6e57ba8274ecc5ff"
    decision: same-version
  - root: "event:command/run"
    previous: null
    after: "37184378c6439257d105c4e2022d80fc9c3a3f7c7f6ac661b00bc9f18d871006"
    decision: same-version
  - root: "event:compaction/end"
    previous: null
    after: "b0127044ab31a702bddfd785d345f5abd7a70876746e895ce443afa3e60ddf2d"
    decision: same-version
  - root: "event:compaction/prune"
    previous: null
    after: "7f7fd5a6b0064f597534b29ff62ef26e786dffccf5e14f654a7d4fcea2c35f04"
    decision: same-version
  - root: "event:compaction/start"
    previous: null
    after: "db874d463b0fdec77e9da1c4568f37cb70bd6596781eb93800db44fb8a116965"
    decision: same-version
  - root: "event:compaction/summary"
    previous: null
    after: "eb1d32dcd3d76833392f351e039dcbd40686a1ab24b252a7a5003426f9cf4c89"
    decision: same-version
  - root: "event:deliverables/presented"
    previous: null
    after: "13d3d180f977bf78081d487ffa0ecb75857349bcab29a5a3fb48189fca2a6176"
    decision: same-version
  - root: "event:feedback/message-delete"
    previous: null
    after: "3ee93b06f3a125850337602bcdf155d2538c43a5c944ec55b1b3c365152d6796"
    decision: same-version
  - root: "event:feedback/message-put"
    previous: null
    after: "b5086d249e8502e9ead1d39156bb8d559bde7951cac0f14ce150345b4e42a2bf"
    decision: same-version
  - root: "event:feedback/record"
    previous: null
    after: "b54940ff095c17e874c5be03815f4c2145a256cf3a1d34dae4ab2f7769dfffe8"
    decision: same-version
  - root: "event:goal/change"
    previous: null
    after: "763c8a20af487263a0080548274f7437ef4a86e0ba8769127d1ced10a72c664d"
    decision: same-version
  - root: "event:hook/invoked"
    previous: null
    after: "8a6e1ec9e8db346b0e02f027db73c07a94f067a26d40c1aef1abd09c47ce7ba0"
    decision: same-version
  - root: "event:hook/result"
    previous: null
    after: "e75916628f3f10c2d50658bd143052a46285fbf1a9a700ba54947614603d26b4"
    decision: same-version
  - root: "event:llm/retry"
    previous: null
    after: "91c397f8f870e812e1dc5ac69c2745f9f105be9dc97dadc980d19ef415a65145"
    decision: same-version
  - root: "event:llm/retry-started"
    previous: null
    after: "48e5c9861f16ac07e78cb7b5ae9dabdf7bb85c58baed5a51b4ad275050ea58e3"
    decision: same-version
  - root: "event:model/selection"
    previous: null
    after: "35203ba7ad5ef6f97d556b85df20ae98f04f09c65748cecdf8eefdb8b6405ffc"
    decision: same-version
  - root: "event:permission/preset"
    previous: null
    after: "5c45bf4c544a7211dcd8ba6ba7e5f1bc39b49e7a9df9d5cbdc8e87c22771b37b"
    decision: same-version
  - root: "event:plan/mode"
    previous: null
    after: "a7cf43ce7c2a4c038feed1885cd7a00d5c6ee2d90a7e0d56b46f78a3e1ca327f"
    decision: same-version
  - root: "event:request/context"
    previous: null
    after: "37cbc9cf06d494cfe5c67f078af1605eacb8e4c2c853e9e26455b73de0ee7ccf"
    decision: same-version
  - root: "event:request/header"
    previous: null
    after: "8ea13bcd983eab596dbfd41c5c2b62a0b318b71cd2a987a6fd752c6ced7e4489"
    decision: same-version
  - root: "event:sandbox/mode"
    previous: null
    after: "516da4cdd6d2f1e5ce488e648578ca51f40e458f707b803e5b24de870e799415"
    decision: same-version
  - root: "event:schedule/change"
    previous: null
    after: "2a7f86849ae54b3398ee49661a757c4fcb59a6192b7036ee2ff514617e13fb42"
    decision: same-version
  - root: "event:session-log-deepseek/delivery-accepted"
    previous: null
    after: "d63b8b8ffad9c02fd80c43a17df4f240c1fe8118ecca9de34f9d5871838ab5b9"
    decision: same-version
  - root: "event:session/end-seed"
    previous: null
    after: "5e6db6e24948d4a853c71cb9fabd252ad051ce93d4672c1266cf837c1c17b84e"
    decision: same-version
  - root: "event:session/title"
    previous: null
    after: "1b912703e2d64f91c99c675b8f805b01076c8325b905c1218ad81ef0b24909d5"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: null
    after: "6091f64d426ada2adc646094a6fe662a1b81d9ee5770929fe76800524e2c89a8"
    decision: same-version
  - root: "event:step/end"
    previous: null
    after: "e0a787e6ec76c7c94fecbc501b489164ab0293db05bc947914077ad01e674f05"
    decision: same-version
  - root: "event:step/start"
    previous: null
    after: "4513e088d43e6c68425be30451b9f961cc264fe7318ca62681c41d4d78615986"
    decision: same-version
  - root: "event:subagent/catalog"
    previous: null
    after: "ae1f7110feeec697b8cab42b68f7709aa7b3279764099dfb53c25890d2e5c871"
    decision: same-version
  - root: "event:subagent/descriptor"
    previous: null
    after: "b79ada42962cad0190a9d465805260567621fa3a4abd757eb31e6016b52d5ab5"
    decision: same-version
  - root: "event:subagent/model-selection-policy"
    previous: null
    after: "a6567ccb2e530606b775371eb4fa31468d72084339968e8b0440a516a23b39dc"
    decision: same-version
  - root: "event:system/message"
    previous: null
    after: "0ae7ccdc1cc5d9d43772ebd5c7357ff509011c3a6ba188d9c274d33df2542c42"
    decision: same-version
  - root: "event:team/member"
    previous: null
    after: "4fb59762612c3e3ac3a3bd4f84c9c148d3c3893bd422ba2b201cc039fabd49bc"
    decision: same-version
  - root: "event:team/message/delivered"
    previous: null
    after: "48f9c19417a1abbedfa59f4667bba36b93ac2db407adf5e84cb3ba0de30942cb"
    decision: same-version
  - root: "event:team/message/queued"
    previous: null
    after: "2ffcad547cb840f462eb1849fa5f6cb0e17eb93f5d07cc88b61d749b1b78d632"
    decision: same-version
  - root: "event:team/task"
    previous: null
    after: "d595ec73b32b016a6055333c67a5d646032b22e672da1d4a09c5b1ae398a093a"
    decision: same-version
  - root: "event:todo/write"
    previous: null
    after: "b978cff734e62143eb56c9125423ec275405eda969802d42aaf73ecb987d3b26"
    decision: same-version
  - root: "event:tool-workflow/agent-end"
    previous: null
    after: "babf9ee4d1af62bf6c3a8103737f7a5e4e78ce179be835ce05a38803e15884b7"
    decision: same-version
  - root: "event:tool-workflow/agent-start"
    previous: null
    after: "5f26a6c20b37632f8f57729d171c671def4683d994ac6257a8dffcd855101627"
    decision: same-version
  - root: "event:tool-workflow/run-end"
    previous: null
    after: "42e0916e0dda5f6d1e7bb05d8514717147c036a79c9f36085683469516c1fd3f"
    decision: same-version
  - root: "event:tool-workflow/run-start"
    previous: null
    after: "c1f9e0405de6d18cabb9ee70782a027f9bbdc57e5abec9dcccdd56119e2e9058"
    decision: same-version
  - root: "event:tool/call"
    previous: null
    after: "3b1be838223869fe0a08210db85bf773796ed3f2373ac16555dff227cade0c48"
    decision: same-version
  - root: "event:tool/ptc-dispatch"
    previous: null
    after: "da807583a19f4ebe2bc9115c9686016e1521e405bdfaced296ae652b91e8e5f6"
    decision: same-version
  - root: "event:tool/ptc-dispatch-start"
    previous: null
    after: "ec38b5949af8eacaf00df002f4acbe344f934f8a061e9cdc65a52a48e5f6dd93"
    decision: same-version
  - root: "event:tool/result"
    previous: null
    after: "cc3e270ab982cbafff602b753647b6f056decb7fe4fd523afd2f157a65c3d622"
    decision: same-version
  - root: "event:turn/end"
    previous: null
    after: "84c24f1209fc3e0153de6ac85d58fd6968b851f955e0e761b92321053956609e"
    decision: same-version
  - root: "event:turn/start"
    previous: null
    after: "aa0957eca50aeb28bcd2e6930b95809926edacb550c8c340ba526ba6b861b3d8"
    decision: same-version
  - root: "event:user/message"
    previous: null
    after: "2e49ede7fb3a592cce8919ebe982f6ca1c1f67abe4def359ffc028c85e6d1ad8"
    decision: same-version
  - root: "event:web/deepseek-search-llm-request"
    previous: null
    after: "cf6e3aaf1e2de6480aa0157730a41b9a492108a55304100b0f7e112711dd4331"
    decision: same-version
```

### 兼容性

该记录初始化类型历史，不声明更早版本的类型关系，也不改变 Session writer 版本或运行时行为。每个根类型从空前驱开始，并保留完整的规范化 schema；后续记录引用本记录的 after schema。

### 验证

已运行 `pnpm exec tsx scripts/gen-persistence-catalog.ts` 生成当前目录，并运行 `pnpm run persistence-changes --baseline 2026-09-11-initial` 创建此基线及其 schema 快照。

### 开发备注

无。
