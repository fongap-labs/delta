# Agent Guide

Follow the central rules in [Action Worker AGENTS.md](https://github.com/fongap-labs/action-worker/blob/main/AGENTS.md); central rules and machine-executable policy win on conflict.

- Read `docs/delta/README.md` and applicable directory-level `AGENTS.md` files. Product positioning, privacy boundaries, compatibility contracts and acceptance principles follow Delta architecture governance documents.
- Branch, PR, merge, CI and release governance follow central and current architecture governance. Protected branches require PRs; never mix histories, data roots or release artifacts of independent technology lines.
- Keep local-first data and the `App/Data/Other` portable layout; do not restore telemetry, forced auto-updates or unapproved network transfers; do not introduce a second agent runtime, plugin mechanism or governance system.
- Read directory rules before editing. Real Windows, plugin, browser and release acceptance must retain actual runtime evidence; source or CI success cannot replace real-environment acceptance.
- Code, interfaces, comments and logs use English; maintenance documents use Simplified Chinese. Report verification honestly and never leak credentials.

This repository declares only the zero-inheritance construction baseline (source reset, engine lock `engine/lock.json`, single handoff file `task-handoff.json`); all other architecture and governance rules follow central policy. PUSH requires explicit user notice.
