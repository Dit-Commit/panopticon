"""Check every example against its schema.

Run from the repo root:   python contract/validate.py
Needs:                    pip install jsonschema
Run it in CI. If it fails, someone changed a schema or an example without the other.
Agent and server tests can import validator_for() to check their own payloads.
"""
import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

HERE = Path(__file__).parent
BASE = "https://sentinel.example/schemas/"

# example file -> (schema file, JSON pointer inside it, or "" for the root)
CASES = {
    "register-request.agent.json":     ("register-request.schema.json", ""),
    "agent-event.mcp-server.json":     ("agent-event.schema.json", ""),
    "register-request.extension.json": ("register-request.schema.json", ""),
    "register-request.edr.json":       ("register-request.schema.json", ""),
    "register-response.json":          ("register-response.schema.json", ""),
    "heartbeat-request.json":          ("heartbeat.schema.json", "/$defs/request"),
    "heartbeat-response.json":         ("heartbeat.schema.json", "/$defs/response"),
    "events-batch-request.json":       ("events-batch.schema.json", "/$defs/request"),
    "events-batch-response.json":      ("events-batch.schema.json", "/$defs/response"),
    "policy-effective.json":           ("policy.schema.json", "/$defs/effective"),
    "fingerprints.json":               ("fingerprints.schema.json", "/$defs/set"),
    "policy-create-request.json":      ("policy.schema.json", "/$defs/create_request"),
    "policy-update-request.json":      ("policy.schema.json", "/$defs/update_request"),
    "overview.json":                   ("dashboard.schema.json", "/$defs/overview"),
    "events-page.json":                ("dashboard.schema.json", "/$defs/event_page"),
    "alerts.json":                     ("dashboard.schema.json", "/$defs/alert_list"),
    "alert-update-request.json":       ("dashboard.schema.json", "/$defs/alert_update_request"),
    "timeseries.json":                 ("dashboard.schema.json", "/$defs/timeseries"),
    "breakdown.department.json":       ("dashboard.schema.json", "/$defs/breakdown"),
    "breakdown.ai_tool.json":          ("dashboard.schema.json", "/$defs/breakdown"),
    "employee-detail.json":            ("dashboard.schema.json", "/$defs/employee_detail"),
    "ai-tool-update-request.json":     ("dashboard.schema.json", "/$defs/ai_tool_update_request"),
    "departments.json":                ("dashboard.schema.json", "/$defs/department_list"),
    "health.json":                     ("dashboard.schema.json", "/$defs/health"),
    "error.json":                      ("common.schema.json", "/$defs/error"),
    "alert-webhook.json":              ("alert-webhook.schema.json", ""),
    "login-request.json":              ("dashboard.schema.json", "/$defs/login_request"),
    "session.json":                    ("dashboard.schema.json", "/$defs/session"),
    "employee-reveal.json":            ("dashboard.schema.json", "/$defs/employee_reveal"),
    "reveal-request.json":             ("dashboard.schema.json", "/$defs/reveal_request"),
    "employee-export.json":            ("dashboard.schema.json", "/$defs/employee_export"),
    "employee-erase-request.json":     ("dashboard.schema.json", "/$defs/employee_erase_request"),
    "employee-erase-result.json":      ("dashboard.schema.json", "/$defs/employee_erase_result"),
    "audit-log.json":                  ("dashboard.schema.json", "/$defs/audit_page"),
}
# examples that are arrays of one schema each
LISTS = {
    "policies.json":  ("policy.schema.json", "/$defs/record"),
    "employees.json": ("dashboard.schema.json", "/$defs/employee"),
    "agents.json":    ("dashboard.schema.json", "/$defs/endpoint"),
    "ai-tools.json":  ("dashboard.schema.json", "/$defs/ai_tool"),
    "mcp-servers.json": ("dashboard.schema.json", "/$defs/mcp_server"),
}


def _registry():
    resources = []
    for path in (HERE / "schemas").glob("*.schema.json"):
        resources.append((BASE + path.name, Resource.from_contents(json.loads(path.read_text()))))
    return Registry().with_resources(resources)


REGISTRY = _registry()


def validator_for(schema_file, pointer=""):
    return Draft202012Validator({"$ref": BASE + schema_file + "#" + pointer},
                                registry=REGISTRY, format_checker=FormatChecker())


def main():
    failures = 0
    for path in (HERE / "schemas").glob("*.schema.json"):
        Draft202012Validator.check_schema(json.loads(path.read_text()))
    jobs = [(name, s, p, False) for name, (s, p) in CASES.items()] + \
           [(name, s, p, True) for name, (s, p) in LISTS.items()]
    covered = {j[0] for j in jobs}
    for extra in sorted(p.name for p in (HERE / "examples").glob("*.json")):
        if extra not in covered:
            print(f"WARN  {extra}: no schema mapped in validate.py")
    for name, schema_file, pointer, is_list in jobs:
        data = json.loads((HERE / "examples" / name).read_text())
        v = validator_for(schema_file, pointer)
        items = data if is_list else [data]
        errs = [e for item in items for e in v.iter_errors(item)]
        if errs:
            failures += 1
            print(f"FAIL  {name}")
            for e in errs[:5]:
                print(f"      {'/'.join(map(str, e.absolute_path)) or '(root)'}: {e.message[:200]}")
        else:
            print(f"ok    {name}")
    print(f"\n{len(jobs) - failures}/{len(jobs)} examples valid")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
