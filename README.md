<div align="center">

<img src="docs/assets/delta-logo-256x256.png" width="112" alt="Delta 标志">

# Delta

**本地优先、开放扩展、隐私受控的通用 AI 工作平台。**

办公 · 研究 · 创作 · 编程 · 自驱

<!-- README badges: generated centrally at fongap-labs/action-worker/governance/readme-badges. Do not edit colors locally. -->
[![CI](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffongap-labs%2Faction-worker%2Faw-state%2Fbadges%2Fv1%2Fdelta%2Fmain%2Fnotify-action-worker.yml.json)](https://github.com/fongap-labs/delta/actions/workflows/notify-action-worker.yml) [![License](https://img.shields.io/badge/License-MIT-005A9C?style=flat-square&labelColor=15171B)](LICENSE) [![Platform](https://img.shields.io/badge/Platform-Windows-2458CC?style=flat-square&labelColor=15171B)](#快速开始)

[项目定位](#项目定位) · [产品能力](#产品能力) · [系统架构](#系统架构) · [快速开始](#快速开始) · [项目治理](#项目治理)

</div>

## 项目定位

Delta 面向办公、研究、创作、编程和自驱工作。本施工分支用于从锁定的官方 DSH Runtime 建立纯净产品架构，不代表任何新产品已经交付。

## 产品能力

Desktop、Docker、Headless 是目标交付形态；重建分支尚未完成真实运行和发行验收。

## 系统架构

<img src="docs/assets/architecture.svg" width="680" alt="Delta 目标架构示意">

当前锁定的上游来源见 [engine/lock.json](engine/lock.json)。产品、权限、执行及开放扩展必须有明确边界；未实现的 UI、引擎接入、插件管理不得宣称可用。

## 快速开始

施工分支禁止生产部署。可运行 `node scripts/delta-verify.mjs --static-rebuild` 检查源码残留和产品依赖边界；这不是产品验收。正式发行以中央门禁和真实产物为准。

## 项目治理

中央工程治理：[Action Worker](https://github.com/fongap-labs/action-worker)。本次不修改内核镜像及自主研发分支，不重写历史。源审计、裁剪及安全规则见 [清理证据](evidence/p3/P3-CLOSURE-AND-DISPOSAL-MATRIX.md)、[重建规则](engine/rebuild-policy.json) 和 [施工状态](evidence/rebuild/STATUS.md)。采用 [MIT 许可证](LICENSE)。

<!-- BEGIN GENERATED readme-language-stats -->
<div align="center">
<img src="docs/assets/language-composition.svg" width="480" alt="仓库语言构成">
</div>
<!-- END GENERATED readme-language-stats -->
