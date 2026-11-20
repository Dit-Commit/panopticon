import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTimeseries } from '../../../api/hooks';
import { formatNumber } from '../../../lib/format';
import { Tooltip } from '../../Tooltip';
import { WidgetState } from '../states';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';
import { calendarFrom, dayLink, monthLabels, quartileLevels, seriesCells, type SeriesPoint } from './homeData';
import './homeWidgets.css';

/** Nine weeks cover the 60-day sample history (GitHub-style layout, R4d). */
const WEEKS = 9;
const rows = ['Mon', '', 'Wed', '', 'Fri', '', ''];

export default defineWidget({
  type: 'calendar-heat', title: 'Calendar', order: 5, category: 'Sensitive data', icon: 'clock',
  description: 'Sensitive data attempts per day for nine weeks, GitHub style: weeks as columns, stronger colour = busier day. Click a day to open it in the Inbox.',
  sizes: { min: { w: 3, h: 5 }, default: { w: 4, h: 7 }, max: { w: 6, h: 8 } },
  settings: [],
  // The server's daily series (dlp_match = sensitive data caught in a prompt or upload), so the
  // calendar shows all of the history, not only the 30 days the Home page loads.
  useData: () => useTimeseries({ bucket: 'day', from: calendarFrom(Date.now(), WEEKS), event_type: 'dlp_match' }),
  render: (series) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    const model = useMemo(() => {
      const cells = seriesCells((series.data?.points ?? []) as SeriesPoint[], Date.now(), WEEKS);
      const total = cells.reduce((sum, cell) => sum + cell.count, 0);
      return { cells, total, level: quartileLevels(cells), months: monthLabels(cells), today: cells.filter((cell) => cell.state === 'data').at(-1) };
    }, [series.data]);
    const { cells, total, level, months, today } = model;
    return <section className="s-xwidget s-calendar">
      <header className="s-xwidget-head">
        <div className="s-xwidget-title"><div>
          <h2>{total ? `${formatNumber(total)} sensitive data attempts in ${WEEKS} weeks` : 'Sensitive data attempts per day'}</h2>
          <p>Per Athens day · all sensors</p>
        </div></div>
        <div className="s-xwidget-actions"><WidgetSettingsButton /></div>
      </header>
      <WidgetState sources={[series]} empty={!total && `No sensitive data attempts in these ${WEEKS} weeks`} error="Calendar unavailable">
        <div className="s-cal" style={{ ['--weeks' as string]: WEEKS }}>
          <div className="s-cal-months" aria-hidden="true">{months.map((name, index) => <span key={index}>{name}</span>)}</div>
          <div className="s-cal-rows" aria-hidden="true">{rows.map((name, index) => <span key={index}>{name}</span>)}</div>
          <div className="s-cal-grid" role="list" aria-label="Sensitive data attempts per day">
            {cells.map((cell, index) => {
              const style = { ['--cal-i' as string]: Math.floor(index / 7) + (index % 7) };
              if (cell.state !== 'data') return <span key={cell.start} className="s-cal-cell" data-state={cell.state} role="presentation" style={style} />;
              const text = `${cell.count ? formatNumber(cell.count) : 'No'} sensitive data ${cell.count === 1 ? 'attempt' : 'attempts'} on ${cell.label}`;
              return <Tooltip key={cell.start} content={text}>
                <Link className="s-cal-cell" role="listitem" data-level={level(cell.count)} data-today={cell === today || undefined}
                  style={style} to={dayLink(cell)} aria-label={`${text}. Open in Inbox`} />
              </Tooltip>;
            })}
          </div>
        </div>
        <div className="s-cal-key" aria-label="Colour key: less to more">
          <small>Less</small>
          {[0, 1, 2, 3, 4].map((step) => <i key={step} data-level={step} />)}
          <small>More</small>
        </div>
      </WidgetState>
    </section>;
  },
});
