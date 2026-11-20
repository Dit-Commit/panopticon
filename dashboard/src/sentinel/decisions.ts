import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { keys } from '../api/hooks';
import type { AiTool, AiToolUpdate, Alert, AlertStatus, AlertUpdate } from '../api/schema';
import { reviewKey, reviewStatuses } from './data';
import { useWorkspace } from './workspace';

type Job = Promise<boolean>;
const pending = new Map<string, Job>();

function enqueue(key: string, work: () => Job) {
  const previous = pending.get(key);
  const next = previous ? previous.then(work) : work();
  pending.set(key, next);
  void next.finally(() => { if (pending.get(key) === next) pending.delete(key); });
  return next;
}

type Decision<T> = {
  key: string; before: T; after: T; message: string; subject: string;
  place: (record: T) => void; save: () => Promise<T>; restore: () => Promise<T>;
  refresh?: () => void;
  beforeUndo?: () => void;
};

export function useDecisions() {
  const client = useQueryClient();
  const { notify, clearNotice } = useWorkspace();

  function commit<T>({ key, before, after, message, subject, place, save, restore, refresh, beforeUndo }: Decision<T>) {
    place(after);
    let saved: T | undefined;
    const id = notify(message, () => {
      beforeUndo?.();
      place(before);
      const undoId = notify('Decision undone');
      const reverse = enqueue(key, async () => {
        if (!(await forward)) return false;
        try {
          const restored = await restore();
          if (pending.get(key) === reverse) place(restored);
          refresh?.();
          return true;
        } catch {
          if (saved && pending.get(key) === reverse) place(saved);
          clearNotice(undoId);
          notify(`Couldn’t undo the ${subject} decision. Reopen the record to retry.`);
          return false;
        }
      });
    });
    const forward = enqueue(key, async () => {
      try {
        saved = await save();
        if (pending.get(key) === forward) place(saved);
        refresh?.();
        return true;
      } catch (error) {
        if (pending.get(key) === forward) place(before);
        clearNotice(id);
        notify(error instanceof Error ? `Couldn’t save the ${subject}. ${error.message}` : `Couldn’t save the ${subject}.`);
        return false;
      }
    });
  }

  function placeAlert(alert: Alert) {
    for (const status of reviewStatuses) {
      const key = reviewKey(status);
      const records = client.getQueryData<Alert[]>(key);
      if (!records) continue;
      const index = records.findIndex((record) => record.id === alert.id);
      if (status !== alert.status && index === -1) continue;
      void client.cancelQueries({ queryKey: key }, { revert: false });
      const next = records.slice();
      if (status !== alert.status) next.splice(index, 1);
      else if (index === -1) next.push(alert);
      else next[index] = alert;
      client.setQueryData(key, next);
    }
  }

  function review(alert: Alert, status: AlertStatus, { note, reviewedBy, signedIn, beforeUndo }: {
    note?: string | null; reviewedBy?: string; signedIn: boolean; beforeUndo?: () => void;
  }) {
    const patch = (json: AlertUpdate) => api<Alert>(`/alerts/${alert.id}`, { method: 'PATCH', json });
    commit({
      key: `alert:${alert.id}`, subject: 'alert', before: alert, after: { ...alert, status, note: note === undefined ? alert.note : note },
      message: { reviewed: 'Alert resolved', dismissed: 'Alert dismissed', new: 'Alert reopened' }[status],
      beforeUndo, place: placeAlert, save: () => patch({ status, note, reviewed_by: reviewedBy }),
      restore: () => patch({ status: alert.status, note: alert.note, reviewed_by: signedIn ? undefined : alert.reviewed_by ?? undefined }),
    });
  }

  function decideTool(tool: AiTool, sanctioned: boolean) {
    const patch = (json: AiToolUpdate) => api<AiTool>(`/ai-tools/${encodeURIComponent(tool.name)}`, { method: 'PATCH', json });
    commit({
      key: `tool:${tool.name}`, subject: 'tool', before: tool, after: { ...tool, sanctioned },
      message: sanctioned ? `${tool.name} approved` : `${tool.name} marked unapproved`,
      place: (record) => {
        void client.cancelQueries({ queryKey: keys.aiTools }, { revert: false });
        client.setQueryData<AiTool[]>(keys.aiTools, (list) => list?.map((item) => item.name === record.name ? record : item));
      },
      save: () => patch({ sanctioned }),
      restore: () => patch({ sanctioned: tool.sanctioned }),
      refresh: () => { void client.invalidateQueries({ queryKey: keys.policies }); },
    });
  }

  return { review, decideTool };
}
