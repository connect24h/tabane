// `tabane hook claude-statusline`: Claude Code runs the status line command with a JSON document
// on stdin that includes rate_limits. This keeps only the rate-limit numbers (the input also holds
// the working directory, session id and model, which never leave the machine) in a small snapshot
// that the Claude source reads.

import { join } from 'node:path';
import { stateDir } from '../config/paths.ts';
import { parseClaudeStatusInput } from '../sources/claude/index.ts';
import type { AppContext } from './context.ts';
import { writePrivateFile } from '../io/files.ts';
import type { LimitSnapshot } from '../core/usage.ts';

const KEYS: Readonly<Record<string, string>> = { '5h': 'five_hour', '7d': 'seven_day' };

function parseStatus(stdin: string): LimitSnapshot | null {
  try {
    return parseClaudeStatusInput(JSON.parse(stdin));
  } catch {
    return null;
  }
}

/** Formats the same parsed Claude limits saved by the status-line hook. */
export function claudeStatusText(stdin: string): string {
  return (parseStatus(stdin)?.windows ?? [])
    .flatMap((window) => (window.usedPercent === null ? [] : [`${window.name} ${Math.round(window.usedPercent)}%`]))
    .join(' · ');
}

/** Where the Claude source looks for the snapshot by default. */
export function claudeSnapshotPath(ctx: AppContext): string {
  return join(stateDir(ctx.environment), 'claude-status.json');
}

/**
 * Saves the rate limits from one status line invocation. Returns false (and writes nothing) when
 * the input holds no rate limits, so a status line without them never erases a good snapshot.
 */
export async function saveClaudeStatus(stdin: string, ctx: AppContext): Promise<boolean> {
  const snapshot = parseStatus(stdin);
  if (snapshot === null) return false;
  const known = snapshot.windows.filter((w) => w.usedPercent !== null);
  if (known.length === 0) return false;

  const rateLimits = Object.fromEntries(
    known.flatMap((w) => {
      const key = KEYS[w.name];
      return key === undefined ? [] : [[key, { used_percentage: w.usedPercent, resets_at: w.resetsAt }]];
    }),
  );
  const content = { observedAt: ctx.now().toISOString(), rate_limits: rateLimits };
  await writePrivateFile(claudeSnapshotPath(ctx), `${JSON.stringify(content)}\n`);
  return true;
}
