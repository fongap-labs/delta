---
description: "Delta 自有能力包目录：产品标识、桌面操作、浏览器操作、变更请求读取与 Git worktree。"
kind: "package-group"
---

# delta/ — Delta 自有能力

## 概述

`delta/` 收录 Delta 自主实现的能力，不复用上游实验代码。每项能力默认关闭，只有用户主动启用后才运行。具体契约由各包 README 维护；本组没有独立的子系统页面。

## 目录

- [browser-use](browser-use/README.md)：通过 Playwright 操作网页。
- [computer-use](computer-use/README.md)：经用户批准观察和操作 Windows 桌面。
- [forge](forge/README.md)：读取 GitHub 和 GitLab 变更请求。
- [memory](memory/README.md)：用户审批后管理本地工作区记忆。
- [product-brand](product-brand/README.md)：集中管理 Delta 产品名称、描述、主代理身份与必须保留的兼容标识。
- [research](research/README.md)：带来源的研究证据记录、查询与交叉验证。
- [worktree](worktree/README.md)：为会话创建隔离的 Git 工作目录。

## 开发备注

本组能力默认关闭，配置、权限和数据边界以各包文档及 Delta 产品治理规则为准。
