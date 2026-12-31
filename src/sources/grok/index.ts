// Grok Build records turns[].modelUsage in <sessions>/<workspace>/<session>/usage.json.
// Plan limits are only shown by /usage in its interactive UI.
// Origin: Grok Build session usage.json observed in local logs, checked 2026-12-03.
import { join } from 'node:path';
import { z } from 'zod';
import { modelNameSchema, tokenCount } from '../../core/usage.ts';
import type { UsageEvent } from '../../core/usage.ts';
import { findFiles, readJsonFile } from '../files.ts';
import { isValidEventTimestamp, parseEventTimestamp, withDroppedEvents, type Source } from '../source.ts';

const turnSchema = z.object({
  endedAt: z.unknown().optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
});
const modelUsageSchema = z.object({
  inputTokens: tokenCount.optional(),
  outputTokens: tokenCount.optional(),
  cachedReadTokens: tokenCount.optional(),
  cacheCreationTokens: tokenCount.optional(),
});
const modelEntrySchema = z.tuple([modelNameSchema, modelUsageSchema]);
const usageSchema = z.object({
  turns: z.array(z.unknown()).optional(),
});

/** Explicit session root for Grok Build. */
export interface GrokSourceOptions {
  readonly sessionsDir: string;
}

/** Computes Grok's session directory from an injected home directory. */
export function grokDefaults(options: { readonly homeDir: string }): GrokSourceOptions {
  return { sessionsDir: join(options.homeDir, '.grok/sessions') };
}

/** Validates each model on its own, so one malformed entry does not discard the rest of the turn. */
function validModelEntries(modelUsage: Readonly<Record<string, unknown>>): z.infer<typeof modelEntrySchema>[] {
  return Object.entries(modelUsage).flatMap((entry) => {
    const parsed = modelEntrySchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Creates a Grok Build source with cached reads separated from uncached input. */
export function createGrokSource(options: GrokSourceOptions): Source {
  const { sessionsDir } = options;
  return {
    id: 'grok',
    async read(ctx) {
      const events: UsageEvent[] = [];
      let droppedEvents = 0;
      let unreadableFiles = 0;
      const files = await findFiles(sessionsDir, (name) => name === 'usage.json', ctx.since, {
        maxDepth: 2,
        signal: ctx.signal,
      });
      for (const file of files) {
        const data = await readJsonFile(file, usageSchema, ctx.signal);
        if (data === null) {
          unreadableFiles++;
          continue;
        }
        for (const rawTurn of data.turns ?? []) {
          const parsed = turnSchema.safeParse(rawTurn);
          if (!parsed.success) continue;
          const turn = parsed.data;
          const at = parseEventTimestamp(turn.endedAt);
          const models = validModelEntries(turn.modelUsage ?? {});
          if (!isValidEventTimestamp(at, ctx.now)) {
            // Grok counts one dropped record per usable model entry in a turn with an invalid timestamp.
            droppedEvents += models.length;
            continue;
          }
          if (at < ctx.since) continue;
          for (const [model, usage] of models) {
            const cachedInput = usage.cachedReadTokens ?? 0;
            // inputTokens already includes cachedReadTokens in Grok's usage format.
            const tokens = {
              input: Math.max(0, (usage.inputTokens ?? 0) - cachedInput),
              cachedInput,
              cacheWrite: usage.cacheCreationTokens ?? 0,
              output: usage.outputTokens ?? 0,
            };
            events.push({ at, model, tokens, costUsd: null });
          }
        }
      }
      return withDroppedEvents(
        {
          events,
          ...(unreadableFiles > 0 ? { unreadableFiles } : {}),
          limits: {
            windows: [],
            observedAt: null,
            notes: ['Plan usage is only shown by /usage in the Grok interactive UI'],
          },
        },
        droppedEvents,
      );
    },
  };
}
