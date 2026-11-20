import { lazy, memo, Suspense, useCallback, useMemo } from 'react';
import { useAiTools } from '../../api/hooks';
import { useCoveredActivity } from '../data';
import { ChartSkeleton } from './ChartFrame';
import type { IconName } from '../icons';
import type { AnalyticId, ChartOptions, Range, Source } from './analyticsData';
import { defineWidget, type Category, type SettingField, type Settings, type Size, type SizeSpec, type WidgetContext } from './types';

// The chart renderer and its data shaping load with the first chart, not with the app.
const AnalyticsWidget = lazy(() => import('./AnalyticsWidget'));

export const rangeField: SettingField = {
  key: 'range', label: 'Time range', default: '7',
  options: [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }],
};
export const topField: SettingField = {
  key: 'top', label: 'Rows shown', default: 'auto',
  options: [{ value: 'auto', label: 'Fit to size' }, ...['4', '6', '8', '12'].map((value) => ({ value, label: `Top ${value}` }))],
};

type Input = { source: Source; pending: boolean; error: unknown; stale: boolean; updatedAt: number; retry: () => unknown };

/** Shared data hook for every chart: the 30-day activity feed (one cached query) and, for tool charts, the catalog. */
export function useChartSource(range: Range, needsTools: boolean): Input {
  const activity = useCoveredActivity(range);
  const tools = useAiTools(needsTools);
  const updatedAt = activity.dataUpdatedAt;
  const source = useMemo(() => ({
    events: activity.data ?? [],
    tools: tools.data ?? [],
    range,
    now: updatedAt || Date.now(),
  }), [activity.data, tools.data, range, updatedAt]);
  const activityError = activity.isError && !activity.data ? activity.error : null;
  const toolsError = needsTools && tools.isError && !tools.data ? tools.error : null;
  const error = activityError ?? toolsError;
  // Wait for each query's data, so a pending or disabled query never renders as zeros, and for
  // history covering the range, so the chart doesn't draw the first page and then jump.
  const ready = activity.data !== undefined && !activity.waiting && (!needsTools || tools.data !== undefined);
  const pending = !error && !ready;
  const stale = activity.isRefetchError || (needsTools && tools.isRefetchError);
  const retry = useCallback(() => Promise.all([
    activity.refetch(),
    ...(needsTools ? [tools.refetch()] : []),
  ]), [activity.refetch, needsTools, tools.refetch]);
  return useMemo(() => ({ source, pending, error, stale, updatedAt, retry }), [source, pending, error, stale, updatedAt, retry]);
}

const AnalyticCard = memo(function AnalyticCard({ chart, title, size, input, settings, setSetting, preview }: {
  chart: AnalyticId; title: string; size: Size; input: Input; settings: Settings; setSetting: WidgetContext['setSetting']; preview: boolean;
}) {
  const { top, metric, groupBy } = settings;
  const options = useMemo<ChartOptions>(() => ({
    ...(top && top !== 'auto' && { top: Number(top) }),
    ...(metric === 'all' && { metric: 'all' }),
    ...(groupBy === 'tool' && { groupBy: 'tool' }),
  }), [top, metric, groupBy]);
  const showMonth = useCallback(() => setSetting('range', '30'), [setSetting]);
  return <Suspense fallback={<ChartSkeleton />}>
    <AnalyticsWidget id={chart} title={title} size={size} source={input.source} pending={input.pending} error={input.error} retry={input.retry}
      stale={input.stale} updatedAt={input.updatedAt} options={options} showMonth={preview ? undefined : showMonth} />
  </Suspense>;
});

/** A chart widget module: shared range setting, shared data hook, the shared chart renderer. */
export function chartWidget({ chart, needsTools = false, multiple = true, settings = [], sizes, ...meta }: {
  chart: AnalyticId; type?: string; hidden?: boolean; title: string; description: string; category: Category; icon: IconName; order: number;
  needsTools?: boolean; multiple?: boolean; settings?: SettingField[]; sizes?: Partial<SizeSpec>;
}) {
  return defineWidget<Input>({
    type: meta.type ?? chart, ...meta, multiple,
    sizes: { min: { w: 3, h: 3 }, default: { w: 6, h: 6 }, max: { w: 12, h: 10 }, ...sizes },
    settings: [rangeField, ...settings],
    useData: (values) => useChartSource(Number(values.range) === 30 ? 30 : 7, needsTools),
    render: (input, { size, settings: values, setSetting, preview }) => <AnalyticCard chart={chart} title={meta.title} size={size}
      input={input} settings={values} setSetting={setSetting} preview={preview} />,
  });
}
