# Delta Repository Instructions

## Authority

- Follow the current Action Worker governance, machine contracts, trusted test and CI policies for naming, commits, branches, reviews, merges, releases and test ownership. This file does not authorize exceptions.
- Follow [Delta architecture governance](docs/delta/DELTA_ARCHITECTURE_GOVERNANCE.md), [capability matrix](docs/delta/DELTA_CAPABILITY_MATRIX.md), [development plan](docs/delta/DELTA_V1_DEVELOPMENT_PLAN.md) and [evidence index](docs/delta/README.md) for Delta-specific product scope and acceptance.
- Read the root [README](README.md), the Delta evidence index and applicable package or subsystem contracts before changing their owners.

## Product Boundaries

- Keep Delta local-first and preserve the portable `App/`, `Data/`, `Other/` layout. Do not reuse Harness data or credentials without an explicit, verified migration contract.
- Do not reintroduce telemetry, behavioral tracking, session or plugin inventory upload, automatic diagnostic export, LiveShare, unapproved upstream updates or unapproved network transfers.
- Preserve approved product capabilities, public plugin and tool permission contracts, necessary DSH/Cordis identifiers, storage compatibility and third-party licenses. Do not add a parallel Agent runtime, duplicate abstraction or speculative service boundary.
- First-party UI supports Simplified Chinese and English. Application language stays independent of conversation language; machine protocols, schemas and Agent instructions remain English.

## Engineering

- Inspect the requested branch, source SHA, local instructions, relevant code and existing contracts before editing. Reuse existing implementations and fix the root cause; remove code only when its consumers and compatibility requirements have been checked.
- Own boolean identifiers use `is`, `has`, `can` or `should` prefixes. Use precise language-native names; preserve external protocol names and required license notices.
- Comments explain only concrete requirements whose omission could cause an error. Do not add code narration, decorative separators or commented-out implementations.
- Verify required behavior and regressions using existing coverage; do not weaken tests or add local-only tests without an approved exception. Externalizable tests belong in central test packs.
- Update the owning documentation and bilingual pair when required. Keep one authoritative source, respect `scripts/doc-budgets.manifest.json`, and update only the Unreleased section of `CHANGELOG.md` with a matching Chinese entry.
- When `dev` is enabled, start ordinary Delta work from the latest `dev` on a task branch and return it to `dev` by PR. Do not write directly to protected branches, transfer to `main` without maintainer authorization, or rewrite Git history.
- Do not expose secrets in source, logs, tests or reports. Do not bypass security, CI, merge or release gates.
- Run the applicable central preflight before submission, fix introduced failures, inspect the final diff and report actual outcomes, unverified checks and blockers.

## Directory Instructions

- Follow any directory-specific `AGENTS.md` for local contracts. It cannot override central governance or grant test, release or security exceptions.
- Documentation-specific rules are in [docs/AGENTS.md](docs/AGENTS.md).
