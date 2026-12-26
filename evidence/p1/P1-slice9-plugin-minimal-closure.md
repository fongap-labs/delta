# P1 切片 9：统一插件机制与样本闭环证据（§24.1）

- Stage: P1 | Slice: Minimal Plugin Closure | Mode: 无模型确定性真实运行
- 规范依据: §8、§24.1、§27.7

## 真实验证结果

| 检查 | 真实输出 |
|---|---|
| `plugin-manager` 生命周期单测（tools / operations / registry / diagnostic / install-spec / bundle-detail） | `6 passed (6) / 152 passed (152)`，12.52s |
| `plugin-market` 单测（tools / configuration / repository-address）+ ACP 审批 + 权限预设 | `5 passed (5) / 54 passed (54)`，2.97s |
| `custom-plugin-inventory.mjs` | `341 packages in 63 groups match the frozen baseline`；`a2a=absent, office engines=6, vendor=8`，exit 0 |
| 真实 web profile 装配（`dsh --profile web --dump-config`） | 1307 行配置树，包含 `@deepseek-ai/dsh-plugin-manager`、`@deepseek-ai/dsh-client-ui-plugin-manager`、`@delta/worktree`、`@delta/forge` 统一注册条目，exit 0 |
| `native-plugin-isolation.mjs` 外部 bundle 样本 | `@acceptance/isolation-probe` 经真实 profile 安装/发现/注册/加载，四项越权全拒绝，`status: passed`，exit 0 |
| 运行时闭包 | `engine/closure.ts`：8 Delta plugins / 2 Delta extensions / 291 upstream，与冻结值一致 |

## 结论与未闭环维度

统一插件管理机制（发现、注册、配置、启用/停用、权限、执行、状态查询、故障诊断）已由真实测试与真实隔离探针验证，且未出现按来源分治的管理入口或权限规则；Worktree、Forge 已在真实 web profile 中装配。

**覆盖核查**：`tools.spec.ts` 与 `operations.spec.ts` 已在真实 plugin-manager 服务实现上覆盖权限撤销后检查、never 策略、审批取消、分页清单、变更转发、安装/激活/停用/回滚/故障诊断等 9 维度（外部包管理器由测试替身隔离）。

**已补齐（见 `P1-slice10-external-plugin-lifecycle.md`）**：通过真实 npm 外部制品样本 `@deepseek-ai/dsh-tool-todo@0.3.0-rc.5` 与 `runProfilePnpm` 完成九维度真实闭环（含 `registeredTools=1, registeredUnits=1` 的真实执行），不依赖外部 Git/SSH。`manager.spec.ts` 4 项真实外部 Git/pnpm 用例仍为环境限制 FAIL，如实保留，不伪造通过。
