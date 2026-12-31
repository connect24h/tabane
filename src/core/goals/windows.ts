// Goals for subscription rate-limit windows: the aim is to use the plan fully, with a warning
// before a window runs out. All functions are pure; callers pass the current time.

import type { LimitObservation } from '../ledger/schema.ts';
import type { Id } from '../usage.ts';

/** Window names used by an earlier collector that labelled windows in Japanese. */
const LEGACY_NAMES: Readonly<Record<string, string>> = { 週: '7d', '5時間': '5h' };

export function normalizeWindowName(name: string): string {
  return Object.hasOwn(LEGACY_NAMES, name) ? (LEGACY_NAMES[name] ?? name) : name;
}

/** Length of a window in minutes, from names such as "15m", "5h" and "7d"; null when unknown. */
export function windowMinutes(name: string): number | null {
  const match = /^(?:3p-)?(\d+)([mhd])$/.exec(normalizeWindowName(name));
  if (!match) return null;
  const amount = Number(match[1]);
  if (match[2] === 'm') return amount;
  return match[2] === 'h' ? amount * 60 : amount * 24 * 60;
}

/**
 * A third-party quota bucket that has never been used: agy reports it on every reading as 0% used with no
 * reset time. It carries no information, and keeping it shows an empty gauge for every account.
 */
export function isUnusedThirdPartyWindow(window: {
  readonly name: string;
  readonly usedPercent: number | null;
  readonly resetsAt: string | null;
}): boolean {
  return window.name.startsWith('3p-') && window.usedPercent === 0 && window.resetsAt === null;
}

export interface SourceObservation extends LimitObservation {
  readonly source: Id;
  /** The machine that recorded the observation */
  readonly env: Id;
}

export type WindowLevel = 'ok' | 'warning' | 'reset' | 'stale';

export interface WindowStatus {
  readonly source: Id;
  readonly window: string;
  readonly level: WindowLevel;
  /** Usage at the time of observation; 0 once the window has reset */
  readonly usedPercent: number;
  readonly resetsAt: string | null;
  readonly observedAt: string;
  /** Share of the window that had passed when observed (0-1); null when unknown */
  readonly elapsed: number | null;
  /** Usage expected at reset if the observed pace continues; null when it cannot be estimated */
  readonly projectedPercent: number | null;
  /** Percentage points expected to go unused at reset; null when unknown */
  readonly unusedPercent: number | null;
}

/** Projections made in the first few percent of a window are mostly noise. */
const MIN_ELAPSED_FOR_PROJECTION = 0.05;

export function evaluateWindow(observation: SourceObservation, now: Date, warnPercent: number): WindowStatus {
  const minutes = windowMinutes(observation.name);
  const observedAt = Date.parse(observation.observedAt);
  const resetsAt = observation.resetsAt === null ? Number.NaN : Date.parse(observation.resetsAt);
  const base = {
    source: observation.source,
    window: observation.name,
    resetsAt: observation.resetsAt,
    observedAt: observation.observedAt,
  };

  if (Number.isFinite(resetsAt) && resetsAt <= now.getTime()) {
    return { ...base, level: 'reset', usedPercent: 0, elapsed: null, projectedPercent: null, unusedPercent: null };
  }

  const used = observation.usedPercent ?? 0;
  const lengthMs = minutes === null ? null : minutes * 60_000;
  if (!Number.isFinite(resetsAt) && lengthMs !== null && now.getTime() - observedAt > lengthMs) {
    return { ...base, level: 'stale', usedPercent: used, elapsed: null, projectedPercent: null, unusedPercent: null };
  }

  let elapsed: number | null = null;
  if (lengthMs !== null && Number.isFinite(resetsAt)) {
    elapsed = Math.min(1, Math.max(0, 1 - (resetsAt - observedAt) / lengthMs));
  }
  const projectedPercent =
    elapsed !== null && elapsed >= MIN_ELAPSED_FOR_PROJECTION ? Math.min(999, used / elapsed) : null;
  return {
    ...base,
    level: used >= warnPercent ? 'warning' : 'ok',
    usedPercent: used,
    elapsed,
    projectedPercent,
    unusedPercent: projectedPercent === null ? null : Math.max(0, 100 - projectedPercent),
  };
}
