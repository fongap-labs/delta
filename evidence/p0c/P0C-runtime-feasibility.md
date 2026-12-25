# P0C 正式 Runtime 可行性核查（R0–R2）

- Stage: P0C | Slice: Formal Runtime Feasibility | Mode: Read-only + 临时制品摘要校验（临时 tarball/解包目录已清理）
- 规范依据: §10、§11（含 §11.8）、§12、§14、§17、§23 P0C
- 基线 HEAD: `基线/施工提交（SHA 可由 git rev-parse 取得）`（custom）
- 唯一权威版本锁: `engine/lock.json` → `dsh-v0.3.0-rc.5` / `42235f1263a2e7bd2e07617d27f498dcbb77a261`

## 1. R0 正式 npm Runtime 真实校验

`npm view @deepseek-ai/dsh@0.3.0-rc.5` 与 `npm pack` 实测：

| 项 | 结果 |
|---|---|
| 包名/版本 | `@deepseek-ai/dsh@0.3.0-rc.5` |
| 来源 | `https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-0.3.0-rc.5.tgz`，repository `deepseek-ai/deepseek-harness`（directory `apps/cli`） |
| `dist.integrity` | `sha512-EhmlJGikusfAdsk1JNXL6xZB56KL534ABYAzPFAX+/iRoiJuWrFE1ODtIp3goasOMCK6bVOShf0CNhHvO3K85g==` |
| 本地实测 sha512 | **完全一致**；shasum `53759ab96cf5b5e14112cf0b37bb887a01b6ba3b` **完全一致** |
| tarball 规模 | 5,862,840 bytes，843 files |
| 包内容 | `lib/bin.js`（bin `dsh`）、`lib/plugin-*.js`、`lib/profile-boot.js`、`lib/types/*.d.ts`、`src/`、`LICENSE`、`README.md`、`README.zh.md`、`README.i18n.yaml`、`docs/` |
| License | MIT |
| engines.node | `^24.22.3 \|\| >=26.13.1` |

**依赖闭包覆盖**：`dependencies` 明确包含 `@deepseek-ai/dsh-acp-app`、`dsh-mcp-client`、`dsh-skill`、`dsh-plugin-manager`、`dsh-skill-office`、`dsh-tool-*`、`dsh-headless`、`dsh-web-app`、`dsh-sdk-app`、`node-addon-require-builtin` 等正式 0.3.0-rc.5 组件 → R0 覆盖 ACP、MCP、Agent Skills、原生插件机制、原生加载组件与三大形态入口能力。

## 2. 真实差距与风险（不掩盖）

1. **Node 引擎补丁级差异**：本地 `node v26.13.0` 低于正式包 `engines.node >= 26.13.1`。P1 真实启动前须使用满足引擎要求的 Node（或经真实验证兼容性并记录差异），不得静默忽略引擎约束。
2. **ACP 实时流与授权记忆差距**（§4.2 重点核查，源码实测）：
   - `packages/acp/acp/src/index.ts:134` 为 `ctx.on('session/event', ...)` 事件投影；token 级连续增量输出、事件顺序/去重、断线重连与持久化一致性须在 P1 真实会话中验证。
   - `packages/acp/acp/src/index.ts:167-168` 实现 `allow-once` / `reject-once`（`kind: allow_once` / `reject_once`）；会话级授权、持久授权记忆、撤权、拒绝优先与身份变化须在 P1/Docker/Headless 一致验证。
   - `@agentclientprotocol/sdk@1.4.0`（pnpm-lock 实测）与本地 `@deepseek-ai/dsh-acp@0.3.0-rc.5` 对齐。
3. **正式包 `tarball_integrity` 未写入 `engine/lock.json`**：当前 `source.tarball_integrity: null`（mode `fixed-commit`）。P1 锁定正式 Runtime 时应补入上述实测 integrity，落实 §10.1/§10.2 摘要校验。
4. **平台与原生组件**：`native/system`（Landlock 启动器、flock 绑定）与 `node-addon-require-builtin@0.1.10` 已在 workspace 中；Windows x64 便携版真实启动与 AppContainer/ACL 行为留 P1/P4 实测。

## 3. 维护层级判定（§11）

- **R0（官方正式 Runtime）**：完整性、来源、依赖闭包、入口、许可证均核实通过 → **优先采用 R0**，真实启动/会话闭环在 P1 验证。
- **R1/R2**：暂不需要新增最小适配或版本化补丁；现有 11 个第三方补丁（无 DSH 专属补丁）按 §17.3 保留分类，不提前扩大补丁范围。
- **R3**：R0–R2 未出现不可满足证据 → **不提出、不启用 R3**，本切片无需进入 WAITING_APPROVAL（§11.8 不触发）。

## 4. 结论与下一切片

P0C 结论：**R0 可行（条件：Node 引擎补丁升级或实测兼容 + P1 补入 tarball_integrity）**；ACP 实时流/授权记忆差距列入 P1 真实会话验收；Native、Vendor、补丁、回放基线维持 P0A 盘点结果（vendor 8 / patches 11 / snapshots/session / native/system）。

Next slice: **P0D（Performance and Cost Baseline）**——在相同实测环境下采集 Git 跟踪规模、Workspace 包数量、依赖、构建耗时等基线，不将历史 `delta-baseline.json`（dev 分支 `基线/施工提交（SHA 可由 git rev-parse 取得）…`）当作当前 custom 事实。
