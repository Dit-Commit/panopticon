import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

/**
 * Mocks are ON by default in `npm run dev` (no .env file needed; the root .gitignore drops .env.*).
 * `npm run dev:backend` (Vite mode "backend") or VITE_USE_MOCKS=false turns them off.
 * Production builds never include them.
 */
const useMocks =
  import.meta.env.DEV && import.meta.env.MODE !== 'backend' && import.meta.env.VITE_USE_MOCKS !== 'false';

async function enableMocks() {
  if (useMocks) {
    const { worker } = await import('./mocks/browser');
    await worker.start({ onUnhandledFrame: 'bypass', quiet: true });
  }
}

enableMocks().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
