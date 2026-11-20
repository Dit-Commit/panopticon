import { chartWidget, topField } from '../analyticModule';

export default chartWidget({
  chart: 'categories', title: 'Data categories', order: 22, category: 'Sensitive data', icon: 'stack',
  description: 'Which data types came up most often, and how Sentinel responded.',
  settings: [topField],
});
