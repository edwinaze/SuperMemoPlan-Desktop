import { describe, expect, it } from "vitest";
import { alarmDate, buildAlarmEvents, decodeAlarmSettings, defaultAlarmSettings } from "./alarms";
import type { PlanDocument } from "./types";

const plan: PlanDocument = { id: "day", name: "Day", hours: 2, activities: [
  { id: "a", title: "First", start: "23:00", lengthMinutes: 60, rigid: false },
  { id: "b", title: "Second", start: null, lengthMinutes: 60, rigid: false },
] };
const settings = { ...defaultAlarmSettings, enabled: true, planId: "day", date: "2026-09-06" };
describe("alarm schedule", () => {
  it("uses absolute local dates across midnight", () => {
    const events = buildAlarmEvents(plan, settings);
    expect(events[0].at).toBe(new Date(2026, 8, 6, 23).getTime());
    expect(events[1].at).toBe(new Date(2026, 8, 7, 0).getTime());
    expect(events[1].end).toBe(new Date(2026, 8, 7, 1).getTime());
    expect(alarmDate(plan, new Date(2026, 8, 7, 0, 30))).toBe("2026-09-06");
    expect(alarmDate(plan, new Date(2026, 8, 7, 9))).toBe("2026-09-07");
  });
  it("does not schedule disabled, archived, terminated or zero-length tasks", () => {
    expect(buildAlarmEvents(plan, { ...settings, enabled: false })).toEqual([]);
    expect(buildAlarmEvents({ ...plan, archived: true }, settings)).toEqual([]);
    expect(buildAlarmEvents({ ...plan, terminated: true }, settings)).toEqual([]);
    expect(buildAlarmEvents({ ...plan, hours: 0 }, settings)).toEqual([]);
  });
  it("updates deadlines without changing event identity", () => {
    const before = buildAlarmEvents(plan, settings);
    const after = buildAlarmEvents({ ...plan, hours: 4 }, settings);
    expect(after[1].id).toBe(before[1].id);
    expect(after[1].at).not.toBe(before[1].at);
  });
  it("rejects corrupted preferences", () => {
    expect(decodeAlarmSettings({ ...settings, volume: -1 })).toEqual(defaultAlarmSettings);
    expect(decodeAlarmSettings({ ...settings, sound: "unknown" })).toEqual(defaultAlarmSettings);
  });
});
