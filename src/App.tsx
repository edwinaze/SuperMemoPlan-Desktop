import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { Bell, ChevronDown, Cloud, Minus, Redo2, Square, Undo2, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { flushSync } from "react-dom";
import { defaultPhoneMinutes, MobilePlanner } from "./components/MobilePlanner";
import { mobile, vault } from "./platform/mobile";
import { tr } from "./platform/mobileLanguage";
import { Toolbar } from "./components/Toolbar";
import { PlanMenu } from "./components/PlanMenu";
import { PlanGrid } from "./components/PlanGrid";
import { AlarmDialog } from "./components/AlarmDialog";
import { DayReviewDialog } from "./components/DayReviewDialog";
import { VersionHistoryDialog } from "./components/VersionHistoryDialog";
import { CloudVersionsDialog, type CloudAction } from "./components/CloudVersionsDialog";
import { SyncDialog } from "./components/SyncDialog";
import { emptyHistory, recordEdit, stepHistory, type EditHistory } from "./domain/history";
import { alarmDate, buildAlarmEvents, decodeAlarmSettings, defaultAlarmSettings, type AlarmEvent, type AlarmSettings } from "./domain/alarms";
import { acknowledgeAlarm, configureAlarm, listenForAlarms } from "./platform/alarms";
import { SyncClient, planFromServer, type Lease, type SyncStatus } from "./platform/sync";
import { watchSnapshots } from "./platform/syncFeed";
import { sharedPlan, syncFingerprint, type ExecutionView } from "./domain/syncModel";
import { beginExecution, executionView, terminateExecution } from "./domain/execution";
import { buildDayReview } from "./domain/dayReview";
import { acknowledgePlanEdit, dismissPlanConflict, pendingPlanEdits, planConflicts, preparePlanEdit, preservePlanConflict, type PlanConflict,
  queuePlanEdit, sendQueuedEdit } from "./platform/syncStore";
import {
  ConfirmDialog,
  DelayDialog,
  Dialog,
  SplitDialog,
  TotalsDialog,
} from "./components/Dialogs";
import { createSamplePlan } from "./data/samplePlan";
import {
  addActivity,
  addActivityAfter,
  adjustPlan,
  beginActivity,
  createDailyCopy,
  deleteActivity,
  fixActivity,
  mergeActivity,
  moveActivity,
  resetPlan,
  splitActivity,
  terminatePlanAt,
  updateActivity,
} from "./domain/operations";
import { analyzeDelays, computeSchedule, findCurrentRowId, groupTotals } from "./domain/schedule";
import { createId, formatPlanDate } from "./domain/time";
import type { DayReview, ModalKind, PlanDocument } from "./domain/types";
import { exportDayReviewHtml, exportDayReviewMarkdown } from "./legacy/dayReviewExport";
import { exportScheduleHtml, exportScheduleMarkdown, parseSuperMemoPlan, serializeSuperMemoPlan } from "./legacy/supermemoPlan";
import { copyCompactScreenshot } from "./platform/compactScreenshot";
import { isTauriRuntime, openNativeTextFiles, readPlanFile, samePath, saveDefaultPlanText, saveText, writeExistingText, type OpenedTextFile } from "./platform/files";
import { loadWorkspace, planFingerprint, saveWorkspace } from "./platform/workspace";

const PREFERENCES_KEY = "supermemo-plan-preferences-v1";
const ALARMS_KEY = "supermemo-plan-alarms-v1";
const LAST_SYNC_KEY = "supermemo-plan-sync-last-at";
const lastSyncKey = (scope: string) => `${LAST_SYNC_KEY}:${encodeURIComponent(scope)}`;

interface Preferences {
  activePlanName?: string;
  showStatusBar: boolean;
}

function loadPreferences(): Preferences {
  try {
    const stored = localStorage.getItem(PREFERENCES_KEY);
    return stored ? { showStatusBar: true, ...JSON.parse(stored) } : { showStatusBar: true };
  } catch {
    return { showStatusBar: true };
  }
}

// Old plans may contain zero-minute placeholders. Only a deliberate start
// gives one a duration, leaving the other placeholders and end markers intact.
function withStartDuration(plan: PlanDocument, activityId: string) {
  return plan.activities.find(item => item.id === activityId)?.lengthMinutes === 0
    ? updateActivity(plan, activityId, {lengthMinutes:defaultPhoneMinutes}) : plan;
}

function newPlan(): PlanDocument {
  return {
    id: createId(),
    name: formatPlanDate(),
    hours: 8,
    activities: [
      { id: createId(), lengthMinutes: mobile ? defaultPhoneMinutes : 0, start: "08:00", title: tr("New activity","新任务"), rigid: false },
    ],
  };
}

function preserveActivityIds(parsed: PlanDocument, current: PlanDocument): PlanDocument {
  const unused = new Set(current.activities.map(activity => activity.id));
  const activities = parsed.activities.map((activity, index) => {
    const exact = current.activities.find(candidate => unused.has(candidate.id)
      && candidate.title === activity.title && candidate.start === activity.start
      && candidate.lengthMinutes === activity.lengthMinutes && candidate.rigid === activity.rigid);
    const fallback = current.activities[index];
    const id = exact?.id ?? (fallback && unused.has(fallback.id) ? fallback.id : activity.id);
    unused.delete(id);
    return { ...activity, id };
  });
  return { ...parsed, activities };
}

function commitActiveEditor() {
  flushSync(() => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  });
}

interface DayReviewState {
  planId: string;
  endedPlan: PlanDocument;
  review: DayReview;
  existing?: boolean;
  remote?: { sessionId?: string; executionVersion?: number; baseVersion: number; editOnly?: boolean };
}

export default function App() {
  const initialPreferences = useMemo(loadPreferences, []);
  const recovery = useMemo(loadWorkspace, []);
  const [plans, setPlanState] = useState<PlanDocument[]>(() => recovery.workspace?.plans ?? [createSamplePlan()]);
  const [activeId, setActiveIdState] = useState<string>(() => recovery.workspace?.activeId ?? plans[0]?.id ?? "");
  const [saved, setSaved] = useState<Record<string, string>>(() => recovery.workspace?.saved ?? {});
  const plansRef = useRef(plans);
  const activeIdRef = useRef(activeId);
  const savedRef = useRef(saved);
  const pendingSaves = useRef(new Set<string>());
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [planListOpen, setPlanListOpen] = useState(false);
  const [modal, setModal] = useState<ModalKind>(null);
  const [histories, setHistories] = useState<Record<string, EditHistory>>({});
  const historiesRef = useRef(histories);
  const editGroup = useRef<string | undefined>(undefined);
  const [conflictId, setConflictId] = useState<string>();
  const [conflictBusy, setConflictBusy] = useState(false);
  const [alarmSettings, setAlarmSettings] = useState<AlarmSettings>(() => {
    try { return decodeAlarmSettings(JSON.parse(localStorage.getItem(ALARMS_KEY) ?? "null")); }
    catch { return defaultAlarmSettings; }
  });
  const [alarmNotice, setAlarmNotice] = useState<AlarmEvent>();
  const syncClientRef = useRef<SyncClient | undefined>(undefined);
  const [syncClient, setSyncClient] = useState<SyncClient>();
  const syncCleanupRef = useRef<(() => void) | undefined>(undefined);
  const syncTimer = useRef<number | undefined>(undefined);
  const syncFlushActiveRef = useRef<Promise<boolean> | undefined>(undefined);
  const [syncConflicts, setSyncConflicts] = useState<PlanConflict[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("offline");
  const [currentLease, setCurrentLease] = useState<Lease>();
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncEnabled, setSyncEnabled] = useState(() => localStorage.getItem("supermemo-plan-sync-enabled") !== "false");
  const [lastSyncAt, setLastSyncAt] = useState<string>();
  const [remoteExecution, setRemoteExecution] = useState<ExecutionView>();
  const [serverClockOffset, setServerClockOffset] = useState(0);
  const [pendingRemoteStart, setPendingRemoteStart] = useState<Record<string, unknown>>();
  const [celebration, setCelebration] = useState(0);
  const starting = useRef(false);
  useEffect(() => {
    if (!celebration) return;
    const timeout = window.setTimeout(() => setCelebration(0), 1900);
    return () => window.clearTimeout(timeout);
  }, [celebration]);
  const [dayReviewState, setDayReviewState] = useState<DayReviewState>();
  const reviewRequest = useRef(0);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [message, setMessage] = useState(recovery.error ?? (recovery.workspace ? "Previous workspace restored" : "Ready"));
  const [showStatusBar] = useState(initialPreferences.showStatusBar);
  const [nowSeconds, setNowSeconds] = useState(() => {
    const now = new Date();
    return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  });
  const fileInput = useRef<HTMLInputElement>(null);

  const activePlan = plans.find((plan) => plan.id === activeId) ?? plans[0];
  const isReadOnly = useCallback((plan: PlanDocument) => plan.syncVersion !== undefined
    && (syncStatus === "readonly" || syncConflicts.some(item => item.planId === plan.id && item.scope === plan.syncScope)),
  [syncStatus, syncConflicts]);
  const activeReadOnly = activePlan && isReadOnly(activePlan);
  const activeFrozen = Boolean(activePlan?.terminated);
  const canEditActive = !activeReadOnly && !activeFrozen;
  const activeHistory = histories[activeId] ?? emptyHistory;
  const alarmPlan = plans.find((plan) => plan.id === alarmSettings.planId);
  const alarmEvents = useMemo(() => buildAlarmEvents(alarmPlan, alarmSettings), [alarmPlan, alarmSettings]);
  const activePlanRef = useRef<PlanDocument | undefined>(activePlan);
  activePlanRef.current = activePlan;
  const setPlans = useCallback((next: SetStateAction<PlanDocument[]>) => {
    const resolved = typeof next === "function" ? next(plansRef.current) : next;
    plansRef.current = resolved;
    activePlanRef.current = resolved.find((plan) => plan.id === activeIdRef.current) ?? resolved[0];
    setPlanState(resolved);
  }, []);
  const setActiveId = useCallback((id: string) => {
    activeIdRef.current = id;
    activePlanRef.current = plansRef.current.find((plan) => plan.id === id);
    setActiveIdState(id);
  }, []);
  const markSaved = useCallback((plan: PlanDocument) => {
    const next = { ...savedRef.current, [plan.id]: planFingerprint(plan) };
    savedRef.current = next;
    setSaved(next);
  }, []);
  const dirtyPlans = plans.filter((plan) => saved[plan.id] !== planFingerprint(plan));
  const schedule = useMemo(() => activePlan ? computeSchedule(activePlan) : null, [activePlan]);
  const selected = activePlan?.activities.find((activity) => activity.id === selectedId) ?? null;
  const selectedRow = schedule?.rows.find((row) => row.id === selectedId) ?? null;
  const delays = useMemo(() => analyzeDelays(schedule?.rows ?? []), [schedule]);
  const totals = useMemo(() => groupTotals(schedule?.rows ?? []), [schedule]);
  const localCurrentRowId = useMemo(
    () => schedule ? findCurrentRowId(schedule, nowSeconds, mobile ? "allocated" : "until-next") : null,
    [nowSeconds, schedule],
  );
  const derivedRemoteExecution = useMemo(() => {
    if (!remoteExecution?.session) return remoteExecution;
    const plan = plans.find(item => item.id === remoteExecution.session!.planId);
    return executionView(plan ? sharedPlan(plan) : undefined, remoteExecution.session,
      Date.now() + serverClockOffset);
  }, [nowSeconds, plans, remoteExecution, serverClockOffset]);
  const currentRowId = derivedRemoteExecution?.session?.status === "running"
    && derivedRemoteExecution.session.planId === activePlan?.id
    ? derivedRemoteExecution.currentActivityId : localCurrentRowId;

  useEffect(() => {
    if (!selectedId && activePlan?.activities[0]) setSelectedId(activePlan.activities[0].id);
    if (selectedId && !activePlan?.activities.some((activity) => activity.id === selectedId)) {
      setSelectedId(activePlan?.activities[0]?.id ?? null);
    }
  }, [activePlan, selectedId]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ activePlanName: activePlan?.name, showStatusBar }));
    } catch { /* Saving plans remains available when preference storage is full. */ }
  }, [activePlan?.name, showStatusBar]);

  const persistWorkspace = useCallback(() => {
    saveWorkspace({ plans: plansRef.current, activeId: activeIdRef.current, saved: savedRef.current });
  }, []);

  useEffect(() => {
    try { persistWorkspace(); }
    catch { setMessage("Draft recovery unavailable. Save your plans before closing."); }
  }, [plans, activeId, saved, persistWorkspace]);

  useEffect(() => {
    const updateCurrentTime = () => {
      const now = new Date();
      setNowSeconds(now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds());
    };
    const timer = window.setInterval(updateCurrentTime, 1000);
    window.addEventListener("focus", updateCurrentTime);
    document.addEventListener("visibilitychange", updateCurrentTime);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateCurrentTime);
      document.removeEventListener("visibilitychange", updateCurrentTime);
    };
  }, []);

  useEffect(() => {
    try { localStorage.setItem(ALARMS_KEY, JSON.stringify(alarmSettings)); }
    catch { setMessage("Could not save alarm preferences."); }
    void configureAlarm(alarmEvents, alarmSettings).catch((error) => setMessage(`Alarm setup failed: ${String(error)}`));
  }, [alarmEvents, alarmSettings]);

  useEffect(() => {
    if (!alarmNotice || (alarmSettings.enabled
      && alarmEvents.some(event => event.id === alarmNotice.id && event.at <= Date.now()))) return;
    const id = alarmNotice.id;
    setAlarmNotice(undefined);
    void acknowledgeAlarm(id).catch(error => setMessage(`Could not stop reminder: ${String(error)}`));
  }, [alarmEvents, alarmNotice, alarmSettings.enabled]);

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void listenForAlarms((event) => { setAlarmNotice(event); setMessage(`Time for ${event.title}`); }, setMessage)
      .then((unlisten) => { if (disposed) unlisten(); else stop = unlisten; })
      .catch((error) => setMessage(`Alarm listener failed: ${String(error)}`));
    return () => { disposed = true; stop?.(); };
  }, []);

  const storeHistory = useCallback((id: string, history: EditHistory) => {
    historiesRef.current = { ...historiesRef.current, [id]: history };
    setHistories(historiesRef.current);
  }, []);

  const replaceActive = useCallback((next: PlanDocument | ((current: PlanDocument) => PlanDocument), undoable = true) => {
    const current = activePlanRef.current;
    if (!current) return;
    if (current.terminated) {
      setMessage("This plan has ended. Edit the day review to record changes.");
      return;
    }
    if (isReadOnly(current)) {
      setMessage("This synced workspace is read-only. Take over editing to make changes.");
      return;
    }
    const resolved = typeof next === "function" ? next(current) : next;
    if (resolved === current || planFingerprint(resolved) === planFingerprint(current)) return;
    if (undoable) storeHistory(current.id, recordEdit(historiesRef.current[current.id] ?? emptyHistory, current, editGroup.current));
    activePlanRef.current = resolved;
    setPlans((items) => items.map((item) => item.id === current.id ? resolved : item));
  }, [setPlans, storeHistory, isReadOnly]);

  const travelHistory = useCallback((redo: boolean) => {
    commitActiveEditor();
    editGroup.current = undefined;
    const current = activePlanRef.current;
    if (!current) return;
    if (current.terminated) {
      setMessage("This plan has ended. Its activity history cannot be undone here.");
      return;
    }
    if (isReadOnly(current)) {
      setMessage("This synced workspace is read-only. Take over editing to undo or redo.");
      return;
    }
    const result = stepHistory(historiesRef.current[current.id] ?? emptyHistory, current, redo);
    if (!result) return;
    storeHistory(current.id, result.history);
    setPlans((items) => items.map((item) => item.id === current.id ? result.plan : item));
    setMessage(redo ? "Last change redone" : "Last change undone");
  }, [storeHistory, setPlans, isReadOnly]);
  const undo = useCallback(() => travelHistory(false), [travelHistory]);
  const redo = useCallback(() => travelHistory(true), [travelHistory]);

  const saveDocument = useCallback(async (plan: PlanDocument, saveAs = false): Promise<PlanDocument | null> => {
    if (pendingSaves.current.has(plan.id)) return null;
    pendingSaves.current.add(plan.id);
    try {
      const text = serializeSuperMemoPlan(plan);
      const fileName = plan.sourceName ?? `${plan.name}.txt`;
      let expectedRevision = plan.sourceRevision;
      if (!saveAs && plan.sourcePath && !expectedRevision && isTauriRuntime()) {
        const disk = await readPlanFile(plan.sourcePath);
        const previous = JSON.parse(savedRef.current[plan.id] ?? "null") as [string, string] | null;
        const parsed = parseSuperMemoPlan(disk.text, disk.name);
        if (!previous || parsed.importErrors?.length || serializeSuperMemoPlan(parsed) !== previous[1]) {
          throw new Error("FILE_CONFLICT: The file changed or its previous revision is unknown.");
        }
        expectedRevision = disk.revision;
      }
      const result = !saveAs && plan.sourcePath && isTauriRuntime()
        ? await writeExistingText(plan.sourcePath, text, expectedRevision)
        : !saveAs && isTauriRuntime()
          ? await saveDefaultPlanText(fileName, text)
          : await saveText(fileName, text, "txt", { path: plan.sourcePath, revision: expectedRevision,
            otherPaths: plansRef.current.filter((item) => item.id !== plan.id && item.sourcePath).map((item) => item.sourcePath!) });
      if (!result) return null;
      const savedPlan = { ...plan, sourcePath: result.path, sourceName: result.name, sourceRevision: result.revision };
      setPlans((items) => items.map((item) => item.id === plan.id
        ? { ...item, sourcePath: result.path, sourceName: result.name, sourceRevision: result.revision } : item));
      markSaved(savedPlan);
      setMessage(`Saved ${result.path ?? result.name}`);
      return savedPlan;
    } catch (error) {
      if (String(error).includes("FILE_CONFLICT")) { setConflictId(plan.id); setCloseDialogOpen(false); }
      setMessage(`Save failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      pendingSaves.current.delete(plan.id);
    }
  }, [markSaved, setPlans]);

  const savePlan = useCallback(async (saveAs = false) => {
    commitActiveEditor();
    const plan = activePlanRef.current;
    return plan ? saveDocument(plan, saveAs) : null;
  }, [saveDocument]);

  const archivePlan = useCallback(async () => {
    commitActiveEditor();
    const plan = activePlanRef.current;
    if (!plan) return;
    if (isReadOnly(plan)) {
      setMessage("This synced workspace is read-only. Take over editing to archive it.");
      return;
    }
    const savedPlan = await saveDocument({ ...plan, archived: true });
    if (!savedPlan) return;
    const latest = plansRef.current.find((item) => item.id === plan.id);
    if (!latest || planFingerprint(latest) !== planFingerprint(plan)) {
      setMessage("Plan changed while archiving. Save and archive again.");
      return;
    }
    const copy = createDailyCopy(savedPlan, formatPlanDate());
    setPlans((items) => [...items.map((item) => item.id === plan.id ? savedPlan : item), copy]);
    setActiveId(copy.id);
    setSelectedId(copy.activities[0]?.id ?? null);
    setMessage(`Archived ${savedPlan.sourceName} and created ${copy.name}`);
  }, [saveDocument, setPlans, setActiveId, isReadOnly]);

  const finishClose = useCallback(async () => {
    if (pendingSaves.current.size) {
      setMessage("Saving is still in progress.");
      return;
    }
    try {
      persistWorkspace();
    } catch {
      if (plansRef.current.some((plan) => savedRef.current[plan.id] !== planFingerprint(plan))) {
        setMessage("Could not keep drafts. Save all plans before closing.");
        return;
      }
    }
    try {
      if (isTauriRuntime()) await getCurrentWindow().destroy();
    } catch (error) {
      setMessage(`Close failed: ${String(error)}`);
    }
  }, [persistWorkspace]);

  const requestClose = useCallback(() => {
    commitActiveEditor();
    if (plansRef.current.some((plan) => savedRef.current[plan.id] !== planFingerprint(plan))) {
      setCloseDialogOpen(true);
    } else { void finishClose(); }
  }, [finishClose]);
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      commitActiveEditor();
      try { persistWorkspace(); } catch { /* The unsaved prompt still protects the open workspace. */ }
      if (plansRef.current.some((plan) => savedRef.current[plan.id] !== planFingerprint(plan))) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (isTauriRuntime()) {
      void getCurrentWindow().onCloseRequested((event) => {
        event.preventDefault();
        requestCloseRef.current();
      }).then((stop) => { if (disposed) stop(); else unlisten = stop; })
        .catch(() => setMessage("Could not enable the window close guard. Save before closing."));
    }
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [persistWorkspace]);

  const saveAllAndClose = async () => {
    setClosing(true);
    try {
      for (const plan of plansRef.current) {
        if (savedRef.current[plan.id] !== planFingerprint(plan) && !await saveDocument(plan)) return;
      }
      if (plansRef.current.some((plan) => savedRef.current[plan.id] !== planFingerprint(plan))) return;
      await finishClose();
    } finally { setClosing(false); }
  };

  const importFiles = useCallback((files: OpenedTextFile[]) => {
    if (!files.length) return;
    commitActiveEditor();
    const unique = files.filter((file, index) => !file.path || (
      !plansRef.current.some((plan) => samePath(plan.sourcePath, file.path))
      && !files.slice(0, index).some((previous) => samePath(previous.path, file.path))));
    if (!unique.length) {
      const existing = plansRef.current.find((plan) => samePath(plan.sourcePath, files[0].path));
      if (existing) { setActiveId(existing.id); setSelectedId(null); }
      setMessage("This plan is already open.");
      return;
    }
    const imported = unique.map((file) => ({ ...parseSuperMemoPlan(file.text, file.name), sourcePath: file.path, sourceRevision: file.revision }));
    const invalid = imported.find((plan) => plan.importErrors?.length);
    if (invalid) throw new Error(`${invalid.sourceName}: ${invalid.importErrors!.join(" ")}`);
    imported.forEach(markSaved);
    setPlans((current) => [...current, ...imported]);
    setActiveId(imported[0].id);
    setSelectedId(imported[0].activities[0]?.id ?? null);
    const warnings = imported.reduce((sum, plan) => sum + (plan.diagnostics?.length ?? 0), 0);
    setMessage(`Opened ${imported.length} plan${imported.length === 1 ? "" : "s"}${warnings ? ` with ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}`);
  }, [markSaved, setPlans, setActiveId]);

  const reloadConflict = async () => {
    const current = plansRef.current.find((plan) => plan.id === conflictId);
    if (!current?.sourcePath) return;
    if (isReadOnly(current)) {
      setMessage("This synced workspace is read-only. Take over editing before loading the disk version.");
      return;
    }
    setConflictBusy(true);
    try {
      const disk = await readPlanFile(current.sourcePath);
      const parsed = parseSuperMemoPlan(disk.text, disk.name);
      if (parsed.importErrors?.length) throw new Error(parsed.importErrors.join(" "));
      const stable = preserveActivityIds(parsed, current);
      const reloaded = { ...stable, id: current.id, name: current.name, sourcePath: current.sourcePath,
        sourceRevision: disk.revision, syncVersion: current.syncVersion, syncScope: current.syncScope,
        syncConfirmed: current.syncConfirmed };
      const draft = { ...current, id: createId(), name: `${current.name} (draft)`, sourcePath: undefined,
        sourceName: undefined, sourceRevision: undefined, syncVersion: undefined, syncScope: undefined,
        syncConfirmed: undefined };
      setPlans((items) => [...items.map((plan) => plan.id === current.id ? reloaded : plan), draft]);
      storeHistory(current.id, emptyHistory);
      markSaved(reloaded);
      setActiveId(reloaded.id);
      setConflictId(undefined);
      setMessage("Disk version loaded. Your previous edits remain in a separate draft.");
    } catch (error) { setMessage(`Reload failed: ${String(error)}`); }
    finally { setConflictBusy(false); }
  };

  const restoreVersion = (text: string) => {
    const current = activePlanRef.current;
    if (!current) return;
    if (current.terminated) {
      setMessage("This plan has ended. Its activity history cannot be restored here; edit the day review instead.");
      return;
    }
    if (isReadOnly(current)) {
      setMessage("This synced workspace is read-only. Take over editing before restoring a version.");
      return;
    }
    const parsed = parseSuperMemoPlan(text);
    if (parsed.importErrors?.length) { setMessage(parsed.importErrors.join(" ")); return; }
    editGroup.current = undefined;
    replaceActive({ ...preserveActivityIds(parsed, current), id: current.id, name: current.name,
      sourceName: current.sourceName, sourcePath: current.sourcePath, sourceRevision: current.sourceRevision,
      syncVersion: current.syncVersion, syncScope: current.syncScope, syncConfirmed: current.syncConfirmed });
    setModal(null);
    setMessage("Version restored as an unsaved draft.");
  };

  const openAlarms = () => {
    commitActiveEditor();
    if (!alarmSettings.enabled && activePlanRef.current) {
      setAlarmSettings((previous) => ({ ...previous, planId: activePlanRef.current!.id, date: alarmDate(activePlanRef.current!) }));
    }
    setModal("alarms");
  };

  const refreshConflicts = useCallback(async (client: SyncClient) => {
    const conflicts = await planConflicts(client.scope);
    if (syncClientRef.current === client) setSyncConflicts(conflicts);
    return conflicts;
  }, []);

  const mergeRemotePlans = useCallback(async (remotePlans: PlanDocument[]) => {
    const client = syncClientRef.current;
    if (!client) return;
    const updates = new Map<string, PlanDocument>();
    const preserved = new Map<string, PlanDocument>();
    for (const incoming of remotePlans) {
      if (incoming.syncScope !== client.scope) continue;
      updates.set(incoming.id, incoming);
    }
    if (!updates.size) return;
    // Recheck the live workspace after each asynchronous save. Typing or another
    // snapshot can change a plan while IndexedDB is writing a different one.
    for (;;) {
      const draft = plansRef.current.find(current => {
        const incoming = updates.get(current.id);
        if (!incoming || preserved.get(current.id) === current
          || (current.syncScope && current.syncScope !== client.scope)
          || (incoming.syncVersion ?? 0) <= (current.syncVersion ?? 0)) return false;
        const fingerprint = syncFingerprint(current);
        return fingerprint !== current.syncConfirmed && fingerprint !== incoming.syncConfirmed;
      });
      if (!draft) break;
      await preservePlanConflict(client.scope, draft.id, draft);
      if (syncClientRef.current !== client) return;
      preserved.set(draft.id, draft);
    }
    const reset = { ...historiesRef.current };
    const merged = plansRef.current.map(current => {
      const incoming = updates.get(current.id);
      if (!incoming) return current;
      updates.delete(current.id);
      if (current.syncScope && current.syncScope !== client.scope) return current;
      if (current.syncVersion === incoming.syncVersion && !current.syncConfirmed
        && syncFingerprint(current) === incoming.syncConfirmed) {
        return { ...current, syncConfirmed: incoming.syncConfirmed };
      }
      if ((current.syncVersion ?? 0) >= (incoming.syncVersion ?? 0)) return current;
      reset[current.id] = emptyHistory;
      return { ...incoming, sourcePath: current.sourcePath, sourceName: current.sourceName, sourceRevision: current.sourceRevision };
    });
    setPlans([...merged, ...updates.values()]);
    historiesRef.current = reset;
    setHistories(reset);
    if (preserved.size) {
      await refreshConflicts(client);
      setMessage("Conflicting edits saved. Compare both versions in Sync conflicts.");
    } else {
      setMessage(`Pulled ${remotePlans.length} plan(s) from server.`);
    }
  }, [refreshConflicts, setPlans]);

  const applyCloudAction = async ({ choice, candidate, head, conflict, revision }: CloudAction) => {
    const client = syncClientRef.current;
    if (!client || client !== syncClient || (conflict && conflict.scope !== client.scope)) {
      throw new Error("Sync connection changed. Reopen this window.");
    }
    const id = head.id;
    if (choice === "copy" || choice === "both") {
      const copyId = conflict?.requestId ?? createId();
      const suffix = conflict ? " (offline draft)" : ` (v${revision?.version})`;
      const draft: PlanDocument = { ...sharedPlan(candidate), id: copyId, name: candidate.name.slice(0, 300 - suffix.length) + suffix };
      if (conflict?.localActivities) draft.activities = conflict.localActivities;
      const next = plansRef.current.some(plan => plan.id === copyId) ? plansRef.current : [...plansRef.current, draft];
      saveWorkspace({ plans: next, activeId: copyId, saved: savedRef.current });
      setPlans(next);
      setActiveId(copyId);
    }
    if (choice !== "copy") {
      let result = head;
      if (choice === "local" || choice === "restore") {
        if (!client.lease) throw new Error("LEASE_EXPIRED");
        const pending = await pendingPlanEdits(client.scope);
        const current = plansRef.current.find(item => item.id === id);
        if (client !== syncClientRef.current || current?.syncScope !== client.scope
          || pending.some(item => item.planId === id) || syncFingerprint(current) !== current.syncConfirmed) {
          throw new Error("Wait for local edits to sync and refresh the comparison.");
        }
        if ((current.syncVersion ?? 0) > head.version) throw new Error("VERSION_CONFLICT");
        result = revision ? await client.restoreHistory(id, revision.id, head.version)
          : await client.resolveWithLocal(candidate, head.version);
      } else if (choice === "server") {
        result = await client.plan(id);
        if (result.version !== head.version) throw new Error("VERSION_CONFLICT");
      }
      if (client !== syncClientRef.current) throw new Error("Sync connection changed. Reopen this window.");
      await mergeRemotePlans([planFromServer(result, client.scope)]);
      const localActivities = conflict?.localActivities;
      if (choice === "local" && localActivities) {
        setPlans(items => items.map(item => item.id === id && item.syncScope === client.scope && item.syncVersion === result.version
          ? { ...item, activities: localActivities } : item));
      }
    }
    if (conflict) {
      persistWorkspace();
      await dismissPlanConflict(conflict);
      const remaining = await refreshConflicts(client);
      if (remaining.length) return;
    }
    setModal(null);
    setMessage(choice === "copy" || choice === "both" ? "Opened a separate local copy."
      : choice === "server" ? "Kept the server version." : "Saved a new cloud version.");
  };

  const flushPendingSync = useCallback(async (client: SyncClient) => {
    if (syncClientRef.current !== client || !client.lease) return false;
    if (syncFlushActiveRef.current) return syncFlushActiveRef.current;
    const operation = (async () => {
      let failed = false;
      try {
        const pending = await pendingPlanEdits(client.scope);
        if (syncClientRef.current !== client) return false;
        setPendingSyncCount(pending.length);
        if (pending.length) setSyncStatus("syncing");
        for (const item of pending) {
          if (!client.lease || syncClientRef.current !== client) return false;
          const prepared = await preparePlanEdit(client.scope, item.planId, client.device.id, client.lease.epoch);
          if (!prepared) continue;
          if (!client.lease || syncClientRef.current !== client) return false;
          try {
            const { request, saved } = await sendQueuedEdit(client, prepared);
            await acknowledgePlanEdit(client.scope, request.requestId, saved);
            if (syncClientRef.current !== client) return false;
            const synchronizedAt = new Date().toISOString();
            localStorage.setItem(lastSyncKey(client.scope), synchronizedAt); setLastSyncAt(synchronizedAt);
            const confirmed = planFromServer(saved, client.scope);
            const sentFingerprint = syncFingerprint(request.plan);
            setPlans(items => items.map(current => {
              if (current.id !== saved.id || current.syncScope !== client.scope || (current.syncVersion ?? 0) > saved.version) return current;
              if (syncFingerprint(current) === sentFingerprint) {
                return { ...confirmed, activities: current.activities, sourcePath: current.sourcePath,
                  sourceName: current.sourceName, sourceRevision: current.sourceRevision };
              }
              return { ...current, syncVersion: saved.version, syncConfirmed: confirmed.syncConfirmed };
            }));
          } catch (error: any) {
            if (syncClientRef.current !== client) return false;
            failed = true;
            const code = error?.body?.error ?? (error instanceof Error ? error.message : String(error));
            if (code === "LEASE_EXPIRED") {
              client.lease = undefined;
              setCurrentLease(undefined);
              setSyncStatus("readonly");
            } else if (code === "VERSION_CONFLICT") {
              const head = await client.plan(item.planId).catch(error => {
                setMessage(`Could not load the conflicting server version: ${String(error)}`);
                return undefined;
              });
              if (!head) { setSyncStatus("offline"); return false; }
              const remote = planFromServer(head, client.scope);
              if (syncClientRef.current !== client) return false;
              if (remote.syncConfirmed === syncFingerprint(prepared.plan)) {
                await acknowledgePlanEdit(client.scope, prepared.requestId, head);
                setPlans(items => items.map(current => current.id === head.id && current.syncScope === client.scope
                  && (current.syncVersion ?? 0) < head.version
                  ? { ...current, syncVersion: head.version, syncConfirmed: remote.syncConfirmed } : current));
              } else {
                await mergeRemotePlans([remote]);
                // Recover queued-only drafts, but leave edits based on the new head alone.
                await preservePlanConflict(client.scope, item.planId, undefined, head.version);
                await refreshConflicts(client);
                setMessage("Server version changed. Review saved drafts in Sync conflicts.");
              }
              setSyncStatus("online");
              continue;
            } else {
              setSyncStatus("offline");
            }
            setMessage(`Sync failed: ${code}`);
            break;
          }
        }
        const remaining = await pendingPlanEdits(client.scope);
        if (syncClientRef.current !== client || !client.lease) return false;
        setPendingSyncCount(remaining.length);
        if (!failed) setSyncStatus(remaining.length ? "syncing" : "online");
        return !failed;
      } catch (error) {
        if (syncClientRef.current !== client) return false;
        setSyncStatus("storage-error");
        setMessage(`Sync queue unavailable: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    })();
    syncFlushActiveRef.current = operation;
    try { return await operation; }
    finally { if (syncFlushActiveRef.current === operation) syncFlushActiveRef.current = undefined; }
  }, [mergeRemotePlans, refreshConflicts, setPlans]);

  const connectSync = useCallback((client: SyncClient) => {
    const acquired = client.lease;
    syncCleanupRef.current?.();
    client.lease = acquired;
    syncClientRef.current = client;
    setSyncClient(client);
    setLastSyncAt(localStorage.getItem(lastSyncKey(client.scope)) ?? undefined);
    setCurrentLease(client.lease);
    setSyncStatus(client.lease ? "connecting" : "readonly");
    let disposed = false;
    let firstPull = true;
    const stop = watchSnapshots(client, async snapshot => {
      const serverNow = Date.parse(snapshot.execution.serverTime);
      const ours = snapshot.lease?.deviceId === client.device.id && snapshot.lease.expiresAt > serverNow;
      const recovered = !client.lease && ours;
      client.lease = ours ? snapshot.lease! : undefined;
      setCurrentLease(snapshot.lease ?? undefined);
      if (firstPull) await refreshConflicts(client);
      // An echo can arrive before the HTTP acknowledgement. Let the upload
      // rebase any newer typing before comparing the incoming plan.
      if (snapshot.plans.length && syncFlushActiveRef.current) await syncFlushActiveRef.current;
      if (disposed) return;
      if (snapshot.plans.length) await mergeRemotePlans(snapshot.plans.map(plan => planFromServer(plan, client.scope)));
      if (disposed) return;
      setRemoteExecution(snapshot.execution);
      setServerClockOffset(serverNow - Date.now());
      const synchronizedAt = new Date().toISOString();
      localStorage.setItem(lastSyncKey(client.scope), synchronizedAt);
      setLastSyncAt(synchronizedAt);
      setSyncStatus(previous => {
        if (!ours) return "readonly";
        return previous === "offline" || previous === "connecting" || previous === "readonly" ? "online" : previous;
      });
      if (ours && (firstPull || recovered)) void flushPendingSync(client);
      firstPull = false;
    }, error => {
      setSyncStatus(client.lease ? "offline" : "readonly");
      setMessage(`Sync interrupted. Retrying: ${String(error)}`);
    });
    const interval = window.setInterval(() => {
      if (disposed || !client.lease) return;
      const epoch = client.lease.epoch;
      void client.renew().then(lease => {
        if (disposed || client.lease?.epoch !== epoch) return;
        setCurrentLease(lease);
        void flushPendingSync(client);
      }).catch(error => {
        if (disposed || client.lease?.epoch !== epoch) return;
        if (String(error).includes("LEASE_EXPIRED")) {
          client.lease = undefined;
          setCurrentLease(undefined);
          setSyncStatus("readonly");
        } else {
          setSyncStatus("offline");
        }
      });
    }, 20_000);
    const cleanup = () => {
      disposed = true;
      window.clearInterval(interval);
      stop();
      client.lease = undefined;
      syncFlushActiveRef.current = undefined;
      syncClientRef.current = undefined;
      setSyncClient(undefined);
      setSyncConflicts([]);
      setCurrentLease(undefined);
      setSyncStatus("offline");
    };
    syncCleanupRef.current = cleanup;
    return cleanup;
  }, [flushPendingSync, mergeRemotePlans, refreshConflicts]);

  const disconnectSync = useCallback(() => {
    syncCleanupRef.current?.();
    syncCleanupRef.current = undefined;
    setRemoteExecution(undefined);
    setServerClockOffset(0);
    setPendingSyncCount(0);
    setLastSyncAt(undefined);
  }, []);

  const changeSyncEnabled = useCallback((enabled: boolean) => {
    localStorage.setItem("supermemo-plan-sync-enabled", String(enabled));
    setSyncEnabled(enabled);
    if (!enabled) disconnectSync();
  }, [disconnectSync]);

  useEffect(() => {
    if (!syncEnabled || !(isTauriRuntime() || vault)) return;
    const url = localStorage.getItem("supermemo-plan-sync-url");
    const username = localStorage.getItem("supermemo-plan-sync-username");
    if (!url || !username) return;
    let disposed = false;
    void (async () => {
      const client = new SyncClient(url);
      try {
        if (!await client.resume(username) || disposed) return;
        try { await client.acquire(false); }
        catch (error) { if (!String(error).includes("LEASE_HELD")) throw error; }
        if (!disposed) connectSync(client);
      } catch (error) {
        if (!disposed) { setSyncStatus("offline"); setMessage(`Automatic sync reconnect failed: ${String(error)}`); }
      }
    })();
    return () => { disposed = true; };
  }, [connectSync, syncEnabled]);

  useEffect(() => {
    let disposed = false;
    const persist = async () => {
      try {
        for (const plan of plansRef.current) {
          if (disposed) return;
          if (!plan.syncScope || plan.syncVersion === undefined || syncFingerprint(plan) === plan.syncConfirmed) continue;
          await queuePlanEdit(plan.syncScope, plan);
        }
        const client = syncClientRef.current;
        if (disposed || !client) return;
        setPendingSyncCount((await pendingPlanEdits(client.scope)).length);
        window.clearTimeout(syncTimer.current);
        syncTimer.current = window.setTimeout(() => void flushPendingSync(client), 700);
      } catch (error) {
        if (!disposed) {
          setSyncStatus("storage-error");
          setMessage(`Draft sync storage failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    };
    void persist();
    return () => { disposed = true; window.clearTimeout(syncTimer.current); };
  }, [plans, flushPendingSync]);

  useEffect(() => () => syncCleanupRef.current?.(), []);

  const confirmedExecutionPlan = useCallback(async (client: SyncClient, planId: string) => {
    // An earlier background flush may already have read an empty queue before this edit.
    const active = syncFlushActiveRef.current;
    if (active && !await active) throw new Error("Previous changes are still pending. Try again after sync.");
    const plan = plansRef.current.find(item => item.id === planId);
    if (client !== syncClientRef.current || !client.lease || plan?.syncScope !== client.scope) {
      throw new Error("LEASE_EXPIRED");
    }
    if (syncFingerprint(plan) !== plan.syncConfirmed) await queuePlanEdit(client.scope, plan);
    const uploaded = await flushPendingSync(client);
    if (!uploaded || (await pendingPlanEdits(client.scope)).length) {
      throw new Error("The latest plan changes are not confirmed by the server.");
    }
    const execution = await client.execution();
    const current = plansRef.current.find(item => item.id === planId);
    if (client !== syncClientRef.current || !client.lease || current?.syncScope !== client.scope
      || current.syncVersion === undefined || syncFingerprint(current) !== current.syncConfirmed) {
      throw new Error("The latest plan changes are not confirmed by the server.");
    }
    return { plan: current, baseVersion: current.syncVersion, execution };
  }, [flushPendingSync]);

  const runRemoteStart = useCallback(async (body: Record<string, unknown>) => {
    const client = syncClientRef.current;
    if (!client?.lease) throw new Error("LEASE_EXPIRED");
    // Delay any duration edit until after the user has confirmed a plan switch.
    if (mobile && typeof body.activityId === "string") {
      const current = activePlanRef.current;
      if (!current || current.id !== body.planId || current.syncScope !== client.scope ||
          current.syncVersion !== body.baseVersion || current.terminated || isReadOnly(current)) {
        throw new Error("VERSION_CONFLICT");
      }
      const prepared = withStartDuration(current, body.activityId);
      if (prepared !== current) {
        // Check the server's scheduling rules before publishing the duration.
        beginExecution(sharedPlan(prepared), body.activityId, String(body.planDate), String(body.timezone),
          Date.now() + serverClockOffset);
        replaceActive(prepared);
        const confirmed = await confirmedExecutionPlan(client, current.id);
        body = {...body, baseVersion:confirmed.baseVersion};
      }
    }
    const result = await client.start(body);
    await mergeRemotePlans([planFromServer(result.plan, client.scope)]);
    setRemoteExecution(result.execution);
    setServerClockOffset(Date.parse(result.execution.serverTime) - Date.now());
    setPendingRemoteStart(undefined);
    setMessage("Execution started on sync server.");
    if (mobile && body.planId === activePlanRef.current?.id) setCelebration(n => n + 1);
  }, [confirmedExecutionPlan, isReadOnly, mergeRemotePlans, replaceActive, serverClockOffset]);

  const beginById = useCallback((activityId: string | null) => {
    if (!activityId || !activePlan || (mobile && starting.current)) return;
    if (activePlan.terminated) {
      setMessage("This plan has ended. Edit the day review before starting a new day.");
      return;
    }
    const client = syncClientRef.current;
    if (client?.lease && activePlan.syncScope === client.scope && activePlan.syncVersion !== undefined) {
      starting.current = true;
      void (async () => {
        const { plan, baseVersion, execution } = await confirmedExecutionPlan(client, activePlan.id);
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const dateParts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: timezone,
          year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(execution.serverTime)).map(part => [part.type, part.value]));
        const planDate = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
        const body = { planId: plan.id, activityId, planDate,
          timezone, baseVersion,
          executionVersion: execution.session?.version ?? 0, replaceSessionId: null };
        if (execution.session?.status === "running" && execution.session.planId !== plan.id) {
          setPendingRemoteStart({ ...body, replaceSessionId: execution.session.id });
          return;
        }
        await runRemoteStart(body);
      })()
        .catch((error) => setMessage(`Remote start failed: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => { starting.current = false; });
      return;
    }
    if (!mobile) {
      replaceActive(plan => beginActivity(plan, activityId));
      return;
    }
    if (!canEditActive || activePlanRef.current?.id !== activePlan.id) return;
    const prepared = withStartDuration(activePlan, activityId);
    const next = beginActivity(prepared, activityId);
    const now = new Date();
    const seconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    const result = computeSchedule(next);
    const task = result.rows.find(item => item.id === activityId);
    if (!task || findCurrentRowId(result, seconds, "allocated") !== activityId) {
      setMessage(tr("Cannot start now. Check the plan hours and fixed start times.", "当前无法开始，请检查可用时长和固定开始时间。"));
      return;
    }
    replaceActive(next);
    setSelectedId(activityId);
    setNowSeconds(seconds);
    setMessage(tr("Started · ", "已开始 · ") + task.title + (prepared !== activePlan
      ? tr(" · Duration set to 30 min", " · 已补为 30 分钟") : ""));
    setCelebration(n => n + 1);
  }, [activePlan, canEditActive, confirmedExecutionPlan, replaceActive, runRemoteStart]);

  const localDateAndTimezone = useCallback((at: Date) => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(at).map(part => [part.type, part.value]));
    return { planDate: `${parts.year}-${parts.month}-${parts.day}`, timezone };
  }, []);

  const openDayReview = useCallback(() => {
    commitActiveEditor();
    const plan = activePlanRef.current;
    if (!plan || plan.archived) return;
    const client = syncClientRef.current;
    const request = ++reviewRequest.current;
    if (mobile) setPreviewFailed(false);
    const failed = (error: unknown) => {
      if (mobile && request !== reviewRequest.current) return;
      if (mobile) setPreviewFailed(true);
      setMessage(`Could not open day review: ${error instanceof Error ? error.message : String(error)}`);
    };

    // A saved review is opened directly so that explanations remain editable
    // after the activity table has been frozen.
    if (plan.terminated && plan.dayReview) {
      setDayReviewState({
        planId: plan.id,
        endedPlan: plan,
        review: plan.dayReview,
        existing: true,
        remote: client?.lease && plan.syncScope === client.scope && plan.syncVersion !== undefined
          ? { baseVersion: plan.syncVersion, editOnly: true }
          : undefined,
      });
      if (!mobile) setModal("day-review");
      return;
    }

    if (client?.lease && plan.syncScope === client.scope && plan.syncVersion !== undefined) {
      void (async () => {
        const { plan: currentPlan, baseVersion, execution } = await confirmedExecutionPlan(client, plan.id);
        if (mobile && (request !== reviewRequest.current || activePlanRef.current?.id !== plan.id)) return;
        setRemoteExecution(execution);
        setServerClockOffset(Date.parse(execution.serverTime) - Date.now());
        const session = execution.session;
        if (!session || session.planId !== currentPlan.id) throw new Error("NO_EXECUTION");
        const endedAt = Date.parse(execution.serverTime);
        if (!Number.isFinite(endedAt)) throw new Error("INVALID_END_TIME");
        const endedPlan = {
          ...currentPlan,
          ...terminateExecution(sharedPlan(currentPlan), session, endedAt),
        };
        const review = buildDayReview(currentPlan, endedPlan, {
          planDate: session.planDate, timezone: session.timezone,
          endedAt: execution.serverTime, sessionId: session.id,
        }, currentPlan.dayReview);
        setDayReviewState({ planId: currentPlan.id, endedPlan, review,
          remote: { sessionId: session.id, executionVersion: session.version, baseVersion } });
        if (!mobile) setModal("day-review");
      })().catch(failed);
      return;
    }

    try {
      const endedAt = new Date();
      const endedPlan = terminatePlanAt(plan, endedAt);
      const context = localDateAndTimezone(endedAt);
      const review = buildDayReview(plan, endedPlan, { ...context, endedAt: endedAt.toISOString() }, plan.dayReview);
      setDayReviewState({ planId: plan.id, endedPlan, review });
      if (!mobile) setModal("day-review");
    } catch (error) {
      failed(error);
    }
  }, [confirmedExecutionPlan, localDateAndTimezone]);

  const submitDayReview = useCallback(async (review: DayReview) => {
    const state = dayReviewState;
    if (!state) return;
    const client = syncClientRef.current;
    let finalized = { ...state.endedPlan, terminated: true, dayReview: review };
    try {

      // End the server execution first. The response is retained in local state
      // before the text file is written, making a failed disk write retryable.
      if (state.remote && !state.remote.editOnly) {
        if (!client?.lease || !state.remote.sessionId || state.remote.executionVersion === undefined) {
          throw new Error("LEASE_EXPIRED");
        }
        const result = await client.endDay({
          sessionId: state.remote.sessionId,
          executionVersion: state.remote.executionVersion,
          baseVersion: state.remote.baseVersion,
          endedAt: review.endedAt,
          review,
        });
        const localBinding = plansRef.current.find(item => item.id === state.planId);
        const confirmed = planFromServer(result.plan, client.scope);
        finalized = { ...confirmed, sourcePath: localBinding?.sourcePath, sourceName: localBinding?.sourceName,
          sourceRevision: localBinding?.sourceRevision, dayReview: review, terminated: true };
        await mergeRemotePlans([confirmed]);
        setRemoteExecution(result.execution);
        setServerClockOffset(Date.parse(result.execution.serverTime) - Date.now());
        setDayReviewState({ planId: finalized.id, endedPlan: finalized, review, existing: state.existing });
      } else if (state.remote?.editOnly) {
        if (!client?.lease) throw new Error("LEASE_EXPIRED");
        const current = plansRef.current.find(item => item.id === state.planId);
        if (current?.syncVersion === undefined) throw new Error("PLAN_NOT_AVAILABLE");
        const saved = await client.commit(finalized, state.remote.baseVersion);
        finalized = { ...planFromServer(saved, client.scope), sourcePath: current.sourcePath,
          sourceName: current.sourceName, sourceRevision: current.sourceRevision, dayReview: review, terminated: true };
        await mergeRemotePlans([finalized]);
        setDayReviewState({ planId: finalized.id, endedPlan: finalized, review, existing: true });
      }

      const savedPlan = mobile ? finalized : await saveDocument(finalized);
      if (!savedPlan) {
        // Keep the dialog open so a failed local write can be retried without
        // losing the review snapshot or ending the execution again.
        setDayReviewState({ planId: finalized.id, endedPlan: finalized, review, existing: state.existing });
        setMessage(state.remote
          ? "The server saved the review, but the local .txt could not be written. Retry saving."
          : "The review was not written to the local .txt. Retry saving.");
        return;
      }
      const persisted = { ...finalized, sourcePath: savedPlan.sourcePath, sourceName: savedPlan.sourceName, sourceRevision: savedPlan.sourceRevision };
      setPlans(items => items.map(item => item.id === persisted.id ? persisted : item));
      activePlanRef.current = persisted;
      storeHistory(persisted.id, emptyHistory);
      markSaved(persisted);
      setDayReviewState(undefined);
      setModal(null);
      setMessage(`Day review saved for ${persisted.name}`);
    } catch (error) {
      if (state.remote && client && client === syncClientRef.current && error instanceof Error
        && ["VERSION_CONFLICT", "EXECUTION_VERSION_CONFLICT", "LEASE_EXPIRED"].includes(error.message)) {
        try {
          await preservePlanConflict(client.scope, state.planId, finalized);
          await refreshConflicts(client);
          setDayReviewState(undefined);
          setModal("sync-conflicts");
          setMessage("Review saved as a conflicting draft. Compare it with the server version.");
        } catch (storageError) {
          setMessage(`Could not preserve the review. Keep this window open: ${String(storageError)}`);
        }
        return;
      }
      setMessage(`Day review save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [dayReviewState, markSaved, mergeRemotePlans, refreshConflicts, saveDocument, setPlans, storeHistory]);

  const openPlans = useCallback(async () => {
    try {
      const nativeFiles = await openNativeTextFiles();
      if (nativeFiles !== null) {
        importFiles(nativeFiles);
      } else {
        fileInput.current?.click();
      }
    } catch (error) {
      setMessage(`Open failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [importFiles]);

  const exportHtml = useCallback(async () => {
    commitActiveEditor();
    const plan = activePlanRef.current;
    if (!plan) return;
    try {
      const name = `${plan.name}.htm`;
      if (await saveText(name, exportScheduleHtml(plan, computeSchedule(plan).rows), "htm")) setMessage(`Exported ${name}`);
    } catch (error) { setMessage(`Export failed: ${String(error)}`); }
  }, []);

  const exportMarkdown = useCallback(async () => {
    commitActiveEditor();
    const plan = activePlanRef.current;
    if (!plan) return;
    try {
      const name = `${plan.name}.md`;
      if (await saveText(name, exportScheduleMarkdown(computeSchedule(plan).rows), "md")) setMessage(`Exported ${name}`);
    } catch (error) { setMessage(`Export failed: ${String(error)}`); }
  }, []);

  const exportAnalysisHtml = useCallback(async () => {
    commitActiveEditor();
    const plan = activePlanRef.current;
    if (!plan?.dayReview) return;
    try {
      const name = `${plan.name} - analysis.htm`;
      if (await saveText(name, exportDayReviewHtml(plan, plan.dayReview), "htm")) setMessage(`Exported ${name}`);
    } catch (error) { setMessage(`Analysis export failed: ${String(error)}`); }
  }, []);

  const exportAnalysisMarkdown = useCallback(async () => {
    commitActiveEditor();
    const plan = activePlanRef.current;
    if (!plan?.dayReview) return;
    try {
      const name = `${plan.name} - analysis.md`;
      if (await saveText(name, exportDayReviewMarkdown(plan, plan.dayReview), "md")) setMessage(`Exported ${name}`);
    } catch (error) { setMessage(`Analysis export failed: ${String(error)}`); }
  }, []);

  const exportImage = useCallback(async () => {
    commitActiveEditor();
    if (!activePlan) return;
    try {
      if (await copyCompactScreenshot()) setMessage("Compact image copied to clipboard");
    } catch (error) {
      setMessage(`Image copy failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [activePlan]);

  const insertAfterSelected = useCallback((afterId = selectedId ?? undefined) => {
    const activityId = createId();
    replaceActive((plan) => addActivityAfter(plan, afterId, activityId));
    setSelectedId(activityId);
    setMessage("New activity inserted");
    return activityId;
  }, [replaceActive, selectedId]);

  const focusSelectedActivity = useCallback(() => {
    if (!selectedId) return;
    requestAnimationFrame(() => {
      const input = [...document.querySelectorAll<HTMLInputElement>(".activity-input")]
        .find((element) => element.dataset.activityId === selectedId);
      input?.focus();
      input?.select();
    });
  }, [selectedId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (modal || closeDialogOpen || conflictId) return;
      const target = event.target;
      const typing = target instanceof HTMLElement && target.matches("input, textarea, select, [contenteditable='true']");
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void savePlan(event.shiftKey);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
        event.preventDefault();
        void openPlans();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !typing) {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
      } else if (event.ctrlKey && event.key.toLowerCase() === "y" && !typing) {
        event.preventDefault();
        redo();
      } else if (event.key === "Delete" && selectedId && !typing && !modal) {
        replaceActive((plan) => deleteActivity(plan, selectedId));
      } else if (event.key === "F2" && selectedId && !modal) {
        event.preventDefault();
        focusSelectedActivity();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusSelectedActivity, modal, closeDialogOpen, conflictId, openPlans, replaceActive, savePlan, selectedId, undo, redo]);

  if (!activePlan || !schedule) return null;

  const desiredMinutes = activePlan.activities.reduce((sum, activity) => sum + activity.lengthMinutes, 0);
  const allocatedMinutes = Math.round(schedule.rows.reduce((sum, row) => sum + row.actLenSeconds, 0) / 60);
  const canEndDay = activePlan.archived ? false
    : activePlan.terminated ? !activeReadOnly
      : activePlan.syncVersion !== undefined
        ? Boolean(!activeReadOnly && syncClient?.lease && activePlan.syncScope === syncClient.scope && remoteExecution?.session?.planId === activePlan.id)
        : canEditActive;

  return (
    <main className={mobile ? "phone-shell" : "app-shell"} onFocusCapture={(event) => {
      if (event.target instanceof HTMLInputElement) editGroup.current = createId();
    }} onBlur={(event) => { if (event.target instanceof HTMLInputElement) editGroup.current = undefined; }}>
      {mobile ? <MobilePlanner key={activePlan.id} plan={activePlan} plans={plans} schedule={schedule}
        now={nowSeconds} preview={dayReviewState?.planId === activePlan.id ? dayReviewState.review : undefined}
        saveReview={submitDayReview} previewFailed={previewFailed}
        clearPreview={() => { reviewRequest.current++; setDayReviewState(undefined); setPreviewFailed(false); }}
        current={currentRowId} select={setSelectedId} celebration={celebration}
        session={remoteExecution?.session ?? undefined} clockOffset={serverClockOffset}
        switchPlan={setActiveId} change={replaceActive} editable={Boolean(canEditActive)}
        create={() => { const plan = newPlan(); setPlans(items => [...items, plan]); setActiveId(plan.id); }}
        undo={activeHistory.past.length ? undo : undefined} redo={activeHistory.future.length ? redo : undefined}
        begin={beginById} review={canEndDay ? openDayReview : undefined}
        history={syncClient && activePlan.syncScope === syncClient.scope ? () => setModal("cloud-history") : undefined}
        sync={() => setModal("sync")} status={syncStatus} pending={pendingSyncCount}
        conflictCount={syncConflicts.length} conflicts={() => setModal("sync-conflicts")} message={message}
      /> : <>
      <header
        className="window-titlebar"
        data-tauri-drag-region
        onDoubleClick={() => { if (isTauriRuntime()) void getCurrentWindow().toggleMaximize(); }}
      >
        <span className="app-mark">S</span>
        <span>Schedule plan{dirtyPlans.some((plan) => plan.id === activeId) ? " *" : ""}</span>
        {isTauriRuntime() ? (
          <div className="window-controls">
            <button type="button" title="Minimize" onClick={() => void getCurrentWindow().minimize()}><Minus aria-hidden="true" /></button>
            <button type="button" title="Maximize" onClick={() => void getCurrentWindow().toggleMaximize()}><Square aria-hidden="true" /></button>
            <button type="button" className="close-window" title="Close" onClick={requestClose}><X aria-hidden="true" /></button>
          </div>
        ) : <span className="runtime-label">Web preview</span>}
      </header>

      <section className="command-strip">
        <div className="plan-controls">
          <label className="sr-only" htmlFor="plan-select">Plan</label>
          <div
            className="plan-select-wrap"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setPlanListOpen(false);
            }}
          >
            <input
              id="plan-select"
              className="plan-name-input"
              aria-label="Plan name"
              value={activePlan.name}
              readOnly={!canEditActive}
              title="Click to rename"
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => replaceActive({ ...activePlan, name: event.target.value })}
              onBlur={(event) => {
                const name = event.currentTarget.value.trim() || formatPlanDate();
                if (name !== activePlan.name) replaceActive({ ...activePlan, name });
                setMessage(`Plan renamed to ${name}`);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
            <button
              type="button"
              className="plan-picker"
              title="Switch plan"
              aria-label="Switch plan"
              aria-haspopup="listbox"
              aria-expanded={planListOpen}
              onClick={() => {
                setMenuOpen(false);
                setPlanListOpen((open) => !open);
              }}
            >
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            {planListOpen ? (
              <div className="plan-dropdown" role="listbox" aria-label="Plans">
                {plans.map((plan) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={plan.id === activeId}
                    className={plan.id === activeId ? "is-active" : ""}
                    key={plan.id}
                    onClick={() => {
                      setActiveId(plan.id);
                      setSelectedId(null);
                      setPlanListOpen(false);
                    }}
                  >
                    {plan.name}{saved[plan.id] !== planFingerprint(plan) ? " *" : ""}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <input
            className="hours-input"
            aria-label="Plan hours"
            type="number"
            min="0"
            max="48"
            step="0.25"
            value={activePlan.hours}
            disabled={!canEditActive}
            onChange={(event) => replaceActive({ ...activePlan, hours: Math.max(0, Number(event.target.value) || 0) })}
          />
          <span className="hours-label">hours</span>
        </div>

        <div className="toolbar-wrap">
          <Toolbar
            onMenu={() => {
              setPlanListOpen(false);
              setMenuOpen((open) => !open);
            }}
            onSave={() => void savePlan()}
            onBegin={() => beginById(selectedId)}
            onExport={() => void exportHtml()}
            onDelays={() => setModal("delays")}
            onEdit={focusSelectedActivity}
              onTotals={() => setModal("totals")}
              onAdjust={() => replaceActive((plan) => adjustPlan(plan, schedule.rows))}
              onSplit={() => setModal("split")}
              onFix={() => selectedRow && replaceActive((plan) => fixActivity(plan, selectedRow))}
            canAct={Boolean(selected) && canEditActive}
              menuOpen={menuOpen}
          />
          <button type="button" className="undo-button" title="Undo" disabled={!canEditActive || !activeHistory.past.length} onClick={undo}>
            <Undo2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className="undo-button extra-tool" title="Redo" disabled={!canEditActive || !activeHistory.future.length} onClick={redo}>
            <Redo2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className={`undo-button extra-tool${syncConflicts.length ? " has-conflicts" : syncStatus === "online" ? " is-active" : ""}`} title={`Sync server (${syncConflicts.length ? "conflict" : syncStatus})`} onClick={() => setModal("sync")}>
            <Cloud size={14} aria-hidden="true" />
          </button>
          <button type="button" className={`undo-button extra-tool${alarmSettings.enabled ? " is-active" : ""}`} title="Task alarms" aria-pressed={alarmSettings.enabled} onClick={openAlarms}>
            <Bell size={14} aria-hidden="true" />
          </button>
          {menuOpen ? (
            <PlanMenu
              onClose={() => setMenuOpen(false)}
              onNew={() => {
                const plan = newPlan();
                setPlans((current) => [...current, plan]);
                setActiveId(plan.id);
                setSelectedId(plan.activities[0]?.id ?? null);
              }}
              onOpen={() => void openPlans()}
              onSaveAs={() => void savePlan(true)}
              onExportMarkdown={() => void exportMarkdown()}
              onExportAnalysisHtml={() => void exportAnalysisHtml()}
              onExportAnalysisMarkdown={() => void exportAnalysisMarkdown()}
              onExportImage={() => void exportImage()}
              onInsert={() => replaceActive((plan) => addActivity(plan, selectedId ?? undefined))}
              onDelete={() => selectedId && replaceActive((plan) => deleteActivity(plan, selectedId))}
              onMerge={() => selectedId && replaceActive((plan) => mergeActivity(plan, selectedId))}
              onEndDay={() => void openDayReview()}
              onArchive={() => void archivePlan()}
              onReset={() => replaceActive((plan) => resetPlan(plan, schedule.rows))}
              onHistory={() => { commitActiveEditor(); setModal("history"); }}
              canHistory={Boolean(activePlan.sourcePath) && isTauriRuntime()}
              onCloudHistory={() => { commitActiveEditor(); setModal("cloud-history"); }}
              canCloudHistory={Boolean(syncClient && activePlan.syncScope === syncClient.scope && activePlan.syncVersion)}
              canExportAnalysis={Boolean(activePlan.dayReview)}
              canEndDay={canEndDay}
              endDayLabel={activePlan.terminated && activePlan.dayReview ? "Edit day review" : "End day review"}
              canAct={Boolean(selected) && canEditActive}
            />
          ) : null}
        </div>
      </section>

      <PlanGrid
        rows={schedule.rows}
        selectedId={selectedId}
        currentRowId={currentRowId}
        onSelect={setSelectedId}
        onUpdate={(id, patch) => replaceActive((plan) => updateActivity(plan, id, patch))}
        onMove={(sourceId, targetId) => replaceActive((plan) => moveActivity(plan, sourceId, targetId))}
        onInsertAfter={insertAfterSelected}
        readOnly={activeReadOnly || activeFrozen}
      />

      {alarmNotice ? <aside className="alarm-notice" role="status">
        <Bell size={18} aria-hidden="true" /><div><small>{alarmNotice.planName}</small><strong>{alarmNotice.title}</strong></div>
        <button type="button" className="icon-button" title="Mark reminder handled" aria-label="Mark reminder handled" onClick={() => {
          const event = alarmNotice;
          void acknowledgeAlarm(event.id).then(() => {
            setAlarmNotice(current => current?.id === event.id ? undefined : current);
            setMessage(`Reminder handled: ${event.title}`);
          }).catch(error => setMessage(`Could not stop reminder: ${String(error)}`));
        }}><X size={16} /></button>
      </aside> : null}

      {showStatusBar ? (
        <footer className="statusbar">
          <span title={[message, ...schedule.conflicts].join("\n")} className={schedule.conflicts.length ? "status-warning" : ""}>
            {message}{schedule.conflicts.length ? ` | ${schedule.conflicts[0]}` : ""}
          </span>
          <span>{activePlan.activities.length} activities</span>
          <span>{desiredMinutes} planned / {allocatedMinutes} allocated min</span>
          {syncConflicts.length ? <button className="conflict-link" onClick={() => setModal("sync-conflicts")}>
            Sync conflicts ({syncConflicts.length})
          </button> : pendingSyncCount ? <span>{pendingSyncCount} pending sync</span> : null}
        </footer>
      ) : null}

      </>}
      <input
        ref={fileInput}
        className="hidden-file-input"
        type="file"
        accept=".txt,text/plain"
        multiple
        onChange={async (event) => {
          const input = event.currentTarget;
          const files = [...(input.files ?? [])];
          try {
            importFiles(await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() }))));
          } catch (error) { setMessage(`Open failed: ${String(error)}`); }
          finally { input.value = ""; }
        }}
      />

      {conflictId ? <Dialog title="File changed outside this window" onClose={() => { if (!conflictBusy) setConflictId(undefined); }} actions={<>
        <button type="button" className="secondary-button" disabled={conflictBusy} onClick={() => setConflictId(undefined)}>Cancel</button>
        <button type="button" className="secondary-button" disabled={conflictBusy} onClick={() => void reloadConflict()}>Load disk version</button>
        <button type="button" className="primary-button" disabled={conflictBusy} onClick={async () => {
          const plan = plansRef.current.find((item) => item.id === conflictId);
          if (!plan) return;
          setConflictBusy(true);
          try { if (await saveDocument(plan, true)) setConflictId(undefined); }
          finally { setConflictBusy(false); }
        }}>Save as</button>
      </>}><p className="dialog-message">{plans.find((plan) => plan.id === conflictId)?.sourcePath}</p><p className="dialog-message" role="status">{message}</p></Dialog> : null}
      {modal === "history" && activePlan.sourcePath ? <VersionHistoryDialog path={activePlan.sourcePath} onRestore={restoreVersion} onClose={() => setModal(null)} /> : null}
      {modal === "alarms" ? <AlarmDialog settings={alarmSettings} plans={plans} onChange={(next) => {
        const plan = plans.find((item) => item.id === next.planId);
        setAlarmSettings(next.planId !== alarmSettings.planId && plan ? { ...next, date: alarmDate(plan) } : next);
      }} onClose={() => setModal(null)} /> : null}
      {syncClient && (modal === "cloud-history" || modal === "sync-conflicts") && <CloudVersionsDialog
        client={syncClient} plan={modal === "cloud-history" ? activePlan : undefined} conflicts={syncConflicts}
        onApply={applyCloudAction} onClose={() => setModal(null)} />}
      {modal === "sync" ? <SyncDialog plans={plans} pendingCount={pendingSyncCount} status={syncStatus}
        conflictCount={syncConflicts.length} onConflicts={() => setModal("sync-conflicts")}
        enabled={syncEnabled} lastSyncAt={lastSyncAt} connectedClient={syncClient} currentLease={currentLease} serverClockOffset={serverClockOffset} onImport={mergeRemotePlans}
        onClient={connectSync} onDisconnect={disconnectSync} onEnabled={changeSyncEnabled} onClose={() => setModal(null)} /> : null}
      {closeDialogOpen && !conflictId ? (
        <Dialog title="Unsaved plans" onClose={() => { if (!closing) setCloseDialogOpen(false); }} actions={<>
          <button type="button" className="secondary-button" disabled={closing} onClick={() => setCloseDialogOpen(false)}>Cancel</button>
          <button type="button" className="secondary-button" disabled={closing} onClick={() => void finishClose()}>Keep drafts and close</button>
          <button type="button" className="primary-button" disabled={closing} onClick={() => void saveAllAndClose()}>Save all and close</button>
        </>}>
          <ul className="unsaved-plans">{dirtyPlans.map((plan) => <li key={plan.id}>{plan.name}</li>)}</ul>
          <p className="dialog-message" role="status">{message}</p>
        </Dialog>
      ) : null}
      {modal === "split" && selected ? <SplitDialog activity={selected} onClose={() => setModal(null)} onSplit={(minutes) => replaceActive((plan) => splitActivity(plan, selected.id, minutes))} /> : null}
      {modal === "delays" ? <DelayDialog {...delays} onClose={() => setModal(null)} /> : null}
      {modal === "totals" ? <TotalsDialog groups={totals} onClose={() => setModal(null)} /> : null}
      {modal === "day-review" && dayReviewState ? <DayReviewDialog
        plan={dayReviewState.endedPlan}
        existing={dayReviewState.existing}
        review={dayReviewState.review}
        onClose={() => { setDayReviewState(undefined); setModal(null); }}
        onSubmit={submitDayReview}
      /> : null}
      {pendingRemoteStart ? <ConfirmDialog title={tr("End current execution?", "结束当前日程？")}
        message={tr("Another plan is currently running. End it and start the selected task in this plan?", "另一份日程正在执行。结束它并开始当前所选任务？")}
        confirmLabel={tr("End and start","结束并开始")}
        onClose={() => setPendingRemoteStart(undefined)}
        onConfirm={() => { void runRemoteStart(pendingRemoteStart).catch(error => setMessage(`Remote start failed: ${String(error)}`)); }} /> : null}
    </main>
  );
}
