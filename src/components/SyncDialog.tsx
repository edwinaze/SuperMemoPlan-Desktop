import { notice, tr } from "../platform/mobileLanguage";
import { useEffect, useState } from "react";
import { Dialog } from "./Dialogs";
import { mobile } from "../platform/mobile";
import type { PlanDocument } from "../domain/types";
import { SyncClient, planFromServer, type Lease, type SyncStatus } from "../platform/sync";
import { acknowledgePlanEdit, preparePlanEdit, queuePlanEdit } from "../platform/syncStore";

type Device = { id: string; name: string; createdAt?: string };
type Props = {
  plans: PlanDocument[];
  pendingCount: number;
  status: SyncStatus;
  enabled: boolean;
  lastSyncAt?: string;
  connectedClient?: SyncClient;
  onImport: (plans: PlanDocument[]) => Promise<void>;
  conflictCount: number;
  onConflicts: () => void;
  onClose: () => void;
  onDisconnect: () => void;
  onEnabled: (enabled: boolean) => void;
  currentLease?: Lease;
  serverClockOffset: number;
  onClient: (client: SyncClient) => void;
};

export function SyncDialog({ plans, pendingCount, status, enabled, lastSyncAt, connectedClient,
  currentLease, serverClockOffset, onImport, conflictCount, onConflicts, onClose, onDisconnect, onEnabled, onClient }: Props) {
  const [url, setUrl] = useState(() => localStorage.getItem("supermemo-plan-sync-url")
    ?? "");
  const [username, setUsername] = useState(() => localStorage.getItem("supermemo-plan-sync-username") ?? "");
  const [password, setPassword] = useState("");
  const [device, setDevice] = useState(mobile ? "Android" : "Desktop");
  const client = connectedClient;
  const remoteCount = client ? plans.filter(plan => plan.syncScope === client.scope).length : 0;
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!client) return;
    let disposed = false;
    void client.devices().then(list => {
      if (!disposed) setDevices(list);
    }).catch(error => {
      if (!disposed) setMessage(`Could not refresh devices: ${String(error)}`);
    });
    return () => { disposed = true; };
  }, [client]);

  const testConnection = async () => {
    setBusy(true); setMessage("");
    try {
      const health = await new SyncClient(url.trim()).health();
      setMessage(health.ok ? `Connection successful (database schema ${health.schema}).` : "Server health check failed.");
    } catch (error) { setMessage(`Connection failed: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const connect = async (takeover = false) => {
    setBusy(true); setMessage("");
    try {
      const next = client ?? new SyncClient(url.trim());
      if (!client) {
        if (password) await next.login(username, password, device);
        else if (!await next.resume(username)) throw new Error("Enter the password to sign in on this device.");
      }
      try {
        await next.acquire(takeover);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "LEASE_HELD") throw error;
        next.lease = undefined;
      }
      localStorage.setItem("supermemo-plan-sync-url", next.baseUrl);
      localStorage.setItem("supermemo-plan-sync-username", next.username);
      setPassword("");
      setSelected([]);
      onClient(next);
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  };

  const pull = async () => {
    if (!client) return;
    setBusy(true);
    try {
      const remote = await client.plans();
      await onImport(remote.map(plan => planFromServer(plan, client.scope)));
      setMessage(`Pulled ${remote.length} plan(s) from server.`);
    } catch (error) { setMessage(`Pull failed: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const publish = async () => {
    if (!client?.lease) return;
    setBusy(true);
    try {
      let published = 0;
      for (const plan of plans.filter(item => !item.syncScope && selected.includes(item.id))) {
        if (!client.lease) throw new Error("LEASE_EXPIRED");
        const local = { ...plan, syncVersion: 0, syncScope: client.scope };
        await queuePlanEdit(client.scope, local);
        const request = await preparePlanEdit(client.scope, plan.id, client.device.id, client.lease.epoch);
        if (!request) continue;
        const saved = await client.sendCommit(request).catch(async error => {
          if (error instanceof Error && error.message === "VERSION_CONFLICT") {
            await onImport([planFromServer(await client.plan(plan.id), client.scope)]);
          }
          throw error;
        });
        await acknowledgePlanEdit(client.scope, request.requestId, saved);
        await onImport([planFromServer(saved, client.scope)]);
        setSelected(items => items.filter(id => id !== plan.id));
        published++;
      }
      setMessage(`Published ${published} plan(s).`);
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  };

  const release = async () => {
    if (!client) return;
    setBusy(true);
    try { await client.release(); onClient(client); setMessage("Editing rights released."); }
    catch (error) { setMessage(`Release failed: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const logout = async () => {
    if (!client) return;
    setBusy(true);
    try { await client.logout(); localStorage.removeItem("supermemo-plan-sync-username"); onDisconnect(); setDevices([]); setMessage("Signed out."); }
    catch (error) { localStorage.removeItem("supermemo-plan-sync-username"); onDisconnect(); setMessage(String(error)); }
    finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    if (!client) return;
    setBusy(true);
    try {
      await client.revoke(id);
      if (id === client.device.id) { onDisconnect(); setDevices([]); }
      else setDevices(await client.devices());
      setMessage("Device access revoked.");
    } catch (error) { setMessage(`Revoke failed: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const takeoverRequired = Boolean(currentLease && currentLease.expiresAt > Date.now() + serverClockOffset
    && currentLease.deviceId !== client?.device.id);

  return <Dialog title={tr("Sync server", "同步服务")} onClose={onClose} actions={<>
    <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{tr("Close", "关闭")}</button>
    {!client ? <button type="button" className="primary-button" disabled={busy || !enabled || !url.trim() || !username} onClick={() => void connect()}>{tr("Connect", "连接")}</button>
      : !client.lease ? <button type="button" className="primary-button" disabled={busy} onClick={() => {
        if (takeoverRequired && !window.confirm(tr("Take over editing from the other device? Its unsubmitted work will remain on that device as a draft.", "从另一台设备接管编辑权？未提交的修改将作为草稿保留在原设备上。"))) return;
        void connect(takeoverRequired);
      }}>{takeoverRequired ? tr("Take over editing", "接管编辑") : tr("Acquire editing", "获取编辑权")}</button>
        : <button type="button" className="primary-button" disabled={busy || !selected.length} onClick={() => void publish()}>{tr("Publish selected", "发布所选日程")}</button>}
  </>}>
    <label className="checkbox-label"><input type="checkbox" checked={enabled} disabled={busy}
      onChange={event => onEnabled(event.target.checked)} />{tr("Enable synchronization", "启用同步")}</label>
    {!client ? <>
      <label>{tr("Server URL", "服务器地址")}<input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://your-server.example" /></label>
      <button type="button" className="secondary-button" disabled={busy || !url.trim()} onClick={() => void testConnection()}>{tr("Test connection", "测试连接")}</button>
      <div className="field-row"><label>{tr("Username", "用户名")}<input value={username} onChange={event => setUsername(event.target.value)} /></label>
        <label>{tr("Password", "密码")}<input type="password" value={password} onChange={event => setPassword(event.target.value)} /></label></div>
      <label>{tr("Device name", "设备名称")}<input value={device} onChange={event => setDevice(event.target.value)} /></label>
    </> : <>
      <p className="dialog-message">{tr("Account:", "账号")} {client.username} · {tr("Device:", "设备")} {client.device.name} · {tr("Status:", "状态")} {notice(status)} · {tr("Pending:", "待同步")} {pendingCount}</p>
      {conflictCount > 0 && <button type="button" className="secondary-button conflict-link" disabled={busy}
        onClick={onConflicts}>{tr("Review sync conflicts", "查看同步冲突")} ({conflictCount})</button>}
      <p className="dialog-message">{tr("Last synchronized:", "上次同步")} {lastSyncAt ? new Date(lastSyncAt).toLocaleString() : tr("Not yet", "尚未同步")}</p>
      {currentLease?.expiresAt && currentLease.expiresAt > Date.now() + serverClockOffset ? <p className="dialog-message">{tr("Editing device:", "编辑设备")} {currentLease.deviceName ?? currentLease.deviceId}</p> : null}
      {!client.secureStorage ? <p className="dialog-message">{tr("System credential storage is unavailable; this login lasts for the current session only.", "系统凭据存储不可用，关闭应用后需要重新登录。")}</p> : null}
      {takeoverRequired ? <p className="dialog-message" role="alert">{tr("Another device currently has editing rights. Take over only after confirming that its work is safe.", "其他设备拥有编辑权，请确认其工作已保存再接管。")}</p> : null}
      {client.lease ? <div className="sync-list">{plans.filter(plan => plan.syncScope === undefined).map(plan => <label key={plan.id} className="checkbox-label">
        <input type="checkbox" checked={selected.includes(plan.id)} onChange={event => setSelected(items => event.target.checked ? [...items, plan.id] : items.filter(id => id !== plan.id))} />{plan.name}
      </label>)}</div> : null}
      {remoteCount ? <p className="dialog-message">{tr(`${remoteCount} synced plan(s) in this workspace.`, `当前工作区已同步 ${remoteCount} 份日程。`)}</p> : null}
      <div className="field-row">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void pull()}>{tr("Pull server plans", "拉取云端日程")}</button>
        {client.lease ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void release()}>{tr("Release editing", "释放编辑权")}</button> : null}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void logout()}>{tr("Sign out", "退出登录")}</button>
      </div>
      {devices.length ? <div className="sync-list">{devices.map(item => <div key={item.id} className="field-row"><span>{item.name}{item.id === client.device.id ? tr(" (current)", "（本机）") : ""}</span>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void revoke(item.id)}>{tr("Revoke", "撤销授权")}</button></div>)}</div> : null}
    </>}
    {message ? <p className="dialog-message" role="status">{notice(message)}</p> : null}
  </Dialog>;
}
