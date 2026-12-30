// The OpenRouter source. Unlike the CLI sources it reads a remote API, so it is opt-in, needs a
// key, and every request has a timeout. See activity.ts and credits.ts for the two modes.

import { dayIn } from '../../core/time.ts';
import type { Source, SourceContext, SourceReading } from '../source.ts';
import { activityResponseSchema, getJson, keyResponseSchema, type RequestDeps } from './api.ts';
import { readActivity, type ActivityDay } from './activity.ts';
import { credentialOptions, readCredential, redact, type CredentialDeps, type OpenRouterMode } from './credential.ts';
import { creditEvents, keyLimit, readCreditsState, recordCredits, writeCreditsState } from './credits.ts';

export interface OpenRouterOptions {
  readonly mode: OpenRouterMode;
  readonly keyEnv?: string | undefined;
  readonly keyFile?: string | undefined;
  /** credits mode: the local state file (for example <stateDir>/openrouter-credits.json) */
  readonly stateFile: string;
  /** false: compute credits in memory without saving the updated state */
  readonly writeState?: boolean;
  /** activity mode: which ledger day a reported UTC day is filed under. Defaults to "utc-noon". */
  readonly activityDay?: ActivityDay | undefined;
  /** The ledger's zone: credits go to the run's day in it, and "reported" activity days are read in it */
  readonly timeZone: string;
}

export type OpenRouterDeps = RequestDeps & CredentialDeps;

/** Creates the OpenRouter source. The key is read on every run, so rotating it needs no restart. */
export function createOpenRouterSource(options: OpenRouterOptions, deps: OpenRouterDeps): Source {
  return {
    id: 'openrouter',
    async read(ctx: SourceContext): Promise<SourceReading> {
      const key = await readCredential(credentialOptions(options), deps);
      try {
        if (options.mode === 'activity') {
          const response = await getJson('/activity', key, activityResponseSchema, deps, ctx.signal);
          return readActivity(response.data, ctx, {
            activityDay: options.activityDay ?? 'utc-noon',
            timeZone: options.timeZone,
          });
        }
        const response = await getJson('/key', key, keyResponseSchema, deps, ctx.signal);
        const previous = await readCreditsState(options.stateFile);
        const state = recordCredits(previous, response.data, dayIn(ctx.now, options.timeZone));
        if (options.writeState !== false) await writeCreditsState(options.stateFile, state);
        const events = creditEvents(state, ctx.since, ctx.now, options.timeZone);
        const limits = keyLimit(response.data, ctx.now);
        return limits === undefined ? { events } : { events, limits };
      } catch (error) {
        // Messages are built without the key, but anything that reaches the user is scrubbed once more.
        if (error instanceof Error && error.message.includes(key)) {
          // eslint-disable-next-line preserve-caught-error -- attaching the original would undo the redaction
          throw new Error(redact(error.message, key));
        }
        throw error;
      }
    },
  };
}
