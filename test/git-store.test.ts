import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collect } from '../src/app/collect.ts';
import type { AppContext } from '../src/app/context.ts';
import { buildReport } from '../src/app/report.ts';
import { openConfiguredStore } from '../src/app/store.ts';
import { parseConfig } from '../src/config/load.ts';
import { openStore } from '../src/storage/store.ts';
import type { StoreDeps } from '../src/storage/store.ts';

vi.mock('../src/app/store.ts', { spy: true });

const exec = promisify(execFile);
const run: StoreDeps['run'] = async (cmd, args, options) => {
  const { stdout } = await exec(cmd, [...args], { ...options, timeout: 10_000 });
  return { stdout };
};

function deferred() {
  let signal: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { promise, resolve: () => signal?.() };
}

describe('git storage lock', () => {
  const start = Date.parse('2026-12-05T00:00:00Z');
  const minute = 60_000;
  const owner = process.pid === 12345 ? 12346 : 12345;
  let root: string;
  let lock: string;
  let now: number;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tabane-git-lock-'));
    await mkdir(join(root, '.git'));
    lock = join(root, '.git', 'tabane.lock');
    now = start;
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function sleep(ms: number): Promise<void> {
    now += ms;
    return Promise.resolve();
  }

  it('serializes two concurrent syncs on one clone', async () => {
    const firstStarted = deferred();
    const releaseFirst = deferred();
    const secondWaiting = deferred();
    const wakeSecond = deferred();
    const first = openStore(
      { type: 'git', path: root },
      {
        run: async () => {
          firstStarted.resolve();
          await releaseFirst.promise;
          return { stdout: '' };
        },
      },
    );
    const runSecond = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const second = openStore(
      { type: 'git', path: root },
      {
        run: runSecond,
        gitLock: {
          sleep: () => {
            secondWaiting.resolve();
            return wakeSecond.promise;
          },
        },
      },
    );
    const firstSync = first.sync('machine-a');
    await firstStarted.promise;
    const secondSync = second.syncAll();
    await Promise.race([secondWaiting.promise, secondSync]);
    const overlapped = runSecond.mock.calls.length > 0;
    releaseFirst.resolve();
    await firstSync;
    wakeSecond.resolve();
    await secondSync;
    expect(overlapped).toBe(false);
    expect(runSecond).toHaveBeenCalledOnce();
    await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('makes a dashboard build started during collection pull only after publication', async () => {
    const readingSource = deferred();
    const releaseSource = deferred();
    const buildWaiting = deferred();
    const retryBuild = deferred();
    const buildWaitingDuringPush = deferred();
    const buildPulling = deferred();
    const wakeBuild = deferred();
    const order: string[] = [];
    const ctx: AppContext = {
      environment: { platform: process.platform, homeDir: root, variables: { SYNTHETIC_KEY: 'synthetic' } },
      localTimeZone: 'UTC',
      now: () => new Date(start),
      fetch: async () => {
        readingSource.resolve();
        await releaseSource.promise;
        return Response.json({ data: [] });
      },
      run: async (_cmd, args) => {
        if (args.includes('pull')) order.push('collect pull');
        if (args.includes('commit')) order.push('collect commit');
        if (args.includes('push')) {
          order.push('collect push');
          retryBuild.resolve();
          await Promise.race([buildWaitingDuringPush.promise, buildPulling.promise]);
          order.push('push finished');
        }
        return { stdout: args.includes('rev-list') ? '1' : 'synthetic' };
      },
    };
    const config = parseConfig(
      {
        env: 'lab',
        storage: { type: 'git', path: root },
        encryption: { enabled: false },
        sources: { openrouter: { enabled: true, mode: 'activity', keyEnv: 'SYNTHETIC_KEY' } },
      },
      { ...ctx.environment, localTimeZone: ctx.localTimeZone },
    );
    const collecting = collect(config, ctx);
    await readingSource.promise;
    vi.mocked(openConfiguredStore).mockImplementationOnce(() =>
      openStore(config.storage, {
        gitLock: {
          sleep: () => {
            if (order.includes('collect push')) {
              buildWaitingDuringPush.resolve();
              return wakeBuild.promise;
            }
            buildWaiting.resolve();
            return retryBuild.promise;
          },
        },
        run: (_cmd, args) => {
          if (args.includes('pull')) {
            order.push('build pull');
            buildPulling.resolve();
          }
          return Promise.resolve({ stdout: 'synthetic' });
        },
      }),
    );
    const building = buildReport(config, ctx);
    await Promise.race([buildWaiting.promise, building]);
    releaseSource.resolve();
    try {
      expect((await collecting).published).toBe(true);
    } finally {
      wakeBuild.resolve();
      await building;
    }

    expect(order).toEqual(['collect pull', 'collect commit', 'collect push', 'push finished', 'build pull']);
    await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('takes over a stale lock whose owner is dead', async () => {
    await writeFile(lock, JSON.stringify({ pid: owner, startedAt: start - 31 * minute }));
    const run = vi.fn<StoreDeps['run']>().mockImplementation(async () => {
      expect(await readFile(lock, 'utf8')).toBe(JSON.stringify({ pid: process.pid, startedAt: start }) + '\n');
      return { stdout: '' };
    });
    const isPidAlive = vi.fn(() => false);
    const store = openStore({ type: 'git', path: root }, { run, gitLock: { now: () => now, sleep, isPidAlive } });
    await store.syncAll();
    expect(isPidAlive).toHaveBeenCalledWith(owner);
    expect(run).toHaveBeenCalledOnce();
    await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('recovers an abandoned lock and reap claim after inheriting the same PID without a reboot', async () => {
    const contents = JSON.stringify({ pid: process.pid, startedAt: start - 31 * minute });
    await writeFile(lock, contents);
    await writeFile(`${lock}.reap`, contents);
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const gitLock = { now: () => now, bootTime: () => start - 60 * minute, sleep };
    await openStore({ type: 'git', path: root }, { run, gitLock }).syncAll();
    expect(run).toHaveBeenCalledOnce();
    expect(await readdir(join(root, '.git'))).toEqual([]);
  });

  it('takes over a stale lock when the host rebooted and reused the PID', async () => {
    await writeFile(lock, JSON.stringify({ pid: owner, startedAt: start - 31 * minute }));
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const gitLock = { now: () => now, bootTime: () => start - 10 * minute, sleep, isPidAlive: () => true };
    await openStore({ type: 'git', path: root }, { run, gitLock }).sync('machine-a');
    expect(now).toBe(start);
    expect(run).toHaveBeenCalledOnce();
    expect(await readdir(join(root, '.git'))).toEqual([]);
  });

  it('keeps a replacement lock when several syncs try to take over the same stale lock', async () => {
    await writeFile(lock, JSON.stringify({ pid: owner, startedAt: start - 31 * minute }));
    const runStarted = deferred();
    const allStarted = deferred();
    const release = deferred();
    const waiting = deferred();
    let runs = 0;
    let active = 0;
    let maxActive = 0;
    const run: StoreDeps['run'] = async () => {
      runs++;
      active++;
      maxActive = Math.max(maxActive, active);
      runStarted.resolve();
      if (runs === 3) allStarted.resolve();
      await release.promise;
      active--;
      return { stdout: '' };
    };
    const deps = {
      run,
      gitLock: {
        now: () => now,
        isPidAlive: (pid: number) => pid !== owner,
        sleep: () => {
          waiting.resolve();
          return release.promise;
        },
      },
    };
    const syncs = ['machine-a', 'machine-b', 'machine-c'].map((env) =>
      openStore({ type: 'git', path: root }, deps).sync(env),
    );
    try {
      await Promise.all([runStarted.promise, Promise.race([waiting.promise, allStarted.promise])]);
    } finally {
      release.resolve();
      await Promise.all(syncs);
    }
    expect(runs).toBe(3);
    expect(maxActive).toBe(1);
    expect(await readdir(join(root, '.git'))).toEqual([]);
  });

  it('waits for an old lock whose owner is alive and started after boot', async () => {
    await writeFile(lock, JSON.stringify({ pid: owner, startedAt: start - 31 * minute }));
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const isPidAlive = vi.fn(() => true);
    const wait = vi.fn(async () => {
      expect(run).not.toHaveBeenCalled();
      await unlink(lock);
    });
    const gitLock = { now: () => now, bootTime: () => start - 60 * minute, sleep: wait, isPidAlive };
    const store = openStore({ type: 'git', path: root }, { run, gitLock });
    await store.sync('machine-a');
    expect(isPidAlive).toHaveBeenCalledWith(owner);
    expect(wait).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
  });

  it('times out after ten minutes without replacing a live lock', async () => {
    const contents = JSON.stringify({ pid: owner, startedAt: start - 31 * minute });
    await writeFile(lock, contents);
    const run = vi.fn<StoreDeps['run']>();
    const store = openStore(
      { type: 'git', path: root },
      { run, gitLock: { now: () => now, bootTime: () => start - 60 * minute, sleep, isPidAlive: () => true } },
    );
    await expect(store.publish('machine-a', 'synthetic', [])).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
      message: `Timed out after 10 minutes waiting for git storage lock at ${lock}`,
    });
    expect(now).toBe(start + 10 * minute);
    expect(run).not.toHaveBeenCalled();
    expect(await readFile(lock, 'utf8')).toBe(contents);
  });

  async function age(path: string, minutes: number): Promise<void> {
    const time = new Date(start - minutes * minute);
    await utimes(path, time, time);
  }

  it('keeps an empty lock younger than thirty minutes while its owner may still be writing', async () => {
    await writeFile(lock, '');
    await age(lock, 1);
    const run = vi.fn<StoreDeps['run']>();
    const isPidAlive = vi.fn(() => false);
    const store = openStore({ type: 'git', path: root }, { run, gitLock: { now: () => now, sleep, isPidAlive } });
    await expect(store.sync('machine-a')).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
      message: `Timed out after 10 minutes waiting for git storage lock at ${lock}`,
    });
    expect(run).not.toHaveBeenCalled();
    expect(isPidAlive).not.toHaveBeenCalled();
    expect(await readFile(lock, 'utf8')).toBe('');
  });

  it.each([
    ['empty', ''],
    ['truncated', '{"pid":123'],
    ['schema-invalid', JSON.stringify({ pid: 0, startedAt: 'synthetic' })],
    ['null', 'null'],
  ])('takes over a %s lock older than thirty minutes', async (_label, contents) => {
    await writeFile(lock, contents);
    await age(lock, 31);
    const run = vi.fn<StoreDeps['run']>().mockImplementation(async () => {
      expect(await readFile(lock, 'utf8')).toBe(JSON.stringify({ pid: process.pid, startedAt: start }) + '\n');
      return { stdout: '' };
    });
    const store = openStore(
      { type: 'git', path: root },
      { run, gitLock: { now: () => now, sleep, isPidAlive: () => true } },
    );
    await store.sync('machine-a');
    expect(run).toHaveBeenCalledOnce();
    expect(await readdir(join(root, '.git'))).toEqual([]);
  });

  it('removes an old reap claim left by a crashed reaper before taking over the stale lock', async () => {
    await writeFile(lock, JSON.stringify({ pid: owner, startedAt: start - 31 * minute }));
    await writeFile(`${lock}.reap`, '');
    await age(`${lock}.reap`, 31);
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const store = openStore(
      { type: 'git', path: root },
      { run, gitLock: { now: () => now, sleep, isPidAlive: () => false } },
    );
    await store.sync('machine-a');
    expect(run).toHaveBeenCalledOnce();
    expect(await readdir(join(root, '.git'))).toEqual([]);
  });

  it.each([
    ['larger than 256 bytes', () => writeFile(lock, 'x'.repeat(257))],
    ['not a regular file', () => mkdir(lock)],
  ])('never takes over an old lock that is %s', async (_label, create) => {
    await create();
    await age(lock, 60);
    const run = vi.fn<StoreDeps['run']>();
    const store = openStore(
      { type: 'git', path: root },
      { run, gitLock: { now: () => now, sleep, isPidAlive: () => false } },
    );
    await expect(store.sync('machine-a')).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    expect(run).not.toHaveBeenCalled();
    expect(await readdir(join(root, '.git'))).toEqual(['tabane.lock']);
  });
});

describe('git storage with a local bare remote', () => {
  let temporary: string;
  let remote: string;
  let first: string;
  let second: string;
  beforeEach(async () => {
    temporary = await mkdtemp(join(tmpdir(), 'tabane-git-'));
    remote = join(temporary, 'remote.git');
    first = join(temporary, 'first');
    second = join(temporary, 'second');
    await run('git', ['init', '--bare', '--initial-branch=main', remote], {});
    await run('git', ['clone', remote, first], {});
    await run('git', ['clone', remote, second], {});
  });
  afterEach(async () => {
    await rm(temporary, { recursive: true, force: true });
  });

  async function write(root: string, env: string, text: string): Promise<void> {
    await mkdir(join(root, 'data', env), { recursive: true });
    await writeFile(join(root, 'data', env, '2026-12.json'), text);
  }

  it('publishes one work snapshot under the write lock without staging months or other environments', async () => {
    const store = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic month');
    await mkdir(join(first, 'work'));
    await writeFile(join(first, 'work', 'machine-b.json.age'), 'unrelated ciphertext');
    await run('git', ['add', '--', 'work/machine-b.json.age'], { cwd: first });
    for (const value of ['first ciphertext', 'updated ciphertext']) {
      expect(
        await store.withWriteLock((locked) =>
          locked.publishWork('machine-a', 'work: machine-a 2026-12-03', Buffer.from(value)),
        ),
      ).toBe(true);
    }
    const reader = openStore({ type: 'git', path: second }, { run });
    await reader.syncAll();
    expect(await readFile(join(second, 'work', 'machine-a.json.age'), 'utf8')).toBe('updated ciphertext');
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: remote })).stdout.trim()).toBe(
      'work/machine-a.json.age',
    );
    expect((await run('git', ['log', '-1', '--format=%s'], { cwd: second })).stdout.trim()).toBe(
      'work: machine-a 2026-12-03',
    );
    await writeFile(join(first, 'work', 'machine-a.json.age'), 'unpublished ciphertext');
    expect(await store.publish('machine-a', 'collect', ['2026-12.json'])).toBe(true);
    expect((await run('git', ['show', 'HEAD:work/machine-a.json.age'], { cwd: remote })).stdout).toBe(
      'updated ciphertext',
    );
  });

  it('overrides author and committer identities configured in an isolated HOME', async () => {
    const syntheticHome = join(temporary, 'home');
    await mkdir(syntheticHome);
    await writeFile(
      join(syntheticHome, '.gitconfig'),
      '[author]\nname = synthetic-private-author\nemail = synthetic-private-author-email\n[committer]\nname = synthetic-private-committer\nemail = synthetic-private-committer-email\n',
    );
    const env = { HOME: syntheticHome, XDG_CONFIG_HOME: join(syntheticHome, 'config'), GIT_CONFIG_NOSYSTEM: '1' };
    const store = openStore({ type: 'git', path: first }, { run, env });
    await write(first, 'machine-a', 'synthetic');
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json'])).toBe(true);
    const result = await run('git', ['log', '-1', '--format=%an%n%ae%n%cn%n%ce'], { cwd: first, env });
    const identity = ['tabane-machine-a', 'tabane-machine-a' + '@users.noreply.invalid'];
    expect(result.stdout.trim().split('\n')).toEqual([...identity, ...identity]);
  });

  it('leaves unfinished temporary files untracked and skips publication when only they changed', async () => {
    const store = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic');
    const relative = 'data/machine-a/.tabane-synthetic.tmp';
    await writeFile(join(first, relative), 'synthetic unfinished data');
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json'])).toBe(true);
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: first })).stdout.trim()).toBe(
      'data/machine-a/2026-12.json',
    );
    expect((await run('git', ['status', '--porcelain', '--', relative], { cwd: first })).stdout.trim()).toBe(
      `?? ${relative}`,
    );
    expect(await store.publish('machine-a', 'synthetic', [])).toBe(false);
    expect(await readFile(join(first, relative), 'utf8')).toBe('synthetic unfinished data');
  });

  it('publishes only month files and leaves other files in the env folder untracked', async () => {
    const store = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic');
    await writeFile(join(first, 'data/machine-a/2026-11.json.age'), 'synthetic ciphertext');
    await writeFile(join(first, 'data/machine-a/machine.key'), 'synthetic misplaced key');
    await writeFile(join(first, 'data/machine-a/notes.txt'), 'synthetic notes');
    for (const suffix of ['.key', '.bak', '~']) {
      await writeFile(join(first, 'data', 'machine-a', '2026-12.json' + suffix), 'synthetic fixture');
    }
    await mkdir(join(first, 'data/machine-a/2026-10.json'));
    await writeFile(join(first, 'data/machine-a/2026-10.json/nested'), 'synthetic fixture');
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json', '2026-11.json.age'])).toBe(true);
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: remote })).stdout.trim()).toBe(
      'data/machine-a/2026-11.json.age\ndata/machine-a/2026-12.json',
    );
    await unlink(join(first, 'data/machine-a/2026-11.json.age'));
    expect(await store.publish('machine-a', 'synthetic', [])).toBe(true);
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: remote })).stdout.trim()).toBe(
      'data/machine-a/2026-12.json',
    );
  });

  it('publishes an already staged deletion of the last ledger file', async () => {
    const store = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic');
    expect(await store.publish('machine-a', 'seed', ['2026-12.json'])).toBe(true);
    await run('git', ['rm', '--', 'data/machine-a/2026-12.json'], { cwd: first });
    expect(await store.publish('machine-a', 'remove', [])).toBe(true);
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: remote })).stdout.trim()).toBe('');
  });

  it('leaves ignored plaintext months out of encrypted-only publication', async () => {
    const deps = { run, encryptedOnly: true };
    const store = openStore({ type: 'git', path: first }, deps);
    await write(first, 'machine-a', 'synthetic plaintext');
    await writeFile(join(first, 'data/machine-a/2026-11.json.age'), 'synthetic ciphertext');
    expect(await store.publish('machine-a', 'synthetic', ['2026-11.json.age'])).toBe(true);
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: remote })).stdout.trim()).toBe(
      'data/machine-a/2026-11.json.age',
    );
  });

  it('warns about tracked non-ledger files in the current env even on a no-op publish', async () => {
    const legacyKey = 'data/machine-a/machine.key';
    const misplaced = [legacyKey, 'data/machine-a/nested/2026-12.json', 'data/machine-a/old copy.bak'];
    const other = 'data/machine-b/other.key';
    const untracked = 'data/machine-a/untracked.bak';
    for (const path of [...misplaced, other, untracked]) {
      await mkdir(dirname(join(first, path)), { recursive: true });
      await writeFile(join(first, path), 'synthetic fixture contents');
    }
    await run('git', ['add', '-f', '--', ...misplaced, other], { cwd: first });
    await run(
      'git',
      [
        '-c',
        'user.name=synthetic',
        '-c',
        'user.email=synthetic',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-m',
        'legacy',
      ],
      {
        cwd: first,
      },
    );
    await run('git', ['push', 'origin', 'HEAD:main'], { cwd: first });

    const ctx: AppContext = {
      environment: { platform: process.platform, homeDir: temporary, variables: {} },
      localTimeZone: 'UTC',
      now: () => new Date('2026-12-05T00:00:00Z'),
      fetch: () => Promise.reject(new Error('Unexpected network request')),
      run,
    };
    const config = parseConfig(
      {
        env: 'machine-a',
        storage: { type: 'git', path: first },
        encryption: { enabled: false },
        sources: { claude: false, codex: false, agy: false, grok: false, openrouter: false },
      },
      { ...ctx.environment, localTimeZone: ctx.localTimeZone },
    );
    expect((await collect(config, ctx, { publish: false })).problems).toEqual([]);
    expect((await collect(config, ctx)).published).toBe(true);
    await run('git', ['rm', '--cached', '--', legacyKey], { cwd: first });

    const result = await collect(config, ctx);
    expect(result.published).toBe(false);
    const warnings = result.problems.join('\n');
    for (const path of misplaced) expect(warnings).toContain(path);
    expect(warnings).toMatch(/history.*rotate.*keys/i);
    for (const excluded of [other, untracked, 'data/machine-a/2026-12.json', 'synthetic fixture contents']) {
      expect(warnings).not.toContain(excluded);
    }
    const listing = await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: remote });
    for (const path of misplaced) {
      expect(listing.stdout).toContain(path);
      expect(await readFile(join(first, path), 'utf8')).toBe('synthetic fixture contents');
    }
  });

  it('does not include an already staged temporary file in a scoped commit', async () => {
    const store = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic');
    const relative = 'data/machine-a/.tabane-staged.tmp';
    await writeFile(join(first, relative), 'synthetic staged data');
    await run('git', ['add', '--', relative], { cwd: first });
    await store.publish('machine-a', 'synthetic', ['2026-12.json']);
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: first })).stdout.trim()).toBe(
      'data/machine-a/2026-12.json',
    );
    expect((await run('git', ['diff', '--cached', '--name-only'], { cwd: first })).stdout.trim()).toBe(relative);
  });

  it('syncs an empty remote and publishes only its env using the synthetic identity', async () => {
    const store = openStore({ type: 'git', path: first }, { run });
    await store.sync('machine-a');
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json'])).toBe(false);
    await write(first, 'machine-a', 'synthetic-a');
    await writeFile(join(first, 'unrelated'), 'synthetic-unrelated');
    await run('git', ['add', 'unrelated'], { cwd: first });
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json'])).toBe(true);
    const tree = await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: first });
    expect(tree.stdout.trim()).toBe('data/machine-a/2026-12.json');
    const author = await run('git', ['log', '-1', '--format=%an%n%ae'], { cwd: first });
    expect(author.stdout.trim()).toBe(['tabane-machine-a', 'tabane-machine-a' + '@users.noreply.invalid'].join('\n'));
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json'])).toBe(false);
  });

  it('syncs two machines writing different env folders', async () => {
    const a = openStore({ type: 'git', path: first }, { run });
    const b = openStore({ type: 'git', path: second }, { run });
    await write(first, 'machine-a', 'synthetic-a');
    await a.publish('machine-a', 'synthetic-a', ['2026-12.json']);
    await b.sync('machine-b');
    await write(second, 'machine-b', 'synthetic-b');
    await b.publish('machine-b', 'synthetic-b', ['2026-12.json']);
    await a.sync('machine-a');
    expect(await readFile(join(first, 'data', 'machine-b', '2026-12.json'), 'utf8')).toBe('synthetic-b');
    expect(await readFile(join(second, 'data', 'machine-a', '2026-12.json'), 'utf8')).toBe('synthetic-a');
  });

  it('rebases and retries when another machine pushes just before the push', async () => {
    const b = openStore({ type: 'git', path: second }, { run });
    const seed = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic-seed');
    await seed.publish('machine-a', 'seed', ['2026-12.json']);
    await b.sync('machine-b');
    await write(first, 'machine-a', 'synthetic-a');
    await write(second, 'machine-b', 'synthetic-b');
    let pushes = 0;
    const racingRun: StoreDeps['run'] = async (cmd, args, options) => {
      if (args.includes('push')) {
        pushes += 1;
        if (pushes === 1) await b.publish('machine-b', 'synthetic-b', ['2026-12.json']);
      }
      return run(cmd, args, options);
    };
    const a = openStore({ type: 'git', path: first }, { run: racingRun });
    expect(await a.publish('machine-a', 'synthetic-a', ['2026-12.json'])).toBe(true);
    expect(pushes).toBe(2);
    await b.sync('machine-b');
    expect(await readFile(join(first, 'data', 'machine-b', '2026-12.json'), 'utf8')).toBe('synthetic-b');
    expect(await readFile(join(second, 'data', 'machine-a', '2026-12.json'), 'utf8')).toBe('synthetic-a');
  });

  it('stops after three failed pushes and publishes the saved commit on a later run', async () => {
    let pushes = 0;
    const failingRun: StoreDeps['run'] = async (cmd, args, options) => {
      if (args.includes('push')) {
        pushes += 1;
        throw new Error('synthetic-private-content');
      }
      return run(cmd, args, options);
    };
    const healthy = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic-seed');
    await healthy.publish('machine-a', 'seed', ['2026-12.json']);
    await write(first, 'machine-a', 'synthetic-updated');
    const failing = openStore({ type: 'git', path: first }, { run: failingRun });
    await expect(failing.publish('machine-a', 'synthetic', ['2026-12.json'])).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
    expect(pushes).toBe(3);
    expect(await healthy.publish('machine-a', 'retry', ['2026-12.json'])).toBe(true);
  });

  it('finds untracked month files even when git configuration hides them', async () => {
    await run('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd: first });
    await write(first, 'machine-a', 'synthetic-a');
    const store = openStore({ type: 'git', path: first }, { run });
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json'])).toBe(true);
    expect((await run('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: first })).stdout.trim()).toBe(
      'data/machine-a/2026-12.json',
    );
  });

  it('compares FETCH_HEAD when fetch does not create an origin tracking reference', async () => {
    const store = openStore({ type: 'git', path: first }, { run });
    await write(first, 'machine-a', 'synthetic-seed');
    await store.publish('machine-a', 'seed', ['2026-12.json']);
    await run('git', ['config', '--unset-all', 'remote.origin.fetch'], { cwd: first });
    await run('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: first });
    expect(await store.publish('machine-a', 'unchanged', [])).toBe(false);
    await write(first, 'machine-a', 'synthetic-update');
    expect(await store.publish('machine-a', 'updated', ['2026-12.json'])).toBe(true);
  });

  it('preserves staged and unstaged tracked changes when pulling another machine', async () => {
    const a = openStore({ type: 'git', path: first }, { run });
    const b = openStore({ type: 'git', path: second }, { run });
    await write(first, 'machine-a', 'synthetic-seed');
    await writeFile(join(first, 'data', 'machine-a', '2026-11.json'), 'synthetic-history');
    await a.publish('machine-a', 'seed', ['2026-12.json', '2026-11.json']);
    await b.sync('machine-b');
    await write(first, 'machine-a', 'synthetic-dirty');
    await writeFile(join(first, 'data', 'machine-a', '2026-11.json'), 'synthetic-staged');
    await run('git', ['add', '--', 'data/machine-a/2026-11.json'], { cwd: first });
    await write(second, 'machine-b', 'synthetic-b');
    await b.publish('machine-b', 'synthetic-b', ['2026-12.json']);
    await a.sync('machine-a');
    expect(await readFile(join(first, 'data', 'machine-a', '2026-12.json'), 'utf8')).toBe('synthetic-dirty');
    expect(await readFile(join(first, 'data', 'machine-a', '2026-11.json'), 'utf8')).toBe('synthetic-staged');
    expect(await readFile(join(first, 'data', 'machine-b', '2026-12.json'), 'utf8')).toBe('synthetic-b');
  });

  it('records the synthetic author and committer despite injected ambient identity variables', async () => {
    const env = {
      GIT_AUTHOR_NAME: 'synthetic-ambient-author',
      GIT_AUTHOR_EMAIL: 'synthetic-author-email',
      GIT_COMMITTER_NAME: 'synthetic-ambient-committer',
      GIT_COMMITTER_EMAIL: 'synthetic-committer-email',
      EMAIL: 'synthetic-email',
    };
    const identityRun: StoreDeps['run'] = (cmd, args, options) =>
      run(cmd, args, { ...options, env: options.env ?? env });
    const store = openStore({ type: 'git', path: first }, { run: identityRun, env });
    await write(first, 'machine-a', 'synthetic-a');
    await store.publish('machine-a', 'synthetic', ['2026-12.json']);
    const identity = await run('git', ['log', '-1', '--format=%an%n%ae%n%cn%n%ce'], { cwd: first });
    const expected = ['tabane-machine-a', 'tabane-machine-a' + '@users.noreply.invalid'];
    expect(identity.stdout.trim().split('\n')).toEqual([...expected, ...expected]);
  });

  it('aborts a conflicting rebase and keeps the saved local commit without exposing git output', async () => {
    const a = openStore({ type: 'git', path: first }, { run });
    const b = openStore({ type: 'git', path: second }, { run });
    await write(first, 'machine-a', 'synthetic-seed');
    await a.publish('machine-a', 'seed', ['2026-12.json']);
    await b.sync('machine-a');
    const offlineRun: StoreDeps['run'] = (cmd, args, options) =>
      args.includes('push') ? Promise.reject(new Error('synthetic-offline')) : run(cmd, args, options);
    const offline = openStore({ type: 'git', path: first }, { run: offlineRun });
    await write(first, 'machine-a', 'synthetic-local-change');
    await expect(offline.publish('machine-a', 'local', ['2026-12.json'])).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
    const saved = await run('git', ['rev-parse', 'HEAD'], { cwd: first });
    // Two clones intentionally write the same env to force a real rebase conflict.
    await write(second, 'machine-a', 'synthetic-conflicting-change');
    await b.publish('machine-a', 'conflict', ['2026-12.json']);
    await expect(a.sync('machine-a')).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
      message: 'Cannot sync git storage',
    });
    expect(await run('git', ['rev-parse', 'HEAD'], { cwd: first })).toEqual(saved);
    expect(await readFile(join(first, 'data', 'machine-a', '2026-12.json'), 'utf8')).toBe('synthetic-local-change');
    const gitFiles = await readdir(join(first, '.git'));
    expect(gitFiles).not.toContain('rebase-merge');
    expect(gitFiles).not.toContain('rebase-apply');
  });
});
