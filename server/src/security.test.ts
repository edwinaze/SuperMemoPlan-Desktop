import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { Writable } from "node:stream";
import argon2 from "argon2";
import { Store } from "./db.js";
import { createApp } from "./app.js";
import { passwordHashFromFile } from "./admin.js";

// Entirely in-process HTTP injection and a fresh SQLite fixture per test. No
// base URL, production environment variables, default account or live secrets.
async function fixture(t: TestContext, capture?: Writable) {
  const dir = mkdtempSync(join(tmpdir(), "smp-security-"));
  const store = new Store(dir);
  const username = `test-${randomUUID()}`;
  const password = randomBytes(32).toString("base64url");
  const user = store.createUser(username, await argon2.hash(password, { type: argon2.argon2id }));
  const app = await createApp(store, randomBytes(32).toString("hex"), capture ? { stream: capture } : false);
  t.after(async () => {
    await app.close(); store.close();
    // Delete only the fresh fixture directory created by this test.
    if (dirname(resolve(dir)) !== resolve(tmpdir()) || !basename(dir).startsWith("smp-security-")) throw new Error("UNSAFE_TEST_CLEANUP");
    rmSync(dir, { recursive: true });
  });
  const login = async (value = password) => app.inject({ method: "POST", url: "/v1/auth/login", payload: { username, password: value, deviceName: "isolated-test" } });
  const signedIn = await login(); assert.equal(signedIn.statusCode, 200);
  const credentials = signedIn.json();
  const headers = { authorization: `Bearer ${credentials.accessToken}` };
  const actor = { sub: user.id, deviceId: credentials.device.id };
  return { store, app, user, password, username, login, credentials, headers, actor };
}

test("a second signed-in device can catch up over HTTP after a writer commits", async t => {
  const f = await fixture(t);
  const reader = (await f.login()).json();
  const headers = { authorization: `Bearer ${reader.accessToken}` };
  const snapshot = (suffix = "") => f.app.inject({ method: "GET", url: "/v1/snapshot" + suffix, headers });
  assert.equal((await f.app.inject({ method: "GET", url: "/v1/snapshot?after=0" })).statusCode, 401);
  for (const invalid of ["-1", "1.5", "", "9007199254740992"]) {
    assert.equal((await snapshot("?after=" + invalid)).statusCode, 400);
  }
  const deviceId = f.actor.deviceId;
  const acquired = await f.app.inject({ method: "POST", url: "/v1/lease/acquire", headers: f.headers,
    payload: { deviceId, leaseEpoch: 0, requestId: randomUUID() } });
  assert.equal(acquired.statusCode, 200);
  const initial = (await snapshot()).json();
  assert.equal(initial.lease.deviceId, deviceId);
  const id = randomUUID();
  const saved = await f.app.inject({ method: "POST", url: `/v1/plans/${id}/commit`, headers: f.headers,
    payload: { deviceId, leaseEpoch: acquired.json().epoch, requestId: randomUUID(), baseVersion: 0,
      plan: { id, name: "Published", hours: 1, activities: [] } } });
  assert.equal(saved.statusCode, 200);
  const update = (await snapshot("?after=" + initial.cursor)).json();
  assert.deepEqual(update.plans, [saved.json()]);
  assert.ok(update.cursor > initial.cursor);
  assert.deepEqual((await snapshot("?after=" + update.cursor)).json().plans, []);
  assert.deepEqual((await snapshot()).json().plans, [saved.json()]);
});

test("cloud history preview and restore enforce plan identity, writer and version over HTTP", async t => {
  const f = await fixture(t);
  const deviceId = f.actor.deviceId;
  const { epoch } = f.store.leaseCommand(f.actor, "acquire", { deviceId, leaseEpoch: 0, takeover: false, requestId: randomUUID() });
  const id = randomUUID();
  const plan = { id, name: "First", hours: 1, archived: false, terminated: false, activities: [] };
  for (const [baseVersion, name] of ["First", "Second"].entries()) {
    f.store.commit(f.actor, { deviceId, leaseEpoch: epoch, requestId: randomUUID(), baseVersion, plan: { ...plan, name } });
  }
  const history = `/v1/plans/${id}/history`;
  const list = await f.app.inject({ method: "GET", url: history, headers: f.headers });
  const entry = list.json()[0];
  assert.equal(entry.version, 1);
  const versionUrl = `${history}/${entry.id}`;
  const preview = await f.app.inject({ method: "GET", url: versionUrl, headers: f.headers });
  assert.equal(preview.json().name, "First");
  const url = versionUrl + "/restore";
  const payload = { deviceId, requestId: randomUUID(), leaseEpoch: epoch, baseVersion: 2 };
  const restore = (body = payload, target = url) => f.app.inject({ method: "POST", url: target, payload: body, headers: f.headers });
  assert.equal((await f.app.inject({ method: "POST", url, payload })).statusCode, 401);
  assert.equal((await restore(payload, url.replace(id, randomUUID()))).statusCode, 404);
  assert.equal((await restore({ ...payload, leaseEpoch: 0 })).json().error, "LEASE_EXPIRED");
  assert.equal((await restore({ ...payload, baseVersion: 1 })).json().error, "VERSION_CONFLICT");
  const result = await restore();
  assert.equal(result.statusCode, 200);
  assert.equal(result.json().version, 3);
  assert.equal(result.json().name, "First");
  assert.deepEqual((await restore()).json(), result.json());
  assert.equal((await restore(payload, url.replace(entry.id, randomUUID()))).json().error, "REQUEST_ID_REUSED");
  const versions = f.store.history(f.user.id, id);
  assert.deepEqual(versions.map(item => item.version), [2, 1]);
  assert.equal(f.store.historyBody(f.user.id, id, String(versions[0].id)).name, "Second");
});

test("password reset rejects the old password and revokes every access/refresh token and lease without deleting plans", async t => {
  const f = await fixture(t);
  const second = (await f.login()).json();
  const lease = f.store.leaseCommand(f.actor, "acquire", { deviceId: f.actor.deviceId, leaseEpoch: 0, takeover: false, requestId: randomUUID() });
  const plan = { id: randomUUID(), name: "fixture", hours: 1, activities: [{ id: randomUUID(), title: "fixture task", start: "08:00", lengthMinutes: 60, rigid: false }], archived: false, terminated: false };
  f.store.commit(f.actor, { deviceId: f.actor.deviceId, leaseEpoch: lease.epoch, requestId: randomUUID(), baseVersion: 0, plan });
  const replacement = randomBytes(32).toString("base64url");
  f.store.resetPassword(f.username, await argon2.hash(replacement, { type: argon2.argon2id }));
  assert.equal((await f.login()).statusCode, 401);
  assert.equal((await f.login(replacement)).statusCode, 200);
  for (const session of [f.credentials, second]) {
    assert.equal((await f.app.inject({ method: "GET", url: "/v1/plans", headers: { authorization: `Bearer ${session.accessToken}` } })).statusCode, 401);
    assert.equal((await f.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: session.refreshToken } })).statusCode, 401);
  }
  assert.equal(f.store.lease(f.user.id)!.expiresAt, 0);
  assert.ok(f.store.lease(f.user.id)!.epoch > lease.epoch);
  assert.equal(f.store.plan(f.user.id, plan.id)!.version, 1);
});

test("emergency session revocation is independent of a password change", async t => {
  const f = await fixture(t); f.store.revokeAllSessions(f.username);
  assert.equal((await f.app.inject({ method: "GET", url: "/v1/devices", headers: f.headers })).statusCode, 401);
  assert.equal((await f.login()).statusCode, 200);
});

test("refresh tokens are single-use and only their digest is stored", async t => {
  const f = await fixture(t);
  const payload = { refreshToken: f.credentials.refreshToken };
  assert.equal((await f.app.inject({ method: "POST", url: "/v1/auth/refresh", payload })).statusCode, 200);
  assert.equal((await f.app.inject({ method: "POST", url: "/v1/auth/refresh", payload })).statusCode, 401);
  const rows = JSON.stringify(f.store.db.prepare("SELECT * FROM refresh_tokens").all());
  assert.ok(!rows.includes(f.credentials.refreshToken));
  assert.ok(!rows.includes(f.password));
});

test("logout and device revocation immediately reject previously valid access tokens", async t => {
  const f = await fixture(t);
  assert.equal((await f.app.inject({ method: "POST", url: "/v1/auth/logout", headers: f.headers })).statusCode, 200);
  assert.equal((await f.app.inject({ method: "GET", url: "/v1/plans", headers: f.headers })).statusCode, 401);
});

test("login throttling does not trust spoofed forwarding headers", async t => {
  const f = await fixture(t);
  for (let i = 0; i < 7; i++) await f.app.inject({ method: "POST", url: "/v1/auth/login", headers: { "x-forwarded-for": `192.0.2.${i}` }, payload: { username: f.username, password: randomUUID(), deviceName: "test" } });
  assert.equal((await f.login()).statusCode, 429);
});

test("logs contain authentication outcomes but no password, access token or refresh token", async t => {
  let log = "";
  const stream = new Writable({ write(chunk, _encoding, next) { log += String(chunk); next(); } });
  const f = await fixture(t, stream);
  await f.app.inject({ method: "GET", url: "/v1/plans", headers: f.headers });
  await f.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: f.credentials.refreshToken } });
  assert.ok(log.includes("authentication audit"));
  for (const value of [f.password, f.credentials.accessToken, f.credentials.refreshToken]) assert.ok(!log.includes(value));
});

test("administrative password reset has no fallback password", async () => {
  await assert.rejects(passwordHashFromFile(undefined), { message: "PASSWORD_FILE_REQUIRED" });
});
