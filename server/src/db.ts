import { DatabaseSync, backup } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { beginExecution, executionView, terminateExecution } from "../../src/domain/execution.js";
import { commitSchema, endDaySchema, executionSchema, terminateSchema, leaseRequestSchema, sharedPlan, writeSchema, type ServerPlan, type SyncedPlan, type ExecutionSession, type WriterLease } from "../../src/domain/syncModel.js";
import type { z } from "zod";

export type Actor = { sub: string; deviceId: string };
export class Store {
  readonly db: DatabaseSync;
  constructor(readonly dataDir: string, readonly clock = Date.now) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, "sync.sqlite"));
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    const version = Number(this.db.prepare("PRAGMA user_version").get()!.user_version);
    if (version > 2) throw new Error("DATABASE_NEWER_THAN_SERVER");
    this.tx(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,name TEXT NOT NULL,token_hash TEXT,revoked INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,version INTEGER NOT NULL,updated_at TEXT NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS history(id TEXT PRIMARY KEY,plan_id TEXT NOT NULL,version INTEGER NOT NULL,saved_at TEXT NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS changes(cursor INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,plan_id TEXT,kind TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS requests(request_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,response TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS execution(user_id TEXT PRIMARY KEY,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lease(user_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,epoch INTEGER NOT NULL,expires_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS refresh_tokens(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,device_id TEXT NOT NULL,expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS changes_user ON changes(user_id,cursor);
        CREATE INDEX IF NOT EXISTS history_plan ON history(plan_id,version);
      `);
      if (version < 2) this.db.exec("ALTER TABLE requests ADD COLUMN fingerprint TEXT; ALTER TABLE requests ADD COLUMN device_id TEXT; PRAGMA user_version=2;");
    });
  }
  tx<T>(fn: () => T): T { this.db.exec("BEGIN IMMEDIATE"); try { const result = fn(); this.db.exec("COMMIT"); return result; } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
  close() { this.db.close(); }
  async backup(path: string) { if (resolve(path) === resolve(this.dataDir, "sync.sqlite")) throw new Error("INVALID_BACKUP_PATH"); await backup(this.db, path); }
  user(username: string) { return this.db.prepare("SELECT * FROM users WHERE username=?").get(username) as { id: string; username: string; password_hash: string } | undefined; }
  createUser(username: string, hash: string) { return this.tx(() => { if (this.db.prepare("SELECT id FROM users LIMIT 1").get()) throw new Error("SINGLE_ACCOUNT_ONLY"); const id = randomUUID(); this.db.prepare("INSERT INTO users VALUES(?,?,?)").run(id, username, hash); return { id, username }; }); }
  device(userId: string, id: string) { return this.db.prepare("SELECT id,name FROM devices WHERE user_id=? AND id=? AND revoked=0").get(userId, id) as { id: string; name: string } | undefined; }
  devices(userId: string) { return this.db.prepare("SELECT id,name,created_at AS createdAt FROM devices WHERE user_id=? AND revoked=0").all(userId); }
  private invalidateSessions(userId: string) {
    this.db.prepare("UPDATE devices SET revoked=1 WHERE user_id=?").run(userId);
    this.db.prepare("UPDATE refresh_tokens SET revoked=1 WHERE user_id=?").run(userId);
    this.db.prepare("UPDATE lease SET expires_at=0,epoch=epoch+1 WHERE user_id=?").run(userId);
    this.change(userId, "auth.sessions_revoked");
  }
  revokeAllSessions(username: string) {
    return this.tx(() => {
      const user = this.user(username); if (!user) throw new Error("ACCOUNT_NOT_FOUND");
      this.invalidateSessions(user.id);
    });
  }
  resetPassword(username: string, passwordHash: string) {
    if (!passwordHash.startsWith("$argon2id$")) throw new Error("ARGON2ID_HASH_REQUIRED");
    return this.tx(() => {
      const user = this.user(username); if (!user) throw new Error("ACCOUNT_NOT_FOUND");
      this.db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(passwordHash, user.id);
      this.invalidateSessions(user.id);
    });
  }
  addDevice(userId: string, name: string) { const id = randomUUID(); this.db.prepare("INSERT INTO devices(id,user_id,name,created_at) VALUES(?,?,?,?)").run(id, userId, name, new Date(this.clock()).toISOString()); return { id, name }; }
  revokeDevice(userId: string, id: string) { this.tx(() => { this.db.prepare("UPDATE devices SET revoked=1 WHERE user_id=? AND id=?").run(userId, id); this.db.prepare("UPDATE refresh_tokens SET revoked=1 WHERE user_id=? AND device_id=?").run(userId, id); this.db.prepare("UPDATE lease SET expires_at=0,epoch=epoch+1 WHERE user_id=? AND device_id=?").run(userId, id); this.change(userId, "device.revoked"); }); }
  refreshToken(userId: string, deviceId: string, token: string) { this.db.prepare("INSERT INTO refresh_tokens(hash,user_id,device_id,expires_at) VALUES(?,?,?,?)").run(Store.hash(token), userId, deviceId, this.clock() + 30 * 86400_000); }
  rotateRefresh(token: string, next: string) { return this.tx(() => { const row = this.db.prepare("SELECT user_id AS userId,device_id AS deviceId FROM refresh_tokens WHERE hash=? AND revoked=0 AND expires_at>?").get(Store.hash(token), this.clock()) as { userId: string; deviceId: string } | undefined;
    if (!row || !this.device(row.userId, row.deviceId)) throw new Error("UNAUTHORIZED");
    this.db.prepare("UPDATE refresh_tokens SET revoked=1 WHERE hash=?").run(Store.hash(token)); this.refreshToken(row.userId, row.deviceId, next); return row; }); }
  plan(userId: string, id: string): ServerPlan | undefined { const row = this.db.prepare("SELECT body,version,updated_at FROM plans WHERE user_id=? AND id=?").get(userId, id); return row ? { ...JSON.parse(String(row.body)), version: Number(row.version), updatedAt: String(row.updated_at) } : undefined; }
  plans(userId: string, after?: number): ServerPlan[] {
    const rows = after === undefined
      ? this.db.prepare("SELECT body,version,updated_at FROM plans WHERE user_id=? ORDER BY updated_at DESC").all(userId)
      : this.db.prepare(`
          SELECT body,version,updated_at FROM plans WHERE user_id=? AND id IN (
            SELECT plan_id FROM changes WHERE user_id=? AND cursor>? AND kind='plan.updated'
          ) ORDER BY updated_at DESC
        `).all(userId, userId, after);
    return rows.map(row => ({ ...JSON.parse(String(row.body)), version: Number(row.version), updatedAt: String(row.updated_at) }));
  }
  history(userId: string, id: string) { return this.db.prepare("SELECT h.id,h.version,h.saved_at AS savedAt FROM history h JOIN plans p ON p.id=h.plan_id WHERE p.user_id=? AND p.id=? ORDER BY h.version DESC LIMIT 30").all(userId, id); }
  historyBody(userId: string, id: string, version: string) { const row = this.db.prepare("SELECT h.body,h.version,h.saved_at FROM history h JOIN plans p ON p.id=h.plan_id WHERE p.user_id=? AND p.id=? AND h.id=?").get(userId, id, version); return row ? { ...JSON.parse(String(row.body)), version: Number(row.version), updatedAt: String(row.saved_at) } : undefined; }
  lease(userId: string): WriterLease | null { return this.db.prepare("SELECT l.device_id AS deviceId,l.epoch,l.expires_at AS expiresAt,d.name AS deviceName FROM lease l LEFT JOIN devices d ON d.id=l.device_id WHERE l.user_id=?").get(userId) as WriterLease | undefined ?? null; }
  assertLease(actor: Actor, epoch: number) { const lease = this.lease(actor.sub); if (!this.device(actor.sub, actor.deviceId)) throw new Error("UNAUTHORIZED"); if (!lease || lease.deviceId !== actor.deviceId || lease.epoch !== epoch || lease.expiresAt <= this.clock()) throw new Error("LEASE_EXPIRED"); }
  private write<T>(actor: Actor, operation: string, body: { requestId: string; deviceId: string }, fn: () => T): T { return this.tx(() => {
    if (actor.deviceId !== body.deviceId || !this.device(actor.sub, actor.deviceId)) throw new Error("UNAUTHORIZED");
    const fingerprint = Store.hash(JSON.stringify([operation, body])); const prior = this.db.prepare("SELECT * FROM requests WHERE request_id=?").get(body.requestId);
    if (prior) { if (prior.user_id !== actor.sub || prior.device_id !== actor.deviceId || prior.fingerprint !== fingerprint) throw new Error("REQUEST_ID_REUSED"); return JSON.parse(String(prior.response)) as T; }
    const response = fn(); this.db.prepare("INSERT INTO requests(request_id,user_id,response,fingerprint,device_id) VALUES(?,?,?,?,?)").run(body.requestId, actor.sub, JSON.stringify(response), fingerprint, actor.deviceId); return response;
  }); }
  leaseCommand(actor: Actor, action: "acquire" | "renew" | "release", body: z.infer<typeof leaseRequestSchema>) { return this.write(actor, `lease.${action}`, body, () => {
    const previous = this.lease(actor.sub); const now = this.clock();
    if (action !== "acquire") this.assertLease(actor, body.leaseEpoch);
    if (action === "acquire" && previous && previous.expiresAt > now && previous.deviceId !== actor.deviceId && !body.takeover) throw new Error("LEASE_HELD");
    const epoch = (previous?.epoch ?? 0) + (action === "renew" ? 0 : 1);
    const result: WriterLease = { deviceId: actor.deviceId, deviceName: this.device(actor.sub, actor.deviceId)!.name, epoch, expiresAt: action === "release" ? 0 : now + 60_000 };
    this.db.prepare("INSERT INTO lease VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET device_id=excluded.device_id,epoch=excluded.epoch,expires_at=excluded.expires_at").run(actor.sub, actor.deviceId, epoch, result.expiresAt);
    this.change(actor.sub, "lease.updated"); return result;
  }); }
  private change(userId: string, kind: string, id?: string) { this.db.prepare("INSERT INTO changes(user_id,plan_id,kind,created_at) VALUES(?,?,?,?)").run(userId, id ?? null, kind, new Date(this.clock()).toISOString()); this.db.prepare("DELETE FROM changes WHERE user_id=? AND cursor < (SELECT MAX(cursor)-10000 FROM changes WHERE user_id=?)").run(userId, userId); }
  private savePlan(userId: string, plan: SyncedPlan, baseVersion: number): ServerPlan {
    const previous = this.plan(userId, plan.id); if ((previous?.version ?? 0) !== baseVersion) throw new Error("VERSION_CONFLICT");
    if (previous?.terminated) {
      const priorBody = JSON.stringify({ name: previous.name, hours: previous.hours, activities: previous.activities,
        terminated: previous.terminated });
      const nextBody = JSON.stringify({ name: plan.name, hours: plan.hours, activities: plan.activities,
        terminated: plan.terminated });
      if (priorBody !== nextBody || (previous.dayReview && !plan.dayReview)) throw new Error("PLAN_TERMINATED");
    }
    const version = baseVersion + 1; const now = new Date(this.clock()).toISOString();
    if (previous) this.db.prepare("INSERT INTO history VALUES(?,?,?,?,?)").run(randomUUID(), plan.id, previous.version, previous.updatedAt, JSON.stringify(previous));
    this.db.prepare("INSERT INTO plans VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,updated_at=excluded.updated_at,body=excluded.body").run(plan.id, userId, version, now, JSON.stringify(plan));
    this.db.prepare("DELETE FROM history WHERE plan_id=? AND id NOT IN(SELECT id FROM history WHERE plan_id=? ORDER BY version DESC LIMIT 30)").run(plan.id, plan.id);
    this.change(userId, "plan.updated", plan.id); return { ...plan, version, updatedAt: now };
  }
  commit(actor: Actor, input: z.infer<typeof commitSchema>) { return this.write(actor, "plan.commit", input, () => { this.assertLease(actor, input.leaseEpoch); return this.savePlan(actor.sub, input.plan, input.baseVersion); }); }
  restoreHistory(actor: Actor, planId: string, versionId: string, input: z.infer<typeof writeSchema>) {
    const request = { ...input, planId, versionId };
    return this.write(actor, "plan.restore", request, () => {
      this.assertLease(actor, input.leaseEpoch);
      const historical = this.historyBody(actor.sub, planId, versionId);
      if (!historical) throw new Error("NOT_FOUND");
      return this.savePlan(actor.sub, sharedPlan(historical), input.baseVersion);
    });
  }
  private rawSession(userId: string): ExecutionSession | null { const row = this.db.prepare("SELECT body FROM execution WHERE user_id=?").get(userId); return row ? JSON.parse(String(row.body)) : null; }
  execution(userId: string) { const session = this.rawSession(userId); return executionView(session ? this.plan(userId, session.planId) : undefined, session, this.clock()); }
  private saveSession(userId: string, session: ExecutionSession) { this.db.prepare("INSERT INTO execution VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET body=excluded.body").run(userId, JSON.stringify(session)); this.change(userId, "execution.updated", session.planId); }
  start(actor: Actor, input: z.infer<typeof executionSchema>) { return this.write(actor, "execution.start", input, () => {
    this.assertLease(actor, input.leaseEpoch); const current = this.execution(actor.sub).session;
    if ((current?.version ?? 0) !== input.executionVersion) throw new Error("EXECUTION_VERSION_CONFLICT");
    if (current?.status === "running" && current.planId !== input.planId && input.replaceSessionId !== current.id) throw new Error("EXECUTION_ALREADY_RUNNING");
    const plan = this.plan(actor.sub, input.planId); if (!plan) throw new Error("NOT_FOUND");
    if (plan.terminated) throw new Error("PLAN_TERMINATED");
    if (plan.archived) throw new Error("PLAN_ARCHIVED");
    const now = this.clock();
    const next = beginExecution(plan, input.activityId, input.planDate, input.timezone, now);
    if (current?.status === "running" && current.planId !== input.planId) {
      const previousPlan = this.plan(actor.sub, current.planId);
      if (previousPlan) this.savePlan(actor.sub, terminateExecution(previousPlan, current, now), previousPlan.version);
    }
    const saved = this.savePlan(actor.sub, next, input.baseVersion);
    const session: ExecutionSession = { id: randomUUID(), planId: plan.id, planDate: input.planDate, timezone: input.timezone, startedAt: new Date(now).toISOString(), status: "running", version: (current?.version ?? 0) + 1 };
    this.saveSession(actor.sub, session); return { plan: saved, execution: this.execution(actor.sub) };
  }); }
  terminate(actor: Actor, input: z.infer<typeof terminateSchema>) { return this.write(actor, "execution.terminate", input, () => {
    this.assertLease(actor, input.leaseEpoch); const current = this.execution(actor.sub).session;
    if (!current || current.id !== input.sessionId || current.version !== input.executionVersion) throw new Error("EXECUTION_VERSION_CONFLICT");
    const plan = this.plan(actor.sub, current.planId)!; const saved = this.savePlan(actor.sub, terminateExecution(plan, current, this.clock()), input.baseVersion);
    this.saveSession(actor.sub, { ...current, status: "terminated", version: current.version + 1 }); return { plan: saved, execution: this.execution(actor.sub) };
  }); }
  endDay(actor: Actor, input: z.infer<typeof endDaySchema>) { return this.write(actor, "execution.end-day", input, () => {
    this.assertLease(actor, input.leaseEpoch);
    const current = this.execution(actor.sub).session;
    if (!current || current.id !== input.sessionId || current.version !== input.executionVersion) throw new Error("EXECUTION_VERSION_CONFLICT");
    if (input.review.sessionId && input.review.sessionId !== current.id) throw new Error("INVALID_REVIEW");
    if (input.review.planDate !== current.planDate || input.review.timezone !== current.timezone || input.review.endedAt !== input.endedAt) throw new Error("INVALID_REVIEW");
    const endedAt = Date.parse(input.endedAt);
    const startedAt = Date.parse(current.startedAt);
    if (!Number.isFinite(endedAt) || !Number.isFinite(startedAt) || endedAt < startedAt || endedAt > this.clock() + 5_000) throw new Error("INVALID_END_TIME");
    const plan = this.plan(actor.sub, current.planId);
    if (!plan) throw new Error("NOT_FOUND");
    const saved = this.savePlan(actor.sub, { ...terminateExecution(plan, current, endedAt), dayReview: input.review }, input.baseVersion);
    this.saveSession(actor.sub, { ...current, status: "terminated", version: current.version + 1 });
    return { plan: saved, execution: this.execution(actor.sub) };
  }); }
  cursor(userId: string) { return Number(this.db.prepare("SELECT COALESCE(MAX(cursor),0) AS cursor FROM changes WHERE user_id=?").get(userId)!.cursor); }
  private needsSnapshot(userId: string, after: number, latest: number) {
    const oldest = Number(this.db.prepare("SELECT COALESCE(MIN(cursor),0) AS cursor FROM changes WHERE user_id=?").get(userId)!.cursor);
    return after > latest || after < oldest - 1;
  }
  changes(userId: string, after: number) {
    const latest = this.cursor(userId);
    const reset = this.needsSnapshot(userId, after, latest);
    const changes = reset ? [] : this.db.prepare("SELECT cursor,plan_id AS planId,kind FROM changes WHERE user_id=? AND cursor>? ORDER BY cursor LIMIT 1000").all(userId, after);
    return { changes, reset, cursor: changes.length ? Number(changes.at(-1)!.cursor) : latest, hasMore: changes.length > 0 && Number(changes.at(-1)!.cursor) < latest };
  }
  snapshot(userId: string, after?: number) {
    return this.tx(() => {
      const cursor = this.cursor(userId);
      const full = after === undefined || this.needsSnapshot(userId, after, cursor);
      return {
        plans: this.plans(userId, full ? undefined : after),
        lease: this.lease(userId),
        execution: this.execution(userId),
        cursor,
      };
    });
  }
  static hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
}
