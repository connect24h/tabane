import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';
import { rcloneRemoteSchema } from '../core/rules.ts';
import { envDir, monthFileNameSchema } from './month-files.ts';
import type { StorageConfig, Store, StoreDeps } from './store.ts';

const failureSchema = z.object({ stderr: z.string() });
const outputSchema = z.object({ stdout: z.string() });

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
    return `${this.remote}${this.remote.endsWith(':') ? '' : '/'}data/${env}`;
  }

  private async command(args: readonly string[]): Promise<void> {
    const parsed = outputSchema.safeParse(await this.deps.run('rclone', args, { env: this.deps.env ?? {} }));
    if (!parsed.success) throw new TabaneError('STORAGE_FAILED', 'Invalid rclone command response');
  }

  async sync(env: string): Promise<void> {
    try {
      const local = envDir(this.root, env);
      await prepareDataDirectory(this.root);
      await createDirectory(local);
      try {
        await this.command(['copy', '--update', '--exclude', '.tabane-*.tmp', '--', this.remoteDir(env), local]);
      } catch (error) {
        const failure = failureSchema.safeParse(error);
        if (!failure.success || !failure.data.stderr.includes('directory not found')) throw error;
      }
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot sync rclone storage');
    }
  }

  async syncAll(): Promise<void> {
    try {
      const local = await prepareDataDirectory(this.root);
      const remote = `${this.remote}${this.remote.endsWith(':') ? '' : '/'}data`;
      try {
        await this.command(['copy', '--update', '--exclude', '.tabane-*.tmp', '--', remote, local]);
      } catch (error) {
        const failure = failureSchema.safeParse(error);
        if (!failure.success || !failure.data.stderr.includes('directory not found')) throw error;
      }
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot sync rclone storage');
    }
  }

  async publish(env: string, _message: string, written: readonly string[]): Promise<boolean> {
    try {
      const files = z.array(monthFileNameSchema).parse(written);
      await this.command(['copy', '--exclude', '.tabane-*.tmp', '--', envDir(this.root, env), this.remoteDir(env)]);
      for (const file of files.filter((name) => name.endsWith('.json.age'))) {
        try {
          await this.command(['deletefile', '--', `${this.remoteDir(env)}/${file.slice(0, -4)}`]);
        } catch (error) {
          const failure = failureSchema.safeParse(error);
          if (!failure.success || !/(?:object|file) not found/.test(failure.data.stderr)) throw error;
        }
      }
      return true;
    } catch {
      throw new TabaneError('STORAGE_FAILED', 'Cannot publish rclone storage');
    }
  }
}

/** Creates an rclone copy backend, excluding unfinished atomic writes from uploads. */
export function createRcloneStore(config: Extract<StorageConfig, { type: 'rclone' }>, deps: StoreDeps): Store {
  return new RcloneStore(config, deps);
}
