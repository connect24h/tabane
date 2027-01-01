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

it('accepts an optional display name without changing the environment ID', () => {
  expect(configSchema.parse(base)).toMatchObject({ env: 'test-env' });
  expect(configSchema.parse({ ...base, displayName: '  My Laptop  ' })).toMatchObject({
    env: 'test-env',
    displayName: 'My Laptop',
  });
  for (const displayName of [' ', 'x'.repeat(49), 'a\u0000b', 'a\u001fb', 'a\u007fb', 'a\u0085b']) {
    expect(configSchema.safeParse({ ...base, displayName }).success, displayName).toBe(false);
  }
  expect(configSchema.safeParse({ ...base, displayName: 'x'.repeat(48) }).success).toBe(true);
});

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

it.each([
  ['claude', 'dir', 'set dir and snapshot on each account profile when using accounts'],
  ['claude', 'snapshot', 'set dir and snapshot on each account profile when using accounts'],
  ['codex', 'dir', 'set dir on each account profile when using accounts'],
  ['agy', 'dir', 'set dir and snapshot on each account profile when using accounts'],
  ['agy', 'snapshot', 'set dir and snapshot on each account profile when using accounts'],
])('rejects a parent %s %s with named accounts', (source, field, message) => {
  const path = '~/profile-input';
  const accounts = [{ name: 'alpha' }];
  const parse = (entry: unknown) => configSchema.safeParse({ ...base, sources: { [source]: entry } });
  const rejected = parse({ accounts, [field]: path });
  expect(rejected.success).toBe(false);
  expect(JSON.stringify(rejected.error?.issues)).toContain(message);
  expect(parse({ [field]: path }).success).toBe(true);
  expect(parse({ accounts: [{ name: 'alpha', [field]: path }] }).success).toBe(true);
});

it.each([
  ['claude', ['account', 'dir', 'snapshot']],
  ['codex', ['account', 'dir']],
  ['agy', ['account', 'dir', 'snapshot']],
])('publishes the fields that %s accounts exclude in the JSON Schema', async (source, fields) => {
  const exclusion = z.object({ not: z.object({ anyOf: z.array(z.object({ required: z.array(z.string()) })) }) });
  const sourceSchema = z.object({ anyOf: z.tuple([z.unknown(), exclusion]) });
  const text = await readFile(new URL('../../schemas/config.schema.json', import.meta.url), 'utf8');
  const document = z
    .object({
      properties: z.object({ sources: z.object({ properties: z.record(z.string(), z.unknown()) }) }),
    })
    .parse(JSON.parse(text));
  const published = sourceSchema.parse(document.properties.sources.properties[source]);
  expect(published.anyOf[1].not.anyOf).toEqual(fields.map((field) => ({ required: [field, 'accounts'] })));
});
