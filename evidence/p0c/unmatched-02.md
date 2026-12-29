# P0C 未匹配直接依赖 · 批次 02

基线 `origin/main` `f3cc2970d73914061c9d3ef58294707fd2e7550f`，本地未提交。`@deepseek-ai/dsh@0.4.0-rc.1` 的 95 个直接依赖中尚无正式决策的前 74 项按完整包名排序后的第 6–10 项。规则表未修改，SHA-256 `a2cf258d844a9fc31d8cb33e58afe83f8b90ed2320f37c0b3e33ed117b16ce3f`。机器记录见 [unmatched-batch-02.json](unmatched-batch-02.json)，结构自检 5/5。

静态引用基于 `.work/evidence/dsh-v0.4.0-rc.1` 已核验安装树；入口扫描为对 5 个默认入口的有限正则检查，0 条直接网络/进程调用不覆盖所有运行路径。

|包|版本|用途与实据|风险/移除影响|建议|
|---|---|---|---|---|
|`@deepseek-ai/dsh-agent-instructions`|0.4.0-rc.1|工作区指令加载器；`dsh-base/cordis.patch.yml:344-347` 挂载（`maxBytes: 65536`），headless/web/acp 转储均包含，web 预设也挂载；读取 AGENTS.md/CLAUDE.md。MIT，无脚本/原生。|会读取用户级与项目指令文件进入上下文；须在 P1 验证工作区外读取、不可信内容和刷新行为；入口静态检查无网络。|建议 KEEP|
|`@deepseek-ai/dsh-agent-preset`|0.4.0-rc.1|声明 Agent 子插件组合；`dsh-web-app/presets/*.patch.yml:6` 定义 standard/chat/cordis/minimal/ptc，`dsh-cua-mcp/cordis.patch.yml:109` 也使用。MIT，无脚本/原生。|预设预加载子插件，可能携带已排除组件；保留本包不等于批准预设里的行。移除后 web/sdk 预设注册失效；入口无网络。|建议 KEEP|
|`@deepseek-ai/dsh-app-boot`|0.4.0-rc.1|共享 profile 启动库；根 `profile-boot-Dpu3FVYA.js:4` 导入，8 个包静态导入（plugin-manager、agent-preset-registry、config-editor、hmr、web-app 等）；处理加载顺序、补丁、遥测关闭补丁与配置预览。MIT，无脚本/原生。|读取 `.env` 与 profile 补丁，执行 `!!js` 与动态插件导入，是主要启动攻击面；须验证恶意 `.env`/补丁与遥测关闭。移除后三形态启动失败；入口无网络。|建议 KEEP|
|`@deepseek-ai/dsh-atomic-write`|0.4.0-rc.1|原子文件替换与跨进程写锁；9 个普通父声明、10 个导入包（app-boot、config-editor、credentials-local、plugin-manager、cua、llm-deepseek 等）。MIT，无脚本/原生。|涉及配置、凭据、插件、CUA 状态写入；Windows 重命名有界重试，README 明确不调用 fsync。移除会增加半写入/丢更新风险；入口无网络。|建议 KEEP|
|`@deepseek-ai/dsh-base`|0.4.0-rc.1|共享核心 profile bundle；`dsh-official-bundles:5-13` 将 base 置于 acp/web/headless/sdk/sdk-preset 首位，三份默认转储均以 `# == @deepseek-ai/dsh-base` 开头；`lib/index.js` 仅 `export {};`。MIT，无脚本/原生。|原始 bundle 仍挂载 command-feedback、otel、session-log-deepseek、plugin-package-inventory-deepseek 等已排除行，不能直接装配；移除则所有 base-backed profile 失去模型/工具/会话/defaults。|建议 KEEP（须批准裁剪组合）|

5 项均为分析建议，不是正式批准，不写入 `engine/upstream-decisions.json`。下一批继续按完整包名排序处理未匹配直接依赖。
