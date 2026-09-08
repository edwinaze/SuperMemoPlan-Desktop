import type { PlanDocument } from "../domain/types";
import { parseClock } from "../domain/time";
import { serializeSuperMemoPlan } from "../legacy/supermemoPlan";
import { dayReviewSchema } from "../domain/syncModel";

const WORKSPACE_KEY = "supermemo-plan-workspace-v1";
const BACKUP_KEY = `${WORKSPACE_KEY}-backup`;

export interface Workspace {
  plans: PlanDocument[];
  activeId: string;
  saved: Record<string, string>;
}

export function planFingerprint(plan: PlanDocument): string {
  return JSON.stringify([plan.name, serializeSuperMemoPlan(plan)]);
}

function validPlan(value: unknown): value is PlanDocument {
  if (!value || typeof value !== "object") return false;
  const plan = value as PlanDocument;
  if (typeof plan.id !== "string" || typeof plan.name !== "string"
    || !Number.isFinite(plan.hours) || plan.hours < 0
    || !Array.isArray(plan.activities)
    || (plan.sourcePath !== undefined && typeof plan.sourcePath !== "string")
    || (plan.sourceRevision !== undefined && typeof plan.sourceRevision !== "string")
    || (plan.syncVersion !== undefined && (!Number.isInteger(plan.syncVersion) || plan.syncVersion < 0))
    || (plan.syncScope !== undefined && typeof plan.syncScope !== "string")
    || (plan.syncConfirmed !== undefined && typeof plan.syncConfirmed !== "string")
    || (plan.sourceName !== undefined && typeof plan.sourceName !== "string")) return false;
  if (plan.dayReview !== undefined) {
    try { dayReviewSchema.parse(plan.dayReview); } catch { return false; }
  }
  const ids = new Set<string>();
  for (const activity of plan.activities) {
    if (!activity || typeof activity.id !== "string" || ids.has(activity.id)
      || typeof activity.title !== "string" || typeof activity.rigid !== "boolean"
      || !Number.isFinite(activity.lengthMinutes) || activity.lengthMinutes < 0) return false;
    ids.add(activity.id);
    if (activity.start !== null) parseClock(activity.start);
    if (activity.baseline) {
      if (typeof activity.baseline.raw !== "string" || typeof activity.baseline.title !== "string"
        || !Number.isFinite(activity.baseline.lengthMinutes) || activity.baseline.lengthMinutes < 0) return false;
      if (activity.baseline.start !== null) parseClock(activity.baseline.start);
    }
  }
  return true;
}

function decodeWorkspace(text: string): Workspace {
  const value = JSON.parse(text) as Workspace;
  if (!value || !Array.isArray(value.plans) || !value.plans.length || !value.plans.every(validPlan)
    || new Set(value.plans.map((plan) => plan.id)).size !== value.plans.length
    || !value.plans.some((plan) => plan.id === value.activeId)
    || !value.saved || typeof value.saved !== "object"
    || !Object.values(value.saved).every((fingerprint) => typeof fingerprint === "string")) {
    throw new Error("Invalid recovery data");
  }
  return value;
}

export function loadWorkspace(): { workspace?: Workspace; error?: string } {
  try {
    const text = localStorage.getItem(WORKSPACE_KEY);
    if (!text) return {};
    return { workspace: decodeWorkspace(text) };
  } catch {
    try {
      const backup = localStorage.getItem(BACKUP_KEY);
      if (backup) return { workspace: decodeWorkspace(backup), error: "Recovered the previous workspace backup." };
    } catch { /* Leave unreadable recovery data in place until a new workspace can be saved. */ }
    return { error: "Could not restore the previous workspace. Open your saved plans to continue." };
  }
}

export function saveWorkspace(workspace: Workspace): void {
  const text = JSON.stringify(workspace);
  const previous = localStorage.getItem(WORKSPACE_KEY);
  if (previous === text) return;
  if (previous) {
    let valid = true;
    try { decodeWorkspace(previous); } catch { valid = false; }
    localStorage.setItem(valid ? BACKUP_KEY : `${WORKSPACE_KEY}-unreadable`, previous);
  }
  localStorage.setItem(WORKSPACE_KEY, text);
}
