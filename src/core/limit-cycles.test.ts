import { describe, expect, it } from 'vitest';
import { clusterLimitCycles, observationDate, RESET_TOLERANCE_MS, USAGE_DROP_TOLERANCE } from './limit-cycles.ts';

const reset = Date.parse('2026-12-07T00:00:00Z');
const earlier = { resetsAt: new Date(reset).toISOString(), observedAt: '2026-12-04T10:00:00Z', usedPercent: 40 };
const later = { ...earlier, observedAt: '2026-12-04T11:00:00Z' };

describe('clusterLimitCycles', () => {
  it('groups resets within the inclusive tolerance of the first reset in a cycle', () => {
    const atTolerance = { ...later, resetsAt: new Date(reset + RESET_TOLERANCE_MS).toISOString() };
    const beyondTolerance = { ...later, resetsAt: new Date(reset + RESET_TOLERANCE_MS + 1).toISOString() };

    expect(clusterLimitCycles([atTolerance, beyondTolerance, earlier], { splitDrops: false })).toEqual([
      [atTolerance, earlier],
      [beyondTolerance],
    ]);
  });

  it('splits usage drops greater than the tolerance', () => {
    const atTolerance = { ...later, usedPercent: earlier.usedPercent - USAGE_DROP_TOLERANCE };
    const beyondTolerance = { ...later, usedPercent: atTolerance.usedPercent - 1 };

    expect(clusterLimitCycles([earlier, atTolerance], { splitDrops: true })).toEqual([[atTolerance, earlier]]);
    expect(clusterLimitCycles([earlier, beyondTolerance], { splitDrops: true })).toEqual([
      [earlier],
      [beyondTolerance],
    ]);
  });

  it('keeps a usage drop in the same cycle when both readings come from the same file', () => {
    const beforeDrop = { ...earlier, file: 'one.jsonl' };
    const sameFile = { ...later, usedPercent: earlier.usedPercent - USAGE_DROP_TOLERANCE - 1, file: 'one.jsonl' };
    const otherFile = { ...sameFile, file: 'two.jsonl' };
    const options = { splitDrops: true, origin: (reading: typeof beforeDrop) => reading.file };

    expect(clusterLimitCycles([beforeDrop, sameFile], options)).toEqual([[sameFile, beforeDrop]]);
    expect(clusterLimitCycles([beforeDrop, otherFile], options)).toEqual([[beforeDrop], [otherFile]]);
  });

  it('groups readings according to the compatibility callback', () => {
    const first = { ...earlier, group: 'one' };
    const matching = { ...later, group: 'one' };
    const incompatible = { ...later, group: 'two' };

    expect(
      clusterLimitCycles([first, matching, incompatible], {
        splitDrops: true,
        compatible: (a, b) => a.group === b.group,
      }),
    ).toEqual([[matching, first], [incompatible]]);
  });

  it('keeps usage drops together and orders readings newest first when splitDrops is false', () => {
    const newest = { ...later, usedPercent: earlier.usedPercent - USAGE_DROP_TOLERANCE - 1 };

    expect(clusterLimitCycles([earlier, newest], { splitDrops: false })).toEqual([[newest, earlier]]);
  });

  it('keeps timed readings together and places null resets last in individual cycles', () => {
    const unknownEarlier = { ...earlier, resetsAt: null };
    const unknownLater = { ...later, resetsAt: null };
    const jittered = { ...later, resetsAt: new Date(reset + 1).toISOString() };

    expect(clusterLimitCycles([jittered, unknownEarlier, earlier, unknownLater], { splitDrops: false })).toEqual([
      [jittered, earlier],
      [unknownEarlier],
      [unknownLater],
    ]);
  });
});

describe('observationDate', () => {
  it.each([null, 'not-a-timestamp', '2026-02-30T10:00:00Z', '2026-12-04T10:00:00'])(
    'rejects %s as an observation timestamp',
    (timestamp) => {
      expect(observationDate(timestamp)).toBeNull();
    },
  );

  it.each(['2026-12-04T10:00:00Z', '2026-12-04T19:00:00+09:00'])('accepts %s', (timestamp) => {
    expect(observationDate(timestamp)).toEqual(new Date(earlier.observedAt));
  });
});
