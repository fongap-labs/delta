# 原生系统规则

遵循根目录 AGENTS.md；本规则仅约束原生系统运行时和打包，中央测试归属与发布授权仍然适用。

本工作区维护 `@deepseek-ai/node-addon-system`：Linux 的 `landlock-run` 隔离程序与 POSIX 的 `system.node` 绑定。共享根 pnpm 工作区和锁文件；原生包独立版本，发布走获准的中央流程。

## 运行时

- Landlock 参数、退出码、诊断及失败关闭行为见 [命令行契约](docs/cli-contract.md)；扩展其他系统能力时不得改变该契约。
- 启动器仅依赖 libc，使用 musl 静态链接；内核 UAPI 定义保留在经审查的 C 源码中。
- Node 绑定使用稳定的 Node-API v8，不用 NAN、V8 C++ API 或实验接口。Linux glibc 与 musl 使用不同二进制，macOS 使用独立 Mach-O 包。
- flock 绑定仅在异步任务中尝试 `LOCK_EX | LOCK_NB`，并在该任务中捕获 errno。调用方持有 fd 直至完成，通过关闭 fd 释放锁。
- `./landlock-run` 与 `./flock` 独立导出，无根导出；导入时均不加载原生模块，后者仅调用时加载。Windows 保留现有信号量实现。
- 不通过环境变量覆盖运行时二进制选择；`NALR_REQUIRE_LANDLOCK` 仅用于测试强制要求。
- 不提供安装时编译回退。缺失 Landlock 二进制时探测为不可用；缺失 flock 绑定时拒绝加锁，不得静默授权。

## 目录与命令

`packages/entry/` 存放 JavaScript、类型与可审计 C 源码；平台包仅含二进制及元数据；`scripts/` 负责原生构建、打包、验证与发布；`test/` 验证真实进程及锁行为。

在本目录运行 `pnpm build:ts`、`pnpm build:native`、`pnpm build:test-oracle`、`pnpm typecheck` 和 `pnpm test`。Linux 完整构建需要 musl-gcc；macOS 使用 cc。仓库测试通过根脚本 `build:native-system` 仅构建宿主模块。独立系统调用测试夹具仅供测试，不进入发布的平台包。

## 打包验证

- `os`、`cpu` 和 `prebuilds.json` 为受版本控制的平台矩阵；CI 据此选择运行器，按架构原生构建，并在多个 Node 版本中测试相同模块字节。
- Linux 包含 `bin/landlock-run`、`bin/glibc/system.node`、`bin/musl/system.node`；macOS 包含 `bin/system.node`。这些能力无需 Windows 平台包。
- 平台打包前拒绝缺失、未声明、格式错误、架构错误或非 Node-API 的模块；另行检查启动器可执行权限。
- 平台包使用 npm pack 保留可执行权限；入口包使用 pnpm pack 转换工作区版本。
- 打包安装验证检查清单，无需注册表即安装本地压缩包，校验字节并实际验证 flock 和 Landlock 功能探测。
- 构建产物不纳入版本控制。源码和消费者变更须同步提交必要行为验证；维护唯一简体中文 README 并使用获准的原生发布流程。
