#!/usr/bin/env bash
# scripts/detect-ci-path.sh
#
# Given a list of repository-relative file paths (one per line on stdin),
# outputs the CI area flags: python, desktop, rust, python_advisories,
# rust_advisories, full.
#
# The repository is a single product in the root layout, so every path is
# already relative to the product root; no prefix is stripped.
#
# Usage:
#   echo "crates/delta-core/src/lib.rs" | bash scripts/detect-ci-path.sh
#   printf "core/roots.py\napps/desktop/src/App.tsx\n" | bash scripts/detect-ci-path.sh

set -euo pipefail

python=false
desktop=false
rust=false
python_advisories=false
rust_advisories=false
full=false

while IFS= read -r path; do
  # git may print Windows separators on some runners; match on one form.
  path="${path//\\//}"
  case "$path" in
    # CI control and release identity changes (workflows, the execution manifest, the central CI
    # scripts and the release manifest) are validated against the complete suite.
    .github/workflows/*|.github/execution-manifest.json|.github/scripts/*|.github/release.manifest.json)
      full=true
      ;;

    # Rust workspace crates (delta-core, delta-stt, delta-computer, delta-sdk, delta-connect, delta-sync).
    crates/*)
      rust=true
      ;;

    # Tauri Rust workspace.
    # MUST precede apps/desktop/* to avoid being shadowed.
    apps/desktop/src-tauri/*)
      rust=true
      ;;

    # Portable launcher Rust workspace.
    packaging/portable/launcher/*)
      rust=true
      ;;

    # Toolchain and native archive pins change what the Rust build resolves.
    rust-toolchain.toml|.github/sherpa-archives.json)
      rust=true
      ;;

    # The i18n package is TypeScript consumed by the desktop build, not the
    # Python runtime. Keep it on the desktop lane.
    packages/i18n/*)
      desktop=true
      ;;

    # Python runtime, worker SDK, extension API, and Python tooling with its tests.
    core/*|integrations/*|packages/*|delta_extension_api/*|scripts/*)
      python=true
      ;;

    # Python dependency graph changes require runtime and advisory checks.
    pyproject.toml|uv.lock)
      python=true
      python_advisories=true
      ;;

    # cargo-deny policy only affects Rust advisory validation.
    deny.toml)
      rust_advisories=true
      ;;

    # Packaging and runtime release inputs are release-critical and receive full CI.
    packaging/*|runtime/*)
      full=true
      ;;

    # Desktop frontend.
    apps/desktop/*)
      desktop=true
      ;;

    # Web console: same npm / TypeScript lane as the desktop.
    apps/web/*)
      desktop=true
      ;;
  esac
done

# Full validation overrides selective detection.
if [ "$full" = true ]; then
  python=true
  desktop=true
  rust=true
  python_advisories=true
  rust_advisories=true
fi

echo "python=$python"
echo "desktop=$desktop"
echo "rust=$rust"
echo "python_advisories=$python_advisories"
echo "rust_advisories=$rust_advisories"
echo "full=$full"
