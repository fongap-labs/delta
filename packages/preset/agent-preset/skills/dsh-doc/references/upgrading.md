# 跨 DSH 版本升级

DSH 升级历史记录命令、配置档和 `cordis.yml` 键、插件配置、包导出、服务、事件、Client 插槽及持久化数据的变更。第三方插件发布历史独立，从该插件的包或仓库读取。

用户询问升级影响时，报告适用记录及迁移步骤；仅在用户要求修改文件或配置档时执行迁移。

## 选择记录

1. 目标版本：默认采用 `references/locate-docs.md` 确认的运行安装版本，用户指定时采用指定版本。
2. 起始版本：从用户、旧安装、锁文件或插件历史获取准确版本。清单中的 `engines.dsh` 或 `@deepseek-ai/dsh-*` 依赖范围仅限定候选，不代表起始版本。若无准确版本，继续检查候选记录、插件代码与目标 API；仅在迁移顺序或数据安全依赖准确版本时询问。
3. 影响范围：插件导入或补丁中声明的包，以及其使用的配置字段、服务、事件、插槽、命令和存储数据。
4. 版本章节：`docs/upgrade-guide/CHANGELOG.md` 按 `## v<T>` 分组，每节记录 vT 发布后的变更，因此 vT 为离开的版本。从 vA 升级到已发布 vB，按发布顺序检查 vA 至 vB 之前各节。
5. 检出和预发行版本：目标是 vB 的检出或未发布构建时，也检查 `## vB`，因为其中记录可能已包含在目标中；起始是 vA 的检出或构建时，结合插件代码判断 `## vA` 中变更是否已应用。

## 查找及阅读记录

- 已安装 DSH：读取安装目录下 `docs/upgrade-guide/CHANGELOG.md`。列出 `## v<T>` 行及行号，再定位适用章节中的 `###` 标题和 `<a id="upgrade-v...">` 锚点；阅读匹配记录的摘要、变更和迁移小节。长文档使用行号和限量读取。使用 `references/locate-docs.md` 确认的运行时，Bash 命令如下：

  ```sh
  ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" -e "require('node:fs').readFileSync(process.argv[1], 'utf8').split(/\r?\n/).forEach((line, index) => { if (line.startsWith('## v')) console.log(index + 1, line) })" "$DSH_INSTALL_DIR/docs/upgrade-guide/CHANGELOG.md"
  ```

- 源码检出：读取 `<root>/docs/upgrade-guide/CHANGELOG.md`，按同样方法查找版本和记录；源码与安装包使用同一份汇总文档。

只阅读影响第 3 步所列范围的记录；报告采用的记录与跳过的相关记录及原因。缺少所需版本章节或文档时明确说明，不使用其他版本代答。
