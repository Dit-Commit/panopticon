# Panopticon browser extension: privacy policy

_Last updated: 19 November 2026_

Panopticon is a data-loss-prevention extension a company installs for its employees. It checks
what an employee is about to send to an AI website (ChatGPT, Claude, Gemini, Microsoft Copilot,
Perplexity, DeepSeek, Mistral) against the company's data policy, and warns, masks or blocks
sensitive data such as card numbers, IBANs, Greek tax and social security numbers, API keys and
email addresses.

## Who receives data

The extension sends data **only to the Panopticon server of the organisation that enrolled it**:
the address entered on the extension's settings page, or the dashboard the employee clicked
"Connect this browser" on. The developers of the extension receive nothing, and no data goes to
any other party. The extension contains no analytics, advertising or tracking code.

## What stays on the computer

- The text the employee types, pastes or uploads, and the content of files they attach. It is
  checked inside the browser and **never sent anywhere by the extension**.
- The sensitive values found in it (for example the card number itself).

## What is sent to the organisation's server

- **At enrollment:** the work email the employee or the dashboard entered, a random device name
  (`browser-` and six hexadecimal characters), the operating system (Windows, macOS or Linux), the
  browser (Chrome or Edge) and the extension's version; if the organisation uses one, the
  enrollment code.
- **Every 30 seconds:** that the extension is running, and how many events are waiting to be sent.
- **When a check finds something, or a file is attached:** the time, the AI website, the action
  taken (logged, warned, masked or blocked), the **kinds** of data found and how many of each, a
  short **masked** extract around the first finding (for example `GR16 **** **** **** 0695`,
  at most 160 characters, every finding masked), a keyed one-way hash of the values found (so the
  same data sent twice can be recognised without being revealed), and for a file its name, size
  and type.
- **When an AI website is opened:** that it was opened, and which one.

## What the extension reads

The extension runs on the AI websites listed above and on the organisation's Panopticon dashboard.
On the AI websites it reads the message being sent and attached files, only to apply the policy.
It does not read other websites, browsing history, passwords, cookies or form fields elsewhere.

## Storage and retention

The extension keeps its settings (server address, work email, device name, access token), the
current policy, and events not yet sent, in the browser's extension storage on the computer. The
organisation's server keeps the events according to the organisation's retention settings.
Uninstalling the extension, or **Unenroll** on its settings page, deletes what it stored.

## Your rights

The organisation that runs the Panopticon server is responsible for the data it receives. To see,
correct or delete it, contact your employer's data protection officer or IT team.

## Contact

Questions about this extension: **[contact email of the team that publishes the extension]**.
