import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const bundle = resolve(process.argv[2] ?? 'dist/tabane.mjs');
const root = mkdtempSync(join(tmpdir(), 'tabane-package-'));
const env = { ...process.env, TABANE_CONFIG_DIR: join(root, 'config'), TABANE_STATE_DIR: join(root, 'state') };
const ledger = join(root, 'ledger');
const sourceConfig = join(root, 'sources.json');
const report = join(root, 'report.html');

function run(args, input) {
  return execFileSync(process.execPath, [bundle, ...args], {
    cwd: root,
    env,
    input,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

try {
  mkdirSync(ledger);
  writeFileSync(
    sourceConfig,
    JSON.stringify({
      claude: { dir: join(root, 'claude') },
      codex: false,
      agy: false,
      grok: false,
      openrouter: false,
    }),
  );
  assert.match(run(['--version']), /^\d+\.\d+\.\d+/);
  run([
    'init',
    '--env',
    'fixture',
    '--storage',
    'folder',
    '--path',
    ledger,
    '--source-config',
    sourceConfig,
    '--account',
    'claude=primary',
  ]);
  run(
    ['hook', 'claude-statusline'],
    JSON.stringify({
      rate_limits: { seven_day: { used_percentage: 10, resets_at: Math.floor(Date.now() / 1_000) + 86_400 } },
    }),
  );
  assert.equal(JSON.parse(run(['status', '--json'])).windows[0]?.accountLabel, 'primary');
  run(['collect', '--no-publish']);
  run(['build', '-o', report]);
  assert.ok(readFileSync(report, 'utf8').includes('<span class="limit-account">primary</span>'));
  process.stdout.write('Packaged tabane: setup, quota collection and dashboard passed.\n');
} finally {
  rmSync(root, { recursive: true, force: true });
}
