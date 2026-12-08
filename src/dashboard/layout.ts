/** Storage key for the browser-only panel layout. Nothing else is persisted by the dashboard. */
export const LAYOUT_STORAGE_KEY = 'tabane.layout.v1';
/** Grid columns available to panels on wide screens. */
export const LAYOUT_COLUMNS = 12;

/** A movable dashboard panel and its default and minimum width in grid columns. */
export interface PanelSpec {
  readonly id: string;
  readonly def: number;
  readonly min: number;
}
/** A complete, validated layout: every known panel appears once and has an in-range width. */
export interface PanelLayout {
  readonly order: readonly string[];
  readonly spans: Readonly<Record<string, number>>;
}
interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
/** Where a dragged panel would land among the other panels, and where to draw the insertion line. */
export interface Insertion {
  readonly index: number;
  readonly ref: number;
  readonly side: 'before' | 'after';
  readonly axis: 'x' | 'y';
}
/** The pure layout helpers shipped inside the fixed client script. */
export interface LayoutHelpers {
  parseLayout(raw: unknown, panels: readonly PanelSpec[]): PanelLayout;
  serializeLayout(layout: PanelLayout, panels: readonly PanelSpec[]): string;
  isDefault(layout: PanelLayout, panels: readonly PanelSpec[]): boolean;
  defaultLayout(panels: readonly PanelSpec[]): PanelLayout;
  moveItem(order: readonly string[], id: string, index: number): string[];
  insertionIndex(rects: readonly Rect[], point: { x: number; y: number }, width: number): Insertion | null;
  spanFromWidth(width: number, track: number, gap: number, min: number): number;
  clampSpan(value: unknown, min: number): number | null;
  inside(rect: Rect, point: { x: number; y: number }, margin: number): boolean;
}

/**
 * Data-independent layout logic, kept as a literal so the exact code the browser runs is also the code
 * under test. It only computes orders and widths; it never touches the DOM or storage.
 */
export const LAYOUT_SCRIPT = `var tabaneLayout = (function () {
  var COLUMNS = ${LAYOUT_COLUMNS}, MAX_RAW = 4096, VERSION = 1;
  function clampSpan(value, min) {
    if (typeof value !== 'number' || !isFinite(value) || Math.floor(value) !== value) return null;
    var floor = Math.max(1, Math.min(COLUMNS, min));
    return value >= floor && value <= COLUMNS ? value : null;
  }
  function defaultLayout(panels) {
    var spans = {};
    panels.forEach(function (panel) { spans[panel.id] = clampSpan(panel.def, panel.min) || COLUMNS; });
    return { order: panels.map(function (panel) { return panel.id; }), spans: spans };
  }
  function parseLayout(raw, panels) {
    var layout = defaultLayout(panels);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RAW) return layout;
    var saved;
    try { saved = JSON.parse(raw); } catch (error) { return layout; }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved) || saved.v !== VERSION) return layout;
    var known = {};
    panels.forEach(function (panel) { known[panel.id] = panel; });
    var order = [];
    if (Array.isArray(saved.order)) {
      saved.order.forEach(function (id) {
        if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(known, id) && order.indexOf(id) < 0) order.push(id);
      });
    }
    // Panels missing from the saved order (for example a newly enabled card) keep their default neighbour.
    layout.order.forEach(function (id, index) {
      if (order.indexOf(id) >= 0) return;
      var at = 0;
      for (var i = index - 1; i >= 0; i--) {
        var before = order.indexOf(layout.order[i]);
        if (before >= 0) { at = before + 1; break; }
      }
      order.splice(at, 0, id);
    });
    var spans = {};
    var savedSpans = saved.spans && typeof saved.spans === 'object' && !Array.isArray(saved.spans) ? saved.spans : {};
    panels.forEach(function (panel) {
      var value = Object.prototype.hasOwnProperty.call(savedSpans, panel.id) ? clampSpan(savedSpans[panel.id], panel.min) : null;
      spans[panel.id] = value === null ? layout.spans[panel.id] : value;
    });
    return { order: order, spans: spans };
  }
  function serializeLayout(layout, panels) {
    var spans = {};
    panels.forEach(function (panel) { spans[panel.id] = layout.spans[panel.id]; });
    return JSON.stringify({ v: VERSION, order: layout.order.slice(), spans: spans });
  }
  function isDefault(layout, panels) {
    var initial = defaultLayout(panels);
    return initial.order.join('\\n') === layout.order.join('\\n') &&
      panels.every(function (panel) { return initial.spans[panel.id] === layout.spans[panel.id]; });
  }
  function moveItem(order, id, index) {
    var rest = order.filter(function (item) { return item !== id; });
    if (rest.length === order.length) return order.slice();
    var at = Math.max(0, Math.min(rest.length, Math.round(index)));
    rest.splice(at, 0, id);
    return rest;
  }
  function insertionIndex(rects, point, width) {
    if (rects.length === 0) return { index: 0, ref: -1, side: 'before', axis: 'y' };
    var best = -1, bestY = Infinity, bestX = Infinity;
    rects.forEach(function (rect, i) {
      var dy = point.y < rect.top ? rect.top - point.y : point.y > rect.bottom ? point.y - rect.bottom : 0;
      var dx = point.x < rect.left ? rect.left - point.x : point.x > rect.right ? point.x - rect.right : 0;
      if (dy < bestY || (dy === bestY && dx < bestX)) { best = i; bestY = dy; bestX = dx; }
    });
    var ref = rects[best];
    // Wide panels stack vertically, so their top and bottom halves decide; narrow ones share a row.
    var wide = ref.right - ref.left >= width * 0.66;
    var after = wide ? point.y > (ref.top + ref.bottom) / 2 : point.x > (ref.left + ref.right) / 2;
    return { index: best + (after ? 1 : 0), ref: best, side: after ? 'after' : 'before', axis: wide ? 'y' : 'x' };
  }
  function spanFromWidth(width, track, gap, min) {
    var span = Math.round((width + gap) / (track + gap));
    var floor = Math.max(1, Math.min(COLUMNS, min));
    return Math.max(floor, Math.min(COLUMNS, isFinite(span) ? span : COLUMNS));
  }
  function inside(rect, point, margin) {
    return point.x >= rect.left - margin && point.x <= rect.right + margin &&
      point.y >= rect.top - margin && point.y <= rect.bottom + margin;
  }
  return {
    parseLayout: parseLayout, serializeLayout: serializeLayout, isDefault: isDefault, defaultLayout: defaultLayout,
    moveItem: moveItem, insertionIndex: insertionIndex, spanFromWidth: spanFromWidth, clampSpan: clampSpan, inside: inside
  };
})();`;

/** Movable panels in their default order, with default and minimum widths in grid columns. */
export const PANELS = {
  limits: { def: 12, min: 6 },
  locations: { def: 12, min: 6 },
  workspaces: { def: 12, min: 4 },
  kpis: { def: 12, min: 6 },
  trend: { def: 12, min: 6 },
  history: { def: 7, min: 4 },
  share: { def: 5, min: 4 },
  calendar: { def: 12, min: 6 },
} as const satisfies Readonly<Record<string, Omit<PanelSpec, 'id'>>>;
/** A known panel identifier. */
export type PanelId = keyof typeof PANELS;
