---
description: "Delta 产品标识的唯一来源：产品名称、描述、主代理自我介绍、系统提示词身份，以及必须保留的 DSH 兼容标识清单。"
kind: "package-reference"
---

# @delta/product-brand

## 概述

`@delta/product-brand` 集中管理 Delta 对外品牌文本，并在 Host 组合中覆盖上游默认的 `harness:identity` 系统提示词段落。界面、提示词和维护文档引用同一组常量，避免把产品名称分散硬编码。

它只改变呈现身份，不替换包名、协议字段、插件契约或必要兼容标识。Delta 自主管理默认数据根 `~/.delta` 与 `DELTA_HOME`；`dsh` 命令、`@deepseek-ai/dsh-*` 包名、显式旧变量 `DSH_HOME`、`engines.dsh` 与 `dsh.client` 等标识属于兼容面，继续在明确边界内运行。`COMPATIBILITY_IDENTIFIERS` 导出这些标识，供审计和测试核对。

## 目录

- [概述](#概述)
- [行为](#行为)
- [配置与边界](#配置与边界)
- [开发备注](#开发备注)
- [模型体验](#模型体验)
- [已知限制 / 待办 / 后续工作](#已知限制--待办--后续工作)

## 行为

- 导出 `PRODUCT_NAME`、`PRODUCT_DESCRIPTION`、`AGENT_ROLE`、`AGENT_INTRODUCTION` 与 `SYSTEM_IDENTITY`。
- `AGENT_INTRODUCTION` 和 `PRODUCT_DESCRIPTION` 分别提供英文与简体中文文本；Agent 指令使用英文，界面按自身语言选择。
- 注册 `delta_product` 与 `delta_agent_introduction` 提示词变量，供完整 persona 或部署补丁引用。
- 以相同段落名覆盖 `harness:identity`，因此不修改 `@deepseek-ai/dsh-system-prompt` 的默认实现；未挂载本插件的兼容组合保持上游默认行为。
- `COMPATIBILITY_IDENTIFIERS` 列出 `DELTA_HOME` 数据根、显式旧 `DSH_HOME` 兼容变量及不得为品牌统一而改名的技术标识。

## 配置与边界

本插件没有配置项，也不读写用户数据。它必须挂载在 `system-prompt` 行之后；`complete: true` 的 persona 仍按系统提示词契约独占组装，Brand 覆盖不会追加文本。

## 开发备注

测试使用真实 Cordis、SystemPrompt 与 SessionProjectionRegistry 验证覆盖顺序和变量解析，不以字符串搜索代替运行时组装。

## 模型体验

### 产品身份

#### 模型所见

挂载后，`harness:identity` 段落显示 Delta 的主代理身份，说明其负责理解需求、执行任务、协调能力并交付结果，也说明可管理文件与代码、执行命令、调用插件与技能、协调多个代理。需要完整 persona 的部署可通过 `delta_product` 和 `delta_agent_introduction` 变量引用同一组文本。

#### Token 影响

身份段落每轮进入系统提示词，长度固定；变量只在被 persona 引用时贡献文本。覆盖不增加工具 schema 或运行时上下文行。

#### KV Cache 影响

同一 Delta 版本下身份文本稳定，因此不破坏提示词前缀缓存；升级品牌文本会使旧前缀失效，需重新计费一次。

## 已知限制 / 待办 / 后续工作

- 只覆盖呈现身份：不替换包名、协议字段、插件契约或 `DSH_HOME` 等兼容标识，品牌统一不得据此改名。
- 必须挂载在 `system-prompt` 行之后；`complete: true` 的 persona 独占组装时 Brand 覆盖不追加文本。
