import { expect, it } from 'vitest';
import { claudeStatusText } from './hook.ts';

it('prints the same normalized limits the Claude parser stores', () => {
  expect(
    claudeStatusText(
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: 120 }, seven_day: { used_percentage: -1 } } }),
    ),
  ).toBe('5h 100%');
  expect(
    claudeStatusText(
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: 35.6 }, seven_day: { used_percentage: 0 } } }),
    ),
  ).toBe('5h 36% · 7d 0%');
  expect(claudeStatusText('{invalid')).toBe('');
  expect(claudeStatusText('{}')).toBe('');
});
