<!-- 由 scripts/gen-doc-graphs.ts 生成，请勿手动修改。
     运行 `pnpm run gen-doc-graphs` 重新生成。 -->

# 工具执行流水线

内置执行器负责批次解析、调度、取消，以及 Session 调用和结果日志。本图展示共用调用流水线如何在不改变循环的情况下应用策略、钩子、沙箱、文件系统守卫、结果改写、最终结果观察和 UI 渲染。`tools/pre-execute` 流水线先运行，随后执行单调守卫，再依次运行 `tools/execute` 和 `tools/post-execute` 流水线；三条流水线都可以转换调用。工具定义拥有的 `projectContent` 会在 post-execute 前安装准备好的内容，之后运行 `finalizeContent` 和 `tools/result`。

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

`tool-fs` 在 `fs/*` 事件上执行读取后再编辑检查。通用的 pre/post 流水线承载钩子和审批策略；`ctx.approval` 会在单调守卫前处理审批请求，不能重排的所有方策略则保留为已注册守卫。超时等分发外围逻辑包裹 `tools/execute`。流水线会无损快照候选结果，并在可见定义的 `finalizeContent` 回调执行前规范化快照失败；该回调只允许同步修改内容。之后 `tools/result` 观察不可变的无损 JSON 结果。这样钩子可跨工具族工作，同时不让工具依赖单一策略服务。PTC 模式会将保留的 `run_code` 传输及其有序子调用都送入流水线；子调用携带父 token、记录 `tool/ptc-dispatch`、通过绑定拒绝返回阻止结果，并省略 `additionalContexts` 以维持调用和结果相邻。

维护模式：人工维护 Mermaid 流程图；准确工具 schema 和事件签名见生成目录。
