import type { Id, LimitSnapshot } from '../usage.ts';
import type { LedgerMonth } from './schema.ts';

function withAlias<T extends { readonly account?: Id | undefined }>(window: T, account: Id | undefined): T {
  return account === undefined || window.account !== undefined ? window : { ...window, account };
}

/** Fills in a configured account for new observations before writing to the ledger. */
export function labelLimitSnapshot(snapshot: LimitSnapshot, account: Id | undefined): LimitSnapshot {
  return account === undefined
    ? snapshot
    : { ...snapshot, windows: snapshot.windows.map((window) => withAlias(window, account)) };
}

/** Labels legacy observations in memory, leaving the stored ledger intact. */
export function labelLedgerMonth(month: LedgerMonth, aliases: Readonly<Record<Id, Id>> | undefined): LedgerMonth {
  if (aliases === undefined) return month;
  return {
    ...month,
    limits: Object.fromEntries(
      Object.entries(month.limits).map(([day, sources]) => [
        day,
        Object.fromEntries(
          Object.entries(sources).map(([source, readings]) => [
            source,
            readings.map((reading) => withAlias(reading, aliases[source])),
          ]),
        ),
      ]),
    ),
  };
}
