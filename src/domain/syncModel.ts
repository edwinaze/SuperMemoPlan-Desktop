import { z } from "zod";
import type { PlanDocument } from "./types.js";

const id = z.string().min(1).max(128);
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable();
const dayReviewRowSchema = z.object({
  activityId: id,
  title: z.string().max(1000),
  plannedMinutes: z.number().finite().min(0).max(1440),
  actualMinutes: z.number().finite().min(0).max(1440),
  deltaMinutes: z.number().finite().min(-1440).max(1440),
  startSeconds: z.number().finite().min(0).max(172800),
  include: z.boolean(),
  note: z.string().max(5000),
});
export const dayReviewSchema = z.object({
  planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.string().min(1).max(100),
  endedAt: z.string().min(1).max(64),
  sessionId: id.optional(),
  rows: z.array(dayReviewRowSchema).max(5000),
  summary: z.string().max(10000),
  updatedAt: z.string().min(1).max(64),
});
// Explicit allowlist: legacy payloads and disk metadata are intentionally local.
export const planSchema = z.object({
  id, name: z.string().min(1).max(300), hours: z.number().finite().min(0).max(48),
  activities: z.array(z.object({ id, title: z.string().max(1000), start: clock,
    lengthMinutes: z.number().finite().min(0).max(1440), rigid: z.boolean() })).max(5000),
  archived: z.boolean().default(false), terminated: z.boolean().default(false),
  dayReview: dayReviewSchema.optional(),
}).refine(p => new Set(p.activities.map(a => a.id)).size === p.activities.length, "Duplicate activity ID");
export type SyncedPlan = z.infer<typeof planSchema>;
export type ServerPlan = SyncedPlan & { version: number; updatedAt: string };
export const sharedPlan = (plan: PlanDocument): SyncedPlan => planSchema.parse(plan);
export const syncFingerprint = (plan: PlanDocument): string => JSON.stringify(sharedPlan(plan));
export type LocalPlanBinding = Pick<PlanDocument, "sourcePath" | "sourceName" | "sourceRevision">;
export type WriterLease = { deviceId: string; deviceName?: string; epoch: number; expiresAt: number };
export type ExecutionSession = { id: string; planId: string; planDate: string; timezone: string;
  startedAt: string; status: "running" | "terminated" | "completed"; version: number };
export type ExecutionView = { session: ExecutionSession | null; currentActivityId: string | null;
  serverTime: string; endsAt: string | null; conflicts: string[] };
export type Snapshot = { plans: ServerPlan[]; lease: WriterLease | null; execution: ExecutionView; cursor: number };
export const writeSchema = z.object({ baseVersion: z.number().int().nonnegative(), deviceId: id,
  leaseEpoch: z.number().int().nonnegative(), requestId: z.string().uuid() });
export const commitSchema = writeSchema.extend({ plan: planSchema });
export const leaseRequestSchema = writeSchema.omit({ baseVersion: true }).extend({ takeover: z.boolean().default(false) });
export const executionSchema = writeSchema.extend({ planId: id, activityId: id,
  planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), timezone: z.string().min(1).max(100),
  executionVersion: z.number().int().nonnegative(), replaceSessionId: id.nullable().default(null) });
export const terminateSchema = writeSchema.extend({ executionVersion: z.number().int().nonnegative(), sessionId: id });
export const endDaySchema = writeSchema.extend({
  executionVersion: z.number().int().nonnegative(),
  sessionId: id,
  endedAt: z.string().min(1).max(64),
  review: dayReviewSchema,
});
export type SyncCapabilities = { documents: boolean; history: boolean; realtime: boolean; lease: boolean; execution: boolean };
export const selfHostedCapabilities: SyncCapabilities = { documents: true, history: true, realtime: true, lease: true, execution: true };
