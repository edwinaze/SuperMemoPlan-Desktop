import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Store, type Actor } from "./db.js";
import type { SyncedPlan } from "../../src/domain/syncModel.js";

function fixture(t: TestContext, initialTime = Date.parse("2026-09-08T00:30:15Z")) {
  const directory = mkdtempSync(join(tmpdir(), "smp-sync-"));
  let now = initialTime;
  let store = new Store(directory, () => now);
  const user = store.createUser(`test-${randomUUID()}`, "$argon2id$isolated-fixture");
  const device = store.addDevice(user.id, "first-device");
  const actor: Actor = { sub: user.id, deviceId: device.id };
  t.after(() => {
    try { store.close(); } catch { /* A test may already have closed this handle before reopening. */ }
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith("smp-sync-")) throw new Error("UNSAFE_TEST_CLEANUP");
    rmSync(directory, { recursive: true });
  });
  return {
    get store() { return store; }, actor, user, directory,
    setTime(value: number) { now = value; },
    reopen() { store.close(); store = new Store(directory, () => now); },
  };
}

function lease(store: Store, actor: Actor, takeover = false) {
  return store.leaseCommand(actor, "acquire", { deviceId: actor.deviceId, leaseEpoch: 0,
    takeover, requestId: randomUUID() });
}

function plan(): SyncedPlan {
  return { id: randomUUID(), name: "isolated plan", hours: 2, archived: false, terminated: false,
    activities: [
      { id: randomUUID(), title: "first task", start: "08:00", lengthMinutes: 60, rigid: false },
      { id: randomUUID(), title: "second task", start: null, lengthMinutes: 60, rigid: false },
    ] };
}

test("incremental snapshots include the latest changed plans and current writer, with full fallback", t => {
  const f = fixture(t);
  const writer = lease(f.store, f.actor);
  const save = (document: SyncedPlan, baseVersion: number) => f.store.commit(f.actor, {
    plan: document, baseVersion, deviceId: f.actor.deviceId, leaseEpoch: writer.epoch, requestId: randomUUID(),
  });
  const first = plan();
  save(first, 0);
  save(plan(), 0);
  const initial = f.store.snapshot(f.user.id);
  assert.equal(initial.plans.length, 2);
  save({ ...first, name: "intermediate" }, 1);
  const latest = save({ ...first, name: "latest" }, 2);
  const delta = f.store.snapshot(f.user.id, initial.cursor);
  assert.deepEqual(delta.plans, [latest]);
  const second = f.store.addDevice(f.user.id, "second");
  const taken = lease(f.store, { sub: f.user.id, deviceId: second.id }, true);
  const handoff = f.store.snapshot(f.user.id, delta.cursor);
  assert.deepEqual(handoff.plans, []);
  assert.equal(handoff.lease?.epoch, taken.epoch);
  assert.equal(handoff.lease?.deviceId, second.id);
  assert.ok(handoff.cursor > delta.cursor);
  assert.equal(f.store.snapshot(f.user.id, handoff.cursor + 1).plans.length, 2);
  f.store.db.prepare("DELETE FROM changes WHERE cursor < ?").run(handoff.cursor);
  assert.equal(f.store.snapshot(f.user.id, initial.cursor).plans.length, 2);
  assert.equal(f.store.snapshot(f.user.id, 0).plans.length, 2);
  assert.equal(f.store.changes(f.user.id, 0).reset, true);
});

test("restoring the oldest of 30 revisions survives eviction, restart and retry", t => {
  const f = fixture(t);
  const writer = lease(f.store, f.actor);
  const document = plan();
  const auth = { deviceId: f.actor.deviceId, leaseEpoch: writer.epoch };
  for (let version = 1; version <= 31; version++) {
    f.store.commit(f.actor, { ...auth, plan: { ...document, name: `Day ${version}` },
      requestId: randomUUID(), baseVersion: version - 1 });
  }
  const history = () => f.store.history(f.user.id, document.id);
  const oldest = String(history()[29].id);
  const cursor = f.store.snapshot(f.user.id).cursor;
  const input = { ...auth, requestId: randomUUID(), baseVersion: 31 };
  const restored = f.store.restoreHistory(f.actor, document.id, oldest, input);
  assert.equal(restored.version, 32);
  assert.equal(restored.name, "Day 1");
  assert.deepEqual(f.store.snapshot(f.user.id, cursor).plans, [restored]);
  f.reopen();
  assert.equal(f.store.historyBody(f.user.id, document.id, oldest), undefined);
  assert.deepEqual(f.store.restoreHistory(f.actor, document.id, oldest, input), restored);
  assert.throws(() => f.store.restoreHistory(f.actor, document.id, oldest, {
    ...input, requestId: randomUUID(), baseVersion: 32,
  }), /NOT_FOUND/);
  assert.deepEqual(history().map(entry => entry.version), Array.from({ length: 30 }, (_, i) => 31 - i));
});

test("takeover increments the epoch and immediately rejects the former writer", t => {
  const f = fixture(t);
  const firstLease = lease(f.store, f.actor);
  const document = plan();
  f.store.commit(f.actor, { plan: document, baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: firstLease.epoch, requestId: randomUUID() });
  const secondDevice = f.store.addDevice(f.user.id, "second-device");
  const secondActor: Actor = { sub: f.user.id, deviceId: secondDevice.id };
  assert.throws(() => lease(f.store, secondActor), { message: "LEASE_HELD" });
  const secondLease = lease(f.store, secondActor, true);
  assert.ok(secondLease.epoch > firstLease.epoch);
  assert.throws(() => f.store.commit(f.actor, { plan: { ...document, name: "stale writer" }, baseVersion: 1,
    deviceId: f.actor.deviceId, leaseEpoch: firstLease.epoch, requestId: randomUUID() }), { message: "LEASE_EXPIRED" });
});

test("replaying an identical request returns its saved response without creating another version", t => {
  const f = fixture(t);
  const writer = lease(f.store, f.actor);
  const input = { plan: plan(), baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() };
  const first = f.store.commit(f.actor, input);
  const replay = f.store.commit(f.actor, input);
  assert.deepEqual(replay, first);
  assert.equal(f.store.plan(f.user.id, input.plan.id)?.version, 1);
  assert.equal(f.store.history(f.user.id, input.plan.id).length, 0);
  assert.throws(() => f.store.commit(f.actor, { ...input, plan: { ...input.plan, name: "changed" } }),
    { message: "REQUEST_ID_REUSED" });
});

test("execution survives a database reopen and advances across local midnight", t => {
  const f = fixture(t, Date.parse("2026-09-08T15:30:15Z")); // 23:30 in Asia/Shanghai
  const writer = lease(f.store, f.actor);
  const document = plan();
  const saved = f.store.commit(f.actor, { plan: document, baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  const started = f.store.start(f.actor, { planId: document.id, activityId: document.activities[0].id,
    planDate: "2026-09-08", timezone: "Asia/Shanghai", baseVersion: saved.version,
    executionVersion: 0, replaceSessionId: null, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  assert.equal(started.execution.currentActivityId, document.activities[0].id);
  f.setTime(Date.parse("2026-09-08T16:45:00Z")); // 00:45 on the following local day
  f.reopen();
  const restored = f.store.execution(f.user.id);
  assert.equal(restored.session?.id, started.execution.session?.id);
  assert.equal(restored.session?.status, "running");
  assert.equal(restored.currentActivityId, document.activities[1].id);
});

test("a stale base version is rejected without overwriting the confirmed document", t => {
  const f = fixture(t);
  const writer = lease(f.store, f.actor);
  const document = plan();
  f.store.commit(f.actor, { plan: document, baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  assert.throws(() => f.store.commit(f.actor, { plan: { ...document, name: "offline draft" }, baseVersion: 0,
    deviceId: f.actor.deviceId, leaseEpoch: writer.epoch, requestId: randomUUID() }), { message: "VERSION_CONFLICT" });
  assert.equal(f.store.plan(f.user.id, document.id)?.name, document.name);
});

test("starting another plan requires an explicit session replacement and ends the previous plan atomically", t => {
  const f = fixture(t);
  const writer = lease(f.store, f.actor);
  const first = plan();
  const second = plan();
  const firstSaved = f.store.commit(f.actor, { plan: first, baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  const secondSaved = f.store.commit(f.actor, { plan: second, baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  const running = f.store.start(f.actor, { planId: first.id, activityId: first.activities[0].id,
    planDate: "2026-09-08", timezone: "Asia/Shanghai", baseVersion: firstSaved.version,
    executionVersion: 0, replaceSessionId: null, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  const replacement = { planId: second.id, activityId: second.activities[0].id,
    planDate: "2026-09-08", timezone: "Asia/Shanghai", baseVersion: secondSaved.version,
    executionVersion: running.execution.session!.version, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() };
  assert.throws(() => f.store.start(f.actor, { ...replacement, replaceSessionId: null }),
    { message: "EXECUTION_ALREADY_RUNNING" });
  const before = f.store.cursor(f.user.id);
  const started = f.store.start(f.actor, { ...replacement, replaceSessionId: running.execution.session!.id,
    requestId: randomUUID() });
  assert.equal(started.execution.session?.planId, second.id);
  assert.equal(f.store.plan(f.user.id, first.id)?.terminated, true);
  const delta = f.store.snapshot(f.user.id, before);
  assert.deepEqual(new Set(delta.plans.map(item => item.id)), new Set([first.id, second.id]));
  assert.equal(delta.execution.session?.id, started.execution.session?.id);
});

test("end-day saves the review and terminates the session atomically and idempotently", t => {
  const f = fixture(t, Date.parse("2026-09-08T00:30:00Z"));
  const writer = lease(f.store, f.actor);
  const document = plan();
  const saved = f.store.commit(f.actor, { plan: document, baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  const started = f.store.start(f.actor, { planId: document.id, activityId: document.activities[0].id,
    planDate: "2026-09-08", timezone: "Asia/Shanghai", baseVersion: saved.version,
    executionVersion: 0, replaceSessionId: null, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  f.setTime(Date.parse("2026-09-08T00:30:30Z"));
  const endedAt = new Date(Date.parse("2026-09-08T00:30:30Z")).toISOString();
  const review = { planDate: "2026-09-08", timezone: "Asia/Shanghai", endedAt,
    sessionId: started.execution.session!.id, rows: document.activities.map((activity, index) => ({
      activityId: activity.id, title: activity.title, plannedMinutes: activity.lengthMinutes,
      actualMinutes: index === 0 ? 45 : 0, deltaMinutes: index === 0 ? -15 : -60,
      startSeconds: 8 * 3600 + 30 * 60, include: true, note: index === 0 ? "Stopped early" : "",
    })), summary: "Stopped for the day.", updatedAt: endedAt };
  const input = { baseVersion: started.plan.version, executionVersion: started.execution.session!.version,
    sessionId: started.execution.session!.id, endedAt, review, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() };
  const first = f.store.endDay(f.actor, input);
  const replay = f.store.endDay(f.actor, input);
  assert.deepEqual(replay, first);
  assert.equal(first.plan.terminated, true);
  assert.deepEqual(first.plan.dayReview, review);
  assert.equal(first.execution.session?.status, "terminated");
  assert.equal(f.store.plan(f.user.id, document.id)?.version, 3);
  assert.equal(f.store.history(f.user.id, document.id).length, 2);
  const beforeEnd = f.store.history(f.user.id, document.id)[0];
  assert.throws(() => f.store.restoreHistory(f.actor, document.id, String(beforeEnd.id), {
    baseVersion: 3, deviceId: f.actor.deviceId, leaseEpoch: writer.epoch, requestId: randomUUID(),
  }), { message: "PLAN_TERMINATED" });
  f.reopen();
  assert.equal(f.store.plan(f.user.id, document.id)?.dayReview?.summary, "Stopped for the day.");
  assert.equal(f.store.execution(f.user.id).session?.status, "terminated");
  const ended = f.store.plan(f.user.id, document.id)!;
  const { version: _version, updatedAt: _updatedAt, ...endedBody } = ended;
  assert.throws(() => f.store.commit(f.actor, { plan: { ...endedBody,
    name: "should remain frozen" }, baseVersion: 3, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() }), { message: "PLAN_TERMINATED" });
});

test("execution rejects an invalid IANA time zone without changing the plan", t => {
  const f = fixture(t);
  const writer = lease(f.store, f.actor);
  const document = plan();
  const saved = f.store.commit(f.actor, { plan: document, baseVersion: 0, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() });
  assert.throws(() => f.store.start(f.actor, { planId: document.id, activityId: document.activities[0].id,
    planDate: "2026-09-08", timezone: "Invalid/Timezone", baseVersion: saved.version,
    executionVersion: 0, replaceSessionId: null, deviceId: f.actor.deviceId,
    leaseEpoch: writer.epoch, requestId: randomUUID() }), { message: "INVALID_TIMEZONE" });
  assert.equal(f.store.plan(f.user.id, document.id)?.version, saved.version);
  assert.equal(f.store.execution(f.user.id).session, null);
});
