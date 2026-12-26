# C3 纯净官方 DSH 基线实测

- 依据：《Delta 零继承清理与纯净基线重建开发指令 Final》§8；`engine/lock.json`
- 目标：装配**未经 Delta 修改、零 Delta Patch** 的完整官方 `@deepseek-ai/dsh` Runtime，建立真实能力基线
- 方式：项目根内临时工作目录 `.c3-dsh-baseline` 实测，完成后已删除，不在主线保留任何 DSH 源码副本

## 1. 制品与完整性

| 项 | 实测 |
|---|---|
| 包/版本 | `@deepseek-ai/dsh@0.3.0-rc.5` |
| 官方 tarball sha256 | `ddae093cb441714092e8c32693771e16dbaafdf4a736d9c63be2389371b247d7` |
| `engine/lock.json:source.tarball_integrity` | 完全一致 |
| 直接依赖 | 98；`npm install --omit=dev` exit 0 |
| engines.node | `^24.22.3 \|\| >=26.13.1`（本地 `v26.13.0`，补丁差异已知） |
| 生命周期脚本 | npm 默认策略拦截 5 个包的 install/postinstall 脚本（含 `node-pty`、`koffi`），本次未放行 |

## 2. 真实运行证据

| 命令 | 退出码 | 实测结果 |
|---|---:|---|
| `node lib/bin.js --version` | 0 | `0.3.0-rc.5` |
| `node lib/bin.js --help` | 0 | 输出 profile 启动、patch、dump-config 等完整 CLI 契约 |
| `node lib/bin.js --profile headless --dump-config` | 0 | 输出 413 行组合 profile 树；`dsh-skill` 2 处、`plugin-manager` 4 处；`dsh-experimental-liveshare`、`dsh-cua-mcp`、`dsh-acp` 均未出现在该默认 headless profile 树中 |
| `node lib/bin.js --profile headless --dump-config-schema` | 1 | 输出 1,424,356 字节 JSON Schema，含 `config/skillsUrls/items` warning diagnostics，进程以 1 退出（真实行为，未掩盖） |

## 3. 边界与下一步

- **未验证**：真实模型会话与工具调用（无真实模型 API 凭据）、ACP/MCP/Skills 动态加载、原生组件（`node-addon-system` / `flock` / Landlock）实机行为；生命周期脚本被 npm 默认策略拦截，原生插件需按受控构建/门禁处理。
- 依据 §8，官方 Runtime 能独立启动并输出 profile 树，R0 基线成立；不直接恢复历史派生源码。
- 下一步 C4：按 `engine/upstream-decisions.json`（177 项）与 `upstream.lock.json`（59 实验包排除）建立确定性裁剪与装配规则。
