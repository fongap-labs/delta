---
description: "用于选择并注册一个桌面提供方的计算机操作能力包。"
kind: "package-group"
---

# packages/computer-use


## 概述

计算机操作提供方让模型观察并操作桌面。本组只包含共享注册器，防止同一组合同时启用多个提供方。Harness 的原生 CUA、平台提供方和 Cua Driver 适配包不属于当前工作区；Delta 自有 Windows provider 位于 [`@delta/computer-use`](../delta/computer-use/README.md)。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

选择一个提供方并挂载共享注册服务。

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`computer-use`](computer-use/README.md) | 按名称独占注册提供方 | `ctx.computerUse` |

<a id="related-documentation"></a>
## 相关文档

- [计算机操作](../../docs/subsystems/computer-use.md) — 能力归属和提供方选择。
- [Delta Computer Use](../delta/computer-use/README.md) — 当前工作区提供的 Windows 桌面驱动。

<a id="dev-note"></a>
## 开发备注

无。
