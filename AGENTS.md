# Agent Guide

Follow the central rules in [Action Worker AGENTS.md](https://github.com/fongap-labs/action-worker/blob/main/AGENTS.md); central rules and machine-executable policy win on conflict.

- Read `docs/delta/README.md` and applicable directory-level `AGENTS.md` files. Product positioning, privacy boundaries, compatibility contracts and acceptance principles follow Delta architecture governance documents.
- Branch, PR, merge, CI and release governance follow central and current architecture governance. Protected branches require PRs; never mix histories, data roots or release artifacts of independent technology lines.
- Keep local-first data and the `App/Data/Other` portable layout; do not restore telemetry, forced auto-updates or unapproved network transfers; do not introduce a second agent runtime, plugin mechanism or governance system.
- Read directory rules before editing. Real Windows, plugin, browser and release acceptance must retain actual runtime evidence; source or CI success cannot replace real-environment acceptance.
- Code, interfaces, comments and logs use English; maintenance documents use Simplified Chinese. Report verification honestly and never leak credentials.

This repository declares only the zero-inheritance construction baseline (source reset, engine lock `engine/lock.json`, single handoff file `task-handoff.json`); all other architecture and governance rules follow central policy. PUSH requires explicit user notice.

## Architecture and Languages

- Target stack is **Rust + TypeScript** (strict): TypeScript / Node.js for UI, orchestration, API/gateway, MCP, plugins and cross-platform engineering/CI scripts; Rust for performance-sensitive paths, low-level system capabilities, security cores and zero-runtime-dependency cross-platform single-file tools.
- Additions are strictly controlled; legacy code migrates incrementally with zero breakage and no performance regression. Do not add a third language without clear benefit or rewrite simple glue in Rust. Public scripts use Node built-ins and Web standards; OS-specific implementations are confined to thin adapters; legacy JS/TS and OS-specific scripts migrate incrementally.
- `engine/dsh` is a pristine upstream mirror and stays untouched.

## Collaboration Rules

- Work to the task's requirements without adding extra gates or processes.
- When explaining design intent, inspect git commit / PR history; state clearly when the history does not say.
- Keep PR descriptions at most 40 lines using Why / What changed / Scope / Tradeoffs / Blast Radius / Verification; put logs and long tables behind links.
