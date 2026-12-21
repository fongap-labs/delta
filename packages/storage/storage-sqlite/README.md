---
description: "SQLite 存储后端：面向在服务端、NAS 或私有化部署中选择、配置或排查单数据库文件存储的宿主与维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-storage-sqlite

## 概述

`dsh-storage-sqlite` 把存储中心路由的每个单元放进同一个 SQLite 数据库文件，每条记录一行 JSON 文档（`key TEXT` / `value TEXT`），并注册为后端 `sqlite`。单元版本戳保存在 `units` 表，全局单例保存在 `unit_globals` 表；批量删除与首次版本戳更新都在一个事务内完成。当单元较大且需要高频定点写入时选择它；需要可检查、可手工编辑的文件时选择 JSON 后端。本后端只面向宿主侧，不贡献提示词、工具或 schema。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制 / 待办 / 后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

把相关领域路由到 `sqlite` 后端，并为其配置数据库文件路径。

### 配置

- `path`（必填）：SQLite 数据库文件路径；`:memory:` 打开进程内数据库（测试用）。缺失的目录与数据库文件按所有者权限创建，已有路径权限保持不变。
- `journalMode`（默认 `wal`）：SQLite 日志模式；WAL 的共享内存文件在部分网络挂载上不可用时，选择 `delete`/`truncate`/`persist`。

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-sqlite'
  config:
    path: /var/lib/dsh/data/storage.db
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: sqlite
```

<a id="understand-the-implementation"></a>
## 理解实现

- `schema.ts` 负责打开数据库、设置 pragma、校验物理布局版本（`PRAGMA user_version`）并确保元数据表。
- `unit.ts` 为一个已打开的单元准备每张表的语句；写入在需要版本戳或批量删除时使用单一事务。
- 回滚失败会把后端标记为不可用：之后的所有操作都会以同一个错误拒绝，必须关闭并重新打开。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制 / 待办 / 后续工作

- 不提供 `backupRecord`：行存储没有可移动的逐记录文档，调用方走自身的显式拒绝路径。
- 数据库布局只有一个未发布版本，没有迁移机制；不兼容的 `user_version` 直接拒绝。
- 当其他主体可以替换父目录中的数据库文件时，本后端不保护机密性或完整性。

<a id="dev-note"></a>
## 开发备注

后端实现位于 `src/backend.ts`（插件入口只导出 Loader 所需表面）；`src/unit.ts` 持有每个单元的语句与事务；`src/schema.ts` 负责打开数据库与布局版本。测试复用存储中心的 KV 契约套件，并在临时数据库文件上验证重开持久化、版本拒绝与双开防护。
