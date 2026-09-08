import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./files";
import type { AlarmEvent, AlarmSettings, AlarmSound } from "../domain/alarms";

let audio: AudioContext | undefined;
export async function previewAlarm(sound: AlarmSound, volume: number): Promise<void> {
  if (isTauriRuntime()) return invoke("preview_alarm", { sound, volume });
  if (volume === 0) return;
  audio ??= new AudioContext();
  await audio.resume();
  const notes: Array<[number, number, number]> = sound === "chime" ? [[659.25, 0, 0.65], [880, 0.3, 0.8]]
    : sound === "bell" ? [[1046.5, 0, 1.2], [1568, 0, 0.7]]
      : sound === "beep" ? [[880, 0, 0.16], [880, 0.25, 0.16]] : [[880, 0, 0.8]];
  for (const [frequency, offset, length] of notes) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    const start = audio.currentTime + offset;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume * 0.22, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(start);
    oscillator.stop(start + length);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
  }
}

export async function requestAlarmNotifications(): Promise<boolean> {
  if (isTauriRuntime()) return invoke<boolean>("request_alarm_notifications");
  return typeof Notification !== "undefined" && await Notification.requestPermission() === "granted";
}

let browserEvents: AlarmEvent[] = [];
let browserSettings: AlarmSettings;
let browserTimer: ReturnType<typeof setInterval> | undefined;
let browserActive: AlarmEvent | undefined;
let browserNextRepeat = 0;
const fired = new Set<string>();
const REPEAT_INTERVAL_MS = 5_000;
export async function configureAlarm(events: AlarmEvent[], settings: AlarmSettings): Promise<void> {
  if (isTauriRuntime()) return invoke("configure_alarm", { config: { events, sound: settings.sound,
    volume: settings.volume, notifications: settings.notifications } });
  const now = Date.now();
  browserActive = browserActive
    ? events.find(event => event.id === browserActive!.id && event.at <= now)
    : undefined;
  if (!browserActive) browserNextRepeat = 0;
  browserEvents = events.filter((event) => event.end > event.at && (event.at > now
    || browserEvents.some((pending) => pending.id === event.id && pending.at === event.at))).sort((a, b) => a.at - b.at);
  browserSettings = settings;
}

export async function acknowledgeAlarm(id: string): Promise<void> {
  if (isTauriRuntime()) return invoke("acknowledge_alarm", { id });
  if (browserActive?.id === id) {
    browserActive = undefined;
    browserNextRepeat = 0;
  }
}

export async function listenForAlarms(onAlarm: (event: AlarmEvent) => void, onError: (error: string) => void): Promise<() => void> {
  if (isTauriRuntime()) {
    const stopAlarm = await listen<AlarmEvent>("plan-alarm", (event) => onAlarm(event.payload));
    try {
      const stopError = await listen<string>("plan-alarm-error", (event) => onError(event.payload));
      return () => { stopAlarm(); stopError(); };
    } catch (error) { stopAlarm(); throw error; }
  }
  if (browserTimer) clearInterval(browserTimer);
  browserTimer = setInterval(() => {
    const now = Date.now();
    let latest: AlarmEvent | undefined;
    while (browserEvents[0]?.at <= now) {
      const event = browserEvents.shift()!;
      if (!fired.has(event.id) && event.end > now) latest = event;
      fired.add(event.id);
    }
    if (latest) {
      browserActive = latest;
      browserNextRepeat = now + REPEAT_INTERVAL_MS;
      onAlarm(latest);
      void previewAlarm(browserSettings.sound, browserSettings.volume).catch((error) => onError(String(error)));
      if (browserSettings.notifications && typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification(latest.planName, { body: `${latest.title}\nReturn to SuperMemo Plan and mark this reminder handled to stop the sound.`, silent: true });
      }
      return;
    }
    if (browserActive && now >= browserNextRepeat) {
      browserNextRepeat = now + REPEAT_INTERVAL_MS;
      void previewAlarm(browserSettings.sound, browserSettings.volume).catch((error) => onError(String(error)));
    }
  }, 1000);
  return () => { clearInterval(browserTimer); browserEvents = []; browserActive = undefined; browserNextRepeat = 0; };
}
