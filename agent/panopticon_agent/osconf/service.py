"""The agent as a per-user service (T52): `install --service` / `uninstall`.

Why: once T49 points command-line tools at the proxy, they cannot connect at all
while the agent is not running (unlike the PAC file, which browsers skip when the
PAC server is down). So the agent should start at login and restart if it stops.

- macOS: a launchd agent `~/Library/LaunchAgents/gr.panopticon.agent.plist` with
  `RunAtLoad` and `KeepAlive`, loaded with `launchctl bootstrap gui/<uid> <plist>`
  and stopped with `launchctl bootout gui/<uid>/<label>`. Source: `man launchctl`
  (bootstrap / bootout, "gui/<uid>" domain, service-target "<domain>/<label>") and
  `man launchd.plist` (Label, ProgramArguments, RunAtLoad, KeepAlive). Fairly sure
  (man pages); not run (AGENTS.md).
- Linux: a systemd user unit `~/.config/systemd/user/panopticon-agent.service` with
  `Restart=always`, started with `systemctl --user enable --now`. Source:
  systemd.unit(5) (user unit folder `~/.config/systemd/user/`), systemd.service(5)
  (`Restart=always`), systemctl(1) (`--user`, `enable --now`, `disable --now`).
  Unverified until run on Linux (A56).

Per user, not system-wide: no root needed, and the agent runs in the user's session,
where the tray and the user's own data folder are. The program is the same Python
that ran install (`sys.executable -m panopticon_agent`), with install's data folder.
The service file's path is saved in osconf.json, so uninstall removes exactly it.
"""
import os
import plistlib
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from panopticon_agent.osconf import Runner

# launchd label and plist name (T52 card). Reverse-DNS, as launchd.plist(5) suggests.
LABEL = "gr.panopticon.agent"
# systemd unit name. Ours (the card leaves it open).
UNIT_NAME = "panopticon-agent.service"


def agent_argv(data_dir: Path) -> list[str]:
    """The command the service runs: this Python, the agent, install's data folder."""
    # absolute(): launchd / systemd start the service in another working folder.
    return [sys.executable, "-m", "panopticon_agent", "--data-dir", str(data_dir.absolute())]


def _gui_domain() -> str:
    # The logged-in user's GUI domain (man launchctl: "gui/<uid>").
    return f"gui/{os.getuid()}"


def plist_path(home: Path) -> Path:
    return home / "Library" / "LaunchAgents" / f"{LABEL}.plist"


def unit_path(home: Path) -> Path:
    return home / ".config" / "systemd" / "user" / UNIT_NAME


def build_plist(argv: list[str]) -> bytes:
    """The launchd agent: start at login (RunAtLoad), restart whenever it exits (KeepAlive)."""
    return plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": argv,
        "RunAtLoad": True,
        "KeepAlive": True,
    })


def _exec_arg(arg: str) -> str:
    """One ExecStart word. systemd.service(5): words are split on spaces, double
    quotes keep one word together, and "%" starts a specifier, so it is doubled."""
    arg = arg.replace("%", "%%")
    if " " in arg or '"' in arg or "\\" in arg:
        arg = '"' + arg.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return arg


def build_unit(argv: list[str]) -> str:
    """The systemd user unit: restart always; WantedBy=default.target starts it at login."""
    return (
        "[Unit]\n"
        "Description=Panopticon desktop agent\n"
        "\n"
        "[Service]\n"
        f"ExecStart={' '.join(_exec_arg(a) for a in argv)}\n"
        "Restart=always\n"
        # Ours: wait a little between restarts, so a crash at start does not spin.
        "RestartSec=5\n"
        "\n"
        "[Install]\n"
        # default.target is the user manager's normal target (systemd.special(7)).
        "WantedBy=default.target\n"
    )


def install_service(run: Runner, state: dict[str, Any], system: str, home: Path,
                    data_dir: Path, save: Callable[[], None]) -> list[str]:
    """Write the service file, record it in state, save(), then load / start it."""
    argv = agent_argv(data_dir)
    path = plist_path(home) if system == "Darwin" else unit_path(home)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if system == "Darwin":
            path.write_bytes(build_plist(argv))
        else:
            path.write_text(build_unit(argv), encoding="utf-8")
    except OSError:
        return ["could not write the service file"]
    state["service"] = {"path": str(path)}
    save()  # on disk before the service starts, so uninstall can always find it

    if system == "Darwin":
        # A second install: unload the old one first (its exit code is not checked:
        # it fails when nothing is loaded), so bootstrap loads the new plist.
        run(["launchctl", "bootout", f"{_gui_domain()}/{LABEL}"])
        code, _ = run(["launchctl", "bootstrap", _gui_domain(), str(path)])
        if code != 0:
            return ["launchctl bootstrap failed for the agent service"]
        return []
    # systemd reads new unit files only after a reload (systemctl(1), daemon-reload).
    code, _ = run(["systemctl", "--user", "daemon-reload"])
    if code != 0:
        return ["systemctl --user daemon-reload failed"]
    code, _ = run(["systemctl", "--user", "enable", "--now", UNIT_NAME])
    if code != 0:
        return ["systemctl --user enable --now failed for the agent service"]
    return []


def uninstall_service(run: Runner, state: dict[str, Any], system: str) -> list[str]:
    """Stop the service and delete its file; taken out of state only when both worked."""
    saved = state.get("service")
    if not saved:
        return []
    path = Path(saved["path"])
    if system == "Darwin":
        code, _ = run(["launchctl", "bootout", f"{_gui_domain()}/{LABEL}"])
        if code != 0:
            return ["launchctl bootout failed for the agent service"]
    else:
        code, _ = run(["systemctl", "--user", "disable", "--now", UNIT_NAME])
        if code != 0:
            return ["systemctl --user disable --now failed for the agent service"]
    try:
        path.unlink(missing_ok=True)
    except OSError:
        return ["could not delete the service file"]
    del state["service"]
    return []
