# Delta Windows x64 便携版使用说明

Delta 是独立的桌面智能体应用。运行时复用部分 DeepSeek Harness 组件，但不代表本应用与 Harness 的账号、插件或会话数据自动兼容。

## 启动和数据目录

将发行 ZIP 完整解压至可写目录，保持 App、Data、Other 三个同级目录。运行根目录 `Delta.exe` 启动桌面应用；在 App 目录运行 `delta.cmd --help` 查看实际支持的命令和参数。Other 中的 VERSION.json 标识发行版本，SHA256SUMS.txt 用于核验包内应用和随附文件。

Data 包含 UserData、Session、Logs、Temp、Home、Runtime 和 Workspaces，可能保存用户配置、凭据、会话内容、快捷键配置及默认工作区文件。Runtime 中的桌面默认配置由应用在每次启动时生成，不是用户配置入口；请将自定义设置保存在 Home 的用户配置中，桌面快捷键写入 `Data/Home/desktop-shortcuts.json`。不要将整个 Data 目录上传至公共平台。移动便携应用前退出应用及相关进程；移动时保持三个目录的相对布局。

## 使用边界

首次启动需要可写的 Data 目录。使用在线模型需要配置相应的服务和凭据；DeepSeek 官方账号登录并非所有功能的前提。插件及 MCP 服务应按其实际兼容性和权限要求安装，不要因其来自上游生态而假定兼容。工具、命令执行和工作区访问应遵循应用权限提示。

Beta 版本用于测试，尚未完成的功能验收不视为已通过；不要将其作为唯一的生产数据副本。版本迁移和回退见[升级与数据保护](UPGRADE.md)。

## 随包运行时裁剪

便携包内的 DSH 运行时在打包阶段按运行必需范围裁剪：移除测试与夹具、文档与变更记录、源码映射、TypeScript 与 C++ 源码、非 win32-x64 的预编译产物、示例与元数据文件（如 component.json），移除 DSH 各包仅供开发使用的 `src` 目录，并移除第三方 package.json 中作者、维护者及 `bugs.email` 字段里的邮箱；分辨率后缀形如 `@2x` 的资源文件会重命名为 `-2x` 并同步改写包内引用。许可证与声明文件（LICENSE、NOTICE 等）始终保留。引擎锁 `engine/lock.json` 仍描述完整上游安装树，裁剪只作用于发行副本，不改变上游字节的校验关系。
