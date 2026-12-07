# LSP 语义代码导航

Delta 的 LSP 能力分为三个包：[dsh-lsp](../../packages/lsp/lsp) 提供 **ctx.lsp** 能力 seam，按文件扩展名选择提供方；[dsh-lsp-stdio](../../packages/lsp/lsp-stdio) 通过 **ctx.fs** 读取源文件、通过 **ctx.subprocess** 管理 stdio 语言服务器；[dsh-tool-lsp](../../packages/lsp/tool-lsp) 注册面向模型的只读 **lsp** 工具。运行时没有引入另一套 Agent 或工具执行流程。

## 支持的查询

能力 seam 与工具只暴露四种语义操作：*goToDefinition*、*findReferences*、*goToImplementation* 和 *hover*。坐标采用 UTF-16：协议和 seam 使用从零开始的行列，模型工具接受从一开始的行列并在边界转换。导航结果、悬停文本、单条协议消息、stderr 尾部和打开的文档均有大小限制。该工具不提供编辑、符号搜索、诊断、调用层级或通用 JSON-RPC 操作。

没有提供方处理文件扩展名时，查询以结构化 **LSP_UNAVAILABLE** 错误失败。引用查询包含声明位置。空位置和无悬停内容属于成功的空结果；调用者超时、取消和提供方错误会保留名称与错误码。服务器返回的目标位置只作为结果展示，提供方不会读取目标文件。

## 启用方式

基础组合包含三个插件行，但都默认关闭。仓库不附带语言服务器；启用前，用户需要自行安装所需的可执行文件，并通过 profile 的 cordis.patch.yml 显式开启 seam、stdio 提供方和工具，例如：

    - insert:
        - id: lsp
          disabled: false
        - id: lsp-stdio
          disabled: false
          config:
            servers:
              typescript:
                command: typescript-language-server
                args: [--stdio]
                extensionToLanguage:
                  .ts: typescript
                  .tsx: typescriptreact
        - id: tool-lsp
          disabled: false

命令通过 argv 启动，不经 shell；每个服务器的 id、命令、参数、扩展名映射、可选环境变量和协议上限都由 profile 配置。servers 至少需要一个配置项。实际 profile 应按所安装服务器填写 language id 与扩展名，不要假定仓库中存在服务器。

## 文件与进程边界

stdio 提供方用 **ctx.fs** 解析工作区和查询源文件，并拒绝解析到规范工作区之外的查询源；工作区及源文件大小、UTF-8 内容和常规文件类型由文件系统 seam 校验。语言服务器和文件系统必须处于同一执行世界，以便服务器打开相同的工作区文件。

配置的服务器以普通子进程运行，拥有当前子进程提供方授予的文件系统、进程和网络访问。Delta 不会为 LSP 服务器添加进程沙箱或网络隔离；工作区内的源读取约束不限制服务器自身的其他访问。父环境使用共享子进程 seam 的凭据清理规则；profile 显式配置的 env 会传给子进程，因此应只提供运行服务器必需的值，并将可能含有凭据的配置视为敏感数据。

## 错误与生命周期

**ctx.lsp** 对 provider id 和扩展名路由执行冲突检查。stdio 提供方按规范工作区管理语言服务器实例，同一实例串行处理查询；每次查询读取当前源文本，临时打开、查询并关闭文档，服务释放时关闭已运行实例。失败时可能报告 **FsError**，或 **LSP_INVALID_PROVIDER**、**LSP_CONFLICT**、**LSP_UNAVAILABLE**、**LSP_FILE_OUTSIDE_WORKSPACE**、**LSP_UNSUPPORTED_OPERATION**、**LSP_UNSUPPORTED_ENCODING**、**LSP_MALFORMED_RESPONSE**、**LSP_SERVER_ERROR**、**LSP_SPAWN_FAILED**、**LSP_SERVER_EXITED**、**LSP_PROTOCOL_ERROR**、**LSP_MESSAGE_TOO_LARGE** 和 **LSP_DISPOSED**。每种失败及其触发条件见对应包 README。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

本区域由 `scripts/gen-cordis-catalog.ts` 从源码生成；`doc-sync` 中的 `pnpm run verify-cordis-catalog` 会检查新鲜度，运行 `pnpm run gen-cordis-catalog` 可重新生成。签名代码块保留英文源码 JSDoc；派发模式见 [Cordis 入门](../cordis-primer.md#dispatch-modes)，框架继承的 `ctx` API 见[继承 API](../cordis-api/inherited.md)。

<a id="ctxlsp--lsp"></a>

### `ctx.lsp` — `Lsp`

```ts cordis-catalog
/**
 * `ctx.lsp`. Holds the id reservations and the extension→route table; both are populated and cleared
 * together per provider so a route always has a live provider.
 */

/**
 * Register a provider, atomically reserving its id and every normalized extension. Any conflict
 * or invalid input publishes nothing and throws LspError; the returned disposer releases all
 * reservations. Registration lifetime belongs to the calling fiber.
 * @param provider - The backend to register.
 * @returns A synchronous disposer releasing the id and all extension reservations.
 */
registerProvider(provider: LspProvider): () => void

/**
 * Select a provider by the file extension and run one normalized semantic query.
 * Selection is per query and independent of registration order.
 * @param request - The normalized query.
 * @param signal - Optional cancellation forwarded to the selected provider.
 * @returns The normalized, closed-union result.
 * @throws LspError with code LSP_UNAVAILABLE when no provider handles the source extension.
 */
async query(request: LspQueryRequest, signal?: AbortSignal): Promise<LspQueryResult>
```

源码：[`packages/lsp/lsp/src/index.ts`](../../packages/lsp/lsp/src/index.ts)
<!-- END GENERATED cordis-surface -->