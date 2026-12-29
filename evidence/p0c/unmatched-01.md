# P0C 未匹配直接依赖 · 批次 01

基线 `origin/main` `f3cc2970d73914061c9d3ef58294707fd2e7550f`，本地未提交。输入为 `@deepseek-ai/dsh@0.4.0-rc.1` 的 95 个直接依赖中尚无正式决策的前 5 个（完整包名排序），每批 5 项。规则表未修改，SHA-256 `a2cf258d844a9fc31d8cb33e58afe83f8b90ed2320f37c0b3e33ed117b16ce3f`。

证据：本目录 `unmatched-batch-01.json`（结构校验 5/5）。静态引用基于已核验安装树 `.work/evidence/dsh-v0.4.0-rc.1`；扫描排除 `node_modules` 嵌套与 types 目录，逐包入口 0 条直接网络/进程调用命中不代表运行期无出站。`dsh-official-bundles/lib/index.js` 保护名单第 90–91、100 行列出 loader、include、timer；第 5 行定义 `acp` 模板为 base + acp-app。

|包|版本|用途与实据|风险/移除影响|建议|
|---|---|---|---|---|
|`@deepseek-ai/cordis`|4.3.0|核心上下文/服务/插件框架；安装图 384 条父引用（1 普通、383 peer），静态扫描 133 个包 143 个文件导入，如 `dsh-agent/lib/index.js:1`。MIT，无安装脚本/原生/平台限制。|移除后 profile 启动和几乎所有插件失效；三形态均受影响。|建议 KEEP|
|`@deepseek-ai/cordis-plugin-include`|1.3.0|包含与 YAML 入口补丁；`dsh-app-boot/lib/index.js:3613,4542` 解析/导入，`dsh-config-editor:6`、`dsh-agent-preset-registry:5` 导入；依赖 `yaml`、`cosmokit`。MIT，无脚本/原生。|配置包含、profile 补丁和预设路径可能失败；入口静态检查无网络。|建议 KEEP|
|`@deepseek-ai/cordis-plugin-loader`|1.3.0|插件加载器与 EntryTree；`dsh-app-boot:7` 导入 Loader/ModuleLoader，`cordis/bin.js:5` 导入，`dsh-settings:6`、`dsh-agent-preset:2`、include 使用；peer 含 `node-addon-require-builtin`。MIT，无脚本/原生。|动态插件解析和 profile 启动依赖；peer 的本地原生实现另行审查，不在本批批准。|建议 KEEP|
|`@deepseek-ai/cordis-plugin-timer`|1.4.0|`std:timer` 定时服务；`dsh-base/cordis.patch.yml:24-25`、`dsh-sdk-minimal` 显式装配，headless/web/acp 默认转储均包含；`dsh-hmr:676` 注入。MIT，无脚本/原生。|移除影响定时器释放与 hmr 等使用点；三形态均需复测。|建议 KEEP|
|`@deepseek-ai/dsh-acp-app`|0.4.0-rc.1|官方 `acp` profile 的启动/stdio 生命周期入口；`dsh-official-bundles:5,118`，`cordis.patch.yml:11-20` 插入 `acp-app-startup` 与 `dsh-acp`；`--profile acp --dump-config` 退出 0，含两者。MIT，无脚本/原生。|移除后官方 ACP profile 消失；真实 ACP 握手、权限与取消留待 P1 验证。|建议 KEEP|

5 项均为分析建议，不是正式批准，不写入 `engine/upstream-decisions.json`，也不作为构建允许清单。下一步按同样形式处理后续未匹配直接依赖，直到 74 项全部有逐项证据和建议；是否接受建议以及修改权威表仍待明确批准。
