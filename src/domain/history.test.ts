import { describe, expect, it } from "vitest";
import { emptyHistory, recordEdit, stepHistory } from "./history";
import type { PlanDocument } from "./types";

const plan: PlanDocument = { id: "a", name: "Day", hours: 2, activities: [], sourcePath: "a.txt", sourceRevision: "first" };
describe("per-plan editing history", () => {
  it("groups a field editing session and bounds the undo stack", () => {
    let history = recordEdit(emptyHistory, plan, "field-1");
    history = recordEdit(history, { ...plan, name: "Changed" }, "field-1");
    expect(history.past).toEqual([plan]);
    for (let i = 0; i < 110; i++) history = recordEdit(history, plan);
    expect(history.past).toHaveLength(100);
  });
  it("preserves current file identity through undo and redo", () => {
    const current = { ...plan, name: "Changed", sourcePath: "b.txt", sourceRevision: "second",
      syncVersion: 7, syncScope: "server/account", syncConfirmed: "confirmed" };
    const undone = stepHistory(recordEdit(emptyHistory, plan), current, false)!;
    expect(undone.plan).toMatchObject({ name: "Day", sourcePath: "b.txt", sourceRevision: "second",
      syncVersion: 7, syncScope: "server/account", syncConfirmed: "confirmed" });
    expect(stepHistory(undone.history, undone.plan, true)?.plan).toEqual(current);
  });
  it("clears redo after a new edit", () => {
    const undone = stepHistory(recordEdit(emptyHistory, plan), { ...plan, name: "Changed" }, false)!;
    expect(recordEdit(undone.history, undone.plan).future).toEqual([]);
  });
});
