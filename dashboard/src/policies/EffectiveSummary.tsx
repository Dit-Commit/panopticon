import { Link } from 'react-router-dom';
import { formatDateTime, timeAgo } from '../lib/format';
import { Icon } from '../sentinel/icons';
import { DemoChip } from '../sentinel/presentation';
import {
  buildEffectiveSummary,
  FAIL_MODE_META,
  MODE_META,
} from './model';
import type { InheritanceLayer, PolicyRecord, ResolvedPolicy, ScopeSelection } from './types';

const MODE_ICON = {
  monitor: 'dot',
  warn: 'warning',
  redact: 'mask',
  block: 'stop',
} as const;

export interface EffectiveSummaryProps {
  selection: ScopeSelection;
  scopeName: string;
  appliesTo: string;
  record: PolicyRecord | null;
  layers: InheritanceLayer[];
  effective: ResolvedPolicy;
  dirty: boolean;
  overrideCount: number;
  now: number;
  onSelectLayer: (layer: InheritanceLayer) => void;
  onDeleteOverride?: () => void;
  deleting?: boolean;
}

export function EffectiveSummary({
  selection,
  scopeName,
  appliesTo,
  record,
  layers,
  effective,
  dirty,
  overrideCount,
  now,
  onSelectLayer,
  onDeleteOverride,
  deleting,
}: EffectiveSummaryProps) {
  const isDefault = selection.kind === 'default';
  const summary = buildEffectiveSummary(effective, scopeName, isDefault);
  const modeMeta = MODE_META.find((m) => m.value === effective.mode.value);
  const failMeta = FAIL_MODE_META.find((f) => f.value === effective.fail_mode.value);
  const catCount = (effective.dlp_categories.value ?? []).length;
  const blockedCount = (effective.blocked_ai_tools.value ?? []).length;
  const allowedCount = (effective.allowed_ai_tools.value ?? []).length;
  const mcpVal = effective.allowed_mcp_servers.value;
  const isDemoScope =
    (selection.kind === 'department' && selection.department.toLowerCase() === 'demo') ||
    (selection.kind === 'employee' &&
      ((selection.department?.toLowerCase() === 'demo') || /^demo\b/i.test(scopeName)));

  const scopeBadgeLabel =
    selection.kind === 'default'
      ? 'Default policy'
      : selection.kind === 'department'
        ? 'Department scope'
        : 'Employee scope';

  return (
    <section className="s-paper p-hero" aria-labelledby="effective-policy-heading">
      <div className="p-hero-top">
        <div className="p-hero-identity">
          <div className="p-hero-eyebrow">
            <span className="p-scope-badge" data-scope={selection.kind}>
              {scopeBadgeLabel}
            </span>
            {isDemoScope && <DemoChip />}
            {dirty && <span className="p-unsaved-pill">Previewing unsaved changes</span>}
          </div>
          <h2 id="effective-policy-heading" className="p-hero-title">
            {scopeName}
          </h2>
          <p className="p-hero-meta">
            <span>{appliesTo}</span>
            {record ? (
              <>
                <span aria-hidden="true">·</span>
                <span>Version {record.version}</span>
                <span aria-hidden="true">·</span>
                <span>
                  Updated{' '}
                  <time dateTime={record.updated_at} title={`${formatDateTime(record.updated_at)} Athens`}>
                    {timeAgo(record.updated_at, now)}
                  </time>
                </span>
              </>
            ) : (
              <>
                <span aria-hidden="true">·</span>
                <span>Inheriting all settings (no custom override yet)</span>
              </>
            )}
          </p>
        </div>

        <div className="p-hero-actions">
          {selection.kind === 'employee' && (
            <Link to={`/employees/${selection.employeeId}`} className="s-button">
              Employee profile <Icon name="arrow" />
            </Link>
          )}
          {!isDefault && record && onDeleteOverride && (
            <button
              type="button"
              className="s-button p-danger-ghost"
              disabled={deleting}
              onClick={onDeleteOverride}
            >
              {deleting ? 'Removing…' : 'Remove override'}
            </button>
          )}
        </div>
      </div>

      {/* Plain-English Effective Policy Box */}
      <div className="p-effective-box" aria-live="polite">
        <div className="p-effective-label">
          <Icon name="policies" />
          <span>Effective policy in plain words</span>
          {!isDefault && (
            <span className="p-effective-override-summary">
              {overrideCount === 0
                ? 'All 8 fields inherited'
                : `${overrideCount} of 8 ${overrideCount === 1 ? 'field' : 'fields'} overridden here`}
            </span>
          )}
        </div>
        <p className="p-effective-sentence">{summary.fullSentence}</p>

        {/* Quick Posture Strip */}
        <dl className="p-posture-strip" aria-label="Effective policy summary">
          <div>
            <dt>Enforcement</dt>
            <dd>
              {modeMeta ? (
                <span className="s-outcome" data-outcome={modeMeta.outcome}>
                  <Icon name={MODE_ICON[modeMeta.value]} />
                  {modeMeta.title}
                </span>
              ) : (
                '—'
              )}
            </dd>
          </div>
          <div>
            <dt>Protected data</dt>
            <dd>
              <strong>{catCount}</strong> {catCount === 1 ? 'category' : 'categories'}
            </dd>
          </div>
          <div>
            <dt>AI tools</dt>
            <dd>
              <strong>{allowedCount}</strong> allowed · <strong>{blockedCount}</strong> blocked
            </dd>
          </div>
          <div>
            <dt>MCP servers</dt>
            <dd>
              {mcpVal === null
                ? 'No allow list'
                : mcpVal.length === 0
                  ? 'None allowed'
                  : `${mcpVal.length} allowed`}
            </dd>
          </div>
          <div>
            <dt>On scan error</dt>
            <dd>{failMeta?.shortLabel ?? '—'}</dd>
          </div>
        </dl>
      </div>

      {/* Inheritance Chain Ladder: Default -> Department -> Employee */}
      <div className="p-chain-bar" aria-label="Policy inheritance order">
        <span className="p-chain-caption">Inheritance chain</span>
        <ol className="p-chain-steps">
          {layers.map((layer, index) => {
            const isCurrent = index === layers.length - 1;
            const stepOverrides = isCurrent && !isDefault ? overrideCount : layer.overrideCount;
            const scopeTag =
              layer.scope === 'default'
                ? 'Default'
                : layer.scope === 'department'
                  ? 'Department'
                  : 'Employee';
            return (
              <li key={`${layer.scope}:${layer.scopeId ?? 'default'}`} className="p-chain-step-item">
                {index > 0 && (
                  <span className="p-chain-arrow" aria-hidden="true">
                    <Icon name="chevron" />
                  </span>
                )}
                {isCurrent ? (
                  <span className="p-chain-node p-chain-node-active" aria-current="step">
                    <span className="p-chain-node-scope">{scopeTag}</span>
                    <strong>{layer.label}</strong>
                    {layer.scope !== 'default' && (
                      <span className="p-chain-node-count">
                        {stepOverrides > 0 ? `${stepOverrides} set` : 'inherits all'}
                      </span>
                    )}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="p-chain-node p-chain-node-link"
                    onClick={() => onSelectLayer(layer)}
                    title={`Switch to ${layer.label} policy`}
                  >
                    <span className="p-chain-node-scope">{scopeTag}</span>
                    <strong>{layer.label}</strong>
                    {layer.scope !== 'default' && (
                      <span className="p-chain-node-count">
                        {stepOverrides > 0 ? `${stepOverrides} set` : 'inherits all'}
                      </span>
                    )}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
        <span className="p-chain-rule">Most specific scope wins field by field</span>
      </div>
    </section>
  );
}
