# 仓库专属约定

- 当前开发主线为 `custom`，`main` 是独立历史分支；不得混用两条分支的历史、数据根或发行产物。分支、PR、合并与发布遵循 Action Worker 中央治理。
- 产品定位、隐私边界、兼容契约与验收原则以 [架构治理](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md) 和 [Delta 文档](docs/delta/README.md) 为准；仓库布局与开发流程见 [开发指南](docs/development.md)。
- 保持本地优先数据与 `App/Data/Other` 便携布局，不恢复遥测、强制自动更新或未经批准的网络传输；不引入第二套 Agent 运行时、插件机制或治理系统。
- 修改前阅读适用目录的 `AGENTS.md`；真实 Windows、插件、浏览器与发行验收必须保留实际运行证据，源码或 CI 通过不能替代真实环境验收。
