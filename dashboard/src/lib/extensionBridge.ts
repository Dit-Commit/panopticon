import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Talks to the browser extension's bridge.js (extension/bridge.js), which the extension runs on
 * the dashboard's own page (http://localhost:3000 in the demo). Over window.postMessage:
 *   page → { source: 'panopticon-dashboard', type: 'hello' | 'connect', email?, enroll_code? }
 *   bridge → { source: 'panopticon-extension', type: 'status' | 'connected', … }
 * The bridge announces itself when it loads and again whenever the extension's state changes,
 * so this follows it live. The server it enrolls with is this page's own address: the extension
 * takes it from Chrome, never from the message.
 */

const FROM_PAGE = 'panopticon-dashboard';
const FROM_EXTENSION = 'panopticon-extension';
/** How long to wait for the bridge before saying it isn't here (it answers in a few ms). */
const DETECT_MS = 1500;

export type ExtensionStatus = {
  version: string;
  enrolled: boolean; // enrolled with THIS dashboard's server
  server_url: string | null;
  email: string | null;
  status: string; // ok | offline | degraded | not_enrolled
  status_detail: string | null;
};
export type ConnectResult = { ok: boolean; status: string; status_detail: string | null };

const post = (msg: object) => window.postMessage({ source: FROM_PAGE, ...msg }, window.location.origin);

export function useExtensionBridge() {
  const [presence, setPresence] = useState<'checking' | 'yes' | 'no'>('checking');
  const [status, setStatus] = useState<ExtensionStatus | null>(null);
  const waiting = useRef<((r: ConnectResult) => void) | null>(null);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== window.location.origin) return;
      const d = e.data;
      if (!d || d.source !== FROM_EXTENSION) return;
      if (d.type === 'status') {
        setStatus(d as ExtensionStatus);
        setPresence('yes');
      }
      if (d.type === 'connected' && waiting.current) {
        waiting.current(d as ConnectResult);
        waiting.current = null;
      }
    };
    window.addEventListener('message', onMessage);
    post({ type: 'hello' });
    const timer = window.setTimeout(() => setPresence((p) => (p === 'checking' ? 'no' : p)), DETECT_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };
  }, []);

  /** Enroll this browser with this dashboard's server as `email`. Resolves with the extension's answer. */
  const connect = useCallback(
    (email: string, enrollCode?: string) =>
      new Promise<ConnectResult>((resolve) => {
        waiting.current = resolve;
        post({ type: 'connect', email, enroll_code: enrollCode || '' });
        // Enrolling is one call to the server; 20 s means the extension isn't answering.
        window.setTimeout(() => {
          if (waiting.current === resolve) {
            waiting.current = null;
            resolve({ ok: false, status: 'offline', status_detail: 'No answer from the extension. Reload this page and try again.' });
          }
        }, 20_000);
      }),
    [],
  );

  return { presence, status, connect };
}
