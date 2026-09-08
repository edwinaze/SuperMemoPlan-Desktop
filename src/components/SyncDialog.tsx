import { useEffect, useState } from "react";
import { Dialog } from "./Dialogs";
import type { PlanDocument } from "../domain/types";
import { SyncClient, planFromServer, type Lease, type ServerPlan, type SyncStatus } from "../platform/sync";
import { acknowledgePlanEdit, preparePlanEdit, queuePlanEdit } from "../platform/syncStore";

type Device = { id: string; name: string; createdAt?: string };
type Props = {
  plans: PlanDocument[];
  pendingCount: number;
  status: SyncStatus;
  enabled: boolean;
  lastSyncAt?: string;
  connectedClient?: SyncClient;
  onImport: (plans: PlanDocument[]) => void;
  onClose: () => void;
  onDisconnect: () => void;
  onEnabled: (enabled: boolean) => void;
  onClient: (client: SyncClient, plans: ServerPlan[]) => void;
};

export function SyncDialog({ plans, pendingCount, status, enabled, lastSyncAt, connectedClient,
  onImport, onClose, onDisconnect, onEnabled, onClient }: Props) {
  const [url, setUrl] = useState(() => localStorage.getItem("supermemo-plan-sync-url") ?? "http://127.0.0.1:8787");
  const [username, setUsername] = useState(() => localStorage.getItem("supermemo-plan-sync-username") ?? "");
  const [password, setPassword] = useState("");
  const [device, setDevice] = useState("Desktop");
  const [client, setClient] = useState<SyncClient | undefined>(connectedClient);
  const [remote, setRemote] = useState<ServerPlan[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [leaseHeld, setLeaseHeld] = useState(false);
  const [currentLease, setCurrentLease] = useState<Lease>();

  useEffect(() => {
    if (!connectedClient) { setClient(undefined); setRemote([]); setDevices([]); setCurrentLease(undefined); return; }
    setClient(connectedClient);
    setLeaseHeld(!connectedClient.lease);
    void Promise.all([connectedClient.plans(), connectedClient.devices(), connectedClient.request<Lease | null>("/v1/lease")]).then(([planList, deviceList, lease]) => {
      setRemote(planList); setDevices(deviceList); setCurrentLease(lease ?? undefined);
    }).catch(error => setMessage(`Could not refresh sync settings: ${String(error)}`));
  }, [connectedClient]);

  const testConnection = async () => {
    setBusy(true); setMessage("");
    try {
      const health = await new SyncClient(url).health();
      setMessage(health.ok ? `Connection successful (database schema ${health.schema}).` : "Server health check failed.");
    } catch (error) { setMessage(`Connection failed: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const connect = async (takeover = false) => {
    setBusy(true); setMessage("");
    const next = client ?? new SyncClient(url);
    let list = remote;
    try {
      if (!client) {
        if (password) await next.login(username, password, device);
        else if (!await next.resume(username)) throw new Error("Enter the password to sign in on this device.");
      }
      if (!list.length) list = await next.plans();
      setClient(next); setRemote(list);
      setDevices(await next.devices());
      setCurrentLease(await next.acquire(takeover));
      setLeaseHeld(false); setSelected([]); onClient(next, list);
      localStorage.setItem("supermemo-plan-sync-url", url);
      localStorage.setItem("supermemo-plan-sync-username", username);
      setMessage("Connected and editing rights acquired.");
    } catch (error: any) {
      if (error?.body?.error === "LEASE_HELD" || String(error).includes("LEASE_HELD")) {
        setClient(next); setRemote(list); setLeaseHeld(true); onClient(next, list);
        void next.request<Lease | null>("/v1/lease").then(value => setCurrentLease(value ?? undefined));
        setMessage("Connected in read-only mode: another device has editing rights.");
      } else setMessage(String(error));
    } finally { setBusy(false); }
  };

  const publish = async () => {
    if (!client?.lease) return;
    setBusy(true);
    try {
      const results: PlanDocument[] = [];
      for (const plan of plans.filter(item => selected.includes(item.id))) {
        const local = { ...plan, syncVersion: 0, syncScope: client.scope };
        await queuePlanEdit(client.scope, local);
        const request = await preparePlanEdit(client.scope, plan.id, client.device.id, client.lease.epoch);
        if (!request) continue;
        const saved = await client.sendCommit(request);
        await acknowledgePlanEdit(client.scope, request.requestId, saved);
        results.push(planFromServer(saved, client.scope));
      }
      onImport(results); setSelected([]); setMessage(`Published ${results.length} plan(s).`);
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  };

  const release = async () => {
    if (!client) return;
    setBusy(true);
    try { setCurrentLease(await client.release()); setLeaseHeld(true); onClient(client, remote); setMessage("Editing rights released."); }
    catch (error) { setMessage(`Release failed: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const logout = async () => {
    if (!client) return;
    setBusy(true);
    try { await client.logout(); localStorage.removeItem("supermemo-plan-sync-username"); onDisconnect(); setClient(undefined); setRemote([]); setDevices([]); setMessage("Signed out."); }
    catch (error) { localStorage.removeItem("supermemo-plan-sync-username"); onDisconnect(); setClient(undefined); setMessage(String(error)); }
    finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    if (!client) return;
    setBusy(true);
    try {
      await client.revoke(id);
      if (id === client.device.id) { onDisconnect(); setClient(undefined); setDevices([]); }
      else setDevices(await client.devices());
      setMessage("Device access revoked.");
    } catch (error) { setMessage(`Revoke failed: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const takeoverRequired = Boolean(currentLease && currentLease.expiresAt > Date.now()
    && currentLease.deviceId !== client?.device.id);

  return <Dialog title="Sync server" onClose={onClose} actions={<>
    <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Close</button>
    {!client ? <button type="button" className="primary-button" disabled={busy || !enabled || !url || !username} onClick={() => void connect()}>Connect</button>
      : leaseHeld ? <button type="button" className="primary-button" disabled={busy} onClick={() => {
        if (takeoverRequired && !window.confirm("Take over editing from the other device? Its unsubmitted work will remain on that device as a draft.")) return;
        void connect(takeoverRequired);
      }}>{takeoverRequired ? "Take over editing" : "Acquire editing"}</button>
        : <button type="button" className="primary-button" disabled={busy || !selected.length} onClick={() => void publish()}>Publish selected</button>}
  </>}>
    <label className="checkbox-label"><input type="checkbox" checked={enabled}
      onChange={event => onEnabled(event.target.checked)} />Enable synchronization</label>
    {!client ? <>
      <label>Server URL<input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://your-server.example" /></label>
      <button type="button" className="secondary-button" disabled={busy || !url} onClick={() => void testConnection()}>Test connection</button>
      <div className="field-row"><label>Username<input value={username} onChange={event => setUsername(event.target.value)} /></label>
        <label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} /></label></div>
      <label>Device name<input value={device} onChange={event => setDevice(event.target.value)} /></label>
    </> : <>
      <p className="dialog-message">Account: {client.username} · Device: {client.device.name} · Status: {status} · Pending: {pendingCount}</p>
      <p className="dialog-message">Last synchronized: {lastSyncAt ? new Date(lastSyncAt).toLocaleString() : "Not yet"}</p>
      {currentLease?.expiresAt && currentLease.expiresAt > Date.now() ? <p className="dialog-message">Editing device: {currentLease.deviceName ?? currentLease.deviceId}</p> : null}
      {!client.secureStorage ? <p className="dialog-message">System credential storage is unavailable; this login lasts for the current session only.</p> : null}
      {takeoverRequired ? <p className="dialog-message" role="alert">Another device currently has editing rights. Take over only after confirming that its work is safe.</p> : null}
      {!leaseHeld ? <div className="sync-list">{plans.filter(plan => plan.syncScope === undefined).map(plan => <label key={plan.id} className="checkbox-label">
        <input type="checkbox" checked={selected.includes(plan.id)} onChange={event => setSelected(items => event.target.checked ? [...items, plan.id] : items.filter(id => id !== plan.id))} />{plan.name}
      </label>)}</div> : null}
      {remote.length ? <p className="dialog-message">Server contains {remote.length} plan(s).</p> : null}
      <div className="field-row">
        <button type="button" className="secondary-button" disabled={busy || !remote.length} onClick={() => onImport(remote.map(plan => planFromServer(plan, client.scope)))}>Pull server plans</button>
        {!leaseHeld ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void release()}>Release editing</button> : null}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void logout()}>Sign out</button>
      </div>
      {devices.length ? <div className="sync-list">{devices.map(item => <div key={item.id} className="field-row"><span>{item.name}{item.id === client.device.id ? " (current)" : ""}</span>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void revoke(item.id)}>Revoke</button></div>)}</div> : null}
    </>}
    {message ? <p className="dialog-message" role="status">{message}</p> : null}
  </Dialog>;
}
