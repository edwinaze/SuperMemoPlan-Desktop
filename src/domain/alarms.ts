import { computeSchedule } from "./schedule";
import type { PlanDocument } from "./types";

export const alarmSounds = [
  { id: "ding", label: "Ding" }, { id: "chime", label: "Chime" },
  { id: "bell", label: "Bell" }, { id: "beep", label: "Beep" },
] as const;
export type AlarmSound = typeof alarmSounds[number]["id"];
export interface AlarmSettings {
  enabled: boolean;
  planId: string;
  date: string;
  sound: AlarmSound;
  volume: number;
  notifications: boolean;
}
export interface AlarmEvent { id: string; title: string; planName: string; at: number; end: number }
export const defaultAlarmSettings: AlarmSettings = {
  enabled: false, planId: "", date: "", sound: "chime", volume: 0.6, notifications: true,
};
export const dateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function atLocalTime(day: string, seconds: number): number {
  const [year, month, date] = day.split("-").map(Number);
  const whole = Math.floor(seconds);
  return new Date(year, month - 1, date, 0, 0, whole, Math.round((seconds - whole) * 1000)).getTime();
}

export function alarmDate(plan: PlanDocument, now = new Date()): string {
  const schedule = computeSchedule(plan);
  const today = dateKey(now);
  if (now.getTime() < atLocalTime(today, schedule.startSeconds)) {
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (now.getTime() < atLocalTime(dateKey(yesterday), schedule.endSeconds)) return dateKey(yesterday);
  }
  return today;
}

export function buildAlarmEvents(plan: PlanDocument | undefined, settings: AlarmSettings): AlarmEvent[] {
  if (!plan || !settings.enabled || plan.archived || plan.terminated || !/^\d{4}-\d{2}-\d{2}$/.test(settings.date)) return [];
  const schedule = computeSchedule(plan);
  return schedule.rows.flatMap((row, index) => {
    const endSeconds = Math.min(schedule.rows[index + 1]?.startSeconds ?? schedule.endSeconds, schedule.endSeconds);
    if (endSeconds <= row.startSeconds || row.actLenSeconds <= 0) return [];
    return [{ id: `${plan.id}:${settings.date}:${row.id}`, title: row.title, planName: plan.name,
      at: atLocalTime(settings.date, row.startSeconds), end: atLocalTime(settings.date, endSeconds) }];
  });
}

export function decodeAlarmSettings(value: unknown): AlarmSettings {
  const settings = value as AlarmSettings | null;
  if (!settings || typeof settings.enabled !== "boolean" || typeof settings.planId !== "string"
    || typeof settings.date !== "string" || typeof settings.notifications !== "boolean"
    || !alarmSounds.some((sound) => sound.id === settings.sound)
    || !Number.isFinite(settings.volume) || settings.volume < 0 || settings.volume > 1) return defaultAlarmSettings;
  return settings;
}
