import type { Store } from './store.ts';
import { writeWorkFile } from './work-files.ts';
import { withLocalWriteLock } from './write-lock.ts';

/** Leaves synchronization to the folder's existing sync client. */
export function createFolderStore(root: string): Store {
  const store: Store = {
    root,
    withWriteLock: (operation) => withLocalWriteLock(root, () => operation(store)),
    sync: () => Promise.resolve(),
    syncAll: () => Promise.resolve(),
    // The folder's sync client handles every write and deletion, including format changes.
    publish: () => Promise.resolve(false),
    publishWork: async (env, _message, ciphertext) => {
      await writeWorkFile(root, env, ciphertext);
      return false;
    },
  };
  return store;
}
