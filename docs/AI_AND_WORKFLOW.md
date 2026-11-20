# AI used, and how we worked

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

This page has two parts. First, the AI that runs **inside** Panopticon. Second, the AI we used
to **build** it, and the workflow around it. It covers the desktop agent (`agent/`, network DLP)
in detail. The other components were built by their owners with their own tools; see each
component's README.

## 1. AI inside the product

Everything runs on the employee's laptop or in the Docker stack. **No prompt, file or value is
sent to a cloud AI to be checked**; doing that would leak the data the product is meant to protect.

| Where | Model / engine | What it finds | Notes |
|---|---|---|---|
| Desktop agent, tier 1 | none: regex + checksums (Luhn, IBAN mod-97, ΑΦΜ check digit, ΑΜΚΑ date + Luhn, key prefixes, entropy) | card numbers, IBANs, ΑΦΜ, ΑΜΚΑ, API keys, emails, company codenames, passages from confidential documents (hash fingerprints) | fast and exact; always on |
| Desktop agent, tier 2 | [Microsoft Presidio](https://github.com/microsoft/presidio) with spaCy `en_core_web_sm` and `el_core_news_sm` | person names, phone numbers, addresses (English and Greek) | optional extra `tier2`; in the Docker image |
| Desktop agent, tier 3 | [GLiNER](https://github.com/urchade/GLiNER), model `urchade/gliner_multi_pii-v1` (Apache 2.0, multilingual), CPU-only PyTorch | project names, internal codenames, company names, passwords, judged from the context ("Project Bluefin", "έργο Ωκεανός") | optional extra `tier3`; in the Docker image, model baked in at build time; reads the last 2,000 characters of a prompt, ~0.25 s on a laptop CPU |
| Desktop agent, files and images | [Tesseract OCR](https://github.com/tesseract-ocr/tesseract) (English + Greek) | text in images and scanned PDFs, then scanned by the tiers above | also paints matched words black in images (redact) |

**Redact and unredact.** In redact mode the agent swaps each value for a numbered placeholder
(`[REDACTED:email_1]`, `[CODENAME_1]`) before the prompt leaves the laptop. When the AI answers,
it puts the real values back, so the AI never sees them and the employee still reads a normal
answer. The placeholder list exists only in that one request's memory.

### Models we tested and did not use (Thu 19 – Fri 20 Nov)

For tier 3 we compared local models on 24 made-up prompts, 12 secret and 12 harmless, in
English and Greek:

| Model | Result | Why not |
|---|---|---|
| Laya (`convaiinnovations/laya`, multilingual and vega) | caught 0–2 of 12 | gives every word of a prompt about the same score, so it can't say *which* words are secret |
| mDeBERTa zero-shot (`MoritzLaurer/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7`) | marked all 24 as secret | no separation |
| Piiranha (`iiiorg/piiranha-v1-detect-personal-information`) | names only | misses company secrets |
| Gemma 3 1B and 4B, Qwen 2.5 1.5B, Qwen3 1.7B and 4B, Ministral 3B (through Ollama) | best: Gemma 3 4B caught 12/12 with 2 false alarms; Ministral 3B 11/12 with 1 | they give a yes/no for the whole prompt, not the words, so they can't drive redact and unredact; 0.5–4 s per prompt and 1–3 GB more. Kept as a later idea |
| **GLiNER multi PII** | found the secret word in 9 of 12, no false marks on the 12 harmless ones, ~45 ms on short prompts | **chosen** |
| TypeSafe Jev | not tested | cloud-only API: checking a prompt would mean sending it to an outside company |

## 2. AI used to build it

| Role | Tool and model | Did |
|---|---|---|
| Owner | Evgenii (human) | made every architecture decision, approved every task card and test list, approved every merge and push, ran the live tests |
| Advisor | Claude Code (Claude) | wrote the task cards, proposed decisions with their trade-offs, walked Evgenii through each change, drove the other agents, merged on Evgenii's word, kept the docs |
| Test writer | Gemini (Gemini 4 Hydrogen; Gemini 4 Argon on early tasks), in Antigravity | wrote the approved tests for a task, before any code |
| Implementer | Claude Opus 5.5, in Claude Code or Antigravity | wrote the code that makes those tests pass |
| Reviewer | Gemini (Gemini 4 Hydrogen, later Gemini 4 Argon), in Antigravity | reviewed each diff against the task card and the rules; a different model from the implementer |

The agents ran side by side in terminal sessions, one git worktree per task. The advisor
started and watched them with a small terminal multiplexer CLI (`hc`) and two shell scripts
that chain the steps: tests → code → review.

## 3. The workflow

The full rules are in [`agent/AGENTS.md`](../agent/AGENTS.md). Every task went through the
same loop:

```
 card ──▶ approval ──▶ tests ──▶ code ──▶ review ──▶ walkthrough ──▶ merge
(advisor)  (Evgenii)   (agent A,  (agent B,  (a different            (Evgenii's word)
                       must fail) makes them  model)
                                  pass)
```

1. **Card.** The advisor writes the task in [`agent/docs/TASKS.md`](../agent/docs/TASKS.md): the
   goal, the files it may touch, the decisions it relies on, and a **test list**, one line per
   test with its expected result.
2. **Approval.** Evgenii approves the test list. Nothing is written before that.
3. **Tests.** One agent writes exactly those tests. They must fail first: a test that passes
   before the code exists tests nothing.
4. **Code.** A *different* agent makes them pass. It may not edit the tests. If a test looks
   wrong, it stops and asks; the question goes to Evgenii, and the test writer makes the change.
5. **Review.** An agent from a *different model* reads the diff against the card, runs its own
   experiments, and writes a verdict with file:line findings. Privacy is checked first: can any
   raw content reach a log, an event or an error?
6. **Fix round** when needed: new tests for the findings, then code, then a second review.
7. **Merge.** Evgenii says "merge T<n>". Before merging, the suite also runs on Python 3.12,
   because CI ([`.github/workflows/agent.yml`](../.github/workflows/agent.yml)) runs 3.12 and 3.14.

**Rules the agents work under** (from `agent/AGENTS.md`):
- Architecture decisions are the human's. An agent asks, with the options and a
  recommendation, and doesn't pick quietly. Answers are recorded as `A-n` in
  [`agent/docs/DECISIONS.md`](../agent/docs/DECISIONS.md).
- Raw content never leaves the machine: no prompt text, body or matched value in an event,
  a log line, the queue or an error message.
- Only published test values (e.g. card `4111111111111111`), never real personal data.
- Agents never run `sudo` or `docker`, never change the machine's network settings, and never
  start the proxy for real; Evgenii does the live runs.
- Every constant and claim gets a comment saying where it comes from and how sure it is
  ("unverified" when guessing).

**What it produced** for the desktop agent (Fri 20 Nov): 85 task cards (T1–T79), 149 recorded
decisions, about 1,150 tests, and a backlog of 110 known gaps, each with its reason
([`agent/docs/BACKLOG.md`](../agent/docs/BACKLOG.md)), so the open items are listed rather
than hidden.
