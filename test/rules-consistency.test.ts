import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config/load.ts';
import { ageRecipientSchema, storableModelName } from '../src/core/rules.ts';
import { generateKeyPair, isRecipient } from '../src/crypto/age.ts';
import { openStore } from '../src/storage/store.ts';
import type { StorageConfig } from '../src/storage/store.ts';

const deps = { platform: 'linux', homeDir: '/synthetic/home', localTimeZone: 'UTC' };
const base = { env: 'laptop', encryption: { enabled: false } };
const run = () => Promise.resolve({ stdout: '' });

describe('shared boundary rules', () => {
  it.each(['main', 'topic/branch', 'v1.2-test'])('accepts git branch %s in config and storage', (branch) => {
    const config = parseConfig({ ...base, storage: { type: 'git', path: '/synthetic/ledger', branch } }, deps);
    expect(() => openStore(config.storage, { run })).not.toThrow();
  });

  it.each(['.hidden', 'topic/.hidden', 'topic.lock', 'topic//branch', 'topic/', 'topic.', '-main', 'a..b'])(
    'rejects git branch %s consistently',
    (branch) => {
      const storage: StorageConfig = { type: 'git', path: '/synthetic/ledger', branch };
      expect(() => parseConfig({ ...base, storage }, deps)).toThrow();
      expect(() => openStore(storage, { run })).toThrow();
    },
  );

  it.each(['synthetic:', 'synthetic:path/to/data', '_remote-name.1:path'])(
    'accepts rclone remote %s in config and storage',
    (remote) => {
      const config = parseConfig({ ...base, storage: { type: 'rclone', path: '/synthetic/ledger', remote } }, deps);
      expect(() => openStore(config.storage, { run })).not.toThrow();
    },
  );

  it.each(['name space:path', 'remote:has space', 'remote:\tpath', 'remote:\u00a0path', '-remote:path', ':path'])(
    'rejects remote whitespace and option-like names: %s',
    (remote) => {
      const storage: StorageConfig = { type: 'rclone', path: '/synthetic/ledger', remote };
      expect(() => parseConfig({ ...base, storage }, deps)).toThrow();
      expect(() => openStore(storage, { run })).toThrow();
    },
  );

  it('accepts supported recipients and rejects bad checksums in config and crypto', async () => {
    const pair = await generateKeyPair();
    const valid = {
      ...base,
      storage: { type: 'folder', path: '/synthetic/ledger' },
      encryption: { recipients: [pair.recipient], identityFile: '/synthetic/key' },
    };
    expect(() => parseConfig(valid, deps)).not.toThrow();
    expect(ageRecipientSchema.safeParse(pair.recipient).success).toBe(true);
    expect(isRecipient(pair.recipient)).toBe(true);
    const invalid = `${pair.recipient.slice(0, -1)}${pair.recipient.endsWith('q') ? 'p' : 'q'}`;
    expect(() => parseConfig({ ...valid, encryption: { ...valid.encryption, recipients: [invalid] } }, deps)).toThrow();
    expect(isRecipient(invalid)).toBe(false);
  });

  it.each(['__proto__', 'constructor', 'prototype', 'a/b/c', 'with space', '/synthetic/model'])(
    'does not store unsafe model %s',
    (model) => {
      expect(storableModelName(model)).toBe('unknown');
    },
  );

  it.each(['sk-' + 'synthetic0000000000000000', 'xai-' + 'synthetic00000000000000'])(
    'does not store a credential-like model name %s',
    (model) => {
      expect(storableModelName(model)).toBe('unknown');
    },
  );
});
