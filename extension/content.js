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

  // A one-line text box can be a composer too. Only where the employee is actually typing: it is
  // never picked as the "last composer" or as a fallback (a search box isn't the chat).
  const TEXT_INPUT = 'input[type="text"], input[type="search"], input:not([type])';
  const isEditable = (el) =>
    !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.matches(TEXT_INPUT)) ||
      (el.isContentEditable && !el.closest('[contenteditable="false"]')));

  /**
   * The element an event really happened on. At `window`, e.target of an event from inside a
   * shadow root (web-component editors) is the shadow host; composedPath()[0] is the element
   * itself (for open shadow roots, which is what editors use).
   */
  const realTarget = (e) => (e.composedPath && e.composedPath()[0]) || e.target;

  /** The editor the event came from, else the last one the employee focused, else the site's hint, else any. */
  function composerFor(target) {
    const own = target && target.closest ? target.closest(`${GENERIC_COMPOSER}, ${TEXT_INPUT}`) : null;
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
    const t = realTarget(e);
    const el = t && t.closest ? t.closest(GENERIC_COMPOSER) : null;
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
  // The approved tool, unless the policy's message already names it ("…Use Microsoft Copilot with
  // your work account instead." + " Use Microsoft Copilot instead." read twice).
  const alternative = () => {
    const alt = state.policy.approved_alternative;
    if (!alt || (state.policy.coach_message || '').toLowerCase().includes(alt.toLowerCase())) return '';
    return ` Use ${alt} instead.`;
  };

  /** scan + policy split + decide, for one piece of text. */
  function check(text) {
    const matches = scan(text);
    const { listed, other } = splitByPolicy(state.policy, matches);
    const action = listed.length ? decide(state.policy, toolName(), listed.map((m) => m.category)) : 'clean';
    return { matches, listed, other, action };
  }
  /** The matches the policy protects: what redact masks in what is sent (the same split as check()). */
  const policyMatches = (matches) => splitByPolicy(state.policy, matches).listed;

  // ---------------------------------------------------------------- files

  // A file is checked when the employee attaches it (file picker, drag and drop, paste),
  // whatever host the site later uploads it to. The attach event is held: stopped before the
  // site's own handlers see it, the file is read (files.js, ≤ 3 s) and then the event is
  // replayed with the files that may pass, or dropped. Sites read the files from the replayed
  // event like from the original (React, ProseMirror and drop zones don't check isTrusted).
  //
  // Every decision is remembered by the file's SHA-256 for ten minutes, so the request hook
  // (hook.js) lets the same file through without a second check or a second event. A file
  // that was redacted is remembered with its masked copy: if the original itself ever reaches
  // a request, the hook sends the masked copy in its place, never the original.
  const replaying = new WeakSet(); // events we dispatched ourselves
  const decidedFiles = new Map(); // sha256 hex → { action, masked, expires }
  const FILE_DECISION_MS = 10 * 60_000;

  async function sha256Hex(blob) {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function remember(blob, action, masked = null) {
    try {
      const now = Date.now();
      // Expired decisions go: they may hold a masked copy (up to 10 MB) the tab doesn't need.
      for (const [hash, d] of decidedFiles) if (d.expires <= now) decidedFiles.delete(hash);
      decidedFiles.set(await sha256Hex(blob), { action, masked, expires: now + FILE_DECISION_MS });
    } catch {
      /* hashing failed: the hook simply checks the file again */
    }
  }
  /** The earlier decision on this exact file, { action, masked }, or null. */
  async function decidedBefore(blob) {
    try {
      const d = decidedFiles.get(await sha256Hex(blob));
      return d && d.expires > Date.now() ? d : null;
    } catch {
      return null;
    }
  }

  const fileLabel = (files) => (files.length === 1 ? `“${files[0].name || 'file'}”` : `${files.length} files`);

  /** Read, scan and decide one file. `action` may be 'redacted' only for files files.js can rewrite in full. */
  async function checkFile(file) {
    const ft = await fileText(file);
    // A file too long to read in full (ft.partial) is scanned in its first part.
    const matches = ft.scanned || ft.partial ? scan(ft.text) : [];
    const { listed, other } = splitByPolicy(state.policy, matches);
    // Protected data found in that first part decides, as in a full scan. A clean first part
    // says nothing about the unread rest, so that is a failed scan and fail_mode decides.
    const scanFailed = !ft.scanned && !(ft.partial && listed.length);
    let action = decide(state.policy, toolName(), listed.map((m) => m.category), scanFailed);
    let masked = null;
    let unmaskable = false;
    if (action === 'redacted') {
      if (ft.scanned && MASKABLE_KINDS.includes(ft.kind)) {
        // Only the policy's categories are masked in what goes out (agent A46); the event's snippet masks all.
        masked = new File([maskText(ft.text, listed)], file.name || 'file.txt', { type: file.type || 'text/plain', lastModified: file.lastModified || Date.now() });
      } else {
        // A PDF or Office file can't be rewritten here, and a copy of a partly read file would
        // lose its unread rest: either way it can't go out masked.
        action = 'blocked';
        unmaskable = true;
      }
    }
    const found = listed.length ? describe(listed) : 'nothing protected';
    debug(`file ${ft.kind}, ${file.size} bytes: ${ft.scanned ? found : ft.partial ? `first part only (${ft.reason}): ${found}` : `not scanned (${ft.reason})`} → ${action}`);
    return { file, ft, matches, listed, other, action, masked, unmaskable };
  }

  function reportUpload(r, action) {
    if (!state.enrolled) return;
    if (action === 'redacted' && r.listed.length) {
      // The contract allows "redacted" on dlp_match events only (agent-event.schema.json, last
      // allOf rule; the server rejects upload + redacted). Like the agent (proxy_addon.py), a file
      // masked in place is reported as one dlp_match built from its own text.
      reportDlp('redacted', r.ft.text, r.listed, r.other);
      return;
    }
    uploadEvent({
      tool: toolName(), domain, action, file: r.file, scanned: r.ft.scanned,
      text: r.ft.text, matches: r.listed, alsoMask: r.other, hashKey: state.hashKey,
    }).then(report, () => {});
  }

  /** Why a file was stopped, in one line. */
  function blockReason(r) {
    if (state.policy.blocked_ai_tools.includes(toolName())) return `${toolName()} is blocked by your company’s policy.`;
    if (r.unmaskable) {
      return r.ft.partial
        ? `It contains ${describe(r.listed)}, and it’s too long to mask.`
        : `It contains ${describe(r.listed)}, and this kind of file can’t be masked.`;
    }
    if (!r.listed.length) {
      return `It couldn’t be checked (${r.ft.reason}), and your company’s policy blocks files that can’t be checked.`;
    }
    return `It contains ${describe(r.listed)}.`;
  }

  /**
   * Decide a batch of files. Resolves to the files allowed through (masked copies for redact),
   * possibly empty. Shows one banner, asks first for warned files, reports one upload event per
   * file the employee didn't cancel, and remembers every decision for the request hook.
   */
  async function decideFiles(files) {
    const slow = setTimeout(() => PanopticonUI.show({
      kind: 'info', title: `Checking ${fileLabel(files)}…`,
      text: 'Panopticon reads the file for sensitive data before it’s attached. The file stays on this computer.', sticky: true,
    }), 300);
    let results;
    try {
      results = await Promise.all(files.map(checkFile));
    } finally {
      clearTimeout(slow);
    }

    const warned = results.filter((r) => r.action === 'warned');
    let sendWarned = false;
    if (warned.length) {
      sendWarned = await new Promise((resolve) => {
        const blockedToo = results.filter((r) => r.action === 'blocked');
        PanopticonUI.show({
          kind: 'warn',
          title: `${fileLabel(warned.map((r) => r.file))} ${warned.length === 1 ? 'contains' : 'contain'} ${describe(warned.flatMap((r) => r.listed))}.`,
          text: `${state.policy.coach_message}${alternative()}${blockedToo.length ? `\n${fileLabel(blockedToo.map((r) => r.file))} won’t be attached.` : ''}`,
          sticky: true,
          actions: [
            { label: 'Attach anyway', primary: true, onClick: () => resolve(true) },
            { label: 'Cancel', onClick: () => resolve(false) },
          ],
          onDismiss: () => resolve(false),
        });
      });
    }

    const pass = [];
    for (const r of results) {
      if (r.action === 'logged') pass.push(r.file);
      else if (r.action === 'redacted') pass.push(r.masked);
      else if (r.action === 'warned' && sendWarned) pass.push(r.file);
      if (r.action !== 'warned' || sendWarned) reportUpload(r, r.action);
      await remember(r.file, r.action === 'warned' && !sendWarned ? 'cancelled' : r.action, r.masked);
      if (r.masked) await remember(r.masked, 'logged'); // the hook will see the masked copy
    }

    const blocked = results.filter((r) => r.action === 'blocked');
    const redacted = results.filter((r) => r.action === 'redacted');
    if (blocked.length) {
      PanopticonUI.show({
        kind: 'block',
        title: `Not attached: ${fileLabel(blocked.map((r) => r.file))}`,
        text: `${blocked.map(blockReason).filter((v, i, a) => a.indexOf(v) === i).join(' ')}\n${state.policy.coach_message}${alternative()}`,
        sticky: true,
      });
    } else if (redacted.length) {
      PanopticonUI.show({
        kind: 'redact',
        title: `Attached ${fileLabel(redacted.map((r) => r.file))} with ${describe(redacted.flatMap((r) => r.listed))} masked.`,
        text: state.policy.coach_message,
      });
    } else if (!warned.length) {
      PanopticonUI.hide(); // the "Checking…" banner, if it showed
    }
    return pass;
  }

  const filesOf = (list) => (list ? [...list].filter((f) => f instanceof File) : []);

  // File picker: browsers fire `input` then `change` on <input type="file">. Both are held;
  // the decision runs once, on `change`, and both are replayed.
  function onFileInput(e) {
    const input = realTarget(e);
    if (replaying.has(e) || !state.policy || !(input instanceof HTMLInputElement) || input.type !== 'file') return;
    const files = filesOf(input.files);
    if (!files.length) return;
    e.stopImmediatePropagation();
    if (e.type !== 'change') return;
    decideFiles(files).then((pass) => {
      if (!pass.length) {
        input.value = '';
        return;
      }
      const dt = new DataTransfer();
      for (const f of pass) dt.items.add(f);
      input.files = dt.files;
      for (const type of ['input', 'change']) {
        const ev = new Event(type, { bubbles: true, composed: true });
        replaying.add(ev);
        input.dispatchEvent(ev);
      }
    });
  }
  window.addEventListener('input', onFileInput, true);
  window.addEventListener('change', onFileInput, true);

  // Drag and drop anywhere on the page.
  window.addEventListener('drop', (e) => {
    if (replaying.has(e) || !state.policy || !e.dataTransfer) return;
    const files = filesOf(e.dataTransfer.files);
    if (!files.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const target = realTarget(e);
    const pos = { clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY };
    decideFiles(files).then((pass) => {
      if (!target.isConnected) return;
      const dt = new DataTransfer();
      for (const f of pass) dt.items.add(f);
      // Nothing allowed: still end the drag, so the site's "drop files here" overlay goes away.
      const ev = new DragEvent(pass.length ? 'drop' : 'dragleave', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, ...pos });
      replaying.add(ev);
      target.dispatchEvent(ev);
    });
  }, true);

  /** Pasted files (screenshots, files copied in Explorer/Finder). Text pasted with them goes along. */
  function onPasteFiles(e, files) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const target = realTarget(e);
    const text = e.clipboardData.getData('text/plain');
    const html = e.clipboardData.getData('text/html');
    decideFiles(files).then((pass) => {
      if (!pass.length || !target.isConnected) return;
      const dt = new DataTransfer();
      for (const f of pass) dt.items.add(f);
      if (text) dt.setData('text/plain', text);
      if (html) dt.setData('text/html', html);
      const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: dt });
      replaying.add(ev);
      target.dispatchEvent(ev);
    });
  }

  // ---------------------------------------------------------------- paste

  window.addEventListener('paste', (e) => {
    if (replaying.has(e) || !state.policy) return;
    const pastedFiles = filesOf(e.clipboardData && e.clipboardData.files);
    if (pastedFiles.length) return onPasteFiles(e, pastedFiles);
    const el = composerFor(realTarget(e));
    if (!isEditable(el)) return;
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!text) return;
    const { listed, other, action } = check(text);
    debug(`paste: ${text.length} chars → ${listed.length ? describe(listed) : 'nothing protected'} → ${action}`);

    if (action === 'blocked') {
      stop(e);
      PanopticonUI.show({ kind: 'block', title: `Blocked: this text contains ${describe(listed)}.`, text: `Nothing was pasted. ${state.policy.coach_message}${alternative()}`, sticky: true });
      reportDlp('blocked', text, listed, other);
    } else if (action === 'redacted') {
      stop(e);
      document.execCommand('insertText', false, maskText(text, listed)); // at the caret, like a normal paste; the policy's categories only (A46)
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
    const { listed, other, action } = check(text);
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
      replaceText(el, maskText(text, listed)); // the policy's categories only (A46)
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
    PanopticonUI.show({
      kind: 'warn',
      title: `This message contains ${describe(listed)}.`,
      text: `${state.policy.coach_message}${alternative()}\nPress Enter (or Send) again to send anyway.`,
      actions: [{ label: 'Cancel', onClick: () => { confirmedText = null; } }],
      sticky: true,
      // × or Escape is a "no" too: the next Enter warns again instead of sending silently.
      onDismiss: () => { confirmedText = null; },
    });
    // After show(): showing this banner dismisses the one before it, whose onDismiss clears
    // confirmedText (an earlier warning for other text).
    confirmedText = text;
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = realTarget(e);
    const el = composerFor(t);
    if (isEditable(el) && el.contains(t)) onSendAttempt(e, el, 'Enter');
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
    const button = sendButtonOf(realTarget(e));
    if (!button) return;
    debug(`send button clicked: <${button.tagName.toLowerCase()}> ${button.getAttribute('aria-label') || button.getAttribute('data-testid') || ''} (${button.matches(site.send) ? 'site selector' : 'generic label'})`);
    onSendAttempt(e, composerFor(null), 'button');
  }, true);

  // ---------------------------------------------------------------- request-level check (hook.js)

  // A request body is scanned up to the same length as a file's text (a full scan of more would
  // freeze the tab). Like a long file: data found in that first part decides (redact becomes
  // block: the unread rest can't be masked), and a clean first part says nothing about the
  // rest, so it is a failed scan and fail_mode decides ('unchecked' = blocked by fail_mode).
  // Padding a prompt past the limit is therefore never a way round the check.
  const SCAN_MAX = FILE_LIMITS.maxTextChars;
  function checkBody(full) {
    if (full.length <= SCAN_MAX) return check(full);
    const c = check(full.slice(0, SCAN_MAX));
    if (c.action === 'clean') return { ...c, action: decide(state.policy, toolName(), [], true) === 'blocked' ? 'unchecked' : 'clean' };
    if (c.action === 'redacted') return { ...c, action: 'blocked' };
    return c;
  }
  const showUnchecked = () => PanopticonUI.show({
    kind: 'block',
    title: 'Blocked: this request is too long to check.',
    text: `Your company’s policy blocks what can’t be checked. ${state.policy.coach_message}${alternative()}`,
    sticky: true,
  });

  // Held requests waiting on one warning. A site may send the same prompt in two requests at
  // once; a second one joins the banner already showing (replacing it used to refuse the first
  // request). One click decides them all: Send anyway sends each, Cancel / × / Escape drops each.
  let warnGroup = null; // { items: [{ listed, send, cancel }], upload, replacing }
  const uniqueValues = (matches) => [...new Map(matches.map((m) => [`${m.category}\0${m.value}`, m])).values()];
  function holdForWarning(listed, upload, send, cancel) {
    if (warnGroup) {
      warnGroup.items.push({ listed, send, cancel });
      warnGroup.upload = warnGroup.upload || upload;
    } else {
      warnGroup = { items: [{ listed, send, cancel }], upload, replacing: false };
    }
    const g = warnGroup;
    const finish = (go) => {
      if (warnGroup !== g) return;
      warnGroup = null;
      for (const item of g.items) (go ? item.send : item.cancel)();
    };
    g.replacing = true; // show() dismisses this group's own previous banner: not a "no"
    PanopticonUI.show({
      kind: 'warn',
      title: `This ${g.upload ? 'upload' : 'message'} contains ${describe(uniqueValues(g.items.flatMap((i) => i.listed)))}.`,
      text: `${state.policy.coach_message}${alternative()}`,
      sticky: true,
      actions: [
        { label: 'Send anyway', primary: true, onClick: () => finish(true) },
        { label: 'Cancel', onClick: () => finish(false) },
      ],
      onDismiss: () => { if (!g.replacing) finish(false); },
    });
    g.replacing = false;
  }

  // hook.js holds a request to the site's own server and asks: { source, id, url, body, contentType, kind }.
  // We answer { source: 'panopticon-content', id, action: 'allow' | 'block' | 'redact', body? }.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'panopticon-hook') return;
    const { id, url, body, contentType, kind } = e.data;
    const reply = (verdict) => window.postMessage({ source: 'panopticon-content', id, ...verdict }, '*');
    // "We're here": the hook waits for our verdict (up to 2 minutes for a warn banner)
    // instead of giving up after 3 s.
    window.postMessage({ source: 'panopticon-ack', id }, '*');
    if (!state.policy) return reply({ action: 'allow' });
    if (e.data.parts || e.data.blob) {
      return onHookBinary(e.data, reply).catch(() => reply({ action: 'allow' }));
    }
    if (e.data.tooBig) {
      // Too big to hand over at all (hook.js): unread, so fail_mode decides.
      if (decide(state.policy, toolName(), [], true) !== 'blocked') return reply({ action: 'allow' });
      debug(`${kind}: a request too big to check → blocked (fail_mode ${state.policy.fail_mode})`);
      showUnchecked();
      return reply({ action: 'block' });
    }
    if (typeof body !== 'string') return reply({ action: 'allow' });

    const text = bodyText(body, contentType);
    const { listed, other, action } = checkBody(text);
    const path = (() => { try { return new URL(url, location.href).pathname; } catch { return '?'; } })();
    if (action === 'clean') return reply({ action: 'allow' });
    if (action === 'unchecked') {
      debug(`${kind} ${path}: ${text.length} chars, clean as far as checked, too long to check in full → blocked (fail_mode closed)`);
      showUnchecked();
      return reply({ action: 'block' });
    }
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
      return reply({ action: 'redact', body: maskBody(body, contentType, policyMatches) });
    }
    // warned: hold the request; the employee's own click releases or drops it.
    holdForWarning(
      listed,
      false,
      () => { approve(listed); reportDlp('warned', text, listed, other); reply({ action: 'allow' }); },
      () => reply({ action: 'block' }),
    );
  });

  /**
   * hook.js holds a request whose body is FormData or binary: { parts: [{ name, value }] } or
   * { blob }. One verdict for the whole request (it can't be half sent):
   *   - text parts get the same check as a text body (form fields often carry the prompt);
   *   - a file decided when it was attached passes, or is refused, without a second event;
   *   - any other named file is read and decided now, like an attachment;
   *   - anonymous bytes (protobuf, a JSON blob, one chunk of an upload) are checked as text
   *     when they are text, and otherwise pass: they aren't a file the employee chose.
   */
  async function onHookBinary({ url, kind, parts, blob, contentType }, reply) {
    const entries = parts || [{ name: null, value: blob }];
    const path = (() => { try { return new URL(url, location.href).pathname; } catch { return '?'; } })();
    const texts = []; // { i, text, raw, asBlob, listed, other, action, matches }
    const files = []; // { i, r }
    const swaps = []; // { i, masked }: an original whose masked copy was made when it was attached
    const blockUnchecked = () => {
      debug(`${kind} ${path}: a text part too long to check in full → blocked (fail_mode closed)`);
      showUnchecked();
      return reply({ action: 'block' });
    };
    for (let i = 0; i < entries.length; i++) {
      const v = entries[i].value;
      if (typeof v === 'string') {
        const text = bodyText(v, '');
        const c = checkBody(text);
        if (c.action === 'unchecked') return blockUnchecked();
        if (c.action !== 'clean' && !isApproved(c.listed)) texts.push({ i, text, raw: v, ...c });
        continue;
      }
      if (!(v instanceof Blob)) continue;
      const prior = await decidedBefore(v);
      if (prior) {
        if (prior.action === 'blocked' || prior.action === 'cancelled') {
          debug(`${kind} ${path}: a file refused when it was attached → block`);
          return reply({ action: 'block' });
        }
        // The unmasked original of a file that was redacted: it goes as its masked copy. It was
        // already reported when attached, so no second event.
        if (prior.action === 'redacted') {
          if (!prior.masked) return reply({ action: 'block' }); // no copy to send: never the original
          debug(`${kind} ${path}: the original of a redacted file → its masked copy`);
          swaps.push({ i, masked: prior.masked });
        }
        continue;
      }
      const named = v instanceof File && !!v.name;
      if (!named) {
        const k = sniffBytes(new Uint8Array(await v.slice(0, 8192).arrayBuffer()));
        if (k === 'text') {
          // hook.js hands over at most 25 MB; checkBody() scans the first part of a long one.
          // Data found there decides. A clean first part of a long anonymous blob passes: past
          // 2M characters it is a chunk of an upload (checked when attached), not a prompt.
          const raw = await v.text();
          const text = bodyText(raw, contentType);
          const c = checkBody(text);
          if (c.action === 'unchecked') continue;
          if (c.action !== 'clean' && !isApproved(c.listed)) texts.push({ i, text, raw, asBlob: true, ...c });
          continue;
        }
        if (k !== 'pdf' && k !== 'zip') continue;
        const r = await checkFile(new File([v], 'upload', { type: v.type }));
        // An unreadable chunk of something isn't a decision; data found, even in the first part
        // of one too long to read in full, is.
        if (r.ft.scanned || (r.ft.partial && r.listed.length)) files.push({ i, r });
        continue;
      }
      files.push({ i, r: await checkFile(v) });
    }
    if (!texts.length && !files.length && !swaps.length) return reply({ action: 'allow' });

    const all = [...texts.map((t) => t.action), ...files.map((f) => f.r.action)];
    if (all.length) debug(`${kind} ${path}: ${texts.length} text part(s), ${files.length} file(s) → ${all.join(', ')} (skipped the attach check or the composer)`);
    // Report each part with its own decision; when the request is blocked, nothing in it went out.
    const done = (wholeBlocked) => {
      for (const t of texts) {
        const action = wholeBlocked ? 'blocked' : t.action;
        // Only values that went out as they are (logged, or warned and sent anyway) are approved.
        // A redacted value went out masked: approving it would let a retry send it raw.
        if (action === 'logged' || action === 'warned') approve(t.listed);
        reportDlp(action, t.text, t.listed, t.other);
      }
      for (const f of files) {
        const action = wholeBlocked ? 'blocked' : f.r.action;
        reportUpload(f.r, action);
        remember(f.r.file, action, f.r.masked);
        if (f.r.masked) remember(f.r.masked, 'logged');
      }
    };

    if (all.includes('blocked')) {
      const stopped = files.filter((f) => f.r.action === 'blocked').map((f) => f.r);
      PanopticonUI.show({
        kind: 'block',
        title: stopped.length ? `Not sent: ${fileLabel(stopped.map((r) => r.file))}` : `Blocked: the message contains ${describe(texts.flatMap((t) => t.listed))}.`,
        text: `${stopped.map(blockReason).filter((v, j, a) => a.indexOf(v) === j).join(' ')}${stopped.length ? '\n' : ''}${state.policy.coach_message}${alternative()}`,
        sticky: true,
      });
      done(true);
      return reply({ action: 'block' });
    }

    const masked = () => {
      const out = entries.map((p) => ({ name: p.name, value: p.value }));
      for (const t of texts) {
        if (t.action !== 'redacted') continue;
        const m = maskBody(t.raw, t.asBlob ? contentType : '', policyMatches);
        out[t.i].value = t.asBlob ? new Blob([m], { type: entries[t.i].value.type }) : m;
      }
      for (const f of files) if (f.r.action === 'redacted') out[f.i].value = f.r.masked;
      for (const s of swaps) out[s.i].value = s.masked;
      return parts ? { action: 'redact', parts: out } : { action: 'redact', blob: out[0].value };
    };
    const anyRedacted = all.includes('redacted'); // a new redact decision in this request
    const send = () => reply(anyRedacted || swaps.length ? masked() : { action: 'allow' });

    if (all.includes('warned')) {
      const listed = [...texts.flatMap((t) => t.listed), ...files.flatMap((f) => f.r.listed)];
      holdForWarning(listed, files.length > 0, () => { done(false); send(); }, () => reply({ action: 'block' }));
      return;
    }
    if (anyRedacted) {
      PanopticonUI.show({ kind: 'redact', title: 'Sent with the sensitive values masked.', text: state.policy.coach_message });
    }
    done(false);
    send();
  }
})();
