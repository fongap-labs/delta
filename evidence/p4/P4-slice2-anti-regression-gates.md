# P4 切片 2：§21 / §27.11 架构防退化门禁真实验收

- Stage: P4 | Slice: Architecture Anti-Regression Gates | Mode: 真实运行（6 组门禁）
- 规范依据: §21、§27.11、§27.12

## 真实输出摘要（全部 exit 0）

| 门禁 | 真实输出 |
|---|---|
| `scripts/verify-package-dependencies.ts` | `88 package(s) match the published dependency policy (5 Client-only, 81 Client/Host, 2 configured Host)` |
| `scripts/verify-runtime-closure.ts` | `0 agent presets and 10 workspace packages form a closed runtime dependency graph` |
| `scripts/verify-package-boundaries.ts` | `no cross-package private imports in production sources` |
| `scripts/acceptance/external-independence.mjs` | `status: passed`；移除全部模型凭据且代理指向 `127.0.0.1:9` 下，headless 入口 1/1、确定性工作流与本地工具 392 passed / 12 skipped |
| `scripts/acceptance/entry-reuse.mjs` | `acp rows=108, shared=106, core-missing=none`；所有入口复用单一 engine core（standard A2A 缺席，如实记录为 follow-up，不宣称已实现） |
| `scripts/acceptance/noise-audit.mjs` | exit 0 |

## 结论与边界

产品层直接引用 DSH 私有模块、重复人工引擎版本配置、未声明依赖、重复业务核心与剪裁必要安全/执行能力的静态与运行期门禁均通过；A2A 缺席按规范 §9.7 记录为按需启用项，不作为本轮阻塞。

真实移动浏览器设备验收与 W1–W7 全量办公专项继续执行。
