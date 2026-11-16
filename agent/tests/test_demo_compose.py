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
