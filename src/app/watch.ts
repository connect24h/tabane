// `tabane watch`: checks the local rate-limit usage and notifies once per window cycle when a
// window reaches the warning threshold. Nothing is sent except the notification the user set up.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Config } from '../config/schema.ts';
import { stateDir } from '../config/paths.ts';
import { errorMessage, TabaneError } from '../core/errors.ts';
import type { WindowStatus } from '../core/goals/windows.ts';
import { dayIn } from '../core/time.ts';
import type { AppContext } from './context.ts';
import { writePrivateFile } from '../io/files.ts';
import { readSecretFile } from '../io/secrets.ts';
import { localStatus } from './status.ts';

const stateSchema = z.object({ notified: z.array(z.string().max(200)).max(500) });
const webhookUrlSchema = z.url().refine((url) => /^https:\/\/\S+$/.test(url));

/** Unknown reset times use the observation's local day so fresh daily readings can alert again. */
function alertKey(window: WindowStatus, timeZone: string): string {
  return `${window.source}|${window.window}|${window.resetsAt ?? dayIn(new Date(window.observedAt), timeZone)}`;
}

/** Formats a limit notification without including account data or webhook details. */
export function alertMessage(window: WindowStatus): string {
  const reset = window.resetsAt === null ? '' : `, resets ${window.resetsAt}`;
  return `tabane: ${window.source} ${window.window} window at ${Math.round(window.usedPercent)}%${reset}`;
}

async function readState(path: string): Promise<readonly string[]> {
  try {
    const parsed = stateSchema.safeParse(JSON.parse(await readFile(path, 'utf-8')));
    return parsed.success ? parsed.data.notified : [];
  } catch {
    return [];
  }
}

async function webhookUrl(config: Config, ctx: AppContext): Promise<string | null> {
  const file = config.notify.webhookUrlFile;
  if (file === undefined) return null;
  // The URL lets anyone post to the channel, so it gets the same protection as a key.
  const url = (await readSecretFile(file, ctx.environment.platform)).trim();
  const parsed = webhookUrlSchema.safeParse(url);
  if (!parsed.success) throw new TabaneError('CONFIG_INVALID', 'Invalid webhook URL; expected an HTTPS URL');
  return parsed.data;
}

async function notifyDesktop(message: string, ctx: AppContext): Promise<readonly string[]> {
  try {
    if (ctx.environment.platform === 'darwin') {
      await ctx.run('osascript', ['-e', `display notification ${JSON.stringify(message)} with title "tabane"`], {});
    } else {
      await ctx.run('notify-send', ['--', 'tabane', message], {});
    }
    return [];
  } catch (error) {
    return [`desktop notification failed: ${errorMessage(error)}`];
  }
}

async function notifyWebhook(message: string, config: Config, ctx: AppContext): Promise<readonly string[]> {
  try {
    const url = await webhookUrl(config, ctx);
    if (url !== null) {
      // "text" for Slack-compatible hooks, "content" for Discord.
      const response = await ctx.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: message, content: message }),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return [`webhook returned HTTP ${response.status}`];
    }
  } catch (error) {
    // Never echo the URL: it is a secret.
    return [error instanceof TabaneError ? errorMessage(error) : 'webhook failed'];
  }
  return [];
}

function notificationChannels(config: Config, ctx: AppContext) {
  const channels: {
    readonly name: 'desktop' | 'webhook';
    readonly send: (message: string) => Promise<readonly string[]>;
  }[] = [];
  if (config.notify.desktop && (ctx.environment.platform === 'darwin' || ctx.environment.platform === 'linux')) {
    channels.push({ name: 'desktop', send: (message) => notifyDesktop(message, ctx) });
  }
  if (config.notify.webhookUrlFile !== undefined) {
    channels.push({ name: 'webhook', send: (message) => notifyWebhook(message, config, ctx) });
  }
  return channels;
}

/** Limit warnings, unique messages delivered this run and per-channel failures. */
export interface WatchResult {
  readonly warnings: readonly WindowStatus[];
  /** Messages sent this run (already-notified cycles are skipped) */
  readonly sent: readonly string[];
  readonly errors: readonly string[];
}

/** One check. `tabane watch` runs it every 15 minutes, or a timer calls `tabane watch --once`. */
export async function watchOnce(config: Config, ctx: AppContext): Promise<WatchResult> {
  const status = await localStatus(config, ctx);
  const warnings = status.windows.filter((w) => w.level === 'warning');
  const statePath = join(stateDir(ctx.environment), 'watch-state.json');
  const notified = new Set(await readState(statePath));
  const channels = notificationChannels(config, ctx);

  const sent: string[] = [];
  const errors: string[] = [...status.failures];
  for (const window of warnings) {
    const message = alertMessage(window);
    let delivered = false;
    for (const channel of channels) {
      const key = `${channel.name}|${alertKey(window, config.timeZone)}`;
      if (notified.has(key)) continue;
      const failed = await channel.send(message);
      errors.push(...failed);
      if (failed.length === 0) {
        notified.add(key);
        delivered = true;
      }
    }
    if (delivered) sent.push(message);
  }
  if (sent.length > 0) {
    // Keep the newest entries only; old cycles can never match again.
    await writePrivateFile(statePath, `${JSON.stringify({ notified: [...notified].slice(-500) })}\n`);
  }
  return { warnings, sent, errors };
}
