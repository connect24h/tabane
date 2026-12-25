import { lstat, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';
import { rcloneRemoteSchema } from '../core/rules.ts';
import { envDir, listMonthFiles, MONTH_FILE_NAME_PATTERN, monthFileNameSchema } from './month-files.ts';
import type { CollectionStore, StorageConfig, Store, StoreDeps, StoreSyncOptions } from './store.ts';
import { prepareWorkDirectory, workFileName, writeWorkFile } from './work-files.ts';
import { withLocalWriteLock } from './write-lock.ts';

const failureSchema = z.object({ stderr: z.string() });
const outputSchema = z.object({ stdout: z.string() });
const listingSchema = z.array(z.object({ Path: z.string() }));
const MONTH_FILTER = `{{${MONTH_FILE_NAME_PATTERN.source.slice(1, -1)}}}`;
const ENV_FILTER = '{{[a-z0-9][a-z0-9-]{0,31}}}';
const WORK_FILTER = String.raw`{{[a-z0-9][a-z0-9-]{0,31}\.json\.age}}`;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function requireDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) throw new Error('Expected a real directory');
}

async function createDirectory(path: string): Promise<void> {
  try {
    await requireDirectory(path);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (createError) {
      if (!hasCode(createError, 'EEXIST')) throw createError;
    }
    await requireDirectory(path);
  }
}

async function prepareDataDirectory(root: string): Promise<string> {
  const dataDir = join(root, 'data');
  await mkdir(root, { recursive: true, mode: 0o700 });
  await createDirectory(dataDir);
  return dataDir;
}

class RcloneStore implements Store {
  readonly root: string;
  private readonly remote: string;
  private readonly deps: StoreDeps;

  constructor(config: Extract<StorageConfig, { type: 'rclone' }>, deps: StoreDeps) {
    const parsedRemote = rcloneRemoteSchema.safeParse(config.remote);
    if (!parsedRemote.success) throw new TabaneError('STORAGE_FAILED', 'Invalid rclone remote');
    this.remote = parsedRemote.data.replace(/\/+$/, '');
    this.root = config.path;
    this.deps = deps;
  }

  private remoteDir(env: string): string {
    return this.remotePath(`data/${env}`);
  }

  private remotePath(path: string): string {
    return `${this.remote}${this.remote.endsWith(':') ? '' : '/'}${path}`;
  }

  private async copyDown(args: readonly string[]): Promise<void> {
    try {
      await this.command(['copy', '--update', ...args]);
    } catch (error) {
      const failure = failureSchema.safeParse(error);
      if (!failure.success || !failure.data.stderr.includes('directory not found')) throw error;
    }
  }

  private async command(args: readonly string[]): Promise<string> {
    const parsed = outputSchema.safeParse(await this.deps.run('rclone', args, { env: this.deps.env ?? {} }));
    if (!parsed.success) throw new TabaneError('STORAGE_FAILED', 'Invalid rclone command response');
    return parsed.data.stdout;
  }

  async withWriteLock<T>(operation: (store: CollectionStore) => Promise<T>): Promise<T> {
    return withLocalWriteLock(this.root, this.deps.stateDir, () =>
      operation({
        sync: (env) => this.sync(env),
        publish: (env, message, written) => this.publish(env, message, written),
        publishWork: (env, _message, ciphertext) => this.publishWorkSnapshot(env, ciphertext),
      }),
    );
  }

  async sync(env: string): Promise<void> {
    try {
      const local = envDir(this.root, env);
      await prepareDataDirectory(this.root);
      await createDirectory(local);
      await this.copyDown(['--include', `/${MONTH_FILTER}`, '--', this.remoteDir(env), local]);
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot sync rclone storage');
    }
  }

  async syncAll(options: StoreSyncOptions = {}): Promise<void> {
    await this.withWriteLock(() => this.syncDashboard(options));
  }

  private async syncDashboard(options: StoreSyncOptions): Promise<void> {
    try {
      const local = await prepareDataDirectory(this.root);
      await this.copyDown([
        '--filter',
        '- /constructor/**',
        '--filter',
        '- /prototype/**',
        '--filter',
        `+ /${ENV_FILTER}/${MONTH_FILTER}`,
        '--filter',
        '- **',
        '--',
        this.remotePath('data'),
        local,
      ]);
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot sync rclone storage');
    }
    if (options.includeWork === false) return;
    try {
      const work = await prepareWorkDirectory(this.root);
      await this.copyDown([
        '--filter',
        '- /constructor.json.age',
        '--filter',
        '- /prototype.json.age',
        '--filter',
        `+ /${WORK_FILTER}`,
        '--filter',
        '- **',
        '--',
        this.remotePath('work'),
        work,
      ]);
    } catch {
      const problem = 'Cannot sync rclone work results';
      if (options.warnWork === undefined) throw new TabaneError('STORAGE_FAILED', problem);
      options.warnWork(problem);
    }
  }

  async publishWork(...args: Parameters<Store['publishWork']>): Promise<boolean> {
    return this.withWriteLock((store) => store.publishWork(...args));
  }

  private async publishWorkSnapshot(env: string, ciphertext: Uint8Array): Promise<boolean> {
    const remote = this.remotePath(`work/${workFileName(env)}`);
    const local = await writeWorkFile(this.root, env, ciphertext);
    try {
      await this.command(['copyto', '--ignore-times', '--', local, remote]);
      return true;
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot publish rclone work results');
    }
  }

  async publish(env: string, _message: string, written: readonly string[]): Promise<boolean> {
    try {
      const files = z.array(monthFileNameSchema).parse(written);
      const local = envDir(this.root, env);
      const remote = this.remoteDir(env);
      const months = (await listMonthFiles(this.root, env)).filter(
        (file) => file.encrypted || this.deps.encryptedOnly !== true,
      );
      if (months.length === 0) return false;
      const include = months.flatMap((file) => ['--include', `/${basename(file.path)}`]);
      await this.command(['copy', ...include, '--', local, remote]);
      if (this.deps.encryptedOnly === true) return true;

      // Sync can pull stale plaintext back into the cache after a partial migration.
      const encrypted = new Set(
        months
          .filter((file) => file.encrypted && (file.duplicates !== undefined || files.includes(basename(file.path))))
          .map((file) => basename(file.path)),
      );
      if (encrypted.size > 0) await this.removeSupersededPlaintext(remote, encrypted);
      return true;
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot publish rclone storage');
    }
  }

  private async removeSupersededPlaintext(remote: string, encrypted: ReadonlySet<string>): Promise<void> {
    const listing = await this.command(['lsjson', '--files-only', '--', remote]);
    const present = new Set(listingSchema.parse(JSON.parse(listing)).map((file) => file.Path));
    for (const file of encrypted) {
      const plain = file.slice(0, -4);
      if (!present.has(file) || !present.has(plain)) continue;
      try {
        await this.command(['deletefile', '--', `${remote}/${plain}`]);
      } catch (error) {
        const failure = failureSchema.safeParse(error);
        if (!failure.success || !/(?:object|file) not found/.test(failure.data.stderr)) throw error;
      }
    }
  }
}

/** Creates an rclone copy backend restricted to monthly ledgers and encrypted work snapshots. */
export function createRcloneStore(config: Extract<StorageConfig, { type: 'rclone' }>, deps: StoreDeps): Store {
  return new RcloneStore(config, deps);
}
