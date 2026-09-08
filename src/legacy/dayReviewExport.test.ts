import { describe, expect, it } from "vitest";
import { exportDayReviewHtml, exportDayReviewMarkdown } from "./dayReviewExport";
import type { DayReview, PlanDocument } from "../domain/types";

const plan: PlanDocument = { id: "p", name: "Day <A> & B", hours: 1, activities: [] };
const review: DayReview = {
  planDate: "2026-09-08", timezone: "UTC", endedAt: "2026-09-08T10:00:00.000Z", summary: "Because <reason> & details",
  updatedAt: "2026-09-08T10:01:00.000Z", rows: [{ activityId: "a", title: "Read | notes", plannedMinutes: 30,
    actualMinutes: 40, deltaMinutes: 10, startSeconds: 28800, include: true, note: "Used <source> & notes" }],
};

describe("day review exports", () => {
  it("includes review metrics, notes and escaped HTML", () => {
    const html = exportDayReviewHtml(plan, review);
    expect(html).toContain("Day &lt;A&gt; &amp; B");
    expect(html).toContain("Used &lt;source&gt; &amp; notes");
    expect(html).toContain("Over: 10 min");
    expect(html).not.toContain("D:/");
  });

  it("escapes Markdown cells and includes the summary", () => {
    const markdown = exportDayReviewMarkdown(plan, review);
    expect(markdown).toContain("Day <A> & B");
    expect(markdown).toContain("Read \\| notes");
    expect(markdown).toContain("Because <reason> & details");
  });
});
