import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { samePath, saveText, writeExistingText, saveDefaultPlanText, readPlanFile } from "./files";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {} });
});
afterEach(() => { Reflect.deleteProperty(window, "__TAURI_INTERNALS__"); });

describe("native file boundary", () => {
  it("normalizes Windows paths but preserves Mac case sensitivity", () => {
    expect(samePath("D:\\plans\\A.txt", "d:/plans/a.txt")).toBe(true);
    expect(samePath("/plans/A.txt", "/plans/a.txt")).toBe(false);
    expect(samePath(undefined, undefined)).toBe(false);
  });
  it("passes the last known revision when saving", async () => {
    vi.mocked(invoke).mockResolvedValue("new-revision");
    expect(await writeExistingText("D:/a.txt", "new", "old-revision")).toMatchObject({ revision: "new-revision" });
    expect(invoke).toHaveBeenCalledWith("save_plan_text", { path: "D:/a.txt", text: "new", expectedRevision: "old-revision" });
  });
  it("does not write when Save As is canceled", async () => {
    vi.mocked(save).mockResolvedValue(null);
    expect(await saveText("a.txt", "text", "txt")).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
  it("prevents Save As from overwriting another open plan", async () => {
    vi.mocked(save).mockResolvedValue("D:/B.txt");
    await expect(saveText("a.txt", "text", "txt", { path: "D:/a.txt", revision: "old", otherPaths: ["d:/b.txt"] })).rejects.toThrow("already open");
    expect(invoke).not.toHaveBeenCalled();
  });
  it("Save As to the current path cannot bypass a revision conflict", async () => {
    vi.mocked(save).mockResolvedValue("D:/A.txt");
    vi.mocked(invoke).mockRejectedValue("FILE_CONFLICT");
    await expect(saveText("a.txt", "text", "txt", { path: "d:/a.txt", revision: "old", otherPaths: [] })).rejects.toBe("FILE_CONFLICT");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("save_plan_text", { path: "D:/A.txt", text: "text", expectedRevision: "old" });
  });
  it("checks a newly selected target before writing and returns its revision", async () => {
    vi.mocked(save).mockResolvedValue("D:/b.txt");
    vi.mocked(invoke).mockResolvedValueOnce("missing").mockResolvedValueOnce("new");
    expect(await saveText("a.txt", "text", "txt")).toEqual({ path: "D:/b.txt", name: "b.txt", revision: "new" });
    expect(invoke).toHaveBeenNthCalledWith(2, "save_plan_text", { path: "D:/b.txt", text: "text", expectedRevision: "missing" });
  });
  it("uses the revision produced by the default save without rereading a mutable file", async () => {
    vi.mocked(invoke).mockResolvedValue({ path: "D:/plans/day.txt", revision: "saved" });
    expect(await saveDefaultPlanText("day.txt", "text")).toEqual({ path: "D:/plans/day.txt", name: "day.txt", revision: "saved" });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("reads text and its revision as one snapshot", async () => {
    vi.mocked(invoke).mockResolvedValue({ text: "content", revision: "read" });
    expect(await readPlanFile("D:/a.txt")).toEqual({ path: "D:/a.txt", name: "a.txt", text: "content", revision: "read" });
  });
});
