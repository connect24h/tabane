import { describe, expect, it } from 'vitest';
import { addDays, dayIn, isValidTimeZone, startOfDay } from './time.ts';

describe('dayIn', () => {
  const instant = new Date('2026-12-03T20:30:00Z');

  it('uses the wall clock of the zone', () => {
    expect(dayIn(instant, 'UTC')).toBe('2026-12-03');
    expect(dayIn(instant, 'Asia/Tokyo')).toBe('2026-12-04');
    expect(dayIn(instant, 'America/Los_Angeles')).toBe('2026-12-03');
  });
});

describe('startOfDay', () => {
  it.each([
    ['Asia/Tokyo', '2026-12-04', '2026-12-03T15:00:00.000Z'],
    ['UTC', '2026-12-04', '2026-12-04T00:00:00.000Z'],
    ['America/Los_Angeles', '2026-12-04', '2026-12-04T08:00:00.000Z'],
    // Spring forward: midnight is still PST (UTC-8)
    ['America/Los_Angeles', '2026-03-08', '2026-03-08T08:00:00.000Z'],
    // The day after spring forward starts in PDT (UTC-7)
    ['America/Los_Angeles', '2026-03-09', '2026-03-09T07:00:00.000Z'],
    // Havana springs forward at midnight: 00:00 does not exist, the day starts at 01:00 CDT (UTC-4)
    ['America/Havana', '2026-03-08', '2026-03-08T05:00:00.000Z'],
    // Half-hour offset
    ['Asia/Kolkata', '2026-12-04', '2026-12-03T18:30:00.000Z'],
  ])('%s %s starts at %s', (zone, day, expected) => {
    expect(startOfDay(day, zone).toISOString()).toBe(expected);
    expect(dayIn(startOfDay(day, zone), zone)).toBe(day);
  });
});

describe('addDays', () => {
  it('crosses month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects others', () => {
    expect(isValidTimeZone('Europe/Berlin')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
});
