import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { parseConfig } from '../config/load.ts';
import type { Fetch } from '../core/http.ts';
import { dashboardInput } from '../dashboard/test-fixtures.ts';
import { loadDashboardInput } from './dashboard-data.ts';
import { watchOnce } from './watch.ts';

vi.mock('./dashboard-data.ts');

it('strips controls, caps the environment name and escapes Slack text in stopped alerts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-watch-'));
  try {
    const config = parseConfig(
      {
        env: 'machine-a',
        storage: { type: 'folder', path: root },
        encryption: { enabled: false },
        notify: { desktop: false, slack: { channel: '#alerts', botTokenEnv: 'BOT_TOKEN' } },
      },
      { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
    );
    const suffix = 'x'.repeat(61);
    vi.mocked(loadDashboardInput).mockResolvedValue(
      dashboardInput({
        collection: [
          {
            env: `&\n<\u0085>\u202E${suffix}truncated`,
            stale: true,
            lastCollectedAt: '2026-12-04T00:00:00Z',
            source: 'heartbeat',
          },
        ],
      }),
    );
    const fetch = vi.fn<Fetch>().mockResolvedValue(Response.json({ ok: true }));
    const result = await watchOnce(
      config,
      {
        environment: {
          platform: process.platform,
          homeDir: root,
          variables: { TABANE_STATE_DIR: root, BOT_TOKEN: 'synthetic-token' },
        },
        localTimeZone: 'UTC',
        now: () => new Date('2026-12-05T07:00:00Z'),
        run: () => Promise.reject(new Error('Unexpected command execution')),
        fetch,
      },
      { ledger: true },
    );
    expect(result.sent).toEqual([`tabane: &<>${suffix} has not collected for 31 h (last 12/4 00:00)`]);
    expect(fetch.mock.calls[0]?.[1].body).toBe(
      JSON.stringify({
        channel: '#alerts',
        text: `tabane: &amp;&lt;&gt;${suffix} has not collected for 31 h (last 12/4 00:00)`,
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
