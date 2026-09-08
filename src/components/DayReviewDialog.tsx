import { useState } from "react";
import { Dialog } from "./Dialogs";
import { reviewStats } from "../domain/dayReview";
import type { DayReview, PlanDocument } from "../domain/types";

function formatClock(seconds: number): string {
  const minutes = ((Math.round(seconds / 60) % 1440) + 1440) % 1440;
  return `${Math.floor(minutes / 60).toString().padStart(2, "0")}:${(minutes % 60).toString().padStart(2, "0")}`;
}

export function DayReviewDialog({ plan, review, existing, onClose, onSubmit }: {
  plan: PlanDocument;
  review: DayReview;
  existing?: boolean;
  onClose: () => void;
  onSubmit: (review: DayReview) => Promise<void>;
}) {
  const [step, setStep] = useState<"preview" | "notes">("preview");
  const [draft, setDraft] = useState<DayReview>(() => structuredClone(review));
  const [busy, setBusy] = useState(false);
  const stats = reviewStats(draft);
  const title = existing ? "Edit day review" : "End day review";
  const updateRow = (activityId: string, patch: Partial<DayReview["rows"][number]>) => {
    setDraft((current) => ({ ...current, rows: current.rows.map((row) => row.activityId === activityId ? { ...row, ...patch } : row) }));
  };
  const submit = async () => {
    setBusy(true);
    try { await onSubmit({ ...draft, updatedAt: new Date().toISOString() }); }
    finally { setBusy(false); }
  };
  return <Dialog title={title} onClose={busy ? () => undefined : onClose} actions={
    step === "preview" ? <>
      <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy} onClick={() => setStep("notes")}>Continue to notes</button>
    </> : <>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => setStep("preview")}>Back</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy} onClick={() => void submit()}>{busy ? "Saving…" : "Save review"}</button>
    </>
  }>
    {step === "preview" ? <>
      <p className="dialog-message">{existing ? "Review the saved end-of-day snapshot." : "The schedule will end at the recorded time below. Check the differences before writing explanations."}</p>
      <div className="review-meta"><span>Date <strong>{draft.planDate}</strong></span><span>Ended <strong>{draft.endedAt}</strong></span><span>Timezone <strong>{draft.timezone}</strong></span></div>
      <div className="report-summary"><span>Plan length <strong>{Math.round(plan.hours * 60)} min</strong></span><span>Planned tasks <strong>{stats.plannedMinutes} min</strong></span><span>Actual <strong>{stats.actualMinutes} min</strong></span><span>Over <strong>{stats.delayedMinutes} min</strong></span><span>Shortened <strong>{stats.lostMinutes} min</strong></span></div>
      <div className="review-table">
        <div className="review-row review-header"><span>Review</span><span>Task</span><span>Planned</span><span>Actual</span><span>Delta</span><span>Start</span></div>
        {draft.rows.map((row) => <label className={`review-row${row.deltaMinutes ? " has-delta" : ""}`} key={row.activityId}>
          <input type="checkbox" aria-label={`Include ${row.title}`} checked={row.include} disabled={busy} onChange={(event) => updateRow(row.activityId, { include: event.target.checked })} />
          <span title={row.title}>{row.title}</span><span>{row.plannedMinutes}</span><span>{row.actualMinutes}</span><strong className={row.deltaMinutes > 0 ? "positive" : row.deltaMinutes < 0 ? "negative" : ""}>{row.deltaMinutes > 0 ? "+" : ""}{row.deltaMinutes}</strong><span>{formatClock(row.startSeconds)}</span>
        </label>)}
      </div>
    </> : <>
      <p className="dialog-message">Add an explanation to each selected task and write a summary for the day.</p>
      <div className="review-notes">
        {draft.rows.filter((row) => row.include).map((row) => <label key={row.activityId}> <span>{row.title} <small>{row.plannedMinutes} → {row.actualMinutes} min</small></span><textarea aria-label={`Note for ${row.title}`} value={row.note} disabled={busy} onChange={(event) => updateRow(row.activityId, { note: event.target.value })} rows={2} /></label>)}
        {!draft.rows.some((row) => row.include) ? <p className="dialog-message">No tasks selected. You can go back and select any task.</p> : null}
      </div>
      <label>Day summary<textarea aria-label="Day summary" value={draft.summary} disabled={busy} onChange={(event) => setDraft((current) => ({ ...current, summary: event.target.value }))} rows={4} /></label>
    </>}
  </Dialog>;
}
