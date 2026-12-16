# 文档规则

- 遵循根目录 AGENTS.md；本目录规则不授予中央治理例外。
- 文档入口为 `README.md`，机器可读分类为 `docs.manifest.json`。新增、移动或删除文档时同步更新两者；未登记的 Markdown 或 JSON 文档不得留在 `docs/`。`pnpm run verify-doc-manifest` 检查登记与仓库一致；现行、生成、记录、归档和随包内容的边界见 `README.md`。
- 按职责归属维护现行行为：架构见 architecture.md，子系统类型与语义见 subsystems/，包契约见包 README，设计规则见 core-guidelines/，防御规则见 defensive-patterns/，操作流程见 cookbook/，事故见 postmortem/，用户指南见 user/，Delta 专属决策见 docs/delta/。链接权威文档，不复制内容，不恢复已退役的上游 Agent Notes 或技能。
- 教程从前置条件按步骤到达具体结果；参考文档定义查询范围和现行行为。内容较多时分开。上层文档描述下层职责，不重复实现。
- 每个自然段使用一行，保留代码、表格和列表结构。使用明确术语、主体和契约；不重复生成目录、JSDoc、测试过程、已否决方案或实现状态。注释遵循根规则。
- 类型变更同步维护归属文档；保持 TypeScript 示例可编译以及已登记的 type-equiv/public-api 围栏；重新生成参考内容，不手改生成区。
- 人读内容只维护一份简体中文文档，不创建语言后缀副本；技术标识符和代码示例保留英文。
- 当前文件使用相对链接，历史引用使用标签或 PR 编号；通过现有检查验证链接与仓库引用。历史事故和持久化记录保留证据范围。
- 非 AGENTS 文档预算见 scripts/doc-budgets.manifest.json。优先迁移或精简，确有需要才说明预算增加理由。不因长度降低必要覆盖。
