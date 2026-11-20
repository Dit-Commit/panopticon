import { Link } from 'react-router-dom';
import { useMcpServers, usePolicies } from '../../../api/hooks';
import { formatNumber } from '../../../lib/format';
import { mcpServerKey, statusOfMcpServer } from '../../../lib/mcpDiscovery';
import { Icon } from '../../icons';
import { WidgetState } from '../states';
import { defineWidget } from '../types';
import './extraWidgets.css';

export default defineWidget({
  type: 'mcp-servers', hidden: true,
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
    return { servers, policies };
  },
  render: ({ servers, policies }) => {
    const policy = policies.data?.find((p) => p.scope === 'default');
    const shown = servers.data?.slice(0, 5) ?? [];
    return (
      <section className="s-xwidget">
        <header className="s-xwidget-head">
          <div className="s-xwidget-title">
            <span className="s-tile-icon"><Icon name="devices" /></span>
            <div>
              <h2>MCP servers</h2>
              <p>{servers.data?.length ? `${formatNumber(servers.data.length)} discovery records` : 'Discovered across AI clients'}</p>
            </div>
          </div>
          <Link className="s-inline-link" to="/mcp-servers">All MCP <Icon name="arrow" /></Link>
        </header>

        <WidgetState sources={[servers]} empty={!shown.length} error="MCP inventory unavailable">
          <WidgetState sources={[policies]} error="Default policy unavailable" />
          <ul className="s-xlist">
            {shown.map((srv) => {
              const key = mcpServerKey(srv);
              const status = statusOfMcpServer(srv, policy?.allowed_mcp_servers);
              const label = !policy ? policies.isPending ? 'Checking policy' : 'Policy unknown'
                : status === 'allowed' ? 'On default list'
                : status === 'not_allowed' ? 'No visible match' : 'No default allow list';
              return (
                <li key={key}>
                  <Link className="s-xlist-row" to={`/mcp-servers?server=${encodeURIComponent(key)}`}>
                    <span className="s-xlist-main">
                      <strong>{srv.name}</strong>
                      <small>{srv.client} · {srv.transport} · {srv.device_count} {srv.device_count === 1 ? 'device' : 'devices'}</small>
                    </span>
                    <span className="s-xlist-meta">
                      <span className="s-xpill">{label}</span>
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
