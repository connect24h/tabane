import { describe, expect, it } from 'vitest';
import { formatReset } from './commands/status.ts';

describe('formatReset', () => {
  const now = new Date('2026-12-03T05:00:00Z'); // 14:00 in Tokyo

  it('shows only the time for a reset later today', () => {
    expect(formatReset('2026-12-03T10:00:00Z', now, 'Asia/Tokyo')).toBe('19:00');
  });

  it('adds the date for a reset on another day', () => {
    expect(formatReset('2026-12-09T17:00:00Z', now, 'Asia/Tokyo')).toBe('10 Dec, 02:00');
  });

  it('says unknown without a reset time', () => {
    expect(formatReset(null, now, 'Asia/Tokyo')).toBe('unknown');
  });
});
