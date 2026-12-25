# P0D 性能及成本基线（当前 custom 实测）

- Stage: P0D | Slice: Performance and Cost Baseline | Mode: 只读测量（未构建、未安装新依赖）
- 规范依据: §23 P0D、§27.13
- 基准 SHA: `基线/施工提交（SHA 可由 git rev-parse 取得）`（custom）
- 环境: Windows 11 企业版 LTSC 10.0.26100；Intel Core Ultra 5 225H；RAM 31.4GB（空闲 11.2GB）；Node v26.13.0；pnpm 11.29.1；git 2.56.0.windows.4
- 构建模式: 无（本切片仅静态规模与可重复校验耗时）；插件状态: 未安装外部插件；网络: registry.npmjs.org 可达（PONG 868ms）；缓存: P0B 期间执行过一次 `pnpm install`（node_modules 已存在）

## 实测数据

| 指标 | 实测值 | 测量方法 |
|---|---|---|
| Git 跟踪文件数 | 9515 | `git ls-files \| Measure-Object -Line` |
| Git 跟踪源码字节（HEAD blobs） | 88,297,571 bytes（84.2 MiB） | `git ls-tree -r -l HEAD` 求和 |
| Workspace 项目数 | 341 | `pnpm -r list --depth -1` 匹配包行计数 |
| pnpm-lock.yaml 规模 | 1,011,371 bytes；9203 package ref 行 | 文件字节与正则行计数（近似解析依赖规模） |
| 已安装 node_modules 体积 | 2,011,023,954 bytes（1.87 GiB） | 根 node_modules 递归文件大小求和（含 hoisted） |
| 运行时闭包成员 | 301（291 upstream / 8 Delta plugins / 2 Delta extensions），49 external deps | `pnpm exec tsx engine/closure.ts` |
| `delta-task-verify --validate` 耗时 | 16,801.6 ms | `Measure-Command`（冷缓存、单次） |
| `engine/closure.ts` 校验耗时 | 3,252.1 ms | `Measure-Command`（冷缓存、单次） |

## 边界与未采集项（如实记录）

- 历史 `delta-baseline.json`（branch `dev`, `基线/施工提交（SHA 可由 git rev-parse 取得）…`, 4500 files / 339 projects / cold_start 129.85ms 等）属不同分支与不同条件下的历史样本，**不得作为当前 custom 事实或直接与本基线比较**（§23、§27.13）。
- 未采集项（待 P1/P4 真实交付条件下测量，不得虚构）：安装包及解压体积、真实冷启动、空闲内存占用、首次输出延迟、插件加载耗时、完整构建耗时、CI 消耗、ACP 通信开销、上游升级验证成本。
- 上述单次耗时仅作为相同环境下后续对比的参照，需多次采样与同条件复测方可得出性能结论。

## 结论

P0D 静态规模与可重复校验耗时基线已建立（PASS，实测数据来源可追溯）；动态性能指标移交 P1 最小闭环与 P4 完整验收采集。
