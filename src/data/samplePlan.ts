import type { PlanDocument } from "../domain/types";
import { createId, formatPlanDate } from "../domain/time";

const source = [
  [22, "07:00", "Breakfast and news", false],
  [90, null, "Incremental reading", false],
  [10, null, "Jobs: Planning the day", false],
  [240, null, "Work: DBT programming", false],
  [35, null, "Work: e-mail, phone calls", false],
  [27, null, "Sport: warm up", true],
  [54, null, "Sport: jogging", false],
  [40, null, "Meal: Dinner and Netflix", false],
  [54, null, "Rest", false],
  [116, "16:00", "Family", false],
  [44, null, "Meal: Supper with family", false],
  [120, null, "Work: DBT report", false],
  [58, null, "Work: Tasklist", false],
  [15, null, "WWW: sport news, Brexit", false],
  [15, null, "Shower", false],
  [116, null, "YouTube: evening lectures", false],
  [0, "00:00", "sleep", false],
] as const;

export function createSamplePlan(name = formatPlanDate()): PlanDocument {
  return {
    id: createId(),
    name,
    hours: 17,
    activities: source.map(([lengthMinutes, start, title, rigid]) => ({
      id: createId(),
      lengthMinutes,
      start,
      title,
      rigid,
    })),
  };
}
