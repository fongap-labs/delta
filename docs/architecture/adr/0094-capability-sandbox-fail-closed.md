# ADR-0094：Capability 沙箱检查失败关闭

状态：提议（本地实现；Linux 沙箱集成验证待完成）

## 问题

`CapabilityHost::build_job` 会创建成果暂存目录并解析授权密钥。若等到建好任务后
才发现操作需要的操作系统沙箱不可用，调用虽然最终失败，仍已产生本地状态并接触
密钥。之前的外层 `SandboxProxy` 也不能依据可信 Capability 注册和有效授权决定
路由，存在绕过核心执行权威的风险。

## 决定

1. 沙箱路由由 `CapabilityHost` 根据 Capability Grants 和 Runner 的信任边界决定，
   不按工具名路由。进程授权和外部 Runner 要求操作系统沙箱。
2. Delta Core 自有的原生处理器继续在核心进程中执行；它们仍须逐项遵循文件、网络、
   密钥授权，写入走成果暂存和 Runtime 晋升。Shell 等进程执行能力不能因审批而免除隔离。
3. 在确认必需的沙箱可用前，不创建任务暂存目录、不解析授权密钥；取消的调用也不
   构建任务。
4. 沙箱执行仍是核心内部能力，扩展不得自行安装后端或改变运行时权限。
5. Windows 产品默认 Host 使用 AppContainer 进程后端：每个 Capability Job 创建唯一
   Package SID；只给该 SID 添加当前 Job 的读写 ACL；进程挂入限制进程数、内存、CPU 时间
   并启用关闭即终止的 Job Object 后才恢复执行；结束时终止剩余进程并撤销 ACL。
6. AppContainer 不授予网络能力。由于当前没有目标级网络过滤，任何非空网络 Grant 均拒绝，
   不用宽泛的 `internetClient` 能力替代目标限制。
7. Linux 64 位产品默认 Host 仅在可信 Bubblewrap、用户命名空间和安全选项探测通过时安装后端；
   探测失败则保留无后端状态，由 Capability Host 在建任务和解析密钥前拒绝进程能力。
   Bubblewrap 从空根目录启动，仅挂载只读系统运行文件、已授权目录和显式引导路径；写目录
   按 Grant 单独挂载。当前后端只支持 x86_64 与小端 AArch64；网络命名空间始终隔离，任何
   非空网络 Grant 均拒绝。
8. Linux 的 `exec` Grant 为空时，通过 seccomp 拒绝创建子进程，同时允许线程；设定每进程
   地址空间和 CPU 时间上限、临时文件系统大小上限。每个 Job 在 Bubblewrap 内启动后，使用
   可信 Bash 或 Dash 的内建 `ulimit` 尝试设置最高 64 个进程/线程的 `RLIMIT_NPROC`，保留
   更低的继承上限；无法设置时启动失败关闭。Linux 内核不对真实 UID 0 执行 `RLIMIT_NPROC` 约束，因此 Delta 以 root 运行时不注册该后端。实现和单 Job 上限/并行 Job 隔离测试已加入本地工作区，源码与测试通过隔离 harness 的 Linux 目标类型检查；完整 Delta Core 构建及 Linux 主机运行仍待完成。持久 Worker 目前没有可安全复用的
   沙箱会话协议，因而不通过此后端执行；MCP 的短生命周期 Worker 复用普通 Worker 的沙箱启动。
9. 其他没有对应 OS 后端的平台继续失败关闭。

## 后果

- Windows 上 shell 与短生命周期 Worker 由 AppContainer 和 Job Object 隔离；没有后端的
  平台、未声明沙箱支持的 Runner 和持久 Worker 继续失败关闭。
- 支持的 Linux 64 位平台上 shell 与短生命周期 Worker 由 Bubblewrap 用户、进程和网络命名空间隔离；用户
  命名空间或所需安全选项不可用时不注册后端。非系统运行时目录必须来自 capability Grant
  或核心显式引导路径，Worker 的 HOME 与临时目录指向沙箱内存目录。
- Linux 的地址空间上限按每个进程设置，CPU 时间按每个进程受限；每 Job 最高 64 个进程/线程的 `RLIMIT_NPROC` 设置及 root 身份失败关闭通过隔离 harness 的 Linux 目标类型检查，但完整 Delta Core 构建和 Linux 实机运行尚未完成，额度独立性仍待验证。当前没有按整个 Job 汇总的 cgroup 内存限制。
- AppContainer 只允许已授予的本地路径访问，网络能力默认为无；需要网络的 Worker 暂时
  拒绝执行，直到实现和验证目标级过滤。
- 原生处理器只有显式声明会通过 `CapabilityControl` 使用沙箱进程接口，才能接收沙箱
  分发；其他原生处理器不会因为得到 Control 就自动进入进程边界。
- `CapabilityHost` 的检查顺序通过回归测试，确保无后端的拒绝不会先创建暂存目录、
  解析密钥或调用 Runner。
- 兼容 `SandboxProxy` 只委托给原 `ToolExecutor`，不再从原始工具调用绕过
  Runtime / Policy / Capability Authority。

## 验证边界

Windows 集成测试覆盖工作区读写、工作区外读写拒绝、只读任务无法写入暂存目录、
loopback 网络拒绝、网络 Grant 失败关闭、进程取消和根进程结束后的子进程清理。
Linux 增加工作区授权、工作区外拒绝、无 `exec` 时阻止子进程、网络 Grant 失败关闭，以及单 Job
进程上限和并行 Job 独立额度测试；源码与测试的隔离类型检查已通过，仍需在安装可信 Bubblewrap
且启用用户命名空间的 Linux 主机实际运行。Linux Job 级总内存限制、进程上限的实效与独立性、性能、所有 Windows 版本兼容性、任意
文件系统 ACL 组合及目标级网络授权尚未验收。
