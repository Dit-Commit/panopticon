import type { ReactNode, Ref } from 'react';
import { Link } from 'react-router-dom';
import { ErrorState } from '../components/States';
import type { ActionTaken, Severity, StoredEvent } from '../api/schema';
import { formatBytes, formatDateTime, formatNumber, formatTime, label, timeAgo, useNow } from '../lib/format';
import { EdrExplanation } from './EdrExplanationPanel';
import { explainEdrEvent, safeEdrHost, safeEdrName } from './edrExplanation';
import { Icon, type IconName } from './icons';
import { dataCategories, dataName, eventSentence, eventTitle, outcomeNames, outcomes, personName, since, toolName, type Incident } from './model';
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

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <div><dt>{name}</dt><dd>{children}</dd></div>;
}

export function EvidenceContent({ event, incident, showAlertLink = false }: {
  event: StoredEvent; incident?: Incident; showAlertLink?: boolean;
}) {
  const edr = event.source === 'edr';
  const explanation = explainEdrEvent(event);
  const grouped = incident && incident.entries.length > 1;
  const categories = edr ? [] : grouped ? incident.categories : dataCategories(event);
  const reportedTool = edr ? safeEdrName(event.ai_tool) : event.ai_tool;
  const tool = toolName(event);
  const person = personName(event);
  const department = edr ? safeEdrName(event.department) : event.department;
  const employeeId = edr ? safeEdrName(event.employee_id) : event.employee_id;
  const domain = edr ? safeEdrHost(event.domain) : event.domain;
  const device = edr ? safeEdrHost(event.hostname) ?? 'Unknown' : event.hostname;
  const eventId = edr ? safeEdrName(event.event_id) : event.event_id;
  const alertId = edr ? safeEdrName(event.alert_id) : event.alert_id;

  return <div className="s-evidence">
    {explanation && <EdrExplanation key={event.event_id} model={explanation}
      detectionTitle={grouped || showAlertLink ? eventTitle(event) : undefined} />}
    {grouped && <div className="s-incident-summary">
      <strong>{formatNumber(incident.entries.length)} {edr ? 'similar detections' : 'similar attempts'}{event.action_taken === 'blocked' && ' · blocked every time'}</strong>
      <span>{person} → {tool}</span>
      <GroupWindow incident={incident} />
    </div>}
    {!explanation && <p className="s-event-sentence">{eventSentence(event)}</p>}
    <dl className="s-evidence-facts" aria-label="Who and where">
      <Fact name="Person">{employeeId ? <Link to={`/employees/${employeeId}`}>{person}</Link> : person}
        {!!department && <small>{department}</small>}</Fact>
      <Fact name="AI tool">{reportedTool ? <Link to={`/ai-tools?filter=all&tool=${encodeURIComponent(tool)}${domain ? `&domain=${encodeURIComponent(domain)}` : ''}`}>{tool}</Link> : tool}</Fact>
      <Fact name="When"><HumanTime time={event.occurred_at} /><small>{formatTime(event.occurred_at)} Athens</small></Fact>
    </dl>
    {categories.length > 0 && <section className="s-evidence-section">
      <h3>{grouped ? 'Data across this incident' : 'Data involved'}</h3>
      <ul className="s-data-tags">{categories.map((category) => {
        const count = grouped ? undefined : event.dlp_matches?.find((match) => match.category === category)?.count;
        return <li key={category}>{dataName(category)}{count && count > 1 ? ` ×${count}` : ''}</li>;
      })}</ul>
    </section>}
    {!edr && event.redacted_snippet && <section className="s-evidence-section">
      <h3>Masked snippet {grouped && <small>Example attempt</small>}</h3>
      <pre lang="und">{event.redacted_snippet}</pre>
    </section>}
    <details className="s-technical" key={event.event_id}>
      <summary><Icon name="down" />Technical evidence</summary>
      <div className="s-technical-body">
        <dl className="s-evidence-facts">
          <Fact name="Device">{device}</Fact>
          <Fact name="Source">{label(event.source)}</Fact>
          <Fact name="Risk score">{event.risk_score} / 100</Fact>
          <Fact name="Occurred">{formatDateTime(event.occurred_at)} Athens</Fact>
          <Fact name="Received">{formatDateTime(event.received_at)} Athens</Fact>
          <Fact name="Policy version">{event.policy_version ?? 'Unknown'}</Fact>
          {domain && <Fact name="Domain">{domain}</Fact>}
          {!edr && event.process && <Fact name="Process"><code>{event.process}</code></Fact>}
          {!edr && event.account && <Fact name="Account">{label(event.account)}</Fact>}
          {!edr && event.upload && <Fact name="File">{event.upload.file_name} · {formatBytes(event.upload.size_bytes)} · {event.upload.scanned ? 'Scanned' : 'Contents unscanned'}</Fact>}
          {!edr && event.local_ai && <Fact name="Local model">{event.local_ai.server ?? 'Unknown'} · {event.local_ai.bind_address}:{event.local_ai.port}</Fact>}
          {!edr && event.mcp && <Fact name="Connection">
            <Link to={`/mcp-servers?q=${encodeURIComponent(event.mcp.name)}`}>{event.mcp.name}</Link>
            {' · '}{event.mcp.transport}{event.mcp.target && ` · ${event.mcp.target}`}
            {event.mcp.allowed !== undefined && <small>{event.mcp.allowed ? 'Allowed by policy' : 'Missing from the allow list'}</small>}
            {event.mcp.has_secret && <small>Configuration contains a secret. The sensor sent only the flag.</small>}
          </Fact>}
          {eventId && <Fact name="Event ID"><code>{eventId}</code></Fact>}
          <Fact name="Sequence">{event.seq}</Fact>
          {!edr && event.content_hash && <Fact name="Content fingerprint"><code>{event.content_hash}</code></Fact>}
        </dl>
      </div>
    </details>
    {showAlertLink && alertId && <Link className="s-inline-link" to={`/alerts?id=${alertId}`}>Open the alert <Icon name="arrow" /></Link>}
  </div>;
}

export function EventBadges({ event }: { event: StoredEvent }) {
  return <div className="s-badges"><Outcome action={event.action_taken} /><SeverityMark severity={event.severity} /></div>;
}
