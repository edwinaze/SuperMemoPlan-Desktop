const DAY_SECONDS = 24 * 60 * 60;

export function parseClock(value: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid clock value: ${value}`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    throw new Error(`Invalid clock value: ${value}`);
  }
  return hours * 3600 + minutes * 60;
}

export function normalizeClock(value: string, minimumSeconds: number): number {
  let seconds = parseClock(value);
  while (seconds < minimumSeconds) {
    seconds += DAY_SECONDS;
  }
  return seconds;
}

export function formatClock(seconds: number): string {
  const roundedMinutes = Math.round(seconds / 60);
  const withinDay = ((roundedMinutes % 1440) + 1440) % 1440;
  const hours = Math.floor(withinDay / 60);
  const minutes = withinDay % 60;
  return `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

export function formatDuration(seconds: number): string {
  const roundedMinutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(roundedMinutes / 60);
  const minutes = roundedMinutes % 60;
  return `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

export function currentClock(): string {
  const now = new Date();
  return `${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}`;
}

export function formatPlanDate(date = new Date()): string {
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  return `${year}年${month}月${day}日 ${weekdays[date.getDay()]}`;
}

export function truncateOneDecimal(value: number): number {
  return Math.trunc(value * 10) / 10;
}

export function createId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
