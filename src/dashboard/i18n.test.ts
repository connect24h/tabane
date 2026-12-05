import { describe, expect, it } from 'vitest';
import { ageLabel, dayLabel, messages, resetLabel } from './i18n.ts';

const now = '2026-12-04T12:00:00Z';
describe('dashboard language', () => {
  it('has the same keys in both language tables', () => {
    expect(Object.keys(messages('en')).sort()).toEqual(Object.keys(messages('ja')).sort());
    expect(messages('ja').locations).toBe('作業場所');
    expect(messages('en').locations).toBe('Work locations');
  });
  it.each(['en', 'ja'] as const)('formats relative dates in %s', (lang) => {
    expect(ageLabel(null, now, lang)).toBe(messages(lang).unknown);
    expect(resetLabel(null, now, lang)).toBe(messages(lang).unknown);
    expect(dayLabel(null, '2026-12-04', lang)).toBe(messages(lang).unknown);
    expect(dayLabel('2026-12-04', '2026-12-04', lang)).toBe(messages(lang).today);
    expect(dayLabel('2026-12-03', '2026-12-04', lang)).toBe(messages(lang).yesterday);
  });
  it('formats minutes, hours and days without clock access', () => {
    expect(ageLabel('2026-12-04T11:22:00Z', now, 'en')).toBe('38 min ago');
    expect(ageLabel('2026-12-04T11:22:00Z', now, 'ja')).toBe('38分前');
    expect(ageLabel('2026-12-04T10:20:00Z', now, 'en')).toBe('1 h 40 min ago');
    expect(ageLabel('2026-12-01T12:00:00Z', now, 'ja')).toBe('3日前');
    expect(resetLabel('2026-12-10T01:00:00Z', now, 'en')).toBe('in 5 d 13 h');
    expect(resetLabel('2026-12-10T01:00:00Z', now, 'ja')).toBe('あと5日13時間');
    expect(resetLabel('2026-12-04T13:20:00Z', now, 'ja')).toBe('あと1時間20分');
    expect(resetLabel('2026-12-04T12:05:00Z', now, 'en')).toBe('in 5 min');
    expect(dayLabel('2026-12-01', '2026-12-04', 'en')).toBe('3 d ago');
  });
});
