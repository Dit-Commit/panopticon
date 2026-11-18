"""Shared pytest fixtures for the Panopticon desktop agent tests."""

import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

_KEYRING_COMMANDS = frozenset({"security", "secret-tool"})


@pytest.fixture(autouse=True)
def _disable_real_keyring(monkeypatch: pytest.MonkeyPatch) -> None:
    # A137: hide OS keyring commands by default so unmocked tests never touch the real keychain.
    real_which = shutil.which
    real_run = subprocess.run

    def _guarded_which(cmd: Any, *args: Any, **kwargs: Any) -> str | None:
        if cmd and Path(str(cmd)).name in _KEYRING_COMMANDS:
            return None
        return real_which(cmd, *args, **kwargs)

    def _guarded_run(*args: Any, **kwargs: Any) -> Any:
        cmd = args[0] if args else kwargs.get("args")
        if isinstance(cmd, (list, tuple)) and cmd:
            prog = Path(str(cmd[0])).name
        elif isinstance(cmd, str) and cmd.strip():
            prog = Path(cmd.strip().split()[0]).name
        else:
            prog = ""
        if prog in _KEYRING_COMMANDS:
            raise FileNotFoundError(f"{prog} is unavailable in tests without an explicit mock")
        return real_run(*args, **kwargs)

    monkeypatch.setattr(shutil, "which", _guarded_which)
    monkeypatch.setattr(subprocess, "run", _guarded_run)
