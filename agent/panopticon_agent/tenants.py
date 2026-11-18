"""Company vs personal accounts: tenant-restriction headers (T54).

The big AI providers let a proxy name the company's own tenant in a request header
and refuse sign-ins to any other (architecture doc, "Company accounts"). The policy
says, per AI tool, which header and which value (policy["tenants"], contract
policy.schema.json tenant_map). This module holds the pure parts:

- tenant_for(policy, tool): the {"header", "value"} pair for a tool, or None.
- set_tenant_header(headers, tenant): remove every copy the client sent, set ours once.
- is_tenant_refusal(header, status, body): did the provider whose header we set
  refuse the request because of it? Only that provider's error code counts (A143).

Why it is built this way:
- Overwrite, never append (architecture doc): Claude rejects a request that carries
  the header twice, and overwriting stops an employee from adding their own header
  to pick another tenant.
- Only the status code and the error code are read from a refusal; the body is never
  kept, logged or put into an event (AGENTS.md, "Data and privacy").
- The proxy (proxy_addon.py) keeps the outcome per tool and puts it into the events
  as `account`; events.py only carries the field.
"""

import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

# contract/schemas/policy.schema.json, tenant_map: header pattern ^[A-Za-z0-9-]{1,64}$,
# value 1-512 characters. Checked again here because the policy can also come from a
# local fallback file; a header we can't set safely is skipped. Sure (contract).
HEADER_NAME = re.compile(r"[A-Za-z0-9-]{1,64}")
MAX_VALUE = 512
# A143: the value must be printable ASCII (space to "~"). A control character (CR,
# LF, ...) could split the header, and HTTP header values are ASCII; anything else is
# never set. Our own rule; the contract doesn't forbid them. Sure (decided).
PRINTABLE_ASCII = re.compile(r"[\x20-\x7e]+")

# The refusal error codes, per tenant header (lowercase), A143: a refusal counts only
# from the provider whose header we set. Claude: error_code
# "tenant_restriction_violation" (architecture doc, "Company accounts" table). Where
# the key sits in the JSON is not documented there, so both the top level and inside
# "error" are checked. Unverified against a live Claude response. Google's and
# ChatGPT's refusals are not machine-readable as far as documented; they are left out
# until the smoke run shows real answers.
TENANT_ERROR_CODES: dict[str, frozenset[str]] = {
    "anthropic-allowed-org-ids": frozenset({"tenant_restriction_violation"}),
}

# Refusals come as client errors (Claude: an error response; 403 assumed, unverified).
# Any 4xx with the error code counts; nothing else is read.
REFUSAL_STATUS = range(400, 500)


def tenant_for(policy: dict, tool: str) -> dict | None:
    """The policy's {"header", "value"} for this AI tool, or None.

    None when the policy has no tenants (missing or null, contract: "none"), the tool
    isn't listed, or the entry isn't a header we can set safely.
    """
    tenants = policy.get("tenants")
    if not isinstance(tenants, dict):
        return None
    entry = tenants.get(tool)
    if not isinstance(entry, dict):
        return None
    header = entry.get("header")
    value = entry.get("value")
    if not isinstance(header, str) or not HEADER_NAME.fullmatch(header):
        logger.warning("[%s] tenant header skipped: bad header name", tool)
        return None
    if (not isinstance(value, str) or len(value) > MAX_VALUE
            or not PRINTABLE_ASCII.fullmatch(value)):
        logger.warning("[%s] tenant header skipped: bad value", tool)
        return None
    return {"header": header, "value": value}


def set_tenant_header(headers: Any, tenant: dict) -> None:
    """Remove every copy of the tenant header the client sent, then set ours once.

    headers is mitmproxy's Headers: names are case-insensitive, `del` removes all
    copies and assignment sets a single one (mitmproxy 12.3.1, checked by the T54
    tests: a client's "Anthropic-Allowed-Org-Ids" is gone and ours is the only value).
    """
    name = tenant["header"]
    if name in headers:
        del headers[name]
    headers[name] = tenant["value"]


def is_tenant_refusal(header: str, status: int, body: bytes | None) -> bool:
    """True if this response is the provider refusing our tenant header.

    header is the tenant header we set on the request; only the error codes of that
    provider count (TENANT_ERROR_CODES, A143), so a header with no known codes never
    gives a refusal. Reads only the status code and the JSON error code; anything that
    isn't JSON, or has no such code, is not a refusal. Never raises.
    """
    codes_for = TENANT_ERROR_CODES.get(header.lower())
    if codes_for is None or status not in REFUSAL_STATUS or not body:
        return False
    try:
        data = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return False
    if not isinstance(data, dict):
        return False
    codes = [data.get("error_code")]
    error = data.get("error")
    if isinstance(error, dict):
        codes.append(error.get("error_code"))
    return any(isinstance(c, str) and c in codes_for for c in codes)
