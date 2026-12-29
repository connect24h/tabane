import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { appConfigPath, loadAppConfig } from '../../app/config.ts';
import { localStatus } from '../../app/status.ts';
import { errorMessage } from '../../core/errors.ts';
import { parseOptions } from '../args.ts';
import { printError } from '../errors.ts';
import type { CliIO } from '../io.ts';
import { unreadableDatabaseWarnings } from './collect.ts';

/** Applies the rule used when reading keys and secrets: no access for group or others (600 and 400 both pass). */
async function checkPrivateFile(path: string, label: string, problem: 'fail' | 'warn', io: CliIO): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile() || (io.context.environment.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
      io.stdout.write(`${problem}  ${label} ${path}: expected a regular file that only you can access (chmod 600)\n`);
      return false;
    }
    io.stdout.write(`ok  ${label} ${path}\n`);
    return true;
  } catch {
    io.stdout.write(`${problem}  ${label} ${path}: missing or unreadable\n`);
    return false;
  }
}

/** Checks the configuration, private keys, storage access and local source readings. */
export async function doctorCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args);
  if (values.help) {
    io.stdout.write(
      'Usage: tabane doctor\nCheck config, key and notification secret permissions, writable storage and source readings.\n',
    );
    return 0;
  }
  let config;
  try {
    config = await loadAppConfig(io.context);
  } catch (error) {
    io.stdout.write('fail  config\n');
    printError(error, io);
    return 1;
  }
  io.stdout.write(`ok  config ${appConfigPath(io.context)}\n`);
  let failed = false;
  const keys = [
    ...new Set([
      ...(config.encryption.enabled ? [config.encryption.identityFile] : []),
      ...(config.dashboard.identityFile === undefined ? [] : [config.dashboard.identityFile]),
    ]),
  ];
  for (const key of keys) if (!(await checkPrivateFile(key, 'key', 'fail', io))) failed = true;
  if (keys.length === 0) io.stdout.write('warn  keys: no identity files configured\n');
  // Notification secrets only affect watch, so their problems are warnings.
  if (config.notify.webhookUrlFile !== undefined) {
    await checkPrivateFile(config.notify.webhookUrlFile, 'webhook', 'warn', io);
  }
  const slack = config.notify.slack;
  if (slack !== undefined && 'botTokenFile' in slack)
    await checkPrivateFile(slack.botTokenFile, 'slack token', 'warn', io);
  try {
    if (!(await stat(config.storage.path)).isDirectory()) throw new Error('not a directory');
    await access(config.storage.path, constants.W_OK);
    io.stdout.write(`ok  storage ${config.storage.path}\n`);
  } catch {
    io.stdout.write(`fail  storage ${config.storage.path}: directory must exist and be writable\n`);
    failed = true;
  }
  try {
    const status = await localStatus(config, io.context);
    const warnings = [...status.failures, ...unreadableDatabaseWarnings(status.unreadableDatabases)];
    for (const warning of warnings) io.stdout.write(`warn  source ${warning}\n`);
    if (warnings.length === 0) io.stdout.write('ok  sources: all enabled sources read without error\n');
  } catch (error) {
    io.stdout.write(`fail  sources: ${errorMessage(error)}\n`);
    failed = true;
  }
  return failed ? 1 : 0;
}
