// sites.js — which AI site this page is, and where its composer and send button live.
//
// Every site-specific detail lives here, so a fix for one site is one line. The tool name
// must match the server's AI tool catalog (server/migrations/002_reference_data.sql),
// because the server scores events by tool. content.js prefers the policy's
// ai_tool_domains map to name the tool; this list is the fallback.
//
// The selectors are hints, not requirements. content.js also finds the composer from the
// element the employee is typing in, and the send button from generic "send"/"submit"
// labels, so a site redesign degrades gracefully. hook.js checks every request to the
// site's own origin as a backstop. Turn on "Debug log" on the options page to see, in the
// page's console, what was found on a site.
//
// Plain content script: globals for content.js; exports for the Node tests.

const SITES = [
  {
    tool: 'Test chat',
    hosts: ['localhost:3100', '127.0.0.1:3100'],
    composer: '#prompt',
    send: '#send',
    verified: true,
  },
  {
    tool: 'ChatGPT',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    composer: '#prompt-textarea, div.ProseMirror[contenteditable="true"]',
    send: 'button[data-testid="send-button"], button#composer-submit-button',
    verified: false,
  },
  {
    tool: 'Claude',
    hosts: ['claude.ai'],
    composer: 'div.ProseMirror[contenteditable="true"], [data-testid="chat-input"]',
    send: 'button[aria-label="Send message"], button[aria-label="Send Message"]',
    verified: false,
  },
  {
    tool: 'Gemini',
    hosts: ['gemini.google.com'],
    composer: 'rich-textarea div[contenteditable="true"], div.ql-editor[contenteditable="true"]',
    send: 'button.send-button, button[aria-label="Send message"]',
    verified: false,
  },
  {
    tool: 'Microsoft Copilot',
    hosts: ['copilot.microsoft.com'],
    composer: 'textarea#userInput, textarea[data-testid="composer-input"]',
    send: 'button[data-testid="submit-button"], button[aria-label="Submit message"]',
    verified: false,
  },
  {
    tool: 'Perplexity',
    hosts: ['perplexity.ai'],
    composer: 'textarea, div#ask-input[contenteditable="true"]',
    send: 'button[aria-label="Submit"], button[data-testid="submit-button"]',
    verified: false,
  },
  {
    tool: 'DeepSeek',
    hosts: ['chat.deepseek.com'],
    composer: 'textarea#chat-input, textarea',
    send: 'div[role="button"][aria-disabled="false"]',
    verified: false,
  },
  {
    tool: 'Mistral',
    hosts: ['chat.mistral.ai'],
    composer: 'div.ProseMirror[contenteditable="true"], textarea',
    send: 'button[type="submit"], button[aria-label="Send question"]',
    verified: false,
  },
];

// A button is "send" when its label says so, on any site. Checked after the site's own selector.
const GENERIC_SEND = /\b(send|submit|ask)\b|αποστολή/i;
const GENERIC_COMPOSER = 'textarea, [contenteditable="true"], [contenteditable="plaintext-only"]';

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
 * null when the policy doesn't list it. Same lookup as the agent: exact host or a subdomain.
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

/** Does this element look like a send button? `label` is its aria-label / data-testid / title / text. */
function looksLikeSend(label) {
  return GENERIC_SEND.test(String(label || ''));
}

if (typeof module !== 'undefined') module.exports = { SITES, siteFor, toolFromPolicy, looksLikeSend, GENERIC_COMPOSER };
