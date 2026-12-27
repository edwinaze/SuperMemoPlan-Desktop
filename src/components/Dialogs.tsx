import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { tr } from "../platform/mobileLanguage";
import type { Activity, ComputedActivity } from "../domain/types";

interface DialogProps {
  title: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
}

export function Dialog({ title, wide, onClose, children, actions }: DialogProps) {
  const container = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const focusable = () => [...(container.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex='0']") ?? [])];
    if (!container.current?.contains(document.activeElement)) focusable()[0]?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
      if (event.key === "Tab") {
        const items = focusable();
        const first = items[0];
        const last = items.at(-1);
        if (!items.length) event.preventDefault();
        else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first?.focus();
        }
      }
    };
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={container} className={wide ? "dialog dialog-wide" : "dialog"} role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <header>
          <h2 id="dialog-title">{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} title={tr("Close","关闭")}><X size={16} /></button>
        </header>
        <div className="dialog-content">{children}</div>
        {actions ? <footer>{actions}</footer> : null}
      </section>
    </div>
  );
}

interface EditDialogProps {
  activity: Activity;
  onClose: () => void;
  onSave: (patch: Partial<Activity>) => void;
}

export function EditActivityDialog({ activity, onClose, onSave }: EditDialogProps) {
  const [title, setTitle] = useState(activity.title);
  const [length, setLength] = useState(activity.lengthMinutes.toString());
  const [start, setStart] = useState(activity.start ?? "");
  const [rigid, setRigid] = useState(activity.rigid);
  return (
    <Dialog
      title="Edit activity"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              onSave({ title: title.trim() || "Untitled", lengthMinutes: Math.max(0, Number(length) || 0), start: start.trim() || null, rigid });
              onClose();
            }}
          >Save</button>
        </>
      }
    >
      <label>Activity<input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <div className="field-row">
        <label>Length<input type="number" min="0" value={length} onChange={(event) => setLength(event.target.value)} /></label>
        <label>Start<input placeholder="HH:MM" value={start} onChange={(event) => setStart(event.target.value)} /></label>
      </div>
      <label className="checkbox-label"><input type="checkbox" checked={rigid} onChange={(event) => setRigid(event.target.checked)} />Rigid length</label>
    </Dialog>
  );
}

export function SplitDialog({ activity, onClose, onSplit }: { activity: Activity; onClose: () => void; onSplit: (minutes: number) => void }) {
  const [minutes, setMinutes] = useState(Math.max(1, Math.floor(activity.lengthMinutes / 2)).toString());
  const valid = Number.isInteger(Number(minutes)) && Number(minutes) > 0 && Number(minutes) < activity.lengthMinutes;
  return (
    <Dialog title="Split activity" onClose={onClose} actions={<><button type="button" className="secondary-button" onClick={onClose}>Cancel</button><button type="button" className="primary-button" disabled={!valid} onClick={() => { onSplit(Number(minutes)); onClose(); }}>Split</button></>}>
      <label>First part<input autoFocus type="number" min="1" max={activity.lengthMinutes - 1} value={minutes} onChange={(event) => setMinutes(event.target.value)} /></label>
    </Dialog>
  );
}

export function DelayDialog({ entries, delayed, lost, onClose }: { entries: Array<{ id: string; title: string; planned: number; actual: number; delta: number }>; delayed: number; lost: number; onClose: () => void }) {
  return (
    <Dialog title="Schedule delays" onClose={onClose}>
      <div className="report-summary"><span>Delayed <strong>{delayed} min</strong></span><span>Lost <strong>{lost} min</strong></span></div>
      <div className="report-table">
        {entries.map((entry) => <div key={entry.id}><strong className={entry.delta > 0 ? "positive" : entry.delta < 0 ? "negative" : ""}>{entry.delta > 0 ? "+" : ""}{entry.delta}</strong><span>{entry.title}</span><small>{entry.planned} → {entry.actual} min</small></div>)}
      </div>
    </Dialog>
  );
}

export function TotalsDialog({ groups, onClose }: { groups: Array<{ title: string; minutes: number; rows: ComputedActivity[] }>; onClose: () => void }) {
  return (
    <Dialog title="Activity totals" onClose={onClose}>
      <div className="report-table totals-table">
        {groups.map((group) => <div key={group.title}><strong>{group.minutes}</strong><span>{group.title}</span><small>{Math.floor(group.minutes / 60).toString().padStart(2, "0")}:{(group.minutes % 60).toString().padStart(2, "0")}</small></div>)}
      </div>
    </Dialog>
  );
}

export function ConfirmDialog({ title, message, confirmLabel, onClose, onConfirm }: { title: string; message: string; confirmLabel: string; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="button" className="primary-button" onClick={() => { onConfirm(); onClose(); }}>{confirmLabel}</button>
        </>
      }
    >
      <p className="dialog-message">{message}</p>
    </Dialog>
  );
}
