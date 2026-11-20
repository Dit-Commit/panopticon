"""T10: osconf install / uninstall on macOS and Linux GNOME.

The tests follow the T10 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A2, A53, A56-A60.

Every command goes to a fake runner that records argv lists and answers from a
script. No test runs networksetup, security, gsettings, certutil, or any command
that changes the machine, and no test reads ~/.mitmproxy/.
"""

import json
import logging
import os
import plistlib
import re
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from panopticon_agent.osconf.firefox import LINUX_MANUAL_STEP, LINUX_START_FIREFOX_ONCE, OUR_LINE
from panopticon_agent.osconf import NOT_FOUND, OSCONF_STATE, install, run_command, uninstall
from panopticon_agent.osconf.linux import CERTUTIL_MISSING, NSS_NICKNAME, read_gnome_proxy
from panopticon_agent.osconf.macos import cert_sha1, list_services, read_autoproxy

PAC_URL = "http://127.0.0.1:8898/proxy.pac"


def _make_ca_pem(path: Path) -> tuple[Path, str]:
    """Create a throwaway self-signed CA cert PEM and return (path, uppercase SHA-1)."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Panopticon Test CA")])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return path, cert.fingerprint(hashes.SHA1()).hex().upper()


class _FakeRunner:
    """Fake command runner that records argv lists and answers from a handler."""

    def __init__(self, handler=None) -> None:
        self.calls: list[list[str]] = []
        self._handler = handler or (lambda argv: (0, ""))

    def __call__(self, argv: list[str]) -> tuple[int, str]:
        self.calls.append(list(argv))
        return self._handler(argv)


def test_list_services_skips_notice_and_disabled() -> None:
    # T10 macOS: first line is a notice, lines starting with '*' are disabled services.
    runner = _FakeRunner(
        lambda argv: (
            0,
            "An asterisk (*) denotes that a network service is disabled.\n"
            "Wi-Fi\n"
            "*Bluetooth PAN\n"
            "Thunderbolt Bridge\n",
        )
    )

    services = list_services(runner)

    assert services == ["Wi-Fi", "Thunderbolt Bridge"]
    assert runner.calls == [["networksetup", "-listallnetworkservices"]]


def test_read_autoproxy_parses_url_and_state() -> None:
    # T10 macOS: parses URL and Enabled: Yes/No from networksetup -getautoproxyurl.
    answers = {
        "Wi-Fi": (0, "URL: http://x/p.pac\nEnabled: Yes\n"),
        "Ethernet": (0, "URL: (null)\nEnabled: No\n"),
    }
    runner = _FakeRunner(lambda argv: answers[argv[2]])

    assert read_autoproxy(runner, "Wi-Fi") == ("http://x/p.pac", True)
    assert read_autoproxy(runner, "Ethernet") == (None, False)


def test_install_sets_pac_on_every_enabled_service(tmp_path: Path) -> None:
    # A2 / T10: install sets the PAC URL on every enabled macOS network service.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n*Bluetooth PAN\nThunderbolt Bridge\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=tmp_path / "home",
        run=runner,
        system="Darwin",
    )

    assert problems == []
    assert ["networksetup", "-setautoproxyurl", "Wi-Fi", PAC_URL] in runner.calls
    assert ["networksetup", "-setautoproxyurl", "Thunderbolt Bridge", PAC_URL] in runner.calls


def test_install_saves_previous_settings(tmp_path: Path) -> None:
    # A58: osconf.json records each service's prior URL/state and the CA's SHA-1.
    ca_cert, sha1 = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\nEthernet\n")
        if argv == ["networksetup", "-getautoproxyurl", "Wi-Fi"]:
            return (0, "URL: http://corp/p.pac\nEnabled: Yes\n")
        if argv == ["networksetup", "-getautoproxyurl", "Ethernet"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=tmp_path / "home",
        run=_FakeRunner(handler),
        system="Darwin",
    )

    assert problems == []
    state_file = data_dir / OSCONF_STATE
    assert state_file.is_file()
    state_text = state_file.read_text()
    json.loads(state_text)
    assert "http://corp/p.pac" in state_text
    assert "Wi-Fi" in state_text
    assert "Ethernet" in state_text
    assert sha1 in state_text


def test_second_install_keeps_the_originals(tmp_path: Path) -> None:
    # A58: re-running install never overwrites the saved pre-Panopticon originals.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    first_run = True

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\nEthernet\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            if not first_run:
                return (0, f"URL: {PAC_URL}\nEnabled: Yes\n")
            if argv[2] == "Wi-Fi":
                return (0, "URL: http://corp/p.pac\nEnabled: Yes\n")
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    runner = _FakeRunner(handler)
    assert install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=tmp_path / "home", run=runner, system="Darwin") == []
    first_run = False
    assert install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=tmp_path / "home", run=runner, system="Darwin") == []

    state_text = (data_dir / OSCONF_STATE).read_text()
    assert "http://corp/p.pac" in state_text
    assert PAC_URL not in state_text


def test_install_trusts_the_ca(tmp_path: Path) -> None:
    # T10 macOS: trusts the CA in the user's login keychain.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Darwin",
    )

    assert problems == []
    expected_cmd = [
        "security",
        "add-trusted-cert",
        "-r",
        "trustRoot",
        "-k",
        str(home / "Library/Keychains/login.keychain-db"),
        str(ca_cert),
    ]
    assert runner.calls.count(expected_cmd) == 1


def test_install_creates_missing_ca(tmp_path: Path) -> None:
    # A60: if the CA file does not exist yet, install creates it via CertStore and trusts it.
    ca_cert = tmp_path / "mitmproxy" / "mitmproxy-ca-cert.pem"
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Darwin",
    )

    assert problems == []
    assert ca_cert.is_file()
    assert len(cert_sha1(ca_cert)) == 40
    assert any(c[:2] == ["security", "add-trusted-cert"] and c[-1] == str(ca_cert) for c in runner.calls)


def test_uninstall_restores_previous_settings(tmp_path: Path) -> None:
    # A58: uninstall restores each service's prior PAC URL or turns auto-proxy off.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\nEthernet\n")
        if argv == ["networksetup", "-getautoproxyurl", "Wi-Fi"]:
            return (0, "URL: http://corp/p.pac\nEnabled: Yes\n")
        if argv == ["networksetup", "-getautoproxyurl", "Ethernet"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=_FakeRunner(install_handler), system="Darwin") == []

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Darwin")

    assert problems == []
    assert ["networksetup", "-setautoproxyurl", "Wi-Fi", "http://corp/p.pac"] in uninstall_runner.calls
    assert ["networksetup", "-setautoproxystate", "Ethernet", "off"] in uninstall_runner.calls


def test_uninstall_removes_the_ca_by_hash(tmp_path: Path) -> None:
    # A58 / T10 macOS: uninstall deletes the CA by its saved SHA-1 and removes osconf.json.
    ca_cert, sha1 = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=_FakeRunner(install_handler), system="Darwin") == []

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Darwin")

    assert problems == []
    assert [
        "security",
        "delete-certificate",
        "-Z",
        sha1,
        "-t",
        str(home / "Library/Keychains/login.keychain-db"),
    ] in uninstall_runner.calls
    assert not (data_dir / OSCONF_STATE).exists()


def test_failed_command_is_reported_and_others_still_run(tmp_path: Path) -> None:
    # T10 failures: a failing command reports command + target without stdout, continues, and keeps osconf.json on uninstall failure.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\nEthernet\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        if argv == ["networksetup", "-setautoproxyurl", "Wi-Fi", PAC_URL]:
            return (1, "secret /Users/x")
        return (0, "")

    install_runner = _FakeRunner(install_handler)
    problems = install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=install_runner, system="Darwin")

    assert len(problems) == 1
    assert "Wi-Fi" in problems[0]
    assert "networksetup" in problems[0] or "setautoproxyurl" in problems[0]
    assert "secret" not in problems[0]
    assert "/Users/x" not in problems[0]
    assert ["networksetup", "-setautoproxyurl", "Ethernet", PAC_URL] in install_runner.calls
    assert any(c[:2] == ["security", "add-trusted-cert"] for c in install_runner.calls)

    # On a failed uninstall, osconf.json must be kept so the user can retry.
    def fail_uninstall(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-setautoproxystate"] and argv[2] == "Wi-Fi":
            return (1, "secret /Users/x")
        return (0, "")

    u_problems = uninstall(data_dir=data_dir, home=home, run=_FakeRunner(fail_uninstall), system="Darwin")
    assert len(u_problems) == 1
    assert (data_dir / OSCONF_STATE).exists()


def test_other_systems_do_nothing(tmp_path: Path) -> None:
    # A56, A141: unsupported OSes return an explanatory message without calling the runner.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    for system in ("FreeBSD",):
        runner = _FakeRunner()
        assert install(data_dir=tmp_path / "data", ca_cert=ca_cert, pac_url=PAC_URL, home=tmp_path / "home", run=runner, system=system) == [
            "only macOS, Linux (GNOME) and Windows are supported for now"
        ]
        assert runner.calls == []
        assert uninstall(data_dir=tmp_path / "data", home=tmp_path / "home", run=runner, system=system) == [
            "only macOS, Linux (GNOME) and Windows are supported for now"
        ]
        assert runner.calls == []


def test_read_gnome_proxy_strips_quotes() -> None:
    # T10 Linux: gsettings wraps string values in single quotes; '' becomes None.
    answers_auto = {
        ("gsettings", "get", "org.gnome.system.proxy", "mode"): (0, "'auto'\n"),
        ("gsettings", "get", "org.gnome.system.proxy", "autoconfig-url"): (0, "'http://x/p.pac'\n"),
    }
    assert read_gnome_proxy(_FakeRunner(lambda argv: answers_auto[tuple(argv)])) == ("auto", "http://x/p.pac")

    answers_none = {
        ("gsettings", "get", "org.gnome.system.proxy", "mode"): (0, "'none'\n"),
        ("gsettings", "get", "org.gnome.system.proxy", "autoconfig-url"): (0, "''\n"),
    }
    assert read_gnome_proxy(_FakeRunner(lambda argv: answers_none[tuple(argv)])) == ("none", None)


def test_linux_install_sets_gnome_auto_proxy(tmp_path: Path) -> None:
    # T10 Linux: sets autoconfig-url then mode auto, and saves prior GNOME settings.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    (home / ".pki/nssdb").mkdir(parents=True)

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv == ["gsettings", "get", "org.gnome.system.proxy", "mode"]:
            return (0, "'manual'\n")
        if argv == ["gsettings", "get", "org.gnome.system.proxy", "autoconfig-url"]:
            return (0, "''\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=runner, system="Linux")

    assert problems == []
    set_url = ["gsettings", "set", "org.gnome.system.proxy", "autoconfig-url", PAC_URL]
    set_mode = ["gsettings", "set", "org.gnome.system.proxy", "mode", "auto"]
    assert set_url in runner.calls
    assert set_mode in runner.calls
    assert runner.calls.index(set_url) < runner.calls.index(set_mode)

    state_text = (data_dir / OSCONF_STATE).read_text()
    json.loads(state_text)
    assert "manual" in state_text


def test_linux_install_creates_nss_store_and_trusts_ca(tmp_path: Path) -> None:
    # T10 Linux: creates ~/.pki/nssdb if missing, then adds the CA with nickname Panopticon.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    nss_db = f"sql:{home / '.pki/nssdb'}"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(data_dir=tmp_path / "data", ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=runner, system="Linux")

    assert problems == []
    init_cmd = ["certutil", "-d", nss_db, "-N", "--empty-password"]
    add_cmd = ["certutil", "-d", nss_db, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]
    assert init_cmd in runner.calls
    assert add_cmd in runner.calls
    assert runner.calls.index(init_cmd) < runner.calls.index(add_cmd)


def test_linux_uninstall_restores_gnome_and_removes_ca(tmp_path: Path) -> None:
    # A58 / T10 Linux: restores GNOME mode/url, deletes Panopticon from NSS, and deletes osconf.json.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    nss_db = f"sql:{home / '.pki/nssdb'}"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv == ["gsettings", "get", "org.gnome.system.proxy", "mode"]:
            return (0, "'manual'\n")
        if argv == ["gsettings", "get", "org.gnome.system.proxy", "autoconfig-url"]:
            return (0, "''\n")
        return (0, "")

    assert install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=_FakeRunner(install_handler), system="Linux") == []

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Linux")

    assert problems == []
    assert ["gsettings", "set", "org.gnome.system.proxy", "autoconfig-url", ""] in uninstall_runner.calls
    assert ["gsettings", "set", "org.gnome.system.proxy", "mode", "manual"] in uninstall_runner.calls
    assert ["certutil", "-d", nss_db, "-D", "-n", NSS_NICKNAME] in uninstall_runner.calls
    assert not (data_dir / OSCONF_STATE).exists()


def test_linux_missing_tools_are_reported(tmp_path: Path) -> None:
    # T10 Linux: exit 127 for certutil or gsettings reports the exact missing-tool message while the other half runs.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    (home / ".pki/nssdb").mkdir(parents=True)

    def missing_certutil(argv: list[str]) -> tuple[int, str]:
        if argv[0] == "certutil":
            return (127, "")
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    r1 = _FakeRunner(missing_certutil)
    p1 = install(data_dir=tmp_path / "d1", ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=r1, system="Linux")
    assert p1 == [CERTUTIL_MISSING]
    assert not any(c[:2] == ["gsettings", "set"] for c in r1.calls)

    def missing_gsettings(argv: list[str]) -> tuple[int, str]:
        if argv[0] == "gsettings":
            return (127, "")
        return (0, "")

    r2 = _FakeRunner(missing_gsettings)
    p2 = install(data_dir=tmp_path / "d2", ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=r2, system="Linux")
    assert p2 == ["GNOME settings not found (only GNOME is supported)"]
    assert any(c[0] == "certutil" and "-A" in c for c in r2.calls)


def test_run_command_missing_program_returns_127(monkeypatch: pytest.MonkeyPatch) -> None:
    # T10: FileNotFoundError from subprocess.run maps to (127, "") without raising.
    def fake_run(*args, **kwargs):
        raise FileNotFoundError("no such file")

    monkeypatch.setattr(subprocess, "run", fake_run)

    assert run_command(["no-such-program-xyz"]) == (127, "")


def test_run_command_uses_no_shell(monkeypatch: pytest.MonkeyPatch) -> None:
    # T10: run_command invokes subprocess.run with an argv list and without shell=True.
    recorded: list[tuple[tuple, dict]] = []

    def fake_run(*args, **kwargs):
        recorded.append((args, kwargs))
        return subprocess.CompletedProcess(args=args[0], returncode=0, stdout="ok\n", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)

    code, out = run_command(["echo", "hi"])

    assert (code, out) == (0, "ok\n")
    assert len(recorded) == 1
    args, kwargs = recorded[0]
    assert args[0] == ["echo", "hi"]
    assert kwargs.get("shell") is not True


# --- T39 ---


def test_nssdb_folder_without_cert9_runs_create(tmp_path: Path) -> None:
    # T39 / B40: an existing ~/.pki/nssdb folder without cert9.db still runs certutil -N before -A.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    (home / ".pki/nssdb").mkdir(parents=True)
    nss_db = f"sql:{home / '.pki/nssdb'}"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(data_dir=tmp_path / "data", ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=runner, system="Linux")

    assert problems == []
    init_cmd = ["certutil", "-d", nss_db, "-N", "--empty-password"]
    add_cmd = ["certutil", "-d", nss_db, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]
    assert init_cmd in runner.calls
    assert add_cmd in runner.calls
    assert runner.calls.index(init_cmd) < runner.calls.index(add_cmd)


def test_nssdb_with_cert9_skips_create(tmp_path: Path) -> None:
    # T39 / B40: when ~/.pki/nssdb/cert9.db exists, certutil -N is skipped and only -A runs.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    nss_dir = home / ".pki/nssdb"
    nss_dir.mkdir(parents=True)
    (nss_dir / "cert9.db").write_bytes(b"")
    nss_db = f"sql:{nss_dir}"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(data_dir=tmp_path / "data", ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=runner, system="Linux")

    assert problems == []
    init_cmd = ["certutil", "-d", nss_db, "-N", "--empty-password"]
    add_cmd = ["certutil", "-d", nss_db, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]
    assert init_cmd not in runner.calls
    assert add_cmd in runner.calls


def test_nssdb_create_fails_then_retried(tmp_path: Path) -> None:
    # T39 / B40: if certutil -N fails, install reports a problem without running -A, and the next install retries -N then -A.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    nss_db = f"sql:{home / '.pki/nssdb'}"
    init_cmd = ["certutil", "-d", nss_db, "-N", "--empty-password"]
    add_cmd = ["certutil", "-d", nss_db, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]

    def first_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        if argv[0] == "certutil" and "-N" in argv:
            return (1, "nss error")
        return (0, "")

    r1 = _FakeRunner(first_handler)
    p1 = install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=r1, system="Linux")

    assert len(p1) == 1
    assert "-N" in p1[0]
    assert init_cmd in r1.calls
    assert not any(c[0] == "certutil" and "-A" in c for c in r1.calls)

    def second_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, f"'{PAC_URL}'\n" if argv[-1] == "autoconfig-url" else "'auto'\n")
        return (0, "")

    r2 = _FakeRunner(second_handler)
    p2 = install(data_dir=data_dir, ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=r2, system="Linux")

    assert p2 == []
    assert init_cmd in r2.calls
    assert add_cmd in r2.calls
    assert r2.calls.index(init_cmd) < r2.calls.index(add_cmd)


def test_nssdb_certutil_missing(tmp_path: Path) -> None:
    # T39 / T67 fix round: certutil returning NOT_FOUND reports CERTUTIL_MISSING and stops without running -N or -A.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        if argv[0] == "certutil":
            return (NOT_FOUND, "")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(data_dir=tmp_path / "data", ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=runner, system="Linux")

    assert problems == [CERTUTIL_MISSING]
    assert not any(c[0] == "certutil" and "-N" in c for c in runner.calls)
    assert not any(c[0] == "certutil" and "-A" in c for c in runner.calls)


# --- T63 ---


def test_osconf_json_not_object_uninstall(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # T63 / B41: osconf.json holding non-object JSON ([]) logs a warning and uninstall does not crash.
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True)
    (data_dir / OSCONF_STATE).write_text("[]\n", encoding="utf-8")
    runner = _FakeRunner()

    with caplog.at_level(logging.WARNING):
        problems = uninstall(data_dir=data_dir, home=tmp_path / "home", run=runner, system="Darwin")

    assert len(problems) == 1
    assert runner.calls == []
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) >= 1
    assert any(OSCONF_STATE in r.getMessage() for r in warnings)


def test_uninstall_partial_failure_keeps_rest(tmp_path: Path) -> None:
    # T63 / B42: when one network service is gone on uninstall, the others are restored and only the failed service stays in osconf.json for retry.
    ca_cert, sha1 = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\nUSB Ethernet\n")
        if argv == ["networksetup", "-getautoproxyurl", "Wi-Fi"]:
            return (0, "URL: http://corp/p.pac\nEnabled: Yes\n")
        if argv == ["networksetup", "-getautoproxyurl", "USB Ethernet"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(install_handler),
            system="Darwin",
        )
        == []
    )

    def uninstall_handler(argv: list[str]) -> tuple[int, str]:
        if argv[0] == "networksetup" and len(argv) > 2 and argv[2] == "USB Ethernet":
            return (1, "")
        return (0, "")

    uninstall_runner = _FakeRunner(uninstall_handler)
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Darwin")

    assert len(problems) == 1
    assert "USB Ethernet" in problems[0]
    assert ["networksetup", "-setautoproxyurl", "Wi-Fi", "http://corp/p.pac"] in uninstall_runner.calls
    assert any(c[:2] == ["security", "delete-certificate"] for c in uninstall_runner.calls)

    state_file = data_dir / OSCONF_STATE
    assert state_file.is_file()
    state_text = state_file.read_text(encoding="utf-8")
    assert "USB Ethernet" in state_text
    assert "Wi-Fi" not in state_text
    assert sha1 not in state_text

    retry_runner = _FakeRunner()
    assert uninstall(data_dir=data_dir, home=home, run=retry_runner, system="Darwin") == []
    assert ["networksetup", "-setautoproxystate", "USB Ethernet", "off"] in retry_runner.calls
    assert not any(len(c) > 2 and c[2] == "Wi-Fi" for c in retry_runner.calls)
    assert not any(c[:2] == ["security", "delete-certificate"] for c in retry_runner.calls)
    assert not state_file.exists()


def test_macos_uninstall_removes_trust_setting(tmp_path: Path) -> None:
    # T63 / B43: macOS uninstall passes -t to security delete-certificate so user trust settings are deleted too.
    ca_cert, sha1 = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(install_handler),
            system="Darwin",
        )
        == []
    )

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Darwin")

    assert problems == []
    delete_calls = [c for c in uninstall_runner.calls if c[:2] == ["security", "delete-certificate"]]
    assert len(delete_calls) == 1
    cmd = delete_calls[0]
    assert "-t" in cmd
    assert "-Z" in cmd
    assert sha1 in cmd
    assert str(home / "Library/Keychains/login.keychain-db") in cmd


def test_cert9_folder_not_file(tmp_path: Path) -> None:
    # T63 / B70: when cert9.db is a directory rather than a file, Linux install still runs certutil -N before -A.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    nss_dir = home / ".pki/nssdb"
    (nss_dir / "cert9.db").mkdir(parents=True)
    nss_db = f"sql:{nss_dir}"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == []
    init_cmd = ["certutil", "-d", nss_db, "-N", "--empty-password"]
    add_cmd = ["certutil", "-d", nss_db, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]
    assert init_cmd in runner.calls
    assert add_cmd in runner.calls
    assert runner.calls.index(init_cmd) < runner.calls.index(add_cmd)


# --- T49 ---


PROXY_URL = "http://127.0.0.1:8899"
PROXY_ENV_VARS = ("HTTPS_PROXY", "HTTP_PROXY")
CA_ENV_VARS = ("NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "SSL_CERT_FILE", "CURL_CA_BUNDLE")
ALL_ENV_VARS = PROXY_ENV_VARS + CA_ENV_VARS


def test_install_sets_proxy_and_ca_variables(tmp_path: Path) -> None:
    # T49: install sets proxy/CA env vars (macOS launchctl + .zprofile, Linux environment.d + .profile), builds the bundle, and saves them in osconf.json.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")

    # macOS
    darwin_data = tmp_path / "darwin-data"
    darwin_home = tmp_path / "darwin-home"

    def darwin_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    darwin_runner = _FakeRunner(darwin_handler)
    assert (
        install(
            data_dir=darwin_data,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=darwin_home,
            run=darwin_runner,
            system="Darwin",
        )
        == []
    )

    launchctl_sets = {
        c[2]: c[3]
        for c in darwin_runner.calls
        if len(c) == 4 and c[:2] == ["launchctl", "setenv"]
    }
    for var in PROXY_ENV_VARS:
        assert launchctl_sets.get(var) == PROXY_URL
    darwin_bundle = Path(launchctl_sets["REQUESTS_CA_BUNDLE"])
    assert darwin_bundle.parent == darwin_data
    assert darwin_bundle.is_file()
    assert ca_cert.read_text(encoding="utf-8").strip() in darwin_bundle.read_text(encoding="utf-8")
    for var in CA_ENV_VARS:
        assert launchctl_sets.get(var) == str(darwin_bundle)

    zprofile_text = (darwin_home / ".zprofile").read_text(encoding="utf-8")
    for var in ALL_ENV_VARS:
        assert var in zprofile_text
        assert launchctl_sets[var] in zprofile_text

    darwin_state_text = (darwin_data / OSCONF_STATE).read_text(encoding="utf-8")
    assert isinstance(json.loads(darwin_state_text), dict)
    for var in ALL_ENV_VARS:
        assert var in darwin_state_text

    # Linux
    linux_data = tmp_path / "linux-data"
    linux_home = tmp_path / "linux-home"
    (linux_home / ".pki/nssdb").mkdir(parents=True)

    def linux_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    linux_runner = _FakeRunner(linux_handler)
    assert (
        install(
            data_dir=linux_data,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=linux_home,
            run=linux_runner,
            system="Linux",
        )
        == []
    )

    env_conf = linux_home / ".config" / "environment.d" / "panopticon.conf"
    assert env_conf.is_file()
    env_conf_lines = env_conf.read_text(encoding="utf-8").splitlines()
    env_conf_map: dict[str, str] = {}
    for line in env_conf_lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        k, _, v = stripped.partition("=")
        env_conf_map[k.strip()] = v.strip().strip("\"'")

    for var in PROXY_ENV_VARS:
        assert env_conf_map.get(var) == PROXY_URL
    linux_bundle = Path(env_conf_map["REQUESTS_CA_BUNDLE"])
    assert linux_bundle.parent == linux_data
    assert linux_bundle.is_file()
    assert ca_cert.read_text(encoding="utf-8").strip() in linux_bundle.read_text(encoding="utf-8")
    for var in CA_ENV_VARS:
        assert env_conf_map.get(var) == str(linux_bundle)

    profile_text = (linux_home / ".profile").read_text(encoding="utf-8")
    for var in ALL_ENV_VARS:
        assert var in profile_text
        assert env_conf_map[var] in profile_text

    linux_state_text = (linux_data / OSCONF_STATE).read_text(encoding="utf-8")
    assert isinstance(json.loads(linux_state_text), dict)
    for var in ALL_ENV_VARS:
        assert var in linux_state_text


def test_uninstall_removes_only_ours(tmp_path: Path) -> None:
    # T49: uninstall removes only Panopticon's marked block from profile files, plus environment.d / launchctl vars, keeping user lines intact.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    user_lines = "export PATH=\"$HOME/bin:$PATH\"\n# my custom setting\nalias ll='ls -la'\n"

    # macOS ~/.zprofile
    darwin_data = tmp_path / "darwin-data"
    darwin_home = tmp_path / "darwin-home"
    darwin_home.mkdir(parents=True)
    zprofile = darwin_home / ".zprofile"
    zprofile.write_text(user_lines, encoding="utf-8")

    def darwin_install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert (
        install(
            data_dir=darwin_data,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=darwin_home,
            run=_FakeRunner(darwin_install_handler),
            system="Darwin",
        )
        == []
    )
    assert "HTTPS_PROXY" in zprofile.read_text(encoding="utf-8")

    darwin_uninstall_runner = _FakeRunner()
    assert uninstall(data_dir=darwin_data, home=darwin_home, run=darwin_uninstall_runner, system="Darwin") == []
    zprofile_after = zprofile.read_text(encoding="utf-8")
    for line in user_lines.splitlines():
        assert line in zprofile_after
    for var in ALL_ENV_VARS:
        assert var not in zprofile_after
        assert ["launchctl", "unsetenv", var] in darwin_uninstall_runner.calls
    assert PROXY_URL not in zprofile_after

    # Linux ~/.profile + ~/.config/environment.d/panopticon.conf
    linux_data = tmp_path / "linux-data"
    linux_home = tmp_path / "linux-home"
    (linux_home / ".pki/nssdb").mkdir(parents=True)
    env_dir = linux_home / ".config" / "environment.d"
    env_dir.mkdir(parents=True)
    user_env = env_dir / "user.conf"
    user_env.write_text("EDITOR=vim\n", encoding="utf-8")
    profile = linux_home / ".profile"
    profile.write_text(user_lines, encoding="utf-8")

    def linux_install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    assert (
        install(
            data_dir=linux_data,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=linux_home,
            run=_FakeRunner(linux_install_handler),
            system="Linux",
        )
        == []
    )
    assert (env_dir / "panopticon.conf").is_file()
    assert "HTTPS_PROXY" in profile.read_text(encoding="utf-8")

    assert uninstall(data_dir=linux_data, home=linux_home, run=_FakeRunner(), system="Linux") == []
    profile_after = profile.read_text(encoding="utf-8")
    for line in user_lines.splitlines():
        assert line in profile_after
    for var in ALL_ENV_VARS:
        assert var not in profile_after
    assert PROXY_URL not in profile_after
    assert not (env_dir / "panopticon.conf").exists()
    assert user_env.read_text(encoding="utf-8") == "EDITOR=vim\n"


def test_bundle_has_system_roots_and_our_ca(tmp_path: Path) -> None:
    # T49: combined CA bundle written to data_dir contains the roots file followed by our CA certificate.
    from panopticon_agent.osconf.bundle import build_bundle

    roots = tmp_path / "roots.pem"
    roots_pem = "-----BEGIN CERTIFICATE-----\nMIIFakeRootCertificateData==\n-----END CERTIFICATE-----\n"
    roots.write_text(roots_pem, encoding="utf-8")
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    ca_pem = ca_cert.read_text(encoding="utf-8")
    data_dir = tmp_path / "data"

    bundle_path = build_bundle(data_dir=data_dir, ca_cert=ca_cert, roots=roots)

    assert bundle_path.parent == data_dir
    assert bundle_path.is_file()
    bundle_text = bundle_path.read_text(encoding="utf-8")
    assert roots_pem.strip() in bundle_text
    assert ca_pem.strip() in bundle_text
    assert bundle_text.index(roots_pem.strip()) < bundle_text.index(ca_pem.strip())


def test_install_twice_no_duplicate_lines(tmp_path: Path) -> None:
    # T49: running install twice leaves only one marked block in ~/.zprofile / ~/.profile and one entry per var in panopticon.conf.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")

    # macOS
    darwin_data = tmp_path / "darwin-data"
    darwin_home = tmp_path / "darwin-home"
    darwin_home.mkdir(parents=True)
    (darwin_home / ".zprofile").write_text("export PATH=\"$HOME/bin:$PATH\"\n", encoding="utf-8")

    def darwin_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert install(data_dir=darwin_data, ca_cert=ca_cert, pac_url=PAC_URL, home=darwin_home, run=_FakeRunner(darwin_handler), system="Darwin") == []
    assert install(data_dir=darwin_data, ca_cert=ca_cert, pac_url=PAC_URL, home=darwin_home, run=_FakeRunner(darwin_handler), system="Darwin") == []

    zprofile_text = (darwin_home / ".zprofile").read_text(encoding="utf-8")
    for var in ALL_ENV_VARS:
        assert zprofile_text.count(var) == 1

    # Linux
    linux_data = tmp_path / "linux-data"
    linux_home = tmp_path / "linux-home"
    (linux_home / ".pki/nssdb").mkdir(parents=True)
    (linux_home / ".profile").write_text("export PATH=\"$HOME/bin:$PATH\"\n", encoding="utf-8")

    def linux_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    assert install(data_dir=linux_data, ca_cert=ca_cert, pac_url=PAC_URL, home=linux_home, run=_FakeRunner(linux_handler), system="Linux") == []
    assert install(data_dir=linux_data, ca_cert=ca_cert, pac_url=PAC_URL, home=linux_home, run=_FakeRunner(linux_handler), system="Linux") == []

    profile_text = (linux_home / ".profile").read_text(encoding="utf-8")
    env_conf_text = (linux_home / ".config" / "environment.d" / "panopticon.conf").read_text(encoding="utf-8")
    for var in ALL_ENV_VARS:
        assert profile_text.count(var) == 1
        assert env_conf_text.count(var) == 1


def test_macos_service_plist(tmp_path: Path) -> None:
    # T52: install --service on macOS writes ~/Library/LaunchAgents/gr.panopticon.agent.plist with KeepAlive, RunAtLoad, program args, and calls launchctl bootstrap.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Darwin",
        service=True,
    )

    assert problems == []
    plist_path = home / "Library" / "LaunchAgents" / "gr.panopticon.agent.plist"
    assert plist_path.is_file()
    plist = plistlib.loads(plist_path.read_bytes())
    assert plist["Label"] == "gr.panopticon.agent"
    assert plist["KeepAlive"] is True
    assert plist["RunAtLoad"] is True
    assert plist["ProgramArguments"][:3] == [sys.executable, "-m", "panopticon_agent"]
    assert ["launchctl", "bootstrap", f"gui/{os.getuid()}", str(plist_path)] in runner.calls


def test_linux_service_unit(tmp_path: Path) -> None:
    # T52: install --service on Linux writes a systemd user unit with Restart=always and runs systemctl --user enable --now.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    (home / ".pki/nssdb").mkdir(parents=True)

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
        service=True,
    )

    assert problems == []
    unit_dir = home / ".config" / "systemd" / "user"
    unit_files = list(unit_dir.glob("*.service"))
    assert len(unit_files) == 1
    unit_path = unit_files[0]
    unit_text = unit_path.read_text(encoding="utf-8")
    assert "Restart=always" in unit_text
    assert sys.executable in unit_text
    assert "panopticon_agent" in unit_text
    assert any(
        c[:4] == ["systemctl", "--user", "enable", "--now"] and unit_path.name in c[-1]
        for c in runner.calls
    )


def test_uninstall_removes_service(tmp_path: Path) -> None:
    # T52: uninstall stops the installed service and removes its plist/unit file on both macOS and Linux.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")

    # macOS
    darwin_data = tmp_path / "darwin-data"
    darwin_home = tmp_path / "darwin-home"

    def darwin_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert install(data_dir=darwin_data, ca_cert=ca_cert, pac_url=PAC_URL, home=darwin_home, run=_FakeRunner(darwin_handler), system="Darwin", service=True) == []
    plist_path = darwin_home / "Library" / "LaunchAgents" / "gr.panopticon.agent.plist"
    assert plist_path.is_file()

    darwin_uninstall = _FakeRunner()
    assert uninstall(data_dir=darwin_data, home=darwin_home, run=darwin_uninstall, system="Darwin") == []
    assert not plist_path.exists()
    assert any(
        c[:2] == ["launchctl", "bootout"] and f"gui/{os.getuid()}" in c[2]
        for c in darwin_uninstall.calls
    )
    assert not (darwin_data / OSCONF_STATE).exists()

    # Linux
    linux_data = tmp_path / "linux-data"
    linux_home = tmp_path / "linux-home"
    (linux_home / ".pki/nssdb").mkdir(parents=True)

    def linux_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    assert install(data_dir=linux_data, ca_cert=ca_cert, pac_url=PAC_URL, home=linux_home, run=_FakeRunner(linux_handler), system="Linux", service=True) == []
    unit_files = list((linux_home / ".config" / "systemd" / "user").glob("*.service"))
    assert len(unit_files) == 1
    unit_path = unit_files[0]

    linux_uninstall = _FakeRunner()
    assert uninstall(data_dir=linux_data, home=linux_home, run=linux_uninstall, system="Linux") == []
    assert not unit_path.exists()
    assert any(
        c[:2] == ["systemctl", "--user"]
        and (c[2:4] == ["disable", "--now"] or "stop" in c[2:])
        and unit_path.name in c[-1]
        for c in linux_uninstall.calls
    )
    assert not (linux_data / OSCONF_STATE).exists()


# --- T49 fix round ---


NO_PROXY_VALUE = "localhost,127.0.0.1,::1"


def test_no_proxy_set_and_removed(tmp_path: Path) -> None:
    # T49 fix: install sets NO_PROXY=localhost,127.0.0.1,::1 and uninstall removes it on macOS and Linux.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")

    # macOS
    darwin_data = tmp_path / "darwin-data"
    darwin_home = tmp_path / "darwin-home"

    def darwin_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    darwin_runner = _FakeRunner(darwin_handler)
    assert install(data_dir=darwin_data, ca_cert=ca_cert, pac_url=PAC_URL, home=darwin_home, run=darwin_runner, system="Darwin") == []
    assert ["launchctl", "setenv", "NO_PROXY", NO_PROXY_VALUE] in darwin_runner.calls
    zprofile = darwin_home / ".zprofile"
    assert "NO_PROXY" in zprofile.read_text(encoding="utf-8")
    assert NO_PROXY_VALUE in zprofile.read_text(encoding="utf-8")
    assert json.loads((darwin_data / OSCONF_STATE).read_text(encoding="utf-8"))["env"]["NO_PROXY"] == NO_PROXY_VALUE

    darwin_uninstall = _FakeRunner()
    assert uninstall(data_dir=darwin_data, home=darwin_home, run=darwin_uninstall, system="Darwin") == []
    assert ["launchctl", "unsetenv", "NO_PROXY"] in darwin_uninstall.calls
    assert "NO_PROXY" not in zprofile.read_text(encoding="utf-8")
    assert not (darwin_data / OSCONF_STATE).exists()

    # Linux
    linux_data = tmp_path / "linux-data"
    linux_home = tmp_path / "linux-home"
    (linux_home / ".pki/nssdb").mkdir(parents=True)

    def linux_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    assert install(data_dir=linux_data, ca_cert=ca_cert, pac_url=PAC_URL, home=linux_home, run=_FakeRunner(linux_handler), system="Linux") == []
    env_conf = linux_home / ".config" / "environment.d" / "panopticon.conf"
    assert f"NO_PROXY={NO_PROXY_VALUE}" in env_conf.read_text(encoding="utf-8").splitlines()
    profile = linux_home / ".profile"
    assert "NO_PROXY" in profile.read_text(encoding="utf-8")
    assert NO_PROXY_VALUE in profile.read_text(encoding="utf-8")
    assert json.loads((linux_data / OSCONF_STATE).read_text(encoding="utf-8"))["env"]["NO_PROXY"] == NO_PROXY_VALUE

    assert uninstall(data_dir=linux_data, home=linux_home, run=_FakeRunner(), system="Linux") == []
    assert not env_conf.exists()
    assert "NO_PROXY" not in profile.read_text(encoding="utf-8")
    assert not (linux_data / OSCONF_STATE).exists()


def test_macos_service_logs_to_data_dir(tmp_path: Path) -> None:
    # T49 fix: macOS launchd plist sets StandardOutPath and StandardErrorPath inside data_dir.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(handler),
        system="Darwin",
        service=True,
    )

    assert problems == []
    plist_path = home / "Library" / "LaunchAgents" / "gr.panopticon.agent.plist"
    plist = plistlib.loads(plist_path.read_bytes())
    out_path = Path(plist["StandardOutPath"])
    err_path = Path(plist["StandardErrorPath"])
    assert out_path.is_relative_to(data_dir.absolute()) and out_path != data_dir.absolute()
    assert err_path.is_relative_to(data_dir.absolute()) and err_path != data_dir.absolute()


def test_uninstall_service_when_stop_fails(tmp_path: Path) -> None:
    # T49 fix: uninstall removes the service file and drops "service" from osconf.json even if bootout / disable --now fails.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")

    # macOS
    darwin_data = tmp_path / "darwin-data"
    darwin_home = tmp_path / "darwin-home"

    def darwin_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    assert install(data_dir=darwin_data, ca_cert=ca_cert, pac_url=PAC_URL, home=darwin_home, run=_FakeRunner(darwin_handler), system="Darwin", service=True) == []
    plist_path = darwin_home / "Library" / "LaunchAgents" / "gr.panopticon.agent.plist"
    assert plist_path.is_file()

    def darwin_fail_bootout(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["launchctl", "bootout"]:
            return (3, "")
        return (0, "")

    darwin_problems = uninstall(data_dir=darwin_data, home=darwin_home, run=_FakeRunner(darwin_fail_bootout), system="Darwin")
    assert darwin_problems
    assert not plist_path.exists()
    darwin_state = json.loads((darwin_data / OSCONF_STATE).read_text(encoding="utf-8"))
    assert "service" not in darwin_state
    retry_darwin = _FakeRunner()
    assert uninstall(data_dir=darwin_data, home=darwin_home, run=retry_darwin, system="Darwin") == []
    assert not any(c[:2] == ["launchctl", "bootout"] for c in retry_darwin.calls)

    # Linux
    linux_data = tmp_path / "linux-data"
    linux_home = tmp_path / "linux-home"
    (linux_home / ".pki/nssdb").mkdir(parents=True)

    def linux_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    assert install(data_dir=linux_data, ca_cert=ca_cert, pac_url=PAC_URL, home=linux_home, run=_FakeRunner(linux_handler), system="Linux", service=True) == []
    unit_files = list((linux_home / ".config" / "systemd" / "user").glob("*.service"))
    assert len(unit_files) == 1
    unit_path = unit_files[0]

    def linux_fail_disable(argv: list[str]) -> tuple[int, str]:
        if argv[:4] == ["systemctl", "--user", "disable", "--now"]:
            return (1, "")
        return (0, "")

    linux_problems = uninstall(data_dir=linux_data, home=linux_home, run=_FakeRunner(linux_fail_disable), system="Linux")
    assert linux_problems
    assert not unit_path.exists()
    linux_state = json.loads((linux_data / OSCONF_STATE).read_text(encoding="utf-8"))
    assert "service" not in linux_state
    retry_linux = _FakeRunner()
    assert uninstall(data_dir=linux_data, home=linux_home, run=retry_linux, system="Linux") == []
    assert not any(c[:2] == ["systemctl", "--user"] for c in retry_linux.calls)


def test_no_service_without_ca(tmp_path: Path) -> None:
    # T49 fix: install --service does not write or start the service when the CA is missing, and reports a problem line.
    missing_ca = tmp_path / "missing-ca.pem"

    # macOS
    darwin_data = tmp_path / "darwin-data"
    darwin_home = tmp_path / "darwin-home"

    def darwin_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["networksetup", "-listallnetworkservices"]:
            return (0, "An asterisk (*) denotes…\nWi-Fi\n")
        if argv[:2] == ["networksetup", "-getautoproxyurl"]:
            return (0, "URL: (null)\nEnabled: No\n")
        return (0, "")

    darwin_runner = _FakeRunner(darwin_handler)
    darwin_problems = install(
        data_dir=darwin_data,
        ca_cert=missing_ca,
        pac_url=PAC_URL,
        home=darwin_home,
        run=darwin_runner,
        system="Darwin",
        service=True,
    )
    assert darwin_problems
    assert not (darwin_home / "Library" / "LaunchAgents" / "gr.panopticon.agent.plist").exists()
    assert not any(c[:2] == ["launchctl", "bootstrap"] for c in darwin_runner.calls)
    assert "service" not in json.loads((darwin_data / OSCONF_STATE).read_text(encoding="utf-8"))

    # Linux
    linux_data = tmp_path / "linux-data"
    linux_home = tmp_path / "linux-home"
    (linux_home / ".pki/nssdb").mkdir(parents=True)

    def linux_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    linux_runner = _FakeRunner(linux_handler)
    linux_problems = install(
        data_dir=linux_data,
        ca_cert=missing_ca,
        pac_url=PAC_URL,
        home=linux_home,
        run=linux_runner,
        system="Linux",
        service=True,
    )
    assert linux_problems
    assert not list((linux_home / ".config" / "systemd" / "user").glob("*.service"))
    assert not any(c[:2] == ["systemctl", "--user"] for c in linux_runner.calls)
    assert "service" not in json.loads((linux_data / OSCONF_STATE).read_text(encoding="utf-8"))


def test_bundle_non_ascii_roots(tmp_path: Path) -> None:
    # T49 fix: build_bundle reads and writes UTF-8 so non-ASCII comments in roots succeed.
    from panopticon_agent.osconf.bundle import build_bundle

    roots = tmp_path / "roots.pem"
    roots_pem = "# Issuer: Crédit Mutuel — Αθήνα\n-----BEGIN CERTIFICATE-----\nMIIFakeRootCertificateData==\n-----END CERTIFICATE-----\n"
    roots.write_text(roots_pem, encoding="utf-8")
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"

    bundle_path = build_bundle(data_dir=data_dir, ca_cert=ca_cert, roots=roots)

    assert bundle_path.is_file()
    bundle_text = bundle_path.read_text(encoding="utf-8")
    assert roots_pem.strip() in bundle_text
    assert ca_cert.read_text(encoding="utf-8").strip() in bundle_text


# --- T51 ---


def _macos_install_handler(argv: list[str]) -> tuple[int, str]:
    if argv[:2] == ["networksetup", "-listallnetworkservices"]:
        return (0, "An asterisk (*) denotes…\nWi-Fi\n")
    if argv[:2] == ["networksetup", "-getautoproxyurl"]:
        return (0, "URL: (null)\nEnabled: No\n")
    return (0, "")


def _make_firefox_profile(home: Path, name: str) -> Path:
    profile = home / "Library" / "Application Support" / "Firefox" / "Profiles" / name
    profile.mkdir(parents=True)
    (profile / "prefs.js").write_text("// Mozilla User Preferences\n", encoding="utf-8")
    return profile


def _has_enterprise_roots_pref(text: str) -> bool:
    return any(
        re.match(
            r'^\s*user_pref\(\s*["\']security\.enterprise_roots\.enabled["\']\s*,\s*true\s*\)\s*;',
            line,
        )
        for line in text.splitlines()
    )


def test_firefox_profiles_get_enterprise_roots(tmp_path: Path) -> None:
    # T51: install writes security.enterprise_roots.enabled = true to user.js in every fake Firefox profile.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    p1 = _make_firefox_profile(home, "aaa.default-release")
    p2 = _make_firefox_profile(home, "bbb.work")

    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_macos_install_handler),
        system="Darwin",
    )

    assert problems == []
    for profile in (p1, p2):
        user_js = profile / "user.js"
        assert user_js.is_file()
        assert _has_enterprise_roots_pref(user_js.read_text(encoding="utf-8"))


def test_firefox_uninstall_removes_line(tmp_path: Path) -> None:
    # T51: uninstall removes only our enterprise-roots line from user.js and keeps existing user lines.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    profile = _make_firefox_profile(home, "aaa.default-release")
    user_js = profile / "user.js"
    user_lines = (
        "// user settings\n"
        'user_pref("browser.startup.homepage", "https://example.com");\n'
        'user_pref("toolkit.telemetry.enabled", false);\n'
    )
    user_js.write_text(user_lines, encoding="utf-8")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_macos_install_handler),
            system="Darwin",
        )
        == []
    )
    assert _has_enterprise_roots_pref(user_js.read_text(encoding="utf-8"))

    problems = uninstall(
        data_dir=data_dir,
        home=home,
        run=_FakeRunner(),
        system="Darwin",
    )

    assert problems == []
    after = user_js.read_text(encoding="utf-8")
    assert "security.enterprise_roots.enabled" not in after
    assert "// user settings" in after
    assert 'user_pref("browser.startup.homepage", "https://example.com");' in after
    assert 'user_pref("toolkit.telemetry.enabled", false);' in after


def test_firefox_absent_is_fine(tmp_path: Path) -> None:
    # T51: when there are no Firefox profiles, install and uninstall do nothing and report no problem.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    install_problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_macos_install_handler),
        system="Darwin",
    )
    assert install_problems == []
    assert not (home / "Library" / "Application Support" / "Firefox").exists()
    assert not (home / ".mozilla").exists()

    uninstall_problems = uninstall(
        data_dir=data_dir,
        home=home,
        run=_FakeRunner(),
        system="Darwin",
    )
    assert uninstall_problems == []
    assert not (home / "Library" / "Application Support" / "Firefox").exists()
    assert not (home / ".mozilla").exists()


# --- T51 fix round ---


def _linux_install_handler(argv: list[str]) -> tuple[int, str]:
    if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
        return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
    return (0, "")


def _write_profiles_ini(firefox_dir: Path, entries: list[tuple[bool, str]]) -> None:
    """Write a Firefox profiles.ini with (is_relative, path) entries."""
    lines = ["[General]", "StartWithLastProfile=1", ""]
    for i, (is_relative, rel_or_abs) in enumerate(entries):
        lines.extend(
            [
                f"[Profile{i}]",
                f"Name=profile{i}",
                f"IsRelative={1 if is_relative else 0}",
                f"Path={rel_or_abs}",
                "",
            ]
        )
    firefox_dir.mkdir(parents=True, exist_ok=True)
    (firefox_dir / "profiles.ini").write_text("\n".join(lines), encoding="utf-8")


def _make_macos_profiles_with_ini(home: Path, names: list[str]) -> list[Path]:
    """Create macOS Firefox profiles under Profiles/ and list them in profiles.ini."""
    profiles = [_make_firefox_profile(home, name) for name in names]
    firefox_dir = home / "Library" / "Application Support" / "Firefox"
    _write_profiles_ini(firefox_dir, [(True, f"Profiles/{name}") for name in names])
    return profiles


def test_firefox_linux_profiles_from_profiles_ini(tmp_path: Path) -> None:
    # T51 / T67 fix round: Linux profiles listed in ~/.mozilla/firefox/profiles.ini (relative and absolute) are found and get certutil -A, with no user.js written.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    firefox_dir = home / ".mozilla" / "firefox"
    p_rel = firefox_dir / "Profiles" / "aaa.default-release"
    p_abs = tmp_path / "custom-firefox-profile"
    for p in (p_rel, p_abs):
        p.mkdir(parents=True)
        (p / "prefs.js").write_text("// Mozilla User Preferences\n", encoding="utf-8")
        (p / "cert9.db").write_bytes(b"")
    _write_profiles_ini(
        firefox_dir,
        [(True, "Profiles/aaa.default-release"), (False, str(p_abs))],
    )

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == []
    for profile in (p_rel, p_abs):
        assert ["certutil", "-d", f"sql:{profile}", "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)] in runner.calls
        assert not (profile / "user.js").exists()


def test_firefox_linux_manual_step_problem(tmp_path: Path) -> None:
    # T51 / T67 fix round: Linux install with a Firefox profile missing cert9.db reports the "start Firefox once" line with no path or user name.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "alice_secret"
    firefox_dir = home / ".mozilla" / "firefox"
    profile = firefox_dir / "aaa.default-release"
    profile.mkdir(parents=True)
    (profile / "prefs.js").write_text("// Mozilla User Preferences\n", encoding="utf-8")
    _write_profiles_ini(firefox_dir, [(True, "aaa.default-release")])

    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_linux_install_handler),
        system="Linux",
    )

    assert problems == [LINUX_START_FIREFOX_ONCE]
    msg = problems[0].lower()
    assert "firefox" in msg
    assert "start" in msg
    assert "once" in msg
    assert "alice_secret" not in problems[0]
    assert str(tmp_path) not in problems[0]
    assert str(ca_cert) not in problems[0]
    assert "aaa.default-release" not in problems[0]
    assert ".mozilla" not in problems[0]


def test_firefox_commented_or_overridden_true_not_enabled(tmp_path: Path) -> None:
    # T51 fix round: true inside /* */, after //, or overridden later by false does not count as enabled.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    p_block, p_line, p_overridden = _make_macos_profiles_with_ini(
        home, ["aaa.block", "bbb.line", "ccc.overridden"]
    )
    (p_block / "user.js").write_text(
        '/*\nuser_pref("security.enterprise_roots.enabled", true);\n*/\n',
        encoding="utf-8",
    )
    (p_line / "user.js").write_text(
        '// user_pref("security.enterprise_roots.enabled", true);\n'
        'user_pref("browser.startup.homepage", "https://example.com"); // user_pref("security.enterprise_roots.enabled", true);\n',
        encoding="utf-8",
    )
    (p_overridden / "user.js").write_text(
        'user_pref("security.enterprise_roots.enabled", true);\n'
        'user_pref("security.enterprise_roots.enabled", false);\n',
        encoding="utf-8",
    )

    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_macos_install_handler),
        system="Darwin",
    )

    assert problems == []
    for profile in (p_block, p_line, p_overridden):
        lines = (profile / "user.js").read_text(encoding="utf-8").splitlines()
        assert lines[-1] == OUR_LINE


def test_firefox_reinstall_one_state_entry(tmp_path: Path) -> None:
    # T51 fix round: deleting our line and reinstalling keeps a single entry per user.js in osconf.json.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    (profile,) = _make_macos_profiles_with_ini(home, ["aaa.default-release"])
    user_js = profile / "user.js"

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_macos_install_handler),
            system="Darwin",
        )
        == []
    )
    user_js.write_text("", encoding="utf-8")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_macos_install_handler),
            system="Darwin",
        )
        == []
    )

    assert OUR_LINE in user_js.read_text(encoding="utf-8").splitlines()
    state = json.loads((data_dir / OSCONF_STATE).read_text(encoding="utf-8"))
    entries = state["firefox_user_js"]
    assert len(entries) == 1
    assert entries[0]["path"] == str(user_js)


def test_firefox_uninstall_deletes_created_file_only_if_ours(tmp_path: Path) -> None:
    # T51 fix round: uninstall deletes an install-created user.js only if no user prefs were added later.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    p_ours, p_edited = _make_macos_profiles_with_ini(home, ["aaa.ours", "bbb.edited"])

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_macos_install_handler),
            system="Darwin",
        )
        == []
    )
    edited_user_js = p_edited / "user.js"
    edited_user_js.write_text(
        edited_user_js.read_text(encoding="utf-8")
        + 'user_pref("browser.startup.homepage", "https://example.com");\n',
        encoding="utf-8",
    )

    problems = uninstall(
        data_dir=data_dir,
        home=home,
        run=_FakeRunner(),
        system="Darwin",
    )

    assert problems == []
    assert not (p_ours / "user.js").exists()
    assert edited_user_js.is_file()
    after = edited_user_js.read_text(encoding="utf-8")
    assert "security.enterprise_roots.enabled" not in after
    assert 'user_pref("browser.startup.homepage", "https://example.com");' in after


# --- T50 ---


_WIN_INET_KEY = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"
_WIN_INET_KEY_FULL = r"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings"


def _has_flag_value(cmd: list[str], flag: str, value: str) -> bool:
    return any(cmd[i] == flag and i + 1 < len(cmd) and cmd[i + 1] == value for i in range(len(cmd)))


def test_windows_install_sets_autoconfig_url(tmp_path: Path) -> None:
    # T50: Windows install saves the prior AutoConfigURL in osconf.json and sets ours via reg add.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["reg", "query"]:
            return (
                0,
                f"\n{_WIN_INET_KEY_FULL}\n"
                "    AutoConfigURL    REG_SZ    http://corp/p.pac\n",
            )
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=tmp_path / "home",
        run=runner,
        system="Windows",
    )

    assert problems == []
    reg_adds = [
        c
        for c in runner.calls
        if c[:2] == ["reg", "add"]
        and any(arg in (_WIN_INET_KEY, _WIN_INET_KEY_FULL) for arg in c)
        and _has_flag_value(c, "/v", "AutoConfigURL")
    ]
    assert len(reg_adds) == 1
    cmd = reg_adds[0]
    assert _has_flag_value(cmd, "/d", PAC_URL)
    assert "/f" in cmd

    state_file = data_dir / OSCONF_STATE
    assert state_file.is_file()
    state_text = state_file.read_text(encoding="utf-8")
    assert isinstance(json.loads(state_text), dict)
    assert "http://corp/p.pac" in state_text


def test_windows_install_trusts_ca_user_store(tmp_path: Path) -> None:
    # T50: Windows install trusts the CA in the current user's Root store via certutil -user -addstore Root.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["reg", "query"]:
            return (
                0,
                f"\n{_WIN_INET_KEY_FULL}\n"
                "    AutoConfigURL    REG_SZ    http://corp/p.pac\n",
            )
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=tmp_path / "home",
        run=runner,
        system="Windows",
    )

    assert problems == []
    certutil_calls = [c for c in runner.calls if c and c[0] == "certutil"]
    assert len(certutil_calls) == 1
    cmd = certutil_calls[0]
    assert "-user" in cmd
    assert "-addstore" in cmd
    assert "Root" in cmd
    assert cmd.index("-user") < cmd.index("-addstore") < cmd.index("Root")
    assert str(ca_cert) in cmd


def test_windows_uninstall_restores(tmp_path: Path) -> None:
    # T50: Windows uninstall restores the saved AutoConfigURL, removes the CA from the user Root store, and deletes osconf.json.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["reg", "query"]:
            return (
                0,
                f"\n{_WIN_INET_KEY_FULL}\n"
                "    AutoConfigURL    REG_SZ    http://corp/p.pac\n",
            )
        return (0, "")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(install_handler),
            system="Windows",
        )
        == []
    )

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Windows")

    assert problems == []
    assert any(
        c[:2] == ["reg", "add"]
        and any(arg in (_WIN_INET_KEY, _WIN_INET_KEY_FULL) for arg in c)
        and _has_flag_value(c, "/v", "AutoConfigURL")
        and _has_flag_value(c, "/d", "http://corp/p.pac")
        for c in uninstall_runner.calls
    )
    delstore_calls = [
        c
        for c in uninstall_runner.calls
        if c
        and c[0] == "certutil"
        and "-user" in c
        and "-delstore" in c
        and "Root" in c
        and c.index("-user") < c.index("-delstore") < c.index("Root")
        and len(c) > c.index("Root") + 1
        and bool(c[c.index("Root") + 1])
    ]
    assert len(delstore_calls) == 1
    assert not (data_dir / OSCONF_STATE).exists()


def test_windows_missing_command_reported(tmp_path: Path) -> None:
    # T50: when reg is not found (exit 127), install reports one problem line and leaves AutoConfigURL unchanged.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv and argv[0] == "reg":
            return (NOT_FOUND, "")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=tmp_path / "home",
        run=runner,
        system="Windows",
    )

    assert len(problems) == 1
    assert "reg" in problems[0].lower()
    assert not any(c[:2] == ["reg", "add"] for c in runner.calls)
    state_file = data_dir / OSCONF_STATE
    if state_file.exists():
        state_text = state_file.read_text(encoding="utf-8")
        assert "AutoConfigURL" not in state_text
        assert PAC_URL not in state_text


# --- T50 fix round ---


_WIN_ENV_KEY = r"HKCU\Environment"
_WIN_ENV_KEY_FULL = r"HKEY_CURRENT_USER\Environment"
_WIN_CLI_ENV_VARS = (*ALL_ENV_VARS, "NO_PROXY")


def test_windows_install_sets_cli_env_with_setx(tmp_path: Path) -> None:
    # T50 fix: Windows install runs setx for T49's seven variables (incl. NO_PROXY) with the CA bundle and saves them in osconf.json.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["reg", "query"]:
            return (0, f"\n{_WIN_INET_KEY_FULL}\n    AutoConfigURL    REG_SZ    http://corp/p.pac\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=tmp_path / "home",
        run=runner,
        system="Windows",
    )

    assert problems == []
    setx_vars = {
        c[1]: c[2]
        for c in runner.calls
        if len(c) == 3 and c[0] == "setx"
    }
    assert set(setx_vars) >= set(_WIN_CLI_ENV_VARS)
    for var in PROXY_ENV_VARS:
        assert setx_vars[var] == PROXY_URL
    assert setx_vars["NO_PROXY"] == NO_PROXY_VALUE
    bundle = Path(setx_vars["REQUESTS_CA_BUNDLE"])
    assert bundle.parent == data_dir
    assert bundle.is_file()
    assert ca_cert.read_text(encoding="utf-8").strip() in bundle.read_text(encoding="utf-8")
    for var in CA_ENV_VARS:
        assert setx_vars[var] == str(bundle)

    state_text = (data_dir / OSCONF_STATE).read_text(encoding="utf-8")
    assert isinstance(json.loads(state_text), dict)
    for var in _WIN_CLI_ENV_VARS:
        assert var in state_text
        assert setx_vars[var] in state_text


def test_windows_uninstall_removes_cli_env(tmp_path: Path) -> None:
    # T50 fix: Windows uninstall deletes each saved CLI env variable via reg delete HKCU\Environment /v <name> /f.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["reg", "query"]:
            return (0, f"\n{_WIN_INET_KEY_FULL}\n    AutoConfigURL    REG_SZ    http://corp/p.pac\n")
        return (0, "")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(install_handler),
            system="Windows",
        )
        == []
    )

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Windows")

    assert problems == []
    for var in _WIN_CLI_ENV_VARS:
        assert any(
            c[:2] == ["reg", "delete"]
            and any(arg in (_WIN_ENV_KEY, _WIN_ENV_KEY_FULL) for arg in c)
            and _has_flag_value(c, "/v", var)
            and "/f" in c
            for c in uninstall_runner.calls
        ), f"missing reg delete for {var}"
    assert not (data_dir / OSCONF_STATE).exists()


def test_windows_absent_autoconfig_deleted_on_uninstall(tmp_path: Path) -> None:
    # T50 fix: when AutoConfigURL did not exist before install, uninstall deletes it instead of setting it to empty.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def install_handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["reg", "query"]:
            return (1, "")
        return (0, "")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(install_handler),
            system="Windows",
        )
        == []
    )

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Windows")

    assert problems == []
    assert any(
        c[:2] == ["reg", "delete"]
        and any(arg in (_WIN_INET_KEY, _WIN_INET_KEY_FULL) for arg in c)
        and _has_flag_value(c, "/v", "AutoConfigURL")
        and "/f" in c
        for c in uninstall_runner.calls
    )
    assert not any(
        c[:2] == ["reg", "add"]
        and any(arg in (_WIN_INET_KEY, _WIN_INET_KEY_FULL) for arg in c)
        and _has_flag_value(c, "/v", "AutoConfigURL")
        for c in uninstall_runner.calls
    )
    assert not (data_dir / OSCONF_STATE).exists()


def test_windows_refresh_is_injected(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T50 fix: install and uninstall call the injected refresh function after each AutoConfigURL change without touching ctypes.windll.
    import ctypes

    class _NoWindll:
        def __getattr__(self, name: str) -> object:
            raise AssertionError(f"ctypes.windll.{name} must not be touched")

    monkeypatch.setattr(ctypes, "windll", _NoWindll(), raising=False)

    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    events: list[tuple[str, list[str] | None]] = []

    def fake_refresh() -> None:
        events.append(("refresh", None))

    def install_handler(argv: list[str]) -> tuple[int, str]:
        events.append(("cmd", list(argv)))
        if argv[:2] == ["reg", "query"]:
            return (0, f"\n{_WIN_INET_KEY_FULL}\n    AutoConfigURL    REG_SZ    http://corp/p.pac\n")
        return (0, "")

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(install_handler),
            system="Windows",
            refresh=fake_refresh,
        )
        == []
    )
    reg_add_indices = [
        i
        for i, (kind, argv) in enumerate(events)
        if kind == "cmd"
        and argv is not None
        and argv[:2] == ["reg", "add"]
        and _has_flag_value(argv, "/v", "AutoConfigURL")
    ]
    install_refresh_indices = [i for i, (kind, _) in enumerate(events) if kind == "refresh"]
    assert len(reg_add_indices) == 1
    assert len(install_refresh_indices) >= 1
    assert install_refresh_indices[0] > reg_add_indices[0]

    events.clear()

    def uninstall_handler(argv: list[str]) -> tuple[int, str]:
        events.append(("cmd", list(argv)))
        return (0, "")

    assert (
        uninstall(
            data_dir=data_dir,
            home=home,
            run=_FakeRunner(uninstall_handler),
            system="Windows",
            refresh=fake_refresh,
        )
        == []
    )
    reg_restore_indices = [
        i
        for i, (kind, argv) in enumerate(events)
        if kind == "cmd"
        and argv is not None
        and argv[:2] in (["reg", "add"], ["reg", "delete"])
        and _has_flag_value(argv, "/v", "AutoConfigURL")
    ]
    uninstall_refresh_indices = [i for i, (kind, _) in enumerate(events) if kind == "refresh"]
    assert len(reg_restore_indices) == 1
    assert len(uninstall_refresh_indices) >= 1
    assert uninstall_refresh_indices[0] > reg_restore_indices[0]


def test_windows_service_not_supported(tmp_path: Path) -> None:
    # T50 fix (A142): install --service on Windows skips systemctl/launchctl/unit files, reports one problem line, and installs everything else.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:2] == ["reg", "query"]:
            return (0, f"\n{_WIN_INET_KEY_FULL}\n    AutoConfigURL    REG_SZ    http://corp/p.pac\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Windows",
        service=True,
    )

    assert len(problems) == 1
    msg = problems[0].lower()
    assert "service" in msg
    assert "windows" in msg
    assert not any(c and c[0] in ("systemctl", "launchctl") for c in runner.calls)
    assert not (home / ".config" / "systemd").exists()
    assert not (home / "Library" / "LaunchAgents").exists()

    assert any(
        c[:2] == ["reg", "add"]
        and any(arg in (_WIN_INET_KEY, _WIN_INET_KEY_FULL) for arg in c)
        and _has_flag_value(c, "/v", "AutoConfigURL")
        and _has_flag_value(c, "/d", PAC_URL)
        for c in runner.calls
    )
    assert any(
        c and c[0] == "certutil" and "-user" in c and "-addstore" in c and "Root" in c
        for c in runner.calls
    )
    setx_vars = {c[1] for c in runner.calls if len(c) == 3 and c[0] == "setx"}
    assert set(setx_vars) >= set(_WIN_CLI_ENV_VARS)
    state = json.loads((data_dir / OSCONF_STATE).read_text(encoding="utf-8"))
    assert "service" not in state


# --- T67 ---


def test_linux_install_without_certutil_changes_nothing(tmp_path: Path) -> None:
    # T67: when certutil is missing (NOT_FOUND), Linux install returns [CERTUTIL_MISSING] without running gsettings set or writing osconf.json.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv and argv[0] == "certutil":
            return (NOT_FOUND, "")
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == [CERTUTIL_MISSING]
    assert not any(c[:2] == ["gsettings", "set"] for c in runner.calls)
    assert not (data_dir / OSCONF_STATE).exists()
    assert not (home / ".config" / "environment.d" / "panopticon.conf").exists()
    assert not (home / ".profile").exists()


def test_certutil_missing_message_names_the_package() -> None:
    # T67: CERTUTIL_MISSING tells Ubuntu/Debian users the exact apt install command and package name.
    assert "libnss3-tools" in CERTUTIL_MISSING
    assert "apt install" in CERTUTIL_MISSING


def test_linux_firefox_snap_profile_gets_the_ca(tmp_path: Path) -> None:
    # T67: Linux install adds the CA via certutil -A to a Firefox snap profile under ~/snap/firefox/common/.mozilla/firefox and records it in state.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    snap_fx = home / "snap" / "firefox" / "common" / ".mozilla" / "firefox"
    profile = snap_fx / "snap.default"
    profile.mkdir(parents=True)
    (profile / "cert9.db").write_bytes(b"")
    _write_profiles_ini(snap_fx, [(True, "snap.default")])

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == []
    expected_cmd = ["certutil", "-d", f"sql:{profile}", "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]
    assert runner.calls.count(expected_cmd) == 1
    state_text = (data_dir / OSCONF_STATE).read_text(encoding="utf-8")
    assert isinstance(json.loads(state_text), dict)
    assert str(profile) in state_text


def test_linux_firefox_classic_and_flatpak_profiles_get_the_ca(tmp_path: Path) -> None:
    # T67: Linux install runs certutil -A once each for classic (~/.mozilla/firefox) and Flatpak (~/.var/app/org.mozilla.firefox/.mozilla/firefox) profiles.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    classic_fx = home / ".mozilla" / "firefox"
    flatpak_fx = home / ".var" / "app" / "org.mozilla.firefox" / ".mozilla" / "firefox"
    p_classic = classic_fx / "classic.default"
    p_flatpak = flatpak_fx / "flatpak.default"
    for fx_dir, prof, name in (
        (classic_fx, p_classic, "classic.default"),
        (flatpak_fx, p_flatpak, "flatpak.default"),
    ):
        prof.mkdir(parents=True)
        (prof / "cert9.db").write_bytes(b"")
        _write_profiles_ini(fx_dir, [(True, name)])

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == []
    for profile in (p_classic, p_flatpak):
        expected_cmd = ["certutil", "-d", f"sql:{profile}", "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]
        assert runner.calls.count(expected_cmd) == 1


def test_linux_firefox_profile_without_db_is_skipped(tmp_path: Path) -> None:
    # T67: a Firefox snap profile with prefs.js but no cert9.db is skipped without calling certutil and reports one problem line asking to start Firefox once.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    profile = home / "snap" / "firefox" / "common" / ".mozilla" / "firefox" / "unstarted.default"
    profile.mkdir(parents=True)
    (profile / "prefs.js").write_text("// Mozilla User Preferences\n", encoding="utf-8")

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert not any(c[0] == "certutil" and f"sql:{profile}" in c for c in runner.calls)
    assert len(problems) == 1
    msg = problems[0].lower()
    assert "firefox" in msg
    assert "start" in msg
    assert "once" in msg
    assert "unstarted.default" not in problems[0]


def test_linux_firefox_all_done_no_manual_step(tmp_path: Path) -> None:
    # T67: when every Linux Firefox profile receives the CA, the A140 manual-step problem line is not returned.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    classic_fx = home / ".mozilla" / "firefox"
    snap_fx = home / "snap" / "firefox" / "common" / ".mozilla" / "firefox"
    for fx_dir, name in ((classic_fx, "classic.default"), (snap_fx, "snap.default")):
        profile = fx_dir / name
        profile.mkdir(parents=True)
        (profile / "cert9.db").write_bytes(b"")
        _write_profiles_ini(fx_dir, [(True, name)])

    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_linux_install_handler),
        system="Linux",
    )

    assert LINUX_MANUAL_STEP not in problems
    assert problems == []


def test_linux_firefox_certutil_fails_manual_step(tmp_path: Path) -> None:
    # T67: when certutil -A fails on a Linux Firefox profile, the manual-step line is returned and that profile is not recorded in state.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    classic_fx = home / ".mozilla" / "firefox"
    p_ok = classic_fx / "ok.default"
    p_fail = classic_fx / "fail.default"
    for p in (p_ok, p_fail):
        p.mkdir(parents=True)
        (p / "cert9.db").write_bytes(b"")
    _write_profiles_ini(classic_fx, [(True, "ok.default"), (True, "fail.default")])

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[0] == "certutil" and "-A" in argv and f"sql:{p_fail}" in argv:
            return (1, "nss error")
        return _linux_install_handler(argv)

    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(handler),
        system="Linux",
    )

    assert LINUX_MANUAL_STEP in problems
    state_text = (data_dir / OSCONF_STATE).read_text(encoding="utf-8")
    assert str(p_fail) not in state_text
    assert str(p_ok) in state_text


def test_linux_no_user_js_written(tmp_path: Path) -> None:
    # T67: on Linux, install neither creates user.js nor modifies an existing user.js in a classic Firefox profile.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    classic_fx = home / ".mozilla" / "firefox"
    p_new = classic_fx / "clean.default"
    p_existing = classic_fx / "custom.default"
    for p in (p_new, p_existing):
        p.mkdir(parents=True)
        (p / "prefs.js").write_text("// Mozilla User Preferences\n", encoding="utf-8")
        (p / "cert9.db").write_bytes(b"")
    existing_text = '// keep user prefs\nuser_pref("browser.startup.homepage", "https://example.com");\n'
    (p_existing / "user.js").write_text(existing_text, encoding="utf-8")
    _write_profiles_ini(classic_fx, [(True, "clean.default"), (True, "custom.default")])

    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_linux_install_handler),
        system="Linux",
    )

    assert problems == []
    assert not (p_new / "user.js").exists()
    assert (p_existing / "user.js").read_text(encoding="utf-8") == existing_text


def test_macos_still_writes_user_js(tmp_path: Path) -> None:
    # T67: macOS install still writes OUR_LINE to user.js in Firefox profiles (T51 behaviour unchanged).
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    (profile,) = _make_macos_profiles_with_ini(home, ["aaa.default-release"])

    runner = _FakeRunner(_macos_install_handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Darwin",
    )

    assert problems == []
    assert OUR_LINE in (profile / "user.js").read_text(encoding="utf-8").splitlines()
    assert not any(c[0] == "certutil" for c in runner.calls)


def test_linux_uninstall_removes_ca_from_recorded_profiles(tmp_path: Path) -> None:
    # T67: Linux uninstall runs certutil -D -n Panopticon for exactly the Firefox profiles recorded in state and clears them from state.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    (home / ".pki" / "nssdb").mkdir(parents=True)
    (home / ".pki" / "nssdb" / "cert9.db").write_bytes(b"")
    snap_fx = home / "snap" / "firefox" / "common" / ".mozilla" / "firefox"
    classic_fx = home / ".mozilla" / "firefox"
    p1 = snap_fx / "snap.default"
    p2 = classic_fx / "classic.default"
    for fx_dir, prof, name in ((snap_fx, p1, "snap.default"), (classic_fx, p2, "classic.default")):
        prof.mkdir(parents=True)
        (prof / "cert9.db").write_bytes(b"")
        _write_profiles_ini(fx_dir, [(True, name)])

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_linux_install_handler),
            system="Linux",
        )
        == []
    )

    # A profile created after install must not be touched by uninstall.
    flatpak_fx = home / ".var" / "app" / "org.mozilla.firefox" / ".mozilla" / "firefox"
    p3 = flatpak_fx / "later.default"
    p3.mkdir(parents=True)
    (p3 / "cert9.db").write_bytes(b"")
    _write_profiles_ini(flatpak_fx, [(True, "later.default")])

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Linux")

    assert problems == []
    assert ["certutil", "-d", f"sql:{p1}", "-D", "-n", NSS_NICKNAME] in uninstall_runner.calls
    assert ["certutil", "-d", f"sql:{p2}", "-D", "-n", NSS_NICKNAME] in uninstall_runner.calls
    assert not any(f"sql:{p3}" in c for c in uninstall_runner.calls)
    assert not (data_dir / OSCONF_STATE).exists()


def test_linux_uninstall_keeps_entry_when_delete_fails(tmp_path: Path) -> None:
    # T67: when certutil -D fails for one Firefox profile, uninstall reports a problem and keeps only that profile in state for retry.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    (home / ".pki" / "nssdb").mkdir(parents=True)
    (home / ".pki" / "nssdb" / "cert9.db").write_bytes(b"")
    classic_fx = home / ".mozilla" / "firefox"
    p1 = classic_fx / "aaa.default"
    p2 = classic_fx / "bbb.default"
    for p in (p1, p2):
        p.mkdir(parents=True)
        (p / "cert9.db").write_bytes(b"")
    _write_profiles_ini(classic_fx, [(True, "aaa.default"), (True, "bbb.default")])

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_linux_install_handler),
            system="Linux",
        )
        == []
    )

    def fail_one(argv: list[str]) -> tuple[int, str]:
        if argv[0] == "certutil" and "-D" in argv and f"sql:{p2}" in argv:
            return (1, "nss error")
        return (0, "")

    problems = uninstall(data_dir=data_dir, home=home, run=_FakeRunner(fail_one), system="Linux")

    assert len(problems) == 1
    state_file = data_dir / OSCONF_STATE
    assert state_file.is_file()
    state_text = state_file.read_text(encoding="utf-8")
    assert str(p2) in state_text
    assert str(p1) not in state_text

    retry_runner = _FakeRunner()
    assert uninstall(data_dir=data_dir, home=home, run=retry_runner, system="Linux") == []
    assert ["certutil", "-d", f"sql:{p2}", "-D", "-n", NSS_NICKNAME] in retry_runner.calls
    assert not any(f"sql:{p1}" in c for c in retry_runner.calls)
    assert not state_file.exists()


def test_linux_chromium_snap_store_gets_the_ca(tmp_path: Path) -> None:
    # T67: when ~/snap/chromium exists, Linux install initialises ~/snap/chromium/current/.pki/nssdb with -N and adds the CA with -A.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    (home / "snap" / "chromium" / "current").mkdir(parents=True)
    snap_db = f"sql:{home / 'snap' / 'chromium' / 'current' / '.pki' / 'nssdb'}"

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == []
    init_cmd = ["certutil", "-d", snap_db, "-N", "--empty-password"]
    add_cmd = ["certutil", "-d", snap_db, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)]
    assert init_cmd in runner.calls
    assert add_cmd in runner.calls
    assert runner.calls.index(init_cmd) < runner.calls.index(add_cmd)

    uninstall_runner = _FakeRunner()
    assert uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Linux") == []
    assert ["certutil", "-d", snap_db, "-D", "-n", NSS_NICKNAME] in uninstall_runner.calls
    assert not (data_dir / OSCONF_STATE).exists()


def test_linux_no_chromium_snap_no_call(tmp_path: Path) -> None:
    # T67: when ~/snap/chromium does not exist, Linux install makes no certutil call for the Chromium snap store.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == []
    snap_db = f"sql:{home / 'snap' / 'chromium' / 'current' / '.pki' / 'nssdb'}"
    db_args = [c[c.index("-d") + 1] for c in runner.calls if c and c[0] == "certutil" and "-d" in c]
    assert snap_db not in db_args
    assert set(db_args) == {f"sql:{home / '.pki' / 'nssdb'}"}
    assert not (home / "snap" / "chromium").exists()


def test_linux_second_install_records_each_profile_once(tmp_path: Path) -> None:
    # T67: running Linux install twice records each Firefox profile once in osconf.json.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    snap_fx = home / "snap" / "firefox" / "common" / ".mozilla" / "firefox"
    classic_fx = home / ".mozilla" / "firefox"
    p_snap = snap_fx / "snap.default"
    p_classic = classic_fx / "classic.default"
    for fx_dir, prof, name in ((snap_fx, p_snap, "snap.default"), (classic_fx, p_classic, "classic.default")):
        prof.mkdir(parents=True)
        (prof / "cert9.db").write_bytes(b"")
        _write_profiles_ini(fx_dir, [(True, name)])

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_linux_install_handler),
            system="Linux",
        )
        == []
    )
    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_linux_install_handler),
            system="Linux",
        )
        == []
    )

    state_text = (data_dir / OSCONF_STATE).read_text(encoding="utf-8")
    assert isinstance(json.loads(state_text), dict)
    assert state_text.count(str(p_snap)) == 1
    assert state_text.count(str(p_classic)) == 1


# --- T67 fix round ---


def test_linux_uninstall_forgets_deleted_firefox_profile(tmp_path: Path) -> None:
    # T67 fix round: uninstall makes no certutil -D call, reports no problem, and removes the entry from state when a recorded Firefox profile folder or cert9.db is gone.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    (home / ".pki" / "nssdb").mkdir(parents=True)
    (home / ".pki" / "nssdb" / "cert9.db").write_bytes(b"")
    classic_fx = home / ".mozilla" / "firefox"
    p_deleted_dir = classic_fx / "deleted.default"
    p_deleted_db = classic_fx / "nodb.default"
    for p in (p_deleted_dir, p_deleted_db):
        p.mkdir(parents=True)
        (p / "cert9.db").write_bytes(b"")
    _write_profiles_ini(classic_fx, [(True, "deleted.default"), (True, "nodb.default")])

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_linux_install_handler),
            system="Linux",
        )
        == []
    )

    shutil.rmtree(p_deleted_dir)
    (p_deleted_db / "cert9.db").unlink()

    def uninstall_handler(argv: list[str]) -> tuple[int, str]:
        if argv[0] == "certutil" and "-D" in argv and "-d" in argv:
            db_arg = argv[argv.index("-d") + 1]
            if db_arg.startswith("sql:") and not (Path(db_arg.removeprefix("sql:")) / "cert9.db").is_file():
                return (255, "SEC_ERROR_BAD_DATABASE")
        return (0, "")

    uninstall_runner = _FakeRunner(uninstall_handler)
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Linux")

    assert problems == []
    assert not any(f"sql:{p_deleted_dir}" in c for c in uninstall_runner.calls)
    assert not any(f"sql:{p_deleted_db}" in c for c in uninstall_runner.calls)
    assert not (data_dir / OSCONF_STATE).exists()


def test_linux_chromium_snap_needs_current(tmp_path: Path) -> None:
    # T67 fix round: when ~/snap/chromium exists without ~/snap/chromium/current, install makes no certutil call for Chromium and creates no folder under ~/snap/chromium.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    snap_root = home / "snap" / "chromium"
    snap_root.mkdir(parents=True)

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert problems == []
    snap_db = f"sql:{snap_root / 'current' / '.pki' / 'nssdb'}"
    db_args = [c[c.index("-d") + 1] for c in runner.calls if c and c[0] == "certutil" and "-d" in c]
    assert snap_db not in db_args
    assert list(snap_root.iterdir()) == []


def test_linux_same_certutil_problem_once(tmp_path: Path) -> None:
    # T67 fix round: when certutil -A fails for both Chrome's and the Chromium snap's store, the "certutil -A failed" line appears once.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    (home / ".pki" / "nssdb").mkdir(parents=True)
    (home / ".pki" / "nssdb" / "cert9.db").write_bytes(b"")
    snap_nss = home / "snap" / "chromium" / "current" / ".pki" / "nssdb"
    snap_nss.mkdir(parents=True)
    (snap_nss / "cert9.db").write_bytes(b"")

    def fail_add(argv: list[str]) -> tuple[int, str]:
        if argv[0] == "certutil" and "-A" in argv:
            return (1, "nss error")
        return _linux_install_handler(argv)

    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(fail_add),
        system="Linux",
    )

    assert len(problems) == 1
    assert "certutil -A failed" in problems[0]


# --- T68 ---


def _deny_iterdir(monkeypatch: pytest.MonkeyPatch, target: Path) -> None:
    """Monkeypatch Path.iterdir so listing `target` raises PermissionError."""
    orig_iterdir = Path.iterdir

    def fake_iterdir(self: Path):
        if self == target:
            raise PermissionError(1, "Operation not permitted", str(self))
        return orig_iterdir(self)

    monkeypatch.setattr(Path, "iterdir", fake_iterdir)


def test_scan_profiles_unlistable_root_no_crash(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: scan_profiles returns ([], True) without raising when Darwin Profiles exists but listing it raises PermissionError.
    from panopticon_agent.osconf.firefox import scan_profiles

    home = tmp_path / "home"
    profiles_dir = home / "Library" / "Application Support" / "Firefox" / "Profiles"
    profiles_dir.mkdir(parents=True)
    _deny_iterdir(monkeypatch, profiles_dir)

    assert scan_profiles(home, "Darwin") == ([], True)


def test_scan_profiles_keeps_readable_ini_profiles(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: scan_profiles keeps readable profiles listed in profiles.ini and flags unreadable=True when listing Profiles raises PermissionError.
    from panopticon_agent.osconf.firefox import scan_profiles

    home = tmp_path / "home"
    (profile,) = _make_macos_profiles_with_ini(home, ["aaa.default-release"])
    profiles_dir = home / "Library" / "Application Support" / "Firefox" / "Profiles"
    _deny_iterdir(monkeypatch, profiles_dir)

    profiles, unreadable = scan_profiles(home, "Darwin")
    assert profile in profiles
    assert unreadable is True


def test_scan_profiles_profile_stat_error_skipped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: scan_profiles skips a profile whose prefs.js check raises PermissionError, keeps the readable profile, and returns unreadable=True.
    from panopticon_agent.osconf.firefox import scan_profiles

    home = tmp_path / "home"
    good = _make_firefox_profile(home, "aaa.good")
    bad = _make_firefox_profile(home, "bbb.bad")

    orig_is_file = Path.is_file

    # **kwargs, not follow_symlinks: Path.is_file only takes follow_symlinks since Python 3.13,
    # and CI also runs 3.12 (passing it there raises TypeError).
    def fake_is_file(self: Path, **kwargs: bool) -> bool:
        if self == bad / "prefs.js":
            raise PermissionError(1, "Operation not permitted", str(self))
        return orig_is_file(self, **kwargs)

    monkeypatch.setattr(Path, "is_file", fake_is_file)

    profiles, unreadable = scan_profiles(home, "Darwin")
    assert profiles == [good]
    assert unreadable is True


def test_scan_profiles_all_readable_flag_false(tmp_path: Path) -> None:
    # T68: scan_profiles returns the found profiles and unreadable=False when every folder and profile is readable.
    from panopticon_agent.osconf.firefox import scan_profiles

    home = tmp_path / "home"
    expected = _make_macos_profiles_with_ini(home, ["aaa.default-release", "bbb.work"])

    profiles, unreadable = scan_profiles(home, "Darwin")
    assert profiles == expected
    assert unreadable is False


def test_find_profiles_unchanged_on_permission_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: find_profiles keeps its list[Path] signature and returns [] without raising when listing Profiles raises PermissionError.
    from panopticon_agent.osconf.firefox import find_profiles

    home = tmp_path / "home"
    profiles_dir = home / "Library" / "Application Support" / "Firefox" / "Profiles"
    profiles_dir.mkdir(parents=True)
    _deny_iterdir(monkeypatch, profiles_dir)

    assert find_profiles(home, "Darwin") == []


def test_install_macos_firefox_unreadable_finishes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: Darwin install finishes proxy, CA, and env steps, saves osconf.json, and returns [FIREFOX_UNREADABLE] when Firefox Profiles raises PermissionError.
    from panopticon_agent.osconf.firefox import FIREFOX_UNREADABLE

    ca_cert, sha1 = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    profiles_dir = home / "Library" / "Application Support" / "Firefox" / "Profiles"
    profiles_dir.mkdir(parents=True)
    _deny_iterdir(monkeypatch, profiles_dir)

    runner = _FakeRunner(_macos_install_handler)
    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Darwin",
    )

    assert problems == [FIREFOX_UNREADABLE]
    assert ["networksetup", "-setautoproxyurl", "Wi-Fi", PAC_URL] in runner.calls
    assert any(c[:2] == ["security", "add-trusted-cert"] and c[-1] == str(ca_cert) for c in runner.calls)
    assert any(c[:3] == ["launchctl", "setenv", "HTTPS_PROXY"] for c in runner.calls)
    assert (home / ".zprofile").is_file()
    state = json.loads((data_dir / OSCONF_STATE).read_text(encoding="utf-8"))
    assert "services" in state
    assert sha1 in state.get("ca_sha1", [])
    assert "env" in state


def test_firefox_unreadable_line_no_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: the unreadable-Firefox problem line mentions Full Disk Access and leaks neither the home path nor the user name.
    from panopticon_agent.osconf.firefox import FIREFOX_UNREADABLE

    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "alice_secret"
    profiles_dir = home / "Library" / "Application Support" / "Firefox" / "Profiles"
    profiles_dir.mkdir(parents=True)
    _deny_iterdir(monkeypatch, profiles_dir)

    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_macos_install_handler),
        system="Darwin",
    )

    assert problems == [FIREFOX_UNREADABLE]
    assert "Full Disk Access" in problems[0]
    assert "alice_secret" not in problems[0]
    assert str(home) not in problems[0]
    assert str(tmp_path) not in problems[0]


def test_install_linux_firefox_unreadable_finishes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: Linux install does not crash when listing snap Firefox raises PermissionError; FIREFOX_UNREADABLE is returned and Chrome's store still gets the CA.
    from panopticon_agent.osconf.firefox import FIREFOX_UNREADABLE

    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    snap_fx = home / "snap" / "firefox" / "common" / ".mozilla" / "firefox"
    snap_fx.mkdir(parents=True)
    _deny_iterdir(monkeypatch, snap_fx)

    runner = _FakeRunner(_linux_install_handler)
    problems = install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=runner,
        system="Linux",
    )

    assert FIREFOX_UNREADABLE in problems
    chrome_db = f"sql:{home / '.pki' / 'nssdb'}"
    assert ["certutil", "-d", chrome_db, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", str(ca_cert)] in runner.calls


def test_install_firefox_step_unexpected_oserror(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: an unexpected OSError escaping enable_enterprise_roots is caught by install, turned into FIREFOX_UNREADABLE, and followed by the final save.
    import panopticon_agent.osconf as osconf_mod
    from panopticon_agent.osconf import firefox
    from panopticon_agent.osconf.firefox import FIREFOX_UNREADABLE

    ca_cert, sha1 = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"

    orig_save_state = osconf_mod._save_state
    save_calls_after_firefox: list[dict] = []
    firefox_raised = False

    def spy_save_state(d: Path, s: dict) -> None:
        if firefox_raised:
            save_calls_after_firefox.append(dict(s))
        orig_save_state(d, s)

    def boom(*args, **kwargs):
        nonlocal firefox_raised
        firefox_raised = True
        raise OSError("unexpected disk error")

    monkeypatch.setattr(osconf_mod, "_save_state", spy_save_state)
    monkeypatch.setattr(firefox, "enable_enterprise_roots", boom)

    problems = install(
        data_dir=data_dir,
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_macos_install_handler),
        system="Darwin",
    )

    assert FIREFOX_UNREADABLE in problems
    assert len(save_calls_after_firefox) >= 1
    state = json.loads((data_dir / OSCONF_STATE).read_text(encoding="utf-8"))
    assert "services" in state
    assert sha1 in state.get("ca_sha1", [])
    assert "env" in state


def test_uninstall_after_firefox_unreadable_install(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T68: uninstall after an install with unreadable Firefox Profiles undoes everything recorded without any Firefox problem line.
    from panopticon_agent.osconf.firefox import FIREFOX_UNREADABLE

    ca_cert, sha1 = _make_ca_pem(tmp_path / "ca.pem")
    data_dir = tmp_path / "data"
    home = tmp_path / "home"
    profiles_dir = home / "Library" / "Application Support" / "Firefox" / "Profiles"
    profiles_dir.mkdir(parents=True)
    _deny_iterdir(monkeypatch, profiles_dir)

    assert (
        install(
            data_dir=data_dir,
            ca_cert=ca_cert,
            pac_url=PAC_URL,
            home=home,
            run=_FakeRunner(_macos_install_handler),
            system="Darwin",
        )
        == [FIREFOX_UNREADABLE]
    )

    uninstall_runner = _FakeRunner()
    problems = uninstall(data_dir=data_dir, home=home, run=uninstall_runner, system="Darwin")

    assert problems == []
    assert ["networksetup", "-setautoproxystate", "Wi-Fi", "off"] in uninstall_runner.calls
    assert [
        "security",
        "delete-certificate",
        "-Z",
        sha1,
        "-t",
        str(home / "Library/Keychains/login.keychain-db"),
    ] in uninstall_runner.calls
    assert any(c[:2] == ["launchctl", "unsetenv"] for c in uninstall_runner.calls)
    assert "HTTPS_PROXY" not in (home / ".zprofile").read_text(encoding="utf-8")
    assert not (data_dir / OSCONF_STATE).exists()
