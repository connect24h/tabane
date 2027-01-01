import { z } from 'zod';
import { TabaneError } from './errors.ts';

const count = z.int().nonnegative();
const metrics = z.object({ runs: count, tokens: count, toolErrors: count }).readonly();
const report = z.object({
  period: z.object({ until: z.iso.datetime({ offset: true }) }),
  trace: z.object({
    byHarness: z.object({ claude: metrics, codex: metrics }).readonly(),
    truncated: z.array(count),
    timedOut: z.boolean(),
  }),
});

/** Retain only counters and the end of the fixed seven-day window. */
export function parseSessionTrace(text: string) {
  try {
    const { period, trace } = report.parse(JSON.parse(text));
    return { until: period.until, groups: trace.byHarness, partial: trace.timedOut || trace.truncated.length > 0 };
  } catch {
    throw new TabaneError(
      'CONFIG_INVALID',
      'Invalid session trace. Expected tabane-work report --json with trace enabled.',
    );
  }
}

export type SessionTrace = ReturnType<typeof parseSessionTrace>;
