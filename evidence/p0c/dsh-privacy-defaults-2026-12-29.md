# 锁定 DSH 隐私默认值修复（2026-12-29）

锁定引擎：`dsh-v0.4.0-rc.1`，commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。本切片只修改 Delta 的版本化补丁与 strict Web 验收，不修改上游镜像或用户数据。

## 修复

- **Session Log 上传包**：`@deepseek-ai/dsh-session-log-deepseek` 在裁剪决策中为 `REJECT`。补丁 01 已从 `dsh-base` 的依赖清单及 Cordis 装配中移除该包；strict Runtime 继续按裁剪决策物理排除它。strict Web 验收现将该包列为禁止包，检查装配行与 Runtime 文件均不存在。
- **标题辅助模型默认路由**：锁定上游的 `dsh-session-title-llm` 在 TypeScript 源码和 `lib/index.js` 中均将 `session-title` 默认设为 `auxiliary`；共享 Automatic 候选包含 `deepseek-flash`。新增补丁 09 将标题任务默认改为 `primary`，同步源码与可执行 bundle。其它辅助任务和用户显式配置不变。
- strict Runtime 不含 `dsh-timeline`、实验翻译器或实验自动审查包；这些候选的其它辅助任务没有在该产品 profile 中启用，补丁针对的是实际装配的标题任务。
- 标题生成仍会把它已有的标题输入交给当前主模型提供方；本修复只避免默认另选共享辅助模型，不宣称所有主模型均离线或无需联网。

## 验收

- 补丁 09 SHA-256：`bb880bd2b8e5b9650925de43b9c1b38892a5053b5824b75861a63ad0201d6bbb`；逐文件基线及补丁后摘要由补丁清单锚定。
- `scripts/apply-dsh-patches.mjs` 对锁定版本安装树应用全部补丁：`PASS`。
- `scripts/prepare-dsh-runtime.mjs` 从锁定版本安装树建立全新 strict Runtime：`PASS`；生成清单 `patches_manifest_sha256=06b3c805982164815ae0a1d652de889b1b0828077ef695e47de50440f1f906d8`。
- `scripts/verify-dsh-web-profile.mjs --runtime .work/dsh-runtime-privacy-2026-12-29-01`：`PASS`，72 个活动 Web 依赖、0 个问题。检查包括 Session Log 包不在 Runtime、标题 provider 行实际装配，以及标题源码和可执行 bundle 默认跟随主模型。
- `scripts/check-dsh-patch-upgrade.test.mjs`：3/3 通过；变更脚本语法检查通过。

未调用模型服务或使用凭据；没有进行动态网络抓包，因此本证据不声称已完成外联流量验收。没有输入或执行 DSH 交互终端命令，未提交或推送。
