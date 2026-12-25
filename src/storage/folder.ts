import type { CollectionStore, Store } from './store.ts';
import { writeWorkFile } from './work-files.ts';
import { withLocalWriteLock } from './write-lock.ts';

/** Leaves synchronization to the folder's existing sync client. */
export function createFolderStore(root: string, stateDir: string | undefined): Store {
  const locked: CollectionStore = {
    sync: () => Promise.resolve(),
    // The folder's sync client handles every write and deletion, including format changes.
    publish: () => Promise.resolve(false),
    publishWork: async (env, _message, ciphertext) => {
      await writeWorkFile(root, env, ciphertext);
      return false;
    },
  };
  const withWriteLock: Store['withWriteLock'] = (operation) =>
    withLocalWriteLock(root, stateDir, () => operation(locked));
  return {
    ...locked,
    root,
    syncAll: () => Promise.resolve(),
    withWriteLock,
    publishWork: (...args) => withWriteLock((store) => store.publishWork(...args)),
  };
}
