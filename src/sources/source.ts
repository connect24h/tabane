// The contract every usage source implements: built-in readers, declarative definitions and
// local code plugins alike. See docs/ARCHITECTURE.md.

import type { Id, LimitSnapshot, UsageEvent } from '../core/usage.ts';

export interface SourceContext {
  /** Read records at or after this instant. */
  readonly since: Date;
  readonly now: Date;
  readonly signal: AbortSignal;
}

export interface SourceReading {
  readonly events: readonly UsageEvent[];
  readonly limits?: LimitSnapshot;
}

export interface Source {
  readonly id: Id;
  read(ctx: SourceContext): Promise<SourceReading>;
}

/** Outcome of reading one source. A failure is a value, so one broken source never stops the others. */
export type SourceOutcome =
  | { readonly id: Id; readonly ok: true; readonly reading: SourceReading }
  | { readonly id: Id; readonly ok: false; readonly error: string };
