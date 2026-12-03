import type { Store } from './store.ts';

/** Leaves synchronization to the folder's existing sync client. */
export function createFolderStore(root: string): Store {
  return {
    root,
    sync: () => Promise.resolve(),
    syncAll: () => Promise.resolve(),
    // The folder's sync client handles every write and deletion, including format changes.
    publish: () => Promise.resolve(false),
  };
}
