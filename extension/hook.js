// hook.js — the backstop. Runs in the page's own JavaScript world (manifest: "world": "MAIN")
// and wraps the functions the site uses to send: fetch and XMLHttpRequest. Text that never
// went through the composer (voice input, "edit message", regenerate) still passes here.
//
// For a POST/PUT/PATCH to one of the site's API URLs it holds the request, hands the body
// to content.js (postMessage; the two scripts share the page but not a scope) and waits
// for a verdict: block → a 403 answer without touching the network; redact → the same
// request with the masked body; allow → unchanged. No answer within 3 s → allow, so a
// bug here can never freeze the site.
//
// This script can't see sites.js (different world), so it keeps its own short list of API
// URL patterns. What it can't promise: the site can see it, and requests from the site's
// own Web Workers or service worker aren't wrapped. Where the desktop agent runs, its
// proxy catches what this misses.
//
// FormData bodies (file uploads) are not inspected in this version.

(() => {
  const API = [
    /^https?:\/\/(localhost|127\.0\.0\.1):3100\/api\/chat$/,
    /^https:\/\/(chatgpt\.com|chat\.openai\.com)\/backend-api\/(f\/)?conversation(\?|$)/, // unverified
    /^https:\/\/claude\.ai\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/completion/, // unverified
    /^https:\/\/gemini\.google\.com\/_\/BardChatUi\/data\//, // unverified
    /^https:\/\/copilot\.microsoft\.com\/c\/api\/(chat|conversations)/, // unverified
  ];
  const isAiApi = (url) => API.some((re) => re.test(url));
  const INSPECT = ['POST', 'PUT', 'PATCH'];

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

  function ask(url, body) {
    return new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ action: 'allow' });
      }, 3000);
      pending.set(id, { resolve, timer });
      window.postMessage({ source: 'panopticon-hook', id, url, body }, '*');
    });
  }

  const blocked = () =>
    new Response('{"error":"Blocked by Panopticon: the message contains sensitive data."}', {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });

  // ---------------------------------------------------------------- fetch

  const nativeFetch = window.fetch;
  window.fetch = async function (input, init) {
    let req;
    try {
      req = new Request(input, init);
      if (!INSPECT.includes(req.method) || !isAiApi(req.url)) return nativeFetch.call(this, input, init);
      const raw = init && init.body;
      if (raw instanceof FormData || raw instanceof Blob || raw instanceof ArrayBuffer) return nativeFetch.call(this, input, init);
      const body = typeof raw === 'string' ? raw : await req.clone().text();
      const v = await ask(req.url, body);
      if (v.action === 'block') return blocked();
      if (v.action === 'redact') return nativeFetch.call(this, new Request(req, { body: v.body }));
    } catch {
      /* anything unexpected: send the original request */
    }
    return nativeFetch.call(this, input, init);
  };

  // ---------------------------------------------------------------- XMLHttpRequest

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__panopticon = { method: String(method).toUpperCase(), url: String(url) };
    return nativeOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const meta = this.__panopticon;
    if (!meta || !INSPECT.includes(meta.method) || !isAiApi(new URL(meta.url, location.href).href) || typeof body !== 'string') {
      return nativeSend.call(this, body);
    }
    ask(meta.url, body).then((v) => {
      if (v.action === 'block') return this.abort();
      nativeSend.call(this, v.action === 'redact' ? v.body : body);
    });
  };
})();
