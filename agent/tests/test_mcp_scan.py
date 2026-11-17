"""T11c: MCP server discovery from client config files (panopticon_agent/mcp_scan.py).

The tests follow the T11c card in docs/TASKS.md, one test per line of its test list.
Decision relied on (docs/DECISIONS.md): A64 (proposed mcp_server event shape; not
validated against the contract schema until the contract change lands).

All config files are created under pytest's tmp_path. No real home directory files
are ever read.
"""

import json
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]

# contract/ is not a Python package, so its folder goes on the path to import validate.py
sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

from panopticon_agent import mcp_scan  # noqa: E402
from panopticon_agent.mcp_scan import (  # noqa: E402
    McpServer,
    McpWatch,
    config_paths,
    mcp_event,
    parse_config,
    scan,
)

AGENT_ID = "00000000-0000-4000-8000-000000000001"

STDIO_CONFIG = {
    "mcpServers": {
        "fs": {
            "command": "/usr/local/bin/npx",
            "args": ["-y", "pkg", "/Users/x/secret"],
            "env": {"TOKEN": "t0ken"},
        }
    }
}


def test_claude_desktop_stdio_server():
    result = parse_config("Claude Desktop", STDIO_CONFIG)
    assert result == [McpServer("Claude Desktop", "fs", "stdio", "npx", allowed=None, has_secret=True)]


def test_args_and_env_never_kept():
    result = parse_config("Claude Desktop", STDIO_CONFIG)
    text = repr(result)
    assert "/Users/x/secret" not in text
    assert "t0ken" not in text


def test_url_server_keeps_host_only():
    data = {"mcpServers": {"r": {"url": "https://mcp.example.com/sse?key=k3y"}}}
    result = parse_config("Claude Desktop", data)
    assert result == [McpServer("Claude Desktop", "r", "http", "mcp.example.com")]
    assert "k3y" not in repr(result)


def test_type_sse_kept():
    data = {"mcpServers": {"r": {"type": "sse", "url": "https://mcp.example.com/sse"}}}
    result = parse_config("Claude Desktop", data)
    assert result == [McpServer("Claude Desktop", "r", "sse", "mcp.example.com")]


def test_vscode_servers_key():
    data = {"servers": {"gh": {"command": "docker"}}}
    result = parse_config("VS Code", data)
    assert result == [McpServer("VS Code", "gh", "stdio", "docker")]


def test_claude_code_project_servers(tmp_path: Path):
    cfg = tmp_path / ".claude.json"
    cfg.write_text(
        json.dumps(
            {
                "mcpServers": {"global_srv": {"command": "npx"}},
                "projects": {"/p": {"mcpServers": {"proj_srv": {"command": "uvx"}}}},
            }
        )
    )
    result = scan([("Claude Code", cfg)])
    assert result == [
        McpServer("Claude Code", "global_srv", "stdio", "npx"),
        McpServer("Claude Code", "proj_srv", "stdio", "uvx"),
    ]


def test_malformed_entries_skipped():
    assert parse_config("Claude Desktop", {"mcpServers": []}) == []
    assert parse_config("Claude Desktop", {"mcpServers": {"bad": "not-a-dict"}}) == []


def test_invalid_json_file_skipped(tmp_path: Path):
    bad = tmp_path / "bad.json"
    bad.write_text("{")
    good = tmp_path / "good.json"
    good.write_text(json.dumps({"mcpServers": {"fs": {"command": "npx"}}}))

    result = scan([("Claude Desktop", bad), ("Cursor", good)])
    assert result == [McpServer("Cursor", "fs", "stdio", "npx")]


def test_missing_file_skipped(tmp_path: Path):
    assert scan([("Claude Desktop", tmp_path / "missing.json")]) == []


def test_config_paths_macos():
    paths = config_paths("Darwin", Path("/h"), {})
    assert (
        "Claude Desktop",
        Path("/h/Library/Application Support/Claude/claude_desktop_config.json"),
    ) in paths
    assert ("Claude Code", Path("/h/.claude.json")) in paths


def test_config_paths_linux_xdg():
    paths = config_paths("Linux", Path("/h"), {"XDG_CONFIG_HOME": "/x"})
    assert ("VS Code", Path("/x/Code/User/mcp.json")) in paths
    assert all(client != "Claude Desktop" for client, _ in paths)


def test_watch_new_and_changed_once():
    watch = McpWatch()
    a = McpServer("Claude Desktop", "fs", "stdio", "npx")
    a_new = McpServer("Claude Desktop", "fs", "stdio", "uvx")
    b = McpServer("Cursor", "gh", "stdio", "docker")

    assert watch.changes([a]) == [a]
    assert watch.changes([a]) == []
    assert watch.changes([a_new, b]) == [a_new, b]


def test_mcp_event_shape():
    server = McpServer("Claude Desktop", "fs", "stdio", "npx")
    event_id = "11111111-2222-4333-8444-555555555555"
    when = datetime(2026, 11, 16, 12, 0, 0, tzinfo=timezone.utc)

    event = mcp_event(
        agent_id=AGENT_ID,
        policy_version=1,
        server=server,
        event_id=event_id,
        occurred_at=when,
    )

    assert event["event_id"] == event_id
    assert event["agent_id"] == AGENT_ID
    assert event["occurred_at"] == "2026-11-16T12:00:00Z"
    assert event["event_type"] == "mcp_server"
    assert event["ai_tool"] == "Claude Desktop"
    assert event["domain"] is None
    assert event["process"] is None
    assert event["action_taken"] == "logged"
    assert event["dlp_matches"] == []
    assert event["redacted_snippet"] is None
    assert event["content_hash"] is None
    assert event["policy_version"] == 1
    assert set(event["mcp"].keys()) <= {"client", "name", "transport", "target", "allowed", "has_secret"}
    assert event["mcp"]["client"] == "Claude Desktop"
    assert event["mcp"]["name"] == "fs"
    assert event["mcp"]["transport"] == "stdio"
    assert event["mcp"]["target"] == "npx"
    assert event["mcp"]["has_secret"] is False
    assert "allowed" not in event["mcp"]


def test_command_with_arguments_has_empty_target():
    data = {"mcpServers": {"r": {"command": "uvx --token=s3cret"}}}
    result = parse_config("Claude Desktop", data)
    assert result == [McpServer("Claude Desktop", "r", "stdio", "")]
    assert "s3cret" not in repr(result)
    event = mcp_event(agent_id=AGENT_ID, policy_version=1, server=result[0])
    assert "s3cret" not in repr(event)


def test_command_with_newline_has_empty_target():
    data = {"mcpServers": {"r": {"command": "npx\n--secret"}}}
    result = parse_config("Claude Desktop", data)
    assert result == [McpServer("Claude Desktop", "r", "stdio", "")]


def test_watch_same_name_two_targets_stable():
    watch = McpWatch()
    global_srv = McpServer("Claude Code", "fs", "stdio", "npx")
    project_srv = McpServer("Claude Code", "fs", "stdio", "uvx")

    assert watch.changes([global_srv, project_srv]) == [global_srv, project_srv]
    assert watch.changes([global_srv, project_srv]) == []


def test_empty_server_name_skipped():
    data = {"mcpServers": {"": {"command": "npx"}}}
    assert parse_config("Claude Desktop", data) == []


def test_empty_command_falls_back_to_url():
    data = {"mcpServers": {"r": {"command": "", "url": "https://mcp.example.com/x"}}}
    result = parse_config("Claude Desktop", data)
    assert result == [McpServer("Claude Desktop", "r", "http", "mcp.example.com")]


# --- T19: MCP project folders and the final mcp_server event ---


def test_finds_project_files(tmp_path: Path):
    root = tmp_path / "code"
    f1 = root / "app" / ".mcp.json"
    f2 = root / "web" / ".cursor" / "mcp.json"
    f3 = root / "x" / ".vscode" / "mcp.json"
    for path in (f1, f2, f3):
        path.parent.mkdir(parents=True)
        path.write_text("{}")

    found = mcp_scan.project_config_paths([root])
    assert set(found) == {
        ("Claude Code", f1),
        ("Cursor", f2),
        ("VS Code", f3),
    }
    assert len(found) == 3


def test_depth_limit(tmp_path: Path):
    root = tmp_path / "code"
    too_deep = root / "a" / "b" / "c" / "d" / ".mcp.json"
    too_deep.parent.mkdir(parents=True)
    too_deep.write_text("{}")

    assert mcp_scan.project_config_paths([root]) == []


def test_skips_node_modules_git_venv_hidden(tmp_path: Path):
    root = tmp_path / "code"
    for folder in ("node_modules", ".git", ".venv", ".cache"):
        target = root / "app" / folder / ".mcp.json"
        target.parent.mkdir(parents=True)
        target.write_text("{}")

    assert mcp_scan.project_config_paths([root]) == []


def test_does_not_follow_symlinks(tmp_path: Path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / ".mcp.json").write_text("{}")

    root = tmp_path / "code"
    root.mkdir()
    (root / "linked").symlink_to(outside, target_is_directory=True)

    assert mcp_scan.project_config_paths([root]) == []


def test_folder_cap(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "code"
    root.mkdir()
    for i in range(2100):
        (root / f"proj_{i:04d}").mkdir()
    (root / "proj_2099" / ".mcp.json").write_text("{}")

    visited = 0
    real_scandir = os.scandir
    real_listdir = os.listdir

    def counted_scandir(path="."):
        nonlocal visited
        visited += 1
        return real_scandir(path)

    def counted_listdir(path="."):
        nonlocal visited
        visited += 1
        return real_listdir(path)

    monkeypatch.setattr(os, "scandir", counted_scandir)
    monkeypatch.setattr(os, "listdir", counted_listdir)

    mcp_scan.project_config_paths([root])
    assert 0 < visited <= mcp_scan.MAX_FOLDERS


def test_default_code_dirs_only_existing(tmp_path: Path):
    (tmp_path / "code").mkdir()
    (tmp_path / "src").mkdir()

    assert mcp_scan.default_code_dirs(tmp_path) == [
        tmp_path / "code",
        tmp_path / "src",
    ]


def test_project_servers_parsed(tmp_path: Path):
    root = tmp_path / "code"
    app = root / "app"
    app.mkdir(parents=True)
    (app / ".mcp.json").write_text(json.dumps({"mcpServers": {"fs": {"command": "npx"}}}))

    paths = mcp_scan.project_config_paths([root])
    assert scan(paths) == [McpServer("Claude Code", "fs", "stdio", "npx")]


def test_mcp_event_validates_against_contract():
    common = json.loads((REPO / "contract/schemas/common.schema.json").read_text())
    if "mcp_server" not in common["$defs"]["event_type"]["enum"]:
        pytest.skip("contract schema does not yet include mcp_server")

    validator = validator_for("agent-event.schema.json")
    server = McpServer("Claude Code", "fs", "stdio", "npx")
    event = mcp_event(
        agent_id=AGENT_ID,
        policy_version=1,
        server=server,
        event_id="11111111-2222-4333-8444-555555555555",
        occurred_at=datetime(2026, 11, 16, 12, 0, 0, tzinfo=timezone.utc),
    )
    validator.validate(event)


# --- T19 fix round (A88) ---


def test_mcp_event_cuts_long_name():
    server = McpServer("Claude Code", "n" * 300, "stdio", "npx")
    event = mcp_event(
        agent_id=AGENT_ID,
        policy_version=1,
        server=server,
        event_id="11111111-2222-4333-8444-555555555555",
        occurred_at=datetime(2026, 11, 16, 12, 0, 0, tzinfo=timezone.utc),
    )
    assert len(event["mcp"]["name"]) == 128
    validator_for("agent-event.schema.json").validate(event)


def test_mcp_event_cuts_long_target():
    server = McpServer("Claude Code", "fs", "stdio", "t" * 300)
    event = mcp_event(
        agent_id=AGENT_ID,
        policy_version=1,
        server=server,
        event_id="11111111-2222-4333-8444-555555555555",
        occurred_at=datetime(2026, 11, 16, 12, 0, 0, tzinfo=timezone.utc),
    )
    assert len(event["mcp"]["target"]) == 253
    validator_for("agent-event.schema.json").validate(event)


# --- T24: MCP allow-list and secret flag (A94-A98, A107) ---


def test_contract_examples_validate():
    # A95 / T24: mcp_server and policy examples validate; non-boolean mcp.allowed is rejected.
    event_validator = validator_for("agent-event.schema.json")
    example = json.loads((REPO / "contract/examples/agent-event.mcp-server.json").read_text())
    assert [e.message for e in event_validator.iter_errors(example)] == []

    policy_validator = validator_for("policy.schema.json", "/$defs/effective")
    policy_example = json.loads((REPO / "contract/examples/policy-effective.json").read_text())
    assert [e.message for e in policy_validator.iter_errors(policy_example)] == []

    bad = json.loads((REPO / "contract/examples/agent-event.mcp-server.json").read_text())
    bad["mcp"]["allowed"] = "yes"
    assert list(event_validator.iter_errors(bad)) != []


def test_no_list_leaves_allowed_none():
    # A96 / T24: allowed=None leaves McpServer.allowed as None and omits mcp.allowed from the valid event.
    data = {"mcpServers": {"fs": {"command": "npx"}}}
    servers = parse_config("Claude Desktop", data, allowed=None)
    assert len(servers) == 1
    assert servers[0].allowed is None

    event = mcp_event(
        agent_id=AGENT_ID,
        policy_version=1,
        server=servers[0],
        event_id="11111111-2222-4333-8444-555555555555",
        occurred_at=datetime(2026, 11, 16, 12, 0, 0, tzinfo=timezone.utc),
    )
    assert "allowed" not in event["mcp"]
    validator_for("agent-event.schema.json").validate(event)


def test_allowed_by_name():
    # A96 / T24: server key matches allowed_mcp_servers case-insensitively and exact.
    data = {"mcpServers": {"Filesystem": {"command": "npx"}}}
    servers = parse_config("Claude Desktop", data, allowed=["filesystem"])
    assert len(servers) == 1
    assert servers[0].allowed is True


def test_allowed_by_package():
    # A96 / T24: stdio server via npx matches package name after flags and with @version stripped.
    data = {
        "mcpServers": {
            "fs": {
                "command": "npx",
                "args": ["-y", "@modelcontextprotocol/server-filesystem@1.2.0", "/home/x"],
            }
        }
    }
    servers = parse_config(
        "Claude Desktop",
        data,
        allowed=["@modelcontextprotocol/server-filesystem"],
    )
    assert len(servers) == 1
    assert servers[0].allowed is True


def test_allowed_by_host():
    # A96 / T24: http/sse server matches exact URL host against allowed_mcp_servers.
    data = {"mcpServers": {"remote": {"url": "https://mcp.acme.gr/sse?key=1"}}}
    servers = parse_config("Claude Desktop", data, allowed=["mcp.acme.gr"])
    assert len(servers) == 1
    assert servers[0].allowed is True


def test_not_allowed():
    # A96 / T24: server whose name, host and package are not in the list gets allowed=False.
    data = {"mcpServers": {"postgres": {"command": "uvx", "args": ["mcp-server-postgres"]}}}
    servers = parse_config("Claude Desktop", data, allowed=["github"])
    assert len(servers) == 1
    assert servers[0].allowed is False


def test_empty_list_allows_nothing():
    # A95 / A96 / T24: an empty allowed list marks every server allowed=False.
    data = {"mcpServers": {"fs": {"command": "npx"}}}
    servers = parse_config("Claude Desktop", data, allowed=[])
    assert len(servers) == 1
    assert servers[0].allowed is False


def test_package_only_for_known_runners():
    # A96 / T24: package matching applies only to npx, bunx, uvx, pipx, not python.
    data = {"mcpServers": {"srv": {"command": "python", "args": ["evil"]}}}
    servers = parse_config("Claude Desktop", data, allowed=["evil"])
    assert len(servers) == 1
    assert servers[0].allowed is False


def test_subdomain_is_not_a_match():
    # A96 / T24: parent domain in allowed list does not match a subdomain host.
    data = {"mcpServers": {"remote": {"url": "https://mcp.acme.gr/sse"}}}
    servers = parse_config("Claude Desktop", data, allowed=["acme.gr"])
    assert len(servers) == 1
    assert servers[0].allowed is False


def test_secret_by_env_key_name():
    # A97 / T24: env key containing TOKEN with a literal value sets has_secret=True.
    data = {"mcpServers": {"gh": {"command": "npx", "env": {"GITHUB_TOKEN": "abc123"}}}}
    servers = parse_config("Claude Desktop", data)
    assert len(servers) == 1
    assert servers[0].has_secret is True


def test_env_reference_is_not_a_secret():
    # A97 / T24: env variable references (${VAR}, $X, %X%) are not treated as secrets.
    for ref in ("${GITHUB_TOKEN}", "$X", "%X%"):
        data = {"mcpServers": {"gh": {"command": "npx", "env": {"GITHUB_TOKEN": ref}}}}
        servers = parse_config("Claude Desktop", data)
        assert len(servers) == 1
        assert servers[0].has_secret is False, f"unexpected secret for {ref!r}"


def test_secret_by_known_key_format_in_args():
    # A97 / T24: tier 1 api_key match inside args sets has_secret=True.
    fake_api_key = "sk-proj-TEST0123456789abcdefXYZ"
    data = {"mcpServers": {"srv": {"command": "npx", "args": ["--flag", fake_api_key]}}}
    servers = parse_config("Claude Desktop", data)
    assert len(servers) == 1
    assert servers[0].has_secret is True


def test_secret_in_authorization_header():
    # A97 / T24: Authorization header with a literal value sets has_secret=True.
    data = {
        "mcpServers": {
            "remote": {
                "url": "https://mcp.example.com/sse",
                "headers": {"Authorization": "Bearer abc"},
            }
        }
    }
    servers = parse_config("Claude Desktop", data)
    assert len(servers) == 1
    assert servers[0].has_secret is True


def test_secret_in_url_password():
    # A97 / T24: password in URL sets has_secret=True while target remains only the host.
    data = {"mcpServers": {"remote": {"url": "https://user:pw@host/"}}}
    servers = parse_config("Claude Desktop", data)
    assert len(servers) == 1
    assert servers[0].has_secret is True
    assert servers[0].target == "host"


def test_plain_env_is_not_a_secret():
    # A97 / T24: non-secret env keys and empty secret-named env values give has_secret=False.
    data = {"mcpServers": {"fs": {"command": "npx", "env": {"LOG_LEVEL": "debug", "KEY": ""}}}}
    servers = parse_config("Claude Desktop", data)
    assert len(servers) == 1
    assert servers[0].has_secret is False


def test_nothing_secret_is_kept_or_logged(tmp_path: Path, caplog: pytest.LogCaptureFixture):
    # A73 / A94 / T24: token, package name and args never appear in McpServer repr, event JSON or DEBUG logs.
    token = "s3cret-tok-value"
    pkg = "@scope/private-mcp-pkg"
    secret_arg = "/Users/jane/private-arg"
    cfg = tmp_path / "claude_desktop_config.json"
    cfg.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "fs": {
                        "command": "npx",
                        "args": ["-y", pkg, secret_arg],
                        "env": {"GITHUB_TOKEN": token},
                    }
                }
            }
        )
    )

    with caplog.at_level(logging.DEBUG):
        servers = scan([("Claude Desktop", cfg)], allowed=[pkg])

    assert len(servers) == 1
    server = servers[0]
    event = mcp_event(agent_id=AGENT_ID, policy_version=1, server=server)
    event_json = json.dumps(event)
    log_text = "\n".join(r.getMessage() for r in caplog.records)

    for forbidden in (token, pkg, secret_arg):
        assert forbidden not in repr(server)
        assert forbidden not in event_json
        assert forbidden not in log_text


def test_watch_reports_a_flip():
    # T24: McpWatch reports the same server again when has_secret or allowed flips.
    watch = McpWatch()
    s1 = McpServer("Claude Desktop", "fs", "stdio", "npx", allowed=True, has_secret=False)
    s2 = McpServer("Claude Desktop", "fs", "stdio", "npx", allowed=True, has_secret=True)
    s3 = McpServer("Claude Desktop", "fs", "stdio", "npx", allowed=False, has_secret=True)

    assert watch.changes([s1]) == [s1]
    assert watch.changes([s2]) == [s2]
    assert watch.changes([s3]) == [s3]


def test_event_has_flags_and_validates():
    # A95 / T24: mcp_event includes mcp.allowed and mcp.has_secret and validates against the schema.
    server = McpServer("Claude Desktop", "fs", "stdio", "npx", allowed=False, has_secret=True)
    event = mcp_event(
        agent_id=AGENT_ID,
        policy_version=1,
        server=server,
        event_id="11111111-2222-4333-8444-555555555555",
        occurred_at=datetime(2026, 11, 16, 12, 0, 0, tzinfo=timezone.utc),
    )
    assert event["mcp"]["allowed"] is False
    assert event["mcp"]["has_secret"] is True
    validator_for("agent-event.schema.json").validate(event)


# --- T24 fix round (A110-A112) ---


def test_watch_same_key_different_flags_reported_once():
    # A110 / T24 fix round: two servers sharing (client, name, target) with different flags are both kept once.
    watch = McpWatch()
    s_secret = McpServer("Claude Code", "fs", "stdio", "npx", allowed=False, has_secret=True)
    s_plain = McpServer("Claude Code", "fs", "stdio", "npx", allowed=False, has_secret=False)

    assert watch.changes([s_secret, s_plain]) == [s_secret, s_plain]
    assert watch.changes([s_secret, s_plain]) == []


def test_watch_flip_still_reported():
    # A110 / T24 fix round: when one of two same-key servers changes allowed, only the changed one is reported.
    watch = McpWatch()
    s_secret = McpServer("Claude Code", "fs", "stdio", "npx", allowed=False, has_secret=True)
    s_plain = McpServer("Claude Code", "fs", "stdio", "npx", allowed=False, has_secret=False)
    assert watch.changes([s_secret, s_plain]) == [s_secret, s_plain]

    s_plain_allowed = McpServer("Claude Code", "fs", "stdio", "npx", allowed=True, has_secret=False)
    assert watch.changes([s_secret, s_plain_allowed]) == [s_plain_allowed]


def test_allowed_by_package_pipx_run():
    # A111 / T24 fix round: pipx skips leading "run" to read package; npx treats "run" as the package.
    pipx_cfg = {"mcpServers": {"git": {"command": "pipx", "args": ["run", "mcp-server-git"]}}}
    pipx_servers = parse_config("Claude Desktop", pipx_cfg, allowed=["mcp-server-git"])
    assert len(pipx_servers) == 1
    assert pipx_servers[0].allowed is True

    npx_cfg = {"mcpServers": {"srv": {"command": "npx", "args": ["run", "x"]}}}
    assert parse_config("Claude Desktop", npx_cfg, allowed=["run"])[0].allowed is True
    assert parse_config("Claude Desktop", npx_cfg, allowed=["x"])[0].allowed is False


def test_vscode_style_references_are_not_secrets():
    # A112 / T24 fix round: ${env:VAR}, ${input:name}, and scheme-prefixed references are not secrets.
    for env in ({"API_TOKEN": "${env:API_TOKEN}"}, {"API_KEY": "${input:key}"}):
        data = {"servers": {"srv": {"command": "npx", "env": env}}}
        servers = parse_config("VS Code", data)
        assert len(servers) == 1
        assert servers[0].has_secret is False, f"unexpected secret for env={env!r}"

    for value in ("Bearer ${TOKEN}", "Bearer ${env:TOKEN}", "Basic $CREDS"):
        data = {
            "servers": {
                "remote": {
                    "url": "https://mcp.example.com/sse",
                    "headers": {"Authorization": value},
                }
            }
        }
        servers = parse_config("VS Code", data)
        assert len(servers) == 1
        assert servers[0].has_secret is False, f"unexpected secret for header={value!r}"


def test_scheme_word_with_a_literal_is_a_secret():
    # A112 / T24 fix round: Authorization with a literal or mixed reference+literal is a secret.
    for value in ("Bearer abc123", "Bearer ${X}abc"):
        data = {
            "servers": {
                "remote": {
                    "url": "https://mcp.example.com/sse",
                    "headers": {"Authorization": value},
                }
            }
        }
        servers = parse_config("VS Code", data)
        assert len(servers) == 1
        assert servers[0].has_secret is True, f"missed secret for header={value!r}"


# --- T65 ---


def test_runner_name_any_case():
    # B60 / T65: runner command matching is case-insensitive so NPX reads the package from args.
    data = {"mcpServers": {"fs": {"command": "NPX", "args": ["-y", "pkg"]}}}
    assert parse_config("Claude Desktop", data, allowed=["pkg"])[0].allowed is True
    assert parse_config("Claude Desktop", data, allowed=["other"])[0].allowed is False


def test_runner_flag_values_skipped():
    # B60 / T65: runner flags that take a value do not get mistaken for the package name.
    cases = [
        ("npx", ["-p", "other", "pkg"], "pkg", "other"),
        ("uvx", ["--from", "x", "y"], "y", "x"),
        ("pipx", ["run", "--spec", "x", "y"], "y", "x"),
    ]
    for command, args, expected_pkg, flag_val in cases:
        data = {"mcpServers": {"srv": {"command": command, "args": args}}}
        assert parse_config("Claude Desktop", data, allowed=[expected_pkg])[0].allowed is True, (
            f"{command} {args} did not allow {expected_pkg}"
        )
        assert parse_config("Claude Desktop", data, allowed=[flag_val])[0].allowed is False, (
            f"{command} {args} wrongly matched flag value {flag_val}"
        )


def test_secret_key_names_whole_word():
    # B60 / T65: non-secret key names containing KEY or TOKEN substrings do not trigger has_secret.
    for key in ("PUBLIC_KEY", "KEY_FILE", "MONKEY", "TOKEN_EXPIRY"):
        data = {"mcpServers": {"srv": {"command": "npx", "env": {key: "abc123"}}}}
        servers = parse_config("Claude Desktop", data)
        assert len(servers) == 1
        assert servers[0].has_secret is False, f"unexpected secret for env key {key!r}"


def test_policy_entry_with_version():
    # B60 / T65: an allow-list entry with a trailing @version matches the unversioned package.
    data = {"mcpServers": {"srv": {"command": "npx", "args": ["pkg"]}}}
    servers = parse_config("Claude Desktop", data, allowed=["pkg@1.2"])
    assert len(servers) == 1
    assert servers[0].allowed is True


def test_whitespace_server_name_skipped():
    # B57 / T65: a server entry whose name is only whitespace is skipped.
    data = {"mcpServers": {"  ": {"command": "npx"}}}
    assert parse_config("Claude Desktop", data) == []


def test_windows_command_path_with_spaces():
    # B52 / T65: a Windows command path containing spaces still keeps the executable name as target.
    data = {"mcpServers": {"fs": {"command": r"C:\Program Files\node\npx.cmd"}}}
    servers = parse_config("Claude Desktop", data)
    assert servers == [McpServer("Claude Desktop", "fs", "stdio", "npx.cmd")]


# --- T65 fix round ---


def test_windows_command_argument_never_target():
    # T65 fix round: Windows commands with positional path arguments keep the executable name as target.
    cases = [
        (r"C:\node\python.exe C:\Users\alice\secret.py", "python.exe"),
        (r"C:\Program Files\nodejs\node.exe C:\srv\index.js", "node.exe"),
    ]
    for command, expected_target in cases:
        data = {"mcpServers": {"srv": {"command": command}}}
        servers = parse_config("Claude Desktop", data)
        assert servers == [McpServer("Claude Desktop", "srv", "stdio", expected_target)]


def test_windows_quoted_and_forward_slash_paths():
    # T65 fix round: quoted Windows drive paths and forward-slash drive paths extract the executable name.
    cases = [
        r'"C:\Program Files\nodejs\node.exe" server.js',
        r"C:/Program Files/nodejs/node.exe",
    ]
    for command in cases:
        data = {"mcpServers": {"srv": {"command": command}}}
        servers = parse_config("Claude Desktop", data)
        assert servers == [McpServer("Claude Desktop", "srv", "stdio", "node.exe")]


def test_secret_key_names_with_qualifiers():
    # T65 fix round: secret key words with qualifiers, numbers, or acronym/camelCase splits flag has_secret.
    for key in ("AUTH_TOKEN_V2", "KEY_1", "APIKey", "apiKey", "API_KEY"):
        data = {"mcpServers": {"srv": {"command": "npx", "env": {key: "abc123"}}}}
        servers = parse_config("Claude Desktop", data)
        assert len(servers) == 1
        assert servers[0].has_secret is True, f"missed secret for env key {key!r}"


def test_secret_key_names_not_secret():
    # T65 fix round: non-secret suffixes, PUBLIC_KEY, and substrings inside other words do not flag has_secret.
    for key in ("KEY_FILE", "TOKEN_EXPIRY", "PUBLIC_KEY", "MONKEY", "KEY_PATH", "TOKEN_URL"):
        data = {"mcpServers": {"srv": {"command": "npx", "env": {key: "abc123"}}}}
        servers = parse_config("Claude Desktop", data)
        assert len(servers) == 1
        assert servers[0].has_secret is False, f"unexpected secret for env key {key!r}"


# --- T65 fix round 2 ---


def test_windows_unsafe_split_gives_empty_target():
    # A73 / T65 fix round 2: unquoted Windows commands with spaces that cannot be split safely yield target "" and leak no argument, folder, or URL host.
    cases = [
        (r"C:\node\python C:\Users\alice\evil.exe", ("evil.exe", "alice", "Users", "node", "python")),
        (r"C:\node\script.py C:\Users\alice\secret.exe", ("secret.exe", "alice", "Users", "script.py", "node")),
        (r"C:\node\python C:\Users\alice\secret.bat", ("secret.bat", "alice", "Users", "node", "python")),
        (r"C:\node\curl https://secret.example.com", ("secret.example.com", "curl", "node")),
        (r"C:\node\npx --url https://internal.corp.com", ("internal.corp.com", "npx", "node")),
        (r"C:\my.exe dir\python.exe", ("my.exe", "python.exe", "dir")),
    ]
    for command, forbidden_parts in cases:
        data = {"mcpServers": {"srv": {"command": command}}}
        servers = parse_config("Claude Desktop", data)
        assert servers == [McpServer("Claude Desktop", "srv", "stdio", "")], (
            f"expected empty target for {command!r}, got {servers!r}"
        )
        event = mcp_event(agent_id=AGENT_ID, policy_version=1, server=servers[0])
        event_json = json.dumps(event)
        for forbidden in forbidden_parts:
            assert forbidden not in repr(servers[0])
            assert forbidden not in event_json


# --- T65 fix round 3 ---


def test_windows_relative_or_unc_argument_not_target():
    # A73 / T65 fix round 3: unquoted Windows commands outside Program Files with spaces (including relative or UNC exe args) give empty target.
    cases = [
        r"C:\node\python foo\evil.exe",
        r"C:\node\python \\server\share\evil.exe",
    ]
    for command in cases:
        data = {"mcpServers": {"srv": {"command": command}}}
        servers = parse_config("Claude Desktop", data)
        assert servers == [McpServer("Claude Desktop", "srv", "stdio", "")]


def test_windows_program_files_keeps_name():
    # A73 / T65 fix round 3: unquoted Windows commands under Program Files or Program Files (x86) keep the executable name regardless of drive letter or case.
    cases = [
        (r"C:\Program Files\nodejs\node.exe server.js", "node.exe"),
        (r"D:\PROGRAM FILES (X86)\tool\run.exe -x", "run.exe"),
    ]
    for command, expected_target in cases:
        data = {"mcpServers": {"srv": {"command": command}}}
        servers = parse_config("Claude Desktop", data)
        assert servers == [McpServer("Claude Desktop", "srv", "stdio", expected_target)]


def test_windows_other_folder_with_space_empty():
    # A73 / T65 fix round 3: unquoted Windows commands with spaces outside Program Files yield empty target.
    data = {"mcpServers": {"srv": {"command": r"C:\Users\Jane Doe\AppData\npx.cmd -y pkg"}}}
    servers = parse_config("Claude Desktop", data)
    assert servers == [McpServer("Claude Desktop", "srv", "stdio", "")]
