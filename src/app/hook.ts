// `tabane hook <claude-statusline|agy-statusline>`: status-line commands receive JSON on stdin
// that includes rate limits or quota buckets. This keeps only the rate-limit numbers (the input
// also holds working directory, session id, email and model, which never leave the machine) in a
// small snapshot that the matching source reads.

import { join } from 'node:path';
import { stateDir } from '../config/paths.ts';
import { parseAgyStatusInput } from '../sources/agy/quota.ts';
import { parseClaudeStatusInput } from '../sources/claude/index.ts';
import type { AppContext } from './context.ts';
import { writePrivateFile } from '../io/files.ts';
import type { LimitSnapshot } from '../core/usage.ts';

const CLAUDE_KEYS: Readonly<Record<string, string>> = { '5h': 'five_hour', '7d': 'seven_day' };
const AGY_KEYS: Readonly<Record<string, string>> = { '5h': 'gemini-5h', '7d': 'gemini-weekly' };

function parseStatus(stdin: string, parser: (json: unknown) => LimitSnapshot): LimitSnapshot | null {
  try {
    return parser(JSON.parse(stdin));
  } catch {
    return null;
  }
}

function formatStatusText(snapshot: LimitSnapshot | null): string {
  return (snapshot?.windows ?? [])
    .flatMap((window) => (window.usedPercent === null ? [] : [`${window.name} ${Math.round(window.usedPercent)}%`]))
    .join(' · ');
}

/** Formats the same parsed Claude limits saved by the status-line hook. */
export function claudeStatusText(stdin: string): string {
  return formatStatusText(parseStatus(stdin, parseClaudeStatusInput));
}

/** Formats the same parsed Antigravity limits saved by the status-line hook. */
export function agyStatusText(stdin: string): string {
  return formatStatusText(parseStatus(stdin, parseAgyStatusInput));
}

/** Where the Claude source looks for the snapshot by default. */
export function claudeSnapshotPath(ctx: AppContext): string {
  return join(stateDir(ctx.environment), 'claude-status.json');
}

/** Where the Antigravity source looks for the snapshot by default. */
export function agySnapshotPath(ctx: AppContext): string {
  return join(stateDir(ctx.environment), 'agy-status.json');
}

/**
 * Saves the rate limits from one Claude status line invocation. Returns false (and writes nothing)
 * when the input holds no rate limits, so a status line without them never erases a good snapshot.
 */
export async function saveClaudeStatus(stdin: string, ctx: AppContext): Promise<boolean> {
  const snapshot = parseStatus(stdin, parseClaudeStatusInput);
  if (snapshot === null) return false;
  const known = snapshot.windows.filter((w) => w.usedPercent !== null);
  if (known.length === 0) return false;

  const rateLimits = Object.fromEntries(
    known.flatMap((w) => {
      const key = CLAUDE_KEYS[w.name];
      return key === undefined ? [] : [[key, { used_percentage: w.usedPercent, resets_at: w.resetsAt }]];
    }),
  );
  const content = { observedAt: ctx.now().toISOString(), rate_limits: rateLimits };
  await writePrivateFile(claudeSnapshotPath(ctx), `${JSON.stringify(content)}\n`);
  return true;
}

/**
 * Saves Antigravity quota buckets from one status-line or `agy usage --json` invocation.
 * Returns false (and writes nothing) when no quota buckets are present.
 */
export async function saveAgyStatus(stdin: string, ctx: AppContext): Promise<boolean> {
  const snapshot = parseStatus(stdin, parseAgyStatusInput);
  if (snapshot === null) return false;
  const known = snapshot.windows.filter((w) => w.usedPercent !== null);
  if (known.length === 0) return false;

  const quota = Object.fromEntries(
    known.flatMap((w) => {
      const key = AGY_KEYS[w.name];
      if (key === undefined || w.usedPercent === null) return [];
      const remainingFraction = Math.round((1 - w.usedPercent / 100) * 10_000) / 10_000;
      return [[key, { remaining_fraction: remainingFraction, reset_time: w.resetsAt }]];
    }),
  );
  const content = { observedAt: ctx.now().toISOString(), quota };
  await writePrivateFile(agySnapshotPath(ctx), `${JSON.stringify(content)}\n`);
  return true;
}
