import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { LAYOUT_SCRIPT, PANELS } from './layout.ts';
import type { LayoutHelpers, PanelSpec } from './layout.ts';

// Evaluate the exact literal shipped to the browser, in an empty context without DOM or storage.
const layout = runInNewContext(`${LAYOUT_SCRIPT}; tabaneLayout`, {}) as LayoutHelpers;
const panels: PanelSpec[] = Object.entries(PANELS).map(([id, spec]) => ({ id, ...spec }));
const ids = panels.map(({ id }) => id);
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('saved layout validation', () => {
  it('returns the default order and widths for missing, oversized or malformed values', () => {
    const initial = plain(layout.defaultLayout(panels));
    expect(initial.order).toEqual(ids);
    expect(initial.spans).toMatchObject({ history: 7, share: 5, calendar: 12 });
    for (const raw of [
      null,
      undefined,
      42,
      '',
      '{',
      'null',
      '[]',
      '"text"',
      JSON.stringify({ order: ['calendar'] }),
      JSON.stringify({ v: 2, order: ['calendar'] }),
      JSON.stringify({ v: 1, order: ['calendar'], pad: 'x'.repeat(5000) }),
    ]) {
      expect(plain(layout.parseLayout(raw, panels))).toEqual(initial);
    }
  });
  it('drops unknown, duplicate and non-string panel names and restores missing panels by their default neighbour', () => {
    const raw = JSON.stringify({
      v: 1,
      order: ['calendar', '__proto__', 'calendar', 7, 'trend', 'limits', '<img src=x>', 'share'],
    });
    const parsed = plain(layout.parseLayout(raw, panels));
    expect(parsed.order).toEqual([
      'calendar',
      'trend',
      'history',
      'limits',
      'locations',
      'workspaces',
      'kpis',
      'share',
    ]);
    expect(new Set(parsed.order).size).toBe(ids.length);
  });
  it('keeps in-range integer widths and replaces out-of-range or non-integer ones with the default', () => {
    const raw = JSON.stringify({
      v: 1,
      order: ids,
      spans: { limits: 6, history: 3, share: 13, calendar: 8.5, kpis: '8', trend: 12, unknown: 4, locations: -1 },
    });
    expect(plain(layout.parseLayout(raw, panels)).spans).toEqual({
      limits: 6,
      locations: 12,
      workspaces: 12,
      kpis: 12,
      trend: 12,
      history: 7,
      share: 5,
      calendar: 12,
    });
  });
  it('ignores a prototype-polluting width object', () => {
    const parsed = layout.parseLayout('{"v":1,"order":[],"spans":{"__proto__":{"limits":6}}}', panels);
    expect(parsed.spans.limits).toBe(12);
    expect(({} as Record<string, unknown>).limits).toBeUndefined();
  });
  it('round-trips a saved layout and reports whether it differs from the default', () => {
    const moved = {
      order: layout.moveItem(ids, 'calendar', 0),
      spans: { ...layout.defaultLayout(panels).spans, kpis: 6 },
    };
    const text = layout.serializeLayout(moved, panels);
    expect(JSON.parse(text)).toMatchObject({ v: 1, order: moved.order, spans: { kpis: 6 } });
    expect(plain(layout.parseLayout(text, panels))).toEqual(plain(moved));
    expect(layout.isDefault(moved, panels)).toBe(false);
    expect(layout.isDefault(layout.defaultLayout(panels), panels)).toBe(true);
  });
  it('only knows the panels actually present on the page', () => {
    const present = panels.filter(({ id }) => id !== 'workspaces');
    const parsed = plain(layout.parseLayout(JSON.stringify({ v: 1, order: ['workspaces', 'share'] }), present));
    expect(parsed.order).toEqual(present.map(({ id }) => id));
    expect(Object.keys(parsed.spans)).not.toContain('workspaces');
  });
});

describe('reorder calculations', () => {
  it('moves one panel to an index in the list without it, clamping the index', () => {
    expect(layout.moveItem(['a', 'b', 'c', 'd'], 'a', 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(layout.moveItem(['a', 'b', 'c', 'd'], 'd', 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(layout.moveItem(['a', 'b', 'c'], 'b', 99)).toEqual(['a', 'c', 'b']);
    expect(layout.moveItem(['a', 'b', 'c'], 'b', -5)).toEqual(['b', 'a', 'c']);
    expect(layout.moveItem(['a', 'b'], 'x', 0)).toEqual(['a', 'b']);
  });
  const stack = [
    { left: 0, right: 1000, top: 0, bottom: 100 },
    { left: 0, right: 580, top: 120, bottom: 300 },
    { left: 600, right: 1000, top: 120, bottom: 300 },
    { left: 0, right: 1000, top: 320, bottom: 400 },
  ];
  it.each([
    [
      { x: 500, y: 20 },
      { index: 0, ref: 0, side: 'before', axis: 'y' },
    ],
    [
      { x: 500, y: 90 },
      { index: 1, ref: 0, side: 'after', axis: 'y' },
    ],
    [
      { x: 100, y: 200 },
      { index: 1, ref: 1, side: 'before', axis: 'x' },
    ],
    [
      { x: 500, y: 200 },
      { index: 2, ref: 1, side: 'after', axis: 'x' },
    ],
    [
      { x: 590, y: 200 },
      { index: 2, ref: 1, side: 'after', axis: 'x' },
    ],
    [
      { x: 900, y: 200 },
      { index: 3, ref: 2, side: 'after', axis: 'x' },
    ],
    [
      { x: 500, y: 390 },
      { index: 4, ref: 3, side: 'after', axis: 'y' },
    ],
    [
      { x: 500, y: 900 },
      { index: 4, ref: 3, side: 'after', axis: 'y' },
    ],
    [
      { x: 500, y: -80 },
      { index: 0, ref: 0, side: 'before', axis: 'y' },
    ],
  ])('finds the insertion point for %o', (point, expected) => {
    expect(plain(layout.insertionIndex(stack, point, 1000))).toEqual(expected);
  });
  it('inserts first when no other panel exists', () => {
    expect(layout.insertionIndex([], { x: 0, y: 0 }, 100)?.index).toBe(0);
  });
  it('treats points near the panel area as valid drops and far ones as outside', () => {
    const area = { left: 100, right: 900, top: 50, bottom: 800 };
    expect(layout.inside(area, { x: 90, y: 60 }, 24)).toBe(true);
    expect(layout.inside(area, { x: 40, y: 60 }, 24)).toBe(false);
    expect(layout.inside(area, { x: 500, y: 900 }, 24)).toBe(false);
  });
});

describe('resize calculations', () => {
  // A 1160px grid with 16px gaps has 12 tracks of 82px.
  const track = 82,
    gap = 16;
  it.each([
    [1160, 12],
    [574, 6],
    [600, 6],
    [650, 7],
    [2000, 12],
    [10, 4],
  ])('maps a %ipx drag width to %i columns', (width, span) => {
    expect(layout.spanFromWidth(width, track, gap, 4)).toBe(span);
  });
  it('validates widths as integers between the panel minimum and twelve', () => {
    expect(layout.clampSpan(6, 4)).toBe(6);
    expect(layout.clampSpan(3, 4)).toBeNull();
    expect(layout.clampSpan(13, 4)).toBeNull();
    expect(layout.clampSpan(Number.NaN, 4)).toBeNull();
    expect(layout.clampSpan('6', 4)).toBeNull();
  });
});
