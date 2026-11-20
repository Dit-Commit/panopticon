import { chartWidget, topField } from '../analyticModule';

export default chartWidget({
  chart: 'adoption', hidden: true, title: 'AI tools by people', order: 41, category: 'AI tools', icon: 'people', needsTools: true,
  description: 'Which AI tool reached the most identified people.',
  settings: [topField],
});
