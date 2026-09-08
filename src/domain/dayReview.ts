import type { DayReview, DayReviewRow, PlanDocument } from "./types";
import { computeSchedule } from "./schedule";

export interface DayReviewContext {
  planDate: string;
  timezone: string;
  endedAt: string;
  sessionId?: string;
}

export function buildDayReview(
  original: PlanDocument,
  endedPlan: PlanDocument,
  context: DayReviewContext,
  previous?: DayReview,
): DayReview {
  const schedule = computeSchedule(endedPlan);
  const oldNotes = new Map((previous?.rows ?? []).map((row) => [row.activityId, row]));
  const planned = new Map(original.activities.map((activity) => [activity.id, activity]));
  const rows: DayReviewRow[] = schedule.rows.map((row) => {
    const plannedMinutes = Math.max(0, Math.round(planned.get(row.id)?.lengthMinutes ?? row.lengthMinutes));
    const actualMinutes = Math.max(0, Math.round(row.actLenSeconds / 60));
    const deltaMinutes = actualMinutes - plannedMinutes;
    const previousRow = oldNotes.get(row.id);
    return {
      activityId: row.id,
      title: row.title,
      plannedMinutes,
      actualMinutes,
      deltaMinutes,
      startSeconds: row.startSeconds,
      include: previousRow?.include ?? deltaMinutes !== 0,
      note: previousRow?.note ?? "",
    };
  });
  return {
    ...context,
    rows,
    summary: previous?.summary ?? "",
    updatedAt: new Date().toISOString(),
  };
}

export function reviewStats(review: DayReview) {
  return {
    plannedMinutes: review.rows.reduce((sum, row) => sum + row.plannedMinutes, 0),
    actualMinutes: review.rows.reduce((sum, row) => sum + row.actualMinutes, 0),
    delayedMinutes: review.rows.reduce((sum, row) => sum + Math.max(0, row.deltaMinutes), 0),
    lostMinutes: review.rows.reduce((sum, row) => sum + Math.max(0, -row.deltaMinutes), 0),
    includedRows: review.rows.filter((row) => row.include).length,
  };
}

