# 仓库专属约定

## 权威产品合同
- 架构、产品边界及合同以 `docs/DELTA_BLUEPRINT.md`、`docs/architecture/target-architecture.md`、`runtime-public-contract.md`、`capability-abi.md`、`docs/governance/REPOSITORY_BOUNDARY.md` 和 `CONTRACT_GOVERNANCE.md` 为准。
- Delta Foundation 拥有唯一权威平面和运行时。可选扩展仅使用公开合同，不依赖 Foundation 内部实现。
- TypeScript 负责产品交互；Rust 负责运行时与权威状态；Worker 仅作为受控执行边界。

## 变更约定
- PR 标题、变更日志和语言规则遵循 Action Worker 中央规范及 PR Gate；不得在本仓库复制中央规则。
- 仓库项目架构与边界合同优先于实现文档，后者优先于 README 和示例；不得绕过中央信任、门禁、发布或仓库治理合同。
- 命名、变更日志和开发流程细则参阅 Action Worker 的 `docs/03_NAMING_CONVENTIONS.md`、`docs/04_CHANGELOG_CONVENTIONS.md` 和 `docs/DEVELOPMENT_GUIDE.md`。
