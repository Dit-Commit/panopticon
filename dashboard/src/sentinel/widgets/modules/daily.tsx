import { chartWidget } from '../analyticModule';

export default chartWidget({
  chart: 'daily', title: 'Daily outcomes', order: 20, category: 'Sensitive data', icon: 'insights',
  description: 'Which day had the most sensitive attempts, and how Sentinel responded each day.',
});
