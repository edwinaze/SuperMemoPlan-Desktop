import { sharedPlan, syncFingerprint, type ServerPlan, type SyncedPlan } from "../domain/syncModel";
import type { PlanDocument } from "../domain/types";
import type { CommitRequest } from "./sync";

const DATABASE = "supermemo-plan-sync-v1";
const VERSION = 1;
const PENDING = "pending";
const CACHE = "cache";
const CONFLICTS = "conflicts";

export interface PendingPlanEdit {
  key: string;
  scope: string;
  planId: string;
  plan: SyncedPlan;
  baseVersion: number;
  requestId: string;
  deviceId?: string;
  leaseEpoch?: number;
  createdAt: number;
}

interface CachedPlan {
  key: string;
  scope: string;
  planId: string;
  plan: SyncedPlan;
  version: number;
  updatedAt: number;
}

const keyFor = (scope: string, planId: string) => `${scope}\u0000${planId}`;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of [PENDING, CACHE, CONFLICTS]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB unavailable"));
    request.onblocked = () => reject(new Error("IndexedDB upgrade blocked"));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

async function withDatabase<T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> {
  if (typeof indexedDB === "undefined") throw new Error("IndexedDB unavailable");
  const db = await openDatabase();
  try { return await operation(db); }
  finally { db.close(); }
}

/** Atomically caches the edited content and records the network work still owed. */
export async function queuePlanEdit(scope: string, plan: PlanDocument): Promise<PendingPlanEdit> {
  const synced = sharedPlan(plan);
  const key = keyFor(scope, plan.id);
  return withDatabase(async db => {
    const transaction = db.transaction([CACHE, PENDING], "readwrite");
    const pendingStore = transaction.objectStore(PENDING);
    const existing = await requestResult(pendingStore.get(key)) as PendingPlanEdit | undefined;
    const unchanged = existing && existing.baseVersion === (plan.syncVersion ?? 0)
      && syncFingerprint(existing.plan as PlanDocument) === syncFingerprint(plan);
    const pending: PendingPlanEdit = unchanged ? existing : {
      key, scope, planId: plan.id, plan: synced, baseVersion: plan.syncVersion ?? 0,
      requestId: crypto.randomUUID(), createdAt: Date.now(),
    };
    const cache: CachedPlan = { key, scope, planId: plan.id, plan: synced,
      version: plan.syncVersion ?? 0, updatedAt: Date.now() };
    pendingStore.put(pending);
    transaction.objectStore(CACHE).put(cache);
    await transactionDone(transaction);
    return pending;
  });
}

export async function pendingPlanEdits(scope: string): Promise<PendingPlanEdit[]> {
  return withDatabase(async db => {
    const transaction = db.transaction(PENDING, "readonly");
    const all = await requestResult(transaction.objectStore(PENDING).getAll()) as PendingPlanEdit[];
    await transactionDone(transaction);
    return all.filter(item => item.scope === scope).sort((a, b) => a.createdAt - b.createdAt);
  });
}

/** Adds current lease data only to a request that has never been sent. */
export async function preparePlanEdit(scope: string, planId: string, deviceId: string, leaseEpoch: number): Promise<CommitRequest | null> {
  return withDatabase(async db => {
    const transaction = db.transaction(PENDING, "readwrite");
    const store = transaction.objectStore(PENDING);
    const pending = await requestResult(store.get(keyFor(scope, planId))) as PendingPlanEdit | undefined;
    if (!pending) { await transactionDone(transaction); return null; }
    if (!pending.deviceId || pending.deviceId !== deviceId) {
      if (pending.deviceId && pending.deviceId !== deviceId) pending.requestId = crypto.randomUUID();
      pending.deviceId = deviceId;
      pending.leaseEpoch = leaseEpoch;
      store.put(pending);
    }
    await transactionDone(transaction);
    return { plan: pending.plan, baseVersion: pending.baseVersion, requestId: pending.requestId,
      deviceId: pending.deviceId!, leaseEpoch: pending.leaseEpoch! };
  });
}

/** Records the acknowledgement and rebases a newer coalesced edit in one transaction. */
export async function acknowledgePlanEdit(scope: string, sentRequestId: string, saved: ServerPlan): Promise<void> {
  return withDatabase(async db => {
    const key = keyFor(scope, saved.id);
    const transaction = db.transaction([CACHE, PENDING], "readwrite");
    const store = transaction.objectStore(PENDING);
    const pending = await requestResult(store.get(key)) as PendingPlanEdit | undefined;
    transaction.objectStore(CACHE).put({ key, scope, planId: saved.id, plan: sharedPlan(saved),
      version: saved.version, updatedAt: Date.now() } satisfies CachedPlan);
    if (pending?.requestId === sentRequestId) store.delete(key);
    else if (pending) store.put({ ...pending, baseVersion: saved.version, requestId: crypto.randomUUID(),
      deviceId: undefined, leaseEpoch: undefined });
    await transactionDone(transaction);
  });
}

export async function resetPlanEditLease(scope: string, planId: string): Promise<void> {
  return withDatabase(async db => {
    const transaction = db.transaction(PENDING, "readwrite");
    const store = transaction.objectStore(PENDING);
    const pending = await requestResult(store.get(keyFor(scope, planId))) as PendingPlanEdit | undefined;
    if (pending) store.put({ ...pending, requestId: crypto.randomUUID(), deviceId: undefined, leaseEpoch: undefined });
    await transactionDone(transaction);
  });
}

export async function preservePlanConflict(scope: string, planId: string): Promise<void> {
  return withDatabase(async db => {
    const key = keyFor(scope, planId);
    const transaction = db.transaction([PENDING, CONFLICTS], "readwrite");
    const pending = await requestResult(transaction.objectStore(PENDING).get(key)) as PendingPlanEdit | undefined;
    if (pending) {
      transaction.objectStore(CONFLICTS).put({ ...pending, key: `${key}\u0000${pending.requestId}` });
      transaction.objectStore(PENDING).delete(key);
    }
    await transactionDone(transaction);
  });
}
