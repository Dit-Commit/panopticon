# Panopticon: GDPR and EU AI Act report

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

Status on Fri 20 Nov 2026, for the code on `main`. This is our own engineering assessment, written
to show judges and future customers where Panopticon stands. **It is not legal advice.** A company
that deploys Panopticon on real employees needs its own data-protection officer and lawyer to
confirm it, and the AI Act dates below should be checked against EUR-Lex on the day.

## In one page

Panopticon watches what employees send to AI tools. That makes it two things at once:

- **Under the GDPR**, it is **systematic monitoring of employees**. That is lawful when it is
  necessary, proportionate, transparent and limited, and it always needs a **DPIA** before use.
- **Under the EU AI Act**, the parts that use machine learning to evaluate employees' behaviour
  (the per-employee risk score and alerts, the EDR's agent detection) most likely make it a
  **high-risk AI system (Annex III, point 4: employment, monitoring and evaluating behaviour)**.
  Those obligations apply from **2 December 2027** (moved from 2 August 2026 by the Digital
  Omnibus on AI). The rules that already apply (prohibited practices, AI literacy) are met: it
  does nothing the Act prohibits.

| Area | Where we stand | Main gaps |
|---|---|---|
| Data minimisation (GDPR Art. 5(1)(c), 25) | **Strong.** Prompts, files and values never leave the laptop; the server gets categories, counts, a masked snippet and a keyed hash | The snippet keeps up to 40 characters of unmasked text on each side of a match (issue #6) |
| Storage limitation (Art. 5(1)(e)) | **Good.** Events 90 days, alerts 180 days, audit log 2 years, log rotation, backup pruning (PR #15) | Employees, sensors and risk scores are kept until deleted, with no delete API (issue #9) |
| Security (Art. 32) | **Good.** Dashboard login on by default with a sign-in page (Fri 20 Nov); pseudonyms for analysts; reveals audited | Public demo accounts and one-click demo login must be turned off for a real deployment; sensor registration is open unless an enrollment code is set (issue #5) |
| Transparency to employees (Art. 12–14) | **Partial.** Blocks and warnings name the tool and the data category on screen | No standing notice on the device of what is monitored (issue #8) |
| Data-subject rights (Art. 15, 17) | **Gap.** No per-employee export or erasure (issue #9); a contract proposal exists (PR #16, reverted until the server implements it) | |
| Accountability (Art. 5(2), 30, 35) | **Partial.** Reveals of real names are audited in the database (PR #15) | No reason recorded with a reveal; DPIA template not written yet |
| AI Act: prohibited practices (Art. 5) | **Met.** No emotion recognition, no biometrics, no social scoring | |
| AI Act: AI literacy (Art. 4) | **Partly met** for the team; customers need their own | |
| AI Act: high-risk requirements (Art. 8–17, 26) | **Good foundations**, not yet a conformity file: logging, human review of alerts, accuracy measured (red team, false-positive set, held-out EDR evaluation), full technical record of every decision | No formal risk-management system, quality-management system, conformity assessment, EU database registration or instructions-for-use document |

## 1. What Panopticon processes

| Sensor | Sees on the laptop | Sends to the server | Never sends |
|---|---|---|---|
| Desktop agent (network DLP) | Prompts and uploads to AI sites only (the PAC file sends only AI domains through the proxy; nothing else is decrypted) | Event type, AI tool, data categories and counts, a masked snippet (at most 160 characters), a keyed hash of the matched values, action taken, program name, OS user, hostname | The prompt, the file, any matched value |
| Browser extension | Pastes, typed prompts and files on AI sites | The same event shape | The same |
| EDR sensor (Linux) | Process starts, file opens, network connections of processes it has enrolled as AI agents; decoy-file touches | Detection type, detector, evidence score, process chain | File contents, command arguments |
| Clipboard checker | Copied text, checked by the local agent | Nothing (prints categories only) | |
| Server | | Stores the above, plus employees (name, email, department, OS user), sensors, alerts and review notes, a risk score per employee, an audit log of name reveals | |

Who is who under the GDPR: Panopticon is **self-hosted**. The company that installs it is the
**controller**; there is no processor unless the company hires one to run it. No data leaves the
company's own server, except to an alert webhook if the company configures one (Slack and Teams
are outside the EEA, so the server README tells the company to put that in its DPIA).

**Special categories (Art. 9).** A prompt can contain health, union or religious information. The
agent never sends the prompt; it sends a category such as `person_name` or `email`, so health data
is not stored as such. The unmasked context in the snippet (issue #6) is the one place where such
words could reach the server; Presidio (tier 2) masks names in it, but not every sensitive word.

## 2. GDPR

### Lawful basis

- **Legitimate interests, Art. 6(1)(f):** protecting customer data, trade secrets and credentials
  from leaking into third-party AI services. The company must write a balancing test; the design
  choices that tip it are below (only AI domains, masked data, no content stored, human review).
- **Employment context, Art. 88:** member states can set stricter rules for processing employee
  data. In Greece that is Law 4624/2019 and the Hellenic Data Protection Authority's guidance:
  monitoring must be targeted and necessary, and set out in an acceptable-use policy that defines
  purpose, scope, methods and safeguards.
- **Not consent.** Consent from an employee is rarely free (EDPB), so it shouldn't be the basis.
- **Workers' representatives:** where a works council or union exists, national law may require
  consulting it before the system is switched on.

### DPIA (Art. 35): required

Systematic monitoring of employees is on the regulators' lists of processing that needs a DPIA
(including the Greek list, EDPB Opinion 7/2018). A company must complete one **before** using
Panopticon on real people. What Panopticon gives it to work from:

- the data inventory above;
- the retention table and deployment checklist in [`server/README.md`](../server/README.md#privacy-and-retention);
- the privacy rules every sensor is built to (`agent/AGENTS.md`, "Data and privacy");
- the measured accuracy figures (section 3 below), for the "risk to the employee of a wrong alert" part.

### Principles, and how the code meets them

| Principle | What the code does |
|---|---|
| Data minimisation, privacy by design (Art. 5(1)(c), 25(1)) | Only AI domains are decrypted (the policy's list, nothing else). Detection runs on the laptop. Events carry categories, counts, a masked snippet and an HMAC hash; never the prompt, file or value. In redact mode the AI service never sees the value either (numbered placeholders), and the employee still gets a normal answer (unredact) |
| Pseudonymisation (Art. 25, 32) | With dashboard login on, analysts see employees as `emp-xxxx`; only a reviewer can reveal a real name, and each reveal is written to `audit_log` in the same transaction |
| Storage limitation (Art. 5(1)(e)) | Nightly retention: events without an alert 90 days; alerts 180 days (open ones are auto-dismissed after 180 days); audit log 2 years; container logs rotated; `db-backup.sh --keep-days` |
| Security (Art. 32) | Sensor tokens hashed (SHA-256) on the server and kept in the OS keyring on the laptop; dashboard passwords bcrypt; agent data folder mode 0700; listeners on 127.0.0.1 only; containers unprivileged; startup warnings when a real deployment keeps demo defaults |
| Accuracy (Art. 5(1)(d)) | Tier-1 detectors use real checksums (Luhn, IBAN mod-97, ΑΦΜ, ΑΜΚΑ) so a random number is almost never reported as one; false-alarm rates are measured and published (section 3) |
| Human review, not automated decisions (Art. 22) | Panopticon blocks a prompt, it does not decide anything about the employee. Alerts go to a human review queue. The per-employee risk score is a triage aid; the company's policy must say it is never used alone for disciplinary or employment decisions |

### Personal use

Employees may use personal AI accounts on a work laptop. Panopticon can tell company from personal
accounts and can restrict sign-in to the company's tenant. The company's acceptable-use policy has
to say whether personal AI use on work devices is allowed, and that it is monitored if it is.

### Open GDPR issues (GitHub)

| Issue | Status | What remains |
|---|---|---|
| [#5](https://github.com/Dit-Commit/panopticon/issues/5) Defaults expose employee data; login can't be enabled | Mostly fixed: startup warnings (PR #15); login on by default with a sign-in page (Fri 20 Nov) | Demo accounts and the one-click demo login off for real deployments (`VITE_DEMO_LOGIN=off`, own `DASHBOARD_USERS`); an enrollment code on by default |
| [#6](https://github.com/Dit-Commit/panopticon/issues/6) Snippet keeps 40 unmasked characters each side | Open | Shorter or no context by default; a policy setting for how much |
| [#7](https://github.com/Dit-Commit/panopticon/issues/7) Content hashes reversible for small value spaces (the key is shared with sensors) | Open | A server-only key for hashes, separate from the pseudonym key |
| [#8](https://github.com/Dit-Commit/panopticon/issues/8) No standing notice on the device | Open | Tray and extension text that says what is checked and what is sent |
| [#9](https://github.com/Dit-Commit/panopticon/issues/9) No export or erasure per employee | Open; contract draft in PR #16 (reverted) | Server endpoints for Art. 15 export and Art. 17 erasure, with audit |
| [#10](https://github.com/Dit-Commit/panopticon/issues/10) Retention gaps | **Closed** (PR #15) | Employees, sensors and risk scores still kept until deleted (needs #9) |
| [#11](https://github.com/Dit-Commit/panopticon/issues/11) Reveal audit only in stdout | Mostly fixed (PR #15: `audit_log` table) | A reason with each reveal; an audit view in the dashboard |
| [#12](https://github.com/Dit-Commit/panopticon/issues/12) Sensor identity is self-declared | Open | Per-device enrollment instead of one shared code |
| [#13](https://github.com/Dit-Commit/panopticon/issues/13) 4-character pseudonyms collide; hostnames re-identify | Open; proposal in PR #16 (reverted) | 8-character pseudonyms; pseudonymised hostnames with login on |
| [#14](https://github.com/Dit-Commit/panopticon/issues/14) Backups unencrypted, never deleted | Mostly fixed (PR #15: 0600 files, `--keep-days`) | Encryption at rest is the operator's job; documented in the checklist |

## 3. EU AI Act

### Is Panopticon an AI system?

Partly. Tier 1 is rules and checksums, which is not AI under the Act's definition. Tier 2 (Presidio
with spaCy language models), tier 3 (GLiNER, a neural model that judges from context) and the EDR's
statistical agent-loop detector are machine-learning systems that infer from their input how to
produce outputs (detections) that influence decisions (block, alert). Taken as a whole, Panopticon
should be treated as an **AI system** (Art. 3(1)), and the team that builds it as its **provider**.
The company that installs it is the **deployer**.

### Risk class

- **Prohibited practices (Art. 5): none.** Panopticon does no emotion recognition in the workplace,
  no biometric categorisation, no social scoring, no manipulation.
- **High-risk (Art. 6(2), Annex III point 4): most likely yes.** Annex III lists AI systems used to
  **monitor and evaluate the performance and behaviour** of people in work relationships. The
  per-employee risk score, the alerts that name an employee, and the EDR's detection of a person's
  AI agent are exactly that. The Article 6(3) way out (a "narrow procedural task" or "preparatory
  task") is closed to systems that profile people, and an employee risk score is profiling in the
  GDPR sense. The Commission's draft guidelines (May 2026) also say that adding a human in the loop
  does not by itself make a system low-risk.
- **How to stay out of high-risk, if a customer wants that:** use Panopticon only as a data-loss
  control (block or redact a prompt) with the per-employee risk score and named alerts switched off,
  so it evaluates prompts, not people. That design option doesn't exist today; it would be a
  product setting to add.
- **Transparency duties (Art. 50):** none of Panopticon's parts is a chatbot or generates content,
  so these mostly don't apply. Employees must still be told about the monitoring under the GDPR
  and, for a high-risk system, under Art. 26(7).
- **General-purpose AI models:** Panopticon uses small open models (spaCy, GLiNER, Apache 2.0); it
  does not provide a GPAI model, so those duties don't apply to us.

### Dates

| Date | What applies |
|---|---|
| 2 Feb 2025 | Prohibited practices (Art. 5) and AI literacy (Art. 4) |
| 2 Aug 2025 | General-purpose AI model obligations |
| **2 Dec 2027** | **Annex III high-risk obligations**, including employment (moved from 2 Aug 2026 by the Digital Omnibus on AI, adopted 2026; reported as Regulation (EU) 2026/1744, in force 27 Jul 2026; check the reference on EUR-Lex) |
| 2 Aug 2028 | High-risk AI inside regulated products (Annex I) |

### High-risk requirements: what we already have

| Requirement | Article | What exists today | What's missing |
|---|---|---|---|
| Risk-management system | 9 | Known limits and risks written down per component (`agent/docs/BACKLOG.md`: 110 items, each with the reason it's open; EDR "What it does not catch") | A formal, maintained risk register covering harm to employees |
| Data and data governance | 10 | No training on customer data. Pretrained models chosen by measured tests; synthetic evaluation sets (red team 486 cases, false-positive set of 224 texts: 200 everyday English and Greek ones plus 24 tricky look-alikes, EDR held-out sessions) | Bias checks across languages and name origins (tier 2 false names are mostly capitalised words and foreign-looking names) |
| Technical documentation | 11, Annex IV | Unusually complete: every design decision with its reason (149 decisions in `agent/docs/DECISIONS.md`, the EDR's pre-registered decisions), every task with its test list, architecture document | Assembling it into the Annex IV structure |
| Record-keeping (logs) | 12 | Every detection is an event with time, sensor, category, action; reveals audited; events kept 90–180 days | Logs of policy changes (who changed what, when) |
| Transparency to deployers | 13 | READMEs, testing guide, measured accuracy per detector | An "instructions for use" document with intended purpose, limits and how to oversee it |
| Human oversight | 14 | Alerts go to a human review queue; employees see a coach message and can be warned instead of blocked; the EDR's freeze of an agent is off by default and reversible | A way to turn the per-employee risk score off; a stated rule that no employment decision rests on it alone |
| Accuracy, robustness, cybersecurity | 15 | Red team: 0 of 486 disguised values get through (from 61.7% on Tue 17 Nov); tier 1 false alarms 0/224, tier 2 11/200; EDR: Codex 28/30 and Claude Haiku 30/30 detected (any finding), 0 false alarms in about 15 host-hours of developer desktops; fails closed by policy | Held-out evaluation for the network DLP (today's sets were also used to build it) |
| Quality management, conformity assessment, registration, CE marking | 16–17, 43, 49 | Test-first workflow with independent review of every change (`docs/AI_AND_WORKFLOW.md`) | Internal-control conformity assessment (Annex VI), EU database registration, declaration of conformity |

### What the deploying company must do (Art. 26)

- Use it according to the instructions for use, with **human oversight** by trained staff.
- **Inform the workers' representatives and the affected workers** before putting it into service
  at the workplace (Art. 26(7)).
- Keep the automatically generated logs for at least six months, where under its control.
- Do the GDPR DPIA, using the provider's information (Art. 26(9)).
- Ensure **AI literacy** of the staff who run it (Art. 4).

## 4. Roadmap, in order

1. **Before any real deployment (GDPR):** demo accounts off and an enrollment code set (#5); device notice
   (#8); export and erasure (#9, re-apply PR #16 with its server code); per-device enrollment (#12);
   8-character pseudonyms and pseudonymised hostnames (#13); separate hash key (#7); shorter
   snippets (#6). A DPIA template and an acceptable-use policy template for customers.
2. **For the AI Act, before 2 Dec 2027:** a setting that turns off per-employee scoring (the
   low-risk mode); a reason with each reveal and a log of policy changes; an instructions-for-use
   document; a risk register; a bias check of tiers 2 and 3 across languages and names; a held-out
   evaluation for the network DLP; then the Annex IV file, internal conformity assessment and
   registration.

## Sources

- GDPR: Regulation (EU) 2016/679, Articles 5, 6, 9, 12–15, 17, 22, 25, 30, 32, 35, 88.
- EU AI Act: Regulation (EU) 2024/1689, Articles 3, 4, 5, 6, 8–17, 26, 43, 49, 50, Annex III.
- Annex III text: [AI Act Service Desk, Annex III](https://ai-act-service-desk.ec.europa.eu/en/ai-act/annex-3); [artificialintelligenceact.eu, Annex III](https://artificialintelligenceact.eu/annex/3/).
- Employment and high-risk classification: [DLA Piper on the Commission's draft guidelines](https://knowledge.dlapiper.com/dlapiperknowledge/globalemploymentlatestdevelopments/2026/eu-commission-publishes-draft-guidelines-on-high-risk-ai-in-employment); [McCann FitzGerald](https://www.mccannfitzgerald.com/knowledge/data-privacy-and-cyber-risk/employment-spotlight-eu-ai-act-draft-guidelines-on-high-risk-ai-classification); [Data Protection Report](https://www.dataprotectionreport.com/2026/05/is-my-use-case-a-high-risk-ai-system-applying-the-commissions-guidelines-and-next-steps/); [CDT, AI at work](https://cdt.org/insights/eu-ai-act-brief-pt-4-ai-at-work/).
- Digital Omnibus dates: [Gibson Dunn](https://www.gibsondunn.com/eu-ai-act-omnibus-agreement-postponed-high-risk-deadlines-and-other-key-changes/); [Cloud Security Alliance](https://labs.cloudsecurityalliance.org/research/csa-research-note-eu-ai-act-omnibus-vii-deadline-delay-20260/); [Usercentrics](https://usercentrics.com/knowledge-hub/eu-ai-act-high-risk-delay-article-50-transparency-consent/).
- Greece: [EDPB Opinion 7/2018 on the Greek DPIA list](https://www.edpb.europa.eu/documents/opinion-of-the-board-art-64/opinion-72018-on-the-draft-list-of-the-competent-supervisory_en); [Chambers, HR Internal Investigations 2026, Greece](https://gpg-pdf.chambers.com/hr-internal-investigations-2026/186/).
- Panopticon: [`server/README.md`](../server/README.md#privacy-and-retention), [`agent/README.md`](../agent/README.md), [`edr/README.md`](../edr/README.md), GitHub issues #5–#14, PRs #15–#17.
