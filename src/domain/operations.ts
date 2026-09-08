import type { Activity, ComputedActivity, PlanDocument } from "./types.js";
import { createId, currentClock, formatClock, normalizeClock, parseClock } from "./time.js";

export function addActivity(plan: PlanDocument, beforeId?: string, activityId = createId()): PlanDocument {
  const activity: Activity = {
    id: activityId,
    lengthMinutes: 0,
    start: null,
    title: "New activity",
    rigid: false,
  };
  const index = beforeId ? plan.activities.findIndex((item) => item.id === beforeId) : -1;
  const activities = [...plan.activities];
  activities.splice(index >= 0 ? index : activities.length, 0, activity);
  return { ...plan, activities };
}

export function addActivityAfter(plan: PlanDocument, afterId?: string, activityId = createId()): PlanDocument {
  const activity: Activity = {
    id: activityId,
    lengthMinutes: 0,
    start: null,
    title: "New activity",
    rigid: false,
  };
  const index = afterId ? plan.activities.findIndex((item) => item.id === afterId) : -1;
  const activities = [...plan.activities];
  activities.splice(index >= 0 ? index + 1 : activities.length, 0, activity);
  return { ...plan, activities };
}

export function deleteActivity(plan: PlanDocument, activityId: string): PlanDocument {
  return { ...plan, activities: plan.activities.filter((activity) => activity.id !== activityId) };
}

export function updateActivity(
  plan: PlanDocument,
  activityId: string,
  patch: Partial<Activity>,
): PlanDocument {
  return {
    ...plan,
    activities: plan.activities.map((activity) =>
      activity.id === activityId ? { ...activity, ...patch } : activity,
    ),
  };
}

export function moveActivity(plan: PlanDocument, sourceId: string, targetId: string): PlanDocument {
  const sourceIndex = plan.activities.findIndex((activity) => activity.id === sourceId);
  const targetIndex = plan.activities.findIndex((activity) => activity.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) {
    return plan;
  }
  const activities = [...plan.activities];
  const [source] = activities.splice(sourceIndex, 1);
  activities.splice(targetIndex, 0, source);
  return { ...plan, activities };
}

export function splitActivity(plan: PlanDocument, activityId: string, firstMinutes: number): PlanDocument {
  const index = plan.activities.findIndex((activity) => activity.id === activityId);
  const activity = plan.activities[index];
  if (!activity || !Number.isInteger(firstMinutes) || firstMinutes <= 0 || firstMinutes >= activity.lengthMinutes) {
    return plan;
  }
  const activities = [...plan.activities];
  activities.splice(
    index,
    1,
    { ...activity, lengthMinutes: firstMinutes },
    {
      ...activity,
      id: createId(),
      lengthMinutes: activity.lengthMinutes - firstMinutes,
      start: null,
      baseline: undefined,
      rawLegacyPayload: undefined,
    },
  );
  return { ...plan, activities };
}

export function mergeActivity(plan: PlanDocument, activityId: string): PlanDocument {
  const index = plan.activities.findIndex((activity) => activity.id === activityId);
  if (index < 0 || index >= plan.activities.length - 1) {
    return plan;
  }
  const current = plan.activities[index];
  const next = plan.activities[index + 1];
  const merged: Activity = {
    ...current,
    lengthMinutes: current.lengthMinutes + next.lengthMinutes,
    title: current.title === next.title ? current.title : `${current.title} / ${next.title}`,
    rigid: current.rigid && next.rigid,
    baseline: undefined,
    rawLegacyPayload: undefined,
  };
  const activities = [...plan.activities];
  activities.splice(index, 2, merged);
  return { ...plan, activities };
}

export function beginActivity(plan: PlanDocument, activityId: string, clock = currentClock()): PlanDocument {
  return updateActivity(plan, activityId, { start: clock });
}

export function fixActivity(plan: PlanDocument, row: ComputedActivity): PlanDocument {
  return updateActivity(plan, row.id, { start: row.fixed ? null : formatClock(row.startSeconds) });
}

export function adjustPlan(plan: PlanDocument, rows: ComputedActivity[]): PlanDocument {
  const allocated = new Map(rows.map((row) => [row.id, Math.max(0, Math.round(row.actLenSeconds / 60))]));
  return {
    ...plan,
    activities: plan.activities.map((activity) => ({
      ...activity,
      lengthMinutes: allocated.get(activity.id) ?? activity.lengthMinutes,
    })),
  };
}

export function resetPlan(plan: PlanDocument, rows: ComputedActivity[]): PlanDocument {
  const optimal = new Map(rows.map((row) => [row.id, Math.max(0, Math.round(row.optLenSeconds / 60))]));
  return {
    ...plan,
    terminated: false,
    dayReview: undefined,
    activities: plan.activities.map((activity, index) => ({
      ...activity,
      lengthMinutes: optimal.get(activity.id) ?? activity.lengthMinutes,
      start: index === 0 || index === plan.activities.length - 1 ? activity.start : null,
      baseline: undefined,
      rawLegacyPayload: activity.rigid ? "R," : undefined,
    })),
  };
}

export function terminatePlan(plan: PlanDocument, clock = currentClock()): PlanDocument {
  const firstStart = plan.activities[0]?.start ?? "00:00";
  const start = parseClock(firstStart);
  const end = normalizeClock(clock, start);
  return { ...plan, hours: (end - start) / 3600, terminated: true };
}

export function terminatePlanAt(plan: PlanDocument, endedAt: Date): PlanDocument {
  const firstStart = plan.activities[0]?.start ?? "00:00";
  const start = parseClock(firstStart);
  const clock = `${endedAt.getHours().toString().padStart(2, "0")}:${endedAt.getMinutes().toString().padStart(2, "0")}`;
  const end = normalizeClock(clock, start);
  return { ...plan, hours: Math.min(plan.hours, Math.max(0, (end - start) / 3600)), terminated: true };
}

export function createDailyCopy(plan: PlanDocument, name: string): PlanDocument {
  return {
    ...plan,
    id: createId(),
    name,
    sourceName: `${name}.txt`,
    sourcePath: undefined,
    sourceRevision: undefined,
    syncVersion: undefined,
    syncScope: undefined,
    syncConfirmed: undefined,
    diagnostics: undefined,
    importErrors: undefined,
    dayReview: undefined,
    archived: false,
    terminated: false,
    activities: plan.activities.map((activity) => ({
      ...activity,
      id: createId(),
      baseline: {
        lengthMinutes: activity.lengthMinutes,
        start: activity.start,
        title: activity.title,
        raw: `${Math.round(activity.lengthMinutes)} ${activity.start ?? "-"} ${activity.title}`,
      },
      rawLegacyPayload: undefined,
    })),
  };
}
