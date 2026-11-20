import { useMemo, useState, type ReactNode } from 'react';
import { Icon } from '../sentinel/icons';
import {
  CATEGORY_GROUPS,
  COACH_MESSAGE_MAX,
  CORE_DLP_CATEGORIES,
  defaultOverrideValue,
  DLP_CATEGORY_META,
  EXTENDED_DLP_CATEGORIES,
  FAIL_MODE_META,
  FIELD_META,
  formatCategoryLabel,
  MCP_ENTRY_MAX,
  MCP_LIST_MAX,
  MODE_META,
  normalizeMcpEntry,
} from './model';
import type {
  AiToolSummary,
  DlpCategory,
  FieldErrors,
  FieldWarnings,
  PolicyDraft,
  PolicyField,
  PolicyMode,
  ResolvedPolicy,
} from './types';

const MODE_ICON = {
  monitor: 'dot',
  warn: 'warning',
  redact: 'mask',
  block: 'stop',
} as const;

export interface PolicyFormProps {
  scopeName: string;
  isDefault: boolean;
  draft: PolicyDraft;
  inherited: ResolvedPolicy;
  effective: ResolvedPolicy;
  errors: FieldErrors;
  warnings: FieldWarnings;
  tools: AiToolSummary[];
  allToolNames: string[];
  mcpSuggestions: string[];
  highlightedTool?: string | null;
  onChange: <K extends PolicyField>(field: K, value: PolicyDraft[K]) => void;
}

export function PolicyForm({
  scopeName,
  isDefault,
  draft,
  inherited,
  effective,
  errors,
  warnings,
  tools,
  allToolNames,
  mcpSuggestions,
  highlightedTool,
  onChange,
}: PolicyFormProps) {
  const toolInfoByName = useMemo(() => {
    const m = new Map<string, AiToolSummary>();
    for (const t of tools) m.set(t.name, t);
    return m;
  }, [tools]);

  const overrideField = <K extends PolicyField>(field: K) => {
    const seed = defaultOverrideValue(field, inherited[field].value as PolicyDraft[K], allToolNames[0] ?? null);
    onChange(field, seed);
  };

  const resetField = (field: PolicyField) => {
    onChange(field, null);
  };

  // Show extended categories if any are already present on the effective or draft policy.
  const visibleCategories = useMemo(() => {
    const active = new Set<DlpCategory>([
      ...(draft.dlp_categories ?? []),
      ...(inherited.dlp_categories.value ?? []),
    ]);
    const extra = EXTENDED_DLP_CATEGORIES.filter((c) => active.has(c));
    return [...CORE_DLP_CATEGORIES, ...extra];
  }, [draft.dlp_categories, inherited.dlp_categories.value]);

  const renderField = (
    field: PolicyField,
    editor: ReactNode,
    inheritedPreview: ReactNode,
    extraId?: string,
  ) => {
    const meta = FIELD_META[field];
    const isInherited = !isDefault && draft[field] === null;
    const sourceName = inherited[field].sourceName || 'Default';
    const fieldErrors = errors[field] ?? [];
    const fieldWarning = warnings[field];
    const errId = `policy-err-${field}`;

    return (
      <div
        id={extraId ?? `policy-field-${field}`}
        tabIndex={-1}
        className={`p-field ${isInherited ? 'p-field-inherited' : 'p-field-active'} ${fieldErrors.length ? 'p-field-invalid' : ''}`}
      >
        <div className="p-field-head">
          <div className="p-field-title-wrap">
            <h4>{meta.title}</h4>
            <p>{meta.description}</p>
          </div>
          <div className="p-field-provenance">
            {isDefault ? (
              <span className="p-source-badge p-source-default">Default baseline</span>
            ) : isInherited ? (
              <>
                <span className="p-source-badge p-source-inherited">
                  Inherited from {sourceName}
                </span>
                <button
                  type="button"
                  className="s-button p-btn-sm"
                  onClick={() => overrideField(field)}
                >
                  Override here
                </button>
              </>
            ) : (
              <>
                <span className="p-source-badge p-source-override">Overridden here</span>
                <button
                  type="button"
                  className="s-button p-btn-sm"
                  onClick={() => resetField(field)}
                >
                  <Icon name="undo" />
                  Reset to inherited
                </button>
              </>
            )}
          </div>
        </div>

        <div className="p-field-body">
          {isInherited ? (
            <div className="p-inherited-box">
              <div className="p-inherited-content">{inheritedPreview}</div>
              <span className="p-inherited-note">
                Automatically follows {sourceName}’s policy until overridden for {scopeName}.
              </span>
            </div>
          ) : (
            editor
          )}
        </div>

        {fieldErrors.length > 0 && (
          <ul id={errId} role="alert" className="p-inline-errors">
            {fieldErrors.map((msg) => (
              <li key={msg}>
                <Icon name="warning" />
                <span>{msg}</span>
              </li>
            ))}
          </ul>
        )}

        {fieldWarning && fieldErrors.length === 0 && (
          <p role="status" className="p-inline-warning">
            <Icon name="warning" />
            <span>{fieldWarning}</span>
          </p>
        )}
      </div>
    );
  };

  const activeMode = effective.mode.value;
  const activeCoach = effective.coach_message.value ?? '';
  const activeAlt = effective.approved_alternative.value;

  return (
    <div className="p-form-groups">
      {/* GROUP 1: Enforcement & Data Categories */}
      <section className="s-paper p-intent-card" aria-labelledby="intent-enforcement">
        <header className="p-intent-head">
          <span className="s-tile-icon">
            <Icon name="policies" />
          </span>
          <div>
            <h3 id="intent-enforcement">Enforcement &amp; protected data</h3>
            <p>Choose how sensors respond when sensitive data is detected and which data types to scan.</p>
          </div>
        </header>

        <div className="p-intent-body">
          {renderField(
            'mode',
            <fieldset className="p-fieldset">
              <legend className="sr-only">Enforcement mode</legend>
              <div className="p-mode-grid">
                {MODE_META.map((m) => {
                  const selected = draft.mode === m.value;
                  return (
                    <label
                      key={m.value}
                      className={`p-choice-card ${selected ? 'p-choice-selected' : ''}`}
                      data-outcome={m.outcome}
                    >
                      <input
                        type="radio"
                        name="policy-mode"
                        value={m.value}
                        checked={selected}
                        onChange={() => onChange('mode', m.value)}
                      />
                      <span className="p-choice-main">
                        <span className="p-choice-title-row">
                          <span className="s-outcome" data-outcome={m.outcome}>
                            <Icon name={MODE_ICON[m.value]} />
                            {m.title}
                          </span>
                        </span>
                        <span className="p-choice-help">{m.oneLiner}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>,
            <InheritedModePreview mode={inherited.mode.value} />,
          )}

          {renderField(
            'dlp_categories',
            <fieldset className="p-fieldset">
              <legend className="sr-only">Protected data categories</legend>
              <div className="p-cat-toolbar">
                <span className="p-cat-counter">
                  <strong>{(draft.dlp_categories ?? []).length}</strong> of {visibleCategories.length} selected
                </span>
                <div className="p-cat-quick-actions">
                  <button
                    type="button"
                    className="s-text-button"
                    onClick={() => onChange('dlp_categories', ['iban', 'credit_card', 'afm', 'amka', 'api_key'])}
                  >
                    Standard 5
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="s-text-button"
                    onClick={() => onChange('dlp_categories', [...visibleCategories])}
                  >
                    Select all
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="s-text-button"
                    onClick={() => onChange('dlp_categories', [])}
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="p-cat-groups">
                {CATEGORY_GROUPS.map((grp) => {
                  const items = visibleCategories.filter((c) => DLP_CATEGORY_META[c].group === grp.id);
                  if (items.length === 0) return null;
                  return (
                    <div key={grp.id} className="p-cat-group">
                      <h5 className="p-cat-group-title">{grp.title}</h5>
                      <div className="p-cat-grid">
                        {items.map((cat) => {
                          const meta = DLP_CATEGORY_META[cat];
                          const checked = (draft.dlp_categories ?? []).includes(cat);
                          return (
                            <label
                              key={cat}
                              className={`p-cat-item ${checked ? 'p-cat-checked' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const current = draft.dlp_categories ?? [];
                                  const next = checked
                                    ? current.filter((c) => c !== cat)
                                    : visibleCategories.filter((c) => c === cat || current.includes(c));
                                  onChange('dlp_categories', next);
                                }}
                              />
                              <span className="p-cat-copy">
                                <span className="p-cat-name-row">
                                  <strong>{meta.label}</strong>
                                  {meta.badge && <span className="p-mini-tag">{meta.badge}</span>}
                                </span>
                                <span className="p-cat-help">{meta.help}</span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </fieldset>,
            <ChipPreview
              items={(inherited.dlp_categories.value ?? []).map(formatCategoryLabel)}
              empty="No categories protected"
            />,
          )}
        </div>
      </section>

      {/* GROUP 2: AI Tools & MCP Access */}
      <section className="s-paper p-intent-card" aria-labelledby="intent-access">
        <header className="p-intent-head">
          <span className="s-tile-icon">
            <Icon name="tools" />
          </span>
          <div>
            <h3 id="intent-access">AI tools &amp; MCP access</h3>
            <p>Define which AI services are allowed or blocked outright, and restrict MCP server integrations.</p>
          </div>
        </header>

        <div className="p-intent-body">
          {renderField(
            'allowed_ai_tools',
            <ToolPicker
              idPrefix="allowed-tools"
              legend="Allowed AI tools"
              names={allToolNames}
              toolInfoByName={toolInfoByName}
              value={draft.allowed_ai_tools ?? []}
              conflicting={effective.blocked_ai_tools.value ?? []}
              conflictLabel="blocked"
              onChange={(next) => onChange('allowed_ai_tools', next)}
            />,
            <ChipPreview items={inherited.allowed_ai_tools.value ?? []} empty="No tools explicitly allowed" />,
          )}

          {renderField(
            'blocked_ai_tools',
            <ToolPicker
              idPrefix="blocked-tools"
              legend="Blocked AI tools"
              names={allToolNames}
              toolInfoByName={toolInfoByName}
              value={draft.blocked_ai_tools ?? []}
              conflicting={effective.allowed_ai_tools.value ?? []}
              conflictLabel="allowed"
              highlightedTool={highlightedTool ?? undefined}
              tone="blocked"
              onChange={(next) => onChange('blocked_ai_tools', next)}
            />,
            <ChipPreview items={inherited.blocked_ai_tools.value ?? []} empty="No AI tools blocked" tone="blocked" />,
            'policy-blocked-ai-tools',
          )}

          {renderField(
            'allowed_mcp_servers',
            <McpAllowListEditor
              value={draft.allowed_mcp_servers}
              canDisableList={isDefault}
              suggestions={mcpSuggestions}
              onChange={(next) => onChange('allowed_mcp_servers', next)}
            />,
            inherited.allowed_mcp_servers.value !== null ? (
              <ChipPreview
                items={inherited.allowed_mcp_servers.value}
                empty="Empty allow list (no MCP servers allowed)"
                mono
              />
            ) : (
              <span className="p-empty-inline">No allow list — MCP servers are not restricted against a list.</span>
            ),
          )}
        </div>
      </section>

      {/* GROUP 3: Employee Guidance */}
      <section className="s-paper p-intent-card" aria-labelledby="intent-guidance">
        <header className="p-intent-head">
          <span className="s-tile-icon">
            <Icon name="inbox" />
          </span>
          <div>
            <h3 id="intent-guidance">Employee guidance</h3>
            <p>Message and approved alternative displayed in the browser banner or desktop popup on warn, redact, or block.</p>
          </div>
        </header>

        <div className="p-intent-body">
          {renderField(
            'coach_message',
            <div className="p-coach-wrap">
              <label htmlFor="policy-coach-message" className="sr-only">
                Coach message
              </label>
              <textarea
                id="policy-coach-message"
                rows={3}
                maxLength={COACH_MESSAGE_MAX + 40}
                value={draft.coach_message ?? ''}
                aria-invalid={Boolean(errors.coach_message?.length)}
                aria-describedby="policy-coach-help"
                placeholder="Client and payment data must not go into public AI tools. Use Microsoft Copilot instead."
                onChange={(e) => onChange('coach_message', e.target.value)}
                className="p-textarea"
              />
              <div id="policy-coach-help" className="p-coach-footer">
                <span>Plain text shown in the browser banner and tray notification.</span>
                <span
                  className={`p-char-count ${(draft.coach_message ?? '').length > COACH_MESSAGE_MAX ? 'p-char-over' : ''}`}
                >
                  {(draft.coach_message ?? '').length} / {COACH_MESSAGE_MAX}
                </span>
              </div>
            </div>,
            <p className="p-quote-preview">
              {inherited.coach_message.value ? `“${inherited.coach_message.value}”` : '(Empty message)'}
            </p>,
          )}

          {renderField(
            'approved_alternative',
            <div className="p-alt-wrap">
              <label htmlFor="policy-approved-alternative" className="sr-only">
                Approved alternative tool
              </label>
              <select
                id="policy-approved-alternative"
                value={draft.approved_alternative ?? ''}
                aria-invalid={Boolean(errors.approved_alternative?.length)}
                onChange={(e) => onChange('approved_alternative', e.target.value || null)}
                className="p-select-input"
              >
                <option value="">None</option>
                {allToolNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <p className="p-field-hint">
                Displayed as a quick suggestion link: “Use {draft.approved_alternative || '…'} instead”.
              </p>
            </div>,
            <span className="p-inherited-value">{inherited.approved_alternative.value ?? 'None'}</span>,
          )}

          {/* Live banner preview */}
          <div className="p-banner-preview-wrap" aria-label="Employee prompt preview">
            <span className="p-preview-kicker">
              Live employee notification preview ({activeMode ? MODE_META.find((m) => m.value === activeMode)?.title : 'Warn'} mode)
            </span>
            {activeMode === 'monitor' ? (
              <p className="p-preview-silent">
                Silent in Monitor mode — events are logged without showing a banner to employees.
              </p>
            ) : (
              <div className="p-banner-mock" data-outcome={MODE_META.find((m) => m.value === activeMode)?.outcome ?? 'warned'}>
                <span className="p-banner-mock-icon">
                  <Icon name={activeMode ? MODE_ICON[activeMode] : 'warning'} />
                </span>
                <div className="p-banner-mock-copy">
                  <strong>
                    {activeMode === 'block'
                      ? 'Send blocked by Sentinel policy'
                      : activeMode === 'redact'
                        ? 'Sensitive values masked before sending'
                        : 'Sensitive data detected'}
                  </strong>
                  <p>{activeCoach.trim() || 'No coach message set yet.'}</p>
                  {activeAlt && (
                    <span className="p-banner-mock-alt">
                      Recommended tool: <strong>{activeAlt}</strong>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* GROUP 4: Resilience & Fail Mode */}
      <section className="s-paper p-intent-card" aria-labelledby="intent-resilience">
        <header className="p-intent-head">
          <span className="s-tile-icon">
            <Icon name="activity" />
          </span>
          <div>
            <h3 id="intent-resilience">Resilience &amp; fail mode</h3>
            <p>Decide whether sensors prioritize safety or availability when a scan fails or times out.</p>
          </div>
        </header>

        <div className="p-intent-body">
          {renderField(
            'fail_mode',
            <fieldset className="p-fieldset">
              <legend className="sr-only">Fail mode</legend>
              <div className="p-fail-grid">
                {FAIL_MODE_META.map((fm) => {
                  const selected = draft.fail_mode === fm.value;
                  return (
                    <label key={fm.value} className={`p-choice-card ${selected ? 'p-choice-selected' : ''}`}>
                      <input
                        type="radio"
                        name="policy-fail-mode"
                        value={fm.value}
                        checked={selected}
                        onChange={() => onChange('fail_mode', fm.value)}
                      />
                      <span className="p-choice-main">
                        <strong className="p-choice-title">{fm.title}</strong>
                        <span className="p-choice-help">{fm.oneLiner}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>,
            <span className="p-inherited-value">
              {FAIL_MODE_META.find((fm) => fm.value === inherited.fail_mode.value)?.title ?? '—'}
            </span>,
          )}
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- subcomponents

function InheritedModePreview({ mode }: { mode: PolicyMode | null }) {
  const meta = MODE_META.find((m) => m.value === mode);
  if (!meta) return <span className="p-empty-inline">Not set</span>;
  return (
    <div className="p-inherited-mode-row">
      <span className="s-outcome" data-outcome={meta.outcome}>
        <Icon name={MODE_ICON[meta.value]} />
        {meta.title}
      </span>
      <span className="p-inherited-mode-help">{meta.oneLiner}</span>
    </div>
  );
}

function ChipPreview({
  items,
  empty,
  tone,
  mono,
}: {
  items: string[];
  empty: string;
  tone?: 'blocked';
  mono?: boolean;
}) {
  if (items.length === 0) return <span className="p-empty-inline">{empty}</span>;
  return (
    <ul className="p-chip-list">
      {items.map((item) => (
        <li
          key={item}
          className={`p-chip ${tone === 'blocked' ? 'p-chip-blocked' : ''} ${mono ? 'p-mono' : ''}`}
        >
          {item}
        </li>
      ))}
    </ul>
  );
}

function ToolPicker({
  idPrefix,
  legend,
  names,
  toolInfoByName,
  value,
  conflicting,
  conflictLabel,
  highlightedTool,
  tone,
  onChange,
}: {
  idPrefix: string;
  legend: string;
  names: string[];
  toolInfoByName: Map<string, AiToolSummary>;
  value: string[];
  conflicting: string[];
  conflictLabel: string;
  highlightedTool?: string;
  tone?: 'blocked';
  onChange: (next: string[]) => void;
}) {
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);

  // Featured tools = selected + sanctioned + tools seen in the last 30 days + highlighted tool.
  const featuredNames = useMemo(() => {
    const picked = names.filter((n) => {
      if (value.includes(n) || n === highlightedTool) return true;
      const info = toolInfoByName.get(n);
      return Boolean(info && (info.sanctioned || info.events_30d > 0));
    });
    return picked.length >= 6 ? picked : names.slice(0, 14);
  }, [names, value, highlightedTool, toolInfoByName]);

  const query = filter.trim().toLowerCase();
  const pool = query || showAll || names.length <= 16 ? names : featuredNames;

  const filteredNames = useMemo(() => {
    const list = query ? pool.filter((n) => n.toLowerCase().includes(query)) : pool;
    if (highlightedTool && list.includes(highlightedTool)) {
      return [highlightedTool, ...list.filter((n) => n !== highlightedTool)];
    }
    return list;
  }, [pool, query, highlightedTool]);

  const hiddenCount = names.length - featuredNames.length;

  return (
    <fieldset className="p-fieldset">
      <legend className="sr-only">{legend}</legend>

      {value.length > 0 && (
        <div className="p-selected-tools-row">
          <ul className="p-chip-list" aria-label={`Selected ${legend.toLowerCase()}`}>
            {value.map((name) => (
              <li
                key={name}
                className={`p-chip p-chip-removable ${tone === 'blocked' ? 'p-chip-blocked' : ''}`}
              >
                <span>{name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  onClick={() => onChange(value.filter((x) => x !== name))}
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
          {value.length > 1 && (
            <button type="button" className="s-text-button p-clear-tools" onClick={() => onChange([])}>
              Clear all
            </button>
          )}
        </div>
      )}

      {names.length > 8 && (
        <div className="p-tool-filter">
          <label htmlFor={`${idPrefix}-filter`} className="sr-only">
            Filter {legend.toLowerCase()}
          </label>
          <div className="s-search-field p-tool-search">
            <Icon name="search" />
            <input
              id={`${idPrefix}-filter`}
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`Search all ${names.length} AI tools…`}
            />
          </div>
          <div className="p-tool-filter-right">
            <span className="p-tool-count">{value.length} selected</span>
            {!query && hiddenCount > 0 && (
              <button
                type="button"
                className="s-text-button"
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll ? 'Show active & approved only' : `Show all ${names.length} tools`}
              </button>
            )}
          </div>
        </div>
      )}

      {names.length === 0 ? (
        <p className="p-empty-inline">No AI tools found in catalog yet.</p>
      ) : filteredNames.length === 0 ? (
        <p className="p-empty-inline">No AI tools match “{filter}”.</p>
      ) : (
        <div className={`p-tool-grid ${showAll || query ? 'p-tool-grid-scroll' : ''}`}>
          {filteredNames.map((name) => {
            const checked = value.includes(name);
            const inOther = conflicting.includes(name);
            const info = toolInfoByName.get(name);
            return (
              <label
                key={name}
                title={inOther ? `${name} is currently ${conflictLabel}; remove it there first` : undefined}
                className={`p-tool-pill ${checked ? (tone === 'blocked' ? 'p-tool-pill-blocked' : 'p-tool-pill-on') : ''} ${inOther && !checked ? 'p-tool-pill-disabled' : ''} ${name === highlightedTool ? 'p-tool-pill-highlight' : ''}`}
              >
                <input
                  type="checkbox"
                  data-tool={name}
                  checked={checked}
                  disabled={inOther && !checked}
                  onChange={() => {
                    const next = checked
                      ? value.filter((x) => x !== name)
                      : [...value, name].sort((a, b) => a.localeCompare(b));
                    onChange(next);
                  }}
                />
                <span className="p-tool-pill-name">{name}</span>
                {info?.sanctioned && <span className="p-tool-badge-ok">Approved</span>}
                {inOther && !checked && <span className="p-tool-badge-muted">{conflictLabel}</span>}
              </label>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

function McpAllowListEditor({
  value,
  canDisableList,
  suggestions,
  onChange,
}: {
  value: string[] | null;
  canDisableList: boolean;
  suggestions: string[];
  onChange: (next: string[] | null) => void;
}) {
  const [text, setText] = useState('');
  const list = value ?? [];
  const normalized = normalizeMcpEntry(text);

  const inputProblem = !normalized
    ? null
    : normalized.length > MCP_ENTRY_MAX
      ? `Entries can be at most ${MCP_ENTRY_MAX} characters.`
      : list.includes(normalized)
        ? 'Already in the allow list.'
        : list.length >= MCP_LIST_MAX
          ? `Maximum ${MCP_LIST_MAX} entries reached.`
          : null;

  const addEntry = (raw: string) => {
    const clean = normalizeMcpEntry(raw);
    if (!clean || clean.length > MCP_ENTRY_MAX || list.includes(clean) || list.length >= MCP_LIST_MAX) return;
    onChange([...list, clean].sort((a, b) => a.localeCompare(b)));
  };

  const unusedSuggestions = suggestions.filter((s) => !list.includes(s)).slice(0, 12);

  return (
    <fieldset className="p-fieldset">
      <legend className="sr-only">Allowed MCP servers</legend>

      {canDisableList && (
        <div className="p-mcp-mode-row">
          <label className={`p-choice-card p-choice-compact ${value === null ? 'p-choice-selected' : ''}`}>
            <input
              type="radio"
              name="mcp-list-mode"
              checked={value === null}
              onChange={() => onChange(null)}
            />
            <span className="p-choice-main">
              <strong className="p-choice-title">No allow list</strong>
              <span className="p-choice-help">Report discovered MCP servers without flagging unlisted ones.</span>
            </span>
          </label>
          <label className={`p-choice-card p-choice-compact ${value !== null ? 'p-choice-selected' : ''}`}>
            <input
              type="radio"
              name="mcp-list-mode"
              checked={value !== null}
              onChange={() => onChange(value ?? [])}
            />
            <span className="p-choice-main">
              <strong className="p-choice-title">Restrict to allow list</strong>
              <span className="p-choice-help">Flag any MCP server not listed below (+20 risk score).</span>
            </span>
          </label>
        </div>
      )}

      {value !== null && (
        <div className="p-mcp-body">
          {list.length > 0 && (
            <ul className="p-chip-list p-mcp-chips" aria-label="Allowed MCP server entries">
              {list.map((entry) => (
                <li key={entry} className="p-chip p-chip-removable p-mono">
                  <span>{entry}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${entry}`}
                    onClick={() => onChange(list.filter((item) => item !== entry))}
                  >
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="p-mcp-add-row">
            <label htmlFor="policy-mcp-input" className="sr-only">
              Add MCP server name, host, or package
            </label>
            <input
              id="policy-mcp-input"
              type="text"
              value={text}
              spellCheck={false}
              placeholder="e.g. filesystem, api.githubcopilot.com, @modelcontextprotocol/…"
              aria-invalid={Boolean(inputProblem)}
              aria-describedby="policy-mcp-help"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (normalized && !inputProblem) {
                    addEntry(normalized);
                    setText('');
                  }
                }
              }}
              className="p-text-input p-mono"
            />
            <button
              type="button"
              className="s-button"
              disabled={!normalized || Boolean(inputProblem)}
              onClick={() => {
                if (normalized && !inputProblem) {
                  addEntry(normalized);
                  setText('');
                }
              }}
            >
              <Icon name="add" />
              Add server
            </button>
          </div>

          <p id="policy-mcp-help" className={inputProblem ? 'p-inline-warning' : 'p-field-hint'}>
            {inputProblem ?? `Matched case-insensitively. ${list.length} / ${MCP_LIST_MAX} entries.`}
          </p>

          {unusedSuggestions.length > 0 && (
            <div className="p-mcp-suggestions">
              <span className="p-field-hint">Observed on employee devices — click to allow:</span>
              <ul className="p-chip-list">
                {unusedSuggestions.map((s) => (
                  <li key={s}>
                    <button
                      type="button"
                      className="p-chip-suggest p-mono"
                      onClick={() => addEntry(s)}
                    >
                      + {s}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
}
