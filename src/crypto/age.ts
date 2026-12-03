import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';
import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';
import { ageRecipientSchema } from '../core/rules.ts';

/** An age X25519 secret identity and its public recipient. */
export interface KeyPair {
  readonly identity: string;
  readonly recipient: string;
}

const identitySchema = z
  .string()
  .regex(/^AGE-SECRET-KEY-1[023456789ACDEFGHJKLMNPQRSTUVWXYZ]{58}$/)
  .refine((value) => {
    try {
      new Decrypter().addIdentity(value);
      return true;
    } catch {
      return false;
    }
  });

/** Checks an X25519 recipient, including its Bech32 checksum. */
export function isRecipient(value: unknown): value is string {
  return ageRecipientSchema.safeParse(value).success;
}

/** Checks an X25519 identity, including its Bech32 checksum. */
export function isIdentity(value: unknown): value is string {
  return identitySchema.safeParse(value).success;
}

/** Generates an X25519 pair compatible with the age command-line tool. */
export async function generateKeyPair(): Promise<KeyPair> {
  const identity = await generateX25519Identity();
  return { identity, recipient: await recipientOf(identity) };
}

/** Derives the public recipient without including the identity in failures. */
export async function recipientOf(identity: string): Promise<string> {
  if (!isIdentity(identity)) throw new TabaneError('KEY_MISSING', 'Invalid X25519 identity');
  return identityToRecipient(identity);
}

/** Encrypts UTF-8 text for one or more unique X25519 recipients. */
export async function encrypt(text: string, recipients: readonly string[]): Promise<Uint8Array> {
  if (recipients.length === 0 || !recipients.every(isRecipient)) {
    throw new TabaneError('KEY_MISSING', 'At least one valid X25519 recipient is required');
  }
  try {
    const encrypter = new Encrypter();
    for (const recipient of new Set(recipients)) encrypter.addRecipient(recipient);
    return await encrypter.encrypt(text);
  } catch {
    throw new TabaneError('KEY_MISSING', 'Cannot encrypt with the supplied recipients');
  }
}

/** Decrypts UTF-8 text with any supplied X25519 identity. */
export async function decrypt(bytes: Uint8Array, identities: readonly string[]): Promise<string> {
  if (identities.length === 0 || !identities.every(isIdentity)) {
    throw new TabaneError('KEY_MISSING', 'At least one valid X25519 identity is required');
  }
  try {
    const decrypter = new Decrypter();
    for (const identity of new Set(identities)) decrypter.addIdentity(identity);
    return await decrypter.decrypt(bytes, 'text');
  } catch {
    throw new TabaneError('KEY_MISSING', 'Cannot decrypt with the supplied identities');
  }
}

/** Parses age identity files, rejecting unsupported or damaged non-comment lines. */
export function parseIdentityFile(text: string): readonly string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  const parsed = z.array(identitySchema).readonly().safeParse(lines);
  if (!parsed.success) throw new TabaneError('KEY_MISSING', 'Invalid identity file');
  return parsed.data;
}

/** Formats an age identity file, keeping every line of the label inside comments. */
export function formatIdentityFile(pair: KeyPair, label: string): string {
  const comment = label
    .split(/\r\n|\r|\n/)
    .map((line) => `# ${line}`)
    .join('\n');
  return `${comment}\n# public key: ${pair.recipient}\n${pair.identity}\n`;
}
