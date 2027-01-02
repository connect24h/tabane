// Turns the config into the list of sources to read. Built-in CLI readers are on by default;
// OpenRouter, declarative definitions and plugins are opt-in.

import { join } from 'node:path';
import { isInsideDir } from '../io/paths.ts';
import type { Config } from '../config/schema.ts';
import { stateDir } from '../config/paths.ts';
import { errorMessage } from '../core/errors.ts';
import { agyDefaults, createAgySource } from '../sources/agy/index.ts';
import { claudeDefaults, createClaudeSource } from '../sources/claude/index.ts';
import { codexDefaults, createCodexSource } from '../sources/codex/index.ts';
import { loadDeclarativeSource } from '../sources/declarative/definition.ts';
import { createDeclarativeSource } from '../sources/declarative/reader.ts';
import { createGrokSource, grokDefaults } from '../sources/grok/index.ts';
import { credentialOptions, readCredential } from '../sources/openrouter/credential.ts';
import { createOpenRouterSource } from '../sources/openrouter/source.ts';
import { loadPlugin } from '../sources/plugin.ts';
import type { Source } from '../sources/source.ts';
import type { AppContext } from './context.ts';

/** Loaded sources and safe diagnostics for definitions that were refused. */
export interface BuiltSources {
  readonly sources: readonly Source[];
  /** Definitions or plugins that could not be loaded; they are skipped, the rest still run. */
  readonly problems: readonly string[];
}

interface BuildSourcesOptions {
  readonly writeState?: boolean;
  /**
   * The ledger time zone for OpenRouter credits and reported activity days, and for times without an
   * offset in declarative sources. Defaults to the configured time zone.
   */
  readonly timeZone?: string;
}

function builtinSources(
  config: Config,
  ctx: AppContext,
  { writeState = true, timeZone = config.timeZone }: BuildSourcesOptions,
): Source[] {
  const { homeDir, variables } = ctx.environment;
  const state = stateDir(ctx.environment);
  const { claude, codex, agy, grok, openrouter } = config.sources;
  const sources: Source[] = [];

  if (claude.enabled) {
    const defaults = claudeDefaults({ homeDir, env: variables, stateDir: state });
    sources.push(
      createClaudeSource({
        projectsDirs: claude.dir === undefined ? defaults.projectsDirs : [claude.dir],
        snapshotPaths:
          claude.snapshot === undefined || claude.accounts !== undefined
            ? defaults.snapshotPaths
            : [claude.snapshot, ...defaults.snapshotPaths],
        account: claude.account,
        profiles: claude.accounts?.map(({ name, dir, snapshot }) => ({
          name,
          projectsDirs: dir === undefined ? defaults.projectsDirs : [dir],
          snapshotPaths: snapshot === undefined ? [] : [snapshot],
        })),
      }),
    );
  }
  if (codex.enabled) {
    const defaults = codexDefaults({ homeDir, env: variables });
    sources.push(
      createCodexSource({
        sessionsDir: codex.dir ?? defaults.sessionsDir,
        account: codex.account,
        profiles: codex.accounts?.map(({ name, dir }) => ({ name, sessionsDir: dir ?? defaults.sessionsDir })),
      }),
    );
  }
  if (agy.enabled) {
    const defaults = agyDefaults({ homeDir, stateDir: state });
    const defaultSnapshots = defaults.snapshotPaths ?? [];
    sources.push(
      createAgySource({
        baseDir: agy.dir ?? defaults.baseDir,
        snapshotPaths:
          agy.snapshot === undefined || agy.accounts !== undefined
            ? defaultSnapshots
            : [agy.snapshot, ...defaultSnapshots],
        account: agy.account,
        accountAlias: config.accountAliases[config.env]?.agy,
        profiles: agy.accounts?.map(({ name, dir, snapshot }) => ({
          name,
          baseDir: dir ?? defaults.baseDir,
          snapshotPaths: snapshot === undefined ? [] : [snapshot],
        })),
      }),
    );
  }
  if (grok.enabled) {
    sources.push(createGrokSource(grok.dir === undefined ? grokDefaults({ homeDir }) : { sessionsDir: grok.dir }));
  }
  if (openrouter.enabled) {
    sources.push(
      createOpenRouterSource(
        {
          mode: openrouter.mode,
          activityDay: openrouter.activityDay,
          keyEnv: openrouter.keyEnv,
          keyFile: openrouter.keyFile,
          stateFile: join(state, 'openrouter-credits.json'),
          writeState,
          timeZone,
        },
        { fetch: ctx.fetch, variables, platform: ctx.environment.platform },
      ),
    );
  }
  return sources;
}

/**
 * Checks that the configured OpenRouter key is usable, without calling the API or returning the key.
 * @throws TabaneError when collect could not use the key either
 */
export async function checkOpenRouterCredential(config: Config, ctx: AppContext): Promise<void> {
  const { variables, platform } = ctx.environment;
  await readCredential(credentialOptions(config.sources.openrouter), { variables, platform });
}

/**
 * Builds every enabled source. Definitions and plugins stored inside the shared storage folder are
 * refused: anyone who can write to the storage must not be able to choose what this machine reads
 * or runs.
 */
export async function buildSources(
  config: Config,
  ctx: AppContext,
  options: BuildSourcesOptions = {},
): Promise<BuiltSources> {
  const sources = builtinSources(config, ctx, options);
  const { timeZone = config.timeZone } = options;
  const problems: string[] = [];
  const storageRoot = config.storage.path;

  for (const file of config.customSources) {
    try {
      if (await isInsideDir(file, storageRoot, ctx.environment.platform))
        throw new Error('definitions inside the storage folder are not loaded');
      const definition = await loadDeclarativeSource(file);
      sources.push(createDeclarativeSource(definition, { homeDir: ctx.environment.homeDir, timeZone }));
    } catch (error) {
      problems.push(`custom source ${file}: ${errorMessage(error)}`);
    }
  }
  for (const file of config.plugins) {
    try {
      sources.push(await loadPlugin(file, { storageRoot, platform: ctx.environment.platform }));
    } catch (error) {
      problems.push(`plugin ${file}: ${errorMessage(error)}`);
    }
  }

  const seen = new Set<string>();
  const unique = sources.filter((source) => {
    if (!seen.has(source.id)) {
      seen.add(source.id);
      return true;
    }
    problems.push(`source id "${source.id}" is used twice; the second one is skipped`);
    return false;
  });
  return { sources: unique, problems };
}
