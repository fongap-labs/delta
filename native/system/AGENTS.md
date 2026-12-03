# 原生系统维护指南

遵守根目录 AGENTS.md；本指南仅约束原生运行时和打包，中央测试归属及发布授权仍适用。

本工作区维护 `@deepseek-ai/node-addon-system`，包括 Linux `landlock-run` 限制执行器与 POSIX `system.node` 绑定。共享根目录 pnpm 工作区和锁文件；原生包保留独立版本，发布使用中央批准的路径。

## 运行时规则

- Landlock 参数、退出码、诊断和失败关闭约束见 [命令行合同](docs/cli-contract.md)，扩展其他能力时不得改变。
- 启动器仅使用 libc 并静态链接 musl；内核 UAPI 定义保留在已审查的 C 源码中。
- Node 绑定使用稳定的 Node-API v8，不使用 NAN、V8 C++ API 或实验接口。Linux glibc 与 musl 插件分别构建，macOS 使用独立 Mach-O 包。
- flock 绑定在异步任务中仅尝试 `LOCK_EX | LOCK_NB`，并在该工作线程捕获 errno。调用者在任务结束前持有 fd，关闭 fd 释放锁。
- `./landlock-run` 与 `./flock` 独立导出，无根导出。导入不加载插件；flock 仅在调用时加载。Windows 保留现有信号量实现。
- 运行时二进制选择无环境变量覆盖；`NALR_REQUIRE_LANDLOCK` 仅用于测试强制检查。
- 不在安装时回退编译。缺少 Landlock 二进制时探测为不可用；缺少 flock 绑定时拒绝获取锁，不得静默放行。

## 目录与命令

`packages/entry/` 维护 JavaScript、类型及可审计 C 源码；平台包仅存放二进制与元数据；`scripts/` 负责原生构建、打包、校验和发布；`test/` 验证真实进程与锁行为。

在本目录执行 `pnpm build:ts`、`pnpm build:native`、`pnpm build:test-oracle`、`pnpm typecheck`、`pnpm test`。Linux 完整构建需要 musl-gcc，macOS 使用 cc。仓库测试通过根目录 `build:native-system` 仅构建当前宿主插件。独立系统调用夹具仅用于测试，不进入发布包。

## 打包与验证

- `os`、`cpu` 与 `prebuilds.json` 定义版本库中的包矩阵。CI 据此选择运行器，在对应架构原生构建，并用多个 Node 版本验证同一插件字节。
- Linux 包包含 `bin/landlock-run`、`bin/glibc/system.node` 和 `bin/musl/system.node`，macOS 包包含 `bin/system.node`。这些能力无需 Windows 平台包。
- 平台预打包拒绝缺失、未声明、格式或架构错误以及不符合 Node-API 的插件载荷；单独验证启动器执行权限。
- 平台 tarball 使用 npm pack 保留执行权限；入口包使用 pnpm pack 转换工作区版本。
- 安装验证检查清单、无注册表安装本地 tarball、锁定载荷字节，并执行已安装 flock 绑定和 Landlock 功能探测。
- 构建产物保持忽略；源码与消费方变更同步必要行为验证，仅维护一份简体中文 README，采用批准的原生发布路径。
