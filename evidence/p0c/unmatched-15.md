# P0C 未匹配直接依赖 · 批次 15

基线 `origin/main` `f3cc2970d73914061c9d3ef58294707fd2e7550f`，本地未提交。`@deepseek-ai/dsh@0.4.0-rc.1` 的 74 项无正式决策直接依赖按完整包名排序后的最后 4 项。规则表未修改，SHA-256 `a2cf258d844a9fc31d8cb33e58afe83f8b90ed2320f37c0b3e33ed117b16ce3f`。机器记录见 [unmatched-batch-15.json](unmatched-batch-15.json)，结构自检 4/4。

|包|版本|用途与实据|风险/移除影响|建议|
|---|---|---|---|---|
|`@deepseek-ai/schemastery`|3.21.0|类型驱动 schema 验证器；183 条父声明（182 普通、1 peer，root 及加载器/插件管理/压缩/会话/工具等），全树 243 处 JS/type 导入；`lib/index.mjs` 636 行，含 `Schema`、`ValidationError` 等，无直接网络/文件访问；MIT，无脚本/原生。|配置校验与错误信息影响所有插件；需验证恶意配置对象、原型污染、类型强制与错误脱敏；移除会使几乎所有插件失去配置 schema 依赖。|建议 KEEP|
|`commander`|15.1.0|Node.js 命令行解析框架；6 条普通父声明（root、acp-app、cua-mcp、headless、sdk-app、web-app）；root bin 及 5 个 app 包导入 `Command`/`CommanderError`/`InvalidArgumentError`；MIT，无脚本/原生/网络代码，`engines.node >= 22.12.0`。|解析不可信 CLI argv，错误信息/退出码必须稳定且不泄露秘密；Node 版本下限须与锁定 Node 24.24.0 一致。移除会使根 CLI 与全部 app bin 失去参数/帮助解析。|建议 KEEP|
|`js-yaml`|4.3.3|YAML 1.2 解析/序列化；仅 root 1 条父声明；扫描全部安装包与 root `package/lib` 均未发现运行时 `import`/`require`（只有包自身 `bin/js-yaml.js` 出现程序名）；shipped profiles 实际使用独立的 `yaml` 包（cordis-plugin-include/app-boot/skill provider 等）；MIT，无脚本/原生。|当前无运行时消费者，保留会增加无依据供应链/许可面；若未来出现消费者需审查 YAML 解析安全（大输入/危险类型）。移除当前不影响 headless/web/acp 与 SDK 默认组合。|建议 DEFER（未发现运行时消费者，不纳入当前裁剪）|
|`node-addon-require-builtin`|0.1.10|Node-API 原生加载包装，提供不受限的 `requireBuiltin` 访问 Node 内部模块；4 条父声明（root、app-boot、hmr 普通；cordis-plugin-loader peer）。`dsh-app-boot/lib/index.js:2174,2241` 在 `installRuntimeInterception` 中直接使用；`cordis-plugin-loader:20` 与 `dsh-hmr:179` 探针式使用；win32-x64 平台包提供 `prebuilt/win32-x64-msvc-napi-v9.node`（343,552 字节）。MIT，无安装脚本；平台包按 optionalDependencies 选择，README 说明无可用平台二进制时 fail closed，不本地编译。|原生二进制 + 不受限 Node 内部模块访问，是高供应链/权限面；必须固定平台二进制并校验摘要、确认 Node 24.24.0 ABI 兼容、不得向模型/第三方插件暴露内部访问能力；app-boot 无该 addon 时内部解析安装会失败，frontend dist 中仅出现字符串但不是 Node 运行时消费者。|建议 KEEP（严格校验原生平台包与内部访问边界）|

本批建议：3 项 `KEEP`（schemastery、commander、node-addon-require-builtin，后者附原生二进制与内部访问条件），1 项 `DEFER`（js-yaml）。全部仅为分析证据，不写入 `engine/upstream-decisions.json`。

至此 74 项未匹配直接依赖全部完成逐项静态证据与建议（累计 51 KEEP / 23 DEFER，均为建议，不是正式批准）。下一步若要变更权威裁剪表或应用于候选装配，仍需明确批准并处理上游 tag 错配。
