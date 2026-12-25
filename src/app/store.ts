import { stateDir } from '../config/paths.ts';
import type { Config } from '../config/schema.ts';
import { openStore, type StorageConfig, type Store } from '../storage/store.ts';
import type { AppContext } from './context.ts';

/** Shown once when an encrypted ledger run reads legacy plaintext with migration enabled. */
export const PLAINTEXT_MIGRATION_WARNING =
  'Read plaintext month files with migration enabled. Set encryption.allowPlaintextMigration to false after migration.';

/** Maps the parsed config to the storage layer's own option type. */
export function storageConfigOf(config: Config): StorageConfig {
  return config.storage;
}

/**
 * Variables git, ssh and rclone need to find their programs, config, keys, agent and proxy, on POSIX and
 * Windows. Names compare case-insensitively (Windows `Path`, lowercase proxy variables).
 */
const COMMAND_VARIABLES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LANGUAGE',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
  // ssh-agent, askpass helpers and desktop keyrings used by git credential helpers
  'SSH_AUTH_SOCK',
  'SSH_ASKPASS',
  'SSH_ASKPASS_REQUIRE',
  'DISPLAY',
  'DBUS_SESSION_BUS_ADDRESS',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_SSH_VARIANT',
  'GIT_ASKPASS',
  'GIT_TERMINAL_PROMPT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_CONFIG_COUNT',
  'GIT_SSL_CAINFO',
  'GIT_SSL_CAPATH',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  // Windows
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
]);
/** Locale settings, rclone's own settings (RCLONE_CONFIG, RCLONE_CONFIG_PASS) and git config entries. */
const COMMAND_VARIABLE_PATTERN = /^(?:LC_[A-Z_]+|RCLONE_[A-Z0-9_]+|GIT_CONFIG_(?:KEY|VALUE)_\d+)$/;

/**
 * Keeps only the variables storage commands need, so API keys and tokens in the caller's environment never
 * reach git, ssh or rclone. GIT_DIR, GIT_WORK_TREE and other repository overrides are dropped too, so git
 * always works on the storage folder; command-line identity options still override any GIT_CONFIG_* entry.
 */
export function storageCommandEnvironment(
  variables: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(variables).filter((entry): entry is [string, string] => {
      const [name, value] = entry;
      const upper = name.toUpperCase();
      return value !== undefined && (COMMAND_VARIABLES.has(upper) || COMMAND_VARIABLE_PATTERN.test(upper));
    }),
  );
}

/** Opens configured storage with the caller's process runner and a reduced environment. */
export function openConfiguredStore(config: Config, ctx: AppContext): Store {
  // The git backend additionally strips identity variables; storageCommandEnvironment drops them already.
  return openStore(storageConfigOf(config), {
    run: ctx.run,
    env: storageCommandEnvironment(ctx.environment.variables),
    ...(config.storage.type === 'git' ? {} : { stateDir: stateDir(ctx.environment) }),
    encryptedOnly: config.encryption.enabled && !config.encryption.allowPlaintextMigration,
  });
}
