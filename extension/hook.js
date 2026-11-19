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
//   block  → fetch and XHR: a 403 answer made here, without touching the network; WebSocket: drop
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
  // Text bodies up to MAX_TEXT go to content.js, which scans the first 2M characters and lets
  // fail_mode decide about an unread rest. A longer one isn't handed over at all ({ tooBig }):
  // fail_mode decides. (Bodies used to pass unchecked past 1 MB: padding a prompt with spaces
  // got it past this backstop.)
  const MAX_TEXT = 25_000_000;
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
   *   { tooBig } a string over MAX_TEXT: content.js decides by fail_mode
   *   null       nothing to inspect (empty, a stream, a blob over MAX_FILE)
   */
  function classify(raw) {
    if (raw == null) return null;
    if (typeof raw === 'string') return !raw ? null : raw.length <= MAX_TEXT ? { text: raw } : { tooBig: true };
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

  /** What to hand content.js for a classified body other than plain text. */
  const binaryOf = (c) => (c.tooBig ? { tooBig: true } : c.parts ? { parts: c.parts } : { blob: c.blob });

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

  // What a blocked request answers, for fetch and XHR alike: a 403 with a JSON error, made
  // here without touching the network. Sites already handle a 403 from their own server.
  const BLOCKED_STATUS = 403;
  const BLOCKED_BODY = '{"error":"Blocked by Panopticon: the message contains sensitive data."}';
  const blocked = () =>
    new Response(BLOCKED_BODY, { status: BLOCKED_STATUS, headers: { 'Content-Type': 'application/json' } });

  // ---------------------------------------------------------------- fetch

  const nativeFetch = window.fetch;
  window.fetch = async function (input, init) {
    // Build the Request once and send that same object on every path. new Request(input)
    // takes over the body of a Request passed as `input` (input.bodyUsed becomes true), so
    // sending the original afterwards fails with "already been used" and breaks the site's
    // fetch(new Request(...)) calls. fetch(input, init) does exactly this construction itself.
    let req;
    try {
      req = new Request(input, init);
    } catch {
      return nativeFetch.call(this, input, init); // invalid arguments: let the browser give its own error
    }
    // Requests that pass unchanged go out with the page's own arguments, exactly as it made them,
    // whenever those are still usable. Only when building `req` used them up (a Request with a
    // body, or a stream body, which the constructor locks) is `req` sent in their place.
    const reusable = !(input instanceof Request) && !(init && init.body instanceof ReadableStream);
    const passThrough = () => (reusable ? nativeFetch.call(this, input, init) : nativeFetch.call(this, req));
    let decided = false; // a block or redact verdict is in: from here on, never send the raw body
    try {
      if (!INSPECT.includes(req.method)) return passThrough();
      let c;
      if (init && 'body' in init) c = classify(init.body);
      else if (input instanceof Request && sameOrigin(req.url)) c = classify(await req.clone().text());
      if (!worthChecking(c, req.url)) return passThrough();

      const contentType = req.headers.get('content-type');
      const v = c.text !== undefined
        ? await ask('fetch', req.url, c.text, contentType)
        : await ask('fetch', req.url, null, contentType, binaryOf(c));
      if (v.action === 'block') return blocked();
      if (v.action === 'redact') {
        decided = true;
        const headers = new Headers(req.headers);
        // A rebuilt FormData gets a new multipart boundary; let the browser write the header.
        if (c.parts) headers.delete('content-type');
        return nativeFetch.call(this, new Request(req, { body: rebuild(c, v), headers }));
      }
    } catch {
      // Something unexpected. Before a verdict: send the request as the page made it (a bug
      // here must never break the site). After a redact verdict: refuse it, never the raw body.
      if (decided) return blocked();
    }
    return passThrough();
  };

  // ---------------------------------------------------------------- XMLHttpRequest

  const XHR = XMLHttpRequest.prototype;
  const nativeOpen = XHR.open;
  const nativeSetHeader = XHR.setRequestHeader;
  const nativeSend = XHR.send;

  // A blocked XHR is finished as if the server had answered 403 with BLOCKED_BODY, so the
  // site's onload / onreadystatechange / onloadend run and its request settles. (abort() on a
  // request whose native send() never ran fires no events at all, so the site would wait
  // forever.) The answer is set on this one object's own properties; open() removes them, so
  // a reused XHR behaves normally again.
  const FAKED = ['readyState', 'status', 'statusText', 'responseText', 'response', 'responseURL', 'responseXML', 'getResponseHeader', 'getAllResponseHeaders'];
  function finishBlocked(xhr, url) {
    const type = xhr.responseType;
    const response = type === 'json' ? JSON.parse(BLOCKED_BODY)
      : type === 'arraybuffer' ? new TextEncoder().encode(BLOCKED_BODY).buffer
      : type === 'blob' ? new Blob([BLOCKED_BODY], { type: 'application/json' })
      : type === 'document' ? null
      : BLOCKED_BODY;
    const values = {
      readyState: XMLHttpRequest.DONE, status: BLOCKED_STATUS, statusText: 'Forbidden', responseText: BLOCKED_BODY,
      response, responseURL: (() => { try { return new URL(url, location.href).href; } catch { return ''; } })(), responseXML: null,
    };
    for (const [name, value] of Object.entries(values)) Object.defineProperty(xhr, name, { configurable: true, get: () => value });
    Object.defineProperty(xhr, 'getResponseHeader', { configurable: true, value: (n) => (/^content-type$/i.test(String(n)) ? 'application/json' : null) });
    Object.defineProperty(xhr, 'getAllResponseHeaders', { configurable: true, value: () => 'content-type: application/json\r\n' });
    // A finished request fires readystatechange (DONE), then load, then loadend.
    const size = BLOCKED_BODY.length;
    xhr.dispatchEvent(new Event('readystatechange'));
    xhr.dispatchEvent(new ProgressEvent('load', { lengthComputable: true, loaded: size, total: size }));
    xhr.dispatchEvent(new ProgressEvent('loadend', { lengthComputable: true, loaded: size, total: size }));
  }

  XHR.open = function (method, url, async) {
    for (const name of FAKED) delete this[name]; // a blocked answer from an earlier use of this object
    this.__panopticon = {
      method: String(method).toUpperCase(),
      url: String(url),
      contentType: '',
      // open(m, u, false) is synchronous. WebIDL turns an explicit undefined into false too,
      // so "given and falsy" is the browser's own rule.
      sync: arguments.length >= 3 && !async,
    };
    return nativeOpen.apply(this, arguments); // same arguments, same count: open(m, u) ≠ open(m, u, undefined)
  };
  XHR.setRequestHeader = function (name, value) {
    if (this.__panopticon && /^content-type$/i.test(name)) this.__panopticon.contentType = String(value);
    return nativeSetHeader.call(this, name, value);
  };
  // The site may give up on a request while it waits for our verdict; then the verdict must
  // neither send it nor fake an answer for it.
  const nativeAbort = XHR.abort;
  XHR.abort = function () {
    if (this.__panopticon) this.__panopticon.abandoned = true;
    return nativeAbort.apply(this, arguments);
  };
  XHR.send = function (body) {
    const meta = this.__panopticon;
    // A synchronous request must have its answer when send() returns, so it can't wait for a
    // verdict; holding it would silently turn it asynchronous and break the caller. Sites
    // don't send prompts this way (sync XHR is deprecated on the main thread); the composer
    // check still covers typed text.
    if (!meta || meta.sync) return nativeSend.apply(this, arguments);
    let c = null;
    try {
      c = INSPECT.includes(meta.method) ? classify(body) : null;
    } catch {
      c = null;
    }
    if (!worthChecking(c, meta.url)) return nativeSend.apply(this, arguments);
    const asked = c.text !== undefined
      ? ask('xhr', meta.url, c.text, meta.contentType)
      : ask('xhr', meta.url, null, meta.contentType, binaryOf(c));
    asked.then((v) => {
      if (meta.abandoned || this.__panopticon !== meta) return; // aborted, or re-opened as a new request
      if (v.action === 'block') return finishBlocked(this, meta.url);
      let out = body;
      if (v.action === 'redact') {
        try {
          out = rebuild(c, v);
        } catch {
          return finishBlocked(this, meta.url); // never send the raw body after a redact verdict
        }
      }
      try {
        nativeSend.call(this, out);
      } catch {
        /* the site aborted or re-opened this request while it waited: nothing to send */
      }
    });
  };

  // ---------------------------------------------------------------- WebSocket (Copilot and others)

  // send() returns nothing and can't wait, so each socket gets a queue: a message is sent
  // once its verdict is in, in the original order.
  const nativeWsSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data !== 'string' || !data || !sameOrigin(this.url.replace(/^ws/, 'http'))) {
      return nativeWsSend.call(this, data);
    }
    const ws = this;
    const big = data.length > MAX_TEXT;
    ws.__panopticonQueue = (ws.__panopticonQueue || Promise.resolve()).then(async () => {
      const v = big
        ? await ask('websocket', ws.url, null, 'application/json', { tooBig: true })
        : await ask('websocket', ws.url, data, 'application/json');
      if (v.action === 'block' || ws.readyState !== WebSocket.OPEN) return;
      try {
        nativeWsSend.call(ws, v.action === 'redact' ? v.body : data);
      } catch {
        /* the socket closed meanwhile; a throw here must not stop the messages queued after it */
      }
    });
  };
})();
