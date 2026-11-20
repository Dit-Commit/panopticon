import { Link } from 'react-router-dom';
import { useAiTools } from '../../../api/hooks';
import { formatNumber } from '../../../lib/format';
import { Icon } from '../../icons';
import { defineWidget } from '../types';
import './extraWidgets.css';

export default defineWidget({
  type: 'shadow-ai',
  title: 'Shadow AI radar',
  order: 7,
  category: 'AI tools',
  icon: 'tools',
  multiple: false,
  description: 'Active unapproved and unlisted AI tools ranked by 30-day activity.',
  sizes: { min: { w: 4, h: 5 }, default: { w: 6, h: 5 }, max: { w: 8, h: 6 } },
  presets: { S: { w: 4, h: 5 }, M: { w: 6, h: 5 }, L: { w: 8, h: 5 }, XL: { w: 8, h: 5 } },
  settings: [],
  useData: () => useAiTools(),
  render: (tools) => {
    const activeUnapproved = (tools.data ?? [])
      .filter((t) => !t.sanctioned && t.events_30d > 0)
      .sort((a, b) => b.events_30d - a.events_30d || b.users_30d - a.users_30d)
      .slice(0, 5);

    return (
      <section className="s-xwidget">
        <header className="s-xwidget-head">
          <div className="s-xwidget-title">
            <span className="s-tile-icon"><Icon name="tools" /></span>
            <div>
              <h2>Shadow AI radar</h2>
              <p>Active unapproved tools · last 30 days</p>
            </div>
          </div>
          <Link className="s-inline-link" to="/ai-tools?filter=review">Review <Icon name="arrow" /></Link>
        </header>

        {activeUnapproved.length === 0 ? (
          <p className="s-xwidget-empty">No active unapproved AI tools in the last 30 days.</p>
        ) : (
          <ul className="s-xlist">
            {activeUnapproved.map((tool) => (
              <li key={tool.name}>
                <Link className="s-xlist-row" to={`/ai-tools?filter=review&tool=${encodeURIComponent(tool.name)}`}>
                  <span className="s-xlist-main">
                    <strong>{tool.name}</strong>
                    <small>{tool.users_30d} {tool.users_30d === 1 ? 'person' : 'people'} · {tool.in_catalog ? 'Unapproved' : 'Unlisted'}</small>
                  </span>
                  <span className="s-xlist-meta">
                    <span className={`s-xpill ${tool.risk_rating === 'high' ? 'is-danger' : 'is-warn'}`}>
                      {tool.risk_rating}
                    </span>
                    <strong>{formatNumber(tool.events_30d)}</strong>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  },
});
