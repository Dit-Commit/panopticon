import { Link, useRouteError } from 'react-router-dom';
import { btn } from './Controls';

/**
 * What a page shows when it throws while rendering (a route errorElement). Inside the layout
 * the navigation stays usable, and moving to another page clears the error. `bare`: the layout
 * itself failed, so this is the whole screen.
 */
export function PageError({ bare = false }: { bare?: boolean }) {
  const error = useRouteError();
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : null;
  const body = (
    <div role="alert" className="mx-auto max-w-md rounded-xl border border-line bg-surface p-6 text-center">
      <div aria-hidden className="mb-2 text-2xl text-sev-critical">
        ⚠
      </div>
      <h1 className="text-lg font-semibold text-ink">Something went wrong on this page</h1>
      <p className="mt-1 text-sm text-ink-2">
        {bare ? 'Reload the dashboard or return to Home.' : 'You can continue using the dashboard from the dock.'}
      </p>
      {detail && <p className="mt-3 rounded-md bg-surface-2 px-3 py-2 font-mono text-xs break-words text-ink-3">{detail}</p>}
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <button type="button" className={btn} onClick={() => window.location.reload()}>
          Reload
        </button>
        {bare ? (
          <a href="/" className={btn}>
            Go to Home
          </a>
        ) : (
          <Link to="/" className={btn}>
            Go to Home
          </Link>
        )}
      </div>
    </div>
  );
  return bare ? <main className="grid min-h-screen place-items-center bg-bg px-4">{body}</main> : body;
}
