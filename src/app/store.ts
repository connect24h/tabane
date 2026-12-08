import type { Config } from '../config/schema.ts';
import { openStore, type StorageConfig, type Store } from '../storage/store.ts';
import type { AppContext } from './context.ts';

/** Maps the parsed config to the storage layer's own option type. */
export function storageConfigOf(config: Config): StorageConfig {
  return config.storage;
}

/** Opens configured storage with the caller's process runner and environment. */
export function openConfiguredStore(config: Config, ctx: AppContext): Store {
  // git needs HOME, PATH and SSH_AUTH_SOCK to push; the git backend strips identity variables itself.
  return openStore(storageConfigOf(config), {
    run: ctx.run,
    env: ctx.environment.variables,
    encryptedOnly: config.encryption.enabled && !config.encryption.allowPlaintextMigration,
  });
}
