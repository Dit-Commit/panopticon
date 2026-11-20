import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { afterDemoSwitch } from '../src/api/hooks';

describe('demo switch', () => {
  it('drops the loaded Home history and its loading progress, so hidden demo events cannot stay on screen', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['sentinel', 'activity'], [{ event_id: 'demo-1', seq: 5 }]);
    qc.setQueryData(['sentinel', 'progress', 'activity'], { complete: true, cursor: null, oldest: null });
    qc.setQueryData(['sentinel', 'alerts', 'new'], [{ id: 'a1' }]);
    await afterDemoSwitch(qc, { show_demo: false });
    expect(qc.getQueryData(['sentinel', 'activity'])).toBeUndefined();
    expect(qc.getQueryData(['sentinel', 'progress', 'activity'])).toBeUndefined();
    expect(qc.getQueryData(['sentinel', 'alerts', 'new'])).toBeUndefined();
  });
  it('stores the new switch state', async () => {
    const qc = new QueryClient();
    await afterDemoSwitch(qc, { show_demo: false });
    expect(qc.getQueryData(['demo-mode'])).toEqual({ show_demo: false });
  });
});
