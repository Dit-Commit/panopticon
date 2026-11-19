import { lazy, Suspense } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, createRoutesFromElements, Route, RouterProvider } from 'react-router-dom';
import Layout from './components/Layout';
import { PageError } from './components/PageError';
import { SessionGate } from './components/SessionGate';
import Overview from './pages/Overview';
import Endpoints from './pages/Endpoints';
import NotFound from './pages/NotFound';
import AiTools from './pages/AiTools';
import McpServers from './pages/McpServers';
import Policies from './pages/Policies';
import Alerts from './pages/Alerts';
import Logs from './pages/Logs';
import Employees from './pages/Employees';
import EmployeeDetail from './pages/EmployeeDetail';
import Extension from './pages/Extension';

// Analytics pulls in the chart library, so it loads only when opened.
const Analytics = lazy(() => import('./pages/Analytics'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});

/**
 * A data router (not <BrowserRouter>), for two things the plain one can't do:
 *   - errorElement: a page that throws while rendering shows an error inside the layout, with
 *     the navigation still there, instead of blanking the whole app;
 *   - useBlocker: Policies asks before navigating away from unsaved edits.
 */
const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<Layout />} errorElement={<PageError bare />}>
      <Route errorElement={<PageError />}>
        <Route index element={<Overview />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="logs" element={<Logs />} />
        <Route path="policies" element={<Policies />} />
        <Route path="endpoints" element={<Endpoints />} />
        <Route path="analytics" element={<Suspense fallback={<p className="text-sm text-ink-3">Loading…</p>}><Analytics /></Suspense>} />
        <Route path="ai-tools" element={<AiTools />} />
        <Route path="mcp-servers" element={<McpServers />} />
        <Route path="employees" element={<Employees />} />
        <Route path="employees/:id" element={<EmployeeDetail />} />
        <Route path="extension" element={<Extension />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Route>,
  ),
);

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionGate>
        <RouterProvider router={router} />
      </SessionGate>
    </QueryClientProvider>
  );
}
