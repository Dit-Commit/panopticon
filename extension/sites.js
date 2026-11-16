// sites.js — which AI site this page is, and where its composer and send button live.
//
// Every site-specific detail lives here, so a fix for one site is one line. The tool
// name must match the server's AI tool catalog ("ChatGPT", "Claude", ...), because the
// server scores events by tool. content.js prefers the policy's ai_tool_domains map to
// name the tool (the catalog can be renamed from the dashboard); this list is the
// fallback and the only place for selectors.
//
// Loaded as a plain content script (not a module): it defines globals that content.js
// reads. The last line exports for the Node tests.
//
// Selectors marked "unverified" come from reading the sites in Nov 2026 and have not
// been tested on the live pages yet. The test chat (dev/test-chat/) is verified.

const SITES = [
  {
    tool: 'Test chat',
    hosts: ['localhost:3100', '127.0.0.1:3100'],
    composer: '#prompt',
    send: '#send',
    api: [/^https?:\/\/(localhost|127\.0\.0\.1):3100\/api\/chat$/],
    verified: true,
  },
  {
    tool: 'ChatGPT',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    composer: '#prompt-textarea, div.ProseMirror[contenteditable="true"]', // unverified
    send: 'button[data-testid="send-button"], button[aria-label="Send prompt"]', // unverified
    api: [/\/backend-api\/(f\/)?conversation(\?|$)/], // unverified
    verified: false,
  },
  {
    tool: 'Claude',
    hosts: ['claude.ai'],
    composer: 'div.ProseMirror[contenteditable="true"]', // unverified
    send: 'button[aria-label="Send message"], button[aria-label="Send Message"]', // unverified
    api: [/\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/completion/], // unverified
    verified: false,
  },
  {
    tool: 'Gemini',
    hosts: ['gemini.google.com'],
    composer: 'div.ql-editor[contenteditable="true"], rich-textarea div[contenteditable="true"]', // unverified
    send: 'button.send-button, button[aria-label="Send message"]', // unverified
    api: [/\/_\/BardChatUi\/data\//], // unverified
    verified: false,
  },
  {
    tool: 'Microsoft Copilot',
    hosts: ['copilot.microsoft.com'],
    composer: 'textarea#userInput, textarea[placeholder*="Message"]', // unverified
    send: 'button[aria-label="Submit message"], button[aria-label="Submit"]', // unverified
    api: [/\/c\/api\/(chat|conversations)/], // unverified
    verified: false,
  },
];

/** The site for a page host ("chat.openai.com", "localhost:3100"), or null. Subdomains match. */
function siteFor(host) {
  const h = String(host || '').toLowerCase();
  for (const site of SITES) {
    for (const known of site.hosts) {
      if (h === known || h.endsWith('.' + known)) return site;
    }
  }
  return null;
}

/**
 * The tool name the policy gives a host, from ai_tool_domains ({ "ChatGPT": ["chatgpt.com", ...] }).
 * null when the policy doesn't list it. Port of the agent's hostname → tool lookup.
 */
function toolFromPolicy(policy, host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
  const domains = policy && policy.ai_tool_domains;
  if (!domains) return null;
  for (const [tool, hosts] of Object.entries(domains)) {
    for (const d of hosts) {
      if (h === d || h.endsWith('.' + d)) return tool;
    }
  }
  return null;
}

if (typeof module !== 'undefined') module.exports = { SITES, siteFor, toolFromPolicy };
