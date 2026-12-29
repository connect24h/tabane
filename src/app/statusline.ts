import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { stateDir } from '../config/paths.ts';
import {
  parseStatusline,
  renderStatusline,
  statuslineHistorySchema,
  updateStatuslineHistory,
  type StatuslineHistory,
  type StatuslineProvider,
  type StatuslineState,
} from '../core/statusline.ts';
import { readBoundedTextFile, writePrivateFile } from '../io/files.ts';
import { parseAgyStatusInput } from '../sources/agy/quota.ts';
import { parseClaudeStatusInput } from '../sources/claude/index.ts';
import type { AppContext } from './context.ts';

async function readHistory(path: string, platform: string): Promise<StatuslineHistory | undefined> {
  try {
    const content = await readBoundedTextFile(path, platform, 4096);
    return statuslineHistorySchema.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}

async function recordState(
  ctx: AppContext,
  provider: StatuslineProvider,
  observation: Parameters<typeof updateStatuslineHistory>[1],
): Promise<StatuslineState> {
  try {
    const path = join(stateDir(ctx.environment), `statusline-${provider}.json`);
    const previous = await readHistory(path, ctx.environment.platform);
    const next = updateStatuslineHistory(previous, observation);
    await writePrivateFile(path, `${JSON.stringify(next)}\n`).catch(() => {
      // The current counters are still useful when the file cannot be updated.
    });
    return next;
  } catch {
    return updateStatuslineHistory(undefined, observation);
  }
}

/** Render from stdin, with history stored separately from the snapshots consumed by sources. */
export async function richStatusline(stdin: string, provider: StatuslineProvider, ctx: AppContext): Promise<string> {
  let json: unknown;
  try {
    json = JSON.parse(stdin);
  } catch {
    return '';
  }
  const status = parseStatusline(json, provider);
  if (status === null) return '';
  const now = ctx.now().getTime();
  const sessionKey =
    status.sessionId === undefined ? null : createHash('sha256').update(status.sessionId).digest('hex');
  const state = await recordState(ctx, provider, { sessionKey, now, used: status.used, totalIn: status.totalIn });
  const { windows } = provider === 'agy' ? parseAgyStatusInput(json) : parseClaudeStatusInput(json);
  return renderStatusline(status, state, {
    provider,
    now,
    windows,
    color: ctx.environment.variables.NO_COLOR === undefined,
  });
}
