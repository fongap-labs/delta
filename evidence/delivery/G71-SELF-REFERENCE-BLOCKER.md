# G71/A01 自引用验收死锁：真实阻塞说明

- Stage: P4 / 台账证据收口 | Mode: 只读定位（未修改权威台账验收定义、未伪造证据）
- 当前状态：原 27 条 HEAD 绑定失效证据中 **26 条已按官方 `--record` 真实重录通过并提交**，仅剩 `G71/G71-A01`。

## 死锁机制（实测）

`G71/G71-A01` 声明 31 条验收命令，其中前 2 条为：
1. `node scripts/delta-task-verify.mjs --validate`
2. `node scripts/delta-task-select.mjs --validate`

`scripts/delta-task-lib.mjs:169` `hasValidPassingEvidence` 要求**每条声明命令**的最新证据均为 `passed`。而上述两条命令都会校验包含 `G71/G71-A01` 自身的全局台账状态，因此在 `--record G71` 执行时，磁盘上的 `G71/G71-A01` 尚无当前输入指纹下的通过证据 → 第 1、2 条必然 `failed` → `hasFailure=true` → 无论重录多少次都无法使 `--validate` 通过。

实测输出：
```text
node scripts/delta-task-verify.mjs --validate
  G71/G71-A01: no valid passing evidence (acceptance inputs changed since 4c49f344...)
  exit=1
node scripts/delta-task-select.mjs --validate
  delta-task-select: invalid task state:
  G71/G71-A01: no valid passing evidence (acceptance inputs changed since 4c49f344...)
  exit=1
```

其余命令真实可通过（抽检 8/8 exit 0；后台 dry-run 第 19–30 条全部 passed）：
- `verify-dependency-gate`、`verify-product-neutrality`、`verify-delta-autonomy`（347 workspace packages）、`verify-package-boundaries`、`verify-engine-contract` + self-test、`verify-client-domain-graph`、`verify-default-product-isolation`（315 packages / 2463 sources）等均通过。

## 可选解（均需人工决策，未擅自执行）

- **A（推荐）**：人工授权修订 `task-handoff.json` 中 `G71/G71-A01` 的前 2 条自引用命令（如移除或改为带排除 G71 参数的校验），随后按官方 `--record G71` 真实重录 29 条命令 + 最终全局 `--validate`，解除死锁；该操作修改权威台账验收定义，故必须人工批准。
- **B**：由人工在受控 PR 流程中按历史 PR #525 的方式重新建立 G71 证据链（涉及远端操作授权），本代理不擅自伪造中间通过证据或改动验收定义。

## 边界

未跳过测试、未降低标准、未伪造任何通过证据；工作区保持干净，`--validate` 当前仅剩 `G71/G71-A01` 一条失效。

## 授权后重录的 600 秒上限问题（现状）

1. 已获授权移除前 2 条自引用命令（31→29）并清理 62 条不再声明的历史证据，台账前置校验通过。
2. 官方 `--record G71` 首次 600s 工具上限超时：28/29 条 passed，仅最后一条 `clean-environment-build.mjs` 未及落盘（`record` 仅在末尾一次性 `writeState`）。
3. 校准 TEMP 为用户临时目录（解决 outputs ACL Win32 5 与 `C:\WINDOWS\temp` EPERM）后再次 600s 超时：仍 28/29 条 passed，同样仅差最后一条。
4. 缓存预热后第三次 600s 超时：11/29 条 passed（系统常驻 MCP 进程导致负载波动），仍未落盘。
5. 两次 `Start-Process` 独立进程均被父 shell 会话终止（未写完成标记）；按有限重试原则停止重复运行，等待人工决定是否授权拆分 G71 验收命令切片或在更长超时的受控环境执行。
