import { Icon } from '../sentinel/icons';
import {
  draftFromPolicy,
  FIELD_META,
  formatFieldValueSummary,
} from './model';
import {
  POLICY_FIELDS,
  type InheritanceLayer,
  type PolicyDraft,
  type PolicyField,
  type ResolvedPolicy,
} from './types';

export interface InheritanceMatrixProps {
  layers: InheritanceLayer[];
  draft: PolicyDraft;
  effective: ResolvedPolicy;
  isDefault: boolean;
  onResetField: (field: PolicyField) => void;
  onEditField: (field: PolicyField) => void;
}

export function InheritanceMatrix({
  layers,
  draft,
  effective,
  isDefault,
  onResetField,
  onEditField,
}: InheritanceMatrixProps) {
  const defaultLayer = layers.find((l) => l.scope === 'default') ?? null;
  const deptLayer = layers.find((l) => l.scope === 'department') ?? null;
  const empLayer = layers.find((l) => l.scope === 'employee') ?? null;

  const defaultDraft = isDefault ? draft : draftFromPolicy(defaultLayer?.record);
  const deptDraft =
    deptLayer && !empLayer ? draft : deptLayer ? draftFromPolicy(deptLayer.record) : null;
  const empDraft = empLayer ? draft : null;

  return (
    <section className="s-paper p-matrix-card" aria-labelledby="inheritance-matrix-heading">
      <header className="p-matrix-head">
        <div>
          <h3 id="inheritance-matrix-heading">Field-by-field inheritance</h3>
          <p>
            Each setting resolves from Default through Department to Employee — the most specific non-empty value wins.
          </p>
        </div>
      </header>

      <ul className="p-matrix-list" aria-label="Inheritance by policy setting">
        {POLICY_FIELDS.map((field) => {
          const meta = FIELD_META[field];
          const resolved = effective[field];
          const isOverriddenHere = !isDefault && draft[field] !== null;

          const defaultVal = formatFieldValueSummary(field, defaultDraft[field]);
          const deptRaw = deptDraft ? deptDraft[field] : null;
          const empRaw = empDraft ? empDraft[field] : null;

          const cascadeSteps: {
            key: string;
            scopeLabel: string;
            valueText: string;
            inherited: boolean;
            winner: boolean;
          }[] = [
            {
              key: 'default',
              scopeLabel: `Default`,
              valueText: defaultVal,
              inherited: false,
              winner: resolved.sourceScope === 'default',
            },
          ];

          if (deptLayer) {
            cascadeSteps.push({
              key: 'department',
              scopeLabel: deptLayer.label,
              valueText: deptRaw === null ? 'Inherits Default' : formatFieldValueSummary(field, deptRaw),
              inherited: deptRaw === null,
              winner: resolved.sourceScope === 'department',
            });
          }

          if (empLayer) {
            cascadeSteps.push({
              key: 'employee',
              scopeLabel: empLayer.label,
              valueText:
                empRaw === null
                  ? `Inherits ${deptLayer ? deptLayer.label : 'Default'}`
                  : formatFieldValueSummary(field, empRaw),
              inherited: empRaw === null,
              winner: resolved.sourceScope === 'employee',
            });
          }

          return (
            <li
              key={field}
              className={`p-matrix-row ${isOverriddenHere ? 'p-matrix-row-overridden' : ''}`}
            >
              <div className="p-matrix-row-head">
                <div className="p-matrix-row-title">
                  <h4>{meta.title}</h4>
                  {isDefault ? (
                    <span className="p-source-badge p-source-default">Default baseline</span>
                  ) : isOverriddenHere ? (
                    <span className="p-source-badge p-source-override">Overridden here</span>
                  ) : (
                    <span className="p-source-badge p-source-inherited">
                      Inherited from {resolved.sourceName}
                    </span>
                  )}
                </div>

                <div className="p-matrix-row-actions">
                  {!isDefault && isOverriddenHere ? (
                    <>
                      <button
                        type="button"
                        className="s-button p-btn-sm"
                        onClick={() => onEditField(field)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="s-button p-btn-sm"
                        onClick={() => onResetField(field)}
                      >
                        <Icon name="undo" />
                        Reset to inherited
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="s-button p-btn-sm"
                      onClick={() => onEditField(field)}
                    >
                      {isDefault ? 'Edit' : 'Override here'}
                    </button>
                  )}
                </div>
              </div>

              <div
                className="p-cascade-grid"
                style={{ '--p-cols': cascadeSteps.length } as React.CSSProperties}
              >
                {cascadeSteps.map((step, idx) => (
                  <div
                    key={step.key}
                    className={`p-cascade-cell ${step.winner ? 'p-cascade-winner' : ''} ${step.inherited ? 'p-cascade-inherits' : ''}`}
                  >
                    <span className="p-cascade-label">
                      {idx > 0 && <span className="p-cascade-sep" aria-hidden="true">→ </span>}
                      {step.scopeLabel}
                      {step.winner && <span className="p-cascade-active-tag">Effective</span>}
                    </span>
                    <p className="p-cascade-value">{step.valueText}</p>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
