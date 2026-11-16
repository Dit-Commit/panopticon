"""The `mitmdump -s` dev run of the proxy addon (A41, moved here from proxy_addon.py by A109).

Run from agent/ (Evgenii does the live runs, AGENTS.md):
    mitmdump --listen-host 127.0.0.1 -p 8899 --flow-detail 0 -s panopticon_agent/dev_addon.py

It builds one PanopticonAddon with the contract example policy (A10), no sync and no
outbox, so it only logs. mitmdump reads the module-level `addons` list.

Why it is its own module: building that addon reads contract/examples/policy-effective.json,
which exists only in a repo checkout. In proxy_addon.py that read ran on every import
and crashed the installed agent (T27). Nothing in the package imports this module, so
the read happens only when mitmdump loads it (or a test imports it).

How mitmdump loads it (mitmproxy 12.3.1, mitmproxy/addons/script.py, load_script): the
file is run as a stand-alone module named "__mitmproxy_script__.dev_addon", not as part
of the panopticon_agent package, with its own folder put first on sys.path while it
loads. So the import below finds panopticon_agent the usual way, from the installed
package (the venv's editable install, AGENTS.md "Commands"), and a relative import
would fail. Checked (T27): read in the source, and load_script("panopticon_agent/dev_addon.py")
called from agent/ in the venv gives a module with one PanopticonAddon in `addons`.
mitmdump itself was not started (AGENTS.md); Evgenii's live run is still to do. Sure
for the loader; the full mitmdump run is unverified.
"""
import json

from panopticon_agent.proxy_addon import EXAMPLE_POLICY_FILE, PanopticonAddon


def _dev_addon() -> PanopticonAddon:
    """`mitmdump -s` run (A41): the example policy, no sync, no outbox, logs only."""
    policy = json.loads(EXAMPLE_POLICY_FILE.read_text(encoding="utf-8"))
    return PanopticonAddon(sync=None, outbox=None, fallback_policy=policy)


addons = [_dev_addon()]
