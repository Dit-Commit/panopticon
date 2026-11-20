import { lazy, Suspense } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import WorkspaceLayout from './sentinel/workspace';
import Home from './sentinel/workspaces/Home';
import './sentinel/workspace.css';
import './sentinel/motion.css';
import { LoadingRows } from './sentinel/presentation';

const SecondaryRoutes = lazy(() => import('./pages/SecondaryRoutes'));
const Inbox = lazy(() => import('./sentinel/Inbox'));
const Tools = lazy(() => import('./sentinel/Tools'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter useTransitions={false}>
        <Routes>
          <Route element={<WorkspaceLayout />}>
            <Route index element={<Home />} />
            <Route path="alerts" element={<Suspense fallback={<LoadingRows label="Loading Inbox" />}><Inbox /></Suspense>} />
            {/* Insights became a workspace on Home. */}
            <Route path="analytics" element={<Navigate to="/?ws=insights" replace />} />
            <Route path="ai-tools" element={<Suspense fallback={<LoadingRows label="Loading AI tools" />}><Tools /></Suspense>} />
            <Route path="*" element={<Suspense fallback={<LoadingRows label="Loading page" />}>
              <SecondaryRoutes />
            </Suspense>} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
