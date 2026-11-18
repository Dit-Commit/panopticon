"""T10: osconf install / uninstall on macOS and Linux GNOME.

The tests follow the T10 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A2, A53, A56-A60.

Every command goes to a fake runner that records argv lists and answers from a
script. No test runs networksetup, security, gsettings, certutil, or any command
that changes the machine, and no test reads ~/.mitmproxy/.
"""

import json
import logging
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from panopticon_agent.osconf import NOT_FOUND, OSCONF_STATE, install, run_command, uninstall
from panopticon_agent.osconf.firefox import OUR_LINE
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
    # A56: unsupported OSes return an explanatory message without calling the runner.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    for system in ("Windows", "FreeBSD"):
        runner = _FakeRunner()
        assert install(data_dir=tmp_path / "data", ca_cert=ca_cert, pac_url=PAC_URL, home=tmp_path / "home", run=runner, system=system) == [
            "only macOS and Linux (GNOME) are supported for now"
        ]
        assert runner.calls == []
        assert uninstall(data_dir=tmp_path / "data", home=tmp_path / "home", run=runner, system=system) == [
            "only macOS and Linux (GNOME) are supported for now"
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
    assert p1 == ["certutil not found (install libnss3-tools)"]
    assert ["gsettings", "set", "org.gnome.system.proxy", "mode", "auto"] in r1.calls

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
    # T39 / B40: certutil -N returning NOT_FOUND reports CERTUTIL_MISSING and does not run -A.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"

    def handler(argv: list[str]) -> tuple[int, str]:
        if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
            return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
        if argv[0] == "certutil" and "-N" in argv:
            return (NOT_FOUND, "")
        return (0, "")

    runner = _FakeRunner(handler)
    problems = install(data_dir=tmp_path / "data", ca_cert=ca_cert, pac_url=PAC_URL, home=home, run=runner, system="Linux")

    assert problems == [CERTUTIL_MISSING]
    assert any(c[0] == "certutil" and "-N" in c for c in runner.calls)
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
    # T51 fix round: Linux profiles listed in ~/.mozilla/firefox/profiles.ini (relative and absolute) get our user.js line.
    ca_cert, _ = _make_ca_pem(tmp_path / "ca.pem")
    home = tmp_path / "home"
    firefox_dir = home / ".mozilla" / "firefox"
    p_rel = firefox_dir / "Profiles" / "aaa.default-release"
    p_abs = tmp_path / "custom-firefox-profile"
    for p in (p_rel, p_abs):
        p.mkdir(parents=True)
        (p / "prefs.js").write_text("// Mozilla User Preferences\n", encoding="utf-8")
    _write_profiles_ini(
        firefox_dir,
        [(True, "Profiles/aaa.default-release"), (False, str(p_abs))],
    )

    install(
        data_dir=tmp_path / "data",
        ca_cert=ca_cert,
        pac_url=PAC_URL,
        home=home,
        run=_FakeRunner(_linux_install_handler),
        system="Linux",
    )

    for profile in (p_rel, p_abs):
        user_js = profile / "user.js"
        assert user_js.is_file()
        assert OUR_LINE in user_js.read_text(encoding="utf-8").splitlines()


def test_firefox_linux_manual_step_problem(tmp_path: Path) -> None:
    # T51 fix round (A140): Linux install with Firefox profiles reports one manual-import problem with no path or user name.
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

    assert len(problems) == 1
    msg = problems[0].lower()
    assert "firefox" in msg
    assert "ca" in msg
    assert "import" in msg
    assert "hand" in msg or "manual" in msg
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
