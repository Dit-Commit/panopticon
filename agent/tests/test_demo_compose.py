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
