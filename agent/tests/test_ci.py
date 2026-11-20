"""T43: CI workflow for the agent and contract, plus PANOPTICON_TEST_SLOWDOWN timing budgets."""

import time
from pathlib import Path

import pytest
from ruamel.yaml import YAML

import panopticon_agent.proxy_addon as proxy_addon
from . import test_proxy_addon, test_scan

REPO = Path(__file__).resolve().parents[2]
WORKFLOW_PATH = REPO / ".github" / "workflows" / "agent.yml"


def _job_python_versions(job: dict) -> set[str]:
    """Collect configured Python versions from a job's matrix or setup-python steps."""
    versions: set[str] = set()
    matrix = job.get("strategy", {}).get("matrix", {})
    if isinstance(matrix, dict):
        for key in ("python-version", "python"):
            raw = matrix.get(key)
            if isinstance(raw, list):
                versions.update(str(v) for v in raw)
            elif raw is not None:
                versions.add(str(raw))
    for step in job.get("steps", []):
        if not isinstance(step, dict):
            continue
        with_cfg = step.get("with", {})
        if isinstance(with_cfg, dict) and "python-version" in with_cfg:
            val = str(with_cfg["python-version"])
            if "${{" not in val:
                versions.add(val)
    return versions


def _job_runs(job: dict) -> list[str]:
    """Return every shell `run` command in a job's steps."""
    return [
        str(step["run"])
        for step in job.get("steps", [])
        if isinstance(step, dict) and "run" in step
    ]


def _has_slowdown_env(workflow: dict, jobs: dict) -> bool:
    """True if PANOPTICON_TEST_SLOWDOWN=3 is configured in workflow/job/step env or run."""
    env_dicts: list[dict] = []
    if isinstance(workflow.get("env"), dict):
        env_dicts.append(workflow["env"])
    for job in jobs.values():
        if not isinstance(job, dict):
            continue
        if isinstance(job.get("env"), dict):
            env_dicts.append(job["env"])
        for step in job.get("steps", []):
            if isinstance(step, dict):
                if isinstance(step.get("env"), dict):
                    env_dicts.append(step["env"])
                if "PANOPTICON_TEST_SLOWDOWN=3" in str(step.get("run", "")):
                    return True
    return any(str(d.get("PANOPTICON_TEST_SLOWDOWN")) == "3" for d in env_dicts)


# --- T43 ---


def test_workflow_runs_pytest_and_contract() -> None:
    # T43: CI workflow triggers on push/PR to agent/ and contract/ and runs pytest agent/tests and contract/validate.py on 3.12 and 3.14 (mitmproxy>=12 needs 3.12).
    assert WORKFLOW_PATH.is_file()
    workflow = YAML(typ="safe").load(WORKFLOW_PATH.read_text(encoding="utf-8"))
    assert isinstance(workflow, dict)

    triggers = workflow.get("on", workflow.get(True))
    assert isinstance(triggers, dict)
    for event in ("push", "pull_request"):
        assert event in triggers
        paths = triggers[event].get("paths", [])
        assert any(str(p).startswith("agent/") for p in paths)
        assert any(str(p).startswith("contract/") for p in paths)

    jobs = workflow.get("jobs", {})
    assert isinstance(jobs, dict) and jobs

    pytest_versions: set[str] = set()
    contract_versions: set[str] = set()
    all_runs: list[str] = []
    for job in jobs.values():
        if not isinstance(job, dict):
            continue
        versions = _job_python_versions(job)
        runs = _job_runs(job)
        all_runs.extend(runs)
        if any("pytest" in cmd and "agent/tests" in cmd for cmd in runs):
            pytest_versions.update(versions)
        if any("contract/validate.py" in cmd for cmd in runs):
            contract_versions.update(versions)

    assert {"3.12", "3.14"} <= pytest_versions
    assert {"3.12", "3.14"} <= contract_versions
    assert any("agent[test]" in cmd for cmd in all_runs)
    assert all("tier2" not in cmd for cmd in all_runs)
    assert _has_slowdown_env(workflow, jobs)


def test_timing_budget_uses_slowdown(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # T43 / B74: PANOPTICON_TEST_SLOWDOWN=3 scales the budgets from 10 s / 1 s to 30 s / 3 s; unset keeps 10 s / 1 s
    # (raised Fri 20 Nov from 2 s / 250 ms for realistic headroom on a busy laptop).
    def _set_clock_step(step: float) -> None:
        now = 0.0

        def fake_perf_counter() -> float:
            nonlocal now
            val = now
            now += step
            return val

        monkeypatch.setattr(time, "perf_counter", fake_perf_counter)

    monkeypatch.setattr(test_scan, "scan", lambda _text: [])
    monkeypatch.setattr(proxy_addon, "scan", lambda _text: (time.sleep(0.03), [])[1])

    case_idx = 0

    def _next_dir() -> Path:
        nonlocal case_idx
        case_idx += 1
        d = tmp_path / f"case_{case_idx}"
        d.mkdir()
        return d

    monkeypatch.setenv("PANOPTICON_TEST_SLOWDOWN", "3")

    _set_clock_step(29.9)
    test_scan.test_long_zero_width_digit_run_is_fast()
    test_scan.test_long_digit_run_is_fast()

    _set_clock_step(30.0)
    with pytest.raises(AssertionError):
        test_scan.test_long_zero_width_digit_run_is_fast()
    with pytest.raises(AssertionError):
        test_scan.test_long_digit_run_is_fast()

    _set_clock_step(2.99)
    test_proxy_addon.test_event_loop_keeps_ticking_during_scan(_next_dir())

    _set_clock_step(3.0)
    with pytest.raises(AssertionError):
        test_proxy_addon.test_event_loop_keeps_ticking_during_scan(_next_dir())

    monkeypatch.delenv("PANOPTICON_TEST_SLOWDOWN", raising=False)

    _set_clock_step(9.99)
    test_scan.test_long_zero_width_digit_run_is_fast()
    test_scan.test_long_digit_run_is_fast()

    _set_clock_step(10.0)
    with pytest.raises(AssertionError):
        test_scan.test_long_zero_width_digit_run_is_fast()
    with pytest.raises(AssertionError):
        test_scan.test_long_digit_run_is_fast()

    _set_clock_step(0.99)
    test_proxy_addon.test_event_loop_keeps_ticking_during_scan(_next_dir())

    _set_clock_step(1.0)
    with pytest.raises(AssertionError):
        test_proxy_addon.test_event_loop_keeps_ticking_during_scan(_next_dir())
