// hook.js — the backstop. Runs in the page's own JavaScript world (manifest: "world": "MAIN")
// and wraps what the site uses to send: fetch, XMLHttpRequest and WebSocket.send. Text that
// never went through the composer (voice input, "edit message", regenerate), or a composer
// the content script didn't recognise, still passes here.
//
// Which requests: POST/PUT/PATCH with a text body to the page's own origin, and WebSocket
// text messages to it. Every supported AI site sends prompts to its own origin (ChatGPT
// /backend-api, Claude /api, Gemini /_/BardChatUi, Copilot's websocket, ...), so no per-site
// URL list is needed. Analytics to other hosts are never touched.
//
// For each such request: hold it, hand the body to content.js (postMessage; the two scripts
// share the page but not a scope), wait for a verdict:
//   allow  → send it unchanged
//   block  → fetch: a 403 answer without touching the network; XHR: abort; WebSocket: drop
//   redact → send it with the masked body (content.js re-encodes form bodies)
// content.js acknowledges every request at once; no acknowledgement in 3 s (extension
// reloaded, content script missing) → allow, so a bug here can never freeze the site.
// Clean bodies are answered "allow" at once, so normal traffic waits ~1 ms.
//
// Files and binary bodies (uploads): FormData, Blob/File, ArrayBuffer and typed arrays are
// handed over as they are (File objects survive postMessage). content.js reads files with
// files.js. A File, or FormData holding one, is checked on ANY host, because ChatGPT and
// Gemini upload attachments to storage hosts, not their own origin; anything else only on
// the site's own origin. Most files were already checked when the employee attached them;
// content.js remembers those by content hash, so they pass here without a second check.
//
// What it can't promise: the site can see this wrapper, and requests from the site's own
// Web Workers or service worker aren't wrapped. Streamed bodies (ReadableStream) and binary
// WebSocket messages aren't inspected. Where the desktop agent runs, its proxy catches what
// this misses.

(() => {
  const INSPECT = ['POST', 'PUT', 'PATCH'];
  const MAX_BODY = 1_000_000; // larger text bodies are not prompts: not inspected
  const MAX_FILE = 25 * 1024 * 1024; // files.js reads up to 10 MB; bigger ones are still decided (fail_mode)
  const sameOrigin = (url) => {
    try {
      const u = new URL(url, location.href);
      return u.host === location.host || u.hostname.endsWith('.' + location.hostname.replace(/^www\./, ''));
    } catch {
      return false;
    }
  };

  let seq = 0;
  const pending = new Map();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'panopticon-content') return;
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    clearTimeout(p.timer);
    p.resolve(e.data);
  });

  /**
   * A request body, sorted by how content.js checks it:
   *   { text }   string or URLSearchParams: scanned as text
   *   { parts }  FormData: [{ name, value: string | File }]
   *   { blob }   File, Blob, ArrayBuffer or typed array
   *   null       nothing to inspect (empty, a stream, too big)
   */
  function classify(raw) {
    if (raw == null) return null;
    if (typeof raw === 'string') return raw && raw.length <= MAX_BODY ? { text: raw } : null;
    if (raw instanceof URLSearchParams) return classify(raw.toString());
    if (raw instanceof FormData) {
      const parts = [];
      for (const [name, value] of raw.entries()) parts.push({ name, value });
      return parts.length ? { parts } : null;
    }
    if (raw instanceof Blob) return raw.size > 0 && raw.size <= MAX_FILE ? { blob: raw } : null;
    if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
      return raw.byteLength > 0 && raw.byteLength <= MAX_FILE ? { blob: new Blob([raw]) } : null;
    }
    return null; // ReadableStream and anything else
  }
  /** Same origin: everything. Other hosts: only real files (uploads), never analytics. */
  const worthChecking = (c, url) =>
    !!c && (sameOrigin(url) || (c.blob instanceof File) || (c.parts && c.parts.some((p) => p.value instanceof File)));

  /** The checked body back in the form the request needs. */
  function rebuild(c, verdict) {
    if (c.text !== undefined) return verdict.body;
    if (c.blob) return verdict.blob;
    const fd = new FormData();
    for (const p of verdict.parts) {
      if (p.value instanceof File) fd.append(p.name, p.value, p.value.name);
      else fd.append(p.name, p.value);
    }
    return fd;
  }

  /** Ask content.js about one body. Resolves to { action, body?, parts?, blob? }. */
  function ask(kind, url, body, contentType, binary) {
    return new Promise((resolve) => {
      const id = ++seq;
      // A warn banner keeps the request waiting for the employee's click. Nobody clicked in
      // 2 minutes: don't send (the employee walked away from a warning).
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ action: 'block' });
      }, 120_000);
      pending.set(id, { resolve, timer });
      window.postMessage({ source: 'panopticon-hook', id, kind, url: String(url), body, contentType: contentType || '', ...(binary || {}) }, '*');
      // If content.js isn't there (extension reloaded), don't hold the request for long.
      setTimeout(() => {
        const p = pending.get(id);
        if (p && !p.acked) {
          /* still pending after 3 s with no reply at all: give up */
          pending.delete(id);
          clearTimeout(p.timer);
          resolve({ action: 'allow' });
        }
      }, 3000);
    });
  }
  // content.js acknowledges a held request (warn) so the 3 s fallback doesn't fire.
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.source === 'panopticon-ack') {
      const p = pending.get(e.data.id);
      if (p) p.acked = true;
    }
  });

  const blocked = () =>
    new Response('{"error":"Blocked by Panopticon: the message contains sensitive data."}', {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });

  // ---------------------------------------------------------------- fetch

  const nativeFetch = window.fetch;
  window.fetch = async function (input, init) {
    try {
      const req = new Request(input, init);
      if (!INSPECT.includes(req.method)) return nativeFetch.call(this, input, init);
      let c;
      if (init && 'body' in init) c = classify(init.body);
      else if (input instanceof Request && sameOrigin(req.url)) c = classify(await req.clone().text());
      if (!worthChecking(c, req.url)) return nativeFetch.call(this, input, init);

      const contentType = req.headers.get('content-type');
      const v = c.text !== undefined
        ? await ask('fetch', req.url, c.text, contentType)
        : await ask('fetch', req.url, null, contentType, c.parts ? { parts: c.parts } : { blob: c.blob });
      if (v.action === 'block') return blocked();
      if (v.action === 'redact') {
        const headers = new Headers(req.headers);
        // A rebuilt FormData gets a new multipart boundary; let the browser write the header.
        if (c.parts) headers.delete('content-type');
        return nativeFetch.call(this, new Request(req, { body: rebuild(c, v), headers }));
      }
    } catch {
      /* anything unexpected: send the original request */
    }
    return nativeFetch.call(this, input, init);
  };

  // ---------------------------------------------------------------- XMLHttpRequest

  const XHR = XMLHttpRequest.prototype;
  const nativeOpen = XHR.open;
  const nativeSetHeader = XHR.setRequestHeader;
  const nativeSend = XHR.send;
  XHR.open = function (method, url, ...rest) {
    this.__panopticon = { method: String(method).toUpperCase(), url: String(url), contentType: '' };
    return nativeOpen.call(this, method, url, ...rest);
  };
  XHR.setRequestHeader = function (name, value) {
    if (this.__panopticon && /^content-type$/i.test(name)) this.__panopticon.contentType = String(value);
    return nativeSetHeader.call(this, name, value);
  };
  XHR.send = function (body) {
    const meta = this.__panopticon;
    let c = null;
    try {
      c = meta && INSPECT.includes(meta.method) ? classify(body) : null;
    } catch {
      c = null;
    }
    if (!worthChecking(c, meta && meta.url)) return nativeSend.call(this, body);
    const asked = c.text !== undefined
      ? ask('xhr', meta.url, c.text, meta.contentType)
      : ask('xhr', meta.url, null, meta.contentType, c.parts ? { parts: c.parts } : { blob: c.blob });
    asked.then((v) => {
      if (v.action === 'block') return this.abort();
      nativeSend.call(this, v.action === 'redact' ? rebuild(c, v) : body);
    });
  };

  // ---------------------------------------------------------------- WebSocket (Copilot and others)

  // send() returns nothing and can't wait, so each socket gets a queue: a message is sent
  // once its verdict is in, in the original order.
  const nativeWsSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data !== 'string' || data.length > MAX_BODY || !sameOrigin(this.url.replace(/^ws/, 'http'))) {
      return nativeWsSend.call(this, data);
    }
    const ws = this;
    ws.__panopticonQueue = (ws.__panopticonQueue || Promise.resolve()).then(async () => {
      const v = await ask('websocket', ws.url, data, 'application/json');
      if (v.action === 'block' || ws.readyState !== WebSocket.OPEN) return;
      nativeWsSend.call(ws, v.action === 'redact' ? v.body : data);
    });
  };
})();
