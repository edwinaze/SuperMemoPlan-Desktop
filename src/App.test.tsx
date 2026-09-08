import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { PlanDocument } from "./domain/types";
import { loadWorkspace, planFingerprint, saveWorkspace } from "./platform/workspace";
import { parseSuperMemoPlan, serializeSuperMemoPlan } from "./legacy/supermemoPlan";
import { openNativeTextFiles, readPlanFile, listPlanHistory, readPlanHistory, saveDefaultPlanText, saveText, writeExistingText } from "./platform/files";
import { acknowledgeAlarm, configureAlarm, listenForAlarms, previewAlarm, requestAlarmNotifications } from "./platform/alarms";

const native = vi.hoisted(() => ({
  destroy: vi.fn(), onCloseRequested: vi.fn(), minimize: vi.fn(), toggleMaximize: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => native }));
vi.mock("./platform/files", async (original) => ({
  ...await original<typeof import("./platform/files")>(),
  isTauriRuntime: () => true,
  openNativeTextFiles: vi.fn(), saveDefaultPlanText: vi.fn(), saveText: vi.fn(), writeExistingText: vi.fn(),
  readPlanFile: vi.fn(), listPlanHistory: vi.fn(), readPlanHistory: vi.fn(),
}));
vi.mock("./platform/alarms", () => ({ acknowledgeAlarm: vi.fn(), configureAlarm: vi.fn(), listenForAlarms: vi.fn(), previewAlarm: vi.fn(), requestAlarmNotifications: vi.fn() }));
vi.mock("./platform/compactScreenshot", () => ({ copyCompactScreenshot: vi.fn() }));

function fixture(): PlanDocument {
  return { id: "day-a", name: "Day A", sourceName: "a.txt", sourcePath: "D:/plans/a.txt", sourceRevision: "rev-a", hours: 2,
    activities: [{ id: "first", title: "First", start: "08:00", lengthMinutes: 60, rigid: false },
      { id: "second", title: "Second", start: null, lengthMinutes: 60, rigid: true }] };
}

function chooseMenu(name: string) {
  fireEvent.click(screen.getByTitle("Menu"));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  const plan = fixture();
  saveWorkspace({ plans: [plan], activeId: plan.id, saved: { [plan.id]: planFingerprint(plan) } });
  native.onCloseRequested.mockResolvedValue(vi.fn());
  native.destroy.mockResolvedValue(undefined);
  vi.mocked(configureAlarm).mockResolvedValue(undefined);
  vi.mocked(acknowledgeAlarm).mockResolvedValue(undefined);
  vi.mocked(listenForAlarms).mockResolvedValue(vi.fn());
  vi.mocked(previewAlarm).mockResolvedValue(undefined);
  vi.mocked(requestAlarmNotifications).mockResolvedValue(true);
  vi.mocked(writeExistingText).mockImplementation(async (path) => ({ path, name: path.split("/").at(-1)!, revision: "rev-saved" }));
  vi.mocked(saveText).mockResolvedValue({ path: "D:/chosen/b.txt", name: "b.txt", revision: "rev-b" });
  vi.mocked(saveDefaultPlanText).mockResolvedValue({ path: "D:/plans/new.txt", name: "new.txt", revision: "rev-new" });
});
afterEach(cleanup);

describe("protected editing and alarms", () => {
  it("keeps undo and redo separate across plans and groups one field edit", () => {
    const first = fixture();
    const second = { ...fixture(), id: "day-b", name: "Day B", sourcePath: "D:/plans/b.txt" };
    saveWorkspace({ plans: [first, second], activeId: first.id, saved: {} });
    render(<App />);
    const title = screen.getByLabelText("Activity 1");
    act(() => title.focus());
    fireEvent.change(title, { target: { value: "E" } });
    fireEvent.change(title, { target: { value: "Edited A" } });
    act(() => title.blur());
    fireEvent.click(screen.getByTitle("Switch plan"));
    fireEvent.click(screen.getByRole("option", { name: "Day B *" }));
    fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "Edited B" } });
    fireEvent.click(screen.getByTitle("Switch plan"));
    fireEvent.click(screen.getByRole("option", { name: "Day A *" }));
    fireEvent.click(screen.getByTitle("Undo"));
    expect(screen.getByLabelText("Activity 1")).toHaveValue("First");
    expect(screen.getByTitle("Undo")).toBeDisabled();
    fireEvent.keyDown(window, { key: "Z", ctrlKey: true, shiftKey: true });
    expect(screen.getByLabelText("Activity 1")).toHaveValue("Edited A");
    fireEvent.click(screen.getByTitle("Switch plan"));
    fireEvent.click(screen.getByRole("option", { name: "Day B *" }));
    fireEvent.click(screen.getByTitle("Undo"));
    expect(screen.getByLabelText("Activity 1")).toHaveValue("First");
  });

  it("does not import a second editable copy of an already open file", async () => {
    vi.mocked(openNativeTextFiles).mockResolvedValue([{ name: "a.txt", path: "d:\\plans\\A.txt", text: serializeSuperMemoPlan(fixture()), revision: "other" }]);
    render(<App />);
    chooseMenu("Open");
    await screen.findByText("This plan is already open.");
    expect(loadWorkspace().workspace?.plans).toHaveLength(1);
  });

  it("loads an external revision while preserving local edits as a separate draft", async () => {
    vi.mocked(writeExistingText).mockRejectedValue(new Error("FILE_CONFLICT: external change"));
    const disk = fixture(); disk.activities[0].title = "External";
    vi.mocked(readPlanFile).mockResolvedValue({ path: disk.sourcePath, name: "a.txt", text: serializeSuperMemoPlan(disk), revision: "external-revision" });
    render(<App />);
    fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByTitle("Save"));
    await screen.findByRole("dialog", { name: "File changed outside this window" });
    fireEvent.click(screen.getByRole("button", { name: "Load disk version" }));
    await waitFor(() => expect(screen.getByLabelText("Activity 1")).toHaveValue("External"));
    const plans = loadWorkspace().workspace!.plans;
    expect(plans).toHaveLength(2);
    expect(plans[1].name).toBe("Day A (draft)");
    expect(plans[1].activities[0].title).toBe("Mine");
    expect(plans[1].sourcePath).toBeUndefined();
    expect(plans[0].sourceRevision).toBe("external-revision");
  });

  it("restores a historical draft without writing to disk and supports undo", async () => {
    const historical = fixture(); historical.activities[0].title = "Yesterday";
    vi.mocked(listPlanHistory).mockResolvedValue([{ id: "version-1", savedAt: Date.now(), bytes: 100 }]);
    vi.mocked(readPlanHistory).mockResolvedValue(serializeSuperMemoPlan(historical));
    render(<App />);
    chooseMenu("Version history");
    await screen.findByText("Yesterday");
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));
    expect(screen.getByLabelText("Activity 1")).toHaveValue("Yesterday");
    expect(writeExistingText).not.toHaveBeenCalled();
    expect(screen.getByText("Schedule plan *")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Undo"));
    expect(screen.getByLabelText("Activity 1")).toHaveValue("First");
  });

  it("migrates an old workspace revision only if its saved baseline matches disk", async () => {
    const plan = fixture(); delete plan.sourceRevision;
    saveWorkspace({ plans: [plan], activeId: plan.id, saved: { [plan.id]: planFingerprint(plan) } });
    vi.mocked(readPlanFile).mockResolvedValue({ name: "a.txt", path: plan.sourcePath, text: serializeSuperMemoPlan(plan), revision: "verified" });
    render(<App />);
    fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "New draft" } });
    fireEvent.click(screen.getByTitle("Save"));
    await waitFor(() => expect(writeExistingText).toHaveBeenCalledWith(plan.sourcePath, expect.any(String), "verified"));
  });

  it("blocks migration when the disk no longer matches the old saved baseline", async () => {
    const plan = fixture(); delete plan.sourceRevision;
    saveWorkspace({ plans: [plan], activeId: plan.id, saved: { [plan.id]: planFingerprint(plan) } });
    const disk = fixture(); disk.hours = 4;
    vi.mocked(readPlanFile).mockResolvedValue({ name: "a.txt", text: serializeSuperMemoPlan(disk), revision: "external" });
    render(<App />);
    fireEvent.click(screen.getByTitle("Save"));
    await screen.findByRole("dialog", { name: "File changed outside this window" });
    expect(writeExistingText).not.toHaveBeenCalled();
  });

  it("configures alarms and previews selected sounds without starting real audio", async () => {
    render(<App />);
    fireEvent.click(screen.getByTitle("Task alarms"));
    fireEvent.click(screen.getByLabelText("Enabled"));
    await waitFor(() => expect(screen.getByLabelText("Enabled")).toBeChecked());
    fireEvent.change(screen.getByLabelText("Sound"), { target: { value: "bell" } });
    fireEvent.click(screen.getByTitle("Preview sound"));
    await waitFor(() => expect(previewAlarm).toHaveBeenCalledWith("bell", 0.6));
    expect(configureAlarm).toHaveBeenLastCalledWith(expect.any(Array), expect.objectContaining({ enabled: true, planId: "day-a", sound: "bell" }));
    expect(JSON.parse(localStorage.getItem("supermemo-plan-alarms-v1")!)).toMatchObject({ enabled: true, sound: "bell" });
  });

  it("keeps alarms attached to their plan when switching the visible plan", async () => {
    const plan = fixture();
    saveWorkspace({ plans: [plan, { ...fixture(), id: "b", name: "Day B" }], activeId: plan.id, saved: {} });
    localStorage.setItem("supermemo-plan-alarms-v1", JSON.stringify({ enabled: true, planId: plan.id, date: "2026-09-06", sound: "ding", volume: 0.5, notifications: true }));
    render(<App />);
    const before = vi.mocked(configureAlarm).mock.calls.length;
    fireEvent.click(screen.getByTitle("Switch plan"));
    fireEvent.click(screen.getByRole("option", { name: "Day B *" }));
    expect(configureAlarm).toHaveBeenCalledTimes(before);
    const alarmId = "day-a:2026-09-06:second";
    act(() => vi.mocked(listenForAlarms).mock.calls[0][0]({ id: alarmId, planName: "Day A", title: "Second", at: 1, end: 2 }));
    expect(screen.getByRole("status")).toHaveTextContent("Day ASecond");
    fireEvent.click(screen.getByTitle("Mark reminder handled"));
    await waitFor(() => expect(acknowledgeAlarm).toHaveBeenCalledWith(alarmId));
    expect(screen.queryByTitle("Mark reminder handled")).not.toBeInTheDocument();
  });
});

describe("desktop plan workflows", () => {
  it("commits the active Start editor before Ctrl+S", async () => {
    render(<App />);
    const start = screen.getByLabelText("Start for First");
    act(() => start.focus());
    fireEvent.change(start, { target: { value: "0830" } });
    fireEvent.keyDown(start, { key: "s", ctrlKey: true });
    await waitFor(() => expect(writeExistingText).toHaveBeenCalled());
    const saved = parseSuperMemoPlan(vi.mocked(writeExistingText).mock.calls[0][1]);
    expect(saved.activities[0].start).toBe("08:30");
    await waitFor(() => expect(screen.getByText("Schedule plan")).toBeInTheDocument());
  });

  it("Escape cancels a Start edit", () => {
    render(<App />);
    const start = screen.getByLabelText("Start for First");
    act(() => start.focus());
    fireEvent.change(start, { target: { value: "0830" } });
    fireEvent.keyDown(start, { key: "Escape" });
    expect(start).toHaveValue("08:00");
    expect(screen.getByText("Schedule plan")).toBeInTheDocument();
  });

  it("focusing a future fixed start after termination does not rewrite the anchor", async () => {
    const plan = fixture();
    plan.hours = 0.5;
    plan.terminated = true;
    plan.activities[1].start = "09:00";
    saveWorkspace({ plans: [plan], activeId: plan.id, saved: { [plan.id]: planFingerprint(plan) } });
    render(<App />);
    const start = screen.getByLabelText("Start for Second");
    expect(start).toHaveValue("09:00");
    act(() => { start.focus(); start.blur(); });
    fireEvent.click(screen.getByTitle("Save"));
    await waitFor(() => expect(writeExistingText).toHaveBeenCalled());
    expect(parseSuperMemoPlan(vi.mocked(writeExistingText).mock.calls[0][1]).activities[1].start).toBe("09:00");
  });

  it("Save As becomes the current target and Undo cannot restore the old target", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "Edited" } });
    chooseMenu("Save as");
    await waitFor(() => expect(screen.getByText("Schedule plan")).toBeInTheDocument());
    fireEvent.click(screen.getByTitle("Undo"));
    fireEvent.click(screen.getByTitle("Save"));
    await waitFor(() => expect(writeExistingText).toHaveBeenCalledWith("D:/chosen/b.txt", expect.any(String), "rev-b"));
    expect(parseSuperMemoPlan(vi.mocked(writeExistingText).mock.calls[0][1]).activities[0].title).toBe("First");
  });

  it("canceling Save As keeps the existing target", async () => {
    vi.mocked(saveText).mockResolvedValue(null);
    render(<App />);
    chooseMenu("Save as");
    await waitFor(() => expect(saveText).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTitle("Save"));
    await waitFor(() => expect(writeExistingText).toHaveBeenCalledWith("D:/plans/a.txt", expect.any(String), "rev-a"));
  });

  it("archives to disk before creating an independent copy", async () => {
    render(<App />);
    chooseMenu("Archive");
    await waitFor(() => expect(screen.getByLabelText("Plan name")).not.toHaveValue("Day A"));
    expect(writeExistingText).toHaveBeenCalledTimes(1);
    expect(parseSuperMemoPlan(vi.mocked(writeExistingText).mock.calls[0][1]).archived).toBe(true);
    fireEvent.click(screen.getByTitle("Save"));
    await waitFor(() => expect(saveDefaultPlanText).toHaveBeenCalledTimes(1));
    expect(writeExistingText).toHaveBeenCalledTimes(1);
    expect(parseSuperMemoPlan(vi.mocked(saveDefaultPlanText).mock.calls[0][1]).activities[1].rigid).toBe(true);
  });

  it("ends a local day with a two-step review and freezes activity editing", async () => {
    render(<App />);
    fireEvent.click(screen.getByTitle("Menu"));
    expect(screen.getByRole("menuitem", { name: "End day review" })).not.toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "End day review" }));
    expect(screen.getByRole("dialog", { name: "End day review" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to notes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Include First" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to notes" }));
    fireEvent.change(screen.getByLabelText("Day summary"), { target: { value: "Finished the important work." } });
    const note = screen.getByLabelText("Note for First");
    fireEvent.change(note, { target: { value: "Started late." } });
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));
    await waitFor(() => expect(writeExistingText).toHaveBeenCalledTimes(1));
    const saved = parseSuperMemoPlan(vi.mocked(writeExistingText).mock.calls[0][1]);
    expect(saved.terminated).toBe(true);
    expect(saved.dayReview?.summary).toBe("Finished the important work.");
    expect(saved.dayReview?.rows.find(row => row.title === "First")?.note).toBe("Started late.");
    expect(screen.getByLabelText("Activity 1")).toHaveAttribute("readonly");
    expect(screen.getByTitle("Adjust")).toBeDisabled();
    chooseMenu("Edit day review");
    expect(await screen.findByRole("dialog", { name: "Edit day review" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("dialog").querySelector('button[title="Close"]')!);
    chooseMenu("Export analysis HTML");
    await waitFor(() => expect(saveText).toHaveBeenCalledWith("Day A - analysis.htm", expect.stringContaining("Finished the important work."), "htm"));
  });

  it("does not create an archive copy when saving fails", async () => {
    vi.mocked(writeExistingText).mockRejectedValue(new Error("Disk full"));
    render(<App />);
    chooseMenu("Archive");
    await screen.findByText(/Save failed: Disk full/);
    expect(screen.getByLabelText("Plan name")).toHaveValue("Day A");
    expect(loadWorkspace().workspace?.plans).toHaveLength(1);
  });

  it("keeps edits made during an asynchronous save dirty", async () => {
    let finish!: (value: { path: string; name: string }) => void;
    vi.mocked(writeExistingText).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByTitle("Save"));
    fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "Changed while saving" } });
    await act(async () => finish({ path: "D:/plans/a.txt", name: "a.txt" }));
    expect(screen.getByText("Schedule plan *")).toBeInTheDocument();
    expect(screen.getByLabelText("Activity 1")).toHaveValue("Changed while saving");
  });

  it("restores drafts and file paths after closing and reopening", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "Unsaved draft" } });
    fireEvent.click(screen.getByTitle("Close"));
    expect(screen.getByRole("dialog", { name: "Unsaved plans" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(native.destroy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Close"));
    fireEvent.click(screen.getByRole("button", { name: "Keep drafts and close" }));
    await waitFor(() => expect(native.destroy).toHaveBeenCalledTimes(1));
    cleanup();
    render(<App />);
    expect(screen.getByLabelText("Activity 1")).toHaveValue("Unsaved draft");
    expect(screen.getByText("Schedule plan *")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Save"));
    await waitFor(() => expect(writeExistingText).toHaveBeenCalledWith("D:/plans/a.txt", expect.any(String), "rev-a"));
  });

  it("guards native close events and stays open if Save all fails", async () => {
    vi.mocked(writeExistingText).mockRejectedValue(new Error("Disk full"));
    render(<App />);
    fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "Unsaved" } });
    const event = { preventDefault: vi.fn() };
    act(() => native.onCloseRequested.mock.calls[0][0](event));
    expect(event.preventDefault).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save all and close" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveTextContent("Disk full"));
    expect(native.destroy).not.toHaveBeenCalled();
  });

  it("saves inactive dirty plans too before closing", async () => {
    const first = fixture();
    const second = { ...fixture(), id: "day-b", name: "Day B", sourceName: "b.txt", sourcePath: "D:/plans/b.txt" };
    saveWorkspace({ plans: [first, second], activeId: first.id, saved: {} });
    render(<App />);
    fireEvent.click(screen.getByTitle("Close"));
    fireEvent.click(screen.getByRole("button", { name: "Save all and close" }));
    await waitFor(() => expect(native.destroy).toHaveBeenCalledTimes(1));
    expect(writeExistingText).toHaveBeenCalledWith("D:/plans/a.txt", expect.any(String), "rev-a");
    expect(writeExistingText).toHaveBeenCalledWith("D:/plans/b.txt", expect.any(String), "rev-a");
    const recovered = loadWorkspace().workspace!;
    expect(recovered.plans.every((plan) => recovered.saved[plan.id] === planFingerprint(plan))).toBe(true);
  });

  it("can close after saving to disk even when draft storage is full", async () => {
    render(<App />);
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Quota exceeded"); });
    try {
      fireEvent.change(screen.getByLabelText("Activity 1"), { target: { value: "Unsaved" } });
      fireEvent.click(screen.getByTitle("Close"));
      fireEvent.click(screen.getByRole("button", { name: "Keep drafts and close" }));
      expect(native.destroy).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Save all and close" }));
      await waitFor(() => expect(native.destroy).toHaveBeenCalledTimes(1));
      expect(writeExistingText).toHaveBeenCalledWith("D:/plans/a.txt", expect.any(String), "rev-a");
    } finally { storage.mockRestore(); }
  });

  it("rejects an invalid import without replacing the active plan", async () => {
    vi.mocked(openNativeTextFiles).mockResolvedValue([{ name: "bad.txt", path: "D:/bad.txt", text: "[Length]\nHours=2\n[Schedule]\nActivity1=60 25:00 Bad" }]);
    render(<App />);
    chooseMenu("Open");
    await screen.findByText(/Open failed: bad.txt: Line 4/);
    expect(screen.getByLabelText("Plan name")).toHaveValue("Day A");
    expect(screen.getByLabelText("Activity 1")).toHaveValue("First");
  });
});
