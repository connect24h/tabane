// `tabane init`: first-time setup of one machine. Creates the machine's age key and, on the
// dashboard machine, the dashboard key, then writes a minimal config. Existing keys and configs are
// never overwritten.

import { lstat, mkdir, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { parseConfig } from '../config/load.ts';
import { configPath } from '../config/paths.ts';
import { TabaneError } from '../core/errors.ts';
import { displayNameSchema, idSchema } from '../core/usage.ts';
import { isValidTimeZone } from '../core/time.ts';
import { formatIdentityFile, generateKeyPair, isRecipient } from '../crypto/age.ts';
import type { StorageConfig } from '../storage/store.ts';
import type { AppContext } from './context.ts';
import { createPrivateFile, readBoundedTextFile } from '../io/files.ts';
import { expandHome } from '../io/paths.ts';

/** Expands home shorthand for CLI setup while keeping io behind the app boundary. */
export function expandAppHome(value: string, ctx: AppContext): string {
  return expandHome(value, ctx.environment.homeDir, ctx.environment.platform);
}

/** Machine identity, shared storage and dashboard recipient for first-time setup. */
export interface InitOptions {
  /** This machine's pseudonym in the ledger, e.g. "laptop" */
  readonly env?: string;
  /** Human-readable label, independent of the ledger environment ID. */
  readonly displayName?: string;
  readonly storage: StorageConfig;
  /** IANA zone; every machine of one ledger should use the same */
  readonly timeZone: string;
  /** The dashboard's public key (age1...). Omit on the dashboard machine to create its key here. */
  readonly dashboardRecipient?: string;
  /** One confirmed name per source for otherwise unlabelled readings. */
  readonly accountAliases?: Readonly<Record<string, string>>;
  /** Optional JSON file containing the sources configuration object and named profiles. */
  readonly sourceConfig?: string;
}

/** Created file locations and public recipients; private identities are never returned. */
export interface InitResult {
  readonly configPath: string;
  readonly machineKeyFile: string;
  readonly machineRecipient: string;
  /** Set when this run created the dashboard key; share this public key with the other machines */
  readonly dashboardRecipient: string;
  readonly dashboardKeyFile?: string;
  /**
   * `created` when init made the folder or rclone staging directory, `missing` when it could not (for
   * example, the synced folder's parent is not present yet). Unset for git storage or an existing path.
   */
  readonly storageDirectory?: 'created' | 'missing';
}

async function createKey(path: string, label: string): Promise<string> {
  const pair = await generateKeyPair();
  try {
    await createPrivateFile(path, formatIdentityFile(pair, label));
  } catch {
    throw new TabaneError(
      'CONFIG_INVALID',
      `${path} already exists or cannot be written; tabane never overwrites keys`,
    );
  }
  return pair.recipient;
}

/**
 * Creates the local storage directory so `tabane doctor` passes right after setup. A synced folder is
 * created only inside an existing parent, so a sync client that is not set up yet never finds a plain
 * local folder in its place. The rclone staging directory is purely local and gets its parents. Git
 * storage is left to the clone, and an existing directory keeps its mode.
 */
async function prepareStorageDirectory(storage: StorageConfig): Promise<'created' | 'missing' | undefined> {
  if (storage.type === 'git') return undefined;
  try {
    if (storage.type === 'rclone') {
      return (await mkdir(storage.path, { recursive: true, mode: 0o700 })) === undefined ? undefined : 'created';
    }
    await mkdir(storage.path, { mode: 0o700 });
    return 'created';
  } catch (error) {
    // An existing entry is left for doctor to check; anything else is reported as not created.
    return error instanceof Error && 'code' in error && error.code === 'EEXIST' ? undefined : 'missing';
  }
}

/** Rejects setup when this machine already has a configuration. */
export async function requireMissingConfig(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
  }
  throw new TabaneError('CONFIG_INVALID', `${path} already exists; edit it instead of running init again`);
}

async function readSourceConfig(path: string, ctx: AppContext): Promise<unknown> {
  try {
    const contents = await readBoundedTextFile(expandAppHome(path, ctx), ctx.environment.platform, 1024 * 1024);
    return JSON.parse(contents.replace(/^\uFEFF/, '')) as unknown;
  } catch {
    throw new TabaneError('CONFIG_INVALID', 'Cannot read --source-config as a JSON sources configuration');
  }
}

/** Validates first-time setup before creating private machine/dashboard keys and configuration. */
export async function initMachine(options: InitOptions, ctx: AppContext): Promise<InitResult> {
  const env = options.env ?? `env-${randomBytes(8).toString('hex')}`;
  if (!idSchema.safeParse(env).success) {
    throw new TabaneError(
      'CONFIG_INVALID',
      'env must be 1-32 characters of a-z, 0-9 and "-" (use a pseudonym, not a host name)',
    );
  }
  const displayName = options.displayName === undefined ? undefined : displayNameSchema.safeParse(options.displayName);
  if (displayName !== undefined && !displayName.success) {
    throw new TabaneError('CONFIG_INVALID', 'displayName must be 1-48 characters without control characters');
  }
  if (options.dashboardRecipient !== undefined && !isRecipient(options.dashboardRecipient)) {
    throw new TabaneError('CONFIG_INVALID', 'the dashboard key must be an age public key (age1...)');
  }
  if (!isValidTimeZone(options.timeZone))
    throw new TabaneError('CONFIG_INVALID', 'timeZone must be an IANA time zone such as Europe/Berlin');
  const path = configPath(ctx.environment);
  await requireMissingConfig(path);
  const baseConfig = {
    env,
    ...(displayName === undefined ? {} : { displayName: displayName.data }),
    timeZone: options.timeZone,
    storage: options.storage,
    ...(options.accountAliases !== undefined && Object.keys(options.accountAliases).length > 0
      ? { accountAliases: { [env]: options.accountAliases } }
      : {}),
    ...(options.sourceConfig === undefined ? {} : { sources: await readSourceConfig(options.sourceConfig, ctx) }),
  };
  try {
    parseConfig(
      { ...baseConfig, encryption: { enabled: false } },
      { ...ctx.environment, localTimeZone: ctx.localTimeZone },
    );
  } catch (error) {
    if (options.sourceConfig === undefined || !(error instanceof TabaneError) || error.code !== 'CONFIG_INVALID') {
      throw error;
    }
    // Issue messages and paths can contain arbitrary strings from the imported document.
    throw new TabaneError('CONFIG_INVALID', 'Invalid --source-config; expected a supported sources configuration');
  }

  return createInitialFiles(path, { ...options, env }, baseConfig);
}

async function createInitialFiles(
  path: string,
  options: InitOptions & { readonly env: string },
  baseConfig: object,
): Promise<InitResult> {
  const dir = dirname(path);
  const machineKeyFile = join(dir, 'machine.key');
  const createdKeys: string[] = [];
  try {
    const machineRecipient = await createKey(machineKeyFile, `tabane machine key (${options.env})`);
    createdKeys.push(machineKeyFile);

    let dashboardRecipient = options.dashboardRecipient;
    let dashboardKeyFile: string | undefined;
    if (dashboardRecipient === undefined) {
      dashboardKeyFile = join(dir, 'dashboard.key');
      dashboardRecipient = await createKey(dashboardKeyFile, 'tabane dashboard key');
      createdKeys.push(dashboardKeyFile);
    }

    const config = {
      ...baseConfig,
      encryption: { recipients: [dashboardRecipient], identityFile: machineKeyFile },
      ...(dashboardKeyFile === undefined ? {} : { dashboard: { identityFile: dashboardKeyFile } }),
    };
    try {
      await createPrivateFile(path, `${JSON.stringify(config, null, 2)}\n`);
    } catch (error) {
      const message =
        error instanceof Error && 'code' in error && error.code === 'EEXIST'
          ? `${path} already exists; edit it instead of running init again`
          : `Cannot write configuration at ${path}`;
      throw new TabaneError('CONFIG_INVALID', message);
    }
    const storageDirectory = await prepareStorageDirectory(options.storage);
    return {
      configPath: path,
      machineKeyFile,
      machineRecipient,
      dashboardRecipient,
      ...(dashboardKeyFile === undefined ? {} : { dashboardKeyFile }),
      ...(storageDirectory === undefined ? {} : { storageDirectory }),
    };
  } catch (error) {
    // Keep the exclusive machine key in place until all other keys have been rolled back.
    const failedKeys: string[] = [];
    for (const key of createdKeys.reverse()) {
      await rm(key, { force: true }).catch(() => {
        failedKeys.push(key);
      });
    }
    if (failedKeys.length > 0) throw new TabaneError('CONFIG_INVALID', 'Cannot remove all keys created by init');
    throw error;
  }
}
