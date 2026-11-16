// content.js — the decision point. Runs inside every AI site tab, in the extension's
// isolated world, and ties the other content scripts together:
//   sites.js   which site this is; composer and send-button hints
//   dlp.js     scan(text) → matches
//   policy.js  decide(policy, tool, categories) → logged | warned | redacted | blocked
//   events.js  mask, snippet, keyed hash, event bodies; request-body decoding
//   ui.js      the banner
//
// Three entry points, all capture-phase listeners on `window` so they run before the
// site's own handlers:
//   paste        the clipboard text, before it lands in the composer
//   send         Enter (no Shift, not mid-IME) or a click on a send button
//   hook verdict hook.js (page world) holds a request to the site's own server and asks us
//
// The scan is synchronous (~1 ms), so the decision happens inside the key press. Network
// calls happen only in sw.js. Raw text stays in this script: what leaves is the event
// built by events.js (categories, counts, masked snippet, HMAC hash).
//
// Debug log (options page): prints what was found and decided to this page's console.
// Lengths and categories only, never the text.

(() => {
  const site = siteFor(location.host);
  if (!site) return;

  const state = { policy: null, hashKey: null, enrolled: false, debug: false };
  const domain = location.hostname;
  const toolName = () => toolFromPolicy(state.policy, location.host) || site.tool;
  const debug = (...args) => state.debug && console.info('%c[Panopticon]', 'color:#4f46e5;font-weight:600', ...args);

  // Text the employee confirmed after a warning: the second Enter with this text sends.
  let confirmedText = null;
  // Values already decided by the composer path (warned and confirmed, or logged), with an
  // expiry. The hook lets a request through when every protected value in it is here, so
  // one send isn't checked twice. Raw values, in memory only, for two minutes.
  const approved = new Map();
  const APPROVAL_MS = 120_000;
  const approve = (matches) => matches.forEach((m) => approved.set(m.value, Date.now() + APPROVAL_MS));
  const isApproved = (matches) => matches.every((m) => (approved.get(m.value) || 0) > Date.now());

  let lastComposer = null;
  let accessReported = false;

  // ---------------------------------------------------------------- state from sw.js (via storage)

  function applyStorage(s) {
    if ('policy' in s) state.policy = s.policy || null;
    if ('hash_key' in s) state.hashKey = s.hash_key || null;
    if ('agent_id' in s) state.enrolled = !!s.agent_id;
    if ('debug' in s) state.debug = !!s.debug;
  }
  const KEYS = ['policy', 'hash_key', 'agent_id', 'debug'];
  chrome.storage.local.get(KEYS, (s) => {
    applyStorage(s);
    debug(`site ${site.tool} (${site.verified ? 'verified' : 'selectors unverified'}), tool "${toolName()}",`,
      state.policy ? `policy v${state.policy.policy_version} mode ${state.policy.mode}` : 'NO POLICY (enroll on the options page)',
      state.enrolled ? '' : '· not enrolled');
    reportAccess();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const s = {};
    for (const k of KEYS) if (k in changes) s[k] = changes[k].newValue;
    applyStorage(s);
    if (s.policy) debug(`policy updated to v${s.policy.policy_version}, mode ${s.policy.mode}`);
    reportAccess();
  });

  function report(event) {
    try {
      const p = chrome.runtime.sendMessage({ type: 'event', event });
      if (p && p.catch) p.catch(() => {});
    } catch {
      /* the extension was reloaded; reload this tab to reconnect */
    }
  }

  /** One ai_access per tab, once the policy is known. */
  function reportAccess() {
    if (accessReported || !state.policy || !state.enrolled) return;
    accessReported = true;
    const action = decide(state.policy, toolName(), []);
    report(baseEvent('ai_access', { tool: toolName(), domain, action: action === 'redacted' ? 'logged' : action }));
    debug(`ai_access reported (${action})`);
  }

  async function reportDlp(action, text, listed, other) {
    if (!state.hashKey) return;
    try {
      report(await dlpMatchEvent({ tool: toolName(), domain, action, text, matches: listed, alsoMask: other, hashKey: state.hashKey }));
      debug(`dlp_match reported: ${action}, ${describe(listed)}`);
    } catch {
      /* never let reporting change what happens in the page */
    }
  }

  // ---------------------------------------------------------------- the composer

  const isEditable = (el) =>
    !!el && (el.tagName === 'TEXTAREA' || (el.isContentEditable && !el.closest('[contenteditable="false"]')));

  /** The editor the event came from, else the last one the employee focused, else the site's hint, else any. */
  function composerFor(target) {
    const own = target && target.closest ? target.closest(GENERIC_COMPOSER) : null;
    if (isEditable(own)) return topEditable(own);
    if (lastComposer && lastComposer.isConnected) return lastComposer;
    return document.querySelector(site.composer) || document.querySelector(GENERIC_COMPOSER);
  }
  /** Rich editors nest contenteditable elements; the outermost one holds the whole message. */
  function topEditable(el) {
    let top = el;
    while (top.parentElement && top.parentElement.isContentEditable) top = top.parentElement;
    return top;
  }

  window.addEventListener('focusin', (e) => {
    const el = e.target && e.target.closest ? e.target.closest(GENERIC_COMPOSER) : null;
    if (isEditable(el) && topEditable(el) !== lastComposer) {
      lastComposer = topEditable(el);
      const hint = lastComposer.matches(site.composer) ? 'matches the site selector' : 'found generically';
      debug(`composer: <${lastComposer.tagName.toLowerCase()}${lastComposer.id ? '#' + lastComposer.id : ''}> (${hint})`);
    }
  }, true);

  const readText = (el) => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : el.innerText);

  /** Replace the composer's text so the site's own editor sees it (execCommand fires its input events). */
  function replaceText(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.select();
    else getSelection().selectAllChildren(el);
    if (!document.execCommand('insertText', false, text)) {
      // Editors that refuse execCommand: set the value and fire input.
      if ('value' in el) el.value = text;
      else el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
    if (readText(el).trim() !== text.trim()) debug('⚠ the editor did not take the masked text; the request hook will mask it instead');
  }

  const stop = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  const LABEL = { iban: 'IBAN', credit_card: 'card number', afm: 'ΑΦΜ', amka: 'ΑΜΚΑ', api_key: 'API key', email: 'email address', person_name: 'name', phone: 'phone number' };
  const describe = (listed) => countByCategory(listed).map((c) => `${c.count} ${LABEL[c.category] || c.category}`).join(', ');
  const alternative = () => (state.policy.approved_alternative ? ` Use ${state.policy.approved_alternative} instead.` : '');

  /** scan + policy split + decide, for one piece of text. */
  function check(text) {
    const matches = scan(text);
    const { listed, other } = splitByPolicy(state.policy, matches);
    const action = listed.length ? decide(state.policy, toolName(), listed.map((m) => m.category)) : 'clean';
    return { matches, listed, other, action };
  }

  // ---------------------------------------------------------------- paste

  window.addEventListener('paste', (e) => {
    if (!state.policy) return;
    const el = composerFor(e.target);
    if (!isEditable(el)) return;
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!text) return;
    const { matches, listed, other, action } = check(text);
    debug(`paste: ${text.length} chars → ${listed.length ? describe(listed) : 'nothing protected'} → ${action}`);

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
    // warn and monitor: the paste goes through; the send check decides.
  }, true);

  // ---------------------------------------------------------------- send

  function onSendAttempt(e, el, how) {
    if (!state.policy || !isEditable(el)) return;
    const text = readText(el);
    if (!text || !text.trim()) return;
    const { matches, listed, other, action } = check(text);
    debug(`send (${how}): ${text.length} chars → ${listed.length ? describe(listed) : 'nothing protected'} → ${action}`);
    if (action === 'clean') return;

    if (action === 'logged') {
      approve(listed);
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
    // warned: stop the first attempt; the same text sent again goes through. The employee's
    // own second key press or click sends it: chat sites ignore synthetic key events.
    if (confirmedText === text) {
      confirmedText = null;
      approve(listed);
      PanopticonUI.hide();
      reportDlp('warned', text, listed, other);
      return;
    }
    stop(e);
    confirmedText = text;
    PanopticonUI.show({
      kind: 'warn',
      title: `This message contains ${describe(listed)}.`,
      text: `${state.policy.coach_message}${alternative()}\nPress Enter (or Send) again to send anyway.`,
      actions: [{ label: 'Cancel', onClick: () => { confirmedText = null; } }],
      sticky: true,
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const el = composerFor(e.target);
    if (isEditable(el) && el.contains(e.target)) onSendAttempt(e, el, 'Enter');
  }, true);

  /** The button element if this click is on a send button: the site's selector first, then generic labels. */
  function sendButtonOf(target) {
    if (!target || !target.closest) return null;
    const own = target.closest(site.send);
    if (own) return own;
    const b = target.closest('button, [role="button"]');
    if (!b) return null;
    const label = [b.getAttribute('aria-label'), b.getAttribute('data-testid'), b.getAttribute('title'), b.type === 'submit' ? 'submit' : '', b.textContent].join(' ');
    return looksLikeSend(label) ? b : null;
  }

  window.addEventListener('click', (e) => {
    const button = sendButtonOf(e.target);
    if (!button) return;
    debug(`send button clicked: <${button.tagName.toLowerCase()}> ${button.getAttribute('aria-label') || button.getAttribute('data-testid') || ''} (${button.matches(site.send) ? 'site selector' : 'generic label'})`);
    onSendAttempt(e, composerFor(null), 'button');
  }, true);

  // ---------------------------------------------------------------- request-level check (hook.js)

  // hook.js holds a request to the site's own server and asks: { source, id, url, body, contentType, kind }.
  // We answer { source: 'panopticon-content', id, action: 'allow' | 'block' | 'redact', body? }.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'panopticon-hook') return;
    const { id, url, body, contentType, kind } = e.data;
    const reply = (verdict) => window.postMessage({ source: 'panopticon-content', id, ...verdict }, '*');
    // "We're here": the hook waits for our verdict (up to 2 minutes for a warn banner)
    // instead of giving up after 3 s.
    window.postMessage({ source: 'panopticon-ack', id }, '*');
    if (!state.policy || typeof body !== 'string') return reply({ action: 'allow' });

    const text = bodyText(body, contentType);
    const { listed, other, action } = check(text);
    const path = (() => { try { return new URL(url, location.href).pathname; } catch { return '?'; } })();
    if (action === 'clean') return reply({ action: 'allow' });
    if (isApproved(listed)) {
      debug(`${kind} ${path}: ${describe(listed)} already decided in the composer → allow`);
      return reply({ action: 'allow' });
    }
    debug(`${kind} ${path}: ${body.length} bytes → ${describe(listed)} → ${action} (skipped the composer: voice, edit, regenerate, or a selector miss)`);

    if (action === 'logged') {
      approve(listed);
      reportDlp('logged', text, listed, other);
      return reply({ action: 'allow' });
    }
    if (action === 'blocked') {
      PanopticonUI.show({ kind: 'block', title: `Blocked: the message contains ${describe(listed)}.`, text: `${state.policy.coach_message}${alternative()}`, sticky: true });
      reportDlp('blocked', text, listed, other);
      return reply({ action: 'block' });
    }
    if (action === 'redacted') {
      PanopticonUI.show({ kind: 'redact', title: `Sent with ${describe(listed)} masked.`, text: state.policy.coach_message });
      reportDlp('redacted', text, listed, other);
      return reply({ action: 'redact', body: maskBody(body, contentType) });
    }
    // warned: hold the request; the employee's own click releases or drops it.
    PanopticonUI.show({
      kind: 'warn',
      title: `This message contains ${describe(listed)}.`,
      text: `${state.policy.coach_message}${alternative()}`,
      sticky: true,
      actions: [
        { label: 'Send anyway', primary: true, onClick: () => { approve(listed); reportDlp('warned', text, listed, other); reply({ action: 'allow' }); } },
        { label: 'Cancel', onClick: () => reply({ action: 'block' }) },
      ],
    });
  });
})();
