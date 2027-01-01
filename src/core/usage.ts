import { z } from 'zod';

import { RESERVED_OBJECT_KEYS, RESERVED_SOURCE_IDS } from './rules.ts';

/** Ids of environments, usage sources and account pseudonyms: 1-32 characters of a-z, 0-9 and "-". */
export const idSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'use 1-32 characters of a-z, 0-9 and "-"')
  .refine((s) => !RESERVED_OBJECT_KEYS.has(s), 'reserved name');
export type Id = z.infer<typeof idSchema>;

/** A label can change independently of the environment's ledger ID. */
export const displayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\p{Cc}]+$/u, 'must not contain control characters');

/** Native session ID shape used by Claude Code, Codex and herdr. */
export const SESSION_ID_PATTERN = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export const sessionIdSchema = z
  .string()
  .regex(new RegExp(`^${SESSION_ID_PATTERN}$`, 'i'))
  .toLowerCase();

/** Model names come from logs and APIs; keep them short and never let them become prototype keys. */
export const modelNameSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => !RESERVED_OBJECT_KEYS.has(s), 'reserved name');

export const tokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const tokenCountsShape = {
  /** Input tokens that did not come from the cache */
  input: tokenCount,
  /** Input tokens read from the cache */
  cachedInput: tokenCount,
  /** Input tokens written to the cache */
  cacheWrite: tokenCount,
  /** Output tokens, including reasoning */
  output: tokenCount,
};

export const tokenCountsSchema = z.object(tokenCountsShape).readonly();
export type TokenCounts = z.infer<typeof tokenCountsSchema>;

export const ZERO_TOKENS: TokenCounts = Object.freeze({ input: 0, cachedInput: 0, cacheWrite: 0, output: 0 });

/** A source id that is not reserved for a built-in source. */
export const customSourceIdSchema = idSchema.refine(
  (id) => !RESERVED_SOURCE_IDS.has(id),
  'is reserved for a built-in source',
);

/** One usage record (typically one API response) read from a source. */
export interface UsageEvent {
  readonly at: Date;
  readonly model: string;
  readonly tokens: TokenCounts;
  /** USD: the real charge for pay-as-you-go sources, an API-price estimate for subscriptions. */
  readonly costUsd: number | null;
  /** Local attribution metadata used during collection. Never serialized in the ledger. */
  readonly sessionId?: string;
  /** How many API responses this record stands for, when a source reports daily totals (default 1). */
  readonly count?: number;
}

/** A rate-limit window such as "5h" or "7d". usedPercent is 0-100. */
export interface LimitWindow {
  readonly name: string;
  readonly usedPercent: number | null;
  readonly resetsAt: string | null;
  readonly account?: Id;
  readonly observedAt?: string;
}

/** Rate-limit windows as the CLI last recorded them. */
export interface LimitSnapshot {
  readonly windows: readonly LimitWindow[];
  readonly observedAt: string | null;
  readonly notes: readonly string[];
}

export function totalTokens(t: TokenCounts): number {
  return t.input + t.cachedInput + t.cacheWrite + t.output;
}
