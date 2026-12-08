import { errorMessage } from '../core/errors.ts';
import { isValidEventTimestamp, withDroppedEvents, type Source, type SourceOutcome } from '../sources/source.ts';

/** A reader that hangs (a stuck network call, a huge log) must not hold up the daily run forever. */
export const SOURCE_TIMEOUT_MS = 5 * 60 * 1000;

/** The recount interval and an optional per-source deadline. */
export interface ReadOptions {
  readonly since: Date;
  readonly now: Date;
  readonly timeoutMs?: number;
}

/**
 * Reads every source concurrently. A failing or timed-out source becomes a failure value, so the
 * others still count and the failing source keeps its recorded history.
 */
export async function readSources(sources: readonly Source[], options: ReadOptions): Promise<readonly SourceOutcome[]> {
  return Promise.all(
    sources.map(async (source): Promise<SourceOutcome> => {
      const controller = new AbortController();
      const signal = controller.signal;
      const timer = setTimeout(() => {
        controller.abort();
      }, options.timeoutMs ?? SOURCE_TIMEOUT_MS);
      // The signal asks the source to stop; the race makes sure we stop waiting even if it does not.
      const timedOut = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('timed out'));
        });
      });
      try {
        const reading = await Promise.race([source.read({ since: options.since, now: options.now, signal }), timedOut]);
        const events = reading.events.filter(({ at }) => isValidEventTimestamp(at, options.now));
        const rejected = reading.events.length - events.length;
        return {
          id: source.id,
          ok: true,
          reading:
            rejected === 0
              ? reading
              : withDroppedEvents({ ...reading, events }, rejected + (reading.droppedEvents ?? 0)),
        };
      } catch (error) {
        const reason = signal.aborted ? 'timed out' : errorMessage(error);
        return { id: source.id, ok: false, error: reason };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}
