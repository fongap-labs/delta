<!-- 由 scripts/gen-doc-graphs.ts 生成，请勿手动修改。
     运行 `pnpm run gen-doc-graphs` 重新生成。 -->

# Tool Execution Pipeline

Built-in executors own raw batch parsing, scheduling, cancellation, and Session call/result logging. This graph shows where their shared invocation pipeline applies policy, hooks, sandboxing, filesystem guards, result rewriting, final-outcome observation, and UI rendering without changing the loop. The `tools/pre-execute` waterfall runs first, monotonic guards run next, and the `tools/execute` and `tools/post-execute` waterfalls follow; the three waterfalls may transform a call. Definition-owned `projectContent` installs prepared content before post-execute; `finalizeContent` and `tools/result` run afterward.

```mermaid
flowchart TD
  model["Assistant 消息包含工具调用块"]
  toolCall["Session 事件：<code>tool/call</code><br/>执行前写入日志"]
  presentCall["UI 待处理卡片<br/>presentCall(args)"]
  pre["<code>tools/pre-execute</code> waterfall<br/>钩子、权限、沙箱"]
  guards["已注册的单调守卫<br/>拒绝或放行；身份不可更改"]
  denied["拒绝或审批未通过<br/>跳过工具主体"]
  approval["<code>ctx.approval</code> 一次性询问<br/>无人处理或无法回答时拒绝"]
  around["<code>tools/execute</code> waterfall<br/>超时、重试、指标（环绕分发）"]
  toolBody["已注册工具的 execute() 主体"]
  fsGate["<code>fs/write-intent</code> 或 <code>fs/edit-intent</code><br/>仅限 tool-fs 修改"]
  owned["工具所属的 Session 事件<br/><code>todo/write</code>、<code>fs/observed</code>、<code>hook/invoked</code>、<code>hook/result</code>、<code>tool/ptc-dispatch</code>"]
  project["ToolDefinition.projectContent<br/>执行前准备文本和图像"]
  post["<code>tools/post-execute</code> waterfall<br/>接受、阻止、替换、添加上下文"]
  normalized["调用流水线规范化<br/>pipeline/result 快照异常转为 isError"]
  finalize["ToolDefinition.finalizeContent<br/>最后一道仅限内容的不变式"]
  final["<code>tools/result</code> 同步通知<br/>冻结后的权威结果"]
  context["当前批次 additionalContexts FIFO<br/>在已记录工具结果后注入 user/message"]
  toolResult["Session 事件：<code>tool/result</code><br/>唯一面向模型的结果"]
  allResults["工具批次已完成<br/>tool/result 事件均已记录"]
  presentResult["UI 已完成卡片<br/>presentResult(args, result)"]
  executor["选定的 ToolExecutor.execute<br/>原始批次、Agent、可选日志步骤"]
  model --> executor --> toolCall
  toolCall --> presentCall
  toolCall --> pre
  pre -->|allow| guards
  guards -->|allow| around
  guards -->|deny| denied
  guards -.->|throw| normalized
  around --> toolBody
  pre -->|deny| denied
  pre -->|ask| approval
  approval -->|allowed-once| guards
  approval -->|rejected, cancelled, unavailable| denied
  approval -.->|throw| normalized
  denied --> project
  pre -.->|throw| normalized
  toolBody --> fsGate
  fsGate --> toolBody
  toolBody --> owned
  toolBody --> around
  around --> project
  project --> post
  project -.->|throw| normalized
  around -.->|wrapper throws| normalized
  post -.->|throw| normalized
  post --> finalize
  normalized --> finalize
  finalize --> final
  final --> toolResult
  toolResult --> presentResult
  toolResult --> allResults
  allResults --> context
```

Filesystem read-before-edit checks stay below `tool-fs` on `fs/*` events. Generic pre/post waterfalls host hooks and approval policy; `ctx.approval` resolves asks before monotonic guards, and owner policy that must not be reordered remains a registered guard. Around-dispatch concerns such as timeouts wrap `tools/execute`. The pipeline losslessly snapshots the candidate result and normalizes a snapshot failure before the visible definition's snapshotted `finalizeContent` callback enforces its synchronous content-only invariant. `tools/result` then observes the immutable, lossless-JSON outcome. This lets hooks span tool families without coupling the tools to one policy service. PTC mode sends both the reserved `run_code` transport and its ordered sub-calls through the pipeline; sub-calls carry the parent token, log `tool/ptc-dispatch`, return denials as binding rejections, and omit `additionalContexts` to preserve call/result adjacency.

维护模式：人工维护 Mermaid 流程图；准确工具 schema 和事件签名见生成目录。
