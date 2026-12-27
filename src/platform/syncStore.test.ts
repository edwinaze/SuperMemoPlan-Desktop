import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanDocument } from "../domain/types";
import { acknowledgePlanEdit, dismissPlanConflict, pendingPlanEdits, planConflicts, preparePlanEdit,
  preservePlanConflict, queuePlanEdit, sendQueuedEdit } from "./syncStore";
import { SyncClient } from "./sync";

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
  it("leaves a newer edit in the queue when a stale upload reports a conflict", async () => {
    const queued = await queuePlanEdit("server-a", plan("current"));
    await preservePlanConflict("server-a", "plan-1", undefined, queued.baseVersion);
    expect(await pendingPlanEdits("server-a")).toEqual([queued]);
    expect(await planConflicts("server-a")).toEqual([]);
  });

  it("isolates conflicts and keeps the latest draft once even if the upload and pull both detect it", async () => {
    await queuePlanEdit("server-a", plan("old"));
    await queuePlanEdit("server-b", plan("different"));
    await preservePlanConflict("server-a", "plan-1", plan("latest"));
    await preservePlanConflict("server-a", "plan-1", plan("latest"));
    await preservePlanConflict("server-b", "plan-1");
    expect(await pendingPlanEdits("server-a")).toEqual([]);
    const conflicts = await planConflicts("server-a");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].plan.activities[0].title).toBe("latest");
    await dismissPlanConflict(conflicts[0]);
    expect(await planConflicts("server-a")).toEqual([]);
    expect((await planConflicts("server-b"))[0].plan.activities[0].title).toBe("different");
  });

  it("replays the original request before retrying a rejected old lease with the new epoch", async () => {
    const client = new SyncClient("http://localhost:8787");
    client.accountId = "account";
    client.device = { id: "desktop", name: "Desktop" };
    client.lease = { deviceId: "desktop", epoch: 8, expiresAt: Date.now() + 60_000 };
    const queued = await queuePlanEdit(client.scope, { ...plan(), syncScope: client.scope });
    const original = await preparePlanEdit(client.scope, queued.planId, "desktop", 7);
    const saved = { ...queued.plan, version: 4, updatedAt: new Date().toISOString() };
    const send = vi.spyOn(client, "sendCommit").mockResolvedValueOnce(saved)
      .mockRejectedValueOnce(new Error("LEASE_EXPIRED")).mockResolvedValueOnce(saved);
    const replay = await sendQueuedEdit(client, original!);
    expect(replay.request).toEqual(original);
    expect(send).toHaveBeenCalledTimes(1);
    const retry = await sendQueuedEdit(client, original!);
    expect(send.mock.calls[1][0]).toEqual(original);
    expect(retry.request.leaseEpoch).toBe(8);
    expect(retry.request.requestId).not.toBe(original!.requestId);
    await acknowledgePlanEdit(client.scope, retry.request.requestId, retry.saved);
    expect(await pendingPlanEdits(client.scope)).toEqual([]);
  });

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
