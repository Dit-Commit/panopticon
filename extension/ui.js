// ui.js — the banner the employee sees on warn, redact and block.
//
// Drawn inside a closed Shadow DOM, so the AI site's own CSS can't restyle or hide it and
// the site's scripts can't read it. Same severity colours as the dashboard
// (dashboard/src/index.css): block #d03b3b, warn #fab219, redact/info #4f46e5.
//
// Plain script: defines the global PanopticonUI for content.js.

const PanopticonUI = (() => {
  let host = null;
  let root = null;
  let hideTimer = null;
  let dismissed = null; // called when the banner is closed without one of its buttons (×, Escape, replaced)

  const CSS = `
    :host { all: initial; }
    .banner {
      position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
      z-index: 2147483647; width: min(640px, calc(100vw - 32px));
      box-sizing: border-box; padding: 12px 14px 12px 16px;
      border-radius: 12px; border: 1px solid rgba(0,0,0,.12); border-left: 6px solid var(--c);
      background: #fcfcfb; color: #1a1a19; box-shadow: 0 8px 28px rgba(0,0,0,.18);
      font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif;
      display: flex; gap: 12px; align-items: flex-start;
    }
    .banner[hidden] { display: none; }
    .icon { flex: none; width: 22px; height: 22px; border-radius: 50%; background: var(--c);
      color: #fff; font-weight: 700; display: grid; place-items: center; font-size: 13px; }
    .icon.warn { color: #0b0b0b; }
    .body { flex: 1; min-width: 0; }
    .title { font-weight: 600; margin: 0 0 2px; }
    .text { margin: 0; opacity: .85; white-space: pre-wrap; word-break: break-word; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .btn { font: inherit; font-size: 13px; padding: 6px 12px; border-radius: 8px; cursor: pointer;
      border: 1px solid rgba(0,0,0,.15); background: #f0efeb; color: inherit; }
    .btn.primary { background: var(--c); color: #fff; border-color: transparent; }
    .btn.primary.warn { color: #0b0b0b; }
    .btn:focus-visible { outline: 2px solid var(--c); outline-offset: 2px; }
    .close { flex: none; border: 0; background: transparent; cursor: pointer; font-size: 18px; line-height: 1;
      color: inherit; opacity: .6; padding: 0 2px; }
    .close:hover { opacity: 1; }
    .brand { font-size: 11px; opacity: .72; margin-top: 6px; } /* ≥ 4.5:1 in both schemes; .55 was 3.9:1 on light */
    /* Dark mode last: these rules have the same specificity as the ones above, so they only
       win when they come after them. (Placed first, the plain button kept its light background
       but took the white dark-mode text: white on white.) */
    @media (prefers-color-scheme: dark) {
      /* border-color resets all four sides: the severity stripe on the left is set again. */
      .banner { background: #1a1a19; color: #f2f2ef; border-color: rgba(255,255,255,.14); border-left-color: var(--c); }
      .btn { background: #2c2c2a; color: #f2f2ef; border-color: rgba(255,255,255,.22); }
    }
  `;

  const COLOR = { block: '#d03b3b', warn: '#fab219', redact: '#4f46e5', info: '#4f46e5' };
  const GLYPH = { block: '⊘', warn: '!', redact: '✱', info: 'i' };

  /** el('div', { class: 'x', id: 'y' }, child, 'text', ...) — no innerHTML, so Trusted Types sites accept it. */
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    for (const c of children) node.append(c);
    return node;
  }

  function ensure() {
    if (host && host.isConnected) return;
    host = el('div', { id: 'panopticon-banner' });
    root = host.attachShadow({ mode: 'closed' });
    // A constructed stylesheet isn't subject to the site's CSP style-src (an injected
    // <style> can be). Fallback for very old browsers only.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch {
      root.append(el('style', {}, CSS));
    }
    const banner = el('div', { class: 'banner', role: 'alertdialog', 'aria-live': 'assertive', 'aria-labelledby': 't', 'aria-describedby': 'd' },
      el('div', { class: 'icon', 'aria-hidden': 'true' }),
      el('div', { class: 'body' },
        el('p', { class: 'title', id: 't' }),
        el('p', { class: 'text', id: 'd' }),
        el('div', { class: 'actions' }),
        el('div', { class: 'brand' }, 'Panopticon · your company’s AI data policy')),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Dismiss' }, '×'));
    banner.hidden = true;
    root.append(banner);
    root.querySelector('.close').addEventListener('click', hide);
    (document.body || document.documentElement).appendChild(host);
  }

  /**
   * show({ kind: 'block'|'warn'|'redact'|'info', title, text, actions: [{ label, primary, onClick }], sticky, onDismiss })
   * Non-sticky banners hide after 15 s. Escape hides too. The banner never takes focus (see
   * the end of show()). onDismiss runs when the banner goes
   * away without a button press (×, Escape, or another banner taking its place), so a held
   * request or file is never left waiting.
   */
  function show({ kind = 'info', title, text = '', actions = [], sticky = false, onDismiss = null }) {
    ensure();
    settle();
    dismissed = onDismiss;
    const el = root.querySelector('.banner');
    el.style.setProperty('--c', COLOR[kind] || COLOR.info);
    const icon = root.querySelector('.icon');
    icon.textContent = GLYPH[kind] || GLYPH.info;
    icon.className = `icon ${kind === 'warn' ? 'warn' : ''}`;
    root.querySelector('#t').textContent = title;
    root.querySelector('#d').textContent = text;
    const box = root.querySelector('.actions');
    box.replaceChildren();
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn ${a.primary ? 'primary' : ''} ${kind === 'warn' ? 'warn' : ''}`;
      b.textContent = a.label;
      b.addEventListener('click', () => {
        dismissed = null; // a button decided; not a dismissal
        hide();
        a.onClick && a.onClick();
      });
      box.appendChild(b);
    }
    el.hidden = false;
    clearTimeout(hideTimer);
    if (!sticky) hideTimer = setTimeout(hide, 15_000);
    // Focus stays where the employee is typing. Moving it into the banner broke "press Enter
    // again to send anyway" (the second Enter pressed Cancel), and a banner that appears
    // mid-typing could catch a stray Enter on "Send anyway" / "Attach anyway". Screen readers
    // still announce the banner (role alertdialog, aria-live); its buttons are reachable with
    // Tab or the mouse, and Escape dismisses it.
  }

  /** Run (once) the dismiss callback of the banner that is going away. */
  function settle() {
    const cb = dismissed;
    dismissed = null;
    if (cb) {
      try {
        cb();
      } catch {
        /* never let a callback break the banner */
      }
    }
  }

  function hide() {
    clearTimeout(hideTimer);
    if (root) root.querySelector('.banner').hidden = true;
    settle();
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && root && !root.querySelector('.banner').hidden) hide();
  }, true);

  return { show, hide };
})();
