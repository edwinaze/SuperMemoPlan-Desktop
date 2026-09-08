import { beforeEach, describe, expect, it, vi } from "vitest";
import { SyncClient } from "./sync";
import type { PlanDocument } from "../domain/types";

const plan: PlanDocument = { id: "p1", name: "Day", hours: 2, sourcePath: "D:/private/day.txt", sourceRevision: "private", syncVersion: 3, activities: [{ id: "a1", title: "Study", start: "08:00", lengthMinutes: 60, rigid: false }] };
beforeEach(() => { vi.restoreAllMocks(); vi.stubGlobal("fetch", vi.fn()); });

function response(body: unknown, ok = true) { return { ok, status: ok ? 200 : 409, json: async () => body }; }

describe("sync client contract", () => {
  it("keeps local file identity out of published payloads", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ accessToken: "token", device: { id: "d", name: "Desktop" } }) as Response)
      .mockResolvedValueOnce(response({ deviceId: "d", epoch: 1, expiresAt: Date.now() + 60000 }) as Response)
      .mockResolvedValueOnce(response({ id: "p1", name: "Day", version: 4, updatedAt: new Date().toISOString(), activities: plan.activities, hours: 2 }) as Response);
    const client = new SyncClient("http://localhost:8787/");
    await client.login("me", "secret", "Desktop"); await client.acquire(); await client.commit(plan);
    const commitBody = JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body));
    expect(commitBody.plan).not.toHaveProperty("sourcePath");
    expect(commitBody.plan).not.toHaveProperty("sourceRevision");
    expect(commitBody.baseVersion).toBe(3);
    expect(vi.mocked(fetch).mock.calls[2][0]).toContain("/v1/plans/p1/commit");
  });
  it("does not retain the password or token in local storage", async () => {
    vi.mocked(fetch).mockResolvedValue(response({ accessToken: "secret-token", device: { id: "d", name: "Desktop" } }) as Response);
    const client = new SyncClient("http://localhost:8787"); await client.login("me", "secret-password", "Desktop");
    expect(client.token).toBe("secret-token"); expect(localStorage.length).toBe(0);
  });
  it("passes takeover only when explicitly requested", async () => {
    vi.mocked(fetch).mockResolvedValue(response({ deviceId: "d", epoch: 2, expiresAt: 1 }) as Response);
    const client = new SyncClient("http://localhost:8787"); client.token = "t"; client.device = { id: "d", name: "Desktop" };
    await client.acquire(true);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("http://localhost:8787/v1/lease/acquire");
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toMatchObject({ deviceId: "d", takeover: true });
  });
  it("reports server conflicts without pretending a commit succeeded", async () => {
    vi.mocked(fetch).mockResolvedValue(response({ error: "VERSION_CONFLICT" }, false) as Response);
    const client = new SyncClient("http://localhost:8787"); client.token = "t"; client.lease = { deviceId: "d", epoch: 1, expiresAt: Date.now() + 5000 };
    await expect(client.commit(plan)).rejects.toMatchObject({ message: "VERSION_CONFLICT", status: 409 });
  });
  it("retries a lost execution response with the identical request id", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("connection closed"))
      .mockResolvedValueOnce(response({ plan: { ...plan, version: 4 }, execution: { session: null } }) as Response);
    const client = new SyncClient("http://localhost:8787");
    client.token = "t"; client.device = { id: "d", name: "Desktop" };
    client.lease = { deviceId: "d", epoch: 5, expiresAt: Date.now() + 60_000 };
    await client.start({ planId: "p1", activityId: "a1", baseVersion: 3, executionVersion: 0,
      planDate: "2026-09-08", timezone: "Asia/Shanghai", replaceSessionId: null });
    const first = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    const retry = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    expect(retry).toEqual(first);
    expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("retries a lost end-day response with the identical request id", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("connection closed"))
      .mockResolvedValueOnce(response({ plan: { ...plan, version: 4, terminated: true }, execution: { session: null } }) as Response);
    const client = new SyncClient("http://localhost:8787");
    client.token = "t"; client.device = { id: "d", name: "Desktop" };
    client.lease = { deviceId: "d", epoch: 5, expiresAt: Date.now() + 60_000 };
    await client.endDay({ sessionId: "session", executionVersion: 1, baseVersion: 3,
      endedAt: "2026-09-08T01:15:00.000Z", review: { planDate: "2026-09-08", timezone: "UTC",
        endedAt: "2026-09-08T01:15:00.000Z", rows: [], summary: "Done", updatedAt: "2026-09-08T01:15:01.000Z" } });
    const first = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    const retry = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    expect(retry).toEqual(first);
    expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
