import type { ReactNode, Ref } from 'react';
import { Link } from 'react-router-dom';
import { ErrorState } from '../components/States';
import type { ActionTaken, Severity, StoredEvent } from '../api/schema';
import { formatBytes, formatDateTime, formatNumber, formatTime, label, timeAgo, useNow } from '../lib/format';
import { Icon, type IconName } from './icons';
import { dataCategories, dataName, eventSentence, outcomeNames, outcomes, personName, since, toolName, type Incident } from './model';
import { Tooltip } from './Tooltip';

const outcomeIcons: Record<ActionTaken, IconName> = { blocked: 'stop', warned: 'warning', redacted: 'mask', logged: 'dot' };
export function Outcome({ action, ref }: { action: ActionTaken; ref?: Ref<HTMLSpanElement> }) {
  return <span ref={ref} className="s-outcome" data-outcome={action}><Icon name={outcomeIcons[action]} />{outcomeNames[action]}</span>;
}
export function OutcomeLegend() {
  return <ul className="s-outcome-legend" aria-label="Outcomes">{outcomes.map((action) => <li key={action} data-outcome={action}>
    <span aria-hidden="true" />{outcomeNames[action]}
  </li>)}</ul>;
}
export function SeverityMark({ severity }: { severity: Severity }) {
  return <span className="s-severity" data-severity={severity}><span aria-hidden="true" />{label(severity)}</span>;
}
export function DemoChip() {
  return <span className="s-demo-chip">Demo</span>;
}

export function HumanTime({ time, now }: { time: string; now?: number }) {
  return now === undefined ? <LiveHumanTime time={time} /> : (
    <Tooltip content={`${formatDateTime(time)} Athens`}>
      <time dateTime={time}>{timeAgo(time, now)}</time>
    </Tooltip>
  );
}

function LiveHumanTime({ time }: { time: string }) {
  return <HumanTime time={time} now={useNow()} />;
}

export function PageHeading({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return <header className="s-page-heading" data-tour="page">
    <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
    {children && <div className="s-heading-controls">{children}</div>}
  </header>;
}

export function LoadingRows({ count = 4, label: name = 'Loading incidents' }: { count?: number; label?: string }) {
  return <div role="status" aria-label={name} className="s-skeleton-rows">
    {Array.from({ length: count }, (_, i) => <div className="s-skeleton-row" key={i} aria-hidden="true">
      <i /><span><i /><i /></span><i />
    </div>)}
  </div>;
}
export function LoadError({ error, retry }: { error: unknown; retry: () => unknown }) {
  return <ErrorState error={error} onRetry={retry} />;
}

export function GroupWindow({ incident }: { incident: Incident }) {
  return <span>
    <Tooltip content={`${formatDateTime(incident.first)} Athens`}>
      <time dateTime={incident.first}>{since(incident.first)}</time>
    </Tooltip>
    {' · Latest '}
    <Tooltip content={`${formatDateTime(incident.last)} Athens`}>
      <time dateTime={incident.last}>{formatTime(incident.last)}</time>
    </Tooltip>
    {' Athens'}
  </span>;
}

const detectors = {
  agent_loop: 'Repeated agent actions', lineage: 'Related processes', taint: 'Sensitive-file activity',
  canary: 'Decoy-file access', model_load: 'AI model loaded',
};

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <div><dt>{name}</dt><dd>{children}</dd></div>;
}

export function EvidenceContent({ event, incident, showAlertLink = false }: {
  event: StoredEvent; incident?: Incident; showAlertLink?: boolean;
}) {
  const matches = event.dlp_matches ?? [];
  const evidence = [...(event.evidence ?? [])].sort((a, b) => b.bits - a.bits);
  const grouped = incident && incident.entries.length > 1;
  const categories = grouped ? incident.categories : dataCategories(event);
  const tool = toolName(event);

  return <div className="s-evidence">
    {grouped && <div className="s-incident-summary">
      <strong>{formatNumber(incident.entries.length)} similar attempts{event.action_taken === 'blocked' && ' · blocked every time'}</strong>
      <span>{personName(event)} → {tool}</span>
      <GroupWindow incident={incident} />
    </div>}
    <p className="s-event-sentence">{eventSentence(event)}</p>
    <dl className="s-evidence-facts" aria-label="Who and where">
      <Fact name="Person">{event.employee_id ? <Link to={`/employees/${event.employee_id}`}>{personName(event)}</Link> : personName(event)}
        {!!event.department && <small>{event.department}</small>}</Fact>
      <Fact name="AI tool">{event.ai_tool ? <Link to={`/ai-tools?filter=all&tool=${encodeURIComponent(tool)}${event.domain ? `&domain=${encodeURIComponent(event.domain)}` : ''}`}>{tool}</Link> : tool}</Fact>
      <Fact name="When"><HumanTime time={event.occurred_at} /><small>{formatTime(event.occurred_at)} Athens</small></Fact>
    </dl>
    {categories.length > 0 && <section className="s-evidence-section">
      <h3>{grouped ? 'Data across this incident' : 'Data involved'}</h3>
      <ul className="s-data-tags">{categories.map((category) => {
        const count = grouped ? undefined : matches.find((match) => match.category === category)?.count;
        return <li key={category}>{dataName(category)}{count && count > 1 ? ` ×${count}` : ''}</li>;
      })}</ul>
    </section>}
    {event.redacted_snippet && <section className="s-evidence-section">
      <h3>Masked snippet {grouped && <small>Example attempt</small>}</h3>
      <pre lang="und">{event.redacted_snippet}</pre>
    </section>}
    <details className="s-technical" key={event.event_id}>
      <summary><Icon name="down" />Technical evidence</summary>
      <div className="s-technical-body">
        {event.process_chain?.length ? <section>
          <h4>Process chain</h4><ol className="s-process">{event.process_chain.map((process, i) => <li key={i}><code>{process}</code></li>)}</ol>
        </section> : null}
        {evidence.length > 0 && <section>
          <h4>Sensor findings</h4>
          <p>One bit means a clue makes the sensor’s explanation twice as likely.</p>
          <ul className="s-detectors">{evidence.map((item, i) => <li key={i}>
            <strong>{detectors[item.detector]}</strong><span>{Number(item.bits.toFixed(1))} bits</span><code>{item.detail}</code>
          </li>)}</ul>
        </section>}
        <dl className="s-evidence-facts">
          <Fact name="Device">{event.hostname}</Fact>
          <Fact name="Source">{label(event.source)}</Fact>
          <Fact name="Risk score">{event.risk_score} / 100</Fact>
          <Fact name="Occurred">{formatDateTime(event.occurred_at)} Athens</Fact>
          <Fact name="Received">{formatDateTime(event.received_at)} Athens</Fact>
          <Fact name="Policy version">{event.policy_version ?? 'Unknown'}</Fact>
          {event.domain && <Fact name="Domain">{event.domain}</Fact>}
          {event.process && <Fact name="Process"><code>{event.process}</code></Fact>}
          {event.account && <Fact name="Account">{label(event.account)}</Fact>}
          {event.upload && <Fact name="File">{event.upload.file_name} · {formatBytes(event.upload.size_bytes)} · {event.upload.scanned ? 'Scanned' : 'Contents unscanned'}</Fact>}
          {event.local_ai && <Fact name="Local model">{event.local_ai.server ?? 'Unknown'} · {event.local_ai.bind_address}:{event.local_ai.port}</Fact>}
          {event.mcp && <Fact name="Connection">
            <Link to={`/mcp-servers?q=${encodeURIComponent(event.mcp.name)}`}>{event.mcp.name}</Link>
            {' · '}{event.mcp.transport}{event.mcp.target && ` · ${event.mcp.target}`}
            {event.mcp.allowed !== undefined && <small>{event.mcp.allowed ? 'Allowed by policy' : 'Missing from the allow list'}</small>}
            {event.mcp.has_secret && <small>Configuration contains a secret. The sensor sent only the flag.</small>}
          </Fact>}
          <Fact name="Event ID"><code>{event.event_id}</code></Fact>
          <Fact name="Sequence">{event.seq}</Fact>
          {event.content_hash && <Fact name="Content fingerprint"><code>{event.content_hash}</code></Fact>}
        </dl>
      </div>
    </details>
    {showAlertLink && event.alert_id && <Link className="s-inline-link" to={`/alerts?id=${event.alert_id}`}>Open the alert <Icon name="arrow" /></Link>}
  </div>;
}

export function EventBadges({ event }: { event: StoredEvent }) {
  return <div className="s-badges"><Outcome action={event.action_taken} /><SeverityMark severity={event.severity} /></div>;
}
