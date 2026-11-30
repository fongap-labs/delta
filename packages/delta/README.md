---
description: "Package map for Delta-owned capabilities: computer use, browser use, forge and worktree."
kind: "package-group"
---

# delta/ - Delta-owned capabilities

## Summary

The `delta/` group holds capabilities that Delta implements itself instead of absorbing experimental upstream code. Each capability is off by default and runs only after the user enables it. Package READMEs own the contracts; this group has no standalone subsystem page.

## Packages

- [`browser-use`](browser-use/README.md): web page operation through a Playwright provider.
- [`computer-use`](computer-use/README.md): authorized observation and operation of Windows application windows.
- [`forge`](forge/README.md): GitHub and GitLab change request access.
- [`worktree`](worktree/README.md): isolated Git working directories for sessions.
