import { lazy, Suspense } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, createRoutesFromElements, Navigate, Route, RouterProvider } from 'react-router-dom';
import { PageError } from './components/PageError';
import { SessionGate } from './components/SessionGate';
import { TourProvider } from './components/Tour';
import WorkspaceLayout from './sentinel/workspace';
import Home from './sentinel/workspaces/Home';
import { HomeRoute } from './sentinel/workspaces/HomeRoute';
import { LoadingRows } from './sentinel/presentation';
import './sentinel/workspace.css';
import './sentinel/motion.css';

const Inbox = lazy(() => import('./sentinel/Inbox'));
const Tools = lazy(() => import('./sentinel/Tools'));
const Extension = lazy(() => import('./pages/Extension'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});

function secondary(name: keyof typeof import('./pages/SecondaryRoutes')) {
  const Page = lazy(async () => ({ default: (await import('./pages/SecondaryRoutes'))[name] }));
  return <Suspense fallback={<LoadingRows label="Loading page" />}><Page /></Suspense>;
}

// The data router keeps page errors inside the workspace and supports blocking dirty policy edits.
const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<TourProvider><WorkspaceLayout /></TourProvider>} errorElement={<PageError bare />}>
      <Route errorElement={<PageError />}>
        <Route index element={<HomeRoute><Home /></HomeRoute>} />
        <Route path="alerts" element={<Suspense fallback={<LoadingRows label="Loading Inbox" />}><Inbox /></Suspense>} />
        <Route path="analytics" element={<Navigate to="/?ws=analysis" replace />} />
        <Route path="ai-tools" element={<Suspense fallback={<LoadingRows label="Loading AI tools" />}><Tools /></Suspense>} />
        <Route path="extension" element={<Suspense fallback={<LoadingRows label="Loading browser extension" />}><Extension /></Suspense>} />
        <Route path="help" element={secondary('Help')} />
        <Route path="logs" element={secondary('Logs')} />
        <Route path="policies" element={secondary('Policies')} />
        <Route path="endpoints" element={secondary('Endpoints')} />
        <Route path="mcp-servers" element={secondary('McpServers')} />
        <Route path="employees" element={secondary('Employees')} />
        <Route path="employees/:id" element={secondary('EmployeeDetail')} />
        <Route path="*" element={secondary('NotFound')} />
      </Route>
    </Route>,
  ),
);

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionGate>
        <RouterProvider router={router} useTransitions={false} />
      </SessionGate>
    </QueryClientProvider>
  );
}
