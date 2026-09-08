import { useEffect, useState } from "react";
import { Dialog } from "./Dialogs";
import { listPlanHistory, readPlanHistory, type PlanVersion } from "../platform/files";
import { parseSuperMemoPlan } from "../legacy/supermemoPlan";

export function VersionHistoryDialog({ path, onRestore, onClose }: {
  path: string; onRestore: (text: string) => void; onClose: () => void;
}) {
  const [versions, setVersions] = useState<PlanVersion[]>([]);
  const [selected, setSelected] = useState("");
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let disposed = false;
    void listPlanHistory(path).then((entries) => {
      if (!disposed) { setVersions(entries); setSelected(entries[0]?.id ?? ""); }
    }).catch((error) => { if (!disposed) setError(String(error)); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [path]);
  useEffect(() => {
    let disposed = false;
    setText(undefined);
    if (selected) void readPlanHistory(path, selected).then((value) => {
      if (!disposed) { setText(value); setError(""); }
    }).catch((error) => { if (!disposed) setError(String(error)); });
    return () => { disposed = true; };
  }, [path, selected]);
  const parsed = text === undefined ? undefined : parseSuperMemoPlan(text);
  const valid = parsed && !parsed.importErrors?.length;
  return <Dialog title="Version history" onClose={onClose} actions={<>
    <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
    <button type="button" className="primary-button" disabled={!valid} onClick={() => { if (text !== undefined) onRestore(text); }}>Restore draft</button>
  </>}>
    {loading ? <p className="dialog-message" role="status">Loading...</p> : versions.length ? <>
      <label>Saved versions<select size={5} value={selected} onChange={(event) => setSelected(event.target.value)}>
        {versions.map((version) => <option key={version.id} value={version.id}>{new Date(version.savedAt).toLocaleString()} ({version.bytes} B)</option>)}
      </select></label>
      {parsed ? <div className="history-preview"><table><thead><tr><th>Activity</th><th>Start</th><th>Length</th></tr></thead>
        <tbody>{parsed.activities.map((row) => <tr key={row.id}><td>{row.title}</td><td>{row.start ?? "-"}</td><td>{row.lengthMinutes}</td></tr>)}</tbody>
      </table></div> : null}
    </> : <p className="dialog-message">No saved versions.</p>}
    {error || parsed?.importErrors?.length ? <p className="dialog-message" role="alert">{error || parsed?.importErrors?.join(" ")}</p> : null}
  </Dialog>;
}
