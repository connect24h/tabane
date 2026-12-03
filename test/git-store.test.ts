import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStore } from '../src/storage/store.ts';
import type { StoreDeps } from '../src/storage/store.ts';

const exec = promisify(execFile);
const run: StoreDeps['run'] = async (cmd, args, options) => {
  const { stdout } = await exec(cmd, [...args], { ...options, timeout: 10_000 });
  return { stdout };
};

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
