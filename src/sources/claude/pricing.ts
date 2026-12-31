// Claude API prices (USD per million tokens), used as an API-equivalent estimate for subscriptions.
// Source: https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-30).
// Models missing from the table get no estimate (null).
import { z } from 'zod';
import { tokenCount } from '../../core/usage.ts';

const optionalTokenCount = tokenCount.optional().catch(undefined);

/** The allow-listed message.usage fields in Claude Code session logs. */
export const claudeUsageSchema = z
  .object({
    input_tokens: optionalTokenCount,
    output_tokens: optionalTokenCount,
    cache_read_input_tokens: optionalTokenCount,
    cache_creation_input_tokens: optionalTokenCount,
    cache_creation: z
      .object({
        ephemeral_5m_input_tokens: optionalTokenCount,
        ephemeral_1h_input_tokens: optionalTokenCount,
      })
      .optional()
      .catch(undefined),
  })
  .readonly();

/** Parsed Claude usage, including the optional cache lifetime breakdown. */
export type ClaudeUsageRecord = z.infer<typeof claudeUsageSchema>;

interface ClaudePrice {
  readonly input: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly cacheRead: number;
  readonly output: number;
}

const PRICES: Readonly<Record<string, ClaudePrice>> = {
  'claude-fable-5-2': { input: 8, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2, output: 40 },
  'claude-fable-5-1': { input: 10, cacheWrite5m: 12.5, cacheWrite1h: 20, cacheRead: 0.25, output: 50 },
  'claude-opus-5-6': { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
  'claude-opus-5-5': { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
  'claude-opus-4-8': { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5, output: 25 },
  'claude-sonnet-5-6': { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  'claude-sonnet-5-5': { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01, output: 0.5 },
};

// Haiku 5.5 switches prices above 100k prompt tokens, including cache reads and writes.
const HAIKU_5_5_LONG: ClaudePrice = { input: 0.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05, output: 2.5 };

/** Estimates API-equivalent cost; unlisted models have no estimate. */
export function claudeCostUsd(model: string, usage: ClaudeUsageRecord): number | null {
  const base = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (!base) return null;
  const input = usage.input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  // Writes without a lifetime breakdown are priced as five-minute writes.
  const write5m = Math.max(0, cacheWrite - write1h);
  const price = model === 'claude-haiku-5-5' && input + cacheRead + cacheWrite > 100_000 ? HAIKU_5_5_LONG : base;
  return (
    (input * price.input +
      output * price.output +
      cacheRead * price.cacheRead +
      write5m * price.cacheWrite5m +
      write1h * price.cacheWrite1h) /
    1_000_000
  );
}
