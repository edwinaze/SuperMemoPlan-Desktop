import { notice, tr } from "../platform/mobileLanguage";
import { useEffect, useState } from "react";
import type { PlanDocument } from "../domain/types";
import { syncFingerprint, type ServerPlan } from "../domain/syncModel";
import type { SyncClient } from "../platform/sync";
import type { PlanConflict } from "../platform/syncStore";
import { Dialog } from "./Dialogs";

type Revision = { id: string; version: number; savedAt: string };
export type CloudChoice = "server" | "local" | "both" | "restore" | "copy";
export type CloudAction = {
  choice: CloudChoice;
  head: ServerPlan;
  candidate: PlanDocument;
  conflict?: PlanConflict;
  revision?: Revision;
};

function Comparison({ left, right, label }: { left: PlanDocument; right: ServerPlan; label: string }) {
  const rows: [string, string | undefined, string | undefined][] = [];
  const add = (name: string, read: (plan: PlanDocument) => string | undefined) =>
    rows.push([name, read(left), read(right)]);
  add(tr("Plan", "日程"), plan => plan.name);
  add(tr("Duration", "时长"), plan => `${plan.hours} ${tr("h", "小时")}`);
  add(tr("Status", "状态"), plan => [plan.terminated && tr("Ended", "已结束"), plan.archived && tr("Archived", "已归档")].filter(Boolean).join(", ") || tr("Open", "进行中"));
  const count = Math.max(left.activities.length, right.activities.length);
  for (let i = 0; i < count; i++) {
    add(`${tr("Task", "任务")} ${i + 1}`, plan => {
      const row = plan.activities[i];
      return row && `${row.title}\n${row.start ?? tr("Flexible", "灵活")} · ${row.lengthMinutes} ${tr("min", "分钟")}${row.rigid ? tr(" · Rigid", " · 固定时长") : ""}`;
    });
  }
  if (left.dayReview || right.dayReview) {
    add(tr("Review date", "复盘日期"), plan => plan.dayReview?.planDate);
    add(tr("Ended", "已结束"), plan => plan.dayReview && `${plan.dayReview.endedAt} · ${plan.dayReview.timezone}`);
    add(tr("Summary", "总结"), plan => plan.dayReview?.summary);
    const notes = Math.max(left.dayReview?.rows.length ?? 0, right.dayReview?.rows.length ?? 0);
    for (let i = 0; i < notes; i++) {
      add(`${tr("Review", "复盘")} ${i + 1}`, plan => {
        const row = plan.dayReview?.rows[i];
        return row && `${row.title} · ${row.actualMinutes} / ${row.plannedMinutes} ${tr("min", "分钟")}${row.include ? tr(" · Included", " · 已选中") : ""}\n${row.note}`;
      });
    }
  }
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const differences = rows.filter(([, a, b]) => a !== b);
  return <>
    {differences.length > 0 && <label className="checkbox-label">
      <input type="checkbox" checked={differencesOnly} onChange={event => setDifferencesOnly(event.target.checked)} />
      {tr("Show differences only", "仅显示差异")} ({differences.length})
    </label>}
    <div className="cloud-comparison">
    <table>
      <thead><tr><th>{tr("Field", "字段")}</th><th>{label}</th><th>{tr("Server", "云端")} v{right.version}</th></tr></thead>
      <tbody>{(differencesOnly ? differences : rows).map(([name, a, b]) => <tr key={name} className={a !== b ? "changed" : ""}>
        <th scope="row">{name}</th><td>{a ?? "—"}</td><td>{b ?? "—"}</td>
      </tr>)}</tbody>
    </table>
    </div>
  </>;
}

const actions: Record<CloudChoice, [string, string]> = {
  server: ["Keep server", "Discard this conflicting local draft and keep the server version."],
  both: ["Keep both", "Keep the server version and save this draft as a separate local plan."],
  local: ["Keep local", "Publish the local draft as a new version. The previous server version will remain in history."],
  restore: ["Restore version", "Publish the selected revision as a new version. The current server version will remain in history."],
  copy: ["Open as local copy", "Create a separate local plan from the selected revision."],
};

export function CloudVersionsDialog({ client, plan, conflicts, onApply, onClose }: {
  client: SyncClient;
  plan?: PlanDocument;
  conflicts: PlanConflict[];
  onApply: (action: CloudAction) => Promise<void>;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<Revision[]>();
  const [selection, setSelection] = useState("");
  const [preview, setPreview] = useState<{ key: string; candidate: PlanDocument; head: ServerPlan }>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [confirm, setConfirm] = useState<CloudChoice>();
  const [busy, setBusy] = useState(false);
  const conflict = plan ? undefined : conflicts.find(item => item.requestId === selection) ?? conflicts[0];
  const revision = versions?.find(item => item.id === selection) ?? versions?.[0];
  const id = plan?.id ?? conflict?.planId;
  const key = conflict?.requestId ?? revision?.id;

  useEffect(() => {
    if (!plan) return;
    let disposed = false;
    setVersions(undefined);
    void client.history(plan.id).then(list => {
      if (!disposed) setVersions(list);
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, [client, plan?.id, reload]);

  useEffect(() => {
    if (!id || !key) return;
    let disposed = false;
    setPreview(undefined);
    setConfirm(undefined);
    void Promise.all([client.plan(id), conflict?.plan ?? client.historyBody(id, key)]).then(([head, candidate]) => {
      if (disposed) return;
      if (head.id !== id || candidate.id !== id) throw new Error("Unexpected plan ID");
      setPreview({ key, candidate, head });
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, [client, id, key, reload]);

  const shown = preview?.key === key ? preview : undefined;
  const identical = shown && syncFingerprint(shown.candidate) === syncFingerprint(shown.head);
  const changed = plan && shown && (plan.syncVersion ?? 0) > shown.head.version;
  const blocked = !client.lease ? "Acquire editing rights to publish changes."
    : changed ? "The server version changed. Refresh before restoring."
    : plan && conflicts.some(item => item.planId === plan.id) ? "Resolve this plan’s sync conflicts before restoring."
    : plan && plan.syncConfirmed !== syncFingerprint(plan) ? "Wait for this plan’s edits to sync before restoring."
    : shown?.candidate.terminated && !shown.head.terminated ? "Keep a local copy of this review. End the active day from the plan menu."
    : shown?.head.terminated && !shown.candidate.terminated ? "The server plan has ended. Its earlier schedule is available as a local copy."
    : identical ? "The two versions are identical." : "";
  const run = async (choice: CloudChoice) => {
    if (!shown || busy) return;
    setBusy(true);
    setError("");
    try {
      await onApply({ choice, head: shown.head, candidate: shown.candidate, revision, conflict });
    } catch (reason) {
      setConfirm(undefined);
      const code = reason instanceof Error ? reason.message : String(reason);
      setError(code === "VERSION_CONFLICT" ? "The server changed. Refresh and compare again."
        : code === "PLAN_TERMINATED" ? "This plan has ended. Its schedule is frozen. You can keep a local copy."
        : code === "LEASE_EXPIRED" ? "Editing rights expired. Acquire them in Sync server."
        : code === "NOT_FOUND" ? "This version is no longer available. Refresh the list." : code);
    } finally { setBusy(false); }
  };
  const choices: CloudChoice[] = plan ? ["copy", "restore"] : ["server", "both", "local"];
  const close = () => { if (!busy) onClose(); };
  const select = (value: string) => { setSelection(value); setError(""); setConfirm(undefined); };
  return <Dialog wide title={plan ? tr("Cloud history", "云端历史") : tr("Sync conflicts", "同步冲突")} onClose={close} actions={<>
    <button className="secondary-button" disabled={busy} onClick={() => confirm ? setConfirm(undefined) : close()}>
      {confirm ? tr("Back", "返回") : tr("Close", "关闭")}
    </button>
    {confirm ? <button className="primary-button" disabled={busy || Boolean(blocked && (confirm === "restore" || confirm === "local"))}
      onClick={() => void run(confirm)}>{tr("Confirm ", "确认")}{notice(actions[confirm][0]).toLowerCase()}</button>
      : choices.map(choice => <button key={choice} className={choice === "restore" || choice === "local" ? "primary-button" : "secondary-button"}
        disabled={busy || !shown || Boolean(blocked && (choice === "restore" || choice === "local"))}
        onClick={() => choice === "copy" || choice === "both" ? void run(choice) : setConfirm(choice)}>
        {notice(actions[choice][0])}
      </button>)}
  </>}>
    <div className="cloud-picker">
      <label>{plan ? tr("Cloud version", "云端版本") : tr("Conflicting draft", "冲突草稿")}
        <select value={key ?? ""} disabled={busy || !key} onChange={event => select(event.target.value)}>
          {plan ? versions?.map(item => <option key={item.id} value={item.id}>v{item.version} · {new Date(item.savedAt).toLocaleString()}</option>)
            : conflicts.map(item => <option key={item.requestId} value={item.requestId}>{item.plan.name} · {new Date(item.createdAt).toLocaleString()}</option>)}
        </select>
      </label>
      <button className="secondary-button" disabled={busy} onClick={() => {
        setPreview(undefined); setError(""); setConfirm(undefined); setReload(value => value + 1);
      }}>{tr("Refresh", "刷新")}</button>
    </div>
    {shown && <Comparison key={shown.key} left={shown.candidate} right={shown.head}
      label={conflict ? `${tr("Local · from", "本机 · 基于")} v${conflict.baseVersion}` : `${tr("History", "历史")} v${revision?.version}`} />}
    {error ? <p className="dialog-message status-warning" role="alert">{notice(error)}</p>
      : !shown ? <p className="dialog-message" role="status">{plan && versions?.length === 0 ? tr("No earlier cloud versions.", "暂无历史版本。") : tr("Loading…", "正在加载…")}</p>
      : confirm ? <p className="dialog-message" role="alert">{notice(actions[confirm][1])}</p>
      : blocked ? <p className="dialog-message">{notice(blocked)}</p> : null}
  </Dialog>;
}
