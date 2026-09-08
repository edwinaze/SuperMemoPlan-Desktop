import type { Activity, LegacyActivitySnapshot, PlanDocument } from "../domain/types";
import { createId, parseClock } from "../domain/time";
import { dayReviewSchema } from "../domain/syncModel";

const SOH = "\u0001";
const recordPattern = /^(\d+)\s+(-|\d{1,2}:\d{2})\s?(.*)$/;

function parseRecord(value: string): { lengthMinutes: number; start: string | null; title: string } | null {
  const match = recordPattern.exec(value);
  if (!match) {
    return null;
  }
  if (!Number.isSafeInteger(Number(match[1]))) return null;
  try {
    if (match[2] !== "-") parseClock(match[2]);
  } catch {
    return null;
  }
  return {
    lengthMinutes: Number(match[1]),
    start: match[2] === "-" ? null : match[2].padStart(5, "0"),
    title: match[3],
  };
}

export function parseSuperMemoPlan(text: string, sourceName = "Imported schedule.txt"): PlanDocument {
  const diagnostics: string[] = [];
  const importErrors: string[] = [];
  const metadata = new Map<string, string>();
  const recordNumbers = new Map<number, Activity>();
  let inMetadata = false;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let hours: number | null = null;
  const activities: Activity[] = [];

  lines.forEach((line, lineIndex) => {
    if (line.startsWith("[") && line.endsWith("]")) {
      inMetadata = line === "[SuperMemoPlanDesktop]";
      return;
    }
    if (inMetadata) {
      const separator = line.indexOf("=");
      if (separator > 0) metadata.set(line.slice(0, separator), line.slice(separator + 1));
      return;
    }
    if (!line.trim() || line === "[Length]" || line === "[Schedule]") {
      return;
    }
    if (line.startsWith("Hours=")) {
      hours = Number(line.slice("Hours=".length));
      if (!Number.isFinite(hours) || hours < 0) {
        diagnostics.push(`Line ${lineIndex + 1}: invalid Hours value.`);
        importErrors.push(diagnostics.at(-1)!);
        hours = 0;
      }
      return;
    }

    const activityMatch = /^Activity(\d+)=(.*)$/.exec(line);
    if (!activityMatch) {
      diagnostics.push(`Line ${lineIndex + 1}: unsupported entry preserved only in diagnostics.`);
      return;
    }
    const [mainValue, payload] = activityMatch[2].split(SOH, 2);
    const parsed = parseRecord(mainValue);
    if (!parsed) {
      diagnostics.push(`Line ${lineIndex + 1}: invalid activity record (check length and HH:MM time).`);
      importErrors.push(diagnostics.at(-1)!);
      return;
    }

    let rigid = false;
    let baseline: LegacyActivitySnapshot | undefined;
    if (payload === "R,") {
      rigid = true;
    } else if (payload !== undefined) {
      const parsedBaseline = parseRecord(payload);
      if (parsedBaseline) {
        baseline = { ...parsedBaseline, raw: payload };
      } else {
        diagnostics.push(`Line ${lineIndex + 1}: unknown SOH payload preserved.`);
      }
    }

    const activity: Activity = {
      id: createId(),
      ...parsed,
      rigid,
      baseline,
      rawLegacyPayload: payload,
    };
    activities.push(activity);
    recordNumbers.set(Number(activityMatch[1]), activity);
  });

  // The legacy payload holds either R or a baseline. Preserve both without changing R's encoding.
  for (const [key, value] of metadata) {
    const match = /^Baseline(\d+)$/.exec(key);
    if (!match) continue;
    try {
      const raw: unknown = JSON.parse(value);
      const baseline = typeof raw === "string" ? parseRecord(raw) : null;
      const activity = recordNumbers.get(Number(match[1]));
      if (!baseline || !activity || typeof raw !== "string") throw new Error("Invalid baseline");
      activity.baseline = { ...baseline, raw };
    } catch {
      diagnostics.push(`Invalid ${key} metadata.`);
      importErrors.push(diagnostics.at(-1)!);
    }
  }

  if (hours === null) {
    diagnostics.push("Missing Hours entry; using 0.");
    importErrors.push(diagnostics.at(-1)!);
  }
  let dayReview: PlanDocument["dayReview"];
  const reviewText = metadata.get("DayReview");
  if (reviewText) {
    try {
      dayReview = dayReviewSchema.parse(JSON.parse(reviewText));
    } catch {
      diagnostics.push("Invalid DayReview metadata.");
      importErrors.push(diagnostics.at(-1)!);
    }
  }
  const name = sourceName.replace(/\.txt$/i, "") || "noname";
  return {
    id: createId(),
    name,
    sourceName,
    hours: hours ?? 0,
    activities,
    diagnostics,
    importErrors,
    dayReview,
    archived: metadata.get("Archived") === "true",
    terminated: metadata.get("Terminated") === "true",
  };
}

function formatHours(hours: number): string {
  if (Number.isInteger(hours)) {
    return hours.toString();
  }
  return hours.toString();
}

function serializeRecord(activity: Pick<Activity, "lengthMinutes" | "start" | "title">): string {
  return `${Math.max(0, Math.round(activity.lengthMinutes))} ${activity.start ?? "-"} ${activity.title}`;
}

export function serializeSuperMemoPlan(plan: PlanDocument): string {
  const lines = ["[Length]", `Hours=${formatHours(plan.hours)}`, "[Schedule]"];
  const metadata: string[] = [];
  plan.activities.forEach((activity, index) => {
    let payload = "";
    if (activity.rigid) {
      payload = `${SOH}R,`;
      if (activity.baseline) {
        metadata.push(`Baseline${index + 1}=${JSON.stringify(activity.baseline.raw || serializeRecord(activity.baseline))}`);
      }
    } else if (activity.baseline) {
      payload = `${SOH}${activity.baseline.raw || serializeRecord(activity.baseline)}`;
    } else if (activity.rawLegacyPayload && activity.rawLegacyPayload !== "R,") {
      payload = `${SOH}${activity.rawLegacyPayload}`;
    }
    lines.push(`Activity${index + 1}=${serializeRecord(activity)}${payload}`);
  });
  if (plan.archived) metadata.push("Archived=true");
  if (plan.terminated) metadata.push("Terminated=true");
  if (plan.dayReview) metadata.push(`DayReview=${JSON.stringify(plan.dayReview)}`);
  if (metadata.length) lines.push("[SuperMemoPlanDesktop]", ...metadata);
  return `${lines.join("\r\n")}\r\n`;
}

export function exportScheduleHtml(plan: PlanDocument, rows: ReturnType<typeof import("../domain/schedule").computeSchedule>["rows"]): string {
  const items = rows
    .map((row) => {
      const marker = row.fixed ? "-" : ".";
      const title = escapeHtml(row.title);
      const actLen = Math.round(row.actLenSeconds / 60);
      const optLen = Math.round(row.optLenSeconds / 60);
      return `<li>${formatClock(row.startSeconds)} ${marker} ${title}<i><font size="1"> (${actLen} min ${row.percent}% of ${optLen} min; shift=${formatDuration(row.actShiftSeconds)})</font></i></li>`;
    })
    .join("\r\n");
  return `<html>\r\n<head>\r\n<meta charset="utf-8">\r\n<meta name="GENERATOR" content="SuperMemo Plan Desktop">\r\n<title>SuperMemo Schedule: ${escapeHtml(plan.name)}</title>\r\n</head>\r\n<body>\r\n<p><b><font size="4">${escapeHtml(plan.name)} (${plan.hours} h)</font></b></p>\r\n<ul type="circle">\r\n${items}\r\n</ul>\r\n</body>\r\n</html>\r\n`;
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

export function exportScheduleMarkdown(rows: ReturnType<typeof import("../domain/schedule").computeSchedule>["rows"]): string {
  const lines = [
    "| 任务 | 开始时间 | Length | ActLength | ActShift | Total |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...rows.map((row) => [
      escapeMarkdownCell(row.title),
      formatClock(row.startSeconds),
      Math.round(row.lengthMinutes).toString(),
      Math.round(row.actLenSeconds / 60).toString(),
      formatDuration(row.actShiftSeconds),
      formatDuration(row.totalDesiredSeconds),
    ].map((value) => ` ${value} `).join("|").replace(/^/, "|").replace(/$/, "|")),
  ];
  return `${lines.join("\n")}\n`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function formatClock(seconds: number): string {
  const minutes = ((Math.round(seconds / 60) % 1440) + 1440) % 1440;
  return `${Math.floor(minutes / 60).toString().padStart(2, "0")}:${(minutes % 60).toString().padStart(2, "0")}`;
}

function formatDuration(seconds: number): string {
  const minutes = Math.max(0, Math.round(seconds / 60));
  return `${Math.floor(minutes / 60).toString().padStart(2, "0")}:${(minutes % 60).toString().padStart(2, "0")}`;
}
