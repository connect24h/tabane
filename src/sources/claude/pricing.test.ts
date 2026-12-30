import { expect, it } from 'vitest';
import { claudeCostUsd, claudeUsageSchema } from './pricing.ts';

it('prices cache lifetimes separately and treats unclassified writes as five-minute writes', () => {
  const usage = claudeUsageSchema.parse({
    input_tokens: 1_000_000,
    output_tokens: 1_000_000,
    cache_read_input_tokens: 1_000_000,
    cache_creation_input_tokens: 1_000_000,
    cache_creation: { ephemeral_1h_input_tokens: 400_000 },
  });
  expect(claudeCostUsd('claude-opus-5-5', usage)).toBeCloseTo(30.4);
  expect(claudeCostUsd('claude-opus-5-5', {})).toBe(0);
  expect(claudeCostUsd('unknown', usage)).toBeNull();
  expect(claudeCostUsd('constructor', usage)).toBeNull();
});

it('switches Haiku prices only above the long prompt threshold including cache tokens', () => {
  expect(claudeCostUsd('claude-haiku-5-5', { input_tokens: 100_000 })).toBeCloseTo(0.01);
  expect(claudeCostUsd('claude-haiku-5-5', { input_tokens: 1, cache_read_input_tokens: 100_000 })).toBeCloseTo(
    0.0050005,
  );
});

it('prices Claude Opus 5.6 and Sonnet 5.6 at their published rates', () => {
  const million = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 };
  expect(claudeCostUsd('claude-opus-5-6', million)).toBeCloseTo(4 + 20 + 0.2);
  expect(claudeCostUsd('claude-sonnet-5-6', million)).toBeCloseTo(2 + 10 + 0.1);
});
