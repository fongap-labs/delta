# Delta Project Policy

> **<span style="color:red">CONFLICT: No rule here may conflict with root AGENTS.md; any conflict requires manual confirmation and must be annotated here in bold red before resolution.</span>**

This file supplements the shared root AGENTS.md with Delta-specific rules. It is machine-read and English-only; it never weakens or overrides AGENTS.md.

- Delta is on a zero-inheritance construction baseline: source reset, engine lock engine/lock.json, and single handoff file task-handoff.json.
- engine/dsh is a pristine upstream mirror and stays untouched; never mix histories, data roots or release artifacts of independent technology lines.
- Keep local-first data and the App/Data/Other portable layout; do not restore telemetry, forced auto-updates or unapproved network transfers; do not introduce a second agent runtime, plugin mechanism or governance system.
- Product positioning, privacy boundaries, compatibility contracts and acceptance principles follow docs/delta/README.md and applicable directory-level docs.
- Real Windows, plugin, browser and release acceptance must retain actual runtime evidence; source or CI success cannot replace real-environment acceptance.
- PUSH requires explicit user notice.
