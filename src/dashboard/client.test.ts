import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CLIENT_SCRIPT } from './client.ts';
import { renderDashboard } from './render.ts';
import { dashboardInput, ledger, usage } from './test-fixtures.ts';

class Element {
  readonly attrs = new Map<string, string>();
  children: Element[] = [];
  textContent = '';
  hidden = false;
  readonly events = new Map<string, (event: { target: Element }) => void>();
  readonly tag: string;
  readonly namespace: string;
  constructor(tag: string, namespace = '') {
    this.tag = tag;
    this.namespace = namespace;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  closest(selector: string): Element | null {
    return this.hasAttribute(selector.slice(1, -1)) ? this : null;
  }
  get firstElementChild(): Element | undefined {
    return this.children[0];
  }
  appendChild(child: Element): void {
    this.children.push(child);
  }
  replaceChildren(...children: Element[]): void {
    this.children = children;
    this.textContent = '';
  }
  addEventListener(name: string, listener: (event: { target: Element }) => void): void {
    this.events.set(name, listener);
  }
  emit(name = 'click', target: Element = this): void {
    const listener = this.events.get(name);
    if (listener === undefined) throw new Error(`No ${name} listener installed`);
    listener({ target });
  }
  text(): string {
    return this.textContent + this.children.map((child) => child.text()).join(' ');
  }
  count(tag: string): number {
    return Number(this.tag === tag) + this.children.reduce((sum, child) => sum + child.count(tag), 0);
  }
}

function client(html: string, dark = false) {
  const nodes = new Map(
    [
      'tabane-data',
      'matrix',
      'herdr-workspaces',
      'kpis',
      'share',
      'bars',
      'bars-legend',
      'bars-title',
      'theme',
      'bars-tip',
      'cycles',
      'cycles-tip',
      'cal',
      'cal-tip',
    ].map((id) => [id, new Element('div')]),
  );
  const root = new Element('html');
  const theme = /<html[^>]* data-theme="([^"]+)"/.exec(html)?.[1];
  if (theme !== undefined) root.setAttribute('data-theme', theme);
  const data = nodes.get('tabane-data');
  if (data)
    data.textContent = /<script type="application\/json" id="tabane-data">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  const ranges = ['7', '30', '90', '365'].map((value) => {
    const button = new Element('button');
    button.setAttribute('data-range', value);
    button.setAttribute('aria-pressed', String(value === '30'));
    return button;
  });
  const groups = ['env', 'source', 'model'].map((value) => {
    const button = new Element('button');
    button.setAttribute('data-group', value);
    button.setAttribute('aria-pressed', String(value === 'env'));
    return button;
  });
  const filters = ['all', 'claude', 'codex', 'all'].map((value, i) => {
    const button = new Element('button');
    button.setAttribute('data-source-filter', value);
    button.setAttribute('aria-pressed', String(i === 0));
    if (i === 0) button.setAttribute('data-filter-all', '');
    return button;
  });
  const tiles = ['claude', 'claude', 'codex', 'all'].map((source) => {
    const tile = new Element('article');
    tile.setAttribute('data-source', source);
    return tile;
  });
  const selectors = new Map([
    ['[data-range]', ranges],
    ['[data-group]', groups],
    ['[data-source-filter]', filters],
    ['#limits [data-source]', tiles],
  ]);
  const document = {
    documentElement: root,
    getElementById: (id: string) => nodes.get(id),
    querySelectorAll: (selector: string) => selectors.get(selector) ?? [],
    createElement: (tag: string) => new Element(tag),
    createElementNS: (namespace: string, tag: string) => new Element(tag, namespace),
  };
  runInNewContext(CLIENT_SCRIPT, { document, matchMedia: () => ({ matches: dark }) });
  return { nodes, ranges, groups, filters, tiles, root };
}

describe('fixed dashboard client', () => {
  it('updates the workspace card with the selected range using text-only labels', () => {
    const html = renderDashboard(
      dashboardInput({
        generatedAt: '2026-12-15T12:00:00Z',
        months: [
          ledger({
            workspaces: {
              '2026-12-01': { '<older>': { claude: 40 } },
              '2026-12-15': { '<recent>': { codex: 12 } },
            },
          }),
        ],
      }),
    );
    const state = client(html);
    const card = state.nodes.get('herdr-workspaces');
    state.ranges[0]?.emit();
    expect(card?.text()).toContain('<recent>');
    expect(card?.text()).not.toContain('<older>');
    expect(card?.count('recent')).toBe(0);
    state.ranges[1]?.emit();
    expect(card?.text()).toContain('<older>');
  });

  it('draws all ranges and groups using precomputed values and accessible SVG nodes', () => {
    const state = client(
      renderDashboard(dashboardInput({ months: [ledger({ days: { '2026-12-03': { claude: { model: usage } } } })] })),
    );
    expect(state.nodes.get('bars')?.children).toEqual([]);
    for (const [i, count] of [7, 30, 90, 52].entries()) {
      state.ranges[i]?.emit();
      expect(state.nodes.get('bars')?.children[0]?.namespace).toBe('http://www.w3.org/2000/svg');
      expect(state.nodes.get('bars')?.count('g')).toBe(count);
      expect(state.ranges[i]?.getAttribute('aria-pressed')).toBe('true');
      for (const button of state.groups) {
        button.emit();
        expect(button.getAttribute('aria-pressed')).toBe('true');
      }
    }
    expect(state.nodes.get('bars-title')?.textContent).toBe('Weekly tokens');
    expect(state.nodes.get('matrix')?.text()).toContain('laptop');
    expect(state.nodes.get('kpis')?.text()).toContain('$1.50');
    expect(state.nodes.get('share')?.text()).toContain('model');
  });
  it.each([false, true])('honours system theme then toggles manually (dark: %s)', (dark) => {
    const state = client(renderDashboard(dashboardInput()), dark);
    expect(state.root.getAttribute('data-theme')).toBeNull();
    state.nodes.get('theme')?.emit();
    expect(state.root.getAttribute('data-theme')).toBe(dark ? 'light' : 'dark');
    state.nodes.get('theme')?.emit();
    expect(state.root.getAttribute('data-theme')).toBe(dark ? 'dark' : 'light');
  });
  it('treats hostile data as plain text for every selection', () => {
    const attack = '</script><img src=x onerror=alert(1)>';
    const state = client(
      renderDashboard(
        dashboardInput({
          lang: 'ja',
          months: [ledger({ env: attack, days: { '2026-12-03': { [attack]: { [attack]: usage } } } })],
        }),
      ),
    );
    state.ranges[0]?.emit();
    for (const button of state.groups) button.emit();
    expect(state.nodes.get('share')?.text()).toContain(attack);
    expect(state.nodes.get('matrix')?.text()).toContain(attack);
    for (const node of state.nodes.values()) expect(node.count('img')).toBe(0);
    expect(state.nodes.get('bars-title')?.textContent).toBe('日別のトークン');
  });
  it.each(['dark', 'light'] as const)(
    'toggles from an explicit %s setting regardless of the system theme',
    (defaultTheme) => {
      const state = client(renderDashboard(dashboardInput({ defaultTheme })), defaultTheme === 'light');
      expect(state.root.getAttribute('data-theme')).toBe(defaultTheme);
      state.nodes.get('theme')?.emit();
      expect(state.root.getAttribute('data-theme')).toBe(defaultTheme === 'dark' ? 'light' : 'dark');
    },
  );
  it('filters all the quota and budget cards and can restore them', () => {
    const { filters, tiles } = client(renderDashboard(dashboardInput()));
    expect(tiles.map(({ hidden }) => hidden)).toEqual([false, false, false, false]);
    filters[1]?.emit();
    expect(tiles.map(({ hidden }) => hidden)).toEqual([false, false, true, true]);
    expect(filters.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false']);
    filters[3]?.emit();
    expect(tiles.map(({ hidden }) => hidden)).toEqual([true, true, true, false]);
    filters[0]?.emit();
    expect(tiles.every(({ hidden }) => !hidden)).toBe(true);
  });
  it.each(['mouseover', 'focusin', 'click'])('reads native chart details as text on %s', (event) => {
    const { nodes } = client(renderDashboard(dashboardInput()));
    const detail = '<b>Untrusted chart label</b>';
    for (const id of ['bars', 'cycles', 'cal']) {
      const item = new Element('g');
      item.setAttribute('data-tip', '');
      const title = new Element('title');
      title.textContent = detail;
      item.appendChild(title);
      nodes.get(id)?.emit(event, item);
      expect(nodes.get(`${id}-tip`)?.textContent).toBe(detail);
      expect(nodes.get(`${id}-tip`)?.children).toEqual([]);
    }
  });
});
