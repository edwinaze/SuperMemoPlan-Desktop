import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { PlanDocument } from "../domain/types";
import { acknowledgePlanEdit, pendingPlanEdits, preparePlanEdit, queuePlanEdit } from "./syncStore";

const database = "supermemo-plan-sync-v1";
const plan = (title = "Study"): PlanDocument => ({ id: "plan-1", name: "Day", hours: 1,
  syncVersion: 3, syncScope: "server-a", activities: [
    { id: "activity-1", title, start: "08:00", lengthMinutes: 60, rigid: false },
  ] });

beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(database);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

describe("durable sync queue", () => {
  it("isolates pending work by server/account scope", async () => {
    await queuePlanEdit("server-a", plan());
    await queuePlanEdit("server-b", { ...plan(), syncScope: "server-b" });
    expect(await pendingPlanEdits("server-a")).toHaveLength(1);
    expect(await pendingPlanEdits("server-b")).toHaveLength(1);
  });

  it("keeps an in-flight request stable and rebases a later coalesced edit after acknowledgement", async () => {
    const first = await queuePlanEdit("server-a", plan("First edit"));
    const sent = await preparePlanEdit("server-a", first.planId, "device-1", 7);
    expect(sent).toMatchObject({ requestId: first.requestId, baseVersion: 3, deviceId: "device-1", leaseEpoch: 7 });

    const later = await queuePlanEdit("server-a", plan("Later edit"));
    expect(later.requestId).not.toBe(first.requestId);
    await acknowledgePlanEdit("server-a", first.requestId, {
      ...first.plan, version: 4, updatedAt: "2026-09-08T00:00:00.000Z",
    });

    const pending = await pendingPlanEdits("server-a");
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ baseVersion: 4, deviceId: undefined, leaseEpoch: undefined });
    expect(pending[0].plan.activities[0].title).toBe("Later edit");
    const preparedOnNewDevice = await preparePlanEdit("server-a", first.planId, "device-2", 9);
    expect(preparedOnNewDevice).toMatchObject({ deviceId: "device-2", leaseEpoch: 9, baseVersion: 4 });
    expect(preparedOnNewDevice?.requestId).toBe(pending[0].requestId);
    const reassigned = await preparePlanEdit("server-a", first.planId, "device-3", 11);
    expect(reassigned).toMatchObject({ deviceId: "device-3", leaseEpoch: 11, baseVersion: 4 });
    expect(reassigned?.requestId).not.toBe(preparedOnNewDevice?.requestId);
  });
});
