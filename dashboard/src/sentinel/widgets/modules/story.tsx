import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAiTools } from '../../../api/hooks';
import { formatNumber } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { weekStart } from '../../model';
import { LoadError } from '../../presentation';
import { activityLink, sensitiveDestinations } from '../../weekly';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';

const newUnapprovedView = '/ai-tools?filter=new&approval=unapproved';

function useStory() {
  const activity = useActivity();
  const tools = useAiTools();
  const week = weekStart();
  const story = useMemo(() => {
    const sensitive = sensitiveDestinations((activity.data ?? []).filter((event) => event.occurred_at >= week), tools.data ?? []);
    const newUnapproved = (tools.data ?? []).filter((tool) => tool.first_seen && tool.first_seen >= week && !tool.sanctioned)
      .sort((a, b) => (b.first_seen ?? '').localeCompare(a.first_seen ?? ''))[0];
    return { sensitive, newUnapproved };
  }, [activity.data, tools.data, week]);
  return { activity, tools, ...story };
}

function Story({ data }: { data: ReturnType<typeof useStory> }) {
  const { activity, tools, sensitive, newUnapproved } = data;
  const scoped = (filters: Record<string, string> = {}) => activityLink({ scope: 'sensitive', ...filters });
  if (activity.isPending || tools.isPending) return <div className="s-chart-placeholder" role="status" aria-label="Loading weekly activity"><div aria-hidden="true"><i /><i /><i /></div></div>;
  const error = activity.isError && !activity.data ? activity : tools.isError && !tools.data ? tools : null;
  if (error) return <LoadError error={error.error} retry={error.refetch} />;
  const stopped = sensitive.counts.blocked + sensitive.counts.redacted;
  const stoppedPct = sensitive.total > 0 ? Math.round((stopped / sensitive.total) * 100) : 0;

  return <section className="s-week-story" aria-label="Summary of the last seven Athens days">
    <div className="s-week-story-head">
      <div><h2>Week story</h2><p>Last 7 Athens days</p></div>
      <WidgetSettingsButton />
    </div>
    <ul className="s-story-rows">
      <li>
        <span className="s-story-icon" data-tone="stopped"><Icon name="stop" /></span>
        <div className="s-story-body">
          <p>
            {sensitive.total ? (
              <>
                <Link className="s-story-link" to={scoped()}>
                  <strong>{formatNumber(sensitive.total)}</strong> {sensitive.total === 1 ? 'attempt' : 'attempts'}
                </Link>{' '}
                involving sensitive data this week,{' '}
                <Link className="s-story-link" to={scoped({ outcome: 'stopped' })}>
                  {stopped ? <><strong>{formatNumber(stopped)}</strong> stopped ({stoppedPct}%)</> : 'none stopped'}
                </Link>.
              </>
            ) : (
              <Link className="s-story-link" to={scoped()}>No sensitive-data attempts this week.</Link>
            )}
          </p>
        </div>
      </li>
      <li>
        <span className="s-story-icon" data-tone="leader"><Icon name="insights" /></span>
        <div className="s-story-body">
          <p>
            {sensitive.leader ? (
              <>
                <Link className="s-story-link" to={scoped({ tool: sensitive.leader.name })}>
                  <strong>{sensitive.leader.name}</strong>
                </Link>{' '}
                was the target of the most sensitive-data attempts ({formatNumber(sensitive.leader.total)}).
              </>
            ) : (
              <Link className="s-story-link" to={scoped()}>No AI tool identified for sensitive attempts.</Link>
            )}
          </p>
        </div>
      </li>
      <li>
        <span className="s-story-icon" data-tone="new"><Icon name="tools" /></span>
        <div className="s-story-body">
          <p>
            {newUnapproved ? (
              <>
                <Link className="s-story-link" to={`${newUnapprovedView}&tool=${encodeURIComponent(newUnapproved.name)}`}>
                  <strong>{newUnapproved.name}</strong>
                </Link>{' '}
                is new this week and {newUnapproved.in_catalog ? 'unapproved' : 'unlisted'}.
              </>
            ) : (
              <Link className="s-story-link" to={newUnapprovedView}>No new unapproved tools this week.</Link>
            )}
          </p>
        </div>
      </li>
    </ul>
  </section>;
}

export default defineWidget({
  type: 'story', title: 'Week story', order: 24, category: 'Sensitive data', icon: 'clock',
  description: 'What happened to sensitive data this week, in three takeaways.',
  sizes: { min: { w: 3, h: 4 }, default: { w: 4, h: 5 }, max: { w: 8, h: 7 } },
  presets: { S: { w: 3, h: 4 }, M: { w: 4, h: 5 }, L: { w: 6, h: 5 }, XL: { w: 8, h: 6 } },
  settings: [],
  useData: useStory,
  render: (data) => <Story data={data} />,
});
