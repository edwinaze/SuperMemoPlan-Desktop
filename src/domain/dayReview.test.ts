import { describe, expect, it } from "vitest";
import { buildDayReview, reviewStats } from "./dayReview";
import { terminatePlanAt } from "./operations";
import type { PlanDocument } from "./types";

function fixture(): PlanDocument {
  return {
    id: "review-plan", name: "Review", hours: 2,
    activities: [
      { id: "first", title: "First", start: "23:30", lengthMinutes: 30, rigid: false },
      { id: "second", title: "Second", start: null, lengthMinutes: 30, rigid: false },
      { id: "zero", title: "Zero", start: null, lengthMinutes: 0, rigid: false },
    ],
  };
}

describe("day review snapshots", () => {
  it("captures an early cross-midnight ending and selects only duration differences", () => {
    const plan = fixture();
    const ended = terminatePlanAt(plan, new Date(2026, 8, 9, 0, 0, 0));
    const review = buildDayReview(plan, ended, {
      planDate: "2026-09-08", timezone: "UTC", endedAt: "2026-09-09T00:00:00.000Z",
    });

    expect(ended.terminated).toBe(true);
    expect(ended.hours).toBe(0.5);
    expect(review.rows.map(row => row.activityId)).toEqual(["first", "second", "zero"]);
    expect(review.rows[0]).toMatchObject({ plannedMinutes: 30, actualMinutes: 15, deltaMinutes: -15, include: true });
    expect(review.rows[1]).toMatchObject({ plannedMinutes: 30, actualMinutes: 15, deltaMinutes: -15, include: true });
    expect(review.rows[2]).toMatchObject({ plannedMinutes: 0, actualMinutes: 0, deltaMinutes: 0, include: false });
    expect(reviewStats(review)).toMatchObject({ plannedMinutes: 60, actualMinutes: 30, delayedMinutes: 0, lostMinutes: 30, includedRows: 2 });
  });

  it("preserves manual selections and notes when rebuilding a review", () => {
    const plan = fixture();
    const ended = terminatePlanAt(plan, new Date(2026, 8, 8, 23, 45, 0));
    const previous = buildDayReview(plan, ended, {
      planDate: "2026-09-08", timezone: "UTC", endedAt: "2026-09-08T23:45:00.000Z",
    });
    previous.rows[0].include = true;
    previous.rows[0].note = "Started late because of a call.";
    previous.summary = "A short day.";
    const next = buildDayReview(plan, ended, {
      planDate: previous.planDate, timezone: previous.timezone, endedAt: previous.endedAt,
    }, previous);

    expect(next.rows[0]).toMatchObject({ include: true, note: "Started late because of a call." });
    expect(next.summary).toBe("A short day.");
  });
});
