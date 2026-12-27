import type { Activity, ComputedActivity, PlanDocument, ScheduleResult } from "./types.js";
import { normalizeClock, parseClock, truncateOneDecimal } from "./time.js";

interface Boundary {
  index: number;
  seconds: number;
}

interface Allocation {
  lengths: number[];
  conflict?: string;
}

function allocate(totalSeconds: number, activities: Activity[]): Allocation {
  const available = Math.max(0, totalSeconds);
  const rigidSeconds = activities.reduce(
    (sum, activity) => sum + (activity.rigid ? activity.lengthMinutes * 60 : 0),
    0,
  );
  const flexibleSeconds = activities.reduce(
    (sum, activity) => sum + (!activity.rigid ? activity.lengthMinutes * 60 : 0),
    0,
  );
  const flexibleAvailable = Math.max(0, available - rigidSeconds);
  const ratio = flexibleSeconds > 0 ? flexibleAvailable / flexibleSeconds : 0;
  const lengths = activities.map((activity) =>
    activity.rigid ? activity.lengthMinutes * 60 : activity.lengthMinutes * 60 * ratio,
  );

  if (rigidSeconds > available) {
    return {
      lengths,
      conflict: `Rigid activities require ${Math.round(rigidSeconds / 60)} minutes, but the segment has ${Math.round(available / 60)} minutes.`,
    };
  }
  if (flexibleSeconds === 0 && rigidSeconds !== available && activities.length > 0) {
    return {
      lengths,
      conflict: "A segment containing only rigid activities does not fill its available time.",
    };
  }
  return { lengths };
}

function findScheduleStart(plan: PlanDocument): number {
  const firstStart = plan.activities[0]?.start;
  return firstStart ? parseClock(firstStart) : 0;
}

function buildBoundaries(plan: PlanDocument, startSeconds: number, endSeconds: number, conflicts: string[]): Boundary[] {
  const map = new Map<number, Boundary>();
  map.set(0, { index: 0, seconds: startSeconds });
  let previous = startSeconds;

  plan.activities.forEach((activity, index) => {
    if (!activity.start || index === 0) {
      return;
    }
    const seconds = normalizeClock(activity.start, previous);
    previous = seconds;
    if (seconds > endSeconds && !plan.terminated) {
      conflicts.push(`Row ${index + 1}: fixed start ${activity.start} is after the plan end.`);
    }
    map.set(index, { index, seconds: Math.min(seconds, endSeconds) });
  });
  map.set(plan.activities.length, { index: plan.activities.length, seconds: endSeconds });

  return [...map.values()].sort((a, b) => a.index - b.index);
}

export function computeSchedule(plan: PlanDocument): ScheduleResult {
  const startSeconds = findScheduleStart(plan);
  const endSeconds = startSeconds + Math.max(0, plan.hours * 3600);
  const optimal = allocate(endSeconds - startSeconds, plan.activities);
  const optStarts: number[] = [];
  let optCursor = startSeconds;
  optimal.lengths.forEach((length) => {
    optStarts.push(optCursor);
    optCursor += length;
  });

  const conflicts: string[] = [];
  const boundaries = buildBoundaries(plan, startSeconds, endSeconds, conflicts);
  const actualStarts: number[] = new Array(plan.activities.length).fill(endSeconds);
  const actualLengths: number[] = new Array(plan.activities.length).fill(0);

  for (let boundaryIndex = 0; boundaryIndex < boundaries.length - 1; boundaryIndex += 1) {
    const current = boundaries[boundaryIndex];
    const next = boundaries[boundaryIndex + 1];
    const segment = plan.activities.slice(current.index, next.index);
    const allocation = allocate(next.seconds - current.seconds, segment);
    let cursor = current.seconds;
    allocation.lengths.forEach((length, localIndex) => {
      const index = current.index + localIndex;
      actualStarts[index] = cursor;
      const boundedLength = plan.terminated ? Math.min(length, Math.max(0, next.seconds - cursor)) : length;
      actualLengths[index] = boundedLength;
      cursor += boundedLength;
    });
    if (allocation.conflict && !(plan.terminated && next.seconds === endSeconds)) {
      conflicts.push(`Rows ${current.index + 1}-${next.index}: ${allocation.conflict}`);
    }
  }

  let desiredTotal = 0;
  const rows: ComputedActivity[] = plan.activities.map((activity, index) => {
    desiredTotal += activity.lengthMinutes * 60;
    const desiredSeconds = activity.lengthMinutes * 60;
    const actLenSeconds = actualLengths[index] ?? 0;
    const delayMinutes = ((actualStarts[index] ?? endSeconds) - (optStarts[index] ?? endSeconds)) / 60;
    const marginMinutes = Math.min(10, Math.max(2, Math.round(activity.lengthMinutes / 10)));
    return {
      ...activity,
      index,
      fixed: activity.start !== null,
      startSeconds: actualStarts[index] ?? endSeconds,
      actLenSeconds,
      actShiftSeconds: (actualStarts[index] ?? endSeconds) - startSeconds,
      totalDesiredSeconds: desiredTotal,
      optLenSeconds: optimal.lengths[index] ?? 0,
      optStartSeconds: optStarts[index] ?? endSeconds,
      optShiftSeconds: (optStarts[index] ?? endSeconds) - startSeconds,
      delayMinutes: truncateOneDecimal(delayMinutes),
      marginMinutes,
      percent: desiredSeconds > 0 ? Math.round((actLenSeconds / desiredSeconds) * 100) : 0,
    };
  });

  return { startSeconds, endSeconds, rows, conflicts };
}

export function findCurrentRowId(schedule: ScheduleResult, secondsOfDay: number,
  interval: "until-next" | "allocated" = "until-next"): string | null {
  if (!schedule.rows.length) return null;
  let current = secondsOfDay;
  while (current < schedule.startSeconds) current += 24 * 3600;
  if (current < schedule.startSeconds || current >= schedule.endSeconds) return null;

  for (let index = 0; index < schedule.rows.length; index += 1) {
    const row = schedule.rows[index];
    const nextStart = schedule.rows[index + 1]?.startSeconds ?? schedule.endSeconds;
    const end = interval === "allocated" ? Math.min(nextStart, row.startSeconds + row.actLenSeconds) : nextStart;
    if (current >= row.startSeconds && current < end) return row.id;
  }
  return null;
}

export function analyzeDelays(rows: ComputedActivity[]) {
  const entries = rows
    .map((row) => ({
      id: row.id,
      title: row.title,
      planned: row.lengthMinutes,
      actual: Math.round(row.actLenSeconds / 60),
      delta: Math.round(row.actLenSeconds / 60) - row.lengthMinutes,
    }))
    .sort((a, b) => b.delta - a.delta);
  return {
    entries,
    delayed: entries.reduce((sum, entry) => sum + Math.max(0, entry.delta), 0),
    lost: entries.reduce((sum, entry) => sum + Math.max(0, -entry.delta), 0),
  };
}

export function groupTotals(rows: ComputedActivity[]) {
  const groups = new Map<string, { title: string; minutes: number; rows: ComputedActivity[] }>();
  rows.forEach((row) => {
    const title = row.title.trim().split(/[:\s]/, 1)[0] || "Other";
    const current = groups.get(title) ?? { title, minutes: 0, rows: [] };
    current.minutes += Math.round(row.actLenSeconds / 60);
    current.rows.push(row);
    groups.set(title, current);
  });
  return [...groups.values()].sort((a, b) => b.minutes - a.minutes);
}
