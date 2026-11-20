import { chartWidget } from '../analyticModule';

export default chartWidget({
  chart: 'heatmap', title: 'Activity by hour', order: 21, category: 'Sensitive data', icon: 'clock',
  description: 'When attempts cluster across the week, by Athens hour.',
  sizes: { min: { w: 3, h: 3 }, default: { w: 6, h: 6 } },
  settings: [{ key: 'metric', label: 'Count', default: 'sensitive', options: [
    { value: 'sensitive', label: 'Sensitive attempts' }, { value: 'all', label: 'All AI activity' },
  ] }],
});
