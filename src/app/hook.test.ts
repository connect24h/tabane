import { expect, it } from 'vitest';
import { agyStatusText, claudeStatusText } from './hook.ts';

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

it('prints normalized Antigravity limits from statusline and usage payloads', () => {
  expect(
    agyStatusText(
      JSON.stringify({
        quota: {
          'gemini-5h': { remaining_fraction: 0.899585, reset_time: '2026-12-05T05:35:15Z' },
          'gemini-weekly': { remaining_fraction: 0.843762, reset_time: '2026-12-08T05:58:47Z' },
        },
      }),
    ),
  ).toBe('5h 10% · 7d 16%');
  expect(
    agyStatusText(
      JSON.stringify({
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                buckets: [{ id: 'gemini-weekly', remaining_fraction: 0.75, reset_time: '2026-12-08T05:58:47Z' }],
              },
            ],
          },
        },
      }),
    ),
  ).toBe('7d 25%');
  expect(agyStatusText('{invalid')).toBe('');
  expect(agyStatusText('{}')).toBe('');
});
