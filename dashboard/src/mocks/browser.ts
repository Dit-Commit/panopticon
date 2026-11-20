import { setupWorker } from 'msw/browser';
import { generateDemoArrival, live } from './db';
import { handlers } from './handlers';

export const worker = setupWorker(...handlers);

/**
 * Dev-only demo controls (mocks are never in a production build):
 *   __sentinelDemoArrival()          one blocked IBAN to Mock AI · Demo Workstation
 *   __sentinelDemoArrival(3, 'afm')  a burst of three (they fold into one toast)
 *   __sentinelDemoQuiet(true)        stop the random background arrivals (also ?mock=quiet)
 * The next 2 s poll picks them up.
 */
declare global {
  interface Window {
    __sentinelDemoArrival?: (count?: number, kind?: 'iban' | 'afm' | 'api_key') => string[];
    __sentinelDemoQuiet?: (quiet?: boolean) => boolean;
  }
}
live.quiet = new URLSearchParams(location.search).get('mock') === 'quiet';
window.__sentinelDemoArrival = (count = 1, kind = 'iban') =>
  Array.from({ length: Math.max(1, Math.min(50, count)) }, () => generateDemoArrival(kind).event_id);
window.__sentinelDemoQuiet = (quiet = true) => (live.quiet = quiet);
