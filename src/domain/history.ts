import type { PlanDocument } from "./types";

export interface EditHistory {
  past: PlanDocument[];
  future: PlanDocument[];
  group?: string;
}

export const emptyHistory: EditHistory = { past: [], future: [] };

export function recordEdit(history: EditHistory, before: PlanDocument, group?: string): EditHistory {
  return {
    past: group && history.group === group ? history.past : [...history.past.slice(-99), before],
    future: [], group,
  };
}

export function stepHistory(history: EditHistory, current: PlanDocument, redo: boolean) {
  const target = (redo ? history.future : history.past).at(-1);
  if (!target) return null;
  // File identity belongs to the current document, not to an editing snapshot.
  const plan = { ...target, id: current.id, sourcePath: current.sourcePath,
    sourceName: current.sourceName, sourceRevision: current.sourceRevision,
    syncVersion: current.syncVersion, syncScope: current.syncScope,
    syncConfirmed: current.syncConfirmed };
  return {
    plan,
    history: redo
      ? { past: [...history.past.slice(-99), current], future: history.future.slice(0, -1) }
      : { past: history.past.slice(0, -1), future: [...history.future.slice(-99), current] },
  };
}
