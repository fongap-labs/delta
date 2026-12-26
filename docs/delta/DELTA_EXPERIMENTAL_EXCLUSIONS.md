# DSH 实验实现与产品依赖排除边界

Delta 保留 CUA、浏览器操作、Forge、Worktree 等已批准的产品能力；不直接吸收 Harness 处于实验状态的实现。应评估稳定上游实现或 Delta 自有实现，并核查许可证、依赖和真实可用性，不能通过重命名上游实验代码规避排除要求。详见[四项产品能力与实现来源](DELTA_FEATURE_SOURCES.md)。

## 永久排除边界

后续 DSH 裁剪和产品装配继续排除以下实现与行为：

- `packages/experimental` 及任何随包装配的 `@deepseek-ai/dsh-experimental-*` 包。
- 旧工作区中的 `packages/session/session-log-deepseek`、`packages/llm/plugin-package-inventory-deepseek`、`packages/client/ui-settings-session-log`、`packages/client/product-analytics`，以及承担产品遥测、分析、会话日志上传或插件包清单上传的等效实现。
- 未经批准的上游自动更新源、上游下载来源和强制更新来源。
- 构建、测试或发行时实时克隆 DSH 仓库或抓取 DSH 源码。

这些路径来自已清理的历史工作区，是识别被排除实现的依据，不表示它们存在于当前 `main`。

## 门禁状态

当前 `main` 没有产品源码和 `scripts/delta-verify.mjs`，因此这里的边界是后续重建必须遵循的规则，不表示现有源码门禁正在运行。重新引入产品源码时，必须恢复可执行的静态门禁和对应回归测试，验证实验包、遥测、上传及上游自动更新边界；测试夹具或历史证据中的名称不等于进入产品运行闭包。
