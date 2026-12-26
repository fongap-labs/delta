# P4 切片 3：办公 W1–W7 真实验收

- Stage: P4 | Slice: Office W1–W7 | Mode: 无模型确定性真实运行
- 规范依据: §27.5

## 真实输出摘要

1. `word-pilot-gate.mjs --engine-only` → `5 passed, 0 blocked`，exit 0：
   - W3 passed（打包 Python 解释器运行 Office 实现，无 Electron/DSH）
   - W4 passed（单 JSON 回复含 tracked deletion/insertion）
   - source-unchanged / output-valid passed（DOCX 含 `w:ins`/`w:del`）
2. `word-desktop-entry.mjs --app <portable>/App` → `tracked revision committed (562 chars), source unchanged`，exit 0（W1 真实 Electron 桌面 composer 路径）。
3. `word-midcall-revocation.mjs --app <portable>/App` → `166 ms graceful shutdown, no destination and no staged file`，exit 0（W5 中途撤权）。
4. `word-pilot-gate.mjs --app <portable>/App` → `11 passed, 2 blocked`：
   - passed：W2、W3、W4、W5（workspace/source 拒绝）、W6、W6-slim、W7、source-unchanged、output-valid
   - **blocked（如实记录）**：`W1: profile "desktop" is managed exclusively by the Electron application`（独立 CLI 不得接管 Electron 专属 profile，属保护语义）；`W5-midcall: mid-call revocation needs the abort-injection slice`

## 结论

W1–W7 的核心能力已由真实桌面、headless 与 engine-only 路径验证通过；双入口门禁表中 2 项 blocked 属于脚本路径/注入切片限制（对应真实能力分别由 `word-desktop-entry.mjs` 与 `word-midcall-revocation.mjs` 取得通过证据），但门禁表本身**不标记为全通过**，如实保留 2 blocked。

Next slice: **P4 PL1–PL10 统一插件专项与移动浏览器实测条件核查**。
