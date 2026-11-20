import { useCallback, useRef } from 'react';
import { useSearchParams, type NavigateOptions } from 'react-router-dom';

type Init = URLSearchParams | Record<string, string>;

/**
 * useSearchParams for filter pages, with one fix: two changes in a row build on each other.
 *
 * With the plain hook, every change starts from the params of the last render. Pick a filter and
 * type in the search box before the page has re-rendered, and the search is written over the old
 * params: the filter you just picked is undone (seen on MCP servers: "On the allow list" jumped
 * back). Here, `latest()` is the last params this page asked for, so a change made before the
 * re-render still sees it. A new URL from outside (a link, Back) replaces it as soon as it renders.
 */
export function useQueryParams() {
  const [params, setSearchParams] = useSearchParams();
  const latest = useRef(params);
  const rendered = useRef(params);
  if (rendered.current !== params) {
    // The URL changed (ours, a link or Back): from now on that is the latest.
    rendered.current = params;
    latest.current = params;
  }
  const setParams = useCallback(
    (next: Init, options: NavigateOptions = { replace: true }) => {
      const p = new URLSearchParams(next);
      latest.current = p;
      setSearchParams(p, options);
    },
    [setSearchParams],
  );
  return [params, setParams, () => new URLSearchParams(latest.current)] as const;
}
