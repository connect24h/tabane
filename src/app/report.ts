// `tabane build` and `tabane serve`: the dashboard as one file or on a local port.

import type { SessionTrace } from '../core/session-trace.ts';
import type { Config } from '../config/schema.ts';
import { renderDashboard } from '../dashboard/render.ts';
import { startServer } from '../dashboard/server.ts';
import type { AppContext } from './context.ts';
import { loadDashboardInput } from './dashboard-data.ts';

/** Renders self-contained dashboard HTML and returns the ledger's diagnostics. */
export async function buildReport(
  config: Config,
  ctx: AppContext,
  warnWork?: (problem: string) => void,
  sessionTrace?: SessionTrace,
) {
  const input = await loadDashboardInput(config, ctx, {
    sync: true,
    warnPlaintextMigration: true,
    ...(warnWork === undefined ? {} : { warnWork }),
  });
  return { html: renderDashboard(sessionTrace ? { ...input, sessionTrace } : input), problems: input.problems };
}

/** A loopback dashboard URL and its asynchronous shutdown operation. */
export interface RunningDashboard {
  readonly url: string;
  close(): Promise<void>;
}

/**
 * Serves the dashboard on 127.0.0.1. Storage is pulled once at start; every page load re-reads the
 * local files, so a sync client or a later `git pull` shows up on reload.
 */
export async function serveDashboard(config: Config, ctx: AppContext, port: number): Promise<RunningDashboard> {
  await loadDashboardInput(config, ctx, { sync: true });
  return startServer({ port, render: async () => renderDashboard(await loadDashboardInput(config, ctx)) });
}
