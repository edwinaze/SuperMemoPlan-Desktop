import { useEffect, useState } from "react";
import { AlarmClock, Bell, ChevronRight } from "lucide-react";
import { alarmDate, atLocalTime, dateKey } from "../domain/alarms";
import { wallInstant } from "../domain/execution";
import { computeSchedule } from "../domain/schedule";
import type { ExecutionSession } from "../domain/syncModel";
import { formatClock } from "../domain/time";
import type { PlanDocument } from "../domain/types";
import { phoneLanguage, tr } from "../platform/mobileLanguage";

interface AlertBridge {
  status(): "enabled" | "disabled" | "muted";
  exact(): boolean;
  settings(alarms: boolean): void;
  schedule(json: string, zh: boolean): void;
}

function bridge() {
  return (window as Window & { PlanAlerts?: AlertBridge }).PlanAlerts;
}

export function notificationItems(plan: PlanDocument, now: Date, session?: ExecutionSession, offset = 0) {
  if (plan.terminated || plan.archived) return [];
  const remote = session?.planId === plan.id ? session : undefined;
  if (remote && remote.status !== "running") return [];
  const schedule = computeSchedule(plan);
  const date = remote?.planDate ?? alarmDate(plan, now);
  const instant = (seconds: number) => remote
    ? wallInstant(date, seconds, remote.timezone) - offset : atLocalTime(date, seconds);
  const items = schedule.rows.flatMap((row, i) => {
    if (row.actLenSeconds <= 0) return [];
    const endSeconds = Math.min(schedule.rows[i+1]?.startSeconds ?? schedule.endSeconds, schedule.endSeconds);
    try {
      const at = instant(row.startSeconds), end = instant(endSeconds);
      if (end <= at || at <= now.getTime()) return [];
      return [{ at: Math.round(at), end: Math.round(end), title: row.title.slice(0, 200),
        time: formatClock(row.startSeconds) + " – " + formatClock(endSeconds) }];
    } catch { return []; } // A local time may not exist during a daylight saving transition.
  });
  return items.sort((a,b) => a.at - b.at);
}

export function useTaskReminders(plan: PlanDocument, session?: ExecutionSession, offset = 0) {
  const day = dateKey(new Date());
  const zh = phoneLanguage() === "zh";
  useEffect(() => {
    const api = bridge();
    if (!api) return;
    const items = notificationItems(plan, new Date(), session, offset);
    api.schedule(JSON.stringify({ id: plan.id, name: plan.name, zh, items }), zh);
  }, [plan, day, session, offset, zh]);
}

export function PhoneAlertSettings() {
  const api = bridge();
  const read = () => ({ status: api?.status(), exact: api?.exact() });
  const [permissions, setPermissions] = useState(read);
  useEffect(() => {
    const refresh = () => setPermissions(read());
    window.addEventListener("alertpermissions", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("alertpermissions", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [api]);
  if (!api) return null;
  return <>
    <button onClick={() => api.settings(false)}><Bell/>{tr("Task notifications","任务通知")}
      <small className={permissions.status === "enabled" ? "permitted" : "blocked"}>
        {permissions.status === "enabled" ? tr("Allowed","已允许") : permissions.status === "muted"
          ? tr("Channel off","通知渠道已关闭") : tr("Not allowed","未允许")}</small><ChevronRight/></button>
    <button onClick={() => api.settings(true)}><AlarmClock/>{tr("Exact alarms","准时提醒")}
      <small className={permissions.exact ? "permitted" : "blocked"}>
        {permissions.exact ? tr("Allowed","已允许") : tr("May be delayed","可能延迟")}</small><ChevronRight/></button>
    <p>{tr("Alerts follow the selected plan. Tap a permission to change it in Android settings.",
      "按当前所选日程提醒任务切换。点上方权限可前往系统设置修改。")}</p>
  </>;
}
