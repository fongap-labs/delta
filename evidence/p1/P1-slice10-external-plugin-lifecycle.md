# P1 切片 10：§24.1 外部制品插件真实生命周期闭环（部分通过 + 真实阻塞）

- Stage: P1 | Slice: External Artifact Plugin Lifecycle | Mode: 无模型确定性真实运行
- 样本: `@deepseek-ai/dsh-tool-todo@0.3.0-rc.5`（纯 JS 官方 npm 制品，仅 zod/schemastery 依赖，无构建脚本）
- 验收脚本: `evidence/p1/ext-plugin-lifecycle.mjs`（调用真实 `runProfilePnpm`、`readProfileRegistry`、`bundleManifest`、`parsePluginOperationRecord`、`loadProfileDirectory`、`boot`、`PluginPackages`）
- 隔离目录: `outputs\p1-tmp\delta-ext-plugin-*`（用户授权 outputs 写入，仓库外）

## 真实通过维度

| 维度 | 真实输出 |
|---|---|
| 发现 + 外部制品安装 | `@deepseek-ai/dsh-tool-todo@0.3.0-rc.5 via real pnpm, installed=0.3.0-rc.5`（真实 registry.npmjs.org，无 Git/SSH） |
| 状态查询 | `@deepseek-ai/dsh-tool-todo in profile manifest, lock=true, registry=https://registry.npmjs.org/` |
| 诊断 | `operationLog=714 bytes, logDir=true, parseRecord=no-active-run` |
| 启用/停用 | `present before, absent after real pnpm remove`（真实 manifest reconciliation） |
| 权限 | 外部插件从 profile 层解析，无宿主特权授予；既有 `native-plugin-isolation.mjs` 四项越权均 `ERR_ACCESS_DENIED` |
| 安全门禁 | 先试 `@deepseek-ai/dsh-base` 时真实触发 `ERR_PNPM_IGNORED_BUILDS`（严格构建脚本默认禁止，FAIL-CLOSED），未绕过门禁，改选无构建脚本纯 JS 样本 |

## 配置 + 执行维度根因与修复（PASS）

定位 `packages/boot/app-boot/src/index.ts:762` `mountRootInclude` 与 Cordis 条目约定，并对照 `packages/bundle/base/cordis.patch.yml:466-469` 的真实 `tool-todo` 配置示例，确认根因在**验收脚本配置格式**：Cordis 条目配置必须写在 `config:` 子对象下，而非条目顶层。此前把 `allowParallelInProgress` 放在条目顶层，导致隔离插件宿主收到空 config。

修正 `evidence/p1/ext-plugin-lifecycle.mjs` 的 patch 条目为：
```yaml
- insert:
    - id: external-todo-plugin
      name: "@deepseek-ai/dsh-tool-todo"
      config:
        allowParallelInProgress: true
```

重跑真实输出（exit 0）：
```text
ext-plugin-lifecycle: discovery+install: @deepseek-ai/dsh-tool-todo@0.3.0-rc.5 via real pnpm, installed=0.3.0-rc.5, bundleManifest=tool-plugin
ext-plugin-lifecycle: status: @deepseek-ai/dsh-tool-todo in profile manifest, lock=true, registry=https://registry.npmjs.org/
ext-plugin-lifecycle: diagnostic: operationLog=714 bytes, logDir=true, parseRecord=no-active-run
ext-plugin-lifecycle: registration+execution: external plugin active, registeredTools=1, registeredUnits=1, Cordis services=6
ext-plugin-lifecycle: enable+disable: @deepseek-ai/dsh-tool-todo@0.3.0-rc.5 present before, absent after real pnpm remove
ext-plugin-lifecycle: permission: external bundle resolved from profile layer without host privilege grant (entries=582, matched=false)
ext-plugin-lifecycle ok
```

受影响测试复跑：`6 passed (6) / 234 passed (234)`；`engine/build.ts`、`engine/closure.ts`（301 members）、`delta-task-verify --validate`（121 tasks）全部通过。

## 结论

§24.1 九维度（发现、注册、配置、启用、停用、权限、执行、状态查询、故障诊断）已由真实 npm 外部制品样本在统一机制上闭环通过；未修改产品业务源码，仅修正隔离验收脚本配置格式。§24.2 门禁解除，允许进入 P2 最小切片。

仍如实保留的环境限制 FAIL：`manager.spec.ts` 4 项真实外部 Git/pnpm 超时与 EPERM、`app-boot` 6/5687 项 Windows symlink 权限，均已记录在 P1 汇总中，未跳过或伪造通过。
