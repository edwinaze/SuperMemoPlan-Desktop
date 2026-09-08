import { beforeEach, describe, expect, it } from "vitest";
import { loadWorkspace, planFingerprint, saveWorkspace, type Workspace } from "./workspace";
import { parseSuperMemoPlan } from "../legacy/supermemoPlan";

const KEY = "supermemo-plan-workspace-v1";
beforeEach(() => localStorage.clear());

function fixture(): Workspace {
  const plan = parseSuperMemoPlan("[Length]\nHours=2\n[Schedule]\nActivity1=60 08:00 Task");
  plan.sourcePath = "D:/plans/day.txt";
  return { plans: [plan], activeId: plan.id, saved: { [plan.id]: planFingerprint(plan) } };
}

describe("workspace recovery", () => {
  it("recovers the last valid snapshot if the newest cache is damaged", () => {
    const original = fixture();
    saveWorkspace(original);
    const edited = structuredClone(original);
    edited.plans[0].activities[0].title = "Edited";
    saveWorkspace(edited);
    localStorage.setItem(KEY, "broken json");
    expect(loadWorkspace().workspace).toEqual(original);
    expect(loadWorkspace().error).toContain("backup");
  });

  it("does not render invalid clock data from a damaged cache", () => {
    const workspace = fixture();
    workspace.plans[0].activities[0].start = "25:00";
    localStorage.setItem(KEY, JSON.stringify(workspace));
    expect(loadWorkspace().workspace).toBeUndefined();
    expect(loadWorkspace().error).toBeTruthy();
  });

  it("keeps unreadable data when starting a replacement workspace", () => {
    localStorage.setItem(KEY, "broken json");
    const workspace = fixture();
    saveWorkspace(workspace);
    expect(localStorage.getItem(`${KEY}-unreadable`)).toBe("broken json");
    expect(loadWorkspace().workspace).toEqual(workspace);
  });

  it("recovers a valid day review and includes it in the sync fingerprint", () => {
    const workspace = fixture();
    workspace.plans[0].terminated = true;
    workspace.plans[0].dayReview = {
      planDate: "2026-09-08", timezone: "UTC", endedAt: "2026-09-08T09:00:00.000Z",
      rows: [{ activityId: workspace.plans[0].activities[0].id, title: "Task", plannedMinutes: 60,
        actualMinutes: 45, deltaMinutes: -15, startSeconds: 28800, include: true, note: "Shortened" }],
      summary: "Done", updatedAt: "2026-09-08T09:01:00.000Z",
    };
    saveWorkspace(workspace);
    const loaded = loadWorkspace().workspace!;
    expect(loaded.plans[0].dayReview?.summary).toBe("Done");
    expect(planFingerprint(loaded.plans[0])).toContain("Shortened");
  });
});
