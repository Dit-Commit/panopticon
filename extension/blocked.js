// blocked.js — fills the block page from the cached policy (extension pages can't run inline scripts).
const tool = new URLSearchParams(location.search).get('tool');
if (tool) document.getElementById('tool').textContent = tool;
chrome.storage.local.get('policy', ({ policy }) => {
  if (!policy) return;
  document.getElementById('message').textContent = policy.coach_message || '';
  document.getElementById('version').textContent = policy.policy_version;
  const alt = policy.approved_alternative;
  const hosts = alt && policy.ai_tool_domains[alt];
  if (alt && hosts && hosts.length) {
    document.getElementById('altname').textContent = alt;
    document.getElementById('altlink').href = `https://${hosts[0]}/`;
    document.getElementById('alt').hidden = false;
  }
});
