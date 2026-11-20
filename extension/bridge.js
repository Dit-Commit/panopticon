// bridge.js — lets the Panopticon dashboard enroll this browser with one click.
//
// Runs only on the dashboard's own pages (manifest: the dashboard addresses, see
// DASHBOARD_ORIGINS in sw.js). It answers the page's questions over window.postMessage:
//   page → { source: 'panopticon-dashboard', type: 'hello' }
//   page → { source: 'panopticon-dashboard', type: 'connect', email, enroll_code? }
//   bridge → { source: 'panopticon-extension', type: 'status', version, enrolled, server_url, email, status, status_detail }
//   bridge → { source: 'panopticon-extension', type: 'connected', ok, status, status_detail }
// and sends a fresh status whenever the extension's state changes (enrolled, offline, …).
//
// Safety: the server the browser enrolls with is never taken from the page. The service
// worker uses the address Chrome reports for the page (sender.origin), so a page can only
// connect the extension to the server whose dashboard it is. Messages are accepted from this
// window only, and only from the page's own origin. Moving an already enrolled browser to
// another server or another employee needs a confirmation in a browser dialog first.
//
// Classic script in an IIFE: it shares the content scripts' scope on the test page (:3100).
(() => {
  const FROM_PAGE = 'panopticon-dashboard';
  const TO_PAGE = 'panopticon-extension';
  const version = chrome.runtime.getManifest().version;
  const post = (msg) => window.postMessage({ source: TO_PAGE, ...msg }, location.origin);

  /** What the page may know: no token, no hash key, no policy. */
  async function status() {
    const s = await chrome.runtime.sendMessage({ type: 'status' });
    const enrolled = !!(s && s.agent_id && s.server_url === location.origin);
    post({
      type: 'status',
      version,
      enrolled,
      server_url: (s && s.server_url) || null,
      email: (s && s.employee_email) || null,
      status: (s && s.status) || 'not_enrolled',
      status_detail: (s && s.status_detail) || null,
    });
    return s;
  }

  async function connect(email, enrollCode) {
    const s = await chrome.runtime.sendMessage({ type: 'status' });
    const moving = s && s.agent_id && (s.server_url !== location.origin || s.employee_email !== email);
    // A browser already enrolled elsewhere, or as someone else: the person must agree, in a
    // dialog the page can't fake or click for them.
    if (moving && !window.confirm(`Panopticon: connect this browser to ${location.origin} as ${email}?\n\nIt is now enrolled with ${s.server_url} as ${s.employee_email || 'nobody'}.`)) {
      post({ type: 'connected', ok: false, status: s.status || 'ok', status_detail: 'Cancelled: the browser stays as it was.' });
      return;
    }
    const r = await chrome.runtime.sendMessage({ type: 'connect', email, enroll_code: enrollCode || '' });
    post({ type: 'connected', ok: !!(r && r.agent_id), status: (r && r.status) || 'not_enrolled', status_detail: (r && (r.status_detail || r.error)) || null });
    await status();
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || !e.data || e.data.source !== FROM_PAGE) return;
    if (e.data.type === 'hello') status().catch(() => {});
    if (e.data.type === 'connect') {
      const email = String(e.data.email || '').trim();
      // A plain email shape only; the server decides whether it is in the directory.
      if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email)) {
        post({ type: 'connected', ok: false, status: 'not_enrolled', status_detail: 'That is not an email address.' });
        return;
      }
      connect(email, String(e.data.enroll_code || '').slice(0, 128)).catch(() =>
        post({ type: 'connected', ok: false, status: 'offline', status_detail: 'The extension could not be reached; reload this page.' }),
      );
    }
  });

  // Live: the page's "Connected as …" follows the extension (enrolled, offline, re-enrolled).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ['agent_id', 'status', 'server_url', 'employee_email'].some((k) => k in changes)) status().catch(() => {});
  });
  status().catch(() => {}); // announce: the page learns the extension is here without asking
})();
