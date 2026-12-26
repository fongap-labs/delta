# P4 切片 6：静态规模重构前后对比（§27.13）

- Stage: P4 | Slice: Static Scale Comparison | Mode: 同环境静态实测（动态耗时待无并发负载时复测）
- 环境: Windows 11 LTSC 10.0.26100；Intel Core Ultra 5 225H；Node v26.13.0；pnpm 11.29.1
- 基线: custom @ P0A 基线提交（完整 SHA 见 P0A 报告）
- 对照: refactor/custom-runtime 当前 HEAD（完整 SHA 由 `git rev-parse HEAD` 取得）

## 实测对比

| 指标 | custom 基线（P0D 实测） | 当前施工分支（实测） | 差异 |
|---|---|---|---|
| Git 跟踪文件数 | 9515 | 9549 | +34（全部为 `evidence/` 核查/验收报告与脚本） |
| Git 跟踪源码字节（HEAD blobs） | 88,297,571 | 88,496,550 | +198,979 bytes（证据文本） |
| Workspace 项目数 | 341 | 341 | 0 |
| pnpm-lock.yaml 字节 | 1,011,371 | 1,011,371 | 0（依赖图未膨胀） |
| 运行时闭包成员 | 301（291 upstream / 8 Delta plugins / 2 Delta extensions） | 同左 | 0 |
| 外部依赖 | 49 | 49 | 0 |
| 业务源码修改范围 | — | 9 个被跟踪文件（70+ / 46-） | 最小范围，未迁移或复制上游 Workspace |

## 方法边界与未采集项

- 本切片仅比较不受并发负载影响的静态规模；`delta-task-verify --validate`、`engine/closure.ts` 等动态耗时需在无其他构建/验收并发时按相同命令、相同缓存状态多次采样后方可比较。
- 安装包/解压体积可通过已生成的便携版产物 `outputs\Delta-v1-win-x64-p1` 与历史基线产物对比，但两者源码基线与构建选项不完全一致，须在同条件下重新打包后比较，不得直接宣称收益。
- 不预设虚构缩减比例；本轮遵循 §5.5「不为目录形式或语言占比进行无效重构」，故源码规模基本保持不变属预期结果。

Next slice: 无并发负载时采集动态耗时并执行同条件安装包体积对比。
