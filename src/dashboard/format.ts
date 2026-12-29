import { dayIn } from '../core/time.ts';

/** Escapes untrusted text for HTML text content and quoted attributes. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return character;
    }
  });
}

/** Compact English counts with one decimal digit at most. */
export function formatNumber(value: number): string {
  for (const [threshold, suffix] of [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ] as const) {
    // At 999.95 of the smaller unit, one-decimal rounding carries into this unit.
    if (Math.abs(value) >= (threshold / 1_000) * 999.95) {
      return `${Number((value / threshold).toFixed(1))}${suffix}`;
    }
  }
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);
}

/** Known USD costs are sums of the priced records only. */
export function formatUsd(value: number | null): string {
  return value === null
    ? 'Unknown'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
}

/** Formats an instant in the ledger zone, including the calendar date. */
export function formatDate(value: string | null, timeZone: string): string {
  if (value === null) return 'Unknown';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value));
}

/** Formats a collection timestamp as a numeric local date and 24-hour time. */
export function formatCollectionTime(value: string, timeZone: string): string {
  const at = new Date(value);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return `${dayIn(at, timeZone)} ${time}`;
}
