import { chartWidget, topField } from '../analyticModule';

export default chartWidget({
  chart: 'destinations', title: 'Where sensitive data tried to go', order: 23, category: 'Sensitive data', icon: 'tools', needsTools: true,
  description: 'Which AI tools received the most sensitive attempts, by outcome.',
  sizes: { default: { w: 12, h: 6 } },
  settings: [topField],
});
