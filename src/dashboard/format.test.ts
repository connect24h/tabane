import { expect, it } from 'vitest';
import { formatNumber } from './format.ts';

it.each([
  [999.94, '999.9'],
  [999.95, '1k'],
  [1_500, '1.5k'],
  [999_949, '999.9k'],
  [999_950, '1M'],
  [999_949_999, '999.9M'],
  [999_950_000, '1B'],
  [999_949_999_999, '999.9B'],
  [999_950_000_000, '1T'],
] as const)('formats both signs of %i with the unit after rounding', (value, expected) => {
  expect(formatNumber(value)).toBe(expected);
  expect(formatNumber(-value)).toBe(`-${expected}`);
});
