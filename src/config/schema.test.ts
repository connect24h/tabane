import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { createConfigSchema } from './schema.ts';

it('documents the generated schema check in pnpm check', async () => {
  const [manifest, contributing] = await Promise.all([
    readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    readFile(new URL('../../CONTRIBUTING.md', import.meta.url), 'utf8'),
  ]);
  const { scripts } = z.object({ scripts: z.object({ check: z.string() }) }).parse(JSON.parse(manifest));
  expect(scripts.check).toContain('node --experimental-strip-types scripts/generate-schemas.ts --check');
  const command = contributing.split('\n').find((line) => line.startsWith('pnpm check '));
  expect(command).toContain('schema check');
});

const base = {
  env: 'test-env',
  storage: { type: 'folder', path: '~/ledger' },
  encryption: { enabled: false },
};
const configSchema = createConfigSchema({ platform: 'linux', homeDir: '/synthetic', localTimeZone: 'UTC' });

it('defaults the dashboard theme and accepts explicit themes and safe dashboard links', () => {
  expect(configSchema.parse(base).dashboard).toMatchObject({ defaultTheme: 'system', links: [] });
  const links = ['/overview', './report', '../reports', 'https://example.invalid/report#section'].map((href) => ({
    label: 'Reports',
    href,
  }));
  for (const defaultTheme of ['system', 'dark', 'light']) {
    expect(configSchema.parse({ ...base, dashboard: { defaultTheme, links } }).dashboard).toMatchObject({
      defaultTheme,
      links,
    });
  }
  expect(configSchema.safeParse({ ...base, dashboard: { defaultTheme: 'auto' } }).success).toBe(false);
});

it('rejects unsafe dashboard navigation and bounds link labels and counts', () => {
  const accepts = (links: unknown) => configSchema.safeParse({ ...base, dashboard: { links } }).success;
  for (const href of [
    'javascript:alert(1)',
    'data:text/plain,a',
    '//example.invalid',
    '/\\example.invalid',
    '/with space',
    '/with\u007fcontrol',
    '/with\u0085control',
    'https://',
    'https://user@example.invalid',
    'https://example.invalid/?signature=',
    '/overview?mockBearerHint=example',
    './report#mode=demo',
    'report',
    '/' + 'a'.repeat(256),
  ]) {
    expect(accepts([{ label: 'Reports', href }]), href).toBe(false);
  }
  for (const label of ['', 'a'.repeat(41)]) expect(accepts([{ label, href: '/' }])).toBe(false);
  expect(accepts([{ label: 'Reports', href: '/', target: '_blank' }])).toBe(false);
  expect(accepts(Array.from({ length: 6 }, () => ({ label: 'Reports', href: '/' })))).toBe(true);
  expect(accepts(Array.from({ length: 7 }, () => ({ label: 'Reports', href: '/' })))).toBe(false);
});

it('normalizes account profiles and preserves legacy boolean and source options', () => {
  expect(configSchema.parse({ ...base, sources: { claude: false, codex: true } }).sources).toMatchObject({
    claude: { enabled: false },
    codex: { enabled: true },
  });
  expect(
    configSchema.parse({
      ...base,
      sources: {
        claude: { dir: '~/projects', snapshot: '~/snapshot.json', account: 'alpha' },
        codex: { accounts: [{ name: 'beta', dir: '~/sessions' }, { name: 'gamma' }] },
        agy: { dir: '~/agy', snapshot: '~/agy-status.json', account: 'delta' },
      },
    }).sources,
  ).toMatchObject({
    claude: { enabled: true, account: 'alpha', dir: '/synthetic/projects', snapshot: '/synthetic/snapshot.json' },
    codex: { enabled: true, accounts: [{ name: 'beta', dir: '/synthetic/sessions' }, { name: 'gamma' }] },
    agy: { enabled: true, account: 'delta', dir: '/synthetic/agy', snapshot: '/synthetic/agy-status.json' },
  });
  expect(
    configSchema.parse({
      ...base,
      sources: {
        claude: { accounts: [{ name: 'alpha', snapshot: '~/snapshot.json' }] },
        codex: { enabled: false, account: 'beta', dir: '~/sessions' },
        agy: { accounts: [{ name: 'delta', dir: '~/agy-a', snapshot: '~/agy-a.json' }, { name: 'epsilon' }] },
      },
    }).sources,
  ).toMatchObject({
    claude: { accounts: [{ name: 'alpha', snapshot: '/synthetic/snapshot.json' }] },
    codex: { enabled: false, account: 'beta', dir: '/synthetic/sessions' },
    agy: {
      accounts: [{ name: 'delta', dir: '/synthetic/agy-a', snapshot: '/synthetic/agy-a.json' }, { name: 'epsilon' }],
    },
  });
});

it.each(['claude', 'codex', 'agy'])('rejects invalid, duplicate, conflicting or out-of-range %s accounts', (source) => {
  const accounts = Array.from({ length: 21 }, (_, i) => ({ name: `profile-${i}` }));
  const parse = (entry: unknown) => configSchema.safeParse({ ...base, sources: { [source]: entry } }).success;
  expect(parse({ accounts: accounts.slice(0, 20) })).toBe(true);
  for (const entry of [
    { accounts },
    { accounts: [] },
    { accounts: [{ name: 'alpha' }, { name: 'alpha' }] },
    { account: 'alpha', accounts: [{ name: 'beta' }] },
    { account: 'invalid@label' },
    { accounts: [{ name: 'constructor' }] },
    { accounts: [{ name: 'alpha', unknown: true }] },
    { accounts: [{ name: 'alpha', dir: 'relative' }] },
  ])
    expect(parse(entry)).toBe(false);
  expect(parse({ accounts: [{ name: 'alpha', snapshot: '~/snapshot.json' }] })).toBe(source !== 'codex');
});

it.each(['dir', 'snapshot'])('rejects a parent Antigravity %s with named accounts', (field) => {
  const path = '~/profile-input';
  const accounts = [{ name: 'alpha' }];
  const parse = (agy: unknown) => configSchema.safeParse({ ...base, sources: { agy } }).success;
  expect(parse({ accounts, [field]: path })).toBe(false);
  expect(parse({ accounts: [{ name: 'alpha', [field]: path }] })).toBe(true);
});
