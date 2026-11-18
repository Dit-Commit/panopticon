"""macOS commands for T10 and T49: the auto-proxy (PAC) URL of each network service,
the CA, and the proxy / CA variables for command-line tools.

What `install` does on a Mac:
1. `networksetup -listallnetworkservices`: every enabled network service (Wi-Fi,
   Ethernet, Thunderbolt Bridge, ...). Each service has its own proxy settings.
2. For each one, `-getautoproxyurl` reads the current PAC URL and whether it is on,
   and that goes into osconf.json, then `-setautoproxyurl` sets ours (and turns it on).
3. `security add-trusted-cert` trusts the CA in the user's login keychain; its
   SHA-1 goes into osconf.json, so uninstall can delete exactly that certificate.
4. T49: `launchctl setenv NAME value` for each variable (apps started by launchd
   from then on see it), plus a marked block in `~/.zprofile` (new terminals:
   zsh is the default shell since macOS 10.15). The names go into osconf.json.
   `launchctl setenv` lasts until logout / reboot only (man launchctl: it sets the
   variable in launchd's own environment); after a reboot the block in
   ~/.zprofile still covers terminals, but apps started from the Dock no longer
   see the variables. Fairly sure (man page); not run.

How each flag was checked (Sun 15 Nov, on macOS 27, without running the tools;
AGENTS.md forbids running them):
- `-listallnetworkservices`, `-getautoproxyurl <service>`, `-setautoproxyurl
  <service> <url>`: `man networksetup`. The man page says "-setautoproxyurl:
  Set proxy auto-config to url for <networkservice> and enable it" and "An
  asterisk (*) denotes that a network service is disabled". Sure (man page).
- `-setautoproxystate <service> on|off`: NOT in the man page. Its usage string
  "Usage: networksetup -setautoproxystate <networkservice> <on off>" is in the
  binary (`strings /usr/sbin/networksetup`). Fairly sure; not run.
- The output format of -getautoproxyurl ("URL: <url or (null)>" / "Enabled:
  Yes|No") is from the architecture doc and the T10 card, not the man page,
  which only says it displays "(url, enabled) info". Unverified until Evgenii's run.
- `security add-trusted-cert [-r resultType] [-k keychain] certFile`: `man
  security`. "-r trustRoot" is the default result type; "When modifying per-user
  Trust Settings, user authentication is required via an authentication dialog".
  Sure (man page).
- `security delete-certificate [-Z hash] [-t] [keychain...]`: `man security`: "-Z
  hash: Specify certificate to delete by its SHA-256 (or SHA-1) hash" and "-t: Also
  delete user trust settings for this certificate". Sure (man page). `-t` is used
  (T63, B43): without it the user trust setting add-trusted-cert made stays behind.
  Whether the trust setting really goes: unverified until Evgenii's first run.
- Whether `networksetup -set...` asks for an admin password: unverified.
"""
import hashlib
import ssl
from collections.abc import Callable
from pathlib import Path
from typing import Any

from panopticon_agent.osconf import CommandFailed, Runner, remove_profile_block, write_profile_block

# The user's login keychain, where the CA is trusted (architecture doc, OS setup).
# The "-db" file name is the one macOS has used since 10.12. Sure.
LOGIN_KEYCHAIN = Path("Library/Keychains/login.keychain-db")

# zsh's login-shell profile, read by every new Terminal window (man zsh, STARTUP
# FILES: .zprofile for login shells; Terminal.app opens login shells). Sure.
ZPROFILE = ".zprofile"


def list_services(run: Runner) -> list[str]:
    """Enabled network services. Raises CommandFailed if networksetup fails."""
    code, out = run(["networksetup", "-listallnetworkservices"])
    if code != 0:
        raise CommandFailed(code)
    lines = [line.strip() for line in out.splitlines()]
    # Line 1 is the notice "An asterisk (*) denotes that a network service is
    # disabled." (man networksetup); a name starting with "*" is disabled.
    return [line for line in lines[1:] if line and not line.startswith("*")]


def read_autoproxy(run: Runner, service: str) -> tuple[str | None, bool]:
    """(PAC URL or None, enabled) for one service. Raises CommandFailed on failure."""
    code, out = run(["networksetup", "-getautoproxyurl", service])
    if code != 0:
        raise CommandFailed(code)
    url: str | None = None
    enabled = False
    for line in out.splitlines():
        key, _, value = line.partition(":")
        value = value.strip()
        if key.strip() == "URL":
            url = None if value in ("", "(null)") else value
        elif key.strip() == "Enabled":
            enabled = value == "Yes"
    return url, enabled


def cert_sha1(ca_cert: Path) -> str:
    """SHA-1 of the certificate (DER bytes), uppercase hex, as `security -Z` takes it.

    The file read here is the public certificate only (`*-ca-cert.pem`), never the key.
    A certificate's SHA-1 "fingerprint" is the SHA-1 of its DER bytes (what Keychain
    Access shows and what `-Z` matches). stdlib only: ssl turns PEM into DER.
    """
    der = ssl.PEM_cert_to_DER_cert(ca_cert.read_text(encoding="ascii"))
    return hashlib.sha1(der).hexdigest().upper()


# --- install ---


def set_proxy(run: Runner, state: dict[str, Any], pac_url: str,
              save: Callable[[], None]) -> list[str]:
    """Save each enabled service's current PAC setting into state, save(), then set ours."""
    try:
        services = list_services(run)
    except CommandFailed:
        return ["networksetup -listallnetworkservices failed"]

    problems: list[str] = []
    saved: dict[str, Any] = state.setdefault("services", {})
    for service in services:
        if service in saved:
            continue  # a second install: keep the first original (A58)
        try:
            url, enabled = read_autoproxy(run, service)
        except CommandFailed:
            # Without the original we could not put it back, so leave this one alone.
            problems.append(f"networksetup -getautoproxyurl failed for {service}")
            continue
        if url == pac_url:
            # Only install sets our URL, so the real original is lost (osconf.json was
            # deleted); "off" is the safe guess. Never save our own URL as an original.
            url, enabled = None, False
        saved[service] = {"url": url, "enabled": enabled}
    save()

    for service in services:
        if service not in saved:
            continue
        code, _ = run(["networksetup", "-setautoproxyurl", service, pac_url])
        if code != 0:
            problems.append(f"networksetup -setautoproxyurl failed for {service}")
    return problems


def trust_ca(run: Runner, state: dict[str, Any], ca_cert: Path, home: Path) -> list[str]:
    """Trust the CA in the login keychain (macOS asks for the password) and save its SHA-1."""
    try:
        sha1 = cert_sha1(ca_cert)
    except (OSError, ValueError):
        return ["could not read the CA certificate"]
    keychain = str(home / LOGIN_KEYCHAIN)
    code, _ = run(["security", "add-trusted-cert", "-r", "trustRoot", "-k", keychain, str(ca_cert)])
    if code != 0:
        return ["security add-trusted-cert failed for the CA"]
    # A list, so a CA that changed between two installs is still removed by uninstall.
    hashes: list[str] = state.setdefault("ca_sha1", [])
    if sha1 not in hashes:
        hashes.append(sha1)
    return []


# --- uninstall ---


def restore_proxy(run: Runner, state: dict[str, Any]) -> list[str]:
    """Put each saved service back; a service done is taken out of state."""
    problems: list[str] = []
    saved: dict[str, Any] = state.get("services", {})
    for service, original in list(saved.items()):
        url, enabled = original.get("url"), original.get("enabled", False)
        ok = True
        if url:
            # Put the old URL back; -setautoproxyurl also turns it on (man page).
            code, _ = run(["networksetup", "-setautoproxyurl", service, url])
            if code != 0:
                ok = False
                problems.append(f"networksetup -setautoproxyurl failed for {service}")
        if ok and not (url and enabled):
            # It was off, or had no URL. With no URL, ours stays in the field but is
            # off: networksetup has no documented way to clear the URL.
            code, _ = run(["networksetup", "-setautoproxystate", service, "off"])
            if code != 0:
                ok = False
                problems.append(f"networksetup -setautoproxystate failed for {service}")
        if ok:
            del saved[service]
    if not saved:
        state.pop("services", None)
    return problems


def untrust_ca(run: Runner, state: dict[str, Any], home: Path) -> list[str]:
    """Delete each trusted CA, and its user trust setting (-t), by its saved SHA-1."""
    problems: list[str] = []
    hashes: list[str] = state.get("ca_sha1", [])
    keychain = str(home / LOGIN_KEYCHAIN)
    for sha1 in list(hashes):
        code, _ = run(["security", "delete-certificate", "-Z", sha1, "-t", keychain])
        if code != 0:
            problems.append("security delete-certificate failed for the CA")
        else:
            hashes.remove(sha1)
    if not hashes:
        state.pop("ca_sha1", None)
    return problems


# --- command-line tools (T49) ---


def set_env(run: Runner, state: dict[str, Any], env: dict[str, str], home: Path,
            save: Callable[[], None]) -> list[str]:
    """Save the names in state, save(), then `launchctl setenv` each and write the block."""
    # Only the names are needed to undo; the values go in too so osconf.json shows
    # what was set. Our own values, never the user's.
    state["env"] = dict(env)
    save()
    problems: list[str] = []
    for name, value in env.items():
        code, _ = run(["launchctl", "setenv", name, value])
        if code != 0:
            problems.append(f"launchctl setenv failed for {name}")
    try:
        write_profile_block(home / ZPROFILE, env)
    except OSError:
        problems.append("could not write the block in ~/.zprofile")
    return problems


def unset_env(run: Runner, state: dict[str, Any], home: Path) -> list[str]:
    """`launchctl unsetenv` each saved name and take our block out of ~/.zprofile."""
    saved: dict[str, str] = state.get("env", {})
    if not saved:
        return []
    problems: list[str] = []
    for name in list(saved):
        code, _ = run(["launchctl", "unsetenv", name])
        if code != 0:
            problems.append(f"launchctl unsetenv failed for {name}")
    try:
        remove_profile_block(home / ZPROFILE)
    except OSError:
        problems.append("could not remove the block from ~/.zprofile")
    if not problems:
        del state["env"]
    return problems
