# Build notes: will a judge's fresh clone start?

For the team meeting, Wed 18 evening. Sources: a read-only Codex review of a fresh checkout of `main` (Wed 18 13:16, `.advisor/reviews/codex-freshclone/review.md`; it read every folder, changed nothing, ran no builds or containers) and our own acceptance runs. The judges run `git clone` then `docker compose up --build` on Linux; if that fails, the submission is void.

## Verdict

**A fresh clone will probably build and start** on a current Docker Engine and Compose, with port 3000 free. Confidence: **medium**. No unconditional blocker found in the tracked build inputs. The earlier `dashboard/package-lock.json` MSW problem (Tue 17) is fixed.

What we have actually run (not just read):

| Run | Commit | Result |
|---|---|---|
| `accept-main-3` (advisor, fresh clone in the `compose-test` VM) | e32619b, Wed 18 ~01:00 | Default stack ACCEPTED in 61 s; `--profile ebpf` picked Tracee; block / stop / thaw worked. 3 "error" lines were sensor register retries while the server started |
| `docker compose config` | Docker 29.1.3, Compose 2.40.3 | Configuration resolves, EDR services included |

**Not yet run:** a cold build (`--no-cache`) of today's `main`, and anything on arm64. Plan: fresh-clone acceptance, default and ebpf, on the final `main` on **Thu 19 before the freeze**.

## Blockers if the judge's machine differs from ours

| # | Trigger | Why it fails | Fix | Owner |
|---|---|---|---|---|
| 1 | **Compose older than 2.24** | The root file uses `include` (needs 2.20+) and `env_file: required: false` (needs 2.24+). An older Compose rejects the file before building | State **"Docker Compose 2.24 or newer"** in the root README; check `docker compose version` | Whoever owns the root README / compose |
| 2 | **Go toolchain** (unverified) | `server/go.mod` asks for Go 1.26.10; the floating `golang:1.26` image must supply it, or the build must download a toolchain. If neither works, `go mod download` stops the build | Pin a builder image that already has Go >= 1.26.10 | Server owner |
| 3 | **Port 3000 busy** | Docker can't publish the dashboard port | Free port 3000 before the run (say so in the README) | Team (README) |

## Likely problems (not fatal, worth knowing)

- **Cold Python build is the main reproducibility risk.** The agent image installs Tier 2 on every cold build; most Python dependencies use version ranges, and two spaCy wheels come straight from GitHub. A resolver change or a missing native wheel (arm64) could break the slim-image build. The TLS mock fails its build on purpose if `openssl` disappears from `python:3.12-slim`. Owner: agent / network layer.
- **Dashboard lockfile is consistent** (dependency maps match `package.json`; native Rolldown, Tailwind and Lightning CSS entries exist for Linux amd64 and arm64). Vite and MSW need Node >= 22.12. `npm ci` and `tsc -b && vite build` still need a real run. Owner: Steve.
- **Start order.** Postgres's healthcheck runs inside its container; Go retries the DB for up to 30 s and serves HTTP only after migrations and seeding. nginx and the headless agent only wait for container start, so early requests can get **502** and sensors retry registration. Harmless, but the first minute of logs looks noisy.
- **EDR depends on the judge's container security policy.** `agent-sim` and `edr` share a PID namespace and UID 1000; we measured `/proc/<pid>/fd`, `exe` and `environ` access with that layout. A stricter runtime (rootless Docker, strict seccomp/AppArmor) could deny it; EDR then runs degraded but the stack still starts. Owner: Marios.
- **Build context.** `.env` variants aren't excluded from the root EDR build context. The Dockerfiles copy explicit paths, so nothing is embedded, but any local `.env` is sent to the builder.

## Privileges and secrets

- **Default run passes our three rules** (no `privileged`, no `cap_add`, no `pid: host`).
- `EDR_PID_MODE=host` (T39c) switches `edr` to the host PID namespace even without the `ebpf` profile. It's opt-in (an environment variable a judge won't set) and documented in `edr/README.md`; tidier would be to move it into the ebpf opt-in only. Low priority. Owner: Marios.
- **No real secret found** in tracked files: `.env.example` is the only `.env` file; the HMAC value and bcrypt entries are labelled demo material; the Cursor MCP config has a deliberately fake key; the TLS mock makes its key at runtime. (Pattern check of tracked files; git history not checked.)
- **The demo is open to anyone who can reach port 3000:** it binds all interfaces, and dashboard login and enrollment codes are off by default (D3, D4). Fine for judging; say so in the README.

## The `ebpf` profile (opt-in)

- The four capabilities (`SYS_ADMIN`, `SYS_RESOURCE`, `NET_ADMIN`, `SYSLOG`) are each explained in `edr/README.md`, measured on Ubuntu 24.04 / kernel 6.8 with Tracee 0.24.1. Other kernels: unverified (and Dimitris's 7.3.1 CachyOS dropped `security_file_open` events).
- **Confirmed startup race (EDR, Marios):** `edr` picks its event source once at start. If `/out/tracee.ndjson` doesn't exist yet, it picks `/proc` and stays there even when Tracee starts seconds later. In the other direction, a stale file from an earlier run makes it pick Tracee with nothing writing. Fix **T62** (decided Wed 18): ignore a Tracee file older than ~2 min; wait up to 15 s for it only when asked (`EDR_TRACEE_WAIT_S=15` in the ebpf command), so the default stack is unchanged. Our acceptance runs didn't hit the race.
- **README command is wrong for the full stack (EDR, Marios):** `docker compose -f edr/compose.yaml --profile ebpf up --build` starts only the EDR services, which report to `server:8080`. It should be **`docker compose --profile ebpf up --build` from the repo root**, plus how to check the chosen source and how to clear stale Tracee output (`down -v`).
- The root README has no quickstart and no link to the EDR README.

## What a judge sees in the first minute

- A cold run may spend the whole first minute (or more) pulling and building: the agent downloads Tier 2 models, the dashboard runs `npm ci` and a production build.
- Then nginx serves the app on `:3000` with the API under `/api/`, including direct routes like `/alerts`. The dashboard shows seeded data at once (51 employees, 45 endpoints marked simulated), because seeding finishes before Go listens.
- Live activity follows: migration and seed logs, maybe registration retries, traffic-gen waiting for its proxy (a line every 2 s), then prompts 5 s apart. EDR logs that it picked `/proc`. Its polling can miss very short-lived processes, so EDR alerts in the first minute are not guaranteed.

## How to check it ourselves (Thu 19)

On a clean Linux VM, in the foreground:

```bash
docker version
docker compose version          # must be >= 2.24
uname -m
git clone https://github.com/Dit-Commit/panopticon.git
cd panopticon
test ! -e .env
docker compose config --quiet
docker compose config --services
docker compose up --build
```

In a second terminal, during the first minute after the containers start, then open `http://localhost:3000` (Overview populates, `/alerts` works on direct navigation, `demo-linux-01` shows blocked events):

```bash
docker compose ps -a
docker compose logs --since 60s --tail 150
curl -fsS http://localhost:3000/api/health
curl -fsS http://localhost:3000/api/session
curl -fsS http://localhost:3000/api/overview
curl -fsS 'http://localhost:3000/api/events?q=demo-linux-01&action_taken=blocked&limit=10'
docker compose exec -T edr cat /proc/1/comm
docker compose exec -T edr readlink /proc/1/exe
```

Cache-free check (stop the foreground stack first so port 3000 is free):

```bash
docker compose down
bash scripts/fresh-clone-check.sh https://github.com/Dit-Commit/panopticon.git --branch main
```

`ebpf` profile, in a separate Compose project so an old Tracee file can't hide the race. Check that EDR picks Tracee, the output file grows and `/api/health` still answers; if EDR picked `/proc`, restart only `edr` after the file exists and check its source log again:

```bash
uname -r
test -r /sys/kernel/btf/vmlinux && echo 'Kernel BTF is readable'
docker buildx imagetools inspect aquasec/tracee:0.24.1
docker compose -p panopticon-ebpf --profile ebpf config --quiet
docker compose -p panopticon-ebpf --profile ebpf up -d --build
docker compose -p panopticon-ebpf --profile ebpf ps -a
docker compose -p panopticon-ebpf --profile ebpf logs --tail 120 tracee edr
docker compose -p panopticon-ebpf exec -T edr stat -c '%s bytes' /out/tracee.ndjson
curl -fsS http://localhost:3000/api/health
```

## To bring up in the meeting

1. Root README: Compose >= 2.24, port 3000 free, a quickstart, a link to `edr/README.md`, "demo has no login by default". Who owns it?
2. Server owner: pin the Go builder image (>= 1.26.10).
3. Agent owner: is the cold Tier 2 build reproducible? Consider pinning versions or vendoring the spaCy wheels.
4. Who runs the Thursday fresh-clone check, on which machine, and is anyone testing arm64?
5. EDR (Marios): T62 source race (decided, opt-in wait), the ebpf README command, `EDR_PID_MODE` (keep or move).
