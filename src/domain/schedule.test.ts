import { describe, expect, it } from "vitest";
import { createSamplePlan } from "../data/samplePlan";
import type { PlanDocument } from "./types";
import { computeSchedule, findCurrentRowId } from "./schedule";
import { formatClock } from "./time";
import { terminatePlan } from "./operations";
import { parseSuperMemoPlan, serializeSuperMemoPlan } from "../legacy/supermemoPlan";

describe("Plan allocation", () => {
  it.each([false, true])("bounds early termination, including rigid=%s tasks", (rigid) => {
    const plan: PlanDocument = { id: "early", name: "Early", hours: 2, activities: [
      { id: "a", start: "08:00", title: "First", lengthMinutes: 60, rigid },
      { id: "b", start: "09:00", title: "Later", lengthMinutes: 60, rigid },
    ] };
    const ended = terminatePlan(plan, "08:30");
    for (const document of [ended, parseSuperMemoPlan(serializeSuperMemoPlan(ended))]) {
      const schedule = computeSchedule(document);
      expect(schedule.conflicts).toEqual([]);
      expect(schedule.rows[0].actLenSeconds).toBe(30 * 60);
      expect(schedule.rows[1].actLenSeconds).toBe(0);
      expect(schedule.rows.every((row) => row.startSeconds + row.actLenSeconds <= schedule.endSeconds)).toBe(true);
    }
  });

  it("reports fixed anchors beyond a shortened plan without allocating beyond its end", () => {
    const plan: PlanDocument = { id: "short", name: "Short", hours: 0.5, activities: [
      { id: "a", start: "08:00", title: "First", lengthMinutes: 60, rigid: false },
      { id: "b", start: "09:00", title: "Later", lengthMinutes: 60, rigid: false },
    ] };
    const schedule = computeSchedule(plan);
    expect(schedule.conflicts).toContain("Row 2: fixed start 09:00 is after the plan end.");
    expect(schedule.rows.reduce((sum, row) => sum + row.actLenSeconds, 0)).toBe(30 * 60);
  });

  it("matches the SuperMemo fixed-anchor fixture", () => {
    const schedule = computeSchedule(createSamplePlan());
    const byTitle = new Map(schedule.rows.map((row) => [row.title, row]));

    expect(schedule.startSeconds).toBe(7 * 3600);
    expect(schedule.endSeconds).toBe(24 * 3600);
    expect(schedule.conflicts).toEqual([]);

    expect(byTitle.get("Breakfast and news")).toMatchObject({
      marginMinutes: 2,
      percent: 94,
    });
    expect(Math.round(byTitle.get("Breakfast and news")!.actLenSeconds / 60)).toBe(21);
    expect(Math.round(byTitle.get("Incremental reading")!.actLenSeconds / 60)).toBe(85);
    expect(Math.round(byTitle.get("Incremental reading")!.optLenSeconds / 60)).toBe(87);

    const rigid = byTitle.get("Sport: warm up")!;
    expect(rigid.actLenSeconds).toBe(27 * 60);
    expect(rigid.optLenSeconds).toBe(27 * 60);
    expect(rigid.percent).toBe(100);

    const family = byTitle.get("Family")!;
    expect(formatClock(family.startSeconds)).toBe("16:00");
    expect(formatClock(family.optStartSeconds)).toBe("16:13");
    expect(Math.round(family.actLenSeconds / 60)).toBe(115);
    expect(Math.round(family.optLenSeconds / 60)).toBe(112);
    expect(family.percent).toBe(99);

    expect(schedule.rows.at(-1)).toMatchObject({
      title: "sleep",
      fixed: true,
      startSeconds: 24 * 3600,
      actLenSeconds: 0,
    });
  });

  it("normalizes fixed starts across midnight", () => {
    const plan: PlanDocument = {
      id: "overnight",
      name: "Overnight",
      hours: 3,
      activities: [
        { id: "a", lengthMinutes: 60, start: "23:00", title: "Late work", rigid: false },
        { id: "b", lengthMinutes: 60, start: null, title: "Reading", rigid: false },
        { id: "c", lengthMinutes: 0, start: "02:00", title: "Sleep", rigid: false },
      ],
    };

    const schedule = computeSchedule(plan);

    expect(schedule.endSeconds).toBe(26 * 3600);
    expect(schedule.rows.map((row) => formatClock(row.startSeconds))).toEqual(["23:00", "00:30", "02:00"]);
  });

  it("reports an overfull rigid segment", () => {
    const plan: PlanDocument = {
      id: "conflict",
      name: "Conflict",
      hours: 1,
      activities: [
        { id: "a", lengthMinutes: 90, start: "08:00", title: "Rigid", rigid: true },
      ],
    };

    const schedule = computeSchedule(plan);

    expect(schedule.conflicts[0]).toContain("Rigid activities require 90 minutes");
    expect(schedule.rows[0].actLenSeconds).toBe(90 * 60);
  });

  it("finds the activity containing the current clock time", () => {
    const schedule = computeSchedule(createSamplePlan());
    const youtube = schedule.rows.find((row) => row.title === "YouTube: evening lectures")!;
    const family = schedule.rows.find((row) => row.title === "Family")!;

    expect(findCurrentRowId(schedule, 22 * 3600 + 30 * 60)).toBe(youtube.id);
    expect(findCurrentRowId(schedule, 16 * 3600)).toBe(family.id);
    expect(findCurrentRowId(schedule, 2 * 3600)).toBeNull();
  });
});
