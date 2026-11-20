import { chartWidget } from '../analyticModule';

export default chartWidget({
  chart: 'departments', title: 'Department trends', order: 30, category: 'People', icon: 'people', needsTools: true,
  description: 'Which department, or which AI tool, recorded the most sensitive attempts day by day.',
  settings: [{ key: 'groupBy', label: 'Group by', default: 'department', options: [
    { value: 'department', label: 'Department' }, { value: 'tool', label: 'AI tool' },
  ] }],
});
