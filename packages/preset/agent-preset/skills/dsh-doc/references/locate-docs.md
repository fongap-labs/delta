# 定位文档与源码

以正在运行的安装为准，不以当前工作目录的无关检出为准。只读查询，注明使用的文件及版本。Host 文件读取工具可读取 Desktop 的 `app.asar`；长文件使用偏移和长度。

## 确认安装

仅输出所需变量：Bash 使用 `printf '%s\n' "$DSH_PROFILE" "$DSH_INSTALL_DIR" "$DSH_NODE_EXECUTABLE"`；PowerShell 使用 `$env:DSH_PROFILE; $env:DSH_INSTALL_DIR; $env:DSH_NODE_EXECUTABLE`。保留已加载技能报告的 Base 目录。`DSH_PROFILE=desktop` 表示 Desktop 配置（含开发启动）；`web` 可来自 npm 或源码。配置与分发方式并非一一对应，须核验 ASAR 或检出标记。`DSH_PROFILE_DIR` 保存用户配置与插件，而非安装根。Standard 和 Creator 是 Agent 模式，不是安装布局。

若 `cordis_inspect` 可用，由 Host 的 `Runtime.getVersion` 获取运行版本。核验 `DSH_INSTALL_DIR/package.json` 的包名为 `@deepseek-ai/dsh`，其 `version` 为运行中的 CLI 包版本。配置目录下 node_modules 中的同名包可能过时，不能证明运行版本。比较路径前解析符号链接。缺少环境变量不意味着配置或源码不存在；用技能位置或已检查的包目录验证候选，无法验证则说明未定位项。不得为获取工具更改配置。

## 源码检出

源码启动通常将 `DSH_INSTALL_DIR` 指向 `<root>/apps/cli`。验证 `<root>/pnpm-workspace.yaml`、根 package.json 的名称 `@deepseek-ai/dsh-root` 及 CLI package.json 的名称 `@deepseek-ai/dsh`。也可从技能真实目录 `<root>/packages/preset/agent-preset/skills/dsh-doc` 向上五级定位候选根，再核验同样标记；目录名相同不能证明运行安装。

读取 `<root>/docs/user/index.md` 和 `<root>/docs/upgrade-guide/CHANGELOG.md`；检出中的 `apps/cli/docs` 不必存在。在 packages 下根据工作区 package.json 的准确 name 定位包，读取其 README.md 与 src/ 中归属文件；不能假定所有包均从 apps/cli/node_modules 解析。使用已核验的 CLI 版本并注明检出来源。

## npm 安装

在 ASAR 外核验 DSH_INSTALL_DIR 中的 CLI 清单及已打包 docs/；不能仅因缺少检出标记就推断为 npm 安装。读取 `DSH_INSTALL_DIR/docs/user/index.md` 与 `DSH_INSTALL_DIR/docs/upgrade-guide/CHANGELOG.md`。

通过下文运行时命令从安装锚点解析已交付包的 package.json，读取 README.md 与存在的 src/；lib/ 含构建代码。纯配置包可能提供补丁文件。不要从 shell 当前目录或假定的全局 npm 前缀解析。若安装锚点无法解析包，可能是用户插件；优先使用 Inspect 返回的包目录。

## Desktop

已打包 Desktop 须核实安装或技能路径位于 app.asar，且指定运行时报告 `process.versions.electron`。开发启动经检出标记确认后走源码路径。归档内 DSH_INSTALL_DIR 仍指 CLI 包目录；通过 Host 文件读取工具读取清单及上述两份文档，并解析其他包、读取 README 与 src/。

原生 grep/glob、ls、cat 或 PATH 中的 Node 无法遍历 ASAR。不得解包应用来回答问题。目录或限量搜索使用 `DSH_NODE_EXECUTABLE` 配合 `ELECTRON_RUN_AS_NODE=1`，普通 Node 会忽略该环境设置。

## 使用运行时解析包

Inspect 可用时，使用 `Config.listConfigs` 按 name 筛选，再查询 entry 获取 packageDir；否则使用已核验的安装锚点与执行程序。Bash：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" -e "console.log(require('node:path').dirname(require.resolve(process.argv[1] + '/package.json', { paths: [process.env.DSH_INSTALL_DIR] })))" @deepseek-ai/dsh-tool-bash
```

PowerShell 须重定向输出并等待退出码；Windows Desktop Electron 为 GUI 程序，`&` 不能可靠等待。替换脚本与参数可进行其他读取：

```powershell
$script = @'
console.log(require('node:path').dirname(require.resolve(process.argv[1] + '/package.json', { paths: [process.env.DSH_INSTALL_DIR] })))
'@
$arguments = @('@deepseek-ai/dsh-tool-bash')
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$start = [System.Diagnostics.ProcessStartInfo]::new($env:DSH_NODE_EXECUTABLE)
foreach ($argument in @('-e', $script, '--') + $arguments) { $start.ArgumentList.Add($argument) }
$start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$process = [System.Diagnostics.Process]::Start($start)
$stderr = $process.StandardError.ReadToEndAsync()
$stdout = $process.StandardOutput.ReadToEnd()
$process.WaitForExit()
[Console]::Out.Write($stdout)
[Console]::Error.Write($stderr.Result)
exit $process.ExitCode
```

缺少执行程序或锚点时，不得用 PATH 中无关 Node 替代；使用 Inspect 或直接读取已核验文件。仅从技能发现检出不能证明运行 CLI 版本。使用技能包版本前须验证相对技能 Base 的 `../../package.json` 名称为 `@deepseek-ai/dsh-agent-preset`。自定义或单可执行文件布局只报告已核实的路径和版本。

## 限量查询

一次读取一份文件。ASAR 外只搜索明确的小目录；ASAR 内通过上述运行时调用 `require('node:fs').readdirSync(dir).slice(0, 200)`。搜索时先通过 `fs.statSync(file).size` 排除超限文件（例如 1 MiB），再用 `fs.readFileSync(file, 'utf8')` 按行匹配字面词，每文件最多打印一次路径、20 条各不超过 200 字符的匹配行及截断提示。不要扫描或输出整个包树。长文件使用读取工具的偏移。按 `references/upgrading.md` 先读已安装的升级索引再选指南；缺失时明确说明，不引用其他版本替代。
