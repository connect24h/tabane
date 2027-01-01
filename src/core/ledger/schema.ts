// The ledger month file: daily token counts per source and model, plus rate-limit observations,
// for one machine (env) and one calendar month. Version 1 supports open-ended source ids and
// an optional timeZone for importing files that do not record their calendar zone.

import { z } from 'zod';
import { isValidTimeZone } from '../time.ts';
import { idSchema, modelNameSchema, SESSION_ID_PATTERN, tokenCount, tokenCountsShape } from '../usage.ts';
import { RESERVED_OBJECT_KEYS } from '../rules.ts';

export const LEDGER_VERSION = 1;

const MAX_MODELS_PER_SOURCE_DAY = 500;
/** Per source and day, allow all four quota windows for each of 20 agy profiles. */
export const MAX_LIMIT_WINDOWS = 80;

/** A real calendar day, "YYYY-MM-DD" (2026-02-31 is rejected). */
export const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
  .refine((day) => {
    const date = new Date(`${day}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day);
  }, 'not a calendar day');
export const monthSchema = z.string().regex(/^\d{4}-\d{2}$/, 'expected YYYY-MM');
const isoTimestamp = z.iso.datetime({ offset: true });

export const modelDaySchema = z
  .object({
    ...tokenCountsShape,
    /** Number of usage records (API responses) */
    events: tokenCount,
    /** USD; null when the price is unknown */
    costUsd: z.number().nonnegative().nullable(),
  })
  .readonly();
export type ModelDay = z.infer<typeof modelDaySchema>;

/** model → usage of one source on one day */
export const modelDaysSchema = z
  .record(modelNameSchema, modelDaySchema)
  .refine((models) => Object.keys(models).length <= MAX_MODELS_PER_SOURCE_DAY, 'too many models')
  .readonly();
export type ModelDays = z.infer<typeof modelDaysSchema>;

/** source id → models used that day */
export const sourceDaysSchema = z.record(idSchema, modelDaysSchema).readonly();
export type SourceDays = z.infer<typeof sourceDaysSchema>;

/** All days of a ledger, keyed by day: what aggregation produces and merging consumes. */
export const ledgerDaysSchema = z.record(daySchema, sourceDaysSchema).readonly();
export type LedgerDays = z.infer<typeof ledgerDaysSchema>;

export const workspaceSourceSchema = z.enum(['claude', 'codex']);
export type WorkspaceSource = z.infer<typeof workspaceSourceSchema>;
const sessionIdInLabel = new RegExp(SESSION_ID_PATTERN, 'i');
export const workspaceLabelSchema = z
  .string()
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,50}$/u)
  .refine((label) => !RESERVED_OBJECT_KEYS.has(label) && !sessionIdInLabel.test(label));
const workspaceDaySchema = z
  .record(workspaceLabelSchema, z.partialRecord(workspaceSourceSchema, tokenCount).readonly())
  .readonly();
export type WorkspaceDay = z.infer<typeof workspaceDaySchema>;
const workspaceDaysSchema = z.record(daySchema, workspaceDaySchema).readonly();
export type WorkspaceDays = z.infer<typeof workspaceDaysSchema>;

export const limitObservationSchema = z
  .object({
    name: z.string().min(1).max(50),
    usedPercent: z.number().min(0).max(100).nullable(),
    resetsAt: isoTimestamp.nullable(),
    observedAt: isoTimestamp,
    account: idSchema.optional(),
  })
  .readonly();
export type LimitObservation = z.infer<typeof limitObservationSchema>;

const sourceLimitsSchema = z
  .record(idSchema, z.array(limitObservationSchema).max(MAX_LIMIT_WINDOWS).readonly())
  .readonly();
export type SourceLimits = z.infer<typeof sourceLimitsSchema>;

export const ledgerMonthSchema = z
  .object({
    version: z.literal(LEDGER_VERSION),
    env: idSchema,
    month: monthSchema,
    timeZone: z.string().min(1).max(64).refine(isValidTimeZone, 'unknown time zone').optional(),
    updatedAt: isoTimestamp,
    lastCollectedAt: isoTimestamp.optional(),
    collectorVersion: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9.+-]+$/)
      .optional(),
    /** First day eligible for agy usage based on step timestamps rather than conversation dates. */
    agyStepDaysFrom: daySchema.optional(),
    days: ledgerDaysSchema,
    limits: z.record(daySchema, sourceLimitsSchema).readonly(),
    workspaces: workspaceDaysSchema.optional(),
  })
  .superRefine((value, ctx) => {
    for (const day of [
      ...Object.keys(value.days),
      ...Object.keys(value.limits),
      ...Object.keys(value.workspaces ?? {}),
    ]) {
      if (!day.startsWith(value.month))
        ctx.addIssue({ code: 'custom', message: `day ${day} is outside ${value.month}` });
    }
  })
  .readonly();
export type LedgerMonth = z.infer<typeof ledgerMonthSchema>;
