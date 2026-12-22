---
description: "OpenAPI 业务接入：解析 OpenAPI 3.0/3.1 规范并把操作转换为 Agent 可调用工具定义的宿主与维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-openapi

## 概述

`dsh-openapi` 解析 OpenAPI 3.0/3.1 文档，列出其中的操作，并把单个操作转换为 Delta 的工具定义（稳定的工具名、有界描述、由参数与 JSON 请求体推导的参数 schema）。它只做规范解析与契约转换：不发起网络请求，不持有凭据，不注册工具。调用方负责把转换结果交给现有的工具注册、权限与凭据机制。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制 / 待办 / 后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

```ts
import { listOpenApiOperations, openApiToolDefinition, parseOpenApiDocument } from '@deepseek-ai/dsh-openapi'

const document = parseOpenApiDocument(JSON.parse(specText))
const tools = listOpenApiOperations(document).map(entry => openApiToolDefinition(document, entry))
```

### 输入约束

- 只接受 `openapi` 字段为 `3.0.x` 或 `3.1.x`、且带有 `info.title` 与 `paths` 的文档。
- 已废弃（`deprecated: true`）的操作不会列出。
- 参数：路径参数强制必填；查询/头部参数按声明；`application/json` 请求体折叠为单个 `body` 属性。

<a id="understand-the-implementation"></a>
## 理解实现

- `document.ts`：校验、操作枚举与本地引用解析（`#/components/...`，带环检测）。
- `tool.ts`：把 schema 映射到受约束的 Delta 值 schema 子集（string/integer/number/boolean/array/object/enum），不支持的构造降级为无约束 JSON。

<a id="model-experience"></a>
## 开发备注

本包只做 OpenAPI 文档到工具定义的静态映射，不发起网络请求。修改映射规则时请同步更新同目录测试与上文的能力说明，并运行 `pnpm run doc-sync` 校验文档。

## 模型体验

本包只间接影响模型：它生成工具定义，由调用方的工具注册决定模型如何看到这些工具，描述会被截断到 2000 字符。

#### KV Cache 影响

工具定义在装配时生成并固定，不随会话调用变化，因此不影响前缀缓存。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制 / 待办 / 后续工作

- 不支持远程或非本地 `$ref`；引用环直接报错。
- 暂不构建实际 HTTP 请求（认证、超时、限流、重试、SSRF 防护）与响应结构化处理。
- `oneOf`/`anyOf`/`allOf`、文件上传与 multipart 请求体暂降级为 JSON 值。

## 开发备注

本包只做 OpenAPI 文档到工具定义的静态映射，不发起网络请求。修改映射规则时请同步更新同目录测试与上文的能力说明，并运行 `pnpm run doc-sync` 校验文档。
