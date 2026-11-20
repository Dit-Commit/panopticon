import { chartWidget } from '../analyticModule';

export default chartWidget({
  chart: 'discovery', hidden: true, title: 'Discovery timeline', order: 40, category: 'AI tools', icon: 'tools', needsTools: true,
  description: 'When unapproved or unlisted AI tools first appeared.',
});
