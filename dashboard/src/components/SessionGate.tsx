import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, UNAUTHORIZED_EVENT } from '../api/client';
import { keys, useLogin, useSession } from '../api/hooks';
import { warmFor } from '../sentinel/data';
import { Logo } from '../sentinel/logo';
import { btnPrimary, input } from './Controls';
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
    const onUnauthorized = () => qc.invalidateQueries({ queryKey: keys.session });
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

function LoginPage({ expired }: { expired: boolean }) {
  const login = useLogin();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const errId = useId();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    login.mutate({ username: username.trim(), password });
  };

  const err = login.error;
  const message = !err
    ? null
    : err instanceof ApiError && err.status === 401
      ? 'Wrong username or password.'
      : err instanceof ApiError && err.status === 429
        ? 'Too many failed attempts for this user. Wait a minute and try again.'
        : err instanceof ApiError && err.status === 404
          ? 'This server has dashboard login switched off. Reload the page.'
          : err.message;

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
        <p className="mt-4 text-center text-xs text-ink-3">Demo accounts: analyst / analyst-demo · reviewer / reviewer-demo</p>
        <p className="mt-2 text-center text-xs text-ink-3">Employee names are shown as pseudonyms. Reviewers can reveal one; every reveal is logged.</p>
      </div>
    </main>
  );
}
