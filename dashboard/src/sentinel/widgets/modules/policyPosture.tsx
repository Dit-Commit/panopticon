import { Link } from 'react-router-dom';
import { usePolicies } from '../../../api/hooks';
import { formatNumber } from '../../../lib/format';
import { formatFailModeLabel, formatModeLabel } from '../../../policies/model';
import { Icon } from '../../icons';
import { dataName } from '../../model';
import { WidgetState, WidgetUnavailable } from '../states';
import { defineWidget } from '../types';
import './extraWidgets.css';

export default defineWidget({
  type: 'policy-posture', hidden: true,
  title: 'Policy posture',
  order: 4,
  category: 'Coverage',
  icon: 'policies',
  multiple: false,
  description: 'Default configuration for enforcement, data categories, and saved scope overrides.',
  sizes: { min: { w: 4, h: 5 }, default: { w: 4, h: 5 }, max: { w: 6, h: 6 } },
  presets: { S: { w: 4, h: 5 }, M: { w: 4, h: 5 }, L: { w: 6, h: 5 }, XL: { w: 6, h: 5 } },
  settings: [],
  useData: () => usePolicies(),
  render: (policies) => {
    const list = policies.data ?? [];
    const def = list.find((p) => p.scope === 'default');
    const overrides = list.filter((p) => p.scope !== 'default');
    const cats = def?.dlp_categories ?? [];
    const blockedCount = def?.blocked_ai_tools?.length ?? 0;

    return (
      <section className="s-xwidget">
        <header className="s-xwidget-head">
          <div className="s-xwidget-title">
            <span className="s-tile-icon"><Icon name="policies" /></span>
            <div>
              <h2>Policy posture</h2>
              <p>Default configuration</p>
            </div>
          </div>
          <Link className="s-inline-link" to="/policies">Edit <Icon name="arrow" /></Link>
        </header>

        <WidgetState sources={[policies]} error="Default policy unavailable">
          {def ? <>
            <div className="s-posture-grid">
              <div className="s-posture-stat">
                <span>Default mode</span>
                <strong>{formatModeLabel(def.mode)}</strong>
              </div>
              <div className="s-posture-stat">
                <span>Fail mode</span>
                <strong>{formatFailModeLabel(def.fail_mode)}</strong>
              </div>
              <div className="s-posture-stat">
                <span>Tools on default block list</span>
                <strong>{formatNumber(blockedCount)}</strong>
              </div>
              <div className="s-posture-stat">
                <span>Saved scope overrides</span>
                <strong>{formatNumber(overrides.length)}</strong>
              </div>
            </div>
            {cats.length > 0 && <div className="s-posture-cats">
              {cats.slice(0, 6).map((cat) => (
                <span key={cat} className="s-xpill">{dataName(cat)}</span>
              ))}
              {cats.length > 6 && <span className="s-xpill">+{cats.length - 6} more</span>}
            </div>}
          </> : <WidgetUnavailable retry={policies.refetch} busy={policies.isFetching}>Default policy unavailable</WidgetUnavailable>}
        </WidgetState>
      </section>
    );
  },
});
