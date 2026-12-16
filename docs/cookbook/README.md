# Cookbook

本目录按具体任务组织：每页从一个真实目标出发，给出步骤、必须遵守的约定和验证方式。概念、类型与架构由链接的权威文档负责，本目录不重复实现。

## 扩展与编写

| 页面 | 适用任务 |
|---|---|
| [扩展插件形态](extension-cookbook.md) | 参考 harness 扩展的既有模式，选择工具、服务或组合点的写法 |
| [添加 workspace 包](adding-a-package.md) | 新建 `@deepseek-ai/dsh-<name>` 包的逐文件清单 |
| [编写工具](adding-a-tool.md) | 面向模型的工具必须满足的约定与最小形态 |
| [添加设置卡片](adding-a-settings-card.md) | 在插件 Config schema 中声明即时字段并提供编辑入口 |
| [贡献系统消息](contributing-system-messages.md) | 通过 `ctx.systemPrompt.section()` 注册具名系统指令 |
| [添加 LLM 适配器](adding-an-llm-adapter.md) | 接入新的模型提供方并实现流式协议 |
| [新增 Remote API](adding-a-remote-api.md) | 声明、注册、消费并测试一个 `ctx.remote` 端点 |
| [添加 Session 格式版本](adding-a-session-format-version.md) | 在不改写已发布数据的前提下添加日志格式版本 |
| [添加插件配图](adding-a-plugin-preview.md) | 为组合包详细介绍文档添加可选的功能配图 |
| [添加 vendored 包](adding-a-vendored-package.md) | 将新的上游 Cordis 包以固定版本引入 `vendor/` |

## 评审与维护

| 页面 | 适用任务 |
|---|---|
| [审阅持久化类型变更](reviewing-persistence-type-changes.md) | 生成、确认并验证会话持久化类型变更 |
| [审查 UI 设计](reviewing-ui-design.md) | 把页面或弹窗作为整体审查，并按设计原则验证修改 |
| [维护 dsh-code-review skill](maintaining-dsh-code-review.md) | 操作员和接任者更新评审 skill 的入口 |
| [在堆叠 PR 链中回应评审](responding-to-pr-review-on-a-stack.md) | 在 `A ← B ← C` 的依赖链中归属和传播修复 |

新增页面时同时更新本索引与 [`docs.manifest.json`](../docs.manifest.json)；`docs/cookbook/**` 由清单的 cookbook 规则自动登记。历史事故与持久化记录不放在本目录。
