// `tabane init`: first-time setup of one machine. Creates the machine's age key and, on the
// dashboard machine, the dashboard key, then writes a minimal config. Existing keys and configs are
// never overwritten.

import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { configDir, configPath } from '../config/paths.ts';
import { TabaneError } from '../core/errors.ts';
import { idSchema } from '../core/usage.ts';
import { isValidTimeZone } from '../core/time.ts';
import { formatIdentityFile, generateKeyPair, isRecipient } from '../crypto/age.ts';
import type { StorageConfig } from '../storage/store.ts';
import type { AppContext } from './context.ts';
import { createPrivateFile } from '../io/files.ts';
import { expandHome } from '../io/paths.ts';

/** Expands home shorthand for CLI setup while keeping io behind the app boundary. */
export function expandAppHome(value: string, ctx: AppContext): string {
  return expandHome(value, ctx.environment.homeDir, ctx.environment.platform);
}

/** Machine identity, shared storage and dashboard recipient for first-time setup. */
export interface InitOptions {
  /** This machine's pseudonym in the ledger, e.g. "laptop" */
  readonly env: string;
  readonly storage: StorageConfig;
  /** IANA zone; every machine of one ledger should use the same */
  readonly timeZone: string;
  /** The dashboard's public key (age1...). Omit on the dashboard machine to create its key here. */
  readonly dashboardRecipient?: string;
}

/** Created file locations and public recipients; private identities are never returned. */
export interface InitResult {
  readonly configPath: string;
  readonly machineKeyFile: string;
  readonly machineRecipient: string;
  /** Set when this run created the dashboard key; share this public key with the other machines */
  readonly dashboardRecipient: string;
  readonly dashboardKeyFile?: string;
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

async function requireMissingConfig(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
  }
  throw new TabaneError('CONFIG_INVALID', `${path} already exists; edit it instead of running init again`);
}

/** Validates first-time setup before creating private machine/dashboard keys and configuration. */
export async function initMachine(options: InitOptions, ctx: AppContext): Promise<InitResult> {
  if (!idSchema.safeParse(options.env).success) {
    throw new TabaneError(
      'CONFIG_INVALID',
      'env must be 1-32 characters of a-z, 0-9 and "-" (use a pseudonym, not a host name)',
    );
  }
  if (options.dashboardRecipient !== undefined && !isRecipient(options.dashboardRecipient)) {
    throw new TabaneError('CONFIG_INVALID', 'the dashboard key must be an age public key (age1...)');
  }
  if (!isValidTimeZone(options.timeZone))
    throw new TabaneError('CONFIG_INVALID', 'timeZone must be an IANA time zone such as Europe/Berlin');
  const dir = configDir(ctx.environment);
  const path = configPath(ctx.environment);
  await requireMissingConfig(path);

  const machineKeyFile = join(dir, 'machine.key');
  const machineRecipient = await createKey(machineKeyFile, `tabane machine key (${options.env})`);

  let dashboardRecipient = options.dashboardRecipient;
  let dashboardKeyFile: string | undefined;
  if (dashboardRecipient === undefined) {
    dashboardKeyFile = join(dir, 'dashboard.key');
    dashboardRecipient = await createKey(dashboardKeyFile, 'tabane dashboard key');
  }

  const config = {
    env: options.env,
    timeZone: options.timeZone,
    storage: options.storage,
    encryption: { recipients: [dashboardRecipient], identityFile: machineKeyFile },
    ...(dashboardKeyFile === undefined ? {} : { dashboard: { identityFile: dashboardKeyFile } }),
  };
  try {
    await createPrivateFile(path, `${JSON.stringify(config, null, 2)}\n`);
  } catch {
    throw new TabaneError('CONFIG_INVALID', `${path} already exists; edit it instead of running init again`);
  }

  return {
    configPath: path,
    machineKeyFile,
    machineRecipient,
    dashboardRecipient,
    ...(dashboardKeyFile === undefined ? {} : { dashboardKeyFile }),
  };
}
