import { useState } from 'react';
import { Icon } from '../sentinel/icons';
import { Modal } from '../sentinel/workspace';
import { buildEffectiveSummary, draftFromPolicy, mergeConflictDraft } from './model';
import type {
  ConflictDiffItem,
  FieldDiff,
  PolicyDraft,
  PolicyField,
  PolicyRecord,
  ResolvedPolicy,
} from './types';

// ---------------------------------------------------------------- Preview Changes Modal

export function PreviewChangesModal({
  scopeName,
  isDefault,
  isNewOverride,
  currentVersion,
  diffs,
  effectiveAfter,
  saving,
  onClose,
  onConfirm,
}: {
  scopeName: string;
  isDefault: boolean;
  isNewOverride: boolean;
  currentVersion: number | null;
  diffs: FieldDiff[];
  effectiveAfter: ResolvedPolicy;
  saving: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const nextSummary = buildEffectiveSummary(effectiveAfter, scopeName, isDefault);

  return (
    <Modal title="Preview policy changes" onClose={onClose} className="p-modal-wide">
      <div className="s-dialog-head">
        <h2>
          {isNewOverride ? `Create override for ${scopeName}` : `Preview changes for ${scopeName}`}
        </h2>
        <button type="button" className="s-icon-button" aria-label="Close preview" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>

      <div className="p-modal-body" tabIndex={0} role="region" aria-label="Changes to review">
        {isDefault && (
          <div className="p-callout p-callout-warn" role="note">
            <Icon name="warning" />
            <div>
              <strong>Org-wide impact</strong>
              <p>Changes to the Default policy apply immediately on next heartbeat (~30 s) to every employee who inherits these fields.</p>
            </div>
          </div>
        )}

        <div className="p-preview-summary-box">
          <span className="p-preview-kicker">Resulting effective policy</span>
          <p>{nextSummary.fullSentence}</p>
        </div>

        <h3 className="p-modal-subhead">
          {diffs.length} {diffs.length === 1 ? 'field' : 'fields'} changing
          {currentVersion ? ` · updating from v${currentVersion}` : ' · creating new override'}
        </h3>

        <ul className="p-diff-list">
          {diffs.map((d) => (
            <li key={d.field} className="p-diff-item">
              <div className="p-diff-header">
                <strong>{d.label}</strong>
                <span className="p-diff-transition">
                  {d.beforeSource} → {d.afterSource}
                </span>
              </div>
              <div className="p-diff-columns">
                <div className="p-diff-col p-diff-before">
                  <span className="p-diff-col-label">Before</span>
                  <p>{d.beforeSummary}</p>
                </div>
                <div className="p-diff-col p-diff-after">
                  <span className="p-diff-col-label">After</span>
                  <p>{d.afterSummary}</p>
                </div>
              </div>
              {((d.added && d.added.length > 0) || (d.removed && d.removed.length > 0)) && (
                <div className="p-diff-deltas">
                  {d.added?.map((item) => (
                    <span key={`+${item}`} className="p-delta-add">
                      + {item}
                    </span>
                  ))}
                  {d.removed?.map((item) => (
                    <span key={`-${item}`} className="p-delta-remove">
                      − {item}
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="p-modal-footer">
        <span className="p-modal-footnote">Sensors re-pull automatically within ~30 s.</span>
        <div className="p-modal-actions">
          <button type="button" className="s-button" onClick={onClose} disabled={saving}>
            Back to editing
          </button>
          <button type="button" className="s-button s-primary" onClick={onConfirm} disabled={saving}>
            {saving ? 'Saving…' : isNewOverride ? 'Create & save override' : 'Confirm & save'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- 409 Conflict Review Modal

export function ConflictModal({
  scopeName,
  baseVersion,
  serverRecord,
  localDraft,
  diffs,
  saving,
  onClose,
  onReloadServer,
  onApplyMerged,
}: {
  scopeName: string;
  baseVersion: number;
  serverRecord: PolicyRecord;
  localDraft: PolicyDraft;
  diffs: ConflictDiffItem[];
  saving: boolean;
  onClose: () => void;
  onReloadServer: () => void;
  onApplyMerged: (resolvedDraft: PolicyDraft, nextExpectedVersion: number) => void;
}) {
  const [choices, setChoices] = useState<Partial<Record<PolicyField, 'local' | 'server'>>>(() =>
    Object.fromEntries(diffs.map((d) => [d.field, 'local'])),
  );

  const serverDraft = draftFromPolicy(serverRecord);

  const setAll = (choice: 'local' | 'server') => {
    setChoices(Object.fromEntries(diffs.map((d) => [d.field, choice])));
  };

  const handleSaveMerged = () => {
    const merged = mergeConflictDraft(serverDraft, localDraft, choices);
    onApplyMerged(merged, serverRecord.version);
  };

  return (
    <Modal title="Resolve policy conflict" onClose={onClose} className="p-modal-wide">
      <div className="s-dialog-head">
        <h2>Someone else changed {scopeName}</h2>
        <button type="button" className="s-icon-button" aria-label="Close conflict review" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>

      <div className="p-modal-body" tabIndex={0} role="region" aria-label="Conflict details">
        <div className="p-callout p-callout-warn" role="alert">
          <Icon name="warning" />
          <div>
            <strong>Version mismatch (your base: v{baseVersion} · server: v{serverRecord.version})</strong>
            <p>
              None of your edits have been lost. Choose which version to keep for each changed setting below, or reload
              their version completely.
            </p>
          </div>
        </div>

        {diffs.length === 0 ? (
          <p className="p-empty-inline">
            Your edits already match the server’s latest version (v{serverRecord.version}). Reloading will sync the
            version number without losing anything.
          </p>
        ) : (
          <>
            <div className="p-conflict-toolbar">
              <span>
                {diffs.length} differing {diffs.length === 1 ? 'field' : 'fields'}
              </span>
              <div className="p-cat-quick-actions">
                <button type="button" className="s-text-button" onClick={() => setAll('local')}>
                  Keep all mine
                </button>
                <span aria-hidden="true">·</span>
                <button type="button" className="s-text-button" onClick={() => setAll('server')}>
                  Use all theirs
                </button>
              </div>
            </div>

            <ul className="p-diff-list">
              {diffs.map((item) => {
                const picked = choices[item.field] ?? 'local';
                return (
                  <li key={item.field} className="p-diff-item">
                    <div className="p-diff-header">
                      <strong>{item.label}</strong>
                      <div className="p-conflict-pick" role="radiogroup" aria-label={`Choose version for ${item.label}`}>
                        <label className={picked === 'server' ? 'p-pick-active' : ''}>
                          <input
                            type="radio"
                            name={`conflict-${item.field}`}
                            checked={picked === 'server'}
                            onChange={() => setChoices((prev) => ({ ...prev, [item.field]: 'server' }))}
                          />
                          Their version (v{serverRecord.version})
                        </label>
                        <label className={picked === 'local' ? 'p-pick-active' : ''}>
                          <input
                            type="radio"
                            name={`conflict-${item.field}`}
                            checked={picked === 'local'}
                            onChange={() => setChoices((prev) => ({ ...prev, [item.field]: 'local' }))}
                          />
                          Your edit
                        </label>
                      </div>
                    </div>
                    <div className="p-diff-columns">
                      <div className={`p-diff-col ${picked === 'server' ? 'p-diff-selected' : 'p-diff-muted'}`}>
                        <span className="p-diff-col-label">Their version (v{serverRecord.version})</span>
                        <p>{item.serverSummary}</p>
                      </div>
                      <div className={`p-diff-col ${picked === 'local' ? 'p-diff-selected' : 'p-diff-muted'}`}>
                        <span className="p-diff-col-label">Your edits</span>
                        <p>{item.localSummary}</p>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      <div className="p-modal-footer">
        <button type="button" className="s-button" onClick={onReloadServer} disabled={saving}>
          Reload their version
        </button>
        <div className="p-modal-actions">
          <button type="button" className="s-button" onClick={onClose} disabled={saving}>
            Keep editing
          </button>
          {diffs.length > 0 && (
            <button type="button" className="s-button s-primary" onClick={handleSaveMerged} disabled={saving}>
              {saving ? 'Saving…' : `Save selected over v${serverRecord.version}`}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Delete Override Modal

export function DeleteOverrideModal({
  scopeName,
  parentName,
  deleting,
  onClose,
  onConfirm,
}: {
  scopeName: string;
  parentName: string;
  deleting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal title="Remove policy override" onClose={onClose}>
      <div className="s-dialog-head">
        <h2>Remove override for {scopeName}?</h2>
        <button type="button" className="s-icon-button" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <p className="s-confirm-copy">
        {scopeName} will go back to inheriting every setting from <strong>{parentName}</strong>. You can undo this right
        after removing it.
      </p>
      <div className="s-confirm-actions">
        <button type="button" className="s-button" onClick={onClose} disabled={deleting}>
          Cancel
        </button>
        <button type="button" className="s-button p-danger-solid" onClick={onConfirm} disabled={deleting}>
          {deleting ? 'Removing…' : 'Remove override'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Discard Unsaved Changes Modal

export function DiscardChangesModal({
  scopeName,
  onStay,
  onDiscard,
}: {
  scopeName: string;
  onStay: () => void;
  onDiscard: () => void;
}) {
  return (
    <Modal title="Unsaved policy changes" onClose={onStay}>
      <div className="s-dialog-head">
        <h2>Discard unsaved changes?</h2>
        <button type="button" className="s-icon-button" aria-label="Close" onClick={onStay}>
          <Icon name="close" />
        </button>
      </div>
      <p className="s-confirm-copy">
        You have unsaved edits to <strong>{scopeName}</strong>. Switching scopes now will discard them.
      </p>
      <div className="s-confirm-actions">
        <button type="button" className="s-button" onClick={onStay}>
          Keep editing
        </button>
        <button type="button" className="s-button s-primary" onClick={onDiscard}>
          Discard &amp; switch
        </button>
      </div>
    </Modal>
  );
}
