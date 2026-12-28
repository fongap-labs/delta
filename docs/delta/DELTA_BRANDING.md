# Delta 品牌与身份治理

本文规定 Delta 对外身份的唯一来源、覆盖范围以及不得改名的兼容标识。产品范围与隐私边界见[架构治理](DELTA_ARCHITECTURE_GOVERNANCE.md)；能力状态见[能力矩阵](DELTA_CAPABILITY_MATRIX.md)。

## 一、原则

正式产品品牌主色为 `#2458CC`。产品标识以 `resources/brand/` 下的最新官方资源为准；DSH 与 DAH 保留各自独立的内核品牌色。

- 产品图标使用圆角底板资源，资料头像使用方形 240 px 资源；透明标志保留为独立图形。
- Windows ICO 保留既有九档尺寸；托盘模板采用同一新图形的白色单色版本，保留透明通道。

1. **对外品牌独立**：用户可见的产品名称、代理自我介绍、系统提示词、交互文案、通知、帮助文档和界面标题使用 Delta。
2. **对内技术兼容**：包名、协议字段、插件契约、兼容环境变量和命令别名在确有消费者时保留上游形状，不为字面去品牌化而破坏消费者；默认用户数据根与产品构建身份由 Delta 自主管理，不沿用上游默认存储位置或品牌标题。
3. **单一来源**：产品名称、描述、主代理角色和自我介绍由 `@delta/product-brand` 维护；界面语言文件与文档引用同一术语，不另造同义名称。
4. **最小侵入**：通过 Host 组合覆盖提示词段落、产品配置和呈现层实现，不直接改写能力包的默认行为。
5. **合法保留**：上游许可证、版权声明、第三方归属、Cordis 名称和合法模型名称保持原文。

## 二、身份文本

`@delta/product-brand` 导出以下权威值：

| 标识 | 值或作用 |
|---|---|
| `PRODUCT_NAME` | `Delta` |
| `PRODUCT_DESCRIPTION` | 英文与简体中文的产品定位描述 |
| `AGENT_ROLE` | `lead`，主代理在委派模型中的角色 |
| `AGENT_INTRODUCTION` | 英文与简体中文的主代理自我介绍 |
| `SYSTEM_IDENTITY` | 覆盖 `harness:identity` 段落的英文 Agent 指令 |
| `delta_product` | 供 persona 引用的提示词变量，值为产品名称 |
| `delta_agent_introduction` | 供 persona 引用的提示词变量，值为英文自我介绍 |

Agent 指令、工具 schema 和机器协议使用英文；第一方界面按简体中文或英文显示本地化文本。应用界面语言与会话回复语言互相独立。

Brand 插件在 `system-prompt` 之后挂载，并以相同段落名和顺序注册身份段落。Cordis 的最近注册优先规则使 Delta 组合呈现 Delta 身份，而未挂载该行的兼容组合仍使用 `@deepseek-ai/dsh-system-prompt` 的上游默认值。`complete: true` 的 persona 仍独占组装，不得在其后追加品牌文本；随附的完整 persona 通过 `delta_product` 变量引用产品名称，而不是复制名称。

## 三、必须保留的兼容标识

以下标识属于接口、依赖或数据兼容面，不得因品牌统一而批量替换：

- `dsh` 兼容命令，以及 `delta` 标准命令。
- `@deepseek-ai/dsh-*`、`@deepseek-ai/cordis`、`@deepseek-ai/schemastery` 等包名。
- `DELTA_HOME` 为 Delta 数据根覆盖变量，默认根为 `~/.delta`；显式 `DSH_HOME`、`DSH_PROFILE`、`DSH_WEB_URL`、`DSH_*` 运行时环境变量在兼容边界内保留，不作为默认共享目录。
- `engines.dsh`、`dsh.client`、`dsh.bundle`、Manifest 字段与 `dsh` 深链协议。
- `window.__DSH_BOOT__`、`__DSH_TRANSPORT__` 等浏览器注入契约。
- 会话、配置、凭据和存储格式兼容既有 Delta 数据；品牌改造不得静默复用上游 Harness 用户数据，旧 `~/.dsh` 只通过显式迁移工具或明确的兼容覆盖访问。
- DeepSeek 等合法模型、提供方和服务名称，以及 Cordis 和第三方版权。

`dsh-doc` Skill 的目录名和调用名属于已安装插件可引用的技术标识，继续保留；其文档标题与说明以 Delta 为主语，并明确 DSH 是兼容运行时。

### 兼容例外

- `apps/desktop/scripts/electron-builder-config.mjs` 是非便携、上游兼容的桌面构建配置，保留原生产品名与安装路径以维持既有数据目录；Delta 的 Windows x64 便携发行使用 `apps/desktop/delta-electron-builder.config.mjs`，其 `productName` 为 `Delta`。上游兼容安装器、CLI 启动器、卸载登记和更新测试沿用其原生名称；Delta 便携发行使用 `Delta.exe`、`Delta.cmd` 与 `delta` 命令。
- `@deepseek-ai/dsh-system-prompt` 的默认身份段落保持上游原文，供未挂载 Delta Brand 的兼容组合使用；Delta profile 由 Brand 覆盖。
- `packages/context/harness-dev-context` 的 `LEGACY_*` 前缀用于匹配已记录会话的旧提示词，原文冻结，不参与当前品牌文本。
- 旧数据兼容路径：显式 `DSH_HOME` 和旧 `~/.dsh` 仅通过 `@deepseek-ai/dsh-home-paths` 的兼容回退或 `pnpm run migrate:home` 显式迁移访问；默认 `~/.delta` 与其他 DSH 产品数据目录相互独立。

## 四、覆盖范围

| 表面 | 处理方式 | 权威位置 |
|---|---|---|
| Agent 身份与模型上下文 | Host 组合覆盖 `harness:identity`，注册品牌变量 | `packages/delta/product-brand` |
| Agent preset 与部署 persona | 使用 Delta 名称；需要完整提示词的 persona 自行声明 | `packages/bundle/*/cordis.patch.yml`、`packages/bundle/web-app/presets/` |
| Web 界面与桌面外壳 | 第一方语言文件、产品标题和品牌组件使用 Delta | `packages/client/*/locale`、`apps/desktop/src/locale.ts` |
| 通知、托盘与恢复对话框 | 使用 Delta 产品名与本地化文案 | `apps/desktop/src` |
| CLI 帮助 | 标准命令显示 Delta；`dsh` 明确为兼容命令 | `apps/cli/src/args.ts`、`docs/cli-help.md` |
| 外部协议呈现 | OAuth 客户端名称、协议显示名称使用 Delta，协议值保持兼容 | `packages/mcp/mcp-client`、`apps/desktop/scripts` |
| 插件元数据 | 呈现层把上游产品名统一为 Delta，`DSH_*`、`engines.dsh` 和包名保持不变 | `packages/client/ui-plugin-manager/src/client/presentation.ts` |
| 开发与用户文档 | 产品主语使用 Delta；历史来源和技术字段保留原标识 | `docs/` |

## 五、上游同步要求

同步上游时，先合并能力与修复，再复核品牌覆盖：

1. 不把 `@delta/product-brand` 的文案复制进上游能力包。
2. 上游新增或改名身份段落时，更新 Brand 覆盖并运行其组装测试。
3. 上游新增用户可见产品名时，加入品牌审计清单并更新对应语言文件。
4. 兼容标识只有在真实消费者消失且中央治理批准后才可移除。
5. 每次品牌改动绑定当前源码 SHA、受影响测试和真实运行证据；源码检查不替代桌面或发行验收。
