import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient, type QueryState } from '@tanstack/react-query';
import { ApiError, UNAUTHORIZED_EVENT } from '../api/client';
import { keys, useLogin, useSession } from '../api/hooks';
import { warmFor } from '../sentinel/data';
import { Logo } from '../sentinel/logo';
import { btn, btnPrimary, input } from './Controls';
import { LifeBackground } from './LifeBackground';

/**
 * Dashboard login (decision D4). The server runs with or without it (DASHBOARD_LOGIN); GET
 * /api/session tells which, so the same build works both ways:
 *   - off (the demo default): the app shows at once, nothing changes;
 *   - on, signed in: the app, with the user and Sign out in the dock menu;
 *   - on, not signed in (401): the sign-in page.
 * Any 401 later (session expired, signed out in another tab, server restarted) re-asks the
 * server and lands back on the sign-in page.
 *
 * If /api/session itself fails another way (an older server without it, a 500, offline), the
 * app shows anyway: every page has its own error state, and a lock-out would be worse.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const session = useSession();
  const qc = useQueryClient();

  // No waterfall: the first data requests start now, beside /api/session. With login off (the
  // default) they are the page's data; with login on they 401 and are discarded at sign-in.
  useEffect(() => { warmFor(qc, window.location.pathname); }, [qc]);

  useEffect(() => {
    const onUnauthorized = () => {
      if (recheckSessionOn401(qc.getQueryState(keys.session))) void qc.invalidateQueries({ queryKey: keys.session });
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [qc]);

  if (session.isPending) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <p role="status" aria-label="Loading" className="text-sm text-ink-3">
          Loading…
        </p>
      </div>
    );
  }
  const signedOut = session.error instanceof ApiError && session.error.status === 401;
  if (signedOut || (session.data?.login_required && !session.data.username)) {
    return <LoginPage expired={signedOut && !!session.data?.username} />;
  }
  return <>{children}</>;
}

/**
 * Whether a 401 from some request should make the gate ask /api/session again. Not while the gate
 * already shows the sign-in page (the page's own background requests 401 by design) or is still
 * asking: with no session data, a refetch puts the query back to pending, the gate shows
 * "Loading…" for a moment and the sign-in page mounts again (its entrance played twice, and what
 * was typed was lost). A signed-in session that ends (expiry, sign-out elsewhere) is still caught.
 */
export function recheckSessionOn401(state: Pick<QueryState, 'error' | 'fetchStatus'> | undefined) {
  if (!state || state.fetchStatus === 'fetching') return false;
  return !(state.error instanceof ApiError && state.error.status === 401);
}

/** The public demo accounts (documented in .env.example). They go through the normal sign-in. */
export const DEMO_ACCOUNTS = {
  analyst: { username: 'analyst', password: 'analyst-demo', label: 'Explore as analyst' },
  reviewer: { username: 'reviewer', password: 'reviewer-demo', label: 'Explore as reviewer' },
} as const;

/** Build-time switch: on unless VITE_DEMO_LOGIN=off (read when rendered, so tests can set it). */
export const demoLoginEnabled = () => import.meta.env.VITE_DEMO_LOGIN !== 'off';

function Spinner() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="mr-2 inline h-4 w-4 animate-spin" fill="none" stroke="currentColor" strokeWidth="3">
      <circle cx="12" cy="12" r="9" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9" strokeLinecap="round" />
    </svg>
  );
}

/** What the error area says. A refused demo account means the deployment changed its users. */
export function loginErrorMessage(err: Error, tried?: { username: string; password: string }): string {
  const status = err instanceof ApiError ? err.status : 0;
  const triedDemo = Object.values(DEMO_ACCOUNTS).some((a) => a.username === tried?.username && a.password === tried?.password);
  if (triedDemo && (status === 401 || status === 404)) return 'Demo account not available on this deployment';
  if (status === 401) return 'Wrong username or password.';
  if (status === 429) return 'Too many failed attempts for this user. Wait a minute and try again.';
  if (status === 404) return 'This server has dashboard login switched off. Reload the page.';
  return err.message;
}

export function LoginPage({ expired }: { expired: boolean }) {
  const login = useLogin();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const errId = useId();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    login.mutate({ username: username.trim(), password });
  };

  const demo = demoLoginEnabled();
  const signInAs = (kind: keyof typeof DEMO_ACCOUNTS) => {
    const { username, password } = DEMO_ACCOUNTS[kind];
    login.mutate({ username, password });
  };
  const message = login.error ? loginErrorMessage(login.error, login.variables) : null;

  return (
    // Always dark (the `dark` class), whatever the app theme: this is the cinematic moment 1.
    <main className="dark relative grid min-h-screen place-items-center overflow-hidden bg-bg px-4 py-10">
      <LifeBackground />
      <div className="login-card appear relative w-full max-w-sm rounded-2xl border border-line p-6">
        <h1 className="flex items-center justify-center gap-2 text-xl font-semibold text-ink">
          <Logo size={28} className="text-accent" />
          Panopticon Sentinel
        </h1>
        <h2 className="mt-1 mb-5 text-center text-sm font-normal text-ink-2">Sign in to the analyst console</h2>
        <form onSubmit={submit} aria-describedby={message ? errId : undefined}>
          {expired && <p className="mb-3 text-xs text-ink-2">Your session ended. Sign in again to continue.</p>}
          <label htmlFor="login-user" className="mb-1 block text-xs font-medium text-ink-2">
            Username
          </label>
          <input
            id="login-user"
            autoComplete="username"
            autoFocus
            required
            maxLength={64}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className={`${input} w-full text-sm`}
          />
          <label htmlFor="login-pass" className="mt-3 mb-1 block text-xs font-medium text-ink-2">
            Password
          </label>
          <input
            id="login-pass"
            type="password"
            autoComplete="current-password"
            required
            maxLength={200}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`${input} w-full text-sm`}
          />
          {message && (
            <p id={errId} role="alert" className="mt-3 text-sm text-ink">
              <span aria-hidden className="mr-1 text-sev-critical">
                ⚠
              </span>
              {message}
            </p>
          )}
          <button type="submit" disabled={login.isPending} className={`${btnPrimary} mt-4 w-full py-2 text-sm`}>
            {login.isPending ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {demo && (
          <div className="mt-4">
            <p className="mb-3 flex items-center gap-3 text-xs text-ink-3">
              <span aria-hidden className="h-px flex-1 bg-line" />
              or sign in with a demo account
              <span aria-hidden className="h-px flex-1 bg-line" />
            </p>
            <div className="grid gap-2">
              {(['analyst', 'reviewer'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  disabled={login.isPending}
                  onClick={() => signInAs(kind)}
                  className={`${kind === 'analyst' ? btnPrimary : btn} w-full py-2 text-sm`}
                >
                  {login.isPending && login.variables?.username === kind && <Spinner />}
                  {DEMO_ACCOUNTS[kind].label}
                </button>
              ))}
            </div>
          </div>
        )}
        <p className="mt-3 text-center text-xs text-ink-3">Analysts see pseudonyms; reviewers can reveal a name, and every reveal is logged.</p>
      </div>
    </main>
  );
}
