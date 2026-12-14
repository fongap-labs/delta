# ADR-0095：Coding 工作方向与模块边界

状态：已接受

## 背景

`DELTA_BLUEPRINT.md` 与 `target-architecture.md` 曾把 Coding 排除在产品范围外；同时，代码任务实际使用的文件、命令、验证及成果交付仍由 Delta 的通用 Runtime 提供。该矛盾会让 Coding 能力、权限和未来外部 Agent 边界缺少统一合同。

## 决定

1. Delta 覆盖日常办公、研究分析、内容创作和 Coding 四个产品方向，共用一个 Experience、Runtime、Trust、Work 和 Capability 体系。Coding 不另建 IDE、产品核心或独立 Runtime。
2. 逻辑职责按 Experience、Runtime、Intelligence、Trust、Work、Capability、Automation、Storage、Platform 表达。它们用于确定状态所有权和依赖方向，不要求逐项创建 crate、package、进程或服务。
3. 每个领域的正式状态只有一个权威所有者。Storage 提供底层持久化适配，不取得业务状态所有权；Platform / Transport 承载业务合同，不复制 Runtime 或 Trust。
4. 稳定、版本化合同用于公开 SDK、跨进程和扩展边界。Rust 内部模块使用清晰的私有接口，不为每层逻辑增加转发抽象。
5. Coding 工具、外部 Agent 与 Harness 兼容均须经过 Delta 的工作区授权、审批、出站控制、沙箱、Ledger 与成果验证。外部适配器是可选能力；无法满足控制要求时不得接入。
6. 本决定不代表 Harness 插件兼容、外部 Agent、团队协作、远程 Transport 或 Docker 已经实现。能力按可运行、可验证的独立切片交付。

## 后果

- 产品与目标架构文档采用四个产品方向及九个逻辑职责域。
- Coding 先复用现有受控文件、搜索、Shell、Artifact 与 Validation 路径；不新增独立 Runtime。
- `grep` 只搜索运行时已授权的路径，限制扫描量，跳过常见凭据和生成目录，并在结果中遮蔽常见凭据格式。
- Headless、外部 Agent、Harness 兼容和部署能力仍以各自 PR 的实际运行证据为准。
