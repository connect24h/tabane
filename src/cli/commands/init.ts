import { posix, win32 } from 'node:path';
import { z } from 'zod';
import { expandAppHome, initMachine } from '../../app/init.ts';
import { isValidTimeZone } from '../../core/time.ts';
import { idSchema } from '../../core/usage.ts';
import { ageRecipientSchema, gitBranchSchema, rcloneRemoteSchema } from '../../core/rules.ts';
import { parseInput, parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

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
      env: idSchema,
      storage: z.enum(['folder', 'git', 'rclone']),
      path,
      remote: rcloneRemoteSchema.optional(),
      branch: gitBranchSchema.optional(),
      'dashboard-key': ageRecipientSchema.optional(),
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

/** Creates this machine's configuration and prints only public keys. */
export async function initCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(
    args,
    Object.fromEntries(
      ['env', 'storage', 'path', 'remote', 'branch', 'dashboard-key', 'time-zone'].map((key) => [
        key,
        { type: 'string' },
      ]),
    ),
  );
  if (values.help) {
    io.stdout.write(
      'Usage: tabane init --env <name> --storage <folder|git|rclone> --path <dir> [--remote <name:path>] [--branch <b>] [--dashboard-key <age1...>] [--time-zone <IANA>]\nDefault time zone: the local IANA zone.\n',
    );
    return 0;
  }
  const v = parseInput(initSchema(io), values);
  const storage =
    v.storage === 'rclone'
      ? { type: 'rclone' as const, path: v.path, remote: v.remote ?? '' }
      : v.storage === 'git'
        ? { type: 'git' as const, path: v.path, ...(v.branch === undefined ? {} : { branch: v.branch }) }
        : { type: 'folder' as const, path: v.path };
  const result = await initMachine(
    {
      env: v.env,
      storage,
      timeZone: v['time-zone'],
      ...(v['dashboard-key'] === undefined ? {} : { dashboardRecipient: v['dashboard-key'] }),
    },
    io.context,
  );
  io.stdout.write(`Config: ${result.configPath}\nMachine public key: ${result.machineRecipient}\n`);
  if (result.dashboardKeyFile !== undefined) {
    io.stdout.write(
      `Dashboard public key: ${result.dashboardRecipient}\nPass --dashboard-key ${result.dashboardRecipient} to tabane init on the other machines.\n`,
    );
  }
  return 0;
}
