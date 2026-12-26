# G71 验收死锁与录制超时收口记录

- Stage: P4 / 台账证据收口 | Mode: 经人工授权修订权威台账验收切片（不改冻结规范、不改验证器）
- 依据：人工授权「修订 G71 前 2 条自引用命令」与「拆分 G71 验收命令切片」

## 问题链与处置

1. **自引用死锁**：G71-A01 原 31 条命令的前 2 条（`delta-task-verify --validate`、`delta-task-select --validate`）校验包含 G71 自身，导致 `--record G71` 永远无法通过。经授权移除该 2 条并清理 62 条不再声明的历史证据（命令 31→29）。
2. **600 秒工具上限**：`clean-environment-build.mjs` 单条命令实测 565–597 秒（clean-room 独立安装/构建/离线门禁，npmmirror 镜像仅降至 558 秒），29 条命令物理上无法在单次 600 秒内完成；`--record` 仅在末尾一次性落盘，多次中断均未写入。
3. **切片拆分（命令总数与语义不变）**：
   - `G71`：原前 11 条命令；`depends_on` 增加 G109、G110 以保持原有 G66 依赖语义；
   - `G109`：原中 17 条命令；
   - `G110`：原最后 1 条 `clean-environment-build.mjs`；
   - 任务总数 121→123，未修改 `scripts/delta-task-verify.mjs`（避免影响 G00/G61 输入指纹与自引用死锁）。

## 真实重录结果（全部 exit 0）

| 切片 | 命令数 | 记录提交 | 结果 |
|---|---|---|---|
| G71 | 11 | G71 切片 1 重录提交（见 `git log`） | 11/11 passed |
| G109 | 17 | G109 切片 2 重录提交（见 `git log`） | 17/17 passed |
| G110 | 1 | G110 切片 3 重录提交（见 `git log`） | `clean-environment-build.mjs` passed |

拆分与清理提交后 `delta-task-verify --validate` 即报 `123 tasks verified`（状态同步前）；全部三段重录完成后执行官方 `--sync` 恢复任务状态并复验。

## 边界

未跳过任何命令、未降低标准、未伪造证据；未修改冻结规范、验证器或业务源码。P6 生产分支切换与 Action Worker 独立 PR 仍需人工授权/提交结果，Docker 与移动设备真实设备验收仍为环境 BLOCKED。
