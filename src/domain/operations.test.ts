import { describe, expect, it } from "vitest";
import { computeSchedule } from "./schedule";
import type { PlanDocument } from "./types";
import {
  addActivity,
  addActivityAfter,
  beginActivity,
  createDailyCopy,
  deleteActivity,
  mergeActivity,
  moveActivity,
  splitActivity,
  terminatePlan,
  updateActivity,
} from "./operations";

function fixture(): PlanDocument {
  return {
    id: "plan",
    name: "Plan",
    hours: 2,
    activities: [
      { id: "a", lengthMinutes: 40, start: "08:00", title: "Alpha", rigid: false },
      { id: "b", lengthMinutes: 20, start: null, title: "Beta", rigid: true },
      { id: "c", lengthMinutes: 60, start: null, title: "Gamma", rigid: false },
    ],
  };
}

describe("plan operations", () => {
  it("gives archive copies their own file identity", () => {
    const source = { ...fixture(), sourcePath: "D:/plans/original.txt", sourceName: "original.txt",
      syncVersion: 4, syncScope: "server/account", syncConfirmed: "confirmed" };
    const copy = createDailyCopy(source, "New day");
    expect(copy.sourcePath).toBeUndefined();
    expect(copy.sourceName).toBe("New day.txt");
    expect(copy.id).not.toBe(source.id);
    expect(copy.syncVersion).toBeUndefined();
    expect(copy.syncScope).toBeUndefined();
    expect(copy.syncConfirmed).toBeUndefined();
    expect(source.sourcePath).toBe("D:/plans/original.txt");
  });

  it("adds, updates, moves, and deletes without mutating the source", () => {
    const source = fixture();
    const added = addActivity(source, "b");
    const newId = added.activities[1].id;
    const updated = updateActivity(added, newId, { title: "Inserted", lengthMinutes: 15 });
    const moved = moveActivity(updated, newId, "a");
    const deleted = deleteActivity(moved, "b");

    expect(source.activities.map((row) => row.id)).toEqual(["a", "b", "c"]);
    expect(deleted.activities.map((row) => row.title)).toEqual(["Inserted", "Alpha", "Gamma"]);
  });

  it("adds a keyboard-created activity after the current row", () => {
    const added = addActivityAfter(fixture(), "b", "new-row");

    expect(added.activities.map((row) => row.id)).toEqual(["a", "b", "new-row", "c"]);
    expect(added.activities[2]).toMatchObject({ title: "New activity", lengthMinutes: 0, start: null });
  });

  it("splits and merges adjacent activities", () => {
    const split = splitActivity(fixture(), "a", 15);

    expect(split.activities.slice(0, 2).map((row) => row.lengthMinutes)).toEqual([15, 25]);
    expect(split.activities[1].start).toBeNull();

    const merged = mergeActivity(split, "a");
    expect(merged.activities[0]).toMatchObject({ lengthMinutes: 40, title: "Alpha" });
  });

  it("begins and terminates an overnight plan", () => {
    const begun = beginActivity(fixture(), "b", "08:45");
    const terminated = terminatePlan(begun, "10:30");

    expect(begun.activities[1].start).toBe("08:45");
    expect(terminated.hours).toBe(2.5);
    expect(terminated.terminated).toBe(true);
    expect(computeSchedule(terminated).endSeconds).toBe(10.5 * 3600);
  });
});
