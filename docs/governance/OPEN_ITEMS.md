# 未决事项

本文记录需要所有者决定、法务审查或另行处理、且当前未有结论的事项。每一项写明现状与需要的输入，不作替代判断。

## 1. 法务审查（不作结论）

以下事项包含法律或合规判断，需要法务人员审查。本仓库不对其作出法律结论。

- `docs/governance/baseline/SOURCE_LICENSING_GOVERNANCE.md`：强 Copyleft 或源码可见许可的依赖，若对 Foundation 施加不兼容的分发义务，须经明确的法务审查。
- `docs/governance/baseline/SECURITY_GOVERNANCE.md`：关于"不对安全研究者提起法律诉讼"的承诺，需确认措辞、适用范围与对应条件。
- `docs/governance/baseline/TELEMETRY_PRIVACY_GOVERNANCE.md`：GDPR 法律依据（标准遥测的合法利益、增强与内容遥测的同意）、数据保护官任命与第 28 条处理者要求。
- `docs/governance/baseline/COMPLIANCE_EXPORT_GOVERNANCE.md`：出口管制、制裁筛查与再出口义务。
- `docs/governance/baseline/COMMUNITY_MAINTAINER_GOVERNANCE.md`：商标侵权时由项目负责人授权提起法律行动的流程。

## 2. 透明度报告地址

- 未替换的占位 URL：`docs/governance/baseline/TELEMETRY_PRIVACY_GOVERNANCE.md` 中的透明度报告地址 `https://delta.example.com/transparency`。它是 URL，不是联系邮箱，真实地址需所有者提供。

## 3. 扩展加载

见 [docs/architecture/extension-loading.md](../architecture/extension-loading.md) 第 5 节：清单 schema 缺失、两种 worker manifest 形状并存、`delta_extension_api` 仍依赖 Foundation 内部、清单未声明目标 ABI。

## 4. 依赖安全公告审查

RustSec 在 2026 年 10 月与 12 月的公告曾使 `cargo deny check advisories` 失败。已通过升级锁文件、移除未启用的自动更新插件以及把 `ureq` 升到 3 消除 `serde_json`、`zip`、`zstd` 与根证书相关公告；`deny.toml` 现只保留以下例外，每条都写明影响、可利用性、缓解措施与后续计划；复审日期 **2027-01-31**。

### 4.1 依赖停止维护（RUSTSEC-2026-0370 / 0371 / 0372）

- 现状：`zvariant`、`zbus_names`、`zvariant_derive` 被标记为停止维护，全部版本都受影响。它们经 `zbus 5.19.0` 引入，而 `zbus` 由 `tauri-plugin-single-instance` 与 `tauri-plugin-notification` 依赖，当前插件版本仍要求 `zbus ^5`。
- 可利用性：停止维护不等于漏洞，这三条公告没有可利用的缺陷，只表示上游不再修复。
- 缓解措施：不降低 `unmaintained = "all"` 的整体口径，例外只针对这三个 crate。
- 后续：等 Tauri 插件支持 `zbus 6.0.0`（`zbus 6` 已移除 `zvariant` / `zbus_names`）后升级插件，并删除这三条例外；在此之前保持当前 Tauri 版本，不为消除告警而引入 alpha 插件。
