import type { DayReview, PlanDocument } from "../domain/types";
import { reviewStats } from "../domain/dayReview";

function formatClock(seconds: number): string {
  const minutes = ((Math.round(seconds / 60) % 1440) + 1440) % 1440;
  return `${Math.floor(minutes / 60).toString().padStart(2, "0")}:${(minutes % 60).toString().padStart(2, "0")}`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeMarkdown(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/g, "<br>");
}

export function exportDayReviewHtml(plan: PlanDocument, review: DayReview): string {
  const stats = reviewStats(review);
  const rows = review.rows.map((row) => `<tr${row.include ? " class=\"included\"" : ""}>`
    + `<td>${escapeHtml(row.title)}</td><td>${row.plannedMinutes}</td><td>${row.actualMinutes}</td>`
    + `<td>${row.deltaMinutes > 0 ? "+" : ""}${row.deltaMinutes}</td><td>${formatClock(row.startSeconds)}</td>`
    + `<td>${row.include ? "Yes" : "No"}</td><td>${escapeHtml(row.note)}</td></tr>`).join("\r\n");
  return `<html>\r\n<head><meta charset="utf-8"><title>Day analysis: ${escapeHtml(plan.name)}</title>`
    + `<style>body{font-family:Segoe UI,Arial,sans-serif;font-size:13px}table{border-collapse:collapse;width:100%}`
    + `th,td{border:1px solid #999;padding:5px;text-align:left}th{background:#eee}.included{background:#fff8d8}`
    + `</style></head>\r\n<body><h1>${escapeHtml(plan.name)} - day analysis</h1>`
    + `<p><b>Date:</b> ${escapeHtml(review.planDate)} &nbsp; <b>Ended:</b> ${escapeHtml(review.endedAt)}`
    + ` &nbsp; <b>Timezone:</b> ${escapeHtml(review.timezone)} &nbsp; <b>Status:</b> ${plan.terminated ? "Terminated" : "Active"}</p>`
    + `<p>Plan duration: ${Math.round(plan.hours * 60)} min; Planned tasks: ${stats.plannedMinutes} min; Actual: ${stats.actualMinutes} min; `
    + `Over: ${stats.delayedMinutes} min; Shortened: ${stats.lostMinutes} min; `
    + `Included: ${stats.includedRows}</p>`
    + `<h2>Summary</h2><p>${escapeHtml(review.summary).replaceAll("\n", "<br>")}</p>`
    + `<table><thead><tr><th>Task</th><th>Planned</th><th>Actual</th><th>Delta</th><th>Start</th><th>Review</th><th>Explanation</th></tr></thead>`
    + `<tbody>${rows}</tbody></table></body>\r\n</html>\r\n`;
}

export function exportDayReviewMarkdown(plan: PlanDocument, review: DayReview): string {
  const stats = reviewStats(review);
  const lines = [
    `# ${escapeMarkdown(plan.name)} - day analysis`,
    "",
    `- Date: ${escapeMarkdown(review.planDate)}`,
    `- Ended: ${escapeMarkdown(review.endedAt)}`,
    `- Timezone: ${escapeMarkdown(review.timezone)}`,
    `- Status: ${plan.terminated ? "Terminated" : "Active"}`,
    `- Plan duration: ${Math.round(plan.hours * 60)} min; Planned tasks: ${stats.plannedMinutes} min; Actual: ${stats.actualMinutes} min; Over: ${stats.delayedMinutes} min; Shortened: ${stats.lostMinutes} min; Included: ${stats.includedRows}`,
    "",
    "## Summary",
    escapeMarkdown(review.summary) || "(No summary)",
    "",
    "| Task | Planned | Actual | Delta | Start | Review | Explanation |",
    "| --- | ---: | ---: | ---: | --- | --- | --- |",
    ...review.rows.map((row) => `| ${escapeMarkdown(row.title)} | ${row.plannedMinutes} | ${row.actualMinutes} | ${row.deltaMinutes > 0 ? "+" : ""}${row.deltaMinutes} | ${formatClock(row.startSeconds)} | ${row.include ? "Yes" : "No"} | ${escapeMarkdown(row.note)} |`),
  ];
  return `${lines.join("\n")}\n`;
}
