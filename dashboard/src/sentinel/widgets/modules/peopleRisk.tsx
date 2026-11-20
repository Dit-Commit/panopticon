import { Link } from 'react-router-dom';
import { useEmployees } from '../../../api/hooks';
import { Icon } from '../../icons';
import { WidgetState } from '../states';
import { defineWidget } from '../types';
import './extraWidgets.css';

export default defineWidget({
  type: 'people-risk',
  title: 'People by 30-day risk score',
  order: 6,
  category: 'People',
  icon: 'people',
  multiple: false,
  description: 'Employees with the highest 30-day Sentinel risk scores.',
  sizes: { min: { w: 4, h: 5 }, default: { w: 6, h: 5 }, max: { w: 8, h: 6 } },
  presets: { S: { w: 4, h: 5 }, M: { w: 6, h: 5 }, L: { w: 8, h: 5 }, XL: { w: 8, h: 5 } },
  settings: [],
  useData: () => useEmployees(),
  render: (employees) => {
    const top = [...(employees.data ?? [])]
      .sort((a, b) => b.risk_score - a.risk_score || a.name.localeCompare(b.name))
      .slice(0, 5);

    return (
      <section className="s-xwidget">
        <header className="s-xwidget-head">
          <div className="s-xwidget-title">
            <span className="s-tile-icon"><Icon name="people" /></span>
            <div>
              <h2>People by 30-day risk score</h2>
              <p>Top five employees</p>
            </div>
          </div>
          <Link className="s-inline-link" to="/employees">People <Icon name="arrow" /></Link>
        </header>

        <WidgetState sources={[employees]} empty={top.length === 0} error="Employee risk scores unavailable">
          <ul className="s-xlist">
            {top.map((person) => {
              const level = person.risk_score >= 60 ? 'high' : person.risk_score >= 30 ? 'medium' : 'low';
              return (
                <li key={person.id}>
                  <Link className="s-xlist-row" to={`/employees/${person.id}`}>
                    <span className="s-xlist-main">
                      <strong>{person.name}</strong>
                      <small>{person.department} · {person.device_count} {person.device_count === 1 ? 'device' : 'devices'}</small>
                    </span>
                    <span className="s-xlist-meta">
                      <span className="s-risk-track" aria-hidden="true">
                        <span className="s-risk-fill" data-level={level} style={{ width: `${Math.min(100, Math.max(0, person.risk_score))}%` }} />
                      </span>
                      <strong>{person.risk_score}</strong>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </WidgetState>
      </section>
    );
  },
});
