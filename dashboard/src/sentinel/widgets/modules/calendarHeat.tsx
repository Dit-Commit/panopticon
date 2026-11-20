import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { formatNumber } from '../../../lib/format';
import { useActivity } from '../../data';
import { Tooltip } from '../../Tooltip';
import { WidgetState } from '../states';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';
import { calendarCells, dayLink, floodDay, heatKey, quartileLevels } from './homeData';
import './homeWidgets.css';

const rows = ['Mon', '', 'Wed', '', 'Fri', '', ''];

export default defineWidget({
  type: 'calendar-heat', title: 'Calendar', order: 5, category: 'Sensitive data', icon: 'clock',
  description: 'Sensitive attempts per day, five weeks (the loaded history), weeks as columns. Click a day to open it in the Inbox.',
  sizes: { min: { w: 3, h: 5 }, default: { w: 4, h: 7 }, max: { w: 6, h: 8 } },
  settings: [],
  useData: () => useActivity(),
  render: (activity) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    const model = useMemo(() => {
      const cells = calendarCells(activity.data ?? []);
      return { cells, max: Math.max(0, ...cells.map((cell) => cell.count)), level: quartileLevels(cells), key: heatKey(cells), flood: floodDay(cells) };
    }, [activity.data]);
    const { cells, max, level, key, flood } = model;
    return <section className="s-xwidget s-calendar">
      <header className="s-xwidget-head">
        <div className="s-xwidget-title"><div><h2>Sensitive attempts per day</h2><p>Last 5 weeks · Athens days · all sensors</p></div></div>
        <div className="s-xwidget-actions"><WidgetSettingsButton /></div>
      </header>
      <WidgetState sources={[activity]} empty={!max && 'No sensitive attempts in these 5 weeks'} error="Calendar unavailable">
        <div className="s-cal">
          <div className="s-cal-rows" aria-hidden="true">{rows.map((name, index) => <span key={index}>{name}</span>)}</div>
          <div className="s-cal-grid" role="list" aria-label="Sensitive attempts per day">
            {cells.map((cell) => {
              if (cell.state !== 'data') return <span key={cell.start} className="s-cal-cell" data-state={cell.state} role="presentation" />;
              const text = `${cell.label}: ${formatNumber(cell.count)} sensitive ${cell.count === 1 ? 'attempt' : 'attempts'}`;
              return <Tooltip key={cell.start} content={text}>
                <Link className="s-cal-cell" role="listitem" data-level={level(cell.count)} data-flood={flood === cell || undefined}
                  to={dayLink(cell)} aria-label={`${text}. Open in Inbox`} />
              </Tooltip>;
            })}
          </div>
        </div>
        <div className="s-cal-key" aria-label="Colour key">
          <span><i data-level="0" />0</span>
          {key.map(({ level, text }) => <span key={level}><i data-level={level} />{text}</span>)}
          <small>Stronger colour = busier day (quartiles)</small>
        </div>
        {flood && <p className="s-cal-flood">Busiest day: <strong>{flood.label}</strong>, {formatNumber(flood.count)} attempts</p>}
      </WidgetState>
    </section>;
  },
});
