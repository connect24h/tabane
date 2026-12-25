import { createFolderStore } from './folder.ts';
import { createGitStore } from './git.ts';
import { createRcloneStore } from './rclone.ts';
import type { WriteLockDeps } from './write-lock.ts';

/** Storage operations for collection on a single machine. */
export interface CollectionStore {
  sync(env: string): Promise<void>;
  /** Publishes changes; written contains month filenames (including their format) from this run. */
  publish(env: string, message: string, written: readonly string[], warn?: (problem: string) => void): Promise<boolean>;
  /** Replaces and publishes this environment's encrypted work snapshot. */
  publishWork(env: string, message: string, ciphertext: Uint8Array): Promise<boolean>;
}

/** Dashboard sync options for work snapshots alongside the monthly ledgers. */
export interface StoreSyncOptions {
  readonly includeWork?: boolean;
  readonly warnWork?: (problem: string) => void;
}

/** A local data root with optional synchronization to user-owned storage. */
export interface Store extends CollectionStore {
  readonly root: string;
  /** Pulls months and work snapshots for dashboard reads. */
  syncAll(options?: StoreSyncOptions): Promise<void>;
  /** Holds the storage lock for the callback. Use the supplied store for operations inside it. */
  withWriteLock<T>(operation: (store: CollectionStore) => Promise<T>): Promise<T>;
}

/** Parsed configuration supplied by the app layer. */
export type StorageConfig =
  | { readonly type: 'folder'; readonly path: string }
  | { readonly type: 'git'; readonly path: string; readonly branch?: string | undefined }
  | { readonly type: 'rclone'; readonly path: string; readonly remote: string };

/** Process and state-directory dependencies for storage backends. */
export interface StoreDeps {
  readonly gitLock?: Partial<WriteLockDeps>;
  /** The caller's state directory for locks shared by the folder and rclone backends. */
  readonly stateDir?: string;
  /** Excludes plaintext months from publication unless a format migration is requested. */
  readonly encryptedOnly?: boolean;
  /** Both command backends receive this environment (empty when omitted); git removes identity overrides. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly run: (
    cmd: string,
    args: readonly string[],
    options: { readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>> },
  ) => Promise<{ readonly stdout: string }>;
}

/** Opens a backend without running commands or changing the local directory. */
export function openStore(config: StorageConfig, deps: StoreDeps): Store {
  switch (config.type) {
    case 'folder':
      return createFolderStore(config.path, deps.stateDir);
    case 'git':
      return createGitStore(config, deps);
    case 'rclone':
      return createRcloneStore(config, deps);
    default:
      config satisfies never;
      throw new Error('Unsupported storage configuration');
  }
}
