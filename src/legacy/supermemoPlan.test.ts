import { describe, expect, it } from "vitest";
import { exportScheduleMarkdown, parseSuperMemoPlan, serializeSuperMemoPlan } from "./supermemoPlan";
import { computeSchedule } from "../domain/schedule";
import { createDailyCopy, updateActivity } from "../domain/operations";
import type { DayReview } from "../domain/types";

const SOH = "\u0001";

describe("SuperMemo Plan legacy format", () => {
  it("keeps R and baseline data together across repeated saves", () => {
    const source = parseSuperMemoPlan(`[Length]\nHours=2\n[Schedule]\nActivity1=60 08:00 Rigid${SOH}R,`);
    const copy = createDailyCopy(source, "Next day");
    const saved = serializeSuperMemoPlan(copy);
    expect(saved).toContain(`${SOH}R,`);
    const reloaded = parseSuperMemoPlan(saved);
    expect(reloaded.activities[0]).toMatchObject({ rigid: true, baseline: { lengthMinutes: 60, start: "08:00", title: "Rigid" } });
    expect(reloaded.importErrors).toEqual([]);
    expect(serializeSuperMemoPlan(reloaded)).toBe(saved);
    const unfixed = updateActivity(reloaded, reloaded.activities[0].id, { rigid: false });
    const withoutR = parseSuperMemoPlan(serializeSuperMemoPlan(unfixed));
    expect(withoutR.activities[0].rigid).toBe(false);
    expect(withoutR.activities[0].baseline?.title).toBe("Rigid");
  });

  it.each(["25:00", "08:99", "24:00"])("rejects invalid time %s with its line number", (clock) => {
    const plan = parseSuperMemoPlan(`[Length]\nHours=2\n[Schedule]\nActivity1=60 ${clock} Invalid`);
    expect(plan.activities).toEqual([]);
    expect(plan.importErrors?.[0]).toContain("Line 4");
    expect(() => computeSchedule(plan)).not.toThrow();
  });

  it("persists termination and archive state", () => {
    const plan = parseSuperMemoPlan("[Length]\nHours=2\n[Schedule]\nActivity1=60 08:00 Task");
    const reloaded = parseSuperMemoPlan(serializeSuperMemoPlan({ ...plan, terminated: true, archived: true }));
    expect(reloaded).toMatchObject({ terminated: true, archived: true });
  });

  it("round-trips day review metadata including special characters", () => {
    const plan = parseSuperMemoPlan("[Length]\nHours=1\n[Schedule]\nActivity1=30 08:00 Task");
    const review: DayReview = {
      planDate: "2026-09-08", timezone: "Asia/Shanghai", endedAt: "2026-09-08T10:00:00.000Z",
      rows: [{ activityId: plan.activities[0].id, title: "Task <one> & |", plannedMinutes: 30, actualMinutes: 20,
        deltaMinutes: -10, startSeconds: 28800, include: true, note: "Reason: <busy> & |" }],
      summary: "总结 <and> & pipes |", updatedAt: "2026-09-08T10:00:01.000Z",
    };
    const reloaded = parseSuperMemoPlan(serializeSuperMemoPlan({ ...plan, terminated: true, dayReview: review }));
    expect(reloaded.dayReview).toEqual(review);
    expect(serializeSuperMemoPlan(reloaded)).toContain("DayReview=");
  });

  it("parses and serializes a canonical schedule", () => {
    const source = [
      "[Length]",
      "Hours=14.5",
      "[Schedule]",
      "Activity1=60 08:30 Morning review",
      "Activity2=40 - Floating task",
      `Activity3=25 - Rigid task${SOH}R,`,
      "",
    ].join("\r\n");

    const plan = parseSuperMemoPlan(source, "day.txt");

    expect(plan.name).toBe("day");
    expect(plan.hours).toBe(14.5);
    expect(plan.activities).toHaveLength(3);
    expect(plan.activities[1].start).toBeNull();
    expect(plan.activities[2].rigid).toBe(true);
    expect(serializeSuperMemoPlan(plan)).toBe(source);
  });

  it("preserves baseline and unknown SOH payloads", () => {
    const source = [
      "[Length]",
      "Hours=8.125",
      "[Schedule]",
      `Activity1=35 09:00 Current title${SOH}40 08:30 Original title`,
      `Activity2=20 - Unknown payload${SOH}future-data`,
      "",
    ].join("\r\n");

    const plan = parseSuperMemoPlan(source, "payload.txt");

    expect(plan.activities[0].baseline).toMatchObject({
      lengthMinutes: 40,
      start: "08:30",
      title: "Original title",
    });
    expect(plan.activities[1].rawLegacyPayload).toBe("future-data");
    expect(plan.diagnostics).toContain("Line 5: unknown SOH payload preserved.");
    expect(serializeSuperMemoPlan(plan)).toBe(source);
  });

  it("reports malformed rows without inventing activities", () => {
    const plan = parseSuperMemoPlan("[Length]\nHours=nope\n[Schedule]\nActivity1=broken\nOther=x\n");

    expect(plan.hours).toBe(0);
    expect(plan.activities).toEqual([]);
    expect(plan.diagnostics).toHaveLength(3);
  });

  it("exports the compact Markdown columns and escapes task names", () => {
    const plan = parseSuperMemoPlan([
      "[Length]",
      "Hours=2",
      "[Schedule]",
      "Activity1=60 08:30 Read | review",
      "Activity2=60 - Write notes",
      "",
    ].join("\r\n"));

    const markdown = exportScheduleMarkdown(computeSchedule(plan).rows);

    expect(markdown).toContain("| 任务 | 开始时间 | Length | ActLength | ActShift | Total |");
    expect(markdown).toContain("| Read \\| review | 08:30 | 60 |");
    expect(markdown).not.toContain("OptStart");
    expect(markdown).not.toContain("Delay");
  });
});
