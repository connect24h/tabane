import { posix, win32 } from 'node:path';
import { z } from 'zod';
import { appConfigPath } from '../../app/config.ts';
import { expandAppHome, initMachine, requireMissingConfig } from '../../app/init.ts';
import { isValidTimeZone } from '../../core/time.ts';
import { displayNameSchema, idSchema } from '../../core/usage.ts';
import { ageRecipientSchema, gitBranchSchema, rcloneRemoteSchema } from '../../core/rules.ts';
import { parseInput, parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

const accountOption = z
  .string()
  .transform((text) => text.split('='))
  .pipe(z.tuple([idSchema, idSchema]));

function initSchema(io: CliIO) {
  const paths = io.context.environment.platform === 'win32' ? win32 : posix;
  const path = z
    .string()
    .min(1)
    .max(1024)
    .refine((s) => !s.includes('\0'))
    .transform((s) => expandAppHome(s, io.context))
    .refine((s) => paths.isAbsolute(s), 'must be an absolute path or start with ~/')
    .transform((s) => paths.normalize(s));
  return z
    .object({
      env: idSchema.optional(),
      'display-name': displayNameSchema.optional(),
      storage: z.enum(['folder', 'git', 'rclone']),
      path,
      remote: rcloneRemoteSchema.optional(),
      branch: gitBranchSchema.optional(),
      'dashboard-key': ageRecipientSchema.optional(),
      'source-config': z
        .string()
        .min(1)
        .max(1024)
        .refine((s) => !s.includes('\0'))
        .optional(),
      account: z
        .array(accountOption)
        .max(100)
        .refine(
          (pairs) => new Set(pairs.map(([source]) => source)).size === pairs.length,
          'use one default name per source',
        )
        .default([]),
      'time-zone': z
        .string()
        .max(64)
        .refine(isValidTimeZone, 'must be an IANA time zone')
        .default(io.context.localTimeZone),
    })
    .superRefine((v, ctx) => {
      if (v.storage === 'rclone' && v.remote === undefined)
        ctx.addIssue({ code: 'custom', path: ['remote'], message: 'is required for rclone' });
      if (v.storage !== 'rclone' && v.remote !== undefined)
        ctx.addIssue({ code: 'custom', path: ['remote'], message: 'requires --storage rclone' });
      if (v.storage !== 'git' && v.branch !== undefined)
        ctx.addIssue({ code: 'custom', path: ['branch'], message: 'requires --storage git' });
    });
}

async function promptAccountAliases(io: CliIO): Promise<Readonly<Record<string, string>>> {
  const prompt = io.prompt;
  if (prompt === undefined) return {};
  await requireMissingConfig(appConfigPath(io.context));
  io.stdout.write('Use the same account label on each machine that shares an account.\n');
  const aliases: Record<string, string> = {};
  for (const [source, name] of [
    ['claude', 'Claude'],
    ['codex', 'Codex'],
    ['agy', 'Gemini (agy)'],
  ] as const) {
    const value = (await prompt(`${name} account label (Enter to skip): `)).trim();
    if (value !== '') aliases[source] = parseInput(idSchema, value);
  }
  return aliases;
}

/** Creates this machine's configuration and prints only public keys. */
export async function initCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args, {
    ...Object.fromEntries(
      ['env', 'display-name', 'storage', 'path', 'remote', 'branch', 'dashboard-key', 'time-zone', 'source-config'].map(
        (key) => [key, { type: 'string' }],
      ),
    ),
    account: { type: 'string', multiple: true },
  });
  if (values.help) {
    io.stdout.write(
      'Usage: tabane init --storage <folder|git|rclone> --path <dir> [--env <id>] [--display-name <name>] [--remote <name:path>] [--branch <b>] [--dashboard-key <age1...>] [--time-zone <IANA>]\n' +
        '       [--account <source=label> ...] [--source-config <file>]\n' +
        'Without --env, a random env- ID is saved to config. --display-name sets a separate readable label.\n' +
        'Repeat --account for different sources. Supply a JSON sources object with --source-config for named profiles.\n' +
        'An interactive terminal asks for account labels if neither option is supplied. Default time zone: the local IANA zone.\n',
    );
    return 0;
  }
  const v = parseInput(initSchema(io), values);
  const accountAliases =
    v.account.length === 0 && v['source-config'] === undefined
      ? await promptAccountAliases(io)
      : Object.fromEntries(v.account);
  const storage =
    v.storage === 'rclone'
      ? { type: 'rclone' as const, path: v.path, remote: v.remote ?? '' }
      : v.storage === 'git'
        ? { type: 'git' as const, path: v.path, ...(v.branch === undefined ? {} : { branch: v.branch }) }
        : { type: 'folder' as const, path: v.path };
  const result = await initMachine(
    {
      ...(v.env === undefined ? {} : { env: v.env }),
      ...(v['display-name'] === undefined ? {} : { displayName: v['display-name'] }),
      storage,
      timeZone: v['time-zone'],
      accountAliases,
      ...(v['source-config'] === undefined ? {} : { sourceConfig: v['source-config'] }),
      ...(v['dashboard-key'] === undefined ? {} : { dashboardRecipient: v['dashboard-key'] }),
    },
    io.context,
  );
  io.stdout.write(`Config: ${result.configPath}\nMachine public key: ${result.machineRecipient}\n`);
  if (result.storageDirectory === 'created') io.stdout.write(`Storage directory: ${v.path} (created)\n`);
  if (result.storageDirectory === 'missing') {
    io.stderr.write(
      `Storage directory ${v.path} was not created. Make sure its parent folder exists (start the sync client), then create it before tabane doctor.\n`,
    );
  }
  if (result.dashboardKeyFile !== undefined) {
    io.stdout.write(
      `Dashboard public key: ${result.dashboardRecipient}\nPass --dashboard-key ${result.dashboardRecipient} to tabane init on the other machines.\n`,
    );
  }
  if (v['source-config'] === undefined && Object.keys(accountAliases).length === 0 && io.prompt === undefined) {
    io.stderr.write(
      'No account labels supplied. Set accountAliases before collection or use --account during setup.\n',
    );
  }
  return 0;
}
