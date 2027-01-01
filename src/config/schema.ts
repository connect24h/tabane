// The schema of config.json. The file holds no secrets: keys and webhook URLs live in separate
// files (mode 600) or environment variables, and the config only names them.
//
// The schema is built by a factory because two values depend on the machine: `~/` in paths
// expands to the injected home directory, and a missing timeZone defaults to the injected local
// zone. scripts/generate-schemas.ts builds it with placeholder values to describe the input shape.

import { z } from 'zod';
import { COLLECTION_HEARTBEAT_HOURS } from '../core/ledger/merge.ts';
import { isValidTimeZone } from '../core/time.ts';
import { displayNameSchema, idSchema } from '../core/usage.ts';
import { ageRecipientSchema, gitBranchSchema, isSafeDashboardHref, rcloneRemoteSchema } from '../core/rules.ts';
import { expandHome, pathModule } from '../io/paths.ts';

/** What the config schema needs from the machine. */
export interface ConfigSchemaDeps {
  /** `process.platform`; decides which paths count as absolute */
  readonly platform: string;
  readonly homeDir: string;
  /** The machine's IANA zone, used when the config has no timeZone. Invalid values fall back to UTC. */
  readonly localTimeZone: string;
}

/** Environment variable names that may hold a credential, such as OPENROUTER_API_KEY. */
export const envVarNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'must be an environment variable name such as OPENROUTER_API_KEY');

/** Upper bounds keep a mistaken or hostile config from making tabane do unbounded work. */
const MAX_CUSTOM_SOURCES = 100;
const MAX_PLUGINS = 50;
const MAX_RECIPIENTS = 20;

/** Builds the config schema. The parsed output has absolute, normalized paths and all defaults filled in. */
export function createConfigSchema(deps: ConfigSchemaDeps) {
  const path = pathModule(deps.platform);
  const localTimeZone = isValidTimeZone(deps.localTimeZone) ? deps.localTimeZone : 'UTC';

  const pathSchema = z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => !value.includes('\0'), 'must not contain NUL characters')
    .transform((value) => expandHome(value, deps.homeDir, deps.platform))
    .refine((value) => path.isAbsolute(value), 'must be an absolute path or start with ~/')
    .transform((value) => path.normalize(value));

  const builtinSourceSchema = z
    .union([
      z.boolean(),
      z.strictObject({
        enabled: z.boolean().default(true),
        /** Overrides the directory the CLI writes its logs to */
        dir: pathSchema.optional(),
      }),
    ])
    .optional()
    .transform((value) => (typeof value === 'object' ? value : { enabled: value ?? true }))
    .readonly();

  const uniqueAccountNames = (accounts: readonly { name: string }[]) =>
    new Set(accounts.map(({ name }) => name)).size === accounts.length;
  const exclusiveAccountOptions = ({ account, accounts }: { account?: string | undefined; accounts?: unknown }) =>
    account === undefined || accounts === undefined;
  const accountOptions = { path: ['accounts'], error: 'cannot be used together with account' };
  // Each profile names its own paths; parent paths would be silently ignored.
  const exclusiveParentPaths = (value: {
    accounts?: unknown;
    dir?: string | undefined;
    snapshot?: string | undefined;
  }) => value.accounts === undefined || (value.dir === undefined && value.snapshot === undefined);
  const parentPathOptions = (fields: string) => ({
    path: ['accounts'],
    error: `set ${fields} on each account profile when using accounts`,
  });
  const exclusiveWithAccounts = (fields: readonly string[]) => ({
    not: { anyOf: fields.map((field) => ({ required: [field, 'accounts'] })) },
  });

  const claudeAccountSchema = z.strictObject({
    name: idSchema,
    dir: pathSchema.optional(),
    snapshot: pathSchema.optional(),
  });
  const codexAccountSchema = z.strictObject({ name: idSchema, dir: pathSchema.optional() });
  const agyAccountSchema = z.strictObject({
    name: idSchema,
    dir: pathSchema.optional(),
    snapshot: pathSchema.optional(),
  });

  const agySourceSchema = z
    .union([
      z.boolean(),
      z
        .strictObject({
          enabled: z.boolean().default(true),
          dir: pathSchema.optional(),
          /** A quota snapshot file written by a status-line script or `agy usage --json` */
          snapshot: pathSchema.optional(),
          account: idSchema.optional(),
          accounts: z
            .array(agyAccountSchema)
            .min(1)
            .max(20)
            .refine(uniqueAccountNames, 'account names must be unique')
            .optional(),
        })
        .refine(exclusiveAccountOptions, accountOptions)
        .refine(exclusiveParentPaths, parentPathOptions('dir and snapshot'))
        .meta(exclusiveWithAccounts(['account', 'dir', 'snapshot'])),
    ])
    .optional()
    .transform((value) => (typeof value === 'object' ? value : { enabled: value ?? true }))
    .readonly();

  const claudeSourceSchema = z
    .union([
      z.boolean(),
      z
        .strictObject({
          enabled: z.boolean().default(true),
          dir: pathSchema.optional(),
          /** A rate-limit snapshot file written by a status-line script */
          snapshot: pathSchema.optional(),
          account: idSchema.optional(),
          accounts: z
            .array(claudeAccountSchema)
            .min(1)
            .max(20)
            .refine(uniqueAccountNames, 'account names must be unique')
            .optional(),
        })
        .refine(exclusiveAccountOptions, accountOptions)
        .refine(exclusiveParentPaths, parentPathOptions('dir and snapshot'))
        .meta(exclusiveWithAccounts(['account', 'dir', 'snapshot'])),
    ])
    .optional()
    .transform((value) => (typeof value === 'object' ? value : { enabled: value ?? true }))
    .readonly();

  const codexSourceSchema = z
    .union([
      z.boolean(),
      z
        .strictObject({
          enabled: z.boolean().default(true),
          dir: pathSchema.optional(),
          account: idSchema.optional(),
          accounts: z
            .array(codexAccountSchema)
            .min(1)
            .max(20)
            .refine(uniqueAccountNames, 'account names must be unique')
            .optional(),
        })
        .refine(exclusiveAccountOptions, accountOptions)
        .refine(exclusiveParentPaths, parentPathOptions('dir'))
        .meta(exclusiveWithAccounts(['account', 'dir'])),
    ])
    .optional()
    .transform((value) => (typeof value === 'object' ? value : { enabled: value ?? true }))
    .readonly();

  const openRouterObjectSchema = z.strictObject({
    enabled: z.boolean().default(true),
    /** "credits": spend only, with a normal key. "activity": daily tokens per model, needs a management key. */
    mode: z.enum(['credits', 'activity']).default('credits'),
    /**
     * activity mode: the ledger day of a reported UTC day. "utc-noon" files it where 12:00 UTC falls in
     * the ledger's zone (the next date in UTC+12 and later); "reported" files it under the reported date.
     */
    activityDay: z.enum(['utc-noon', 'reported']).default('utc-noon'),
    /** Environment variable holding the key. The source picks a default name per mode when unset. */
    keyEnv: envVarNameSchema.optional(),
    /** File holding the key (mode 600). Used when the environment variable is not set. */
    keyFile: pathSchema.optional(),
  });
  type OpenRouterSourceConfig = z.output<typeof openRouterObjectSchema>;

  // OpenRouter is opt-in: unlike the CLI sources it calls a remote API with a credential.
  const openRouterSchema = z
    .union([z.boolean(), openRouterObjectSchema])
    .optional()
    .transform((value): OpenRouterSourceConfig => {
      if (typeof value === 'object') return value;
      return { enabled: value === true, mode: 'credits', activityDay: 'utc-noon' };
    })
    .readonly();

  const storageSchema = z
    .discriminatedUnion('type', [
      z.strictObject({ type: z.literal('folder'), path: pathSchema }).readonly(),
      z.strictObject({ type: z.literal('git'), path: pathSchema, branch: gitBranchSchema.optional() }).readonly(),
      z.strictObject({ type: z.literal('rclone'), path: pathSchema, remote: rcloneRemoteSchema }).readonly(),
    ])
    .readonly();

  const encryptionInputSchema = z.strictObject({
    /** Set to false to store plain JSON. Encryption is on unless this is stated explicitly. */
    enabled: z.boolean().default(true),
    /** Temporarily trust legacy plaintext month files during migration. */
    allowPlaintextMigration: z.boolean().default(false),
    recipients: z.array(ageRecipientSchema).min(1).max(MAX_RECIPIENTS).optional(),
    /** This machine's age identity file (mode 600) */
    identityFile: pathSchema.optional(),
  });

  type EncryptionConfig =
    | {
        readonly enabled: true;
        readonly recipients: readonly string[];
        readonly identityFile: string;
        readonly allowPlaintextMigration: boolean;
      }
    | { readonly enabled: false };

  const encryptionSchema = encryptionInputSchema.transform((value, ctx): EncryptionConfig => {
    if (!value.enabled) return { enabled: false };
    if (value.recipients === undefined || value.identityFile === undefined) {
      if (value.recipients === undefined)
        ctx.addIssue({ code: 'custom', path: ['recipients'], message: 'is required while encryption is enabled' });
      if (value.identityFile === undefined)
        ctx.addIssue({ code: 'custom', path: ['identityFile'], message: 'is required while encryption is enabled' });
      return z.NEVER;
    }
    return {
      enabled: true,
      recipients: value.recipients,
      identityFile: value.identityFile,
      allowPlaintextMigration: value.allowPlaintextMigration,
    };
  });

  // The strict alternatives also express mutually exclusive token references in JSON Schema.
  const slackChannel = z
    .string()
    .max(80)
    .regex(/^(?:[CGD][A-Z0-9]{6,}|#[a-z0-9_-]+)$/, 'must be a Slack channel ID or #name');
  const agmsgName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'must be an agmsg name');
  const agmsgScript = z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => path.isAbsolute(value) || value.startsWith('~/'), 'must be an absolute path or start with ~/')
    .meta({ pattern: String.raw`^(?:~/|/|\\|[A-Za-z]:[/\\])` })
    .pipe(pathSchema)
    .prefault('~/.agents/skills/agmsg/scripts/send.sh');
  const herdrBin = z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => !value.includes('\0') && path.isAbsolute(value), 'must be an absolute path')
    .meta({ pattern: String.raw`^(?:/|\\|[A-Za-z]:[/\\])` })
    .transform((value) => path.normalize(value));

  return z
    .strictObject({
      /** Lets editors find the JSON Schema; ignored by tabane */
      $schema: z.string().max(1024).optional(),
      /** This machine's name in the ledger. Use a pseudonym, not a host name. */
      env: idSchema,
      displayName: displayNameSchema.optional(),
      timeZone: z
        .string()
        .max(64)
        .refine(isValidTimeZone, 'must be an IANA time zone such as Europe/Berlin')
        .optional()
        .transform((value) => value ?? localTimeZone),
      storage: storageSchema,
      encryption: encryptionSchema,
      sources: z
        .strictObject({
          claude: claudeSourceSchema,
          codex: codexSourceSchema,
          agy: agySourceSchema,
          grok: builtinSourceSchema,
          openrouter: openRouterSchema,
          herdr: z
            .strictObject({ enabled: z.boolean().default(false), bin: herdrBin.optional() })
            .prefault({})
            .readonly(),
        })
        .prefault({})
        .readonly(),
      /** Environment -> source -> confirmed account pseudonym for otherwise unlabelled quota observations. */
      accountAliases: z.record(idSchema, z.record(idSchema, idSchema).readonly()).readonly().default({}),
      /** Declarative source definition files. They never run code. */
      customSources: z.array(pathSchema).max(MAX_CUSTOM_SOURCES).readonly().default([]),
      /** Local code plugins (ES modules). Only files listed here are ever loaded. */
      plugins: z.array(pathSchema).max(MAX_PLUGINS).readonly().default([]),
      goals: z
        .strictObject({
          cautionPercent: z.number().min(1).max(100).optional(),
          warnPercent: z.number().min(1).max(100).default(90),
          /** source id -> monthly budget in USD */
          monthlyBudgetUsd: z.record(idSchema, z.number().positive()).readonly().default({}),
        })
        .prefault({})
        .refine(({ cautionPercent, warnPercent }) => cautionPercent === undefined || cautionPercent < warnPercent, {
          path: ['cautionPercent'],
          error: 'must be lower than goals.warnPercent',
        })
        .transform((goals) => {
          const cautionPercent = goals.cautionPercent ?? Math.min(70, goals.warnPercent);
          return { ...goals, cautionPercent: cautionPercent < goals.warnPercent ? cautionPercent : null };
        })
        .readonly(),
      notify: z
        .strictObject({
          desktop: z.boolean().default(false),
          /** File (mode 600) holding the webhook URL; the URL itself is a secret */
          webhookUrlFile: pathSchema.optional(),
          herdr: z.union([z.literal(true), z.strictObject({ bin: herdrBin.optional() }).readonly()]).optional(),
          agmsg: z
            .strictObject({ team: agmsgName, from: agmsgName, to: agmsgName, sendScript: agmsgScript })
            .readonly()
            .optional(),
          slack: z
            .union([
              z.strictObject({
                botTokenFile: pathSchema,
                channel: slackChannel,
              }),
              z.strictObject({
                botTokenEnv: envVarNameSchema,
                channel: slackChannel,
              }),
            ])
            .readonly()
            .optional(),
        })
        .prefault({})
        .readonly(),
      collect: z
        .strictObject({
          /** Hours an idle collect waits before refreshing its collection timestamp; 0 refreshes on every run. */
          heartbeatHours: z
            .number()
            .min(0)
            .max(24 * 90)
            .default(COLLECTION_HEARTBEAT_HOURS),
        })
        .prefault({})
        .readonly(),
      dashboard: z
        .strictObject({
          lang: z.enum(['en', 'ja']).default('en'),
          defaultTheme: z.enum(['system', 'dark', 'light']).default('system'),
          links: z
            .array(
              z.strictObject({
                label: z.string().min(1).max(40),
                href: z.string().min(1).max(256).refine(isSafeDashboardHref, 'must be a relative path or HTTP(S) URL'),
              }),
            )
            .max(6)
            .readonly()
            .default([]),
          staleCollectHours: z
            .number()
            .min(1)
            .max(24 * 90)
            .default(26),
          /** The dashboard's age identity file (mode 600), used by `tabane serve` and `build` */
          identityFile: pathSchema.optional(),
        })
        .prefault({})
        .readonly(),
    })
    .readonly();
}

/** A parsed config: absolute paths, defaults filled in, read-only. */
export type Config = z.output<ReturnType<typeof createConfigSchema>>;
