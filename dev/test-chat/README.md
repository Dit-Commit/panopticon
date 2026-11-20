# Test chat

<!-- nav -->
[Overview](../../README.md) · [Desktop agent](../../agent/README.md) · [Extension](../../extension/README.md) · [EDR](../../edr/README.md) · [Server](../../server/README.md) · [Dashboard](../../dashboard/README.md) · [Contract](../../contract/README.md) · [Testing](../../docs/TESTING.md) · [All docs](../../README.md#documentation-map)

A stand-in AI site on http://localhost:3100 for testing the browser extension without an AI account.
It is visibly generic and replies with canned text. Nothing leaves the machine.

```bash
node dev/test-chat/serve.mjs          # Node 18+, no npm install needed
```

- The sample buttons insert published test values (IBAN `GR16 0110 1250 0000 0001 2300 695`, card
  `4111 1111 1111 1111`, ΑΦΜ `123456783`, ΑΜΚΑ `15038500003`). All pass their checksums; none belong to anyone.
- Sending posts to `/api/chat` with `fetch`, like a real AI site, so request-level checks can be tested.
- The server logs only the size of each message, and whether `X-Panopticon-Ext` was present. Never the text.

It stays the quickest way to try the extension: the stack's `mock-ai` is a fake AI *API* for the
desktop agent, not a chat page an extension can act on.
