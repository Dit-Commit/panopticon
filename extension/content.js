// content.js — the decision point. Runs inside every AI site tab, in the extension's
// isolated world, and ties the other content scripts together:
//   sites.js   which site this is, where the composer and send button are
//   dlp.js     scan(text) → matches
//   policy.js  decide(policy, tool, categories) → logged | warned | redacted | blocked
//   events.js  masked snippet, keyed hash, event bodies
//   ui.js      the banner
//
// Every listener is on `window` in the capture phase, so it runs before the site's own
// handlers. The scan is synchronous and takes about a millisecond, so the decision is
// made inside the key press. Network calls happen only in the service worker (sw.js):
// a content script can't call our server from the AI site's origin.
//
// Raw text stays in this script. What leaves (to sw.js, then the server) is the event
// built by events.js: categories, counts, a masked snippet and an HMAC hash.

(() => {
  const site = siteFor(location.host);
  if (!site) return;

  const state = { policy: null, hashKey: null, enrolled: false };
  const domain = location.hostname;
  const toolName = () => toolFromPolicy(state.policy, location.host) || site.tool;

  // What the employee has confirmed sending (warn → "press Enter again"), kept in memory
  // only, so the second send and the request-level hook let the same text through.
  let confirmedText = null;
  let accessReported = false;

  // ---------------------------------------------------------------- state from sw.js

  function applyStorage(s) {
    if ('policy' in s) state.policy = s.policy || null;
    if ('hash_key' in s) state.hashKey = s.hash_key || null;
    if ('agent_id' in s) state.enrolled = !!s.agent_id;
  }
  chrome.storage.local.get(['policy', 'hash_key', 'agent_id'], (s) => {
    applyStorage(s);
    reportAccess();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const s = {};
    for (const k of ['policy', 'hash_key', 'agent_id']) if (k in changes) s[k] = changes[k].newValue;
    applyStorage(s);
    reportAccess();
  });

  function report(event) {
    try {
      const p = chrome.runtime.sendMessage({ type: 'event', event });
      if (p && p.catch) p.catch(() => {});
    } catch {
      /* the service worker is restarting; the next event will reach it */
    }
  }

  /** One ai_access per tab, once the policy is known. */
  function reportAccess() {
    if (accessReported || !state.policy || !state.enrolled) return;
    accessReported = true;
    const action = decide(state.policy, toolName(), []);
    report(baseEvent('ai_access', { tool: toolName(), domain, action }));
  }

  async function reportDlp(action, text, listed, other) {
    if (!state.hashKey) return;
    try {
      report(await dlpMatchEvent({ tool: toolName(), domain, action, text, matches: listed, alsoMask: other, hashKey: state.hashKey }));
    } catch {
      /* never let a reporting problem change what happens in the page */
    }
  }

  // ---------------------------------------------------------------- the composer

  function composerOf(target) {
    const el = target && target.closest ? target.closest('textarea, [contenteditable="true"]') : null;
    return el || document.querySelector(site.composer);
  }
  const readText = (el) => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : el.innerText);

  /** Replace the composer's text so the site's own editor sees the change (execCommand fires its input events). */
  function replaceText(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.select();
    else getSelection().selectAllChildren(el);
    if (!document.execCommand('insertText', false, text)) {
      // Fallback for editors that refuse execCommand: set the value and fire input.
      if ('value' in el) el.value = text;
      else el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }

  const stop = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  const describe = (listed) => countByCategory(listed).map((c) => `${c.count} ${LABEL[c.category] || c.category}`).join(', ');
  const LABEL = { iban: 'IBAN', credit_card: 'card number', afm: 'ΑΦΜ', amka: 'ΑΜΚΑ', api_key: 'API key', email: 'email address', person_name: 'name', phone: 'phone number' };
  const alternative = () => (state.policy.approved_alternative ? ` Use ${state.policy.approved_alternative} instead.` : '');

  // ---------------------------------------------------------------- paste

  window.addEventListener('paste', (e) => {
    if (!state.policy) return;
    const el = composerOf(e.target);
    if (!el) return;
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!text) return;
    const matches = scan(text);
    const { listed, other } = splitByPolicy(state.policy, matches);
    if (listed.length === 0) return;
    const action = decide(state.policy, toolName(), listed.map((m) => m.category));

    if (action === 'blocked') {
      stop(e);
      PanopticonUI.show({ kind: 'block', title: `Blocked: this text contains ${describe(listed)}.`, text: `Nothing was pasted. ${state.policy.coach_message}${alternative()}`, sticky: true });
      reportDlp('blocked', text, listed, other);
    } else if (action === 'redacted') {
      stop(e);
      document.execCommand('insertText', false, maskText(text, matches)); // at the caret, like a normal paste
      PanopticonUI.show({ kind: 'redact', title: `Masked ${describe(listed)} in what you pasted.`, text: state.policy.coach_message });
      reportDlp('redacted', text, listed, other);
    }
    // warn and monitor: the paste goes through; the send check below decides.
  }, true);

  // ---------------------------------------------------------------- send

  function onSendAttempt(e, el) {
    if (!state.policy || !el) return;
    const text = readText(el);
    if (!text || !text.trim()) return;
    const matches = scan(text);
    const { listed, other } = splitByPolicy(state.policy, matches);
    if (listed.length === 0) return; // clean: the site sends as usual
    const action = decide(state.policy, toolName(), listed.map((m) => m.category));

    if (action === 'logged') {
      confirmedText = text;
      reportDlp('logged', text, listed, other);
      return;
    }
    if (action === 'blocked') {
      stop(e);
      PanopticonUI.show({ kind: 'block', title: `Blocked: this message contains ${describe(listed)}.`, text: `${state.policy.coach_message}${alternative()}`, sticky: true });
      reportDlp('blocked', text, listed, other);
      return;
    }
    if (action === 'redacted') {
      stop(e);
      replaceText(el, maskText(text, matches));
      PanopticonUI.show({ kind: 'redact', title: `Masked ${describe(listed)}. Press Enter to send.`, text: state.policy.coach_message });
      reportDlp('redacted', text, listed, other);
      return;
    }
    // warned: the first attempt stops; the same text sent again goes through (a real key press, never a fake one).
    if (confirmedText === text) {
      PanopticonUI.hide();
      reportDlp('warned', text, listed, other);
      return;
    }
    stop(e);
    confirmedText = text;
    PanopticonUI.show({
      kind: 'warn',
      title: `This message contains ${describe(listed)}.`,
      text: `${state.policy.coach_message}${alternative()}\nPress Enter again to send anyway.`,
      actions: [{ label: 'Cancel', onClick: () => { confirmedText = null; } }],
      sticky: true,
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const el = composerOf(e.target);
    if (el && el.contains(e.target)) onSendAttempt(e, el);
  }, true);

  window.addEventListener('click', (e) => {
    const button = e.target && e.target.closest ? e.target.closest(site.send) : null;
    if (button) onSendAttempt(e, document.querySelector(site.composer));
  }, true);

  // ---------------------------------------------------------------- request-level hook (hook.js, MAIN world)

  // hook.js holds an outgoing request and asks for a verdict: { source, id, url, body }.
  // Answer: { source: 'panopticon-content', id, action: 'allow' | 'block' | 'redact', body? }.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'panopticon-hook') return;
    const { id, body } = e.data;
    const reply = (verdict) => window.postMessage({ source: 'panopticon-content', id, ...verdict }, '*');
    if (!state.policy || typeof body !== 'string') return reply({ action: 'allow' });

    const matches = scan(body);
    const { listed, other } = splitByPolicy(state.policy, matches);
    if (listed.length === 0) return reply({ action: 'allow' });
    // The composer path already decided this text (warn confirmed, or logged): don't ask twice.
    if (confirmedText && body.includes(confirmedText)) return reply({ action: 'allow' });

    const action = decide(state.policy, toolName(), listed.map((m) => m.category));
    if (action === 'logged') {
      reportDlp('logged', body, listed, other);
      return reply({ action: 'allow' });
    }
    if (action === 'blocked') {
      PanopticonUI.show({ kind: 'block', title: `Blocked: the request contains ${describe(listed)}.`, text: `${state.policy.coach_message}${alternative()}`, sticky: true });
      reportDlp('blocked', body, listed, other);
      return reply({ action: 'block' });
    }
    if (action === 'redacted') {
      PanopticonUI.show({ kind: 'redact', title: `Sent with ${describe(listed)} masked.`, text: state.policy.coach_message });
      reportDlp('redacted', body, listed, other);
      return reply({ action: 'redact', body: maskText(body, matches) });
    }
    // warned: hold the request; the employee's own click releases or drops it.
    PanopticonUI.show({
      kind: 'warn',
      title: `This request contains ${describe(listed)}.`,
      text: `${state.policy.coach_message}${alternative()}`,
      sticky: true,
      actions: [
        { label: 'Send anyway', primary: true, onClick: () => { reportDlp('warned', body, listed, other); reply({ action: 'allow' }); } },
        { label: 'Cancel', onClick: () => reply({ action: 'block' }) },
      ],
    });
  });
})();
