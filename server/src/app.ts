import Fastify, { type FastifyRequest, type FastifyServerOptions } from "fastify";
import websocket from "@fastify/websocket";
import jwt from "@fastify/jwt";
import argon2 from "argon2";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { Store, type Actor } from "./db.js";
import { commitSchema, endDaySchema, executionSchema, terminateSchema, leaseRequestSchema, writeSchema } from "../../src/domain/syncModel.js";

export async function createApp(store: Store, secret: string, logger: FastifyServerOptions["logger"] = false) {
  if (secret.length < 32) throw new Error("JWT_SECRET_TOO_SHORT");
  // No request URLs/bodies/headers: even malformed requests must not expose tokens or task text.
  const app = Fastify({ logger, disableRequestLogging: true, bodyLimit: 2 * 1024 * 1024 });
  await app.register(jwt, { secret, sign: { expiresIn: "15m" } });
  await app.register(websocket, { options: { maxPayload: 4096 } });
  const actor = (req: FastifyRequest) => req.user as Actor;
  const authenticate = async (req: FastifyRequest) => { try { await req.jwtVerify(); const a = actor(req); if (!store.device(a.sub, a.deviceId)) throw Error(); } catch { throw new Error("UNAUTHORIZED"); } };
  const codeMap: Record<string, number> = { UNAUTHORIZED: 401, NOT_FOUND: 404, LEASE_HELD: 409, LEASE_EXPIRED: 409, VERSION_CONFLICT: 409, EXECUTION_VERSION_CONFLICT: 409, EXECUTION_ALREADY_RUNNING: 409, REQUEST_ID_REUSED: 409, SCHEDULE_CONFLICT: 409, PLAN_TERMINATED: 409, PLAN_ARCHIVED: 409, ACTIVITY_NOT_FOUND: 422, INVALID_DATE: 422, INVALID_TIMEZONE: 422, NONEXISTENT_LOCAL_TIME: 422, INVALID_REVIEW: 422, INVALID_END_TIME: 422 };
  app.setErrorHandler((error, request, reply) => {
    const code = error instanceof z.ZodError ? "INVALID_REQUEST" : error instanceof Error && codeMap[error.message] ? error.message : "REQUEST_FAILED";
    app.log.warn({ operation: request.routeOptions.url, deviceId: (request.user as Actor | undefined)?.deviceId, code }, "request failed");
    reply.code(codeMap[code] ?? 400).send({ error: code });
  });
  // Native clients do not need CORS. Browser credentials/cookies are deliberately not enabled in phase 1.
  app.addHook("onRequest", async (req, reply) => {
    if (req.headers.origin) {
      const allowed = process.env.CORS_ORIGIN;
      if (!allowed || req.headers.origin !== allowed) return reply.code(403).send({ error: "ORIGIN_REJECTED" });
      reply.header("Access-Control-Allow-Origin", allowed).header("Vary", "Origin").header("Access-Control-Allow-Headers", "Authorization, Content-Type").header("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    }
    if (req.method === "OPTIONS") return reply.code(204).send();
  });
  const loginSchema = z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(1024), deviceName: z.string().min(1).max(100) });
  const attempts = new Map<string, { count: number; reset: number }>();
  const dummyHash = await argon2.hash(randomBytes(32).toString("base64url"), { type: argon2.argon2id });
  let loginsInFlight = 0;
  async function tokens(userId: string, deviceId: string, refreshToken: string) { return { accessToken: app.jwt.sign({ sub: userId, deviceId }), refreshToken, expiresIn: 900, accountId: userId, device: store.device(userId, deviceId)! }; }
  app.get("/health", () => ({ ok: store.db.prepare("SELECT 1 AS ok").get()!.ok === 1, schema: 2 }));
  app.post("/v1/auth/login", async (req, reply) => {
    const body = loginSchema.parse(req.body); const now = Date.now();
    for (const [key, entry] of attempts) if (entry.reset <= now) attempts.delete(key);
    const key = req.ip; const entry = attempts.get(key) ?? { count: 0, reset: now + 60_000 };
    if (entry.count >= 8 || loginsInFlight >= 2 || attempts.size >= 4096) {
      app.log.warn({ operation: "auth.login", outcome: "rate_limited", ip: req.ip }, "authentication audit");
      return reply.code(429).header("Retry-After", "60").send({ error: "TOO_MANY_ATTEMPTS" });
    }
    entry.count++; attempts.set(key, entry);
    const user = store.user(body.username);
    loginsInFlight++;
    let valid = false;
    try { valid = await argon2.verify(user?.password_hash ?? dummyHash, body.password); }
    finally { loginsInFlight--; }
    if (!user || !valid) {
      app.log.warn({ operation: "auth.login", outcome: "rejected", ip: req.ip }, "authentication audit");
      throw new Error("UNAUTHORIZED");
    }
    const device = store.addDevice(user.id, body.deviceName); const refresh = randomBytes(32).toString("base64url"); store.refreshToken(user.id, device.id, refresh);
    app.log.info({ operation: "auth.login", outcome: "accepted", accountId: user.id, deviceId: device.id, ip: req.ip }, "authentication audit");
    return tokens(user.id, device.id, refresh);
  });
  app.post("/v1/auth/refresh", async req => { const body = z.object({ refreshToken: z.string().min(20).max(200) }).parse(req.body); const next = randomBytes(32).toString("base64url"); const result = store.rotateRefresh(body.refreshToken, next); return tokens(result.userId, result.deviceId, next); });
  app.post("/v1/auth/logout", { preHandler: authenticate }, req => { const a = actor(req); store.revokeDevice(a.sub, a.deviceId); return { ok: true }; });
  app.get("/v1/devices", { preHandler: authenticate }, req => store.devices(actor(req).sub));
  app.delete<{ Params: { id: string } }>("/v1/devices/:id", { preHandler: authenticate }, req => { store.revokeDevice(actor(req).sub, req.params.id); return { ok: true }; });
  app.get("/v1/snapshot", { preHandler: authenticate }, req => {
    const { after } = z.object({ after: z.string().regex(/^\d+$/).transform(Number).pipe(z.int()).optional() }).parse(req.query);
    return store.snapshot(actor(req).sub, after);
  });
  app.get("/v1/plans", { preHandler: authenticate }, req => ({ plans: store.plans(actor(req).sub) }));
  app.get<{ Params: { id: string } }>("/v1/plans/:id", { preHandler: authenticate }, req => { const plan = store.plan(actor(req).sub, req.params.id); if (!plan) throw new Error("NOT_FOUND"); return plan; });
  app.post<{ Params: { id: string } }>("/v1/plans/:id/commit", { preHandler: authenticate }, req => { const body = commitSchema.parse(req.body); if (body.plan.id !== req.params.id) throw new Error("INVALID_REQUEST"); const result = store.commit(actor(req), body); app.log.info({ deviceId: actor(req).deviceId, operation: "commit", version: result.version }, "write accepted"); return result; });
  app.get<{ Params: { id: string } }>("/v1/plans/:id/history", { preHandler: authenticate }, req => store.history(actor(req).sub, req.params.id));
  app.get<{ Params: { id: string; versionId: string } }>("/v1/plans/:id/history/:versionId", { preHandler: authenticate }, req => { const result = store.historyBody(actor(req).sub, req.params.id, req.params.versionId); if (!result) throw new Error("NOT_FOUND"); return result; });
  app.post<{ Params: { id: string; versionId: string } }>("/v1/plans/:id/history/:versionId/restore",
    { preHandler: authenticate }, req => store.restoreHistory(actor(req), req.params.id, req.params.versionId, writeSchema.parse(req.body)));
  app.get("/v1/lease", { preHandler: authenticate }, req => store.lease(actor(req).sub));
  for (const action of ["acquire", "renew", "release"] as const) app.post(`/v1/lease/${action}`, { preHandler: authenticate }, req => store.leaseCommand(actor(req), action, leaseRequestSchema.parse(req.body)));
  app.get("/v1/execution", { preHandler: authenticate }, req => store.execution(actor(req).sub));
  app.post("/v1/execution/start", { preHandler: authenticate }, req => store.start(actor(req), executionSchema.parse(req.body)));
  app.post("/v1/execution/terminate", { preHandler: authenticate }, req => store.terminate(actor(req), terminateSchema.parse(req.body)));
  app.post("/v1/execution/end-day", { preHandler: authenticate }, req => store.endDay(actor(req), endDaySchema.parse(req.body)));
  app.get("/v1/changes", { preHandler: authenticate }, req => { const query = z.object({ after: z.coerce.number().int().nonnegative().default(0) }).parse(req.query); return store.changes(actor(req).sub, query.after); });
  app.get("/v1/events", { websocket: true }, socket => {
    let identity: Actor | undefined; let expires = 0; let cursor = 0;
    const timeout = setTimeout(() => socket.close(1008, "Authentication required"), 5000);
    socket.once("message", (raw: unknown) => { try { const body = z.object({ token: z.string().max(4096), after: z.number().int().nonnegative().default(0) }).parse(JSON.parse(String(raw))); const token = app.jwt.verify<Actor & { exp: number }>(body.token); if (!store.device(token.sub, token.deviceId)) throw Error(); identity = token; expires = token.exp * 1000; cursor = body.after; clearTimeout(timeout); socket.send(JSON.stringify({ type: "ready", cursor })); } catch { socket.close(1008, "Unauthorized"); } });
    const timer = setInterval(() => {
      if (!identity) return;
      if (Date.now() >= expires || !store.device(identity.sub, identity.deviceId)) { socket.close(1008, "Session expired"); return; }
      if (socket.bufferedAmount > 1024 * 1024) { socket.close(1008, "Slow consumer"); return; }
      const page = store.changes(identity.sub, cursor);
      if (page.reset || page.changes.length) { socket.send(JSON.stringify({ type: "changes", ...page })); cursor = page.cursor; }
    }, 500);
    socket.on("close", () => { clearTimeout(timeout); clearInterval(timer); });
  });
  return app;
}
