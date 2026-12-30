import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TabaneError } from '../core/errors.ts';
import { loadConfig, parseConfig } from './load.ts';
import { generateKeyPair } from '../crypto/age.ts';

const deps = { platform: 'linux', homeDir: '/home/user', localTimeZone: 'Europe/Berlin' };

// A generated synthetic recipient with a valid checksum.
const RECIPIENT = (await generateKeyPair()).recipient;

const minimal = {
  env: 'laptop',
  storage: { type: 'folder', path: '~/Sync/tabane' },
  encryption: { recipients: [RECIPIENT], identityFile: '~/.config/tabane/key.txt' },
};

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof TabaneError ? error.code : 'not a TabaneError';
  }
  return undefined;
}

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof Error ? error.message : '';
  }
  return '';
}

describe('parseConfig', () => {
  it('accepts dashboard languages and refuses unsupported language codes', () => {
    expect(parseConfig({ ...minimal, dashboard: { lang: 'ja' } }, deps).dashboard.lang).toBe('ja');
    expect(() => parseConfig({ ...minimal, dashboard: { lang: 'fr' } }, deps)).toThrow();
  });
  it.each(['https', 'http'])('loads an ordinary %s dashboard link', (protocol) => {
    const links = [
      { label: 'Dashboard', href: `${protocol}://example.com/dashboard` },
      { label: 'Summary', href: `${protocol}://example.com/dashboard?view=summary` },
      { label: 'Grafana', href: `${protocol}://grafana.example.com/d/abc123/usage?orgId=1&from=now-7d` },
    ];
    expect(parseConfig({ ...minimal, dashboard: { links } }, deps).dashboard.links).toEqual(links);
  });

  it.each([
    'https://synthetic:example@example.invalid/dashboard',
    'https://example.invalid/dashboard?token=',
    'https://example.invalid/dashboard?X-%41uth-Mode=example',
    'https://example.invalid/dashboard?apiKey=',
    'https://example.invalid/dashboard?appSecret=',
    'https://example.invalid/dashboard?Signature=',
    'https://example.invalid/dashboard?passwordHint=',
    'https://HOOKS.SLACK.COM/services/demo/workspace/example',
    'https://DISCORD.COM/api/webhooks/1234/example',
    'https://DISCORDAPP.COM/api/webhooks/1234/example',
    'https://HOOKS.SLACK.COM./%73ervices/demo/workspace/example',
    'https://example.invalid/dashboard#mockTokenHint=example',
    'https://example.invalid/dashboard#mockTokenHint%3Dexample',
    'https://example.invalid/dashboard?a=1;mockTokenHint=x',
    'https://example.invalid/dashboard;mockSessionId=x',
    'https://example.invalid/dashboard%3BmockSessionId=x',
    'https://example.invalid/dashboard?displayPwDHint=example',
    'https://example.invalid/dashboard?mockPasswdHint=example',
    'https://example.invalid/dashboard?launchCode=example',
    'https://example.invalid/dashboard?mockCredentialLabel=example',
    'https://example.invalid/dashboard?exampleJwt=example',
    'https://example.invalid/dashboard?mockSessionHint=example',
    'https://example.invalid/dashboard?mockSIDHint=example',
    'https://example.invalid/dashboard?mockBearerHint=example',
    'https://example.invalid/d/abc123ABC456_-789def012XYZ/usage',
    'https://example.invalid/d/abc123ABC456_-789def012XYZ/../usage',
    `sk-or-v1-${'0'.repeat(32)}`,
  ])('rejects credentials in a dashboard link without echoing the value (%#)', (href) => {
    const message = messageOf(() =>
      parseConfig({ ...minimal, dashboard: { links: [{ label: 'Dashboard', href }] } }, deps),
    );
    expect(message).toContain('dashboard.links[0].href: looks like a secret');
    expect(message).not.toContain(href);
  });

  it('accepts dashboard collection thresholds from 1 hour through 90 days', () => {
    for (const hours of [1, 26.5, 24 * 90]) {
      expect(
        parseConfig({ ...minimal, dashboard: { staleCollectHours: hours } }, deps).dashboard.staleCollectHours,
      ).toBe(hours);
    }
    for (const hours of [0.99, 24 * 90 + 1, '26']) {
      expect(codeOf(() => parseConfig({ ...minimal, dashboard: { staleCollectHours: hours } }, deps))).toBe(
        'CONFIG_INVALID',
      );
    }
  });
  it('accepts collection heartbeat intervals from 0 hours through 90 days', () => {
    for (const hours of [0, 0.5, 24 * 90]) {
      expect(parseConfig({ ...minimal, collect: { heartbeatHours: hours } }, deps).collect.heartbeatHours).toBe(hours);
    }
    for (const hours of [-0.01, 24 * 90 + 1, '12']) {
      expect(codeOf(() => parseConfig({ ...minimal, collect: { heartbeatHours: hours } }, deps))).toBe(
        'CONFIG_INVALID',
      );
    }
  });
  it('fills defaults and expands paths', () => {
    const config = parseConfig(minimal, deps);
    expect(config.timeZone).toBe('Europe/Berlin');
    expect(config.storage).toEqual({ type: 'folder', path: '/home/user/Sync/tabane' });
    expect(config.encryption).toEqual({
      enabled: true,
      allowPlaintextMigration: false,
      recipients: [RECIPIENT],
      identityFile: '/home/user/.config/tabane/key.txt',
    });
    expect(config.sources.claude).toEqual({ enabled: true });
    expect(config.sources.grok).toEqual({ enabled: true });
    expect(config.sources.openrouter).toEqual({ enabled: false, mode: 'credits', activityDay: 'utc-noon' });
    expect(config.customSources).toEqual([]);
    expect(config.plugins).toEqual([]);
    expect(config.goals).toEqual({ cautionPercent: 70, warnPercent: 90, monthlyBudgetUsd: {} });
    expect(config.notify).toEqual({ desktop: false });
    expect(config.collect).toEqual({ heartbeatHours: 12 });
    expect(config.dashboard).toEqual({ lang: 'en', defaultTheme: 'system', links: [], staleCollectHours: 26 });
  });

  it.each([90, 95])('rejects cautionPercent %i at or above warnPercent', (cautionPercent) => {
    expect(() => parseConfig({ ...minimal, goals: { cautionPercent } }, deps)).toThrow(
      'goals.cautionPercent: must be lower than goals.warnPercent',
    );
  });

  it.each([60, 70])('accepts legacy warnPercent %i without a caution level', (warnPercent) => {
    const { goals } = parseConfig({ ...minimal, goals: { warnPercent } }, deps);
    expect(goals).toEqual({ cautionPercent: null, warnPercent, monthlyBudgetUsd: {} });
  });

  it('accepts one Slack credential reference with a channel ID or name', () => {
    const withSlack = (slack: unknown) => parseConfig({ ...minimal, notify: { slack } }, deps).notify.slack;
    expect(withSlack({ botTokenFile: '~/slack-token', channel: 'C0123ABCD' })).toEqual({
      botTokenFile: '/home/user/slack-token',
      channel: 'C0123ABCD',
    });
    expect(withSlack({ botTokenEnv: 'SLACK_BOT_TOKEN', channel: '#limit-alerts' })).toEqual({
      botTokenEnv: 'SLACK_BOT_TOKEN',
      channel: '#limit-alerts',
    });
  });

  it.each([
    { channel: '#alerts' },
    { channel: '#alerts', botTokenEnv: 'BOT_TOKEN', botTokenFile: '~/token' },
    { channel: '#has space', botTokenEnv: 'BOT_TOKEN' },
    { channel: '#' + 'a'.repeat(80), botTokenEnv: 'BOT_TOKEN' },
    { channel: '#alerts', botTokenEnv: 'has space' },
    { channel: '#alerts', botTokenEnv: 'BOT_TOKEN', extra: true },
  ])('rejects invalid Slack config %j', (slack) => {
    expect(() => parseConfig({ ...minimal, notify: { slack } }, deps)).toThrow('notify.slack');
  });

  it('falls back to UTC when the injected local zone is invalid', () => {
    expect(parseConfig(minimal, { ...deps, localTimeZone: 'Not/AZone' }).timeZone).toBe('UTC');
  });

  it('accepts every documented field', () => {
    const config = parseConfig(
      {
        $schema: './config.schema.json',
        ...minimal,
        timeZone: 'Asia/Tokyo',
        storage: { type: 'git', path: '/srv/ledger', branch: 'main' },
        sources: {
          claude: { dir: '~/.claude/projects', snapshot: '~/.claude/limits.json' },
          codex: false,
          agy: { enabled: false },
          grok: true,
          openrouter: {
            mode: 'activity',
            activityDay: 'reported',
            keyEnv: 'MY_OR_KEY',
            keyFile: '~/.config/tabane/openrouter-key',
          },
        },
        customSources: ['~/defs/tool.json'],
        plugins: ['/opt/plugins/thing.mjs'],
        goals: { warnPercent: 80, monthlyBudgetUsd: { openrouter: 25 } },
        notify: { desktop: true, webhookUrlFile: '~/.config/tabane/webhook' },
        dashboard: { identityFile: '~/.config/tabane/dashboard.txt' },
      },
      deps,
    );
    expect(config.storage).toEqual({ type: 'git', path: '/srv/ledger', branch: 'main' });
    expect(config.sources.claude).toEqual({
      enabled: true,
      dir: '/home/user/.claude/projects',
      snapshot: '/home/user/.claude/limits.json',
    });
    expect(config.sources.codex).toEqual({ enabled: false });
    expect(config.sources.agy).toEqual({ enabled: false });
    expect(config.sources.openrouter).toEqual({
      enabled: true,
      mode: 'activity',
      activityDay: 'reported',
      keyEnv: 'MY_OR_KEY',
      keyFile: '/home/user/.config/tabane/openrouter-key',
    });
    expect(config.goals.monthlyBudgetUsd).toEqual({ openrouter: 25 });
    expect(config.notify.webhookUrlFile).toBe('/home/user/.config/tabane/webhook');
  });

  it('accepts an rclone storage with a named remote', () => {
    const config = parseConfig(
      { ...minimal, storage: { type: 'rclone', path: '/tmp/stage', remote: 'nas:tabane' } },
      deps,
    );
    expect(config.storage).toEqual({ type: 'rclone', path: '/tmp/stage', remote: 'nas:tabane' });
  });

  it('allows disabling encryption explicitly', () => {
    expect(parseConfig({ ...minimal, encryption: { enabled: false } }, deps).encryption).toEqual({ enabled: false });
  });

  it('requires recipients and identityFile while encryption is enabled', () => {
    const message = messageOf(() => parseConfig({ ...minimal, encryption: {} }, deps));
    expect(message).toContain('encryption.recipients: is required');
    expect(message).toContain('encryption.identityFile: is required');
  });

  it.each([
    ['a relative path', { storage: { type: 'folder', path: 'relative/dir' } }, 'storage.path'],
    ['an unknown storage type', { storage: { type: 's3', path: '/x' } }, 'storage.type'],
    ['an invalid env', { env: 'My Laptop' }, 'env'],
    ['an invalid zone', { timeZone: 'Mars/Olympus' }, 'timeZone'],
    ['a non-age recipient', { encryption: { recipients: ['nope'], identityFile: '/k' } }, 'encryption.recipients[0]'],
    [
      'an option-like git branch',
      { storage: { type: 'git', path: '/x', branch: '--upload-pack=x' } },
      'storage.branch',
    ],
    [
      'an rclone connection string',
      { storage: { type: 'rclone', path: '/x', remote: ':sftp,host=h:' } },
      'storage.remote',
    ],
    ['an unknown top-level key', { colour: 'blue' }, 'unknown key "colour"'],
    ['a bad warnPercent', { goals: { warnPercent: 0 } }, 'goals.warnPercent'],
    ['a bad cautionPercent', { goals: { cautionPercent: 0 } }, 'goals.cautionPercent'],
    ['a bad budget key', { goals: { monthlyBudgetUsd: { 'Bad Id': 3 } } }, 'goals.monthlyBudgetUsd'],
    ['a bad source object', { sources: { codex: { enabled: 'yes' } } }, 'sources.codex.enabled'],
    ['a bad env var name', { sources: { openrouter: { keyEnv: 'has space' } } }, 'sources.openrouter.keyEnv'],
  ])('rejects %s with the issue path', (_name, patch, expected) => {
    const run = (): unknown => parseConfig({ ...minimal, ...patch }, deps);
    expect(codeOf(run)).toBe('CONFIG_INVALID');
    expect(messageOf(run)).toContain(expected);
  });

  it('never echoes values in error messages', () => {
    const message = messageOf(() =>
      parseConfig({ ...minimal, env: 'SECRETVALUE-123', storage: { type: 'folder', path: 'secretvalue/x' } }, deps),
    );
    expect(message).toContain('env');
    expect(message.toLowerCase()).not.toContain('secretvalue');
  });

  it('hides unrecognized keys that do not look like identifiers', () => {
    const message = messageOf(() => parseConfig({ ...minimal, 'weird key!': 1 }, deps));
    expect(message).toContain('<key>');
    expect(message).not.toContain('weird');
  });

  it.each([
    ['an age identity', { dashboard: { identityFile: `AGE-SECRET-KEY-1${'Q'.repeat(58)}` } }, 'dashboard.identityFile'],
    [
      'an API key',
      { sources: { openrouter: { keyFile: `sk-or-v1-${'0'.repeat(32)}` } } },
      'sources.openrouter.keyFile',
    ],
    [
      'a webhook URL',
      { notify: { webhookUrlFile: 'https://hooks.example.invalid/T000/B000/XXXX' } },
      'notify.webhookUrlFile',
    ],
    [
      'a GitHub fine-grained personal access token',
      { storage: { type: 'git', path: '~/Sync/tabane', branch: `github_pat_${'A0_'.repeat(10)}` } },
      'storage.branch',
    ],
    [
      'a Slack bot token',
      { notify: { slack: { channel: '#alerts', botTokenFile: `~/xoxb-${'0'.repeat(24)}` } } },
      'notify.slack.botTokenFile',
    ],
    [
      'a Slack user token',
      { notify: { slack: { channel: '#alerts', botTokenFile: `~/xoxp-${'0-'.repeat(8)}0` } } },
      'notify.slack.botTokenFile',
    ],
  ])('refuses %s pasted into the config without echoing it', (_name, patch, path) => {
    const message = messageOf(() => parseConfig({ ...minimal, ...patch }, deps));
    expect(message).toContain(`${path}: looks like a secret`);
    expect(message).not.toContain('AGE-SECRET-KEY');
    expect(message).not.toContain('sk-or');
    expect(message).not.toContain('example.invalid');
    expect(message).not.toContain('github_pat_');
    expect(message).not.toContain('xoxb-');
    expect(message).not.toContain('xoxp-');
  });
});

describe('loadConfig', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tabane-config-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads a config file, tolerating a byte order mark', async () => {
    const path = join(dir, 'config.json');
    await writeFile(path, String.fromCharCode(0xfeff) + JSON.stringify(minimal));
    const config = await loadConfig(path, deps);
    expect(config.env).toBe('laptop');
  });

  it('throws CONFIG_MISSING for a missing file', async () => {
    await expect(loadConfig(join(dir, 'nope.json'), deps)).rejects.toMatchObject({ code: 'CONFIG_MISSING' });
  });

  it('throws CONFIG_INVALID for broken JSON without quoting it', async () => {
    const path = join(dir, 'config.json');
    await writeFile(path, '{"env": "laptop", "secret": hunter2}');
    const error: unknown = await loadConfig(path, deps).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'CONFIG_INVALID' });
    expect(error instanceof Error ? error.message : '').not.toContain('hunter2');
  });

  it('throws CONFIG_INVALID for a directory', async () => {
    await expect(loadConfig(dir, deps)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  });
});
