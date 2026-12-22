---
description: "Delta 研究证据能力：带来源的论断、交叉验证与查询工具，独立于长期记忆插件。"
kind: "package-reference"
---

# @delta/research

## 概述

`@delta/research` 提供研究证据工具 `research_evidence`：记录带来源的论断、按工作区查询并以交叉验证标记佐证，或永久删除单条论断。数据保存在本地存储域 `delta_research`（v1，per-record，表 `claims`）。插件通过 Cordis 原生机制注册，不新增进程、SDK 或独立服务。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```yaml
- name: '@delta/research'
  config:
    enableResearch: true
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enableResearch` | `true` | 挂载研究证据工具及其持久化域；为 `false` 时插件不提供工具 |

工具每次读取、记录或删除都经过既有审批与工作区校验；查询仅在工作区所有者确认后返回数据，返回内容标记为不可信。

<a id="understand-the-implementation"></a>
## 理解实现

- `src/index.ts`：插件入口，打开 `delta_research` 存储域并注册工具。
- `src/research.ts`：证据模型、规范化、佐证判断、记录与查询的纯逻辑。
- `src/research-tools.ts`：`research_evidence` 工具定义，使用本包 `src/locale/` 资源，并复用 `@delta/memory` 公开的 `guards` 工具辅助（审批、工作区校验、序列化）。

依赖方向单向：Research 可以调用 Memory 的公开接口，Memory 不依赖 Research；长期记忆未装配时，研究工具仍可独立运行，涉及长期知识复用的部分明确降级而不伪造结果。

<a id="further-exploration"></a>
## 进一步探索

长期记忆与知识能力见 [`@delta/memory`](../memory/README.md)。存储域契约见 [`@deepseek-ai/dsh-storage-domain`](../../storage/storage-domain/README.md)，审批见 [`@deepseek-ai/dsh-user-approval`](../../interaction/user-approval/README.md)。

<a id="dev-note"></a>
## 开发备注

独立测试见 `tests/schema-compat.spec.ts`（R-A10 数据兼容）；其余验收通过 `delta-tasks.json` 的 G93 切片记录。修改证据模型或存储域版本时必须同步 `research.ts` 的规范化规则、`delta_research` 域 schema 与台账中的 R-A10 数据兼容证据。

## 模型体验

### 研究证据工具

#### 模型所见

`research_evidence` 工具的 JSON schema 由 `src/research-tools.ts` 注册：`action` 取 `record`、`query` 或 `forget`，并携带 `workspace_id`、`statement`、`kind`、`sources` 等参数；结果返回含 `status` 与 `entries` 的对象，来源文本标记为不可信。

#### Token 影响

一次调用只回传本工作区匹配的条目；论断与来源按存储上限截断，不自动注入会话上下文。

#### KV Cache 影响

工具 schema 在插件装配时固定，不随调用变化，因此不会破坏既有前缀缓存。

## 已知限制 / 待办 / 后续工作

- 仅支持本地存储域 `delta_research` 的逐条记录；不提供跨工作区共享、语义检索或自动研究编排。
- Research 复用 `@delta/memory` 公开的 `guards` 子路径；长期记忆插件未装配时基础研究工具仍可运行，但不会伪造长期知识复用结果。
