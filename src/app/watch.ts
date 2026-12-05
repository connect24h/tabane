import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Config } from '../config/schema.ts';
import { stateDir } from '../config/paths.ts';
import { errorMessage, TabaneError } from '../core/errors.ts';
import { ACCOUNT_STALE_MS, RESET_TOLERANCE_MS, type AccountWindow } from '../core/goals/accounts.ts';
import type { CollectionHealth } from '../core/goals/collection.ts';
import { dayIn } from '../core/time.ts';
import { label, messages } from '../dashboard/i18n.ts';
import type { AppContext } from './context.ts';
import { writePrivateFile } from '../io/files.ts';
import { readSecretFile } from '../io/secrets.ts';
import { loadDashboardInput } from './dashboard-data.ts';
import { localStatus } from './status.ts';

type AlertLevel = 'caution' | 'critical';
type SlackConfig = NonNullable<Config['notify']['slack']>;
type AlertWindow = AccountWindow & { readonly usedPercent: number };

interface AlertSettings {
  readonly now: Date;
  readonly config: Config;
}

interface Alert {
  readonly target: string;
  readonly level: AlertLevel | 'stopped';
  readonly message: string;
  readonly reset?: number | undefined;
}

interface NotificationChannel {
  readonly name: 'desktop' | 'webhook' | 'slack';
  send(message: string): Promise<readonly string[]>;
}

const stoppedKey = /^(desktop|webhook|slack)\|stopped\|/;
const stateSchema = z.object({
  // Ledger timestamps can have an arbitrary number of fractional-second digits.
  notified: z.array(z.union([z.string().max(200), z.string().regex(stoppedKey)])),
  resetTimes: z.record(z.string().max(200), z.number().int()).default({}),
});
const webhookUrlSchema = z.url().refine((url) => /^https:\/\/\S+$/.test(url));
const slackResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string().regex(/^[a-z][a-z0-9_]{0,99}$/) }),
]);

function accountKey(window: AccountWindow, timeZone: string): string {
  const cycle =
    window.resetsAt === null
      ? dayIn(new Date(window.observedAt), timeZone)
      : new Date(Math.round(Date.parse(window.resetsAt) / RESET_TOLERANCE_MS) * RESET_TOLERANCE_MS).toISOString();
  return `${window.source}|${window.window}|${cycle}`;
}

function previousCycleKey(
  key: string,
  active: ReadonlyMap<string, number>,
  previous: Readonly<Record<string, number>>,
): string {
  const reset = active.get(key);
  if (reset === undefined || previous[key] !== undefined) return key;
  const cycleStart = key.lastIndexOf('|') + 1;
  const prefix = key.slice(0, cycleStart);
  const bucket = Date.parse(key.slice(cycleStart));
  const keyAtOffset = (offset: number) => `${prefix}${new Date(bucket + offset * RESET_TOLERANCE_MS).toISOString()}`;
  const matches = [-1, 1]
    .map((offset) => {
      // A small reset correction can move across one bucket boundary. Reuse the old key only
      // when no other live account owns the old bucket or could claim the same correction.
      const candidate = keyAtOffset(offset);
      const lastReset = previous[candidate];
      if (lastReset === undefined || active.has(candidate) || Math.abs(lastReset - reset) > RESET_TOLERANCE_MS)
        return undefined;
      const otherReset = active.get(keyAtOffset(offset * 2));
      return otherReset === undefined || Math.abs(lastReset - otherReset) > RESET_TOLERANCE_MS ? candidate : undefined;
    })
    .filter((candidate) => candidate !== undefined);
  return matches.length === 1 ? (matches[0] ?? key) : key;
}

function remainingTime(ms: number, ja: boolean): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) {
    if (ja) return `${days}日${hours > 0 ? `${hours}時間` : ''}`;
    return `${days} d${hours > 0 ? ` ${hours} h` : ''}`;
  }
  if (hours > 0) {
    if (ja) return `${hours}時間${mins > 0 ? `${mins}分` : ''}`;
    return `${hours} h${mins > 0 ? ` ${mins} min` : ''}`;
  }
  if (minutes === 0) return ja ? '1分未満' : 'less than 1 min';
  return ja ? `${minutes}分` : `${minutes} min`;
}

function clockTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
}

function shortDay(day: string): string {
  return `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;
}

function alertMessage(window: AlertWindow, level: AlertLevel, settings: AlertSettings): string {
  const { now, config } = settings;
  const ja = config.dashboard.lang === 'ja';
  const percent = Math.round(window.usedPercent);
  const label =
    window.window === '7d' ? (ja ? '週' : 'weekly') : ja && window.window === '5h' ? '5時間' : window.window;
  const severity = ja ? (level === 'critical' ? '警告' : '注意') : level;
  const title = ja ? `${window.source} の${label}の枠が ${percent}%` : `${window.source} ${label} window ${percent}%`;
  let reset = '';
  if (window.resetsAt !== null) {
    const instant = new Date(window.resetsAt);
    const day = dayIn(instant, config.timeZone);
    const time = clockTime(instant, config.timeZone);
    const remaining = remainingTime(instant.getTime() - now.getTime(), ja);
    reset = ja ? `、リセット ${shortDay(day)} ${time}、あと${remaining}` : `, resets ${day} ${time}, in ${remaining}`;
  }
  return `tabane: ${title}${ja ? `（${severity}${reset}）` : ` (${severity}${reset})`}`;
}

function stoppedAlert(health: CollectionHealth, { now, config }: AlertSettings): Alert {
  const env = Array.from(health.env.replace(/[\p{Cc}\p{Cf}]/gu, ''))
    .slice(0, 64)
    .join('');
  const instant = new Date(health.lastCollectedAt);
  const hours = Math.floor((now.getTime() - instant.getTime()) / 3_600_000);
  const at = `${shortDay(dayIn(instant, config.timeZone))} ${clockTime(instant, config.timeZone)}`;
  return {
    target: `${health.env}|${health.lastCollectedAt}`,
    level: 'stopped',
    message: label(messages(config.dashboard.lang).collectionNotification, { env, hours, at }),
  };
}

async function readState(path: string, now: Date, timeZone: string): Promise<z.output<typeof stateSchema>> {
  const oldestObservationDay = dayIn(new Date(now.getTime() - ACCOUNT_STALE_MS), timeZone);
  const oldestResetBucket = now.getTime() - RESET_TOLERANCE_MS / 2;
  try {
    const parsed = stateSchema.safeParse(JSON.parse(await readFile(path, 'utf-8')));
    if (!parsed.success) return { notified: [], resetTimes: {} };
    const notified = parsed.data.notified.filter((key) => {
      if (stoppedKey.test(key)) return true;
      // Legacy entries have no level. Retain live cycles even when there are many ledger accounts.
      if (!/^(desktop|webhook|slack)\|(caution|critical)\|/.test(key)) return false;
      const cycle = key.slice(key.lastIndexOf('|') + 1);
      return cycle.length === 10 ? cycle >= oldestObservationDay : Date.parse(cycle) >= oldestResetBucket;
    });
    const resetTimes = Object.fromEntries(
      Object.entries(parsed.data.resetTimes).filter(([, reset]) => reset > now.getTime()),
    );
    return { notified, resetTimes };
  } catch {
    return { notified: [], resetTimes: {} };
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

async function notifySlack(message: string, slack: SlackConfig, ctx: AppContext): Promise<readonly string[]> {
  try {
    const token = (
      'botTokenFile' in slack
        ? await readSecretFile(slack.botTokenFile, ctx.environment.platform)
        : ctx.environment.variables[slack.botTokenEnv]
    )?.trim();
    if (!token) return ['slack: bot token is missing'];

    // Slack reserves &, < and > in text (chat.postMessage docs, checked 2026-12-05).
    const text = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const response = await ctx.fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: slack.channel, text }),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    const parsed = slackResponseSchema.safeParse(await response.json().catch(() => null));
    if (parsed.success && !parsed.data.ok && !parsed.data.error.includes(token)) return [`slack: ${parsed.data.error}`];
    if (response.status !== 200) return [`slack: HTTP ${response.status}`];
    return parsed.success && parsed.data.ok ? [] : ['slack: invalid_response'];
  } catch (error) {
    if (error instanceof TabaneError && error.code === 'KEY_INSECURE') return ['slack: token file must have mode 600'];
    if (error instanceof TabaneError && error.code === 'KEY_MISSING') return ['slack: cannot read token file'];
    return ['slack: request_failed'];
  }
}

function notificationChannels(config: Config, ctx: AppContext): readonly NotificationChannel[] {
  const channels: NotificationChannel[] = [];
  if (config.notify.desktop && (ctx.environment.platform === 'darwin' || ctx.environment.platform === 'linux')) {
    channels.push({ name: 'desktop', send: (message) => notifyDesktop(message, ctx) });
  }
  if (config.notify.webhookUrlFile !== undefined) {
    channels.push({ name: 'webhook', send: (message) => notifyWebhook(message, config, ctx) });
  }
  const slack = config.notify.slack;
  if (slack !== undefined) channels.push({ name: 'slack', send: (message) => notifySlack(message, slack, ctx) });
  return channels;
}

async function deliverAlert(
  alert: Alert,
  channels: readonly NotificationChannel[],
  notified: Set<string>,
): Promise<{ delivered: boolean; errors: readonly string[] }> {
  const { target, level, message } = alert;
  const errors: string[] = [];
  let delivered = false;
  for (const channel of channels) {
    const key = `${channel.name}|${level}|${target}`;
    if (notified.has(key)) continue;
    const failed = await channel.send(message);
    errors.push(...failed);
    if (failed.length > 0) continue;

    notified.add(key);
    if (level === 'critical') notified.add(`${channel.name}|caution|${target}`);
    delivered = true;
  }
  return { delivered, errors };
}

function windowAlerts(
  warnings: readonly AlertWindow[],
  windows: readonly AccountWindow[],
  settings: AlertSettings & { readonly resetTimes: Readonly<Record<string, number>> },
): readonly Alert[] {
  const { config, resetTimes } = settings;
  const active = new Map(
    windows.flatMap((window) =>
      window.resetsAt !== null && window.level !== 'reset'
        ? [[accountKey(window, config.timeZone), Date.parse(window.resetsAt)] as const]
        : [],
    ),
  );
  return warnings.map((window) => {
    const level = window.usedPercent >= config.goals.warnPercent ? 'critical' : 'caution';
    const key = accountKey(window, config.timeZone);
    const target = previousCycleKey(key, active, resetTimes);
    return { target, level, message: alertMessage(window, level, settings), reset: active.get(key) };
  });
}

/** Account windows above a threshold, messages delivered this run and per-channel failures. */
export interface WatchResult {
  readonly warnings: readonly AccountWindow[];
  /** Messages sent this run (already-notified cycles are skipped) */
  readonly sent: readonly string[];
  readonly errors: readonly string[];
}

/** One check. `tabane watch` runs it every 15 minutes, or a timer calls `tabane watch --once`. */
export async function watchOnce(
  config: Config,
  ctx: AppContext,
  options: { readonly ledger?: boolean } = {},
): Promise<WatchResult> {
  const now = ctx.now();
  const observationContext = { ...ctx, now: () => now };
  const ledger = options.ledger ? await loadDashboardInput(config, observationContext, { sync: true }) : undefined;
  const status = ledger
    ? { windows: ledger.windows, failures: ledger.problems }
    : await localStatus(config, observationContext);
  const warnings = status.windows.filter(
    (window): window is AlertWindow =>
      window.level !== 'reset' &&
      window.level !== 'stale' &&
      window.usedPercent !== null &&
      window.usedPercent >= (config.goals.cautionPercent ?? config.goals.warnPercent),
  );
  const statePath = join(stateDir(ctx.environment), 'watch-state.json');
  const state = await readState(statePath, now, config.timeZone);
  const notified = new Set(state.notified);
  const channels = notificationChannels(config, ctx);
  const settings = { now, config, resetTimes: state.resetTimes };
  const alerts = [
    ...windowAlerts(warnings, status.windows, settings),
    ...(ledger?.collection.filter((health) => health.stale).map((health) => stoppedAlert(health, settings)) ?? []),
  ];

  const sent: string[] = [];
  const errors: string[] = [...status.failures];
  for (const alert of alerts) {
    const result = await deliverAlert(alert, channels, notified);
    errors.push(...result.errors);
    if (result.delivered) {
      if (alert.reset !== undefined) state.resetTimes[alert.target] ??= alert.reset;
      sent.push(alert.message);
    }
  }
  if (sent.length > 0) {
    await writePrivateFile(statePath, `${JSON.stringify({ notified: [...notified], resetTimes: state.resetTimes })}\n`);
  }
  return { warnings, sent, errors };
}
