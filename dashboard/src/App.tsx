import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import Overview from './pages/Overview';
import Endpoints from './pages/Endpoints';
import Placeholder from './pages/Placeholder';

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
            <Route path="alerts" element={<Placeholder title="Alerts" />} />
            <Route path="logs" element={<Placeholder title="Logs" />} />
            <Route path="policies" element={<Placeholder title="Policies" />} />
            <Route path="endpoints" element={<Endpoints />} />
            <Route path="analytics" element={<Placeholder title="Analytics" />} />
            <Route path="ai-tools" element={<Placeholder title="AI tools" />} />
            <Route path="employees" element={<Placeholder title="Employees" />} />
            <Route path="*" element={<Placeholder title="Page not found" />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
