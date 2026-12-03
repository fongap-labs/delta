<!-- 由 scripts/gen-doc-graphs.ts 生成，请勿手动修改。
     运行 `pnpm run gen-doc-graphs` 重新生成。 -->

# 文档关系图索引

这些图展示生成目录未呈现的关系，可用于查找包依赖、能力 seam、事件流、模型可调用工具、应用组合和运行时生命周期。准确签名和类型定义见[子系统页面](subsystems/core.md)（类型及生成的 Cordis API 区域）与[工具目录](tool-catalog.md)。

图索引由 `scripts/gen-doc-graphs.ts` 维护；代码中的生成规则与各页面的维护模式共同定义其更新方式。

| 图 | 维护方式 |
| --- | --- |
| [模块依赖图](module-graph.md) | `自动生成` |
| [工具 schema 目录与包映射](tool-catalog.md) | `自动生成` |
| [能力 seam 与核心服务](capability-seams.md) | `混合生成` |
| [DSH 基础组合](../apps/cli/composition.md) | `混合生成` |
| [事件生产方与消费方矩阵](event-producer-consumer.md) | `混合生成` |
| [Agent 轮次与步骤生命周期](agent-lifecycle.md) | `人工维护` |
| [工具执行流水线](tool-execution-pipeline.md) | `人工维护` |

运行 `pnpm run gen-doc-graphs` 重新生成；运行 `pnpm run verify-doc-graphs` 检查生成结果是否最新。

维护模式：混合维护：每个链接页面均标注自动生成、混合生成或人工维护。
