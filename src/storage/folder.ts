import type { Store } from './store.ts';
import { writeWorkFile } from './work-files.ts';

/** Leaves synchronization to the folder's existing sync client. */
export function createFolderStore(root: string): Store {
  return {
    root,
    sync: () => Promise.resolve(),
    syncAll: () => Promise.resolve(),
    // The folder's sync client handles every write and deletion, including format changes.
    publish: () => Promise.resolve(false),
    publishWork: async (env, _message, ciphertext) => {
      await writeWorkFile(root, env, ciphertext);
      return false;
    },
  };
}
