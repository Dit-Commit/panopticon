import { useEffect, useState } from 'react';
import { ScrollBox } from '../components/ScrollBox';
import { Link } from 'react-router-dom';
import { useQueryParams } from '../lib/queryParams';
import { useDebounced, useDepartments, useEmployees } from '../api/hooks';
import { Card, PageHeader } from '../components/Card';
import { Select, TextField } from '../components/Controls';
import { RiskMeter } from '../components/RiskMeter';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { formatDateTime, timeAgo, useNow } from '../lib/format';
import { Tooltip } from '../sentinel/Tooltip';

export default function Employees() {
  const [params, setParams, latest] = useQueryParams();
  const department = params.get('department') ?? '';
  const q = params.get('q') ?? '';
  const now = useNow();

  const set = (key: string, value: string) => {
    const next = latest();
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const [search, setSearch] = useState(q);
  const debounced = useDebounced(search);
  useEffect(() => {
    if (debounced !== q) set('q', debounced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const departments = useDepartments();
  const query = useEmployees({ department, q });
  const filtered = !!(department || q);

  return (
    <>
      <PageHeader
        title="People"
        description="Who sends the most sensitive data to AI tools, highest risk first. Click a person for their devices, events and the policy that applies to them."
        howIntro="One number per person, from what their sensors reported:"
        how={[
          {
            icon: 'insights',
            title: 'Risk from the last 30 days',
            text: '60% their single worst event, 40% how many high or critical events they had (5 points each, up to 100).',
            example: '0.6 × 75 + 0.4 × (4 × 5) = 53',
          },
          {
            icon: 'inbox',
            title: 'It fades',
            text: 'Recomputed every night, so an old event counts less, and drops out after 30 days.',
            example: 'recomputed at 03:00 Athens',
          },
          {
            icon: 'info',
            title: 'Names can be hidden',
            text: 'With dashboard login on, analysts see pseudonyms. A reviewer can reveal a name, and the server logs who did.',
            example: 'emp-4f2a → Maria Papadopoulou',
          },
        ]}
      >
        Last 30 days
      </PageHeader>

      <Card
        bodyClassName=""
        title={query.data ? `${query.data.length} ${query.data.length === 1 ? 'employee' : 'employees'}` : 'Employees'}
        action={
          <div className="flex flex-wrap items-end gap-2">
            <TextField id="q" type="search" label="Search" placeholder="Name, email or username" value={search} onChange={setSearch} className="min-w-[240px]" />
            <Select
              id="department"
              label="Department"
              value={department}
              onChange={(v) => set('department', v)}
              options={(departments.data ?? []).map((d) => ({ value: d.name, label: d.name }))}
            />
          </div>
        }
      >
        {query.isLoading ? (
          <div className="p-4">
            <SkeletonRows rows={5} />
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : !query.data?.length ? (
          filtered ? (
            <EmptyState title="No employees match">
              <button
                type="button"
                className="text-accent underline"
                onClick={() => {
                  setSearch('');
                  setParams({}, { replace: true });
                }}
              >
                Clear filters
              </button>
            </EmptyState>
          ) : (
            <EmptyState title="No employees yet">Employees come from the seed data or the company directory.</EmptyState>
          )
        ) : (
          <ScrollBox label="Employees table">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-surface-2 text-xs text-ink-3">
                <tr>
                  {['Employee', 'Department', 'Risk', 'Devices', 'Last event'].map((h) => (
                    <th key={h} scope="col" className={`px-4 py-2 font-medium ${h === 'Devices' ? 'text-right' : ''}`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {query.data.map((e) => (
                  <tr key={e.id} className="hover:bg-surface-2/60">
                    <td className="px-4 py-3">
                      <Link to={`/employees/${e.id}`} className="font-medium text-ink hover:text-accent hover:underline">
                        {e.name}
                      </Link>
                      <span className="block text-xs text-ink-3">{e.email}</span>
                    </td>
                    <td className="px-4 py-3 text-ink-2">{e.department}</td>
                    <td className="px-4 py-3">
                      <RiskMeter score={e.risk_score} />
                    </td>
                    <td className="px-4 py-3 text-right text-ink-2 tabular-nums">{e.device_count}</td>
                    <td className="px-4 py-3 text-ink-2">
                      <Tooltip content={formatDateTime(e.last_event_at)}>
                        <time dateTime={e.last_event_at ?? undefined}>
                          {timeAgo(e.last_event_at, now)}
                        </time>
                      </Tooltip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollBox>
        )}
      </Card>
    </>
  );
}
