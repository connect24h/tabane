import type { Config } from '../config/schema.ts';
import { TabaneError } from '../core/errors.ts';
import { parseIdentityFile, recipientOf } from '../crypto/age.ts';
import { readSecretFile } from '../io/secrets.ts';

/**
 * Reads age identities from a key file.
 * @throws TabaneError KEY_MISSING when the file is missing or holds no identity
 * @throws TabaneError KEY_INSECURE when other users may access it
 */
export async function readIdentities(path: string, platform: string): Promise<readonly string[]> {
  const identities = parseIdentityFile(await readSecretFile(path, platform));
  if (identities.length === 0) throw new TabaneError('KEY_MISSING', `No age identity in ${path}`);
  return identities;
}

/** Reads the publishing machine's keys and adds its own recipient to the configured recipients. */
export async function collectionKeys(encryption: Extract<Config['encryption'], { enabled: true }>, platform: string) {
  const identities = await readIdentities(encryption.identityFile, platform);
  const own = await recipientOf(identities[0] ?? '');
  return { identities, recipients: [...new Set([...encryption.recipients, own])] };
}
