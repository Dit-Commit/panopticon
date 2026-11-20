import { Link } from 'react-router-dom';
import { useMcpServers, usePolicies } from '../../../api/hooks';
import { formatNumber } from '../../../lib/format';
import { Icon } from '../../icons';
import { defineWidget } from '../types';
import './extraWidgets.css';

export default defineWidget({
  type: 'mcp-servers',
  title: 'MCP servers',
  order: 5,
  category: 'AI tools',
  icon: 'devices',
  multiple: false,
  description: 'Model Context Protocol servers discovered in employee AI clients.',
  sizes: { min: { w: 4, h: 5 }, default: { w: 6, h: 5 }, max: { w: 8, h: 6 } },
  presets: { S: { w: 4, h: 5 }, M: { w: 6, h: 5 }, L: { w: 8, h: 5 }, XL: { w: 8, h: 5 } },
  settings: [],
  useData: () => {
    const servers = useMcpServers();
    const policies = usePolicies();
    return { servers: servers.data ?? [], policies: policies.data ?? [], pending: servers.isPending };
  },
  render: ({ servers, policies, pending }) => {
    const allowList = policies.find((p) => p.scope === 'default')?.allowed_mcp_servers ?? null;
    const shown = servers.slice(0, 5);
    return (
      <section className="s-xwidget">
        <header className="s-xwidget-head">
          <div className="s-xwidget-title">
            <span className="s-tile-icon"><Icon name="devices" /></span>
            <div>
              <h2>MCP servers</h2>
              <p>{formatNumber(servers.length)} discovered across AI clients</p>
            </div>
          </div>
          <Link className="s-inline-link" to="/mcp-servers">All MCP <Icon name="arrow" /></Link>
        </header>

        {pending ? (
          <p className="s-xwidget-empty">Checking MCP inventory…</p>
        ) : shown.length === 0 ? (
          <p className="s-xwidget-empty">No MCP servers detected on endpoints.</p>
        ) : (
          <ul className="s-xlist">
            {shown.map((srv) => {
              const allowed = allowList === null || allowList.includes(srv.name);
              return (
                <li key={`${srv.client}-${srv.name}-${srv.target}`}>
                  <Link className="s-xlist-row" to="/mcp-servers">
                    <span className="s-xlist-main">
                      <strong>{srv.name}</strong>
                      <small>{srv.client} · {srv.transport} · {srv.device_count} {srv.device_count === 1 ? 'device' : 'devices'}</small>
                    </span>
                    <span className="s-xlist-meta">
                      <span className={`s-xpill ${allowed ? 'is-good' : 'is-danger'}`}>
                        {allowList === null ? 'No allow-list' : allowed ? 'Allowed' : 'Unapproved'}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  },
});
