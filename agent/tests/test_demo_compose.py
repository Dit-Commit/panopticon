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
