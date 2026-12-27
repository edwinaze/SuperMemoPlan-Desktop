import { useEffect, useState } from "react";
import { BookOpenCheck, CalendarDays, Check, ChevronRight, Clock3, Cloud, History,
  Languages, ListPlus, LockKeyhole, Pencil, Plus, Redo2, Settings, Undo2 } from "lucide-react";
import { addActivityAfter, deleteActivity, moveActivity, updateActivity } from "../domain/operations";
import { createId, formatClock, formatDuration } from "../domain/time";
import { reviewStats } from "../domain/dayReview";
import type { Activity, DayReview, PlanDocument, ScheduleResult } from "../domain/types";
import { languageKey, notice, phoneLanguage, tr } from "../platform/mobileLanguage";
import { Dialog } from "./Dialogs";
import { DayStrip, PhoneTasks } from "./PhoneSchedule";
import { PhoneTime } from "./PhoneTime";
import { PhonePlanMenu, Celebration } from "./PhonePlanMenu";
import { PhoneAlertSettings, useTaskReminders } from "./PhoneAlerts";
import type { ExecutionSession } from "../domain/syncModel";
import "./mobile.css";

type Props = {
  plans: PlanDocument[]; plan: PlanDocument; schedule: ScheduleResult; editable: boolean;
  session?: ExecutionSession; clockOffset: number; celebration: number;
  current?: string | null; message: string; status: string; now: number;
  pending: number; conflictCount: number;
  select: (id: string) => void; switchPlan: (id: string) => void;
  change: (next: PlanDocument) => void;
  create: () => void; undo?: () => void; redo?: () => void; history?: () => void;
  begin: (id: string) => void; review?: () => void; sync: () => void; conflicts: () => void;
  preview?: DayReview; previewFailed: boolean; saveReview: (value: DayReview) => Promise<void>; clearPreview: () => void;
};

type Tab = "schedule" | "review" | "settings";
export const defaultPhoneMinutes = 30;
const durations = [defaultPhoneMinutes, 60, 120, 150];

function Editor({ task, start, patch, close }: {
  task: Activity; start: number; patch: (change: Partial<Activity>) => void; close: () => void;
}) {
  const [clock, setClock] = useState(false);
  const [custom, setCustom] = useState(false);
  const otherDuration = !durations.includes(task.lengthMinutes);
  const [minutes, setMinutes] = useState(String(task.lengthMinutes || ""));
  const valid = !custom || (minutes.trim() !== "" && Number(minutes) >= 0 && Number(minutes) <= 1440);
  const finish = <button className="primary-button" disabled={!valid} onClick={close}><Check/>{tr("Done","完成")}</button>;
  const name = tr("Activity name", "任务名称");
  return <Dialog title={clock ? tr("Time","时间") : tr("Activity","编辑任务")}
    onClose={clock ? () => setClock(false) : close} actions={clock ? undefined : finish}>
    {clock ? <PhoneTime initial={task.start ?? formatClock(start)} cancel={() => setClock(false)}
      done={value => { patch({start: value}); setClock(false); }}/> : <>
      <label>{name}<input value={task.title} maxLength={1000} onFocus={e => e.target.select()}
        onChange={e => patch({title:e.target.value})}/></label>
      <div className="phone-time-field">
        <button onClick={() => setClock(true)}><Clock3/>{tr("Start time","开始时间")}
          <strong>{task.start ?? tr("Flexible","自动安排")}</strong><ChevronRight/></button>
        {task.start && <button onClick={() => patch({start:null})}>{tr("Clear","清除")}</button>}
      </div>
      <div className="phone-presets" role="group" aria-label={tr("Duration","时长")}>
        <span>{tr("Minutes","时长（分钟）")}</span>
        {durations.map(n => <button key={n} aria-pressed={!custom && task.lengthMinutes === n}
          onClick={() => { setCustom(false); patch({lengthMinutes:n}); }}>{n}</button>)}
        <button aria-pressed={custom || otherDuration} onClick={() => {
          if (!custom) setMinutes(String(task.lengthMinutes || ""));
          setCustom(true);
        }}>{tr("Custom","自定义")}{otherDuration && !custom && <small>{task.lengthMinutes}</small>}</button>
      </div>
      {custom && <label>{tr("Minutes","自定义分钟数")}<input type="number" autoFocus onFocus={e => e.target.select()}
        min="0" max="1440" inputMode="numeric" value={minutes} onChange={e => {
          const next = e.target.value;
          setMinutes(next);
          if (next && Number(next) >= 0 && Number(next) <= 1440) patch({lengthMinutes:Number(next)});
        }}/>{!valid && tr("Enter 0 to 1440 minutes","请输入 0 到 1440 分钟")}</label>}
      <label className="checkbox-label"><input type="checkbox" checked={task.rigid}
        onChange={e => patch({rigid:e.target.checked})}/>{tr("Keep duration fixed","固定时长")}</label>
    </>}
  </Dialog>;
}

function Review({ review, saved, readonly, busy, submit, update }: {
  review: DayReview; saved: boolean; readonly: boolean; busy: boolean;
  submit: () => void; update: (draft: DayReview) => void;
}) {
  const stats = reviewStats(review);
  const patch = (index: number, value: Partial<DayReview["rows"][number]>) =>
    update({...review, rows: review.rows.map((row,i) => i === index ? {...row, ...value} : row)});
  return <section className="phone-review">
    <div className="review-numbers">{[[tr("Planned","计划"),stats.plannedMinutes], [tr("Actual","实际"),stats.actualMinutes],
      [tr("Over","超时"),stats.delayedMinutes], [tr("Shortened","缩短"),stats.lostMinutes]].map(([label,n]) =>
      <div key={label}><small>{label}</small><strong>{formatDuration(Number(n) * 60)}</strong></div>)}</div>
    <p>{saved ? tr("Saved review","已保存的复盘") : tr("Saving ends the schedule at the time below.","保存后将按以下时间结束日程。")}
      {" · "}{new Date(review.endedAt).toLocaleString(phoneLanguage() === "zh" ? "zh-CN" : "en")}</p>
    <label>{tr("Day summary","今日总结")}<textarea rows={3} maxLength={10000} disabled={readonly || busy}
      value={review.summary} onChange={e => update({...review, summary:e.target.value})}/></label>
    <h3>{tr("Activity notes","任务记录")}</h3>
    {review.rows.map((row,i) => <div key={row.activityId} className="review-item">
      <label><input type="checkbox" checked={row.include} disabled={readonly || busy} onChange={e=>patch(i,{include:e.target.checked})}/>
        <b>{row.title}</b><span>{row.plannedMinutes} → {row.actualMinutes} {tr("min","分钟")}</span></label>
      {row.include && <textarea maxLength={5000} disabled={readonly || busy} value={row.note}
        placeholder={tr("Add a note","记录原因或感想")} aria-label={tr("Notes","备注")+" "+row.title}
        onChange={e => patch(i,{note:e.target.value})}/>}
    </div>)}
    {!readonly && <button className="save-review" disabled={busy} onClick={submit}>
      {busy ? tr("Saving…","保存中…") : saved ? tr("Save review","保存复盘") : tr("Save review and end day","保存复盘并结束日程")}</button>}
  </section>;
}

export function MobilePlanner(p: Props) {
  const {plan, schedule, editable} = p;
  const [tab,setTab] = useState<Tab>("schedule");
  const [language,setLanguage] = useState(phoneLanguage);
  const [editing,setEditing] = useState<string>();
  const [deleting,setDeleting] = useState<string>();
  const [panel,setPanel] = useState(false);
  useTaskReminders(plan, p.session, p.clockOffset);
  const [draft,setDraft] = useState<DayReview>();
  const [busy,setBusy] = useState(false);
  const task = plan.activities.find(item => item.id === editing);
  const removal = plan.activities.find(item => item.id === deleting);
  const current = plan.terminated ? null : p.current;
  const planned = plan.activities.reduce((sum, item) => sum + item.lengthMinutes, 0);
  const status = p.conflictCount ? tr(p.conflictCount+" conflicts",p.conflictCount+" 项冲突")
    : p.pending ? tr(p.pending+" pending",p.pending+" 项待同步") : notice(p.status);
  useEffect(() => { document.documentElement.lang = language === "zh" ? "zh-CN" : "en"; }, [language]);
  useEffect(() => { if (!editable) { setEditing(undefined); setPanel(false); setDeleting(undefined); } }, [editable]);
  const add = () => {
    const id = createId();
    const next = addActivityAfter(plan, plan.activities.at(-1)?.id, id);
    p.change(updateActivity(next,id,{title:tr("New activity","新任务"), lengthMinutes:defaultPhoneMinutes}));
    p.select(id);
    setEditing(id);
  };
  const choose = (next: Tab) => {
    if (tab === next || busy) return;
    setTab(next);
    p.clearPreview();
    if (next === "review") p.review?.();
  };
  // Keep notes across tab switches, but always use the latest schedule snapshot.
  const notes = new Map(draft?.rows.map(row => [row.activityId, row]));
  const review = p.preview && draft ? {...p.preview, summary:draft.summary, rows:p.preview.rows.map(r => {
    const old = notes.get(r.activityId);
    return old ? {...r, include:old.include, note:old.note} : r;
  })} : p.preview ?? plan.dayReview;
  const submit = async () => {
    if (!review || busy || !p.preview) return;
    setBusy(true);
    try { await p.saveReview({...review,updatedAt:new Date().toISOString()}); }
    finally { setBusy(false); }
  };
  useEffect(() => { setDraft(undefined); }, [plan.dayReview]);
  const close = () => setPanel(false);
  return <>
    <header className="phone-head">
      <div className="phone-line">
        <strong><span className="phone-mark">S</span>SuperMemo Plan</strong>
        <span className="phone-cloud"><Cloud/>{status}</span>
      </div>
      {tab === "schedule" ? <>
        <div className="phone-line">
          <PhonePlanMenu plan={plan} plans={p.plans} switchPlan={p.switchPlan}/>
          <button disabled={!editable} onClick={() => setPanel(true)} aria-label={tr("Plan settings","编辑日程")}><Pencil/></button>
          <button onClick={p.create} aria-label={tr("New plan","新建日程")}><Plus/></button>
        </div>
        <div className="phone-stats"><span>{plan.activities.length} {tr("activities","项任务")}</span>
          <span>{formatDuration(planned * 60)} {tr("planned","计划时长")}</span>
          <span>{plan.hours} {tr("h available","小时可用")}</span></div>
        <DayStrip schedule={schedule} now={p.now} current={current}/>
      </> : <h2>{tab === "review" ? tr("Review","复盘") : tr("Settings","设置")}</h2>}
    </header>
    <section className="phone-scroll" key={tab} role="tabpanel">
      {tab === "schedule" && <>
        <div className="phone-line phone-label">
          <strong>{tr("Schedule","日程")}</strong>
          {!editable && <span><LockKeyhole size={13}/>{plan.terminated ? tr("Ended","已结束") : tr("Read only","只读")}</span>}
          <button aria-label={tr("Undo","撤销")} disabled={!p.undo || !editable} onClick={p.undo}><Undo2/></button>
          <button aria-label={tr("Redo","重做")} disabled={!p.redo || !editable} onClick={p.redo}><Redo2/></button>
        </div>
        <PhoneTasks begin={p.begin} schedule={schedule} current={current} editable={editable}
          edit={id => { p.select(id); setEditing(id); }}
          move={(id,target) => p.change(moveActivity(plan,id,target))}
          remove={setDeleting}/>
        {editable && <button className="phone-add" onClick={add}><ListPlus/>{tr("Add activity","添加任务")}</button>}
      </>}
      {tab === "settings" && <div className="phone-settings">
        <label><Languages/>{tr("Language","语言")}
          <select aria-label={tr("Language","语言")} value={language} onChange={e => {
            localStorage.setItem(languageKey, e.target.value); setLanguage(phoneLanguage());
          }}><option value="zh">简体中文</option><option value="en">English</option></select></label>
        <PhoneAlertSettings/>
        <button aria-label={tr("Sync","同步")} onClick={p.sync}><Cloud/>{tr("Sync","同步")}<small>{status}</small><ChevronRight/></button>
        <button aria-label={tr("History","云端历史")} disabled={!p.history} onClick={p.history}><History/>{tr("History","云端历史")}
          <small>{p.history ? plan.name : tr("Connect a synced plan first","需先连接并同步日程")}</small><ChevronRight/></button>
        {p.conflictCount > 0 && <button onClick={p.conflicts}>{tr("Resolve conflicts","处理同步冲突")}<ChevronRight/></button>}
        <p>{tr("Swipe right and release to start. Swipe left to edit or delete. Hold and drag to reorder.","右滑任务后松手开始，左滑可修改或删除，长按后上下拖动可调整顺序。")}</p>
      </div>}
      {tab === "review" && <>
        <h3>{plan.name}</h3>
        {review ? <Review review={review} saved={!!plan.dayReview} readonly={!p.preview || !p.review} busy={busy}
          update={setDraft} submit={submit}/> : p.previewFailed && p.review
          ? <button className="phone-add" onClick={p.review}>{tr("Retry opening review","重新打开复盘")}</button>
          : <p>{p.review ? tr("Preparing the review…","正在准备复盘…")
          : tr("Start this plan with editing rights to review it.","请先取得编辑权并开始执行此日程，再进行复盘。")}</p>}
        {review && !p.preview && p.review && <button className="phone-add" onClick={p.review}>{tr("Edit review","修改复盘")}</button>}
      </>}
    </section>
    <footer className="phone-bottom">
      <output>{notice((tab === "schedule" && !p.celebration && schedule.conflicts[0]) || p.message)}</output>
      <nav>
        <div role="tablist">{([["schedule",tr("Schedule","日程"),CalendarDays],["review",tr("Review","复盘"),BookOpenCheck],
          ["settings",tr("Settings","设置"),Settings]] as const).map(([id,label,Icon]) =>
          <button key={id} role="tab" aria-selected={id===tab} disabled={busy} onClick={() => choose(id)}><Icon/>{label}</button>)}</div>

      </nav>
    </footer>
    {p.celebration > 0 && <Celebration key={p.celebration}/>}
    {editable && removal && <Dialog title={tr("Delete this activity?","删除此任务？")} onClose={() => setDeleting(undefined)}
      actions={<>
        <button className="secondary-button" onClick={() => setDeleting(undefined)}>{tr("Cancel","取消")}</button>
        <button className="phone-delete" onClick={() => {
          p.change(deleteActivity(plan,removal.id));
          setDeleting(undefined);
        }}>{tr("Delete","删除")}</button>
      </>}>
      <strong className="phone-delete-title">{removal.title || tr("Untitled activity","未命名任务")}</strong>
    </Dialog>}
    {editable && task && <Editor key={task.id} task={task} start={schedule.rows.find(r => r.id === task.id)?.startSeconds ?? 0}
      patch={patch => p.change(updateActivity(plan,task.id,patch))} close={() => setEditing(undefined)}/>}
    {panel && <Dialog title={tr("Plan settings","编辑日程")} onClose={close}
      actions={<button className="primary-button" onClick={close}>{tr("Done","完成")}</button>}>
        <label>{tr("Plan name","日程名称")}<input maxLength={300} defaultValue={plan.name}
          onChange={e => { if (e.target.value.trim()) p.change({...plan,name:e.target.value}); }}/></label>
        <label>{tr("Hours available","可用小时数")}<input type="number" min={0} max={48} step={0.25}
          value={plan.hours} onChange={e => p.change({...plan,hours:Math.max(0,Math.min(48,Number(e.target.value)))})}/></label>
    </Dialog>}
  </>;
}
