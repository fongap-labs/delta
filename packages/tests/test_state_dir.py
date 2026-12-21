"""The Python state-directory resolver must stay path-compatible with the Rust authority."""

from __future__ import annotations

import os
from pathlib import Path

from packages.credential_store import CredentialStore
from packages.state_dir import default_state_dir


def test_the_explicit_override_wins(monkeypatch, tmp_path):
    monkeypatch.setenv("DELTA_STATE_DIR", str(tmp_path))
    assert default_state_dir() == tmp_path


def test_windows_appdata_is_used_without_an_override(monkeypatch, tmp_path):
    monkeypatch.delenv("DELTA_STATE_DIR", raising=False)
    monkeypatch.setenv("APPDATA", str(tmp_path))
    result = default_state_dir()
    if os.name == "nt":
        assert result == tmp_path / "delta"
    else:
        # APPDATA is only consulted on Windows, like the Rust implementation.
        assert result == Path(os.environ.get("HOME", ".")) / ".config" / "delta"


def test_the_home_fallback_matches_the_rust_runtime(monkeypatch, tmp_path):
    monkeypatch.delenv("DELTA_STATE_DIR", raising=False)
    monkeypatch.delenv("APPDATA", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert default_state_dir() == tmp_path / ".config" / "delta"


def test_the_credential_store_uses_the_shared_resolver(monkeypatch, tmp_path):
    monkeypatch.setenv("DELTA_STATE_DIR", str(tmp_path))
    assert CredentialStore().path == tmp_path / "secrets.json"
