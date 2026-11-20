# Testing Panopticon on macOS, Linux and Windows

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · **Testing** · [All docs](../README.md#documentation-map)

How to run the whole system on one machine, check that each part behaves as it should, and undo
everything afterwards. Checked on macOS (Apple silicon, Colima) and Ubuntu 24.04 (arm64 VM) on
Thu 19 Nov 2026; the Docker stack and the browser extension also on Windows 11 with Docker Desktop
on Fri 20 Nov.

What runs where:

| Part | Where it runs | Port |
|---|---|---|
| Server, database, dashboard | Docker Compose | `3000` (dashboard + `/api/`) |
| Demo services: `mock-ai`, `agent-headless` (`demo-linux-01`), `traffic-gen` | Docker Compose | none |
| "Try it" page (`try`, in `agent-headless`'s network) | Docker Compose | `3200` (127.0.0.1 only) |
| EDR sensor (`edr`, one-shot `edr-replay`) + `agent-sim`, `edr-mock-ai` | Docker Compose (Linux containers, so also on a Mac) | none |
| Desktop agent | natively on your machine | `8898` PAC, `8899` proxy, `8897` local scan API |
| Browser extension | Chrome / Edge | none |
| Test chat (a fake AI chat page) | Node, natively | `3100` |

**Use `127.0.0.1`, not `localhost`.** Some Docker setups (Colima) publish port 3000 on IPv4 only,
and a browser that tries `localhost` → `::1` first can get "connection refused".

---

## 1. Prerequisites

### macOS

```bash
brew install colima docker docker-compose docker-buildx node   # or Docker Desktop / OrbStack
mkdir -p ~/.docker/cli-plugins
ln -sfn /opt/homebrew/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose
ln -sfn /opt/homebrew/opt/docker-buildx/bin/docker-buildx  ~/.docker/cli-plugins/docker-buildx
colima start --cpu 4 --memory 5 --disk 40 --vm-type vz
```

Python 3.12 or newer for the agent (`python3 --version`).

### Linux (Ubuntu / Debian, GNOME desktop)

```bash
sudo apt install docker.io docker-compose-v2 python3-venv python3-pip git curl nodejs libnss3-tools
sudo usermod -aG docker $USER      # then log out and back in, or Docker says "permission denied"
```

- `libnss3-tools` provides `certutil`. Without it the agent cannot make Chrome or Firefox trust its CA
  (see section 6).
- Docker Compose 2.24 or newer (`docker compose version`). Ubuntu 24.04 ships 2.40.
- The agent's `install` supports GNOME only. On KDE or another desktop, set the proxy by hand.

### Windows (Docker Desktop)

The Docker stack (sections 2, 4 and 5) works on Windows 11 with Docker Desktop. The desktop agent's
`install` is written for Windows but not yet tested on a real Windows machine (see the agent
README's limits), so sections 3 and 6 are for macOS and Linux.

- Install Docker Desktop (WSL 2 backend) and start it before `docker compose up`.
- Run the shell scripts (`scripts/try.sh`, `scripts/try-all.sh`, `scripts/fresh-clone-check.sh`)
  from WSL. They need `curl` and a real `python3`; without Python installed, `python3` on Windows is
  only a Microsoft Store shortcut.
- Keep the clock right (Settings → Time & language → Date & time → **Set time automatically**). The
  browser uses the Windows clock, so a wrong one makes the extension's event times and the
  dashboard's "x min ago" wrong.
- Line endings are handled: `.gitattributes` keeps every file LF, so a fresh clone works even with
  `core.autocrlf=true`.

---

## 2. Start the stack

From the repo root:

```bash
docker compose up -d --build      # first build: about 8 min and ~5 GB (OCR, Presidio, GLiNER + CPU PyTorch)
docker compose ps -a               # 13 services: 12 Up (db, agent-sim healthy); edr-replay runs once and exits, which is normal
curl -s http://127.0.0.1:3000/api/health
# {"status":"ok","db":"ok","version":"0.1.0"}
```

No `.env` is needed; `.env.example` holds the demo defaults. The dashboard is at
**http://127.0.0.1:3000**. Login is on by default: click **Explore as analyst** (or sign in as `analyst` / `analyst-demo`; `reviewer` / `reviewer-demo` can reveal names). `DASHBOARD_LOGIN=off` in `.env` turns it off.

What you should see within a minute:

- **Devices:** about 50 seeded laptops (simulated), `demo-linux-01` (the real agent in a
  container) and the EDR sensors, both as Demo Workstation (E171): the live `edr` (watching the
  scripted `agent-sim`, also on `demo-linux-01`) and `edr-replay` (recorded data, `edr-replay-demo`).
- **Home / Inbox:** events from `traffic-gen`, whose sensitive prompts the real agent blocks.

### Try your own text (no install)

Open **http://127.0.0.1:3200**, type any text or drop a file (up to 900 KB), and press Send. It
goes through the real agent in the `agent-headless` container to the fake AI site, and the page
shows what happened:

| Result | Meaning |
|---|---|
| `blocked` | The agent answered 403; the page shows the company's coach message |
| `redacted` | The AI site got the text with the values replaced, e.g. `[REDACTED:iban_1]`. The page shows **What the AI saw** (the placeholders) and **Answer you got back** (mock-ai's answer with your real values put back by the agent: unredact) |
| `passed` | Sensitive data found, sent on (logged or warned, per the policy) |
| `clean` | Nothing the policy cares about |
| `error` | No answer: is `agent-headless` running? |

The same from a terminal:

```bash
scripts/try.sh "Please refund card 4111 1111 1111 1111"
scripts/try.sh -f invoice.pdf
scripts/try-all.sh          # 15 published test values (every detector, English and Greek), one line each
```

Every try is a real event for `demo-linux-01` (employee Demo Workstation), visible on the
dashboard. Its policy blocks the six tier-1 categories. The **Settings** panel on the same page
changes that policy: mode (Monitor / Warn / Redact / Block), which data counts (the six tier-1
categories, plus names and phone numbers found by Presidio), blocking Mock AI entirely, fail mode
and the coach message; **Reset** puts back the demo default. After **Save** the status line says
"waiting for the agent" until the agent has pulled the new policy (up to about 30 seconds), then
"applied". The same policy is also editable on the dashboard's **Policies** page (Demo
Workstation). With login on, the try page signs in to the dashboard API itself with the demo reviewer account (`TRY_DASHBOARD_USER` / `TRY_DASHBOARD_PASSWORD`). Use published test values (card `4111 1111 1111 1111`, IBAN
`GR16 0110 1250 0000 0001 2300 695`) or made-up ones, never real data.

### One-shot check (what a judge sees)

```bash
scripts/fresh-clone-check.sh            # clones main into a temp folder, builds with no cache, 20 checks
```

It needs ports 3000, 3200, 5432 and 8080 free, so run `docker compose down` first. Expected last line:
`20 passed, 0 failed`. Runs without `sudo` once you are in the `docker` group.

---

## 3. The desktop agent

### Install (once)

```bash
cd agent
python3 -m venv .venv
.venv/bin/pip install -e '.[test]'           # tier 1 DLP
.venv/bin/pip install -e '.[tier2]'          # optional: Presidio names/phones/addresses (large download)
.venv/bin/pip install -e '.[tier3]'          # optional: GLiNER project names/codenames/companies/passwords (~2 GB with torch)
```

### Run it

```bash
.venv/bin/python -m panopticon_agent run --server http://127.0.0.1:3000 \
  --extension-id gjbpdfbnbnopdpabinalmnokgomgdpoi
```

Expected start-up lines:

```
tier 2 ready                      (or "tier 1 only" without the tier2 extra)
tier 3 ready                      (only with the tier3 extra; the first start downloads the model)
PAC on http://127.0.0.1:8898/proxy.pac
registered as agent <uuid>
policy version <n> in use
proxy on 127.0.0.1:8899
```

`--extension-id` allows that extension to call the agent's local scan API on `:8897`. The ID is fixed
by the key in `extension/manifest.json`. (The current extension scans in the page itself and does not
call this API yet; `clipctl` does, with `--local-clients`.) On a machine with no display (a server or VM), you also get
`no tray icon: running headless`, which is expected.

### Check it without changing any system setting

In a second terminal:

```bash
curl -x http://127.0.0.1:8899 --cacert ~/.mitmproxy/mitmproxy-ca-cert.pem \
  https://api.openai.com/v1/chat/completions -H 'content-type: application/json' \
  -d '{"messages":[{"role":"user","content":"my card is 4111 1111 1111 1111"}]}'
```

| Where | Expected |
|---|---|
| Agent terminal | `[OpenAI API] POST api.openai.com -> warned {'credit_card': 1}`. With the demo policy (`mode: warn`) it is `warned`; after you set **Block** (section 5) it is `blocked`. |
| curl | the provider's own answer (`401`, there is no API key) when warned; an error shaped like the provider's when blocked (T47). |
| Dashboard | your machine's hostname under **Devices**; a `dlp_match` event with snippet `**** **** **** 1111` (never the full number) and a new alert. |

Prompts without sensitive data are logged as `ai_access` with `{}`. Non-AI hosts are never decrypted.

---

## 4. The browser extension

The easy way, as a judge would, without the repo:

1. Open **http://127.0.0.1:3000/extension** (dock menu **⋯** → **Browser extension**) and download
   `panopticon-extension.zip`; unzip it.
2. `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick the unzipped folder.
3. Reload the dashboard tab. It shows **Installed**. Enter `netemployee7@example.com` (a seeded
   employee) and click **Connect this browser**. No address to type: the extension uses the page's
   own. (With login on, the default, people are pseudonyms, so the page can't suggest an email; a
   reviewer can reveal one on **People**.)
4. **Connected as …** appears, and **Enrolled browsers** (same page) and **Devices** show a
   `browser-…` sensor.

By hand, from the repo: **Load unpacked** → pick `extension/`; on the options page that opens:
server **`http://127.0.0.1:3000`**, email `netemployee7@example.com` (any seeded employee) →
**Save and enroll**. The toolbar badge clears when it's enrolled.

Start the test chat:

```bash
node dev/test-chat/serve.mjs        # http://127.0.0.1:3100
```

---

## 5. The loop to demo: detect → alert → tighten → enforce

1. **Detect:** on http://127.0.0.1:3100, press **IBAN**, then Enter. A banner shows the policy's
   decision.
2. **Alert:** within about 5 s the event is on **Home** and **Logs**, and in **Inbox** if it is high
   or critical.
3. **Tighten:** on **Policies**, set that employee's department to **Block** and save.
4. **Enforce:** within about 30 s (the badge title shows the new policy version), the same paste is
   blocked. The agent picks up the new version at its next heartbeat as well.

---

## 6. Real browsers, real AI sites and command-line tools (`install`)

`install` changes system settings so that every browser and terminal goes through the agent. Run it
only on a machine where you are happy to do that, and undo it with `uninstall`.

```bash
cd agent
.venv/bin/python -m panopticon_agent install            # add --service to also start it at login
```

Run the agent (section 3) as well, unless you used `--service`.

### What `install` changes

| | macOS | Linux (GNOME) |
|---|---|---|
| Proxy | auto-proxy URL `http://127.0.0.1:8898/proxy.pac` on every network service (`networksetup`) | `gsettings org.gnome.system.proxy` mode `auto` + the PAC URL |
| CA (the agent's mitmproxy certificate) | trusted in your login keychain (a password dialog) | added to Chrome's store `~/.pki/nssdb` with `certutil` |
| Firefox | `user.js` line `security.enterprise_roots.enabled` (uses the keychain) | **see "Linux: Firefox" below** |
| Command-line tools | `launchctl setenv` + a block in `~/.zprofile` | `~/.config/environment.d/panopticon.conf` + a block in `~/.profile` |
| `--service` | launchd agent `~/Library/LaunchAgents/gr.panopticon.agent.plist`, log in the data folder (`service.log`) | systemd user unit `panopticon-agent.service`, log via `journalctl --user -u panopticon-agent` |
| Data folder | `~/Library/Application Support/Panopticon` | `~/.local/share/panopticon` |

The command-line variables are `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, and a CA bundle in
`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS`.
**Open a new terminal (on Linux: log out and in) after `install`**: a terminal opened before it does
not have them, and its traffic skips the proxy.

### What to try

| Test | Expected |
|---|---|
| Chrome / Safari / Edge: paste `4111 1111 1111 1111` into ChatGPT, Claude or Gemini | warned or blocked per policy; event on the dashboard |
| A new terminal: the curl from section 3 **without** `-x` and `--cacert` | caught the same way |
| Python `requests` / `urllib`, Node in a new terminal | caught the same way (checked on Ubuntu) |
| `curl https://github.com` in a new terminal | `200`, nothing in the agent log (not an AI host, not decrypted) |
| Chrome with the extension enrolled | each prompt reported once, not twice (T40) |
| Ctrl-C in the agent terminal | exits within a second or two |

### Linux: Firefox

Ubuntu installs Firefox as a **snap**, which keeps its own certificate store. `install` adds the CA
there too (snap, Flatpak and classic profiles; T67), so restart Firefox after `install`. If Firefox
still refuses the proxy's certificate, the agent logs `Client TLS handshake failed ... unknown ca`,
the prompt never reaches the scanner, and **nothing is logged**. Then add it by hand and restart
Firefox:

```bash
certutil -d sql:$(ls -d ~/snap/firefox/common/.mozilla/firefox/*.default* | head -1) \
  -A -t "C,," -n Panopticon -i ~/.mitmproxy/mitmproxy-ca-cert.pem
```

(Classic Firefox: `~/.mozilla/firefox/<profile>`. Flatpak: `~/.var/app/org.mozilla.firefox/.mozilla/firefox/<profile>`.)

### Undo

```bash
.venv/bin/python -m panopticon_agent uninstall
```

Check: macOS `scutil --proxy` shows `ProxyAutoConfigEnable : 0` and "mitmproxy" is gone from
Keychain Access; Linux `gsettings get org.gnome.system.proxy mode` is back to what it was
(usually `'none'`) and `certutil -d sql:$HOME/.pki/nssdb -L` no longer lists `Panopticon`.

---

## 7. Automated tests

```bash
# agent (from agent/)
.venv/bin/python -m pytest -q
# under load (a VM, other builds running) the timing tests need more slack; CI uses 3
PANOPTICON_TEST_SLOWDOWN=3 .venv/bin/python -m pytest -q

# extension (Node 22+)
cd extension && node --test "tests/*.test.mjs"

# red team: ~490 obfuscated variants against the agent's DLP
python3 redteam/run.py
python3 redteam/run.py --regress     # re-runs all 759 recorded attacks; exits 1 while any still gets through (27 today)
```

The two PAC tests in `agent/tests/test_pac.py` run the PAC file in Node; without Node they are
skipped.

---

## 8. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Browser can't open `http://localhost:3000` | port published on IPv4 only (Colima) | use `http://127.0.0.1:3000` |
| Extension won't enroll | same, or the address permission was refused | server `http://127.0.0.1:3000`; click **Allow** |
| `permission denied ... docker.sock` (Linux) | not in the `docker` group yet | `sudo usermod -aG docker $USER`, log out and in |
| `install: certutil not found` (Linux) | `libnss3-tools` missing; the proxy was already set | `sudo apt install libnss3-tools`, run `install` again |
| `install: gsettings get failed` (Linux) | not a GNOME session (server, KDE, SSH without a session bus) | GNOME only; set the proxy by hand elsewhere |
| Firefox on Linux: prompts not logged, `unknown ca` in the agent log | snap Firefox doesn't trust the CA | the `certutil` command in section 6 |
| Browser: certificate errors on AI sites | the CA isn't trusted (install failed half-way) | fix the problem `install` printed and run it again, or `uninstall` |
| A terminal's tools aren't caught | it was open before `install` | open a new terminal; on Linux log out and in |
| `agent: register: no answer (URLError)` | server not reachable | `docker compose ps`; `--server http://127.0.0.1:3000` |
| Agent can't start: port 8898/8899 in use | another agent (a service, a VM forwarding ports, an earlier run) | `uninstall` the service / stop the other one (`lsof -nP -iTCP:8899`) |
| Timing tests fail on a slow machine | budgets are real-time | `PANOPTICON_TEST_SLOWDOWN=3` |
| After a rebuild, every try is `error` and traffic-gen logs `502`; the agent logs `Server TLS handshake failed ... self-signed certificate` | a recreated `mock-ai` made a new certificate, and the running agent still trusts the old one | `docker compose up -d --force-recreate agent-headless try traffic-gen` (`try` and `traffic-gen` share the agent's network, so they go with it). A fresh `docker compose up` never hits this |

---

## 9. Stop everything

```bash
# Ctrl-C the agent and the test chat
cd agent && .venv/bin/python -m panopticon_agent uninstall   # only if you ran install
docker compose down            # keeps the database; add -v to wipe it
colima stop                    # macOS with Colima
```

---

## Appendix: a throwaway Ubuntu VM on a Mac

To test the Linux behaviour without a Linux machine (how the Ubuntu results above were made):

```bash
brew install lima
limactl start --name=ubu --cpus=4 --memory=4 --disk=40 --tty=false template:ubuntu-24.04
limactl shell ubu        # then follow sections 1–7 inside it
```

- Lima forwards the VM's listening ports to the Mac, so a VM agent holds `8898`/`8899` on the Mac
  too. Stop Colima before starting the VM (both want port 3000), and stop the VM (`limactl stop ubu`)
  before running the agent on the Mac.
- Snap apps (Firefox) don't run for Lima's default user, whose home folder isn't under `/home`.
  Create a normal user (`sudo useradd -m tester`) and test Firefox as that user.
- The VM has no desktop, so there is no tray icon; `install` needs
  `sudo apt install libglib2.0-bin gsettings-desktop-schemas dconf-gsettings-backend dbus-x11` and a
  session bus (`dbus-run-session -- bash`).
