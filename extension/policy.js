// policy.js — decides log / warn / redact / block from the cached effective policy.
// Port of agent/panopticon_agent/policy.py, rule for rule, so both sensors decide alike.
//
// The policy is the object GET /api/agents/{id}/policy returns (contract policy#effective).
// Plain script: globals for content.js; exports for Node at the end.

const MODE_TO_ACTION = { monitor: 'logged', warn: 'warned', redact: 'redacted', block: 'blocked' };

/**
 * decide(policy, aiTool, categories, scanFailed) → "logged" | "warned" | "redacted" | "blocked"
 *   1. The tool is in blocked_ai_tools → blocked (the network rule normally stops this earlier).
 *   2. The content couldn't be scanned → fail_mode decides: closed = blocked, open = logged.
 *   3. A found category is one the policy protects → the policy's mode.
 *   4. Otherwise → logged.
 * Like the agent, allowed_ai_tools does not change the decision: data sent to an allowed
 * tool is still checked (contract: "only logged, unless a DLP category matches").
 */
function decide(policy, aiTool, categories, scanFailed = false) {
  if (aiTool && policy.blocked_ai_tools.includes(aiTool)) return 'blocked';
  if (scanFailed) return policy.fail_mode === 'closed' ? 'blocked' : 'logged';
  for (const c of categories) {
    if (policy.dlp_categories.includes(c)) return MODE_TO_ACTION[policy.mode] || 'logged';
  }
  return 'logged';
}

/**
 * Split matches into the ones the policy protects (they count and are hashed) and the
 * rest (masked in the snippet only, never counted; agent decision A46/A50).
 */
function splitByPolicy(policy, matches) {
  const listed = [];
  const other = [];
  for (const m of matches) (policy.dlp_categories.includes(m.category) ? listed : other).push(m);
  return { listed, other };
}

if (typeof module !== 'undefined') module.exports = { decide, splitByPolicy, MODE_TO_ACTION };
