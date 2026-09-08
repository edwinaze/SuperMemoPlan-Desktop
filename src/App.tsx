import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { Bell, ChevronDown, Cloud, Minus, Redo2, Square, Undo2, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { flushSync } from "react-dom";
import { Toolbar } from "./components/Toolbar";
import { PlanMenu } from "./components/PlanMenu";
import { PlanGrid } from "./components/PlanGrid";
import { AlarmDialog } from "./components/AlarmDialog";
import { VersionHistoryDialog } from "./components/VersionHistoryDialog";
import { SyncDialog } from "./components/SyncDialog";
import { emptyHistory, recordEdit, stepHistory, type EditHistory } from "./domain/history";
import { alarmDate, buildAlarmEvents, decodeAlarmSettings, defaultAlarmSettings, type AlarmEvent, type AlarmSettings } from "./domain/alarms";
import { acknowledgeAlarm, configureAlarm, listenForAlarms } from "./platform/alarms";
import { SyncClient, planFromServer, type ServerPlan, type SyncStatus } from "./platform/sync";
import { sharedPlan, syncFingerprint, type ExecutionView } from "./domain/syncModel";
import { executionView } from "./domain/execution";
import { acknowledgePlanEdit, pendingPlanEdits, preparePlanEdit, preservePlanConflict,
  queuePlanEdit, resetPlanEditLease } from "./platform/syncStore";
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
  terminatePlan,
  updateActivity,
} from "./domain/operations";
import { analyzeDelays, computeSchedule, findCurrentRowId, groupTotals } from "./domain/schedule";
import { createId, formatPlanDate } from "./domain/time";
import type { ModalKind, PlanDocument } from "./domain/types";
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

function newPlan(): PlanDocument {
  return {
    id: createId(),
    name: formatPlanDate(),
    hours: 8,
    activities: [
      { id: createId(), lengthMinutes: 0, start: "08:00", title: "New activity", rigid: false },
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
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("offline");
  const [syncLeaseHeld, setSyncLeaseHeld] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncEnabled, setSyncEnabled] = useState(() => localStorage.getItem("supermemo-plan-sync-enabled") !== "false");
  const [lastSyncAt, setLastSyncAt] = useState<string>();
  const [remoteExecution, setRemoteExecution] = useState<ExecutionView>();
  const [serverClockOffset, setServerClockOffset] = useState(0);
  const [pendingRemoteStart, setPendingRemoteStart] = useState<Record<string, unknown>>();
  const [message, setMessage] = useState(recovery.error ?? (recovery.workspace ? "Previous workspace restored" : "Ready"));
  const [showStatusBar] = useState(initialPreferences.showStatusBar);
  const [nowSeconds, setNowSeconds] = useState(() => {
    const now = new Date();
    return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  });
  const fileInput = useRef<HTMLInputElement>(null);

  const activePlan = plans.find((plan) => plan.id === activeId) ?? plans[0];
  const activeReadOnly = Boolean(activePlan?.syncVersion !== undefined
    && (syncStatus === "readonly" || syncStatus === "conflict"));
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
    () => schedule ? findCurrentRowId(schedule, nowSeconds) : null,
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
    if (current.syncVersion !== undefined && (syncStatus === "readonly" || syncStatus === "conflict")) {
      setMessage("This synced workspace is read-only. Take over editing to make changes.");
      return;
    }
    const resolved = typeof next === "function" ? next(current) : next;
    if (resolved === current || planFingerprint(resolved) === planFingerprint(current)) return;
    if (undoable) storeHistory(current.id, recordEdit(historiesRef.current[current.id] ?? emptyHistory, current, editGroup.current));
    activePlanRef.current = resolved;
    setPlans((items) => items.map((item) => item.id === current.id ? resolved : item));
  }, [setPlans, storeHistory, syncStatus]);

  const travelHistory = useCallback((redo: boolean) => {
    commitActiveEditor();
    editGroup.current = undefined;
    const current = activePlanRef.current;
    if (!current) return;
    if (current.syncVersion !== undefined && (syncStatus === "readonly" || syncStatus === "conflict")) {
      setMessage("This synced workspace is read-only. Take over editing to undo or redo.");
      return;
    }
    const result = stepHistory(historiesRef.current[current.id] ?? emptyHistory, current, redo);
    if (!result) return;
    storeHistory(current.id, result.history);
    setPlans((items) => items.map((item) => item.id === current.id ? result.plan : item));
    setMessage(redo ? "Last change redone" : "Last change undone");
  }, [storeHistory, setPlans, syncStatus]);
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
    if (plan.syncVersion !== undefined && (syncStatus === "readonly" || syncStatus === "conflict")) {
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
  }, [saveDocument, setPlans, setActiveId, syncStatus]);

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
    if (current.syncVersion !== undefined && (syncStatus === "readonly" || syncStatus === "conflict")) {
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
    if (current.syncVersion !== undefined && (syncStatus === "readonly" || syncStatus === "conflict")) {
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

  const mergeRemotePlans = useCallback((remotePlans: PlanDocument[]) => {
    const resetHistoryIds: string[] = [];
    let conflicts = 0;
    setPlans((items) => remotePlans.reduce((next, incoming) => {
      const index = next.findIndex((item) => item.id === incoming.id);
      if (index < 0) return [...next, incoming];
      const current = next[index];
      const incomingVersion = incoming.syncVersion ?? 0;
      const currentVersion = current.syncVersion ?? 0;
      if (incomingVersion < currentVersion) return next;
      if (incomingVersion === currentVersion) {
        if (syncFingerprint(current) === syncFingerprint(incoming) && current.syncConfirmed !== incoming.syncConfirmed) {
          next[index] = { ...current, syncScope: incoming.syncScope, syncConfirmed: incoming.syncConfirmed };
        }
        return next;
      }
      const locallyChanged = current.syncConfirmed === undefined
        ? syncFingerprint(current) !== syncFingerprint(incoming)
        : syncFingerprint(current) !== current.syncConfirmed;
      if (locallyChanged && syncFingerprint(current) !== syncFingerprint(incoming)) {
        next.push({ ...current, id: createId(), name: `${current.name} (offline draft)`,
          sourcePath: undefined, sourceName: undefined, sourceRevision: undefined,
          syncVersion: undefined, syncScope: undefined, syncConfirmed: undefined });
        conflicts++;
      }
      next[index] = { ...incoming, sourcePath: current.sourcePath, sourceName: current.sourceName, sourceRevision: current.sourceRevision };
      resetHistoryIds.push(current.id);
      return next;
    }, [...items]));
    if (resetHistoryIds.length) {
      const next = { ...historiesRef.current };
      for (const id of resetHistoryIds) next[id] = emptyHistory;
      historiesRef.current = next;
      setHistories(next);
    }
    setMessage(conflicts
      ? "The server changed too. Your unsubmitted edits were kept as a separate offline draft."
      : `Pulled ${remotePlans.length} plan(s) from server.`);
  }, [setPlans]);

  const flushPendingSync = useCallback(async (client: SyncClient) => {
    if (!client.lease) return false;
    if (syncFlushActiveRef.current) return syncFlushActiveRef.current;
    const operation = (async () => {
      let failed = false;
      try {
      const pending = await pendingPlanEdits(client.scope);
      setPendingSyncCount(pending.length);
      if (pending.length) setSyncStatus("syncing");
      for (const item of pending) {
        if (!client.lease) break;
        const request = await preparePlanEdit(client.scope, item.planId, client.device.id, client.lease.epoch);
        if (!request) continue;
        try {
          const saved = await client.sendCommit(request);
          await acknowledgePlanEdit(client.scope, request.requestId, saved);
          const synchronizedAt = new Date().toISOString();
          localStorage.setItem(lastSyncKey(client.scope), synchronizedAt); setLastSyncAt(synchronizedAt);
          const confirmed = planFromServer(saved, client.scope);
          setPlans(items => items.map(current => {
            if (current.id !== saved.id) return current;
            if (syncFingerprint(current) === syncFingerprint(request.plan as PlanDocument)) {
              return { ...confirmed, sourcePath: current.sourcePath, sourceName: current.sourceName,
                sourceRevision: current.sourceRevision };
            }
            return { ...current, syncVersion: saved.version, syncConfirmed: confirmed.syncConfirmed };
          }));
        } catch (error: any) {
          failed = true;
          const code = error?.body?.error ?? (error instanceof Error ? error.message : String(error));
          if (code === "LEASE_EXPIRED") {
            await resetPlanEditLease(client.scope, item.planId);
            client.lease = undefined;
            setSyncLeaseHeld(false);
            setSyncStatus("readonly");
          } else if (code === "VERSION_CONFLICT") {
            await preservePlanConflict(client.scope, item.planId);
            const remote = planFromServer(await client.plan(item.planId), client.scope);
            mergeRemotePlans([remote]);
            setSyncStatus("conflict");
          } else {
            setSyncStatus("offline");
          }
          setMessage(`Sync failed: ${code}`);
          break;
        }
      }
      setPendingSyncCount((await pendingPlanEdits(client.scope)).length);
      if (!failed && client.lease) setSyncStatus("online");
      return !failed;
      } catch (error) {
        setSyncStatus("storage-error");
        setMessage(`Sync queue unavailable: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    })();
    syncFlushActiveRef.current = operation;
    try { await operation; }
    finally { if (syncFlushActiveRef.current === operation) syncFlushActiveRef.current = undefined; }
  }, [mergeRemotePlans, setPlans]);

  const connectSync = useCallback((client: SyncClient, remote: ServerPlan[]) => {
    syncCleanupRef.current?.();
    syncClientRef.current = client;
    setSyncClient(client);
    setLastSyncAt(localStorage.getItem(lastSyncKey(client.scope)) ?? undefined);
    setSyncLeaseHeld(Boolean(client.lease));
    setSyncStatus(client.lease ? "online" : "readonly");
    mergeRemotePlans(remote.map(plan => planFromServer(plan, client.scope)));
    let disposed = false;
    let stopEvents: (() => void) | undefined;
    let reconnectTimer: number | undefined;
    let eventCursor = 0;
    let eventsOpenedAt = 0;
    let openingEvents = false;
    let refreshingSnapshot = false;
    const refreshSnapshot = async () => {
      if (disposed || refreshingSnapshot) return;
      refreshingSnapshot = true;
      try {
        const snapshot = await client.snapshot();
        if (disposed) return;
        const synchronizedAt = new Date().toISOString();
        localStorage.setItem(lastSyncKey(client.scope), synchronizedAt); setLastSyncAt(synchronizedAt);
        eventCursor = snapshot.cursor;
        mergeRemotePlans(snapshot.plans.map(plan => planFromServer(plan, client.scope)));
        setRemoteExecution(snapshot.execution);
        setServerClockOffset(Date.parse(snapshot.execution.serverTime) - Date.now());
        const ours = snapshot.lease?.deviceId === client.device.id && snapshot.lease.expiresAt > Date.now();
        if (!ours) { client.lease = undefined; setSyncLeaseHeld(false); setSyncStatus("readonly"); }
      } catch { if (!disposed) setSyncStatus("offline"); }
      finally { refreshingSnapshot = false; }
    };
    const openEventStream = async (after: number) => {
      if (disposed || openingEvents) return;
      openingEvents = true;
      try {
        stopEvents?.();
        stopEvents = await client.openEvents(after, (event: any) => {
          if (event?.type === "changes") {
            if (Number.isInteger(event.cursor)) eventCursor = event.cursor;
            void refreshSnapshot();
          }
          if (event?.type === "closed" && !disposed) {
            setSyncStatus("offline");
            window.clearTimeout(reconnectTimer);
            reconnectTimer = window.setTimeout(() => void openEventStream(eventCursor), 1_000);
          }
        });
        eventsOpenedAt = Date.now();
        if (disposed) stopEvents();
      } catch {
        if (!disposed) {
          setSyncStatus("offline");
          window.clearTimeout(reconnectTimer);
          reconnectTimer = window.setTimeout(() => void openEventStream(eventCursor), 2_000);
        }
      } finally { openingEvents = false; }
    };
    void (async () => {
      try {
        const snapshot = await client.snapshot();
        if (disposed) return;
        const synchronizedAt = new Date().toISOString();
        localStorage.setItem(lastSyncKey(client.scope), synchronizedAt); setLastSyncAt(synchronizedAt);
        eventCursor = snapshot.cursor;
        mergeRemotePlans(snapshot.plans.map(plan => planFromServer(plan, client.scope)));
        setRemoteExecution(snapshot.execution);
        setServerClockOffset(Date.parse(snapshot.execution.serverTime) - Date.now());
        await openEventStream(snapshot.cursor);
        if (!disposed) void flushPendingSync(client);
      } catch (error) {
        if (!disposed) { setSyncStatus("offline"); setMessage(`Sync connection failed: ${String(error)}`); }
      }
    })();
    const interval = window.setInterval(() => {
      if (syncClientRef.current !== client || !client.lease) return;
      void client.renew().then(() => {
        setSyncLeaseHeld(true); setSyncStatus("online"); void flushPendingSync(client);
        if (Date.now() - eventsOpenedAt > 10 * 60_000) void openEventStream(eventCursor);
      }).catch((error) => {
        client.lease = undefined; setSyncLeaseHeld(false);
        setSyncStatus(String(error).includes("LEASE") ? "readonly" : "offline");
      });
    }, 20_000);
    const cleanup = () => { disposed = true; window.clearInterval(interval); window.clearTimeout(reconnectTimer); stopEvents?.(); if (syncClientRef.current === client) { syncClientRef.current = undefined; setSyncClient(undefined); setSyncLeaseHeld(false); setSyncStatus("offline"); } };
    syncCleanupRef.current = cleanup;
    return cleanup;
  }, [flushPendingSync, mergeRemotePlans]);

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
    if (!syncEnabled || !isTauriRuntime()) return;
    const url = localStorage.getItem("supermemo-plan-sync-url");
    const username = localStorage.getItem("supermemo-plan-sync-username");
    if (!url || !username) return;
    let disposed = false;
    void (async () => {
      const client = new SyncClient(url);
      try {
        if (!await client.resume(username) || disposed) return;
        const remote = await client.plans();
        try { await client.acquire(false); }
        catch (error) { if (!String(error).includes("LEASE_HELD")) throw error; }
        if (!disposed) connectSync(client, remote);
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

  const runRemoteStart = useCallback(async (body: Record<string, unknown>) => {
    const client = syncClientRef.current;
    if (!client?.lease) throw new Error("LEASE_EXPIRED");
    const result = await client.start(body);
    mergeRemotePlans([planFromServer(result.plan, client.scope)]);
    setRemoteExecution(result.execution);
    setServerClockOffset(Date.parse(result.execution.serverTime) - Date.now());
    setPendingRemoteStart(undefined);
    setMessage("Execution started on sync server.");
  }, [mergeRemotePlans]);

  const beginSelected = useCallback(() => {
    if (!selectedId || !activePlan) return;
    const client = syncClientRef.current;
    if (client?.lease && activePlan.syncVersion !== undefined) {
      void (async () => {
        if (syncFingerprint(activePlan) !== activePlan.syncConfirmed) await queuePlanEdit(client.scope, activePlan);
        if (!await flushPendingSync(client)) throw new Error("The latest plan changes are not confirmed by the server.");
        const plan = plansRef.current.find(item => item.id === activePlan.id)!;
        const execution = await client.execution();
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const dateParts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: timezone,
          year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(execution.serverTime)).map(part => [part.type, part.value]));
        const planDate = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
        const body = { planId: plan.id, activityId: selectedId, planDate,
          timezone, baseVersion: plan.syncVersion,
          executionVersion: execution.session?.version ?? 0, replaceSessionId: null };
        if (execution.session?.status === "running" && execution.session.planId !== plan.id) {
          setPendingRemoteStart({ ...body, replaceSessionId: execution.session.id });
          return;
        }
        await runRemoteStart(body);
      })()
        .catch((error) => setMessage(`Remote start failed: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    replaceActive((plan) => beginActivity(plan, selectedId));
  }, [activePlan, flushPendingSync, replaceActive, runRemoteStart, selectedId]);

  const terminateCurrent = useCallback(() => {
    const client = syncClientRef.current;
    if (client?.lease && remoteExecution?.session) {
      void (async () => {
        const localPlan = plansRef.current.find(item => item.id === remoteExecution.session!.planId);
        if (localPlan && syncFingerprint(localPlan) !== localPlan.syncConfirmed) await queuePlanEdit(client.scope, localPlan);
        if (!await flushPendingSync(client)) throw new Error("The latest plan changes are not confirmed by the server.");
        const session = (await client.execution()).session;
        if (!session) throw new Error("NO_EXECUTION");
        const plan = plansRef.current.find(item => item.id === session.planId);
        if (!plan?.syncVersion) throw new Error("PLAN_NOT_AVAILABLE");
        const result = await client.terminate({ sessionId: session.id, executionVersion: session.version,
          baseVersion: plan.syncVersion });
        mergeRemotePlans([planFromServer(result.plan, client.scope)]);
        setRemoteExecution(result.execution);
        setServerClockOffset(Date.parse(result.execution.serverTime) - Date.now());
        setModal(null);
      })().catch((error) => setMessage(`Remote termination failed: ${String(error)}`));
      return;
    }
    replaceActive((plan) => terminatePlan(plan));
  }, [flushPendingSync, mergeRemotePlans, remoteExecution?.session, replaceActive]);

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

  return (
    <main className="app-shell" onFocusCapture={(event) => {
      if (event.target instanceof HTMLInputElement) editGroup.current = createId();
    }} onBlur={(event) => { if (event.target instanceof HTMLInputElement) editGroup.current = undefined; }}>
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
              readOnly={activeReadOnly}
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
            disabled={activeReadOnly}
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
            onBegin={beginSelected}
            onExport={() => void exportHtml()}
            onDelays={() => setModal("delays")}
            onEdit={focusSelectedActivity}
            onTotals={() => setModal("totals")}
            onAdjust={() => replaceActive((plan) => adjustPlan(plan, schedule.rows))}
            onSplit={() => setModal("split")}
            onFix={() => selectedRow && replaceActive((plan) => fixActivity(plan, selectedRow))}
            canAct={Boolean(selected) && !activeReadOnly}
            menuOpen={menuOpen}
          />
          <button type="button" className="undo-button" title="Undo" disabled={activeReadOnly || !activeHistory.past.length} onClick={undo}>
            <Undo2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className="undo-button extra-tool" title="Redo" disabled={activeReadOnly || !activeHistory.future.length} onClick={redo}>
            <Redo2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className={`undo-button extra-tool${syncStatus === "online" ? " is-active" : ""}`} title={`Sync server (${syncStatus})`} onClick={() => setModal("sync")}>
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
              onExportImage={() => void exportImage()}
              onInsert={() => replaceActive((plan) => addActivity(plan, selectedId ?? undefined))}
              onDelete={() => selectedId && replaceActive((plan) => deleteActivity(plan, selectedId))}
              onMerge={() => selectedId && replaceActive((plan) => mergeActivity(plan, selectedId))}
              onTerminate={() => setModal("terminate")}
              onArchive={() => void archivePlan()}
              onReset={() => replaceActive((plan) => resetPlan(plan, schedule.rows))}
              onHistory={() => { commitActiveEditor(); setModal("history"); }}
              canHistory={Boolean(activePlan.sourcePath) && isTauriRuntime()}
              canAct={Boolean(selected) && !activeReadOnly}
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
        readOnly={activeReadOnly}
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
          {pendingSyncCount ? <span>{pendingSyncCount} pending sync</span> : null}
        </footer>
      ) : null}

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
      {modal === "sync" ? <SyncDialog plans={plans} pendingCount={pendingSyncCount} status={syncStatus}
        enabled={syncEnabled} lastSyncAt={lastSyncAt} connectedClient={syncClient} onImport={mergeRemotePlans}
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
      {modal === "terminate" ? <ConfirmDialog title="Terminate plan" message="Set the plan length to the elapsed time from its first fixed start until now?" confirmLabel="Terminate" onClose={() => setModal(null)} onConfirm={terminateCurrent} /> : null}
      {pendingRemoteStart ? <ConfirmDialog title="End current execution?"
        message="Another plan is currently running. End it and start the selected task in this plan?"
        confirmLabel="End and start"
        onClose={() => setPendingRemoteStart(undefined)}
        onConfirm={() => { void runRemoteStart(pendingRemoteStart).catch(error => setMessage(`Remote start failed: ${String(error)}`)); }} /> : null}
    </main>
  );
}
