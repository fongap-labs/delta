# 性能基线

本文说明如何用 `delta-bench` 采集可复现的性能基线，以及每个指标的口径。目标数值是探索性的，先有可比数据，再谈优化。

## 运行

```bash
cd projects/delta/crates/delta-core
cargo run --release --bin delta-bench -- --iterations 20 --label next@<commit>
```

- `--iterations <n>`：每个指标的采样次数（工具调度为其 10 倍，取消与冷启动最多 10 次）。默认 20。
- `--label <text>`：写入报告的基线标签，例如 `next@97d00f5-before`。
- `--ci-seconds <s>`：从 CI 运行记录得到的耗时；进程内无法观测，缺省为 `null`。

输出是一个 JSON 文档，包含 `metrics.*.{median,p95,min,max,count}` 与环境信息（profile、os、arch）。优化前后用同一台机器、同一 profile、同一迭代次数各跑一次，再比较。

## 指标口径

| 指标 | 含义 |
| --- | --- |
| `core_open_ms` | 打开 `CoreControlPlane`（权威数据库初始化）到可用的耗时 |
| `tool_dispatch_ms` | 通过 `CapabilityHost` 调度一次原生 `read_file`（64 KiB 文件）的耗时 |
| `cancel_ms` | 启动一次真实 Run（模型端点接受请求但不应答），调用 `runtime_cancel` 到运行状态不再活跃的耗时 |
| `cold_start_ms` | 新进程完成 Core 打开与自检并报告就绪的耗时 |
| `idle_working_set_kb` | 上述子进程就绪后的工作集（仅 Windows） |
| `ci_seconds` | 中央 CI 耗时，由 `--ci-seconds` 录入 |

## 当前基线（2026-12-17，Windows 11 x64，开发机）

release 构建、`--iterations 20`、标签 `next@97d00f5-2026-12-17`：

| 指标 | median | p95 | 说明 |
| --- | ---: | ---: | --- |
| core_open_ms | 47.26 | 51.62 | 20 次采样 |
| tool_dispatch_ms | 0.16 | 0.29 | 200 次采样 |
| cancel_ms | 53.58 | 66.70 | 10 次采样 |
| cold_start_ms | 120.42 | 366.31 | 10 次采样；首轮受文件缓存影响，方差大 |
| idle_working_set_kb | 11424 | 11450.6 | 仅 Windows |
| ci_seconds | null | null | 需用 `--ci-seconds` 从 CI 记录录入 |

这些数字是**基线**，不是目标达成证据。优化后必须在同一台机器、同一 release profile、同一采样次数下重跑并逐项对比。

### 启动分解（2026-12-17，release，`--iterations 10`）

每个组件单独在一个全新目录上打开，因此各项可相互比较，但不应直接相加。

| 组件 | median (ms) |
| --- | ---: |
| runtime_authorities（Ledger/Idempotency/Approval/Inbox） | 20.65 |
| memory | 10.51 |
| library（检索索引） | 6.92 |
| automation | 6.18 |
| skills | 0.35 |
| application | 0.30 |
| mcp | 0.27 |
| model_authority | 0.27 |
| capability_host | 0.06 |
| **core_open 合计** | **42.24** |
| **portable_self_test** | **46.65** |
| **cold_start 合计** | **118.96** |

结论：`core_open` 由 SQLite 权威的打开与迁移主导；headless 冷启动还包含一次自检。下一次优化应针对“很少使用却总是打开”的权威（memory、library、automation）做惰性初始化，并保持权威语义与失败关闭行为不变；自检成本另行分析。优化前先保留本节数据作为对照。

### 冷建库 vs 已存在权威的重开（2026-12-17，release，`--iterations 10`）

上表在全新目录上测量，包含首次建库与迁移。下面是同一权威第二次打开（已存在数据库）的成本：

| 组件 | 首次（ms） | 重开（ms） |
| --- | ---: | ---: |
| runtime_authorities | 20.57 | 1.93 |
| memory | 10.26 | 0.75 |
| library | 7.50 | 1.00 |
| automation | 6.49 | 0.53 |

**结论修正**：上表的大部分成本是一次性的建库/迁移，而不是每次启动的成本。对 memory/library/automation 做惰性初始化在常态启动上只能省下不到 2 ms，不足以抵消公共访问器签名变更与跨层迁移的风险，因此**不做**。`core_open_ms` 与 `cold_start_ms` 的主基线应理解为“首次运行”数据。

### 自检分解（200 次采样）

`portable_self_test` 约 31.6 ms，其中：

| 步骤 | median (ms) | p95 (ms) |
| --- | ---: | ---: |
| 读取模型设置 `settings()` | 29.32 | 43.85 |
| 原生 `read_file` 执行 | 1.66 | 9.84 |
| 探针文件读写 | 0.63 | 8.02 |

自检几乎全部花在 `ModelAuthority::settings()` 上，且方差较大。下一步应先在该函数内部做分段测量，再决定缓存或短路策略；在弄清根因前不改动它。

### 优化：系统代理检测不再拉子进程（2026-12-17）

分段测量显示 `settings()` 的 30 ms 全部在 `ProductSettings::snapshot` → `ProxySettings::snapshot` → `detect_system_proxy()`：Windows 路径每次调用都启动 `reg.exe` 读取 `ProxyServer`。改为用 `RegGetValueW` 在进程内读取同一键，语义与返回值不变（仍不持久化、仍是只读回显）。

| 指标 | before | after | 变化 |
| --- | ---: | ---: | ---: |
| `settings()` | 29.32 ms | 0.05 ms | −99.8% |
| `portable_self_test` | 31.6 ms | 2.56 ms | −92% |
| `cold_start_ms` median | 120.42 | 77.46 | **−35.7%** |
| `cold_start_ms` p95 | 366.31 | 236.73 | −35.4% |
| `core_open_ms` median | 47.26 | 46.58 | 不变（不在该路径上） |
| `idle_working_set_kb` | 11424 | 11366 | 不变 |

采样口径：`cold_start`/`core_open` 前后均为 20 次；`settings` 的 before 为 200 次、after 为 20 次（差异为三个数量级，远超噪声）。冷启动降幅已进入 30%～60% 探索区间；其余指标仍需各自优化。

### 并行吞吐与内存（2026-12-17，release）

| 指标 | 数值 |
| --- | ---: |
| 并行工具调度加速比（4 线程 vs 1 线程，5 组配对样本） | 中位 1.04×（0.28×～1.74×） |
| 进程内空闲工作集（Core 已打开） | ≈ 21 MB |
| 子进程空闲工作集 | ≈ 11.3 MB |

限制：同一指标在多次运行间波动很大。2026-12-17 以配对采样复测（每组 2000 次操作），同一次运行内的 5 组样本为 0.28×、0.98×、1.04×、1.15×、1.74×；同一代码在此前运行中还出现过 3.29× 与 3.53×，小幅负载（200 次）则为 0.98× 与 1.92×。`self_test` 2.6–43 ms、`core_open` 42–64 ms 也有类似波动。当前开发机（混合 P/E 核）不够安静，因此这些数字只作为记录，**不构成对 2–8× 并行吞吐目标的结论**。`delta-bench` 现在同时输出 `speedup_min`、`speedup_max` 与 `speedup_samples`，避免用一个中位数掩盖波动；最终判断需要在固定 CPU 频率、无其他负载的机器上重复采样。

## 限制

- 本机无 Docker、无 Python/uv；容器与跨平台数据需在外部环境补充。
- Windows AppContainer 沙箱用例受本机权限限制，不在本工具范围内。
- 冷启动与内存只覆盖 Core 路径，不含 Tauri/WebView；桌面端数字需在打包环境单独测量。
- 目标降幅（30%～70%）必须由优化前后的同环境对比证明，不得用不同任务集或不同 profile 的数据拼接。

### 恢复安全率（2026-12-17，release，20 次独立状态目录）

每轮构造一个开放 Run 和一个执行中的副作用，然后运行恢复；另起一轮改写账本首个事件，验证篡改被拒绝。

| 指标 | 结果 |
| --- | ---: |
| recovery_rate | 1.0（20/20） |
| swept_side_effects | 20（全部转为 Uncertain，未重放） |
| tamper_refused | 20/20 |

说明：这是对确定性安全不变量的验证（中断 Run 必须关闭、执行中副作用必须转为 Uncertain 且绝不重放、被篡改账本必须整体拒绝），不是随机故障注入。100% 是下限，任何下降都意味着回归。
### 取消延迟（2026-12-17，release，10 次取消）

`CANCEL_POLL` 从 50 ms 降到 10 ms：等待模型响应或流式数据时更频繁地检查取消标志。

| 指标 | before | after | 变化 |
| --- | ---: | ---: | ---: |
| cancel_ms median | 56.78 | 11.88 | −79% |
| cancel_ms p95 | 69.26 | 20.22 | −71% |

代价是等待期间每秒 100 次而不是 20 次唤醒；每次唤醒只读取一个原子标志，不做 I/O。

### 交互延迟（2026-12-17，release，100 次 HTTP 往返）

`delta-bench` 对 Headless HTTP 控制面的 `GET /healthz` 做 keep-alive 往返采样（含 bearer 认证与 JSON 响应）：

| 指标 | 值 |
| --- | ---: |
| median | 18.16 ms |
| p95 | 33.81 ms |
| max | 39.11 ms |
| min | 1.96 ms |

P95 在 50 ms 目标之内。分布跨度大（2–39 ms）说明本机调度噪声仍是主导；在安静环境复测前不改 HTTP 服务实现，也不声称存在热点。

### 并行打开权威（2026-12-17，release，7 次重复的中位数）

同一进程内对 Runtime Authorities、Memory、Library、Automation 依次顺序打开与同时打开做 A/B：

| 指标 | 值 |
| --- | ---: |
| sequential_ms | 89.77 |
| parallel_ms | 89.69 |
| speedup | 1.00× |

结论：并行打开没有收益（SQLite 文件创建受同一磁盘与安全扫描串行化影响），因此 `CoreControlPlane::open` 的并行化改动被回滚。A/B 指标保留在 `delta-bench` 中，供以后在更安静或更快的存储上复测。同一轮端到端数据也不一致（core_open 77.08→94.80 ms，cold_start 148.81→121.56 ms），不构成改进证据。

### 前端测试套件耗时（CI，2026-12-17）

同一代码树上交替运行两种 worker 池，88 个测试文件、559 个测试全部通过：

| 配置 | 用时 | environment 占比 |
| --- | ---: | ---: |
| `--pool=forks`（默认） | 185.25 s | 68% |
| `pool: "vmThreads"` | 50.56 s | 56% |
| 降低 | **−72.7%** | |

前一轮交替测量为 170.37 s → 79.13 s（−53.5%）。两轮方向一致、幅度远超本机噪声。`vmThreads` 仍按文件隔离，只是每个 worker 创建一次 jsdom，而不是每个文件一次（默认配置下 88 个 worker 每个约 18 s 启动成本）。

中央 CI 的实际耗时需由 CI 记录确认；这里记录的是本机同一代码树的对照。

### 空闲内存分阶段归因（2026-12-17，release，`--iterations 10`）

| 阶段 | 工作集中位数 |
| --- | ---: |
| 进程底噪（未打开任何权威） | 10,156 kB |
| `CoreControlPlane::open` 之后 | 11,384 kB |
| `portable_self_test` 之后（既有 `idle_working_set_kb` 口径） | 11,558 kB |

结论：空闲工作集约 88% 是进程与二进制自身的底噪；`open` 只占约 1.2 MB，自检约 0.17 MB。即使把权威打开的开销完全消除，也只能降低约 11%，无法达到 20%～40% 的探索目标。真正的降低需要按部署裁剪能力/依赖（二进制与特性层面），属于单独的架构工作；本轮不保留任何无数据支持的存储层“优化”。两段新指标已加入 `delta-bench`（`idle_working_set_baseline_kb`、`idle_working_set_after_open_kb`）。

### 二进制裁剪对照：Thin LTO + codegen-units=1（2026-12-17，release）

| 配置 | `delta-headless.exe` | `serve` 空闲工作集（3 次中位数） | `serve` 私有内存 |
| --- | ---: | ---: | ---: |
| 默认（无 LTO，16 CGU） | 15,687,680 B | 8,836 kB | 2,600 kB |
| Thin LTO + 1 CGU | 15,189,504 B | 8,760 kB | 2,356 kB |
| 变化 | −3.2% | −0.9% | −9.4% |

冷构建耗时 11m57s。结论：工作集只降低 0.9%，远低于 20%～40% 的目标，而 LTO 显著增加构建时间，因此不保留该配置。空闲内存的进一步降低需要更大范围的能力/依赖裁剪，而不是编译选项。

作为参照，本机最小 Rust 进程（128 KB 二进制）的工作集约 4,064 kB；`delta-headless serve` 约 8.8 MB，其中私有内存仅约 2.4～2.6 MB，其余主要是映像页。

### 上下文预算与记忆注入开销（2026-12-17，release）

合成 201 条消息的长会话，用运行时同一套 provider 无关估算器（`context_engine`）测量：

| 指标 | Token（估算） |
| --- | ---: |
| 完整转写 | 81,815 |
| 摘要器输入（默认 80k 字符上限） | 20,138 |
| 摘要器输入（128k 窗口预算） | 10,657 |
| 相对完整转写降低 | **87.0%** |
| 相对默认上限再降低 | 47.1% |

记忆注入（5 条相关记忆 + 常驻规则）实测 1,721 字符 / 432 tokens，设计上限 2,000 字符。以上均为估算 Token，不是计费 Token；指标已加入 `delta-bench` 的 `context_budget`。
