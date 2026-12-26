# R0 官方 Runtime 闭包与 R0–R2 收敛评估（§10.1 / §10.4 / §11.1）

- 依据：冻结规范 §10.1 正式运行时优先、§10.2 唯一权威版本锁、§10.4 依赖闭包、§11.1 四级维护机制、§11.7–11.8 R3 人工授权门禁
- 可复现审计：`node evidence/r0/r0-runtime-closure.mjs --write` → `evidence/r0/r0-runtime-closure.json`（只读，不安装、不改锁）

## 1. R0 官方制品真实性（实测）

| 项 | 实测值 |
|---|---|
| 权威锁 | `engine/lock.json` → `@deepseek-ai/dsh@0.3.0-rc.5` / `42235f1263a2e7bd2e07617d27f498dcbb77a261` |
| 官方 tarball | 5,862,840 bytes，`https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-0.3.0-rc.5.tgz` |
| sha256 | `ddae093cb441714092e8c32693771e16dbaafdf4a736d9c63be2389371b247d7`，与 `engine/lock.json:source.tarball_integrity` **完全一致** |
| sha512 | `EhmlJGikusfAdsk1JNXL6xZB56KL534ABYAzPFAX+/iRoiJuWrFE1ODtIp3goasOMCK6bVOShf0CNhHvO3K85g==`，与 registry `dist.integrity` **完全一致** |
| engines.node | `^24.22.3 \|\| >=26.13.1`（本机 `v26.13.0`，补丁差异已知） |

## 2. R0 依赖闭包与本地工作区的真实差异（实测）

| 指标 | 实测 |
|---|---:|
| 官方 `@deepseek-ai/dsh@0.3.0-rc.5` 直接依赖 | 98 |
| 本地工作区/Vendor 已存在 | 72 |
| 本地不存在（已排除或外部包） | 26 |
| 其中被 `upstream-decisions.json` 明确 `REJECT` | **14** |
| 本地与官方版本不兼容 | **5**（全部为 Vendor Cordis 家族 alpha 版本） |

**26 个缺席依赖的构成**：
- **14 个隐私/自治/废弃排除项**（`REJECT`）：含永久禁止的 `@deepseek-ai/dsh-experimental-liveshare`、G101 已删除的 `@deepseek-ai/dsh-agent-tool-presentation`，以及 12 个 `dsh-experimental-*` 包；
- **4 个第三方或外部原生包**：`js-yaml`、`commander`、`node-addon-require-builtin`、`@deepseek-ai/dsh-cua-mcp`；
- **8 个 Delta 已裁剪的上游实验/可选包**：`dsh-timeline`、`dsh-sdk-preset`、`dsh-latest-reminder`、`dsh-read-aloud-bundle`、`dsh-client-ui-exec-host`、`dsh-session-auto-resume`、`dsh-client-ui-connectors`、`dsh-office-frame-forwarding-bundle`。

**5 个版本不兼容**（全部受 §17.1 Vendor 清单与 `check-vendor-manifest.sh` 保护）：

| 包 | 官方要求 | 本地锁定 |
|---|---|---|
| `@deepseek-ai/cordis` | `~4.2.1` | `4.2.0-alpha.1` |
| `@deepseek-ai/schemastery` | `~3.20.1` | `3.20.0-alpha.1` |
| `@deepseek-ai/cordis-plugin-timer` | `~1.3.1` | `1.3.0-alpha.1` |
| `@deepseek-ai/cordis-plugin-loader` | `~1.2.1` | `1.2.0-alpha.1` |
| `@deepseek-ai/cordis-plugin-include` | `~1.2.1` | `1.2.0-alpha.1` |

## 3. R0–R3 判定（§11.1）

- **R0（官方正式 Runtime）**：制品完整性与来源已验证；但直接替换为官方 npm 依赖闭包会带入 14 个已 `REJECT` 的隐私/实验包，且 5 个 Cordis 家族版本与本地受控 Vendor 不一致。**不可直接作为完整装配替代**。
- **R1（最小适配）**：72 个共同包可作为 R0 基线；26 个缺席项按 `upstream-decisions.json` 显式排除，5 个 Vendor 版本维持受控锁定；下一步需把 Delta 修改面（3,764 文件 / 323 混合包）按包验证是否可由 R1 适配层承载。
- **R2（版本化补丁）**：用于承载官方 npm 无法覆盖的 Delta 品牌、宿主隔离、安全与便携版修改；补丁治理须遵循 §11.2–11.6。
- **R3（受控源码构建）**：本切片**未启用**，不设为默认装配方式；仅在 R0–R2 经真实失败证据证明无法满足必要能力时，按 §11.8 十项论证进入 `WAITING_APPROVAL`。

## 4. 下一最小切片

1. 在隔离临时目录以官方 `@deepseek-ai/dsh@0.3.0-rc.5` 装配，验证启动入口、ACP、MCP、Skills 与原生插件机制（§10.1 验证清单），产出与本地 72 个共同包的文件级差异；
2. 按单包判定「可回退为 R0 锁版本」「需 R1 适配」「需 R2 版本化补丁」三类，并逐项跑真实门禁（`engine-clean-startup`、`native-plugins`、`word-desktop-entry`、便携版启动/退出）；
3. 对 R0–R2 无法满足的项，形成 §11.8 十项论证与 `WAITING_APPROVAL` 请求，不擅自启用 R3。
