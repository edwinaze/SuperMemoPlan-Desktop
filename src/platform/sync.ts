import { Channel, invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./files";
import { vault } from "./mobile";
import type { PlanDocument } from "../domain/types";
import { sharedPlan, selfHostedCapabilities, syncFingerprint, type ServerPlan, type WriterLease, type Snapshot, type ExecutionView } from "../domain/syncModel";
export type { ServerPlan } from "../domain/syncModel";
export type Lease = WriterLease;
export type SyncStatus = "offline" | "connecting" | "online" | "readonly" | "conflict" | "syncing" | "storage-error";
export type CommitRequest = { plan: ReturnType<typeof sharedPlan>; baseVersion: number; deviceId: string; leaseEpoch: number; requestId: string };
type Credentials = { accessToken: string; refreshToken: string; accountId: string; device: { id: string; name: string } };
export function canonicalServer(value: string) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new Error("Use HTTPS; HTTP is allowed only on loopback.");
  return url.toString().replace(/\/+$/, "");
}
export class SyncClient {
  readonly baseUrl: string;
  readonly capabilities = selfHostedCapabilities;
  token = "";
  refreshToken = "";
  accountId = "";
  username = "";
  device = { id: "", name: "" };
  lease?: Lease;
  secureStorage = false;
  private refreshAt = Infinity;
  private refreshing?: Promise<void>;
  constructor(baseUrl: string) { this.baseUrl = canonicalServer(baseUrl); }
  get scope() { if (!this.accountId) throw new Error("Login required"); return JSON.stringify([this.baseUrl, this.accountId]); }
  private get credentialKey() { return JSON.stringify([this.baseUrl, this.username]); }
  private async raw<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    let result: { status: number; body: any };
    if (isTauriRuntime()) result = await invoke("sync_request", { base: this.baseUrl, path, method, token: this.token || null, body: body ?? null });
    else {
      const response = await fetch(`${this.baseUrl}${path}`, { method, headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15000) });
      result = { status: response.status, body: await response.json() };
    }
    if (result.status < 200 || result.status >= 300) throw Object.assign(new Error(result.body.error ?? `HTTP ${result.status}`), { status: result.status, body: result.body });
    return result.body as T;
  }
  async request<T>(path: string, method = "GET", body?: unknown) {
    if (this.token && Date.now() >= this.refreshAt) await this.refresh();
    return this.raw<T>(path, method, body);
  }
  private async retryWrite<T>(path: string, body: unknown) {
    try { return await this.request<T>(path, "POST", body); }
    catch (error: any) {
      if (error?.status) throw error;
      return this.request<T>(path, "POST", body);
    }
  }
  async health() { return this.raw<{ ok: boolean; schema: number }>("/health"); }
  private async accept(result: Credentials) {
    this.token = result.accessToken; this.refreshToken = result.refreshToken; this.accountId = result.accountId; this.device = result.device; this.refreshAt = Date.now() + 12 * 60_000;
    if (vault) {
      this.secureStorage = vault.write(this.credentialKey, JSON.stringify({ refreshToken: this.refreshToken }));
    } else if (isTauriRuntime()) {
      try { await invoke("sync_credential", { scope: this.credentialKey, action: "write", value: JSON.stringify(result) }); this.secureStorage = true; }
      catch { this.secureStorage = false; }
    }
  }
  async login(username: string, password: string, deviceName: string) { this.username = username; await this.accept(await this.raw<Credentials>("/v1/auth/login", "POST", { username, password, deviceName })); return this.device; }
  async resume(username: string) {
    if (!vault && !isTauriRuntime()) return false;
    this.username = username;
    const value = vault ? vault.read(this.credentialKey)
      : await invoke<string | null>("sync_credential", { scope: this.credentialKey, action: "read" });
    if (!value) return false;
    const credentials = JSON.parse(value) as Credentials;
    this.refreshToken = credentials.refreshToken;
    await this.refresh(); return true;
  }
  async refresh() {
    if (!this.refreshing) this.refreshing = (async () => { if (!this.refreshToken) throw new Error("Login required"); await this.accept(await this.raw<Credentials>("/v1/auth/refresh", "POST", { refreshToken: this.refreshToken })); })().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }
  async logout() {
    let failure: unknown;
    if (vault && !vault.remove(this.credentialKey)) failure = new Error("Credential removal failed");
    try { if (this.token) await this.request("/v1/auth/logout", "POST"); } catch (e) { failure = e; }
    try { if (isTauriRuntime()) await invoke("sync_credential", { scope: this.credentialKey, action: "delete" }); } catch { failure ??= new Error("Could not remove system credential"); }
    this.token = ""; this.refreshToken = ""; this.lease = undefined;
    if (failure) throw new Error("Signed out locally; server revocation or credential removal failed. Check devices when reconnected.");
  }
  async plans() { return (await this.request<{ plans: ServerPlan[] }>("/v1/plans")).plans; }
  plan(id: string) { return this.request<ServerPlan>(`/v1/plans/${encodeURIComponent(id)}`); }
  snapshot(after?: number) {
    return this.request<Snapshot>(after === undefined ? "/v1/snapshot" : `/v1/snapshot?after=${after}`);
  }
  changes(after: number) { return this.request<{ reset: boolean; cursor: number; hasMore: boolean; changes: unknown[] }>(`/v1/changes?after=${after}`); }
  async acquire(takeover = false) { this.lease = await this.request<Lease>("/v1/lease/acquire", "POST", { requestId: crypto.randomUUID(), deviceId: this.device.id, leaseEpoch: this.lease?.epoch ?? 0, takeover }); return this.lease; }
  async renew() {
    if (!this.lease) throw new Error("LEASE_EXPIRED");
    const leaseEpoch = this.lease.epoch;
    const renewed = await this.request<Lease>("/v1/lease/renew", "POST", {
      requestId: crypto.randomUUID(), deviceId: this.device.id, leaseEpoch,
    });
    if (this.lease?.epoch === leaseEpoch) this.lease = renewed;
    return renewed;
  }
  async release() { if (!this.lease) return undefined; const result = await this.request<Lease>("/v1/lease/release", "POST", { requestId: crypto.randomUUID(), deviceId: this.device.id, leaseEpoch: this.lease.epoch }); this.lease = undefined; return result; }
  makeCommit(plan: PlanDocument, version = plan.syncVersion ?? 0): CommitRequest { if (!this.lease) throw new Error("LEASE_EXPIRED"); return { plan: sharedPlan(plan), baseVersion: version, leaseEpoch: this.lease.epoch, deviceId: this.device.id, requestId: crypto.randomUUID() }; }
  sendCommit(body: CommitRequest) { return this.request<ServerPlan>(`/v1/plans/${encodeURIComponent(body.plan.id)}/commit`, "POST", body); }
  commit(plan: PlanDocument, version = plan.syncVersion ?? 0) { return this.sendCommit(this.makeCommit(plan, version)); }
  execution() { return this.request<ExecutionView>("/v1/execution"); }
  start(body: Record<string, unknown>) { return this.retryWrite<{ plan: ServerPlan; execution: ExecutionView }>("/v1/execution/start", { ...body, deviceId: this.device.id, leaseEpoch: this.lease?.epoch, requestId: crypto.randomUUID() }); }
  terminate(body: Record<string, unknown>) { return this.retryWrite<{ plan: ServerPlan; execution: ExecutionView }>("/v1/execution/terminate", { ...body, deviceId: this.device.id, leaseEpoch: this.lease?.epoch, requestId: crypto.randomUUID() }); }
  endDay(body: Record<string, unknown>) { return this.retryWrite<{ plan: ServerPlan; execution: ExecutionView }>("/v1/execution/end-day", { ...body, deviceId: this.device.id, leaseEpoch: this.lease?.epoch, requestId: crypto.randomUUID() }); }
  devices() { return this.request<Array<{ id: string; name: string }>>("/v1/devices"); }
  revoke(id: string) { return this.request(`/v1/devices/${encodeURIComponent(id)}`, "DELETE"); }
  history(id: string) { return this.request<Array<{ id: string; version: number; savedAt: string }>>(`/v1/plans/${encodeURIComponent(id)}/history`); }
  historyBody(id: string, versionId: string) { return this.request<ServerPlan>(`/v1/plans/${encodeURIComponent(id)}/history/${encodeURIComponent(versionId)}`); }
  restoreHistory(id: string, versionId: string, baseVersion: number) {
    if (!this.lease) throw new Error("LEASE_EXPIRED");
    return this.retryWrite<ServerPlan>(`/v1/plans/${encodeURIComponent(id)}/history/${encodeURIComponent(versionId)}/restore`, {
      baseVersion, requestId: crypto.randomUUID(), deviceId: this.device.id, leaseEpoch: this.lease.epoch,
    });
  }
  resolveWithLocal(plan: PlanDocument, baseVersion: number) {
    return this.retryWrite<ServerPlan>(`/v1/plans/${encodeURIComponent(plan.id)}/commit`, this.makeCommit(plan, baseVersion));
  }
  async openEvents(after: number, onEvent: (event: any) => void): Promise<() => void> {
    await this.request("/v1/lease"); // Refresh first; WebSocket is re-authenticated on every reconnect.
    if (isTauriRuntime()) { const id = crypto.randomUUID(); const channel = new Channel(); channel.onmessage = onEvent; await invoke("sync_events", { id, base: this.baseUrl, token: this.token, after, channel }); return () => { void invoke("sync_events_close", { id }); }; }
    const socket = new WebSocket(`${this.baseUrl.replace(/^http/, "ws")}/v1/events`);
    socket.onopen = () => socket.send(JSON.stringify({ token: this.token, after }));
    socket.onmessage = event => { try { onEvent(JSON.parse(event.data)); } catch { /* malformed event */ } };
    socket.onclose = () => onEvent({ type: "closed" });
    return () => { socket.onclose = null; socket.close(); };
  }
}
export function planFromServer(value: ServerPlan, scope?: string): PlanDocument {
  return { ...sharedPlan(value), syncVersion: value.version, syncScope: scope,
    syncConfirmed: syncFingerprint(value as PlanDocument) };
}
