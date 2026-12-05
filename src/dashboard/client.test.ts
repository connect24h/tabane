import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CLIENT_SCRIPT } from './client.ts';
import { renderDashboard } from './render.ts';
import { dashboardInput, ledger, usage } from './test-fixtures.ts';

class Element {
  readonly attrs = new Map<string, string>();
  children: Element[] = [];
  textContent = '';
  listener: () => void = () => {
    throw new Error('No listener installed');
  };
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
  appendChild(child: Element): void {
    this.children.push(child);
  }
  replaceChildren(...children: Element[]): void {
    this.children = children;
    this.textContent = '';
  }
  addEventListener(_name: string, listener: () => void): void {
    this.listener = listener;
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
    ['tabane-data', 'matrix', 'kpis', 'share', 'bars', 'bars-legend', 'bars-title', 'theme'].map((id) => [
      id,
      new Element('div'),
    ]),
  );
  const root = new Element('html');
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
  const document = {
    documentElement: root,
    getElementById: (id: string) => nodes.get(id),
    querySelectorAll: (selector: string) => (selector === '[data-range]' ? ranges : groups),
    createElement: (tag: string) => new Element(tag),
    createElementNS: (namespace: string, tag: string) => new Element(tag, namespace),
  };
  runInNewContext(CLIENT_SCRIPT, { document, matchMedia: () => ({ matches: dark }) });
  return { nodes, ranges, groups, root };
}

describe('fixed dashboard client', () => {
  it('draws all ranges and groups using precomputed values and accessible SVG nodes', () => {
    const state = client(
      renderDashboard(dashboardInput({ months: [ledger({ days: { '2026-12-03': { claude: { model: usage } } } })] })),
    );
    expect(state.nodes.get('bars')?.children[0]?.namespace).toBe('http://www.w3.org/2000/svg');
    for (const [i, count] of [7, 30, 90, 52].entries()) {
      state.ranges[i]?.listener();
      expect(state.nodes.get('bars')?.count('g')).toBe(count);
      expect(state.ranges[i]?.getAttribute('aria-pressed')).toBe('true');
      for (const button of state.groups) {
        button.listener();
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
    state.nodes.get('theme')?.listener();
    expect(state.root.getAttribute('data-theme')).toBe(dark ? 'light' : 'dark');
    state.nodes.get('theme')?.listener();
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
    for (const button of state.groups) button.listener();
    expect(state.nodes.get('share')?.text()).toContain(attack);
    expect(state.nodes.get('matrix')?.text()).toContain(attack);
    for (const node of state.nodes.values()) expect(node.count('img')).toBe(0);
    expect(state.nodes.get('bars-title')?.textContent).toBe('日別のトークン');
  });
});
