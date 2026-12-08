<!-- 由 scripts/gen-doc-graphs.ts 生成，请勿手动修改。
     运行 `pnpm run gen-doc-graphs` 重新生成。 -->

# Agent 轮次与步骤生命周期

此时序图补充说明[架构文档](architecture.md#turn-flow)：可持久回放的事实记录在 `session/event`，实时控制与状态则由 `agent/*` 提供。

```mermaid
sequenceDiagram
  participant User
  participant Agent
  participant Driver
  participant Hooks as 钩子监听方
  participant Prompt as ctx.systemPrompt
  participant LLM as ctx.llm
  participant Tools as ctx.tools
  participant Session
  participant SDK as UI 或 SDK 监听方
  User->>Agent: followup(content)
  Agent-->>SDK: <code>agent/inbox/spliced</code>
  Agent-->>SDK: <code>agent/inbox/inserted</code> { message, operation?: 'steer' }
  Agent->>Driver: 排队的工作唤醒驱动器
  Driver-->>SDK: <code>agent/status</code> running
  Driver->>Session: <code>turn/start</code>
  Note over Agent,Driver: 领取待处理的下一步输入及一条排队提示
  Driver-->>SDK: <code>agent/inbox/spliced</code> 仅删除已领取项
  Driver-->>SDK: <code>agent/inbox/claimed</code> 每条消息包含 { message, turn }
  Driver->>Tools: 每个拟执行步骤解析一次 resolve({ agent, modelSelection, signal })
  Driver->>Prompt: <code>system-prompt/assemble</code> waterfall with the step tool set
  Driver->>Hooks: <code>agent/pre-step</code> waterfall
  Hooks-->>Driver: 返回权威拒绝结果或 enter(messages)
  alt 拒绝拟执行步骤、首批为空或 pre-step 失败
    Driver-->>Driver: 已领取批次保持移除，当前轮次不消耗步骤
  else 进入拟执行步骤
  Driver->>Session: <code>step/start</code>
  Driver->>Hooks: <code>agent/request</code> waterfall
  Driver->>LLM: prepareCall(config, signal)
  Note over Driver,LLM: 任一异步阶段取消都不会写入 system 或 user 消息
  Note over Driver,Session: 使用已准备的调用能力同步准入
  Driver->>Session: <code>system/message</code> 按节点顺序协调
  Driver->>Session: <code>user/message</code> 为每条已进入的消息写入记录
  Driver->>Session: 按需写入 <code>request/header</code> 与 <code>request/context</code>
  Driver->>Driver: 根据日志生成并冻结请求
  Driver->>LLM: 通过 <code>llm/stream</code> waterfall 发起已绑定的准备调用
  LLM-->>Driver: StreamChunk*
  Driver-->>SDK: <code>agent/assistant-stream</code> chunk*
  alt 最终适配器失败或请求以终止性带内错误结束
    Driver->>Session: <code>assistant/attempt</code>
    Driver-->>SDK: <code>agent/assistant-stream</code> committed end
    Driver->>Hooks: <code>agent/request-error</code> waterfall
    Hooks-->>Driver: 返回重试操作或保留原始错误
    Note over Driver,LLM: 在当前步骤重试：重新准备并协调同一渲染内容，不重复 pre-step 或 user 消息
  else 模型请求成功
  Driver->>Session: <code>assistant/message</code>
  Driver-->>SDK: <code>agent/assistant-stream</code> committed end
  Driver->>Tools: 按 executionMode 分类待处理调用
  loop 屏障与有界滚动池；启动前重新分类
    opt 开始调用
      Driver->>Session: <code>tool/call</code>
      Driver->>Tools: 按序执行 pre，并发执行 execute
      Tools-->>Session: tool-owned events when applicable
    end
    opt 模型顺序中的下一条结果已就绪
      Driver->>Tools: 按序执行 post
      Driver->>Session: <code>tool/result</code>
    end
  end
  Driver->>Session: <code>step/end</code>
  Driver->>Tools: 释放当前步骤的工具集
  opt 自然停止且下一步收件箱为空
    Driver->>Hooks: <code>agent/turn-stopping</code> 串行终止检查点
  end
  opt 存在待处理的下一步输入
    Driver-->>Driver: 领取待处理的下一步输入
    Driver-->>SDK: <code>agent/inbox/claimed</code> 每条消息包含 { message, turn }
    Driver->>Hooks: <code>agent/pre-step</code> waterfall
    Hooks-->>Driver: 返回权威拒绝结果或 enter(messages)
  end
  end
  end
  Driver->>Session: <code>turn/end</code>
  Driver-->>SDK: <code>agent/status</code> idle
```

`assistant/message` 事件记录每次成功的提供方调用，包括无内容和以 `max-tokens` 结束的调用，并嵌入精确且紧凑的定时流。空内容不会进入派生历史。失败、重试、取消或流错误的调用若在结束时没有 surface 消息，则将流记录为 `assistant/attempt`。实时 `agent/assistant-stream` 分块帧是临时数据；回放读取两种持久化结束记录之一，而进程若在结束前强制退出，则不会留下持久化的 attempt 流。

`dsh-compaction-basic` 在请求生成前通过 `agent/pre-step` 处理压力，并且仅在标准上下文溢出时使用 `agent/request-error`。任一触发条件满足后，会先按需裁剪工具结果，再选择摘要。恢复在当前步骤内运行；仅当裁剪或摘要推进 surface 替换代次时才重试，否则保留原始请求错误。每次重试都会准备调用，并在生成请求前协调保留的渲染内容，不重复组装、pre-step 或 user 准入。

返回的 `agent/pre-step` 决策具有权威性；监听器包装 `next()` 时应保留下游消息和 `startsRequestSeries`，除非有意替换。后续领取操作取得下一步批次后，控制指令和注入上下文会经过同一 waterfall。

需要可回放对话记录的 SDK 使用者应读取 `session/event`；`agent/*` 是实时协调 API，负责队列／状态、提示拦截、请求构建、控制、续接和错误。

维护模式：人工维护 Mermaid 时序图；准确事件签名见生成的 Cordis 目录。
