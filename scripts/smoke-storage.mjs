// Offline integration test. Only temporary local Git and rclone alias remotes are used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const bundle = resolve(process.argv[2] ?? 'dist/tabane.mjs');
const root = mkdtempSync(join(tmpdir(), 'tabane-storage-'));
const env = {
  HOME: root,
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  RCLONE_CONFIG: join(root, 'rclone.conf'),
  LANG: 'C',
};
const sources = join(root, 'sources.json');
const run = (cmd, args, extra = {}, input) =>
  execFileSync(cmd, args, {
    cwd: root,
    env: { ...env, ...extra },
    input,
    encoding: 'utf8',
    timeout: 30000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

function check(type) {
  const remote = join(root, type, 'shared drive');
  mkdirSync(remote, { recursive: true });
  if (type === 'git') run('git', ['init', '--bare', '-q', '-b', 'main', remote]);
  if (type === 'rclone') writeFileSync(env.RCLONE_CONFIG, `[cloud]\ntype = alias\nremote = ${remote}\n`);
  let dashboardKey;
  let dashboard;
  for (const machine of ['desk', 'laptop']) {
    const home = join(root, type, machine);
    const storage = type === 'folder' ? join(remote, 'ledger') : join(home, 'ledger');
    mkdirSync(home);
    if (type === 'git') run('git', ['clone', '-q', remote, storage]);
    const cli = (args, input) =>
      run(
        process.execPath,
        [bundle, ...args],
        {
          TABANE_CONFIG_DIR: join(home, 'config'),
          TABANE_STATE_DIR: join(home, 'state'),
        },
        input,
      );
    const result = cli([
      'init',
      '--env',
      machine,
      '--time-zone',
      'UTC',
      '--storage',
      type,
      '--path',
      storage,
      '--account',
      'claude=' + machine,
      '--source-config',
      sources,
      ...(type === 'rclone' ? ['--remote', 'cloud:ledger'] : []),
      ...(dashboardKey ? ['--dashboard-key', dashboardKey] : []),
    ]);
    if (!dashboardKey) {
      dashboard = cli;
      dashboardKey = result.match(/Dashboard public key: (age1\w+)/)?.[1];
      assert.ok(dashboardKey);
    }
    cli(
      ['hook', 'claude-statusline'],
      JSON.stringify({
        rate_limits: {
          seven_day: {
            used_percentage: 10,
            resets_at: Math.floor(Date.now() / 1000) + 86400,
          },
        },
      }),
    );
    cli(['doctor']);
    cli(['collect']);
    const months = readdirSync(join(storage, 'data', machine));
    assert.ok(months.some((file) => file.endsWith('.json.age')));
  }
  const report = join(root, type, 'report.html');
  dashboard(['build', '-o', report]);
  const html = readFileSync(report, 'utf8');
  for (const machine of ['desk', 'laptop']) assert.ok(html.includes(`<span class="limit-account">${machine}</span>`));
  process.stdout.write(`${type}: two independent collectors and one dashboard passed.\n`);
}

try {
  writeFileSync(
    sources,
    JSON.stringify({ claude: { dir: join(root, 'claude') }, codex: false, agy: false, grok: false, openrouter: false }),
  );
  for (const type of ['git', 'folder', 'rclone']) check(type);
} finally {
  rmSync(root, { recursive: true, force: true });
}
