"""T25: Compose demo services configuration (docker-compose.yaml)."""

from pathlib import Path

from ruamel.yaml import YAML

REPO = Path(__file__).resolve().parents[2]
COMPOSE_PATH = REPO / "docker-compose.yaml"


def test_compose_has_demo_services() -> None:
    # A99 / T25: mock-ai, agent-headless, and traffic-gen exist without profiles, sharing network/hostname as specified.
    yaml = YAML(typ="safe")
    compose = yaml.load(COMPOSE_PATH.read_text(encoding="utf-8"))
    services = compose["services"]

    for name in ("mock-ai", "agent-headless", "traffic-gen"):
        svc = services[name]
        assert "profiles" not in svc

    assert services["traffic-gen"]["network_mode"] == "service:agent-headless"
    assert services["agent-headless"]["hostname"] == "demo-linux-01"


def test_compose_agent_data_on_volume() -> None:
    # A106 / T25 fix round: agent-headless persists /data on named volume demo-agent-data via --data-dir /data.
    yaml = YAML(typ="safe")
    compose = yaml.load(COMPOSE_PATH.read_text(encoding="utf-8"))
    agent_svc = compose["services"]["agent-headless"]

    assert "demo-agent-data" in compose.get("volumes", {})
    volumes = agent_svc.get("volumes", [])
    assert any(
        vol == "demo-agent-data:/data"
        or (isinstance(vol, dict) and vol.get("source") == "demo-agent-data" and vol.get("target") == "/data")
        for vol in volumes
    )

    cmd = agent_svc["command"]
    if isinstance(cmd, str):
        cmd = cmd.split()
    assert any(cmd[i] == "--data-dir" and cmd[i + 1] == "/data" for i in range(len(cmd) - 1))


def test_compose_passes_enroll_code_to_agent() -> None:
    # A108 / T26: agent-headless gets PANOPTICON_ENROLL_CODE from ENROLL_CODE with empty default; demo peers do not.
    yaml = YAML(typ="safe")
    compose = yaml.load(COMPOSE_PATH.read_text(encoding="utf-8"))
    services = compose["services"]

    def _parse_env(raw_env: object) -> dict[str, str | None]:
        if raw_env is None:
            return {}
        if isinstance(raw_env, dict):
            return {str(k): (None if v is None else str(v)) for k, v in raw_env.items()}
        if isinstance(raw_env, list):
            parsed: dict[str, str | None] = {}
            for item in raw_env:
                text = str(item)
                if "=" in text:
                    key, value = text.split("=", 1)
                    parsed[key] = value
                else:
                    parsed[text] = None
            return parsed
        raise AssertionError(f"Unexpected environment format: {type(raw_env).__name__}")

    agent_env = _parse_env(services["agent-headless"].get("environment"))
    assert "PANOPTICON_ENROLL_CODE" in agent_env
    assert str(agent_env["PANOPTICON_ENROLL_CODE"]) == "${ENROLL_CODE:-}"

    for peer in ("mock-ai", "traffic-gen"):
        peer_env = _parse_env(services[peer].get("environment"))
        assert "PANOPTICON_ENROLL_CODE" not in peer_env


# --- T42 ---

import json  # noqa: E402
import sys  # noqa: E402
from datetime import datetime, timezone  # noqa: E402

sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

from panopticon_agent import mcp_scan  # noqa: E402

DEMO_MCP_CONFIG = REPO / "demo" / "mcp-configs" / "cursor-mcp.json"
POLICY_PATH = REPO / "contract" / "examples" / "policy-effective.json"


def test_demo_mcp_config_is_flagged() -> None:
    # T42: mcp_scan on the demo file finds one disallowed server with a secret, and the event validates.
    policy = json.loads(POLICY_PATH.read_text(encoding="utf-8"))
    servers = mcp_scan.scan([("Cursor", DEMO_MCP_CONFIG)], allowed=policy["allowed_mcp_servers"])

    assert len(servers) == 1
    server = servers[0]
    assert server.has_secret is True
    assert server.allowed is False

    event = mcp_scan.mcp_event(
        agent_id="00000000-0000-4000-8000-000000000001",
        policy_version=policy["policy_version"],
        server=server,
        event_id="11111111-2222-4333-8444-555555555555",
        occurred_at=datetime(2026, 11, 17, 12, 0, 0, tzinfo=timezone.utc),
    )
    validator_for("agent-event.schema.json").validate(event)


def test_demo_mcp_config_mounted() -> None:
    # T42: docker-compose.yaml mounts ./demo/mcp-configs/cursor-mcp.json at /root/.cursor/mcp.json read-only.
    yaml = YAML(typ="safe")
    compose = yaml.load(COMPOSE_PATH.read_text(encoding="utf-8"))
    volumes = compose["services"]["agent-headless"].get("volumes", [])

    def _is_ro_mcp_mount(vol: object) -> bool:
        if isinstance(vol, str):
            parts = vol.split(":")
            return (
                len(parts) >= 3
                and parts[0] == "./demo/mcp-configs/cursor-mcp.json"
                and parts[1] == "/root/.cursor/mcp.json"
                and "ro" in parts[2].split(",")
            )
        if isinstance(vol, dict):
            return (
                vol.get("source") == "./demo/mcp-configs/cursor-mcp.json"
                and vol.get("target") == "/root/.cursor/mcp.json"
                and vol.get("read_only") is True
            )
        return False

    assert any(_is_ro_mcp_mount(vol) for vol in volumes)


def test_demo_key_is_not_real() -> None:
    # T42: the fake key in the demo file contains NOT-A-REAL-KEY.
    data = json.loads(DEMO_MCP_CONFIG.read_text(encoding="utf-8"))
    servers = data["mcpServers"]
    assert len(servers) == 1
    entry = next(iter(servers.values()))
    env_values = [v for v in entry.get("env", {}).values() if isinstance(v, str)]
    assert any("NOT-A-REAL-KEY" in v for v in env_values)



DEMO_HOSTS = ["mock-ai", "demo-writer", "demo-translate"]


def test_compose_mock_ai_aliases() -> None:
    # T77 / E174: one mock-ai container answers for three fictional AI tools.
    yaml = YAML(typ="safe")
    services = yaml.load(COMPOSE_PATH.read_text(encoding="utf-8"))["services"]
    nets = services["mock-ai"]["networks"]
    assert isinstance(nets, dict)
    aliases = set(nets["panopticon-net"]["aliases"])
    assert {"demo-writer", "demo-translate"} <= aliases
    assert str(services["mock-ai"]["environment"]["MOCK_AI_HOSTS"]).split() == DEMO_HOSTS
    assert str(services["traffic-gen"]["environment"]["TARGET_HOSTS"]).split() == DEMO_HOSTS


def test_catalog_has_demo_tools() -> None:
    # T77 / E174: the server catalog knows both new tools, unapproved.
    import re
    sql = "\n".join(p.read_text(encoding="utf-8") for p in sorted((REPO / "server" / "migrations").glob("*.sql")))
    for name, host in (("Demo Writing Assistant", "demo-writer"), ("Demo Translator", "demo-translate")):
        assert re.search(rf"\('{name}',\s*ARRAY\['{host}'\],\s*'high',\s*false\)", sql), name


# --- T70 ---

import os  # noqa: E402

TRY_SCRIPT_PATH = REPO / "scripts" / "try.sh"


def test_compose_try_service() -> None:
    # T70: docker-compose.yaml defines try (no profile, network_mode service:agent-headless) and agent-headless publishes only 127.0.0.1:3200:3200 with --local-clients.
    yaml = YAML(typ="safe")
    compose = yaml.load(COMPOSE_PATH.read_text(encoding="utf-8"))
    services = compose["services"]

    assert "try" in services
    try_svc = services["try"]
    assert "profiles" not in try_svc
    assert try_svc.get("network_mode") == "service:agent-headless"

    agent_svc = services["agent-headless"]
    ports = agent_svc.get("ports", [])
    assert len(ports) == 1
    port_entry = ports[0]
    if isinstance(port_entry, str):
        assert port_entry == "127.0.0.1:3200:3200"
    elif isinstance(port_entry, dict):
        assert port_entry.get("host_ip") == "127.0.0.1"
        assert str(port_entry.get("published")) == "3200"
        assert int(port_entry.get("target", 0)) == 3200
    else:
        raise AssertionError(f"Unexpected ports entry format: {port_entry!r}")

    cmd = agent_svc["command"]
    if isinstance(cmd, str):
        cmd = cmd.split()
    assert "--local-clients" in cmd


def test_try_script_uses_try_port() -> None:
    # T70: scripts/try.sh exists, is executable, calls 127.0.0.1:3200, and handles -f.
    assert TRY_SCRIPT_PATH.is_file()
    assert os.access(TRY_SCRIPT_PATH, os.X_OK)
    script_text = TRY_SCRIPT_PATH.read_text(encoding="utf-8")
    assert "127.0.0.1:3200" in script_text
    assert "-f" in script_text


# --- T71 ---


def test_compose_try_has_server_url() -> None:
    # T71: docker-compose.yaml gives the try service SERVER_URL=http://server:8080.
    yaml = YAML(typ="safe")
    compose = yaml.load(COMPOSE_PATH.read_text(encoding="utf-8"))
    raw_env = compose["services"]["try"].get("environment")

    env: dict[str, str | None] = {}
    if isinstance(raw_env, dict):
        env = {str(k): (None if v is None else str(v)) for k, v in raw_env.items()}
    elif isinstance(raw_env, list):
        for item in raw_env:
            text = str(item)
            if "=" in text:
                key, value = text.split("=", 1)
                env[key] = value
            else:
                env[text] = None

    assert env.get("SERVER_URL") == "http://server:8080"

