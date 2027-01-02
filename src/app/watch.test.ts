import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { parseConfig } from '../config/load.ts';
import { accountWindows } from '../core/goals/accounts.ts';
import { evaluateBudget } from '../core/goals/budgets.ts';
import type { Fetch } from '../core/http.ts';
import { dashboardInput, ledger } from '../dashboard/test-fixtures.ts';
import type { AppContext } from './context.ts';
import { loadDashboardInput } from './dashboard-data.ts';
import { notifyHerdr, watchOnce } from './watch.ts';

vi.mock('./dashboard-data.ts');
vi.mock('node:timers/promises', { spy: true });

const NOW = '2026-12-05T07:00:00Z';
const savedState = z.object({ notified: z.array(z.string()), resetTimes: z.record(z.string(), z.number()) });

interface Reading {
  readonly source?: string;
  readonly env: string;
  readonly resetsAt: string | null;
  readonly observedAt?: string;
  readonly name?: string;
  readonly usedPercent?: number;
  readonly account?: string;
}

async function watchFixture(
  options: {
    desktop?: boolean;
    webhook?: boolean;
    notify?: Record<string, unknown>;
    problems?: readonly string[];
    budgetUsd?: number;
    lang?: 'en' | 'ja';
    timeZone?: string;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'tabane-watch-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const statePath = join(root, 'watch-state.json');
  const webhookUrlFile = join(root, 'webhook');
  if (options.webhook) await writeFile(webhookUrlFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
  const config = parseConfig(
    {
      env: 'machine-a',
      timeZone: options.timeZone ?? 'UTC',
      dashboard: { lang: options.lang ?? 'en' },
      storage: { type: 'folder', path: root },
      encryption: { enabled: false },
      notify: {
        desktop: options.desktop ?? false,
        ...(options.webhook ? { webhookUrlFile } : {}),
        slack: { channel: '#alerts', botTokenEnv: 'BOT_TOKEN' },
        ...options.notify,
      },
    },
    { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
  );
  const fetch = vi.fn<Fetch>().mockImplementation(() => Promise.resolve(Response.json({ ok: true })));
  const run = vi.fn<AppContext['run']>().mockResolvedValue({ stdout: '' });
  const ctx: AppContext = {
    environment: {
      platform: process.platform,
      homeDir: root,
      variables: { TABANE_STATE_DIR: root, BOT_TOKEN: 'synthetic-token' },
    },
    localTimeZone: 'UTC',
    now: () => new Date(NOW),
    run,
    fetch,
  };
  return {
    root,
    fetch,
    run,
    writeState: (state: unknown, padding = '') =>
      writeFile(statePath, JSON.stringify(state) + padding, { mode: 0o600 }),
    readState: () => readFile(statePath, 'utf8'),
    payload(index: number): unknown {
      const body = fetch.mock.calls[index]?.[1].body;
      return typeof body === 'string' ? JSON.parse(body) : undefined;
    },
    checkBudget(spentUsd: number, now = NOW, ledgerMode = true) {
      const at = new Date(now);
      const { timeZone, goals } = config;
      const budgets = [
        evaluateBudget('openrouter', spentUsd, options.budgetUsd ?? 30, at, timeZone, goals.warnPercent),
      ];
      vi.mocked(loadDashboardInput).mockResolvedValue(dashboardInput({ budgets, problems: options.problems ?? [] }));
      return watchOnce(config, { ...ctx, now: () => at }, { ledger: ledgerMode });
    },
    check(readings: readonly Reading[], now = NOW, collection: ReturnType<typeof dashboardInput>['collection'] = []) {
      const months = readings.map(
        ({ source = 'claude', env, resetsAt, observedAt = now, name = '5h', usedPercent = 93, account }) =>
          ledger({
            env,
            limits: {
              '2026-12-05': {
                [source]: [{ name, usedPercent, resetsAt, observedAt, ...(account === undefined ? {} : { account }) }],
              },
            },
          }),
      );
      const windows = accountWindows(months, new Date(now), config.goals.warnPercent);
      vi.mocked(loadDashboardInput).mockResolvedValue(
        dashboardInput({ windows, collection, problems: options.problems ?? [] }),
      );
      return watchOnce(config, { ...ctx, now: () => new Date(now) }, { ledger: true });
    },
  };
}

function deferred() {
  let signal: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { promise, resolve: () => signal?.() };
}

it.each([true, false])('serializes overlapping checks when the first Slack response has ok=%s', async (ok) => {
  const watch = await watchFixture({ webhook: true });
  const reading = { env: 'machine-a', resetsAt: '2026-12-05T10:00:00Z' };
  const sending = deferred();
  const overlapping = deferred();
  const finishDelivery = deferred();
  onTestFinished(() => {
    vi.mocked(sleep).mockReset();
  });
  watch.fetch
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockImplementationOnce(async () => {
      sending.resolve();
      await finishDelivery.promise;
      return Response.json(ok ? { ok } : { ok, error: 'ratelimited' });
    })
    .mockImplementation(() => {
      overlapping.resolve();
      return Promise.resolve(Response.json({ ok: true }));
    });

  const first = watch.check([reading]);
  await sending.promise;
  // Let the second check reach either lock contention or a duplicate send before the first saves.
  vi.mocked(sleep).mockImplementationOnce(async () => {
    overlapping.resolve();
    await first;
  });
  const second = watch.check([reading]);
  await overlapping.promise;
  finishDelivery.resolve();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  expect(firstResult.sent).toHaveLength(1);
  expect(firstResult.errors).toEqual(ok ? [] : ['slack: ratelimited']);
  expect(secondResult.sent).toHaveLength(ok ? 0 : 1);
  expect(secondResult.errors).toEqual([]);
  expect((await watch.check([reading])).sent).toEqual([]);
  const deliveries = watch.fetch.mock.calls.map(([url]) => new URL(url).hostname);
  expect(deliveries).toEqual(['hooks.example.invalid', 'slack.com', ...(ok ? [] : ['slack.com'])]);
});

const agmsg = { team: 'team-a', from: 'tabane', to: 'worker_1' };

it('alerts on the agy third-party quota independently of Gemini', async () => {
  const watch = await watchFixture({ notify: { agmsg } });
  const reading = { source: 'agy', env: 'machine-a', resetsAt: '2026-12-05T10:00:00Z' };
  const result = await watch.check([
    { ...reading, usedPercent: 10 },
    { ...reading, name: '3p-5h', usedPercent: 98 },
  ]);
  expect(result.sent).toEqual([expect.stringContaining('agy 3p-5h window 98%')]);
});

it('sends the quota alert to agmsg in argument order and deduplicates it on disk', async () => {
  const watch = await watchFixture({ notify: { agmsg } });
  const reading = { env: 'machine-a', resetsAt: '2026-12-05T10:00:00Z' };
  const message = 'tabane: claude 5h window 93% (critical, resets 2026-12-05 10:00, in 3 h)';
  expect((await watch.check([reading])).sent).toEqual([message]);
  expect(watch.run).toHaveBeenCalledWith(
    'bash',
    [join(watch.root, '.agents', 'skills', 'agmsg', 'scripts', 'send.sh'), 'team-a', 'tabane', 'worker_1', message],
    { timeoutMs: 20_000 },
  );
  expect((await watch.check([reading])).sent).toEqual([]);
  expect(watch.run).toHaveBeenCalledTimes(1);
});

it.each([{ team: '-team' }, { from: 'two words' }, { to: 'x'.repeat(65) }, { sendScript: 'relative-script' }])(
  'rejects invalid agmsg settings %j',
  async (invalid) => {
    await expect(watchFixture({ notify: { agmsg: { ...agmsg, ...invalid } } })).rejects.toThrow(/notify\.agmsg\./);
  },
);

it('returns a fixed agmsg failure and skips collection alerts for agmsg', async () => {
  const watch = await watchFixture({ notify: { agmsg } });
  watch.run.mockRejectedValue(new Error('synthetic private command output'));
  const result = await watch.check([{ env: 'machine-a', resetsAt: null }], NOW, [
    { env: 'machine-b', stale: true, lastCollectedAt: '2026-12-04T00:00:00Z', source: 'heartbeat' },
  ]);
  expect(result.errors).toEqual(['agmsg: command failed']);
  expect(watch.run).toHaveBeenCalledTimes(1);
});

it('sends the quota alert to herdr in argument order and deduplicates it on disk', async () => {
  const watch = await watchFixture({ notify: { herdr: true } });
  const reading = { env: 'machine-a', resetsAt: null };
  const stopped = {
    env: 'machine-b',
    stale: true,
    lastCollectedAt: '2026-12-04T00:00:00Z',
    source: 'heartbeat',
  } as const;
  await watch.check([reading], NOW, [stopped]);
  expect(watch.run).toHaveBeenCalledExactlyOnceWith(
    'herdr',
    ['notification', 'show', 'tabane', '--body=tabane: claude 5h window 93% (critical)', '--sound=request'],
    { timeoutMs: 20_000 },
  );
  expect((await watch.check([reading], NOW, [stopped])).sent).toEqual([]);
  expect(watch.run).toHaveBeenCalledTimes(1);
});

it('passes a dash-prefixed herdr body as one option value', async () => {
  const run = vi.fn<AppContext['run']>().mockResolvedValue({ stdout: '' });
  await expect(notifyHerdr('-synthetic alert', 'herdr', run)).resolves.toEqual([]);
  expect(run).toHaveBeenCalledExactlyOnceWith(
    'herdr',
    ['notification', 'show', 'tabane', '--body=-synthetic alert', '--sound=request'],
    { timeoutMs: 20_000 },
  );
});

it('rejects a relative herdr binary setting', async () => {
  await expect(watchFixture({ notify: { herdr: { bin: '~/herdr' } } })).rejects.toThrow(/absolute path/);
});

it('returns a fixed herdr notification failure for a configured binary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-herdr-bin-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'herdr');
  const watch = await watchFixture({ notify: { herdr: { bin } } });
  watch.run.mockRejectedValue(new Error('synthetic private command output'));
  const result = await watch.check([{ env: 'machine-a', resetsAt: null }]);
  expect(result.errors).toEqual(['herdr: command failed']);
  expect(watch.run.mock.calls[0]?.[0]).toBe(bin);
});

it('retries a timed-out agmsg command on the next check and still delivers to herdr', async () => {
  const watch = await watchFixture({ notify: { agmsg, herdr: true } });
  const reading = { env: 'machine-a', resetsAt: null };
  const message = 'tabane: claude 5h window 93% (critical)';
  const commands = () => watch.run.mock.calls.map(([command]) => command);
  watch.run.mockRejectedValueOnce(Object.assign(new Error('synthetic timeout'), { killed: true, signal: 'SIGKILL' }));

  const first = await watch.check([reading]);
  expect(first.errors).toEqual(['agmsg: command failed']);
  expect(first.sent).toEqual([message]);
  expect(commands()).toEqual(['bash', 'herdr']);

  const retry = await watch.check([reading]);
  expect(retry.errors).toEqual([]);
  expect(retry.sent).toEqual([message]);
  expect(commands()).toEqual(['bash', 'herdr', 'bash']);
  const options = { timeoutMs: 20_000 };
  expect(watch.run.mock.calls.map((call) => call[2])).toEqual([options, options, options]);

  expect((await watch.check([reading])).sent).toEqual([]);
  expect(watch.run).toHaveBeenCalledTimes(3);
});

it('deduplicates overlapping reset clusters one-to-one across runs', async () => {
  const watch = await watchFixture();
  const anchor = {
    env: 'machine-a',
    resetsAt: '2026-12-05T10:00:00Z',
    observedAt: '2026-12-05T06:50:00Z',
  };
  const a = { env: 'machine-b', resetsAt: '2026-12-05T10:04:00Z' };
  const b = { env: 'machine-c', resetsAt: '2026-12-05T10:05:30Z' };
  const first = await watch.check([anchor, a, b]);
  expect(first.warnings).toHaveLength(2);
  expect(first.sent).toHaveLength(2);
  expect(
    (
      await watch.check([
        anchor,
        { ...a, resetsAt: '2026-12-05T10:02:00Z' },
        { ...b, resetsAt: '2026-12-05T10:10:30Z' },
      ])
    ).sent,
  ).toEqual([]);
});

it('deduplicates unknown resets per environment when account positions change', async () => {
  const watch = await watchFixture();
  const a = { env: 'machine-a', resetsAt: null };
  const b = { env: 'machine-b', resetsAt: null };
  expect((await watch.check([a, b])).sent).toHaveLength(2);
  expect((await watch.check([a, b], '2026-12-05T07:15:00Z')).sent).toEqual([]);
  expect((await watch.check([b, { ...a, env: 'machine-c' }])).sent).toHaveLength(1);
  expect((await watch.check([b])).sent).toEqual([]);
});

it('persists corrected resets even when no new notification is delivered', async () => {
  const watch = await watchFixture();
  const a = { env: 'machine-a', resetsAt: '2026-12-05T10:02:20Z' };
  const corrected = '2026-12-05T10:06:20Z';
  expect((await watch.check([a])).sent).toHaveLength(1);
  expect((await watch.check([{ ...a, resetsAt: corrected }], '2026-12-05T10:01:00Z')).sent).toEqual([]);
  expect(Object.values(savedState.parse(JSON.parse(await watch.readState())).resetTimes)).toEqual([
    Date.parse(corrected),
  ]);
});

it('suppresses a five-minute reset correction first observed after the old reset', async () => {
  const watch = await watchFixture();
  const a = { env: 'machine-a', resetsAt: '2026-12-05T10:02:20Z' };
  expect((await watch.check([a])).sent).toHaveLength(1);
  expect((await watch.check([{ ...a, resetsAt: '2026-12-05T10:07:20Z' }], '2026-12-05T10:03:00Z')).sent).toEqual([]);
});

it('migrates a legacy observation day for one unknown-reset account', async () => {
  const watch = await watchFixture();
  const a = { env: 'machine-a', resetsAt: null };
  const b = { env: 'machine-b', resetsAt: null, usedPercent: 96 };
  await watch.writeState({ notified: ['slack|claude|5h|2026-12-05'] });
  expect((await watch.check([a, b])).sent).toEqual(['tabane: claude 5h window account 2/2 96% (critical)']);
  expect((await watch.check([{ ...a, usedPercent: 77 }, b])).sent).toEqual([]);
});

it.each(['window', 'environment'] as const)(
  'sanitizes ledger %s names for desktop, Slack and webhooks',
  async (kind) => {
    const watch = await watchFixture({ desktop: true, webhook: true });
    const name = '@\n\u202Eeveryone <!channel> <https://x.invalid|y>&';
    const safeName = '@\u200Beveryone <!channel> <https://x.invalid|y>&';
    const escaped = '@\u200Beveryone &lt;!channel&gt; &lt;https://x.invalid|y&gt;&amp;';
    const message =
      kind === 'window'
        ? `tabane: claude ${safeName} window 93% (critical)`
        : `tabane: ${safeName} has not collected for 31 h (last 12/4 00:00)`;
    const text = message.replace(safeName, escaped);
    const result =
      kind === 'window'
        ? await watch.check([{ env: 'machine-a', name, resetsAt: null }])
        : await watch.check([], NOW, [
            { env: name, stale: true, lastCollectedAt: '2026-12-04T00:00:00Z', source: 'heartbeat' },
          ]);
    expect.soft(result.sent).toEqual([message]);
    if (process.platform === 'linux') {
      expect.soft(watch.run).toHaveBeenCalledWith('notify-send', ['--', 'tabane', message], { timeoutMs: 20_000 });
    } else if (process.platform === 'darwin') {
      expect
        .soft(watch.run)
        .toHaveBeenCalledWith(
          'osascript',
          ['-e', `display notification ${JSON.stringify(message)} with title "tabane"`],
          { timeoutMs: 20_000 },
        );
    } else {
      expect.soft(watch.run).not.toHaveBeenCalled();
    }
    expect.soft(watch.payload(0)).toEqual({
      text,
      content: text,
      allowed_mentions: { parse: [] },
    });
    expect.soft(watch.payload(1)).toEqual({ channel: '#alerts', text });
  },
);

it('ignores otherwise valid watch state over one MiB', async () => {
  const watch = await watchFixture();
  const resetsAt = '2026-12-05T10:00:00.000Z';
  await watch.writeState(
    { notified: [`slack|critical|claude|5h|${resetsAt}`], resetTimes: {} },
    ' '.repeat(1024 * 1024),
  );
  expect((await watch.check([{ env: 'machine-a', resetsAt }])).sent).toHaveLength(1);
  expect(Buffer.byteLength(await watch.readState())).toBeLessThan(1024 * 1024);
});

it('caps all deliveries in one check and deduplicates 600 warning windows on the next check', async () => {
  const watch = await watchFixture({ webhook: true });
  const resetsAt = '2026-12-05T10:00:00.000Z';
  const readings = Array.from({ length: 600 }, (_, index) => ({
    env: 'machine-a',
    name: `synthetic-${index}`,
    resetsAt,
  }));
  const first = await watch.check(readings);
  expect(first.warnings).toHaveLength(600);
  expect(first.sent).toContain('tabane: 591 more alerts');
  expect(watch.fetch).toHaveBeenCalledTimes(20);
  const { notified, resetTimes } = savedState.parse(JSON.parse(await watch.readState()));
  expect(notified).toHaveLength(2400);
  expect(Object.keys(resetTimes)).toHaveLength(600);
  expect((await watch.check(readings)).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(20);
});

it('sends a window that resets more than 45 days ahead once per channel, level and reset cycle', async () => {
  const watch = await watchFixture({ webhook: true });
  const reading = { env: 'machine-a', name: '90d', usedPercent: 95 };
  const first = { ...reading, resetsAt: '2027-02-01T07:00:00.000Z' };
  const next = { ...reading, resetsAt: '2027-05-02T07:00:00.000Z' };

  expect((await watch.check([first])).sent).toHaveLength(1);
  expect(watch.fetch).toHaveBeenCalledTimes(2);
  expect((await watch.check([first], '2026-12-05T07:15:00Z')).sent).toEqual([]);
  // The usage can fall below the threshold and return within the same cycle.
  expect((await watch.check([{ ...first, usedPercent: 10 }], '2026-12-05T07:30:00Z')).sent).toEqual([]);
  expect((await watch.check([first], '2027-01-25T07:00:00Z')).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(2);

  expect((await watch.check([next], '2027-02-01T07:15:00Z')).sent).toHaveLength(1);
  expect((await watch.check([next], '2027-02-01T07:30:00Z')).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(4);
});

it('keeps a distant reset announced through a check that cannot see its window', async () => {
  const watch = await watchFixture({ problems: ['Ignored synthetic plaintext month'] });
  const reading = { env: 'machine-a', name: '90d', usedPercent: 95, resetsAt: '2027-02-01T07:00:00.000Z' };

  expect((await watch.check([reading])).sent).toHaveLength(1);
  expect((await watch.check([], '2026-12-05T07:15:00Z')).sent).toEqual([]);
  expect((await watch.check([reading], '2026-12-05T07:30:00Z')).sent).toEqual([]);
});

it('drops unreported notification state more than 45 days ahead even when the ledger reports problems', async () => {
  const watch = await watchFixture({ problems: ['Ignored synthetic plaintext month'] });
  const farReset = '2027-02-01T07:00:00.000Z';
  const edgeTarget = 'claude|edge|2027-01-19T07:00:00.000Z';
  const pastEdgeTarget = 'claude|past-edge|2027-01-19T07:00:00.001Z';
  const reportedTarget = `claude|reported|${farReset}`;
  const targets = [edgeTarget, pastEdgeTarget, `claude|missing|${farReset}`, reportedTarget];
  await watch.writeState({ notified: targets.map((target) => `slack|critical|${target}`), resetTimes: {} });

  const result = await watch.check([{ env: 'machine-a', name: 'reported', resetsAt: farReset }]);

  expect(result.sent).toEqual([]);
  expect(savedState.parse(JSON.parse(await watch.readState()))).toEqual({
    notified: [edgeTarget, reportedTarget].map((target) => `slack|critical|${target}`),
    resetTimes: { [edgeTarget]: Date.parse('2027-01-19T07:00:00Z'), [reportedTarget]: Date.parse(farReset) },
  });
});

it('drops an unreported distant reset 45 days after the check that announced it', async () => {
  const watch = await watchFixture({ problems: ['Ignored synthetic plaintext month'] });
  const target = 'claude|365d|2027-12-01T07:00:00.000Z';
  const state = (announcedAt: string) => ({
    notified: [`slack|critical|${target}`],
    resetTimes: { [target]: Date.parse('2027-12-01T07:00:00Z') },
    observed: { [target]: Date.parse(announcedAt) },
  });

  await watch.writeState(state('2026-10-21T07:00:00.000Z'));
  await watch.check([]);
  expect(savedState.parse(JSON.parse(await watch.readState())).notified).toEqual([`slack|critical|${target}`]);

  await watch.writeState(state('2026-10-21T06:59:59.999Z'));
  await watch.check([]);
  expect(savedState.parse(JSON.parse(await watch.readState())).notified).toEqual([]);
});

it('keeps at most 5000 notifications and drops the farthest reset first when the ledger reports problems', async () => {
  const watch = await watchFixture({ problems: ['Ignored synthetic plaintext month'] });
  const closest = 'slack|critical|claude|closest|2026-12-05T08:00:00.000Z';
  const farthest = 'slack|critical|claude|farthest|2026-12-07T07:00:00.000Z';
  const ordinary = Array.from(
    { length: 4999 },
    (_, index) => `slack|critical|claude|window-${index}|2026-12-06T07:00:00.000Z`,
  );
  await watch.writeState({ notified: [closest, farthest, ...ordinary], resetTimes: {} });

  await watch.check([]);

  const { notified, resetTimes } = savedState.parse(JSON.parse(await watch.readState()));
  expect(notified).toHaveLength(5000);
  expect(notified).toContain(closest);
  expect(notified).not.toContain(farthest);
  expect(Object.keys(resetTimes)).toHaveLength(5000);
});

it('keeps serialized watch state readable when long window names approach the byte limit', async () => {
  const watch = await watchFixture({ problems: ['Ignored synthetic plaintext month'] });
  const resetsAt = '2026-12-05T10:00:00.000Z';
  const base = '界'.repeat(45);
  const notified = Array.from({ length: 4000 }, (_, index) => `slack|critical|claude|${base}${index}|${resetsAt}`);
  await watch.writeState({ notified, resetTimes: {} });

  await watch.check([]);

  expect(Buffer.byteLength(await watch.readState())).toBeLessThanOrEqual(1024 * 1024);
  expect((await watch.check([{ env: 'machine-a', name: `${base}0`, resetsAt }])).sent).toEqual([]);
});

it('drops expired and missing cycles and stopped-machine episodes from the saved state', async () => {
  const watch = await watchFixture();
  const past = '2026-12-05T06:59:00.000Z';
  const future = '2026-12-05T10:00:00.000Z';
  const targets = [`claude|past|${past}`, `claude|future|${future}`];
  const stopped = 'slack|stopped|machine-b|2026-08-01T10:00:00Z';
  await watch.writeState({
    notified: [stopped, ...targets.map((target) => `slack|critical|${target}`)],
    resetTimes: Object.fromEntries(targets.map((target) => [target, Date.parse(target.split('|').at(-1) ?? '')])),
  });
  expect((await watch.check([{ env: 'machine-a', name: 'past', resetsAt: past }])).sent).toEqual([]);
  const state: unknown = JSON.parse(await watch.readState());
  expect(state).toEqual({ notified: [], resetTimes: {} });
});

it.each([
  {
    kind: 'timed',
    // The older check still saw the cycle that reset at 06:55; the newer one saw the next cycle.
    newer: { now: '2026-12-05T07:00:00Z', resetsAt: '2026-12-05T12:00:00Z' },
    older: { now: '2026-12-05T06:45:00Z', resetsAt: '2026-12-05T06:55:00Z' },
    target: 'claude|5h|2026-12-05T12:00:00.000Z',
  },
  {
    kind: 'untimed',
    // The older check started before midnight, so the newer day is in its future.
    newer: { now: '2026-12-05T00:05:00Z', resetsAt: null },
    older: { now: '2026-12-04T23:50:00Z', resetsAt: null },
    target: 'claude|5h|2026-12-05@machine-a',
  },
])('keeps a newer $kind window alert when an older check finishes after it', async ({ newer, older, target }) => {
  const watch = await watchFixture();
  const alerting = { env: 'machine-a', resetsAt: newer.resetsAt };
  expect((await watch.check([alerting], newer.now)).sent).toHaveLength(1);
  const saved = z.object({ observed: z.record(z.string(), z.number()) }).parse(JSON.parse(await watch.readState()));
  expect(saved.observed).toEqual({ [target]: Date.parse(newer.now) });

  const quiet = { env: 'machine-a', resetsAt: older.resetsAt, usedPercent: 10 };
  expect((await watch.check([quiet], older.now)).sent).toEqual([]);
  expect(await watch.readState()).toContain(`slack|critical|${target}`);
  const later = new Date(Date.parse(newer.now) + 15 * 60_000).toISOString();
  expect((await watch.check([alerting], later)).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(1);

  // A newer check that no longer sees the window still clears it.
  const afterwards = new Date(Date.parse(newer.now) + 30 * 60_000).toISOString();
  await watch.check([], afterwards);
  expect(await watch.readState()).not.toContain(target);
});

it('keeps a newer reset time when an older check finishes late with a reset inside the tolerance', async () => {
  const watch = await watchFixture();
  const announced = '2026-12-05T10:02:20Z';
  expect((await watch.check([{ env: 'machine-a', resetsAt: announced }])).sent).toHaveLength(1);

  // The older check still saw the reset four minutes earlier, which matches the announced cycle.
  const earlier = { env: 'machine-a', resetsAt: '2026-12-05T09:58:20Z' };
  expect((await watch.check([earlier], '2026-12-05T06:45:00Z')).sent).toEqual([]);
  expect(Object.values(savedState.parse(JSON.parse(await watch.readState())).resetTimes)).toEqual([
    Date.parse(announced),
  ]);

  // Four minutes from the announced reset, but eight from the one the older check saw.
  const corrected = '2026-12-05T10:06:20Z';
  expect((await watch.check([{ env: 'machine-a', resetsAt: corrected }], '2026-12-05T07:15:00Z')).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(1);
  expect(Object.values(savedState.parse(JSON.parse(await watch.readState())).resetTimes)).toEqual([
    Date.parse(corrected),
  ]);
});

it('keeps a corrected reset time when a check started before the correction finishes after it', async () => {
  const watch = await watchFixture();
  const announced = '2026-12-05T10:02:20Z';
  const target = 'claude|5h|2026-12-05T10:02:20.000Z';
  const instants = z.record(z.string(), z.number());
  const cycleState = z.object({ resetTimes: instants, observed: instants });
  const savedCycle = async () => cycleState.parse(JSON.parse(await watch.readState()));
  expect((await watch.check([{ env: 'machine-a', resetsAt: announced }])).sent).toHaveLength(1);

  // The correction sends nothing, but still marks when the cycle was last observed.
  const corrected = '2026-12-05T10:06:20Z';
  const correctedAt = '2026-12-05T07:15:00Z';
  expect((await watch.check([{ env: 'machine-a', resetsAt: corrected }], correctedAt)).sent).toEqual([]);
  const afterCorrection = {
    resetTimes: { [target]: Date.parse(corrected) },
    observed: { [target]: Date.parse(correctedAt) },
  };
  expect(await savedCycle()).toEqual(afterCorrection);

  // A check that started between the alert and the correction still saw the announced reset.
  expect((await watch.check([{ env: 'machine-a', resetsAt: announced }], '2026-12-05T07:10:00Z')).sent).toEqual([]);
  expect(await savedCycle()).toEqual(afterCorrection);

  // Two minutes from the corrected reset, but six from the one the older check saw.
  const drifted = '2026-12-05T10:08:20Z';
  expect((await watch.check([{ env: 'machine-a', resetsAt: drifted }], '2026-12-05T07:30:00Z')).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(1);
  expect((await savedCycle()).resetTimes).toEqual({ [target]: Date.parse(drifted) });
});

it('sends one budget alert per channel per calendar month and keeps it across checks', async () => {
  const watch = await watchFixture({ webhook: true, notify: { agmsg, herdr: true } });
  const message = 'tabane: openrouter monthly budget 90% (critical, $27.00 / $30.00)';
  expect((await watch.checkBudget(26.9)).sent).toEqual([]);
  expect((await watch.checkBudget(27)).sent).toEqual([message]);
  expect(watch.fetch).toHaveBeenCalledTimes(2);
  expect(watch.run).toHaveBeenCalledTimes(2);
  const keys = ['webhook', 'slack', 'agmsg', 'herdr'].map((name) => `${name}|critical|openrouter|budget|2026-12`);
  const savedKeys = async () => savedState.parse(JSON.parse(await watch.readState())).notified;
  expect(await savedKeys()).toEqual(expect.arrayContaining(keys));

  // Neither a local check nor a dip below the threshold makes the month eligible again.
  await watch.checkBudget(27, '2026-12-10T07:00:00Z', false);
  await watch.checkBudget(20, '2026-12-20T07:00:00Z');
  expect(await savedKeys()).toEqual(expect.arrayContaining(keys));
  expect((await watch.checkBudget(33, '2026-12-31T23:59:59Z')).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(2);
  expect(watch.run).toHaveBeenCalledTimes(2);

  expect((await watch.checkBudget(33, '2027-01-01T00:00:00Z')).sent).toHaveLength(1);
  const january = await savedKeys();
  expect(january).toContain('slack|critical|openrouter|budget|2027-01');
  expect(january.join()).not.toContain('2026-12');
});

it('sends a single monthly alert when fractional spend reaches exactly 90% of the budget', async () => {
  const watch = await watchFixture({ budgetUsd: 9 });
  expect((await watch.checkBudget(8.0999)).sent).toEqual([]);
  expect((await watch.checkBudget(8.1)).sent).toEqual([
    'tabane: openrouter monthly budget 90% (critical, $8.10 / $9.00)',
  ]);
  expect((await watch.checkBudget(8.1)).sent).toEqual([]);
  expect(watch.fetch).toHaveBeenCalledTimes(1);
});

it('retries a budget alert only on the channel that failed', async () => {
  const watch = await watchFixture({ webhook: true });
  watch.fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
  expect(await watch.checkBudget(30)).toMatchObject({ errors: ['webhook returned HTTP 500'], deliveryFailed: true });
  expect(await watch.checkBudget(30)).toMatchObject({ sent: [expect.any(String)], deliveryFailed: false });
  expect((await watch.checkBudget(30)).sent).toEqual([]);
  const hosts = watch.fetch.mock.calls.map(([url]) => new URL(url).hostname);
  expect(hosts).toEqual(['hooks.example.invalid', 'slack.com', 'hooks.example.invalid']);
});

it('does not check budgets without the ledger', async () => {
  const watch = await watchFixture();
  vi.mocked(loadDashboardInput).mockClear();
  expect((await watch.checkBudget(60, NOW, false)).sent).toEqual([]);
  expect(loadDashboardInput).not.toHaveBeenCalled();
  expect(watch.fetch).not.toHaveBeenCalled();
});

it('uses the configured time zone and language for budget alerts', async () => {
  const watch = await watchFixture({ lang: 'ja', timeZone: 'Asia/Tokyo' });
  expect((await watch.checkBudget(36, '2026-11-30T15:00:00Z')).sent).toEqual([
    'tabane: openrouter の月の予算が 120%（警告、$36.00 / $30.00）',
  ]);
  expect(await watch.readState()).toContain('slack|critical|openrouter|budget|2026-12');
});

it('strips controls, caps the environment name and escapes Slack text in stopped alerts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-watch-'));
  try {
    const config = parseConfig(
      {
        env: 'machine-a',
        storage: { type: 'folder', path: root },
        encryption: { enabled: false },
        notify: { desktop: false, slack: { channel: '#alerts', botTokenEnv: 'BOT_TOKEN' } },
      },
      { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
    );
    const suffix = 'x'.repeat(61);
    vi.mocked(loadDashboardInput).mockResolvedValue(
      dashboardInput({
        collection: [
          {
            env: `&\n<\u0085>\u202E${suffix}truncated`,
            stale: true,
            lastCollectedAt: '2026-12-04T00:00:00Z',
            source: 'heartbeat',
          },
        ],
      }),
    );
    const fetch = vi.fn<Fetch>().mockResolvedValue(Response.json({ ok: true }));
    const result = await watchOnce(
      config,
      {
        environment: {
          platform: process.platform,
          homeDir: root,
          variables: { TABANE_STATE_DIR: root, BOT_TOKEN: 'synthetic-token' },
        },
        localTimeZone: 'UTC',
        now: () => new Date('2026-12-05T07:00:00Z'),
        run: () => Promise.reject(new Error('Unexpected command execution')),
        fetch,
      },
      { ledger: true },
    );
    expect(result.sent).toEqual([`tabane: &<>${suffix} has not collected for 31 h (last 12/4 00:00)`]);
    expect(fetch.mock.calls[0]?.[1].body).toBe(
      JSON.stringify({
        channel: '#alerts',
        text: `tabane: &amp;&lt;&gt;${suffix} has not collected for 31 h (last 12/4 00:00)`,
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['2026-12-05T10:00:00Z', null])(
  'alerts independently for named accounts with the same reset (%s)',
  async (resetsAt) => {
    const watch = await watchFixture({ desktop: true, webhook: true });
    const alpha = { env: 'machine-a', account: 'alpha', resetsAt };
    const beta = { env: 'machine-a', account: 'b'.repeat(32), resetsAt };
    expect((await watch.check([alpha])).sent).toEqual([expect.stringContaining('[alpha] 93%')]);
    expect((await watch.check([alpha, beta])).sent).toEqual([expect.stringContaining(`[${beta.account}] 93%`)]);
    const state = savedState.parse(JSON.parse(await watch.readState()));
    // Windows has no desktop notifier, so no desktop alert is recorded there.
    const channels = process.platform === 'win32' ? ['webhook', 'slack'] : ['desktop', 'webhook', 'slack'];
    for (const channel of channels) {
      for (const account of [alpha.account, beta.account]) {
        expect(state.notified).toContainEqual(expect.stringContaining(`${channel}|critical|claude|5h|${account}|`));
      }
    }
    expect((await watch.check([beta, alpha], '2026-12-05T07:15:00Z')).sent).toEqual([]);
  },
);
