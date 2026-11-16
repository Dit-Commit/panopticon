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
// What it can't promise: the site can see this wrapper, and requests from the site's own
// Web Workers or service worker aren't wrapped. Where the desktop agent runs, its proxy
// catches what this misses. FormData and binary bodies (file uploads) are not inspected.

(() => {
  const INSPECT = ['POST', 'PUT', 'PATCH'];
  const MAX_BODY = 1_000_000; // larger bodies are uploads, not prompts: not inspected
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

  /** Ask content.js about one body. Resolves to { action, body? }. */
  function ask(kind, url, body, contentType) {
    return new Promise((resolve) => {
      const id = ++seq;
      // A warn banner keeps the request waiting for the employee's click. Nobody clicked in
      // 2 minutes: don't send (the employee walked away from a warning).
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ action: 'block' });
      }, 120_000);
      pending.set(id, { resolve, timer });
      window.postMessage({ source: 'panopticon-hook', id, kind, url: String(url), body, contentType: contentType || '' }, '*');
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
      if (!INSPECT.includes(req.method) || !sameOrigin(req.url)) return nativeFetch.call(this, input, init);
      const raw = init && 'body' in init ? init.body : undefined;
      if (raw instanceof FormData || raw instanceof Blob || raw instanceof ArrayBuffer || ArrayBuffer.isView(raw) || raw instanceof ReadableStream) {
        return nativeFetch.call(this, input, init);
      }
      const body = typeof raw === 'string' ? raw : raw instanceof URLSearchParams ? raw.toString() : await req.clone().text();
      if (!body || body.length > MAX_BODY) return nativeFetch.call(this, input, init);
      const v = await ask('fetch', req.url, body, req.headers.get('content-type'));
      if (v.action === 'block') return blocked();
      if (v.action === 'redact') return nativeFetch.call(this, new Request(req, { body: v.body }));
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
    const text = typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : null;
    if (!meta || !INSPECT.includes(meta.method) || !sameOrigin(meta.url) || !text || text.length > MAX_BODY) {
      return nativeSend.call(this, body);
    }
    ask('xhr', meta.url, text, meta.contentType).then((v) => {
      if (v.action === 'block') return this.abort();
      nativeSend.call(this, v.action === 'redact' ? v.body : body);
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
