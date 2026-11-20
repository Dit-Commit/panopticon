import { chartWidget } from '../analyticModule';

export default chartWidget({
  chart: 'edr', title: 'EDR detections', order: 50, category: 'EDR', icon: 'activity',
  description: 'Terminal AI activity the Linux EDR sensors recorded, by type and day.',
});
