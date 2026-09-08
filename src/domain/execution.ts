import { computeSchedule } from "./schedule.js";
import { beginActivity } from "./operations.js";
import { sharedPlan, type SyncedPlan, type ExecutionSession, type ExecutionView } from "./syncModel.js";

function parts(epoch: number, timezone: string) {
  let values: Intl.DateTimeFormatPart[];
  try { values = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(epoch); }
  catch { throw new Error("INVALID_TIMEZONE"); }
  const p = Object.fromEntries(values.map(p => [p.type, p.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, clock: `${p.hour}:${p.minute}`, wall: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) };
}
export const zonedDate = (epoch: number, timezone: string) => parts(epoch, timezone).date;
export function dateBase(date: string) {
  const value = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== date) throw new Error("INVALID_DATE");
  return value;
}
// Civil-time scheduling: in an autumn fold choose the first occurrence; reject a
// nonexistent spring-gap boundary instead of silently shifting a task.
export function wallInstant(date: string, seconds: number, timezone: string): number {
  const target = dateBase(date) + Math.round(seconds * 1000);
  const offsets = new Set<number>();
  for (const delta of [-36, -12, 0, 12, 36]) {
    const sample = Math.floor((target + delta * 3600_000) / 1000) * 1000;
    offsets.add(parts(sample, timezone).wall - sample);
  }
  const candidates = [...offsets].map(offset => target - offset).filter(epoch => Math.abs(parts(epoch, timezone).wall - Math.floor(target / 1000) * 1000) < 1);
  if (!candidates.length) throw new Error("NONEXISTENT_LOCAL_TIME");
  return Math.min(...candidates);
}
export function executionView(plan: SyncedPlan | undefined, session: ExecutionSession | null, now: number): ExecutionView {
  const view: ExecutionView = { session, currentActivityId: null, serverTime: new Date(now).toISOString(), endsAt: null, conflicts: [] };
  if (!plan || !session) return view;
  try {
    const schedule = computeSchedule(plan);
    view.conflicts = schedule.conflicts;
    const end = wallInstant(session.planDate, schedule.endSeconds, session.timezone);
    view.endsAt = new Date(end).toISOString();
    if (session.status !== "running") return view;
    if (now >= end || plan.terminated || plan.archived) { view.session = { ...session, status: plan.terminated ? "terminated" : "completed" }; return view; }
    const row = schedule.rows.find(row => row.actLenSeconds > 0 && now >= wallInstant(session.planDate, row.startSeconds, session.timezone) && now < wallInstant(session.planDate, row.startSeconds + row.actLenSeconds, session.timezone));
    view.currentActivityId = row?.id ?? null;
  } catch (e) { view.conflicts = [e instanceof Error ? e.message : "SCHEDULE_CONFLICT"]; }
  return view;
}
export function beginExecution(plan: SyncedPlan, activityId: string, date: string, timezone: string, now: number): SyncedPlan {
  if (!plan.activities.some(a => a.id === activityId)) throw new Error("ACTIVITY_NOT_FOUND");
  const next = sharedPlan(beginActivity({ ...plan, terminated: false, archived: false, dayReview: undefined }, activityId, parts(now, timezone).clock));
  const schedule = computeSchedule(next);
  const row = schedule.rows.find(r => r.id === activityId)!;
  if (schedule.conflicts.length || row.actLenSeconds <= 0 || now < wallInstant(date, row.startSeconds, timezone) || now >= wallInstant(date, row.startSeconds + row.actLenSeconds, timezone)) throw new Error("SCHEDULE_CONFLICT");
  return next;
}
export function terminateExecution(plan: SyncedPlan, session: ExecutionSession, now: number): SyncedPlan {
  const schedule = computeSchedule(plan);
  const elapsed = (parts(now, session.timezone).wall - dateBase(session.planDate)) / 1000 - schedule.startSeconds;
  return { ...plan, hours: Math.min(plan.hours, Math.max(0, elapsed / 3600)), terminated: true };
}
