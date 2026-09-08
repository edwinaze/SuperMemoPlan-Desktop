export interface LegacyActivitySnapshot {
  lengthMinutes: number;
  start: string | null;
  title: string;
  raw: string;
}

export interface Activity {
  id: string;
  lengthMinutes: number;
  start: string | null;
  title: string;
  rigid: boolean;
  baseline?: LegacyActivitySnapshot;
  rawLegacyPayload?: string;
}

export interface PlanDocument {
  id: string;
  name: string;
  hours: number;
  activities: Activity[];
  sourceName?: string;
  sourcePath?: string;
  sourceRevision?: string;
  syncVersion?: number;
  syncScope?: string;
  /** Fingerprint of the last server-confirmed business content. Local only. */
  syncConfirmed?: string;
  archived?: boolean;
  terminated?: boolean;
  diagnostics?: string[];
  importErrors?: string[];
}

export interface ComputedActivity extends Activity {
  index: number;
  fixed: boolean;
  startSeconds: number;
  actLenSeconds: number;
  actShiftSeconds: number;
  totalDesiredSeconds: number;
  optLenSeconds: number;
  optStartSeconds: number;
  optShiftSeconds: number;
  delayMinutes: number;
  marginMinutes: number;
  percent: number;
  conflict?: string;
}

export interface ScheduleResult {
  startSeconds: number;
  endSeconds: number;
  rows: ComputedActivity[];
  conflicts: string[];
}

export type ModalKind = "split" | "delays" | "totals" | "terminate" | "history" | "alarms" | "sync" | null;
