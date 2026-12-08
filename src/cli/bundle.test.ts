import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const execute = promisify(execFile);

async function versionWithRuntime(executable: string, cwd: string, version: string) {
  const preload = `data:text/javascript,Object.defineProperty(process,"version",{value:${JSON.stringify(version)}})`;
  return execute(process.execPath, ['--no-experimental-sqlite', '--import', preload, executable, '--version'], { cwd });
}

it('builds one executable with bundled dependencies and the package version', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'tabane-bundle-'));
  const repository = join(import.meta.dirname, '../..');
  try {
    const buildRoot = join(temporary, 'build');
    await mkdir(join(buildRoot, 'scripts'), { recursive: true });
    await symlink(join(repository, 'src'), join(buildRoot, 'src'), 'dir');
    await symlink(join(repository, 'node_modules'), join(buildRoot, 'node_modules'), 'dir');
    await copyFile(join(repository, 'package.json'), join(buildRoot, 'package.json'));
    for (const script of ['build.mjs', 'third-party-notices.mjs']) {
      await copyFile(join(repository, 'scripts', script), join(buildRoot, 'scripts', script));
    }
    await execute(process.execPath, ['scripts/build.mjs'], { cwd: buildRoot });
    const built = join(buildRoot, 'dist/tabane.mjs');
    if (process.platform !== 'win32') expect((await stat(built)).mode & 0o777).toBe(0o755);
    const content = await readFile(built, 'utf-8');
    expect(content.startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(content).not.toMatch(/from ["'](?:zod|age-encryption)["']/);
    const notices = await readFile(join(buildRoot, 'dist/THIRD_PARTY_NOTICES.md'), 'utf-8');
    expect(notices).toMatch(/^## zod \d/m);
    expect(notices).toMatch(/^## age-encryption \d/m);
    const executable = join(temporary, 'tabane.mjs');
    await rename(built, executable);
    await rm(buildRoot, { recursive: true });
    // The moved executable has no node_modules or package.json anywhere in its temporary root.
    for (const version of ['v22.12.0', 'v23.0.0', 'v23.3.9']) {
      await expect(versionWithRuntime(executable, temporary, version)).rejects.toMatchObject({
        code: 1,
        stdout: '',
        stderr: `tabane requires Node.js 22.13+ (22.x) or 23.4+ (found ${version})\n`,
      });
    }
    const { stdout, stderr } = await execute(process.execPath, [executable, '--version'], { cwd: temporary });
    expect(stdout, stderr).not.toBe('');
    for (const version of ['v22.13.0', 'v23.4.0', 'v24.0.0']) {
      await expect(versionWithRuntime(executable, temporary, version)).resolves.toMatchObject({ stdout, stderr: '' });
    }
    const manifest = await readFile(join(repository, 'package.json'), 'utf-8');
    expect(manifest).toContain(`"version": "${stdout.trim()}"`);
    expect((await execute(process.execPath, [executable, '--help'], { cwd: temporary })).stdout).toContain(
      'Usage: tabane',
    );
    const setup = await execute(
      process.execPath,
      [executable, 'init', '--env', 'synthetic', '--storage', 'folder', '--path', join(temporary, 'ledger')],
      {
        cwd: temporary,
        env: {
          ...process.env,
          TABANE_CONFIG_DIR: join(temporary, 'config'),
          TABANE_STATE_DIR: join(temporary, 'state'),
        },
      },
    );
    expect(setup.stdout).toContain('Machine public key: age1');
    const machineKey = join(temporary, 'config', 'machine.key');
    const keyInfo = await stat(machineKey);
    expect(keyInfo.isFile()).toBe(true);
    if (process.platform !== 'win32') expect(keyInfo.mode & 0o777).toBe(0o600);
    const hook = await new Promise<{ readonly stdout: string; readonly stderr: string }>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [executable, 'hook', 'claude-statusline'],
        { cwd: temporary },
        (error, stdout, stderr) => {
          if (error instanceof Error) reject(error);
          else resolve({ stdout, stderr });
        },
      );
      child.stdin?.end('not JSON');
    });
    expect(hook.stdout).toBe('');
    expect(hook.stderr).toBe('');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
