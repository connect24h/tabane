import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';
import { idSchema } from '../core/usage.ts';
import { DASHBOARD_IDENTITY, gitBranchSchema } from '../core/rules.ts';
import { MONTH_FILE_NAME_PATTERN } from './month-files.ts';
import type { CollectionStore, StorageConfig, Store, StoreDeps } from './store.ts';
import { workFileName, writeWorkFile } from './work-files.ts';
import { withGitLock } from './write-lock.ts';

const outputSchema = z.object({ stdout: z.string() });
const countSchema = z.string().regex(/^\d+$/);
const PUSH_ATTEMPTS = 3;
const IDENTITY_VARIABLES: ReadonlySet<string> = new Set([
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
  'EMAIL',
]);

class GitStore implements Store {
  readonly root: string;
  private readonly branch: string;
  private readonly deps: StoreDeps;

  constructor(config: Extract<StorageConfig, { type: 'git' }>, deps: StoreDeps) {
    const parsedBranch = gitBranchSchema.safeParse(config.branch ?? 'main');
    if (!parsedBranch.success) throw new TabaneError('STORAGE_FAILED', 'Invalid git branch name');
    this.branch = parsedBranch.data;
    this.root = config.path;
    this.deps = deps;
  }

  private async git(env: string, args: readonly string[]): Promise<string> {
    if (!idSchema.safeParse(env).success) throw new TabaneError('STORAGE_FAILED', 'Invalid env name');
    const name = env === DASHBOARD_IDENTITY ? DASHBOARD_IDENTITY : `tabane-${env}`;
    const identity = [
      '-c',
      `user.name=${name}`,
      '-c',
      `user.email=${name}@users.noreply.invalid`,
      '-c',
      `author.name=${name}`,
      '-c',
      `author.email=${name}@users.noreply.invalid`,
      '-c',
      `committer.name=${name}`,
      '-c',
      `committer.email=${name}@users.noreply.invalid`,
      '-c',
      'commit.gpgsign=false',
    ];
    const commandEnv = Object.fromEntries(
      Object.entries(this.deps.env ?? {}).filter(([name]) => !IDENTITY_VARIABLES.has(name)),
    );
    const result = outputSchema.safeParse(
      await this.deps.run('git', [...identity, ...args], { cwd: this.root, env: commandEnv }),
    );
    if (!result.success) throw new TabaneError('STORAGE_FAILED', 'Invalid git command response');
    return result.data.stdout.trim();
  }

  private async remoteHasBranch(env: string): Promise<boolean> {
    return (await this.git(env, ['ls-remote', '--heads', 'origin', `refs/heads/${this.branch}`])) !== '';
  }

  private async pull(env: string): Promise<void> {
    if (!(await this.remoteHasBranch(env))) return;
    try {
      await this.git(env, ['pull', '--rebase', '--autostash', '--quiet', 'origin', this.branch]);
    } catch {
      try {
        await this.git(env, ['rebase', '--abort']);
      } catch {
        // A failed pull may not have started a rebase; preserve the original storage failure.
      }
      throw new TabaneError('STORAGE_FAILED', 'Cannot rebase git storage');
    }
  }

  private async hasUnpushed(env: string): Promise<boolean> {
    try {
      await this.git(env, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    } catch {
      return false;
    }
    if (!(await this.remoteHasBranch(env))) return true;
    await this.git(env, ['fetch', '--quiet', 'origin', this.branch]);
    const result = countSchema.safeParse(await this.git(env, ['rev-list', '--count', 'FETCH_HEAD..HEAD']));
    if (!result.success) throw new TabaneError('STORAGE_FAILED', 'Invalid git revision count');
    return Number(result.data) > 0;
  }

  private async publishChanges(env: string, message: string, pathspecs: readonly string[]): Promise<boolean> {
    const paths: string[] = [];
    for (const path of pathspecs) {
      const status = await this.git(env, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--no-renames',
        '--',
        path,
      ]);
      if (status === '') continue;
      // Git rejects an unmatched pathspec. A staged deletion is already absent from the index.
      if (status.split('\0').some((entry) => entry !== '' && !entry.startsWith('D  '))) {
        await this.git(env, ['add', '-A', '--', path]);
      }
      // Staging can clear a change, e.g. a new file that was staged and then removed.
      if ((await this.git(env, ['diff', '--cached', '--name-only', '--', path])) !== '') paths.push(path);
    }
    if (paths.length > 0) {
      // --only prevents an unrelated, already staged file from entering this machine's commit.
      await this.git(env, ['commit', '--quiet', '--only', '-m', message, '--', ...paths]);
    }
    if (!(await this.hasUnpushed(env))) return false;
    for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt++) {
      try {
        await this.git(env, ['push', '--quiet', 'origin', `HEAD:refs/heads/${this.branch}`]);
        return true;
      } catch {
        if (attempt === PUSH_ATTEMPTS) throw new TabaneError('STORAGE_FAILED', 'Cannot push ledger changes');
        await this.pull(env);
      }
    }
    return false;
  }

  private async syncEnv(env: string): Promise<void> {
    try {
      await this.pull(env);
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot sync git storage');
    }
  }

  private async warnAboutTrackedExtras(env: string, warn: (problem: string) => void): Promise<void> {
    const directory = `data/${env}/`;
    const indexed = await this.git(env, ['ls-files', '--cached', '-z', '--', directory]);
    // A staged deletion can still be in HEAD because the scoped commit leaves it staged.
    const deleted = await this.git(env, [
      'diff',
      '--cached',
      '--name-only',
      '--no-renames',
      '--diff-filter=D',
      '-z',
      '--',
      directory,
    ]);
    const extras = [...new Set((indexed + deleted).split('\0'))].filter(
      (path) => path.startsWith(directory) && !MONTH_FILE_NAME_PATTERN.test(path.slice(directory.length)),
    );
    if (extras.length === 0) return;
    const names = extras
      .toSorted()
      .map((path) =>
        JSON.stringify(path).replace(
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
          (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`,
        ),
      );
    warn(`Git tracks non-ledger files: ${names.join(', ')}. Files may remain in Git history. Rotate any exposed keys.`);
  }

  private async publishEnv(env: string, message: string, warn?: (problem: string) => void): Promise<boolean> {
    try {
      if (warn !== undefined) await this.warnAboutTrackedExtras(env, warn);
      const month = `:(glob)data/${env}/[0-9][0-9][0-9][0-9]-[0-9][0-9].json`;
      const paths = this.deps.encryptedOnly === true ? [month + '.age'] : [month, month + '.age'];
      return await this.publishChanges(env, message, paths);
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot publish git storage');
    }
  }

  private async publishWorkSnapshot(env: string, message: string, ciphertext: Uint8Array): Promise<boolean> {
    const filename = workFileName(env);
    await this.syncEnv(env);
    await writeWorkFile(this.root, env, ciphertext);
    try {
      return await this.publishChanges(env, message, [`:(literal)work/${filename}`]);
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot publish git work results');
    }
  }

  async withWriteLock<T>(operation: (store: CollectionStore) => Promise<T>): Promise<T> {
    return withGitLock(this.root, this.deps.gitLock, () =>
      operation({
        sync: (env) => this.syncEnv(env),
        publish: (env, message, _written, warn) => this.publishEnv(env, message, warn),
        publishWork: (env, message, ciphertext) => this.publishWorkSnapshot(env, message, ciphertext),
      }),
    );
  }

  async sync(env: string): Promise<void> {
    await this.withWriteLock((store) => store.sync(env));
  }

  async syncAll(): Promise<void> {
    await this.sync(DASHBOARD_IDENTITY);
  }

  // add -A records format changes, so git does not need the written filenames.
  async publish(...args: Parameters<Store['publish']>): Promise<boolean> {
    return this.withWriteLock((store) => store.publish(...args));
  }

  async publishWork(...args: Parameters<Store['publishWork']>): Promise<boolean> {
    return this.withWriteLock((store) => store.publishWork(...args));
  }
}

/** Creates a git backend with scoped commits and bounded push-race retries. */
export function createGitStore(config: Extract<StorageConfig, { type: 'git' }>, deps: StoreDeps): Store {
  return new GitStore(config, deps);
}
