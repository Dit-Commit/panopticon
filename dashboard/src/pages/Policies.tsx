import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useBlocker, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { EmptyState, ErrorState, Skeleton } from '../components/States';
import { useNow } from '../lib/format';
import { Icon } from '../sentinel/icons';
import { PageHeading } from '../sentinel/presentation';
import { useWorkspace } from '../sentinel/workspace';
import {
  ConflictModal,
  DeleteOverrideModal,
  DiscardChangesModal,
  PreviewChangesModal,
} from '../policies/Dialogs';
import { EffectiveSummary } from '../policies/EffectiveSummary';
import {
  fetchLatestPolicies,
  useAiToolsQuery,
  useCreatePolicyMutation,
  useDeletePolicyMutation,
  useDepartmentsQuery,
  useEmployeesQuery,
  useMcpServersQuery,
  usePoliciesQuery,
  useUpdatePolicyMutation,
} from '../policies/hooks';
import { InheritanceMatrix } from '../policies/InheritanceMatrix';
import {
  buildCreatePayload,
  buildInheritanceLayers,
  buildUpdatePayload,
  computeConflictDiff,
  computeDraftDiff,
  countDraftOverrides,
  draftFromPolicy,
  findPolicyForSelection,
  normalizeMcpEntry,
  resolveSelectionPolicy,
  sameDraft,
  scopeDisplayName,
  validatePolicyDraft,
} from '../policies/model';
import { PolicyForm } from '../policies/PolicyForm';
import { ScopeSidebar } from '../policies/ScopeSidebar';
import type {
  InheritanceLayer,
  PolicyDraft,
  PolicyField,
  PolicyRecord,
  ScopeSelection,
} from '../policies/types';
import '../policies/policies.css';

type EditorTab = 'configure' | 'inheritance';

interface ConflictState {
  baseVersion: number;
  serverRecord: PolicyRecord | null;
  message: string;
}

export default function Policies() {
  const [params, setParams] = useSearchParams();
  const workspace = useWorkspace();
  const now = useNow(60_000);

  const policiesQuery = usePoliciesQuery();
  const departmentsQuery = useDepartmentsQuery();
  const employeesQuery = useEmployeesQuery();
  const toolsQuery = useAiToolsQuery();
  const mcpQuery = useMcpServersQuery();

  const createPolicy = useCreatePolicyMutation();
  const updatePolicy = useUpdatePolicyMutation();
  const deletePolicy = useDeletePolicyMutation();

  const policies = policiesQuery.data ?? [];
  const departments = departmentsQuery.data ?? [];
  const employees = employeesQuery.data ?? [];
  const tools = toolsQuery.data ?? [];
  const mcpServers = mcpQuery.data ?? [];

  // Resolve active scope from URL params (?id=... OR ?scope=department&target=... OR ?scope=employee&target=...)
  const selection = useMemo<ScopeSelection>(() => {
    const idParam = params.get('id');
    if (idParam) {
      const found = policies.find((p) => p.id === idParam);
      if (found) {
        if (found.scope === 'default') return { kind: 'default' };
        if (found.scope === 'department' && found.scope_id) {
          return { kind: 'department', department: found.scope_id };
        }
        if (found.scope === 'employee' && found.scope_id) {
          const emp = employees.find((e) => e.id === found.scope_id);
          return {
            kind: 'employee',
            employeeId: found.scope_id,
            employeeName: emp?.name ?? found.scope_name,
            department: emp?.department,
          };
        }
      }
    }
    const scopeParam = params.get('scope');
    const targetParam = params.get('target');
    if (scopeParam === 'department' && targetParam) {
      return { kind: 'department', department: targetParam };
    }
    if (scopeParam === 'employee' && targetParam) {
      const emp = employees.find((e) => e.id === targetParam);
      return {
        kind: 'employee',
        employeeId: targetParam,
        employeeName: emp?.name,
        department: emp?.department,
      };
    }
    return { kind: 'default' };
  }, [params, policies, employees]);

  const missingRequestedId = useMemo(() => {
    const idParam = params.get('id');
    if (!idParam || policiesQuery.isLoading || policies.length === 0) return false;
    return !policies.some((p) => p.id === idParam);
  }, [params, policiesQuery.isLoading, policies]);

  const blockedToolFocus = params.get('focus') === 'blocked-ai-tools' ? params.get('tool') : null;

  const activeRecord = useMemo(
    () => findPolicyForSelection(selection, policies),
    [selection, policies],
  );

  const selectionKey =
    selection.kind === 'default'
      ? 'default'
      : selection.kind === 'department'
        ? `department:${selection.department}`
        : `employee:${selection.employeeId}`;

  const recordVersionKey = `${selectionKey}:${activeRecord?.id ?? 'virtual'}:${activeRecord?.version ?? 0}`;

  const originalDraft = useMemo(() => draftFromPolicy(activeRecord), [activeRecord]);

  const [draft, setDraft] = useState<PolicyDraft>(originalDraft);
  const [trackedKey, setTrackedKey] = useState<string>(recordVersionKey);
  const [tab, setTab] = useState<EditorTab>('configure');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<ScopeSelection | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Sync draft cleanly when switching scope or when server version advances (unless resolving a 409 conflict).
  useEffect(() => {
    if (trackedKey === recordVersionKey) return;
    if (conflict && trackedKey.startsWith(`${selectionKey}:`)) {
      // Keep the user's unsaved draft safe while a conflict is active on the same scope.
      return;
    }
    setTrackedKey(recordVersionKey);
    setDraft(originalDraft);
    setConflict(null);
    setConflictModalOpen(false);
    setSaveError(null);
  }, [recordVersionKey, trackedKey, originalDraft, conflict, selectionKey]);

  const isDefault = selection.kind === 'default';
  const scopeName = scopeDisplayName(selection, activeRecord, employees);

  const layers = useMemo(
    () => buildInheritanceLayers(selection, policies, employees),
    [selection, policies, employees],
  );

  const { effective, inherited } = useMemo(
    () => resolveSelectionPolicy(layers, draft),
    [layers, draft],
  );

  const dirty = !sameDraft(draft, originalDraft);

  const { errors, warnings, errorCount } = useMemo(
    () => validatePolicyDraft(draft, effective, isDefault),
    [draft, effective, isDefault],
  );

  const diffs = useMemo(
    () => computeDraftDiff(originalDraft, draft, inherited, scopeName, isDefault),
    [originalDraft, draft, inherited, scopeName, isDefault],
  );

  const allToolNames = useMemo(() => {
    const names = new Set<string>(tools.map((t) => t.name));
    for (const p of policies) {
      for (const t of p.allowed_ai_tools ?? []) names.add(t);
      for (const t of p.blocked_ai_tools ?? []) names.add(t);
      if (p.approved_alternative) names.add(p.approved_alternative);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [tools, policies]);

  const mcpSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const s of mcpServers) {
      const name = normalizeMcpEntry(s.name);
      if (name) set.add(name);
      if (s.transport !== 'stdio' && s.target) {
        const host = normalizeMcpEntry(s.target);
        if (host) set.add(host);
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [mcpServers]);

  const appliesTo = useMemo(() => {
    if (selection.kind === 'default') return 'Every employee without a more specific override';
    if (selection.kind === 'department') {
      const dept = departments.find((d) => d.name === selection.department);
      if (!dept) return `Everyone in ${selection.department}`;
      return `${dept.employee_count} ${dept.employee_count === 1 ? 'employee' : 'employees'} in ${selection.department}`;
    }
    const emp = employees.find((e) => e.id === selection.employeeId);
    const dept = emp?.department ?? selection.department;
    return dept ? `1 employee · ${dept}` : '1 employee';
  }, [selection, departments, employees]);

  // Warn before closing tab with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) => {
    if (!dirty) return false;
    if (currentLocation.pathname !== nextLocation.pathname) return true;
    if (historyAction !== 'POP') return false;
    const scope = (search: string) => {
      const params = new URLSearchParams(search);
      return ['scope', 'target', 'id'].map((key) => params.get(key)).join('|');
    };
    return scope(currentLocation.search) !== scope(nextLocation.search);
  });
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('You have unsaved policy changes. Leave this page and discard them?')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);


  // Preserve deep-link focus to Blocked AI tools from /ai-tools (?focus=blocked-ai-tools&tool=...).
  useEffect(() => {
    if (!blockedToolFocus || allToolNames.length === 0) return;
    setTab('configure');
    const timer = window.setTimeout(() => {
      const section = document.getElementById('policy-blocked-ai-tools');
      const input = [...(section?.querySelectorAll<HTMLInputElement>('input[data-tool]') ?? [])].find(
        (el) => el.dataset.tool === blockedToolFocus && !el.disabled,
      );
      (input ?? section)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      (input ?? section)?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [blockedToolFocus, allToolNames.length]);

  const commitScopeSelection = useCallback(
    (next: ScopeSelection) => {
      setPendingSelection(null);
      setConflict(null);
      setConflictModalOpen(false);
      setPreviewOpen(false);
      setSaveError(null);

      const rec = findPolicyForSelection(next, policies);
      const nextParams = new URLSearchParams();
      if (rec) {
        nextParams.set('id', rec.id);
      } else if (next.kind === 'department') {
        nextParams.set('scope', 'department');
        nextParams.set('target', next.department);
      } else if (next.kind === 'employee') {
        nextParams.set('scope', 'employee');
        nextParams.set('target', next.employeeId);
      }
      setParams(nextParams, { replace: true });
    },
    [policies, setParams],
  );

  const requestScopeChange = useCallback(
    (next: ScopeSelection) => {
      const same =
        next.kind === selection.kind &&
        (next.kind === 'default' ||
          (next.kind === 'department' && selection.kind === 'department' && next.department === selection.department) ||
          (next.kind === 'employee' && selection.kind === 'employee' && next.employeeId === selection.employeeId));
      if (same) return;
      if (dirty) {
        setPendingSelection(next);
        return;
      }
      commitScopeSelection(next);
    },
    [selection, dirty, commitScopeSelection],
  );

  const handleSelectLayer = useCallback(
    (layer: InheritanceLayer) => {
      if (layer.scope === 'default') requestScopeChange({ kind: 'default' });
      else if (layer.scope === 'department' && layer.scopeId) {
        requestScopeChange({ kind: 'department', department: layer.scopeId });
      } else if (layer.scope === 'employee' && layer.scopeId) {
        requestScopeChange({ kind: 'employee', employeeId: layer.scopeId, employeeName: layer.label });
      }
    },
    [requestScopeChange],
  );

  const updateField = useCallback(<K extends PolicyField>(field: K, value: PolicyDraft[K]) => {
    setSaveError(null);
    setDraft((prev) => ({ ...prev, [field]: value }));
  }, []);

  const handleEditFromMatrix = useCallback((field: PolicyField) => {
    setTab('configure');
    window.setTimeout(() => {
      const targetId = field === 'blocked_ai_tools' ? 'policy-blocked-ai-tools' : `policy-field-${field}`;
      const el = document.getElementById(targetId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus({ preventScroll: true });
    }, 40);
  }, []);

  // Save handler: supports PUT (with expected_version) and POST (for first-time department/employee override).
  const executeSave = useCallback(
    async (draftToSave: PolicyDraft, expectedVersionOverride?: number) => {
      setSaveError(null);

      // Creating a brand-new override for a department or employee that didn't have a record yet.
      if (!activeRecord && selection.kind !== 'default') {
        const body = buildCreatePayload(selection, draftToSave);
        try {
          const created = await createPolicy.mutateAsync(body);
          setPreviewOpen(false);
          setConflict(null);
          setConflictModalOpen(false);
          const nextParams = new URLSearchParams();
          nextParams.set('id', created.id);
          setParams(nextParams, { replace: true });
          setTrackedKey(`${selectionKey}:${created.id}:${created.version}`);
          setDraft(draftFromPolicy(created));

          workspace.notify(`Created override for ${created.scope_name} (v${created.version}).`, () => {
            deletePolicy.mutate(created.id, {
              onSuccess: () => {
                workspace.notify(`Undid new override for ${created.scope_name}.`);
              },
              onError: () => {
                workspace.notify(`Couldn't undo override creation for ${created.scope_name}.`);
              },
            });
          });
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            const latestList = await fetchLatestPolicies().catch(() => null);
            const serverRec = latestList ? findPolicyForSelection(selection, latestList) : null;
            setPreviewOpen(false);
            setConflict({
              baseVersion: 0,
              serverRecord: serverRec,
              message: err.message,
            });
          } else {
            setSaveError(err instanceof Error ? err.message : 'Could not create policy override.');
          }
        }
        return;
      }

      if (!activeRecord) return;

      const previousDraft = draftFromPolicy(activeRecord);
      const expectedVersion = expectedVersionOverride ?? activeRecord.version;
      const payload = buildUpdatePayload(draftToSave, expectedVersion, activeRecord);

      try {
        const saved = await updatePolicy.mutateAsync({ id: activeRecord.id, payload });
        setPreviewOpen(false);
        setConflict(null);
        setConflictModalOpen(false);
        setTrackedKey(`${selectionKey}:${saved.id}:${saved.version}`);
        setDraft(draftFromPolicy(saved));

        workspace.notify(
          `Saved ${saved.scope_name} policy (v${saved.version}). Sensors update within ~30 s.`,
          () => {
            const undoPayload = buildUpdatePayload(previousDraft, saved.version, saved);
            updatePolicy.mutate(
              { id: saved.id, payload: undoPayload },
              {
                onSuccess: (restored) => {
                  setTrackedKey(`${selectionKey}:${restored.id}:${restored.version}`);
                  setDraft(draftFromPolicy(restored));
                  workspace.notify(`Restored previous ${restored.scope_name} policy (v${restored.version}).`);
                },
                onError: (undoErr) => {
                  const msg =
                    undoErr instanceof ApiError && undoErr.status === 409
                      ? `Couldn't undo: someone else already changed ${saved.scope_name}.`
                      : `Couldn't undo changes to ${saved.scope_name}.`;
                  workspace.notify(msg);
                  void policiesQuery.refetch();
                },
              },
            );
          },
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setPreviewOpen(false);
          const latestList = await fetchLatestPolicies().catch(() => null);
          const serverRec = latestList?.find((p) => p.id === activeRecord.id) ?? null;
          setConflict({
            baseVersion: expectedVersion,
            serverRecord: serverRec,
            message: err.message,
          });
        } else {
          setSaveError(err instanceof Error ? err.message : 'Could not save policy changes.');
        }
      }
    },
    [
      activeRecord,
      selection,
      selectionKey,
      createPolicy,
      updatePolicy,
      deletePolicy,
      policiesQuery,
      setParams,
      workspace,
    ],
  );

  const handleDeleteOverride = useCallback(async () => {
    if (!activeRecord || activeRecord.scope === 'default') return;
    const snapshot = activeRecord;
    const snapshotDraft = draftFromPolicy(snapshot);
    try {
      await deletePolicy.mutateAsync(snapshot.id);
      setDeleteModalOpen(false);
      setConflict(null);
      setConflictModalOpen(false);
      setSaveError(null);

      // Keep viewing the same department/employee scope (now inheriting cleanly).
      const nextParams = new URLSearchParams();
      if (snapshot.scope === 'department' && snapshot.scope_id) {
        nextParams.set('scope', 'department');
        nextParams.set('target', snapshot.scope_id);
      } else if (snapshot.scope === 'employee' && snapshot.scope_id) {
        nextParams.set('scope', 'employee');
        nextParams.set('target', snapshot.scope_id);
      }
      setParams(nextParams, { replace: true });

      workspace.notify(`Removed override for ${snapshot.scope_name}.`, () => {
        if ((snapshot.scope === 'department' || snapshot.scope === 'employee') && snapshot.scope_id) {
          const restoreSel: Extract<ScopeSelection, { kind: 'department' | 'employee' }> =
            snapshot.scope === 'department'
              ? { kind: 'department', department: snapshot.scope_id }
              : { kind: 'employee', employeeId: snapshot.scope_id };
          createPolicy.mutate(buildCreatePayload(restoreSel, snapshotDraft), {
            onSuccess: (recreated) => {
              workspace.notify(`Restored override for ${recreated.scope_name}.`);
              const restoredParams = new URLSearchParams();
              restoredParams.set('id', recreated.id);
              setParams(restoredParams, { replace: true });
            },
            onError: () => {
              workspace.notify(`Couldn't restore override for ${snapshot.scope_name}.`);
            },
          });
        }
      });
    } catch (err) {
      setDeleteModalOpen(false);
      setSaveError(err instanceof Error ? err.message : 'Could not remove override.');
    }
  }, [activeRecord, deletePolicy, createPolicy, setParams, workspace]);

  const handleReloadConflict = useCallback(async () => {
    setConflict(null);
    setConflictModalOpen(false);
    setSaveError(null);
    const refreshed = await policiesQuery.refetch();
    const updated = refreshed.data ? findPolicyForSelection(selection, refreshed.data) : null;
    setTrackedKey(`${selectionKey}:${updated?.id ?? 'virtual'}:${updated?.version ?? 0}`);
    setDraft(draftFromPolicy(updated));
    workspace.notify(`Reloaded the latest ${scopeName} policy.`);
  }, [policiesQuery, selection, selectionKey, scopeName, workspace]);

  const conflictDiffs = useMemo(() => {
    if (!conflict?.serverRecord) return [];
    return computeConflictDiff(conflict.serverRecord, draft, inherited, isDefault);
  }, [conflict, draft, inherited, isDefault]);

  const saving = updatePolicy.isPending || createPolicy.isPending;
  const overrideCount = isDefault ? 0 : countDraftOverrides(draft);
  const parentLayerName = layers.length > 1 ? layers[layers.length - 2].label : 'Default';

  return (
    <div className="p-page">
      <PageHeading
        title="Policies"
        description="Define what sensors allow, warn, redact, or block. Saved changes roll out at the next sensor heartbeat (~30 s)."
      >
        <Link to="/help#policies" className="s-button"><Icon name="info" />How it works</Link>
      </PageHeading>

      {policiesQuery.isLoading ? (
        <PoliciesSkeleton />
      ) : policiesQuery.isError ? (
        <section className="s-paper">
          <ErrorState error={policiesQuery.error} onRetry={() => policiesQuery.refetch()} />
        </section>
      ) : policies.length === 0 ? (
        <section className="s-paper">
          <EmptyState title="No policies configured yet">
            The Sentinel server creates the Default policy automatically on first startup.
          </EmptyState>
        </section>
      ) : (
        <div className="p-layout">
          <ScopeSidebar
            policies={policies}
            departments={departments}
            employees={employees}
            employeesLoading={employeesQuery.isLoading}
            selection={selection}
            onSelect={requestScopeChange}
          />

          <div className="p-workspace">
            {missingRequestedId ? (
              <section className="s-paper">
                <EmptyState title="That policy override no longer exists">
                  Someone may have removed it while you had the link open.
                  <div className="mt-3">
                    <button
                      type="button"
                      className="s-button s-primary"
                      onClick={() => commitScopeSelection({ kind: 'default' })}
                    >
                      Open Default policy
                    </button>
                  </div>
                </EmptyState>
              </section>
            ) : (
              <>
                <EffectiveSummary
                  selection={selection}
                  scopeName={scopeName}
                  appliesTo={appliesTo}
                  record={activeRecord}
                  layers={layers}
                  effective={effective}
                  dirty={dirty}
                  overrideCount={overrideCount}
                  now={now}
                  onSelectLayer={handleSelectLayer}
                  onDeleteOverride={!isDefault && activeRecord ? () => setDeleteModalOpen(true) : undefined}
                  deleting={deletePolicy.isPending}
                />

                {/* HTTP 409 Conflict Banner */}
                {conflict && (
                  <section className="p-conflict-banner" role="alert" aria-live="assertive">
                    <div className="p-conflict-copy">
                      <Icon name="warning" />
                      <div>
                        <strong>Someone else changed this policy.</strong>
                        <p>
                          {conflict.serverRecord
                            ? `The server is now at version ${conflict.serverRecord.version} (you were editing v${conflict.baseVersion}). Your unsaved edits are still preserved.`
                            : 'This policy was updated while you were editing. Your unsaved edits are still preserved.'}
                        </p>
                      </div>
                    </div>
                    <div className="p-conflict-actions">
                      {conflict.serverRecord && (
                        <button
                          type="button"
                          className="s-button s-primary"
                          onClick={() => setConflictModalOpen(true)}
                        >
                          Review differences
                        </button>
                      )}
                      <button
                        type="button"
                        className="s-button"
                        onClick={() => void handleReloadConflict()}
                      >
                        Reload their version
                      </button>
                    </div>
                  </section>
                )}

                {/* View Mode Tabs: Configure vs Inheritance Matrix */}
                <div className="s-paper p-view-bar">
                  <div className="s-view-tabs p-view-tabs" role="tablist" aria-label="Policy view">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === 'configure'}
                      aria-current={tab === 'configure' ? 'true' : undefined}
                      onClick={() => setTab('configure')}
                    >
                      Edit settings
                      {dirty && <span>{diffs.length}</span>}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === 'inheritance'}
                      aria-current={tab === 'inheritance' ? 'true' : undefined}
                      onClick={() => setTab('inheritance')}
                    >
                      Inheritance view
                      {!isDefault && <span>{overrideCount}/8</span>}
                    </button>
                  </div>
                  <span className="p-view-meta">
                    {isDefault
                      ? 'Base layer for all employees'
                      : `${overrideCount} overridden · ${8 - overrideCount} inherited`}
                  </span>
                </div>

                {tab === 'inheritance' ? (
                  <InheritanceMatrix
                    layers={layers}
                    draft={draft}
                    effective={effective}
                    isDefault={isDefault}
                    onResetField={(field) => updateField(field, null)}
                    onEditField={handleEditFromMatrix}
                  />
                ) : (
                  <PolicyForm
                    scopeName={scopeName}
                    isDefault={isDefault}
                    draft={draft}
                    inherited={inherited}
                    effective={effective}
                    errors={errors}
                    warnings={warnings}
                    tools={tools}
                    allToolNames={allToolNames}
                    mcpSuggestions={mcpSuggestions}
                    highlightedTool={blockedToolFocus}
                    onChange={updateField}
                  />
                )}

                {/* Action Footer (floats sticky when there are unsaved changes or save errors) */}
                <footer
                  className={`p-save-bar ${dirty || saveError ? 'p-save-bar-dirty' : ''}`}
                  aria-label="Policy actions"
                >
                  <div className="p-save-status" role="status" aria-live="polite">
                    {saveError ? (
                      <span className="p-save-error">⚠ {saveError}</span>
                    ) : errorCount > 0 && dirty ? (
                      <span className="p-save-error">
                        ⚠ Fix {errorCount} validation {errorCount === 1 ? 'issue' : 'issues'} above before saving.
                      </span>
                    ) : dirty ? (
                      <>
                        <span className="p-save-dot" aria-hidden="true" />
                        <span>
                          <strong>{diffs.length}</strong> unsaved {diffs.length === 1 ? 'change' : 'changes'} to{' '}
                          {scopeName}
                        </span>
                      </>
                    ) : (
                      <span>
                        {activeRecord
                          ? `Up to date · version ${activeRecord.version}`
                          : `Inheriting all settings from ${parentLayerName}`}
                      </span>
                    )}
                  </div>

                  <div className="p-save-actions">
                    <button
                      type="button"
                      className="s-button"
                      disabled={!dirty || saving}
                      onClick={() => {
                        setDraft(originalDraft);
                        setConflict(null);
                        setSaveError(null);
                      }}
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      className="s-button"
                      disabled={!dirty || errorCount > 0 || saving}
                      onClick={() => setPreviewOpen(true)}
                    >
                      Preview changes
                    </button>
                    <button
                      type="button"
                      className="s-button s-primary"
                      disabled={!dirty || errorCount > 0 || saving}
                      onClick={() => {
                        if (isDefault) setPreviewOpen(true);
                        else void executeSave(draft);
                      }}
                    >
                      {saving
                        ? 'Saving…'
                        : !activeRecord && !isDefault
                          ? 'Create & save override'
                          : 'Save changes'}
                    </button>
                  </div>
                </footer>
              </>
            )}
          </div>
        </div>
      )}

      {/* Modals */}
      {previewOpen && (
        <PreviewChangesModal
          scopeName={scopeName}
          isDefault={isDefault}
          isNewOverride={!activeRecord && !isDefault}
          currentVersion={activeRecord?.version ?? null}
          diffs={diffs}
          effectiveAfter={effective}
          saving={saving}
          onClose={() => setPreviewOpen(false)}
          onConfirm={() => void executeSave(draft)}
        />
      )}

      {conflictModalOpen && conflict?.serverRecord && (
        <ConflictModal
          scopeName={scopeName}
          baseVersion={conflict.baseVersion}
          serverRecord={conflict.serverRecord}
          localDraft={draft}
          diffs={conflictDiffs}
          saving={saving}
          onClose={() => setConflictModalOpen(false)}
          onReloadServer={() => void handleReloadConflict()}
          onApplyMerged={(mergedDraft, nextVersion) => {
            setDraft(mergedDraft);
            void executeSave(mergedDraft, nextVersion);
          }}
        />
      )}

      {deleteModalOpen && activeRecord && (
        <DeleteOverrideModal
          scopeName={scopeName}
          parentName={parentLayerName}
          deleting={deletePolicy.isPending}
          onClose={() => setDeleteModalOpen(false)}
          onConfirm={() => void handleDeleteOverride()}
        />
      )}

      {pendingSelection && (
        <DiscardChangesModal
          scopeName={scopeName}
          onStay={() => setPendingSelection(null)}
          onDiscard={() => commitScopeSelection(pendingSelection)}
        />
      )}
    </div>
  );
}

function PoliciesSkeleton() {
  return (
    <div className="p-layout" role="status" aria-label="Loading policies">
      <div className="s-paper p-skeleton-sidebar" aria-hidden="true">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
      <div className="p-workspace" aria-hidden="true">
        <div className="s-paper p-skeleton-hero">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-16 w-full" />
          <div className="p-skeleton-strip">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </div>
        <div className="s-paper p-skeleton-card">
          <Skeleton className="h-5 w-52" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      </div>
    </div>
  );
}
