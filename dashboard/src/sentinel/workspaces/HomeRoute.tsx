import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { retiredWorkspaceTarget, workspaceStore } from './store';

/** Old `?ws=insights` and `?ws=edr` links open Analysis, unless the person still has a board with that id. */
export function HomeRoute({ children }: { children: ReactNode }) {
  const [params] = useSearchParams();
  const target = retiredWorkspaceTarget(params.get('ws'), workspaceStore.get().workspaces.map((workspace) => workspace.id));
  if (target) {
    const next = new URLSearchParams(params);
    next.set('ws', target);
    return <Navigate to={`/?${next}`} replace />;
  }
  return <>{children}</>;
}
