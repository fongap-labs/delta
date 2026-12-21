---
description: "每轮用户输入后的元数据提醒：日期、星期、平台与语言，按 DeepSeek 聊天应用的最新提醒格式追加一行可持久化上下文。"
kind: "package-reference"
---

# @deepseek-ai/dsh-latest-reminder

## 概述

`dsh-latest-reminder` 在每一步接纳了真人输入时，向其消息之后追加一行持久化、带来源归属的提醒：`<日期>,<星期>,<位置>,<平台>,<语言>`。位置段为空 - 宿主并不知道用户的位置。该提醒作为 user 角色消息写入会话日志，来源为 `latest-reminder` 插件自身，因此可回放、可审计。工具结果步骤与没有真人输入的步骤不会追加任何内容。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制 / 待办 / 后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在需要让模型知道当前日期、星期、平台与用户语言的组合中挂载本插件。

### 配置

- `language`：提醒语言（`zh`/`en`/`ja`/`es`/`fr`/`de`/`ru`/`pt`）。省略时使用宿主进程语言，无对应条目时回退英语。
- `timeZone`：用户输入未携带浏览器时区时用于日期的 IANA 时区。省略时使用进程时区。非法时区会让插件加载失败（`LATEST_REMINDER_INVALID_CONFIG`）。

```yaml
- name: '@deepseek-ai/dsh-latest-reminder'
  config:
    language: zh
    timeZone: Asia/Shanghai
```

<a id="understand-the-implementation"></a>
## 理解实现

- 在 `agent/pre-step` 上注册前置监听器：先让后续处理链完成，再在非拒绝、未取消的决策后追加提醒。
- 只读取进入本步消息中最后一条真人消息；它携带的浏览器时区优先于配置的回退时区。
- 提醒正文由固定词表与数字组成，不会提前闭合 `<system-reminder>` 框架。

<a id="dev-note"></a>
## 开发备注

语言词表与渲染在 `reminder.ts`；时区优先取用户消息携带的浏览器时区，其次配置，最后进程时区。测试覆盖多语言星期表、跨日时区、非法时区加载失败与监听器的生命周期。

<a id="model-experience"></a>
## 模型体验

### 最新提醒

#### 模型所见

每轮真人输入后，会话中多一条 user 角色消息：`<system-reminder>` 包裹的一行 `<日期>,<星期>,<位置>,<平台>,<语言>`（位置段为空，平台为 `Web`）。工具结果步骤与没有真人输入的步骤不追加任何内容。

#### Token 影响

每轮固定增加一行短文本；语言词表固定，不随输入增长。不改变工具 schema，不增加其他上下文行。

#### KV Cache 影响

提醒追加在真人消息之后、请求末尾附近，不改变此前消息的前缀，因此不使已有 KV 缓存失效；新增行本身只计一次。

## 已知限制 / 待办 / 后续工作

<a id="known-limitations-and-deferred-work"></a>

- 位置段恒为空：宿主没有用户位置信息。
- 平台段固定为 `Web`；移动端客户端才写作 `App`。
- 星期与语言名使用内置词表，新增语言需要在此包中添加条目。
