import { isUtf8 } from 'node:buffer';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseTOML } from 'confbox/toml';
import { TabaneError } from '../core/errors.ts';
import {
  codexStatusLineDefinition,
  codexStatusLineState,
  statusLineSetting,
  updateCodexStatusLine,
  updateJsonStatusLine,
  type HookClient,
  type HookInstallTarget,
} from '../core/hook-install.ts';
import { createPrivateFile, readBoundedFile, writePrivateFile } from '../io/files.ts';
import { codexHome } from '../sources/codex/index.ts';
import type { AppContext } from './context.ts';

/** Matches where each client reads its settings: Claude follows CLAUDE_CONFIG_DIR and Codex follows CODEX_HOME, like the source readers. */
function settingsPath(client: HookClient, ctx: AppContext): string {
  const { homeDir, variables } = ctx.environment;
  switch (client) {
    case 'claude': {
      const configured = variables.CLAUDE_CONFIG_DIR;
      return join(
        configured === undefined || configured === '' ? join(homeDir, '.claude') : configured,
        'settings.json',
      );
    }
    case 'agy':
      return join(homeDir, '.gemini', 'antigravity-cli', 'settings.json');
    case 'codex':
      return join(codexHome({ homeDir, env: variables }), 'config.toml');
  }
}

interface Change {
  readonly path: string;
  readonly details: string;
  readonly before: string | undefined;
  readonly after: string;
  readonly backup?: Buffer;
}

function planCodexChange(path: string, before: string | undefined, original: Buffer | undefined): Change {
  const details = '[tui]\n' + codexStatusLineDefinition();
  const invalidToml = () => new TabaneError('CONFIG_INVALID', 'Cannot safely update Codex TOML settings at ' + path);
  let state: ReturnType<typeof codexStatusLineState>;
  try {
    state = codexStatusLineState(parseTOML(before ?? ''));
  } catch {
    throw invalidToml();
  }
  if (state === 'matching' && before !== undefined) return { path, before, after: before, details };
  const after = updateCodexStatusLine(before ?? '');
  if (after === null) {
    throw new TabaneError(
      'CONFIG_INVALID',
      'Cannot safely edit Codex tui settings defined by a top-level key in ' +
        path +
        '. Configure tui.status_line manually.',
    );
  }
  try {
    parseTOML(after);
  } catch {
    throw invalidToml();
  }
  return {
    path,
    before,
    after,
    details,
    ...(state === 'different' && original !== undefined ? { backup: original } : {}),
  };
}

async function readSettings(path: string, platform: string): Promise<Buffer | undefined> {
  try {
    return await readBoundedFile(path, platform, 1024 * 1024);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new TabaneError('CONFIG_INVALID', 'Cannot read settings at ' + path);
  }
}

async function planChange(client: HookClient, bin: string, ctx: AppContext): Promise<Change> {
  const path = settingsPath(client, ctx);
  const { platform } = ctx.environment;
  const original = await readSettings(path, platform);
  if (original !== undefined && !isUtf8(original)) {
    throw new TabaneError('CONFIG_INVALID', 'Expected valid UTF-8 settings at ' + path);
  }
  const before = original?.toString('utf8');
  if (client === 'codex') return planCodexChange(path, before, original);
  const statusLine = statusLineSetting(client, bin);
  try {
    const { after, replacesExisting } = updateJsonStatusLine(before ?? '{}', statusLine);
    return {
      path,
      before,
      after,
      details: JSON.stringify({ statusLine }, null, 2),
      ...(replacesExisting && original !== undefined ? { backup: original } : {}),
    };
  } catch {
    throw new TabaneError('CONFIG_INVALID', 'Expected a JSON settings object at ' + path);
  }
}

/** Plan all changes before writing so an unreadable settings file cannot cause a partial install. */
export async function installHook(
  options: {
    readonly target: HookInstallTarget;
    readonly dryRun: boolean;
    readonly force: boolean;
    readonly bin: string;
  },
  ctx: AppContext,
): Promise<readonly string[]> {
  const clients: readonly HookClient[] = options.target === 'all' ? ['claude', 'agy', 'codex'] : [options.target];
  const changes = await Promise.all(clients.map((client) => planChange(client, options.bin, ctx)));
  const conflicts = changes.filter(({ backup }) => backup !== undefined);
  if (conflicts.length > 0 && !options.force) {
    throw new TabaneError(
      'CONFIG_INVALID',
      'Refusing to replace an existing status line in ' +
        conflicts.map(({ path }) => path).join(', ') +
        '. Use --force to back up and replace it.',
    );
  }
  if (options.dryRun) return changes.map(({ path, details }) => path + '\n' + details + '\n');

  const results: string[] = [];
  for (const { path, backup } of conflicts) {
    if (backup === undefined) continue;
    const timestamp = ctx.now().toISOString().replaceAll(':', '-');
    const backupPath = path + '.tabane-backup-' + timestamp;
    await createPrivateFile(backupPath, backup);
    results.push('Backed up ' + backupPath + '\n');
  }
  for (const { path, before, after } of changes) {
    // Write through a symlinked settings file (dotfiles managers) instead of replacing the link.
    if (before !== after) await writePrivateFile(await realpath(path).catch(() => path), after);
    results.push((before === after ? 'Already configured ' : 'Configured ') + path + '\n');
  }
  return results;
}
