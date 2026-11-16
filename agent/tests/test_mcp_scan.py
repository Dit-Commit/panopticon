"""T11c: MCP server discovery from client config files (panopticon_agent/mcp_scan.py).

The tests follow the T11c card in docs/TASKS.md, one test per line of its test list.
Decision relied on (docs/DECISIONS.md): A64 (proposed mcp_server event shape; not
validated against the contract schema until the contract change lands).

All config files are created under pytest's tmp_path. No real home directory files
are ever read.
"""

import json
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
    assert result == [McpServer("Claude Desktop", "fs", "stdio", "npx")]


def test_args_and_env_never_kept():
    result = parse_config("Claude Desktop", STDIO_CONFIG)
    text = repr(result)
    assert "secret" not in text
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
    assert set(event["mcp"].keys()) == {"client", "name", "transport", "target"}
    assert event["mcp"] == {
        "client": "Claude Desktop",
        "name": "fs",
        "transport": "stdio",
        "target": "npx",
    }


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
