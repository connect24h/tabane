// Where the OpenRouter key comes from: an environment variable, or a file only its owner can read.
// The key is never part of an error message; messages name the variable or the file instead.

import { z } from 'zod';
import { TabaneError } from '../../core/errors.ts';
import { readSecretFile } from '../../io/secrets.ts';

export type OpenRouterMode = 'credits' | 'activity';

/** The environment variable each mode reads when the config names none. */
export const DEFAULT_KEY_ENV: Readonly<Record<OpenRouterMode, string>> = {
  credits: 'OPENROUTER_API_KEY',
  activity: 'OPENROUTER_MANAGEMENT_KEY',
};

/** Where to look for the key, in order. */
export interface CredentialOptions {
  /** Environment variable name, such as OPENROUTER_API_KEY */
  readonly envName: string;
  /** File holding the key (mode 600), used when the variable is unset or empty */
  readonly file?: string | undefined;
}

export interface CredentialDeps {
  /** `process.env` */
  readonly variables: Readonly<Record<string, string | undefined>>;
  /** `process.platform`; file permissions are only checked where they mean something */
  readonly platform: string;
}

/** Resolves where a configured source looks for its key, applying the default variable of its mode. */
export function credentialOptions(source: {
  readonly mode: OpenRouterMode;
  readonly keyEnv?: string | undefined;
  readonly keyFile?: string | undefined;
}): CredentialOptions {
  return { envName: source.keyEnv ?? DEFAULT_KEY_ENV[source.mode], file: source.keyFile };
}

/** Printable ASCII without spaces: any other character could split or inject an HTTP header. */
const credentialSchema = z
  .string()
  .min(8)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);

const MAX_KEY_FILE_BYTES = 4096;

function checked(value: string, where: string): string {
  const result = credentialSchema.safeParse(value.trim());
  if (!result.success) throw new TabaneError('KEY_MISSING', `The OpenRouter key in ${where} has an unexpected format`);
  return result.data;
}

/**
 * Returns the key from the environment variable, else from the file.
 * @throws TabaneError KEY_MISSING when neither holds a usable key
 * @throws TabaneError KEY_INSECURE when POSIX group or others may access the key file
 */
export async function readCredential(options: CredentialOptions, deps: CredentialDeps): Promise<string> {
  const fromEnv = deps.variables[options.envName];
  if (fromEnv !== undefined && fromEnv.trim() !== '') return checked(fromEnv, `$${options.envName}`);

  if (options.file === undefined) {
    throw new TabaneError(
      'KEY_MISSING',
      `Set ${options.envName} or sources.openrouter.keyFile to read OpenRouter usage`,
    );
  }
  const text = await readSecretFile(options.file, deps.platform, MAX_KEY_FILE_BYTES);
  return checked(text, options.file);
}

/** Replaces every occurrence of the key in a message, as a last line of defence for error text. */
export function redact(message: string, key: string): string {
  return key === '' ? message : message.split(key).join('[redacted]');
}
