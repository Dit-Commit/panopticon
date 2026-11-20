import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { DEMO_ACCOUNTS, LoginPage, loginErrorMessage, recheckSessionOn401 } from '../src/components/SessionGate';

const render = () =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(LoginPage, { expired: false })));

afterEach(() => vi.unstubAllEnvs());

describe('login demo buttons', () => {
  it('render by default', () => {
    const html = render();
    expect(html).toContain('Explore as analyst');
    expect(html).toContain('Explore as reviewer');
  });
  it('are hidden when VITE_DEMO_LOGIN is off', () => {
    vi.stubEnv('VITE_DEMO_LOGIN', 'off');
    const html = render();
    expect(html).not.toContain('Explore as');
    expect(html).not.toContain('demo account');
  });
});

describe('demo sign-in', () => {
  it('uses the public demo credentials from .env.example', () => {
    expect(DEMO_ACCOUNTS.analyst).toMatchObject({ username: 'analyst', password: 'analyst-demo' });
    expect(DEMO_ACCOUNTS.reviewer).toMatchObject({ username: 'reviewer', password: 'reviewer-demo' });
  });
  it('says the demo account is unavailable when the server refuses it', () => {
    const tried = { username: 'analyst', password: 'analyst-demo' };
    expect(loginErrorMessage(new ApiError(401, 'x'), tried)).toBe('Demo account not available on this deployment');
  });
  it('keeps the normal wrong-password message for the form', () => {
    expect(loginErrorMessage(new ApiError(401, 'x'), { username: 'analyst', password: 'nope' })).toBe('Wrong username or password.');
  });
});

describe('sign-in gate and 401s', () => {
  const settled = (error: Error | null) => ({ error, fetchStatus: 'idle' as const });
  it('does not re-ask while the sign-in page is showing (it would remount and replay its entrance)', () => {
    expect(recheckSessionOn401(settled(new ApiError(401, 'sign in first')))).toBe(false);
  });
  it('does not re-ask while the session request is still on its way', () => {
    expect(recheckSessionOn401({ error: null, fetchStatus: 'fetching' })).toBe(false);
  });
  it('re-asks when a signed-in session (or a failed probe) meets a 401', () => {
    expect(recheckSessionOn401(settled(null))).toBe(true);
    expect(recheckSessionOn401(settled(new ApiError(500, 'boom')))).toBe(true);
  });
});
