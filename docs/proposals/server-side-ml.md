# Proposal: run the ML tiers on a company server, not on every laptop

<!-- nav -->
[Overview](../../README.md) · [Desktop agent](../../agent/README.md) · [Extension](../../extension/README.md) · [EDR](../../edr/README.md) · [Server](../../server/README.md) · [Dashboard](../../dashboard/README.md) · [Contract](../../contract/README.md) · [Testing](../../docs/TESTING.md) · [All docs](../../README.md#documentation-map)

Status: **proposal, not built** (Fri 20 Nov). Needs decisions from the agent owner (Evgenii), the
server owner and the contract process before any code.

## The problem

Every laptop that runs tiers 2 and 3 carries the models itself (measured, see
[`agent/README.md`](../../agent/README.md#resource-use-and-how-to-choose-the-tiers)):

| On each laptop | RAM | Download |
|---|---|---|
| Agent + tier 1 | ~55 MB | small |
| + tier 2 (Presidio, spaCy) | ~510 MB | a few hundred MB |
| + tier 3 (GLiNER, PyTorch) | ~1.9 GB | ~2.5 GB |

On a fleet of 8 GB laptops, 1.9 GB per machine for one security tool is too much, and every model
update means a 2.5 GB download to every machine.

## The idea

Keep tier 1 on the laptop (55 MB, milliseconds, no model). Run tiers 2 and 3 **once**, in a model
service on the company's own server, next to the Panopticon server. Laptops send text there only
when the policy needs a tier-2 or tier-3 category, and get back only positions and categories.

```
 Laptop (agent, ~55 MB)                              Company server (on premises, not a cloud AI)
 ┌─────────────────────────────────────┐            ┌──────────────────────────────────────────┐
 │ proxy → extract → tier 1 (local)    │            │ dlp-models  (new container)               │
 │        │                             │  HTTPS     │   tier 2: Presidio + spaCy EN/GR          │
 │        └─ policy needs names /        ├──────────► │   tier 3: GLiNER (8-bit ONNX)             │
 │           codenames? send the text   │  token     │   in memory only: no disk, no log, no DB  │
 │           (head + tail, ≤ 4,000 ch)  │ ◄──────────┤   answers: [{category, start, end}]       │
 │        ▼                             │  spans     └──────────────────────────────────────────┘
 │ policy.decide → redact (placeholders │                     scaled by CPU count, one per site
 │ and unredact stay on the laptop)     │
 └─────────────────────────────────────┘
```

What stays exactly as today:

- Tier 1 always runs locally, so cards, IBANs, ΑΦΜ, ΑΜΚΑ, keys and emails never depend on the network.
- Redaction, the placeholder map and unredact happen on the laptop. The model service never sees
  the AI's answer and never learns which values were replaced.
- Events to the Panopticon server are unchanged: categories, counts, masked snippet, keyed hash.

## Modes (a policy setting, per company, department or employee)

| Mode | Tiers 2 and 3 run | For |
|---|---|---|
| `local` (today) | on the laptop, if installed | strong machines, offline work, strictest privacy |
| `remote` | on the model service | thin laptops, VDI, large fleets |
| `auto` | on the model service; on the laptop if it is unreachable and the tiers are installed; else tier 1 only | the default once built |

If the service is down or slow (timeout about 1.5 s), the prompt is not held: tier 1's result
stands and `fail_mode` decides only for what tier 1 couldn't read, as today. An event records that
tiers 2 and 3 were skipped, so the dashboard can show coverage gaps.

## Privacy: the one real change

Today's rule is **"raw content never leaves the machine"** (`agent/AGENTS.md`). In `remote` and
`auto` modes, prompt text leaves the laptop, to the company's own server. That is a deliberate
change, and it must be visible:

- **Where:** only to the company's own model service, inside its network, run by the same people
  who run the Panopticon server. Never to a third party or a cloud AI.
- **What:** only the text of requests to AI sites, only when a tier-2/3 category is in the policy,
  at most the first and last 2,000 characters (tier 3's window today).
- **How:** HTTPS with the sensor's token; the service holds text in memory for the length of one
  request and never writes it to disk, a log or a database (the same rule the agent follows).
- **GDPR:** the company's DPIA must be updated for the new place where prompt text is processed
  (see [`docs/COMPLIANCE.md`](../COMPLIANCE.md)); employees' notice must say so.
- **Choice:** `local` stays available, for companies or departments that don't want this.

## Sizing (estimates, to be measured)

- GLiNER on CPU: about 0.25 s per 2,000-character prompt today in full precision; an 8-bit ONNX
  model is usually 2 to 4 times faster and uses ~0.3 to 0.4 GB (unverified for this model).
- Rough load: a prompt every few minutes per active employee. 500 employees ≈ a few prompts per
  second at peak, which a 4 to 8 core server handles with batching. GPU is optional, not needed.
- One service holds the models once (~1–2 GB) instead of 1.9 GB on every laptop.

## What it needs (the tasks, in order)

1. **Decision (agent owner):** allow text to leave the laptop to the company's own service, in
   `remote` / `auto` only, under the rules above. Recorded as a new decision.
2. **Contract:** a `dlp-scan` request and response (text pieces in, `{category, start, end}` out)
   and a policy field `dlp_inference: local | remote | auto`. Contract first, then code.
3. **Model service** (`dlp-models/`, new container): tiers 2 and 3 behind one endpoint, token check,
   no storage, request size cap, its own tests including "no text in any log".
4. **Agent:** a remote tier client with timeout and fallback; tests for each mode and for the
   service being down.
5. **8-bit ONNX GLiNER** with an accuracy check against today's sets (red team, the 200-text
   false-positive set, the Greek samples).
6. **Server and dashboard:** the policy setting, and a coverage view (prompts scanned by tier 1
   only because the service was unreachable).
7. **Docs:** README, TESTING, COMPLIANCE (DPIA note).

The browser extension could use the same service later for names and project names, which it can't
detect today.

## Alternatives considered

| Option | Why not (alone) |
|---|---|
| Keep everything local, just lighter (lazy-load tier 3, 8-bit model) | Still the right first step: brings most laptops to ~0.5 GB with no privacy change. Do it anyway |
| Tier 1 only on laptops, no ML at all | Loses names, phones, addresses and project names |
| Send text to a cloud AI or a vendor API | Leaks exactly the data Panopticon protects; rejected |
| Rewrite the agent in Rust | The models cost the same in any language; see the agent README |
