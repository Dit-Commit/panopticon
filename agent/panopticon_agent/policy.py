"""Decides log / warn / redact / block from the cached effective policy. Pure function."""

MODE_TO_ACTION = {
    "monitor": "logged",
    "warn": "warned",
    "redaact": "redacted",
    "block": "blocked",
}

def decide(policy: dict, ai_tool: str | None, categories: list[str], scan_failed: bool = False) -> str:
    # Rule 1: the AI tool itself is banned
    if ai_tool in policy["blocked_ai_tools"]:
        return "blocked"

    # Rule 2: we couldn't scan the content
    if scan_failed:
        if policy["fail_mode"] == "closed":
            return "blocked"
        return "logged"

    # Rule 3: we found sensitive data the policy cares about
    for category in categories:
        if category in policy["dlp_categories"]:
            return MODE_TO_ACTION[policy["mode"]]

    # Rule 4: nothing wrong happened
    return "logged"
