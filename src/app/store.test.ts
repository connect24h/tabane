import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../config/load.ts';
import type { AppContext } from './context.ts';
import { openConfiguredStore, storageCommandEnvironment } from './store.ts';

const essentials = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/synthetic',
  USER: 'synthetic',
  LOGNAME: 'synthetic',
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  TZ: 'UTC',
  TMPDIR: '/tmp/synthetic',
  SSH_AUTH_SOCK: '/tmp/synthetic/agent.sock',
  GIT_SSH_COMMAND: 'ssh -i /home/synthetic/.ssh/deploy',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_GLOBAL: '/home/synthetic/.gitconfig-tabane',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.sshCommand',
  GIT_CONFIG_VALUE_0: 'ssh -o BatchMode=yes',
  RCLONE_CONFIG: '/home/synthetic/.config/rclone/rclone.conf',
  RCLONE_CONFIG_PASS: 'synthetic-rclone-config-pass',
  XDG_CONFIG_HOME: '/home/synthetic/.config',
  https_proxy: 'http://proxy.invalid:3128',
};
const windowsEssentials = {
  Path: 'C:\\Windows\\system32',
  SystemRoot: 'C:\\Windows',
  windir: 'C:\\Windows',
  APPDATA: 'C:\\Users\\synthetic\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\synthetic\\AppData\\Local',
  USERPROFILE: 'C:\\Users\\synthetic',
  ComSpec: 'C:\\Windows\\system32\\cmd.exe',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  TEMP: 'C:\\Users\\synthetic\\AppData\\Local\\Temp',
  TMP: 'C:\\Users\\synthetic\\AppData\\Local\\Temp',
};
const secrets = {
  OPENROUTER_API_KEY: 'sk-or-synthetic-secret',
  TABANE_SLACK_BOT_TOKEN: 'xoxb-synthetic-secret',
  SLACK_BOT_TOKEN: 'xoxb-synthetic-secret',
  AWS_SECRET_ACCESS_KEY: 'synthetic-secret',
  GH_TOKEN: 'ghp_synthetic-secret',
  // Redirects git away from the storage folder; git sets these itself for hooks.
  GIT_DIR: '/synthetic/other-repo/.git',
  GIT_WORK_TREE: '/synthetic/other-repo',
  GIT_CONFIG_PARAMETERS: "'user.email'='private@example.invalid'",
  GIT_AUTHOR_EMAIL: 'private@example.invalid',
  EMAIL: 'private@example.invalid',
};

describe('storage command environment', () => {
  it('passes the variables git, ssh and rclone need and drops everything else', () => {
    const env = storageCommandEnvironment({ ...essentials, ...windowsEssentials, ...secrets, UNSET: undefined });
    expect(env).toEqual({ ...essentials, ...windowsEssentials });
  });

  describe('through the configured store', () => {
    let root: string;
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'tabane-store-env-'));
      // The git backend keeps its lock inside .git.
      await mkdir(join(root, 'storage', '.git'), { recursive: true });
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it.each([
      { type: 'git', path: 'storage' },
      { type: 'rclone', path: 'storage', remote: 'synthetic:ledger' },
    ])('runs $type without unrelated secrets', async (storage) => {
      const run = vi.fn<AppContext['run']>().mockResolvedValue({ stdout: '[]' });
      const ctx: AppContext = {
        environment: { platform: process.platform, homeDir: root, variables: { ...essentials, ...secrets } },
        localTimeZone: 'UTC',
        now: () => new Date('2026-12-04T12:00:00Z'),
        fetch: () => Promise.reject(new Error('Unexpected network access')),
        run,
      };
      const config = parseConfig(
        { env: 'machine-a', storage: { ...storage, path: join(root, storage.path) }, encryption: { enabled: false } },
        { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
      );
      await openConfiguredStore(config, ctx)
        .syncAll()
        .catch(() => undefined);
      expect(run).toHaveBeenCalled();
      for (const [, , options] of run.mock.calls) {
        expect(options.env).toMatchObject({ PATH: essentials.PATH, SSH_AUTH_SOCK: essentials.SSH_AUTH_SOCK });
        for (const name of Object.keys(secrets)) expect(options.env).not.toHaveProperty(name);
      }
    });
  });
});
