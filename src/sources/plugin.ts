// Local code plugins: an ES module whose default export is a source.
//
//   export default {
//     id: 'my-source',
//     async read({ since, now, signal }) {
//       return { events: [{ at, model, tokens: { input, output }, costUsd }], limits };
//     },
//   };
//
// A plugin runs with the full rights of the tabane process, so only files the user listed by path
// in the local config are loaded. The resolved file must be outside shared storage and, on POSIX,
// not writable by group or others. Parent directories, transitive imports and file swaps between
// the checks and import are not covered. Only install plugins you trust. Returned values are parsed
// as external input.

import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { isInsideDir } from '../io/paths.ts';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { errorMessage, TabaneError } from '../core/errors.ts';
import { customSourceIdSchema, modelNameSchema, tokenCount, type Id } from '../core/usage.ts';
import { describeIssues } from '../core/issues.ts';
import {
  isValidEventTimestamp,
  withDroppedEvents,
  type Source,
  type SourceContext,
  type SourceReading,
} from './source.ts';

/**
 * The plugin contract: the shape of a plugin module's default export. This is the one default
 * export tabane accepts anywhere, because it is a public API that plugin authors write against.
 */
export interface TabanePlugin {
  /** 1-32 characters of a-z, 0-9 and "-"; not the id of a built-in source */
  readonly id: string;
  /** Returns `{ events, limits? }`; may be async. See `pluginReadingSchema` for the accepted shape. */
  read(ctx: SourceContext): unknown;
}

export interface LoadPluginOptions {
  /** The local storage directory (holding data/). Plugins inside it are refused. */
  readonly storageRoot: string;
  /** `process.platform`; decides case sensitivity and whether file modes are checked */
  readonly platform: string;
}

const PLUGIN_EXTENSIONS: ReadonlySet<string> = new Set(['.mjs', '.js']);

const instant = z
  .union([z.date(), z.iso.datetime({ offset: true }), z.number().int().nonnegative()])
  // A copy, so the plugin cannot change an event's time after handing it over.
  .transform((value) => new Date(value instanceof Date ? value.getTime() : value))
  .refine((date) => Number.isFinite(date.getTime()), 'must be a valid time');

const pluginEventSchema = z.object({
  at: instant.catch(() => new Date(NaN)),
  model: modelNameSchema,
  tokens: z
    .object({
      input: tokenCount.default(0),
      cachedInput: tokenCount.default(0),
      cacheWrite: tokenCount.default(0),
      output: tokenCount.default(0),
    })
    .prefault({})
    .readonly(),
  costUsd: z.number().nonnegative().max(1e9).nullable().default(null),
});

const pluginLimitTimestamp = z.iso.datetime({ offset: true }).max(40).nullable().default(null);

const pluginLimitsSchema = z.object({
  windows: z
    .array(
      z
        .object({
          name: z.string().min(1).max(50),
          usedPercent: z.number().min(0).max(100).nullable().default(null),
          resetsAt: pluginLimitTimestamp,
        })
        .readonly(),
    )
    .max(10)
    .readonly(),
  observedAt: pluginLimitTimestamp,
  notes: z.array(z.string().max(200)).max(10).readonly().default([]),
});

/**
 * The accepted shape of a plugin result. Unknown fields are dropped and returned collections
 * are bounded after the plugin finishes; this does not constrain what plugin code can do.
 */
export const pluginReadingSchema = z.object({
  events: z.array(pluginEventSchema).max(1_000_000),
  limits: pluginLimitsSchema.optional(),
});

const pluginShapeSchema = z.object({
  id: customSourceIdSchema,
  read: z.custom<(ctx: SourceContext) => unknown>((value) => typeof value === 'function', 'must be a function'),
});

/**
 * Parses what a plugin returned. Events before `since` are dropped so a plugin that ignores
 * `since` cannot rewrite days outside the recount window.
 * @throws TabaneError SOURCE_INVALID
 */
export function parsePluginReading(
  raw: unknown,
  id: Id,
  { since, now }: Pick<SourceContext, 'since' | 'now'>,
): SourceReading {
  const result = pluginReadingSchema.safeParse(raw);
  if (!result.success) {
    throw new TabaneError(
      'SOURCE_INVALID',
      `plugin ${id} returned invalid data: ${describeIssues(result.error.issues).join('; ')}`,
    );
  }
  const valid = result.data.events.filter(({ at }) => isValidEventTimestamp(at, now));
  const events = valid.filter(({ at }) => at >= since);
  const { limits } = result.data;
  return withDroppedEvents(
    limits === undefined ? { events } : { events, limits },
    result.data.events.length - valid.length,
  );
}

/**
 * Loads a plugin from an absolute path listed in the config.
 * @throws TabaneError SOURCE_INVALID when the file is refused or its default export is not a plugin
 */
export async function loadPlugin(file: string, options: LoadPluginOptions): Promise<Source> {
  if (!isAbsolute(file)) throw new TabaneError('SOURCE_INVALID', `plugin path must be absolute: ${file}`);
  let real: string;
  try {
    real = await realpath(file);
  } catch {
    throw new TabaneError('SOURCE_INVALID', `plugin not found: ${file}`);
  }

  if (await isInsideDir(real, options.storageRoot, options.platform)) {
    throw new TabaneError('SOURCE_INVALID', `refusing to load plugin ${file}: it is inside the storage folder`);
  }
  if (!PLUGIN_EXTENSIONS.has(extname(real).toLowerCase())) {
    throw new TabaneError('SOURCE_INVALID', `plugin ${file} must be an ES module (.mjs or .js)`);
  }
  const info = await stat(real);
  if (!info.isFile()) throw new TabaneError('SOURCE_INVALID', `plugin ${file} is not a file`);
  // Check the module file's POSIX write bits. Parent directories and imported modules are outside
  // this check; Windows ACLs are the user's responsibility.
  if (options.platform !== 'win32' && (info.mode & 0o022) !== 0) {
    throw new TabaneError('SOURCE_INVALID', `refusing to load plugin ${file}: it is writable by other users`);
  }

  let module: unknown;
  try {
    module = await import(pathToFileURL(real).href);
  } catch (error) {
    // Only the error's name: a SyntaxError message quotes source text.
    throw new TabaneError(
      'SOURCE_INVALID',
      `cannot load plugin ${file} (${error instanceof Error ? error.name : 'error'})`,
      {
        cause: error,
      },
    );
  }
  const exported = z.object({ default: z.unknown() }).safeParse(module).data?.default;
  const shape = pluginShapeSchema.safeParse(exported);
  if (!shape.success) {
    throw new TabaneError(
      'SOURCE_INVALID',
      `plugin ${file}: default export must be { id, read } (${describeIssues(shape.error.issues).join('; ')})`,
    );
  }

  const { id, read } = shape.data;
  return {
    id,
    async read(ctx: SourceContext): Promise<SourceReading> {
      // Fresh copies, so a plugin cannot change the Dates other sources see.
      const pluginCtx: SourceContext = Object.freeze({
        since: new Date(ctx.since.getTime()),
        now: new Date(ctx.now.getTime()),
        signal: ctx.signal,
      });
      let raw: unknown;
      try {
        // Called on the original export so plugins written as classes or with `this` keep working.
        raw = await Reflect.apply(read, exported, [pluginCtx]);
      } catch (error) {
        throw new Error(`plugin ${id} failed: ${errorMessage(error)}`, { cause: error });
      }
      return parsePluginReading(raw, id, ctx);
    },
  };
}
