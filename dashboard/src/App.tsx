import { lazy, Suspense } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import Overview from './pages/Overview';
import Endpoints from './pages/Endpoints';
import Placeholder from './pages/Placeholder';
import AiTools from './pages/AiTools';
import McpServers from './pages/McpServers';
import Policies from './pages/Policies';
import Alerts from './pages/Alerts';
import Logs from './pages/Logs';
import Employees from './pages/Employees';
import EmployeeDetail from './pages/EmployeeDetail';

// Analytics pulls in the chart library, so it loads only when opened.
const Analytics = lazy(() => import('./pages/Analytics'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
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
            <Route path="*" element={<Placeholder title="Page not found" />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
