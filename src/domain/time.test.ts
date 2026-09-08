import { describe, expect, it } from "vitest";
import { formatPlanDate } from "./time";

describe("plan date name", () => {
  it("formats the date with its Chinese weekday", () => {
    expect(formatPlanDate(new Date(2026, 8, 1))).toBe("2026年09月01日 星期二");
  });
});
