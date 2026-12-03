import { describe, expect, it } from 'vitest';
import {
  decrypt,
  encrypt,
  formatIdentityFile,
  generateKeyPair,
  isIdentity,
  isRecipient,
  parseIdentityFile,
  recipientOf,
} from './age.ts';

describe('X25519 age encryption', () => {
  it('round trips UTF-8 text and derives the recipient', async () => {
    const pair = await generateKeyPair();
    expect(isIdentity(pair.identity)).toBe(true);
    expect(isRecipient(pair.recipient)).toBe(true);
    expect(await recipientOf(pair.identity)).toBe(pair.recipient);
    const bytes = await encrypt('Synthetic usage: 日本語\n', [pair.recipient]);
    expect(new TextDecoder().decode(bytes).startsWith('age-encryption.org/v1\n')).toBe(true);
    expect(await decrypt(bytes, [pair.identity])).toBe('Synthetic usage: 日本語\n');
  });

  it('allows each of two recipients to decrypt and rejects another key', async () => {
    const first = await generateKeyPair();
    const second = await generateKeyPair();
    const wrong = await generateKeyPair();
    const bytes = await encrypt('synthetic', [first.recipient, second.recipient, first.recipient]);
    expect(await decrypt(bytes, [first.identity])).toBe('synthetic');
    expect(await decrypt(bytes, [second.identity])).toBe('synthetic');
    await expect(decrypt(bytes, [wrong.identity])).rejects.toMatchObject({ code: 'KEY_MISSING' });
  });

  it('rejects invalid keys, checksums and empty recipient lists without leaking values', async () => {
    const pair = await generateKeyPair();
    const identity = `${pair.identity.slice(0, -1)}${pair.identity.endsWith('Q') ? 'P' : 'Q'}`;
    const recipient = `${pair.recipient.slice(0, -1)}${pair.recipient.endsWith('q') ? 'p' : 'q'}`;
    expect(isIdentity(identity)).toBe(false);
    expect(isRecipient(recipient)).toBe(false);
    expect(isIdentity('AGE-SECRET-KEY-PQ-1synthetic')).toBe(false);
    expect(isRecipient('age1pq1synthetic')).toBe(false);
    expect(isIdentity(null)).toBe(false);
    expect(isRecipient(42)).toBe(false);
    await expect(encrypt('synthetic', [])).rejects.toMatchObject({ code: 'KEY_MISSING' });
    await expect(encrypt('synthetic', [recipient])).rejects.not.toThrow(recipient);
    await expect(recipientOf(identity)).rejects.not.toThrow(identity);
    await expect(decrypt(new Uint8Array(), [identity])).rejects.not.toThrow(identity);
  });

  it('formats and parses commented identity files without relying on a clock', async () => {
    const first = await generateKeyPair();
    const second = await generateKeyPair();
    const text = formatIdentityFile(first, 'synthetic\nlabel');
    expect(parseIdentityFile(text)).toEqual([first.identity]);
    expect(text).toContain('# synthetic\n# label\n');
    expect(parseIdentityFile(`# comment\r\n ${first.identity} \r\n\r\n${second.identity}\n`)).toEqual([
      first.identity,
      second.identity,
    ]);
    expect(parseIdentityFile('# empty\n')).toEqual([]);
    expect(() => parseIdentityFile('synthetic-invalid-key')).toThrow('Invalid identity file');
  });
});
