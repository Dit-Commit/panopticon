import { ApiError } from '../../api/client';
import type { DemoMode } from '../../api/schema';

export function demoAction(mode: DemoMode | undefined, error: unknown, pending: boolean, sample: boolean) {
  const supported = typeof mode?.show_demo === 'boolean';
  const unsupported = error instanceof ApiError && [404, 405, 501].includes(error.status);
  const sampleNotice = sample ? ' This dashboard is showing a sample environment.' : '';
  return {
    title: supported ? (mode.show_demo ? 'Hide demo data' : 'Show demo data') : 'Demo data settings',
    description: supported ? 'Show or hide the sample organisation, demo sensors and their events.' + sampleNotice
      : unsupported ? 'This server does not provide a live demo data switch. Open for server setup options.' + sampleNotice
      : pending ? 'Checking whether this server can switch demo data.' + sampleNotice
      : 'Demo data settings are unavailable. Select to retry.' + sampleNotice,
    next: supported ? !mode.show_demo : undefined,
    disabled: pending && !supported,
    retry: !supported && !unsupported && !pending,
  };
}
