import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseTOML } from 'confbox/toml';
import { TabaneError } from '../core/errors.ts';
import {
  codexStatusLineDefinition,
  statusLineSetting,
  updateCodexStatusLine,
  updateJsonStatusLine,
  type HookClient,
  type HookInstallTarget,
} from '../core/hook-install.ts';
import { readBoundedTextFile, writePrivateFile } from '../io/files.ts';
import type { AppContext } from './context.ts';

const SETTINGS_PATHS: Readonly<Record<HookClient, string>> = {
  claude: '.claude/settings.json',
  agy: '.gemini/antigravity-cli/settings.json',
  codex: '.codex/config.toml',
};

interface Change {
  readonly path: string;
  readonly details: string;
  readonly before: string | undefined;
  readonly after: string;
}

async function readSettings(path: string, platform: string): Promise<string | undefined> {
  try {
    return await readBoundedTextFile(path, platform, 1024 * 1024);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new TabaneError('CONFIG_INVALID', 'Cannot read settings at ' + path);
  }
}

async function planChange(client: HookClient, bin: string, ctx: AppContext): Promise<Change> {
  const { homeDir, platform } = ctx.environment;
  const path = join(homeDir, SETTINGS_PATHS[client]);
  const before = await readSettings(path, platform);
  if (client === 'codex') {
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
      throw new TabaneError('CONFIG_INVALID', 'Cannot safely update Codex TOML settings at ' + path);
    }
    return {
      path,
      before,
      after,
      details: '[tui]\n' + codexStatusLineDefinition(),
    };
  }
  const statusLine = statusLineSetting(client, bin);
  try {
    return {
      path,
      before,
      after: updateJsonStatusLine(before ?? '{}', statusLine),
      details: JSON.stringify({ statusLine }, null, 2),
    };
  } catch {
    throw new TabaneError('CONFIG_INVALID', 'Expected a JSON settings object at ' + path);
  }
}

/** Plan all changes before writing so an unreadable settings file cannot cause a partial install. */
export async function installHook(
  options: { readonly target: HookInstallTarget; readonly dryRun: boolean; readonly bin: string },
  ctx: AppContext,
): Promise<readonly string[]> {
  const clients: readonly HookClient[] = options.target === 'all' ? ['claude', 'agy', 'codex'] : [options.target];
  const changes = await Promise.all(clients.map((client) => planChange(client, options.bin, ctx)));
  if (options.dryRun) return changes.map(({ path, details }) => path + '\n' + details + '\n');

  const results: string[] = [];
  for (const { path, before, after } of changes) {
    // Write through a symlinked settings file (dotfiles managers) instead of replacing the link.
    if (before !== after) await writePrivateFile(await realpath(path).catch(() => path), after);
    results.push((before === after ? 'Already configured ' : 'Configured ') + path + '\n');
  }
  return results;
}
