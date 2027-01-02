import { join } from 'node:path';
import { z } from 'zod';
import type { Config } from '../config/schema.ts';
import { stateDir } from '../config/paths.ts';
import { errorMessage, TabaneError } from '../core/errors.ts';
import { ACCOUNT_STALE_MS, formatAccount, RESET_TOLERANCE_MS, type AccountWindow } from '../core/goals/accounts.ts';
import type { BudgetStatus } from '../core/goals/budgets.ts';
import type { CollectionHealth } from '../core/goals/collection.ts';
import { dayIn, monthOf } from '../core/time.ts';
import { label, messages } from '../dashboard/i18n.ts';
import type { AppContext } from './context.ts';
import { readBoundedTextFile, writePrivateFile } from '../io/files.ts';
import { readSecretFile } from '../io/secrets.ts';
import { withStateWriteLock } from '../storage/write-lock.ts';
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
}

interface NotificationChannel {
  readonly name: 'desktop' | 'webhook' | 'slack' | 'agmsg' | 'herdr';
  readonly quotaOnly?: true;
  send(message: string): Promise<readonly string[]>;
}

const MAX_STATE_BYTES = 1024 * 1024;
const MAX_NOTIFICATIONS = 5000;
const STATE_HORIZON_MS = 45 * 24 * 60 * 60 * 1000;
const MAX_DELIVERIES_PER_CHECK = 20;
// Delivery holds the state write lock, so one hung channel must give up long before the lock's waiters do.
const NOTIFICATION_TIMEOUT_MS = 20_000;
const MAX_WINDOW_PREFIX_LENGTH = 32 + 1 + 50 + 1 + 32; // Source id, ledger window name and optional account label.
const notificationKey = /^(desktop|webhook|slack|agmsg|herdr)\|(caution|critical|stopped)\|([\s\S]+)$/;
const legacyKey = /^(desktop|webhook|slack)\|([\s\S]+)$/;
const observationCycle = /^(\d{4}-\d{2}-\d{2})(?:@[a-z0-9-]{1,32})?$/;
const budgetTarget = /^[^|]+\|budget\|(\d{4}-\d{2})$/;
const timestampSchema = z.iso.datetime({ offset: true });
const stateSchema = z.object({
  notified: z.array(z.string()),
  resetTimes: z.record(z.string(), z.number().int()).optional(),
  observed: z.record(z.string(), z.number().int()).optional(),
});
const webhookUrlSchema = z.url().refine((url) => /^https:\/\/\S+$/.test(url));
const slackResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string().regex(/^[a-z][a-z0-9_]{0,99}$/) }),
]);

interface WatchState {
  readonly notified: Set<string>;
  readonly resetTimes: Map<string, number>;
  /** When the observation that announced a target was taken, so an older one cannot erase it. */
  readonly observed: Map<string, number>;
}

function windowPrefix(window: AccountWindow): string {
  const account = window.accountLabel === undefined ? '' : `|${window.accountLabel}`;
  return `${window.source}|${window.window}${account}`;
}

function stoppedTimestamp(instant: number): string {
  return new Date(instant).toISOString().replace(/\.000Z$/, 'Z');
}

function restoreState(saved: z.output<typeof stateSchema>): WatchState {
  const notified = new Set<string>();
  const resetTimes = new Map<string, number>();
  const observed = new Map<string, number>();
  // Before levels were introduced, the state contained only the notified array.
  for (const key of saved.notified) {
    const current = saved.resetTimes === undefined ? null : notificationKey.exec(key);
    const parts = current ?? legacyKey.exec(key);
    const channel = parts?.[1];
    const level = current?.[2];
    const rawTarget = current?.[3] ?? parts?.[2];
    if (channel === undefined || rawTarget === undefined) continue;
    const separator = rawTarget.lastIndexOf('|');
    const prefix = rawTarget.slice(0, separator);
    if (separator < 1 || prefix.length > MAX_WINDOW_PREFIX_LENGTH) continue;
    const cycle = rawTarget.slice(separator + 1);

    let restored = rawTarget;
    if (level === 'stopped' || !(observationCycle.test(cycle) || budgetTarget.test(rawTarget))) {
      const [date, sequence] = cycle.split('~', 2);
      if (date === undefined || !timestampSchema.safeParse(date).success) continue;
      const instant = Date.parse(date);
      if (!Number.isFinite(instant)) continue;
      if (level === 'stopped') {
        restored = `${prefix}|${stoppedTimestamp(instant)}`;
      } else {
        const suffix = sequence !== undefined && /^\d{1,4}$/.test(sequence) ? `~${sequence}` : '';
        restored = `${prefix}|${new Date(instant).toISOString()}${suffix}`;
        resetTimes.set(restored, saved.resetTimes?.[rawTarget] ?? instant);
      }
    }
    const seen = saved.observed?.[rawTarget];
    if (seen !== undefined) observed.set(restored, seen);

    if (level !== undefined) {
      notified.add(`${channel}|${level}|${restored}`);
    } else {
      notified.add(`${channel}|caution|${restored}`);
      notified.add(`${channel}|critical|${restored}`);
    }
  }
  return { notified, resetTimes, observed };
}

function compactState(
  state: WatchState,
  { now, config }: AlertSettings,
  retention?: { readonly present?: ReadonlySet<string>; readonly current: ReadonlySet<string> },
): WatchState {
  const time = now.getTime();
  const oldestDay = dayIn(new Date(time - ACCOUNT_STALE_MS), config.timeZone);
  const today = dayIn(now, config.timeZone);
  const retained = [...state.notified].flatMap((key) => {
    const [, , level, target] = notificationKey.exec(key) ?? [];
    if (target === undefined) return [];
    const reset = state.resetTimes.get(target);
    const entry = { key, target, reset };
    // An observation taken before the one that sent the notification says nothing about recovery,
    // a later reset cycle or the next day.
    if ((state.observed.get(target) ?? -Infinity) > time) return [entry];
    // A budget stays announced for the whole month, even if a recount briefly lowers the spend.
    const budgetMonth = level === 'stopped' ? undefined : budgetTarget.exec(target)?.[1];
    if (budgetMonth !== undefined) return budgetMonth === monthOf(today) ? [entry] : [];
    if (retention?.present?.has(target) === false) return [];
    if (level === 'stopped') return [entry];
    // Allow a late reset correction to match before expiring the old cycle on disk.
    if (reset !== undefined) {
      const unexpired = reset > time || (retention === undefined && reset >= time - RESET_TOLERANCE_MS);
      if (!unexpired) return [];
      // Loaded state keeps distant resets so that this check can match them to its windows.
      if (retention === undefined || reset <= time + STATE_HORIZON_MS) return [entry];
      // A cycle that resets beyond the horizon stays announced while its window is still reported.
      // Without the window, it lasts only as long as the horizon after the check that announced it.
      const announced = state.observed.get(target) ?? -Infinity;
      return retention.current.has(target) || announced >= time - STATE_HORIZON_MS ? [entry] : [];
    }
    const cycle = target.slice(target.lastIndexOf('|') + 1);
    const day = cycle.slice(0, 10);
    return day >= oldestDay && day <= today ? [entry] : [];
  });
  const notified = new Set<string>();
  const resetTimes = new Map<string, number>();
  const observed = new Map<string, number>();
  // Keep the saved JSON within the same byte budget used when reading it back.
  let bytes = Buffer.byteLength('{"notified":[],"resetTimes":{},"observed":{}}\n');
  for (const { key, target, reset } of retained.sort((a, b) => (a.reset ?? time) - (b.reset ?? time))) {
    if (notified.size >= MAX_NOTIFICATIONS) break;
    const newReset = reset !== undefined && !resetTimes.has(target) ? reset : undefined;
    const seen = observed.has(target) ? undefined : state.observed.get(target);
    bytes += Buffer.byteLength(JSON.stringify(key)) + Number(notified.size > 0);
    if (seen !== undefined) bytes += Buffer.byteLength(`${JSON.stringify(target)}:${seen}`) + Number(observed.size > 0);
    if (newReset !== undefined) {
      bytes += Buffer.byteLength(`${JSON.stringify(target)}:${newReset}`) + Number(resetTimes.size > 0);
    }
    if (bytes > MAX_STATE_BYTES) break;
    notified.add(key);
    if (newReset !== undefined) resetTimes.set(target, newReset);
    if (seen !== undefined) observed.set(target, seen);
  }
  return { notified, resetTimes, observed };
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

function notificationName(name: string): string {
  const plain = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .trimStart()
    .replace(/^@/, '@\u200B');
  return Array.from(plain).slice(0, 64).join('');
}

function escapeNotificationText(message: string): string {
  return message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function alertMessage(window: AlertWindow, level: AlertLevel, settings: AlertSettings): string {
  const { now, config } = settings;
  const ja = config.dashboard.lang === 'ja';
  const percent = Math.round(window.usedPercent);
  const label =
    window.window === '7d'
      ? ja
        ? '週'
        : 'weekly'
      : ja && window.window === '5h'
        ? '5時間'
        : notificationName(window.window);
  const severity = ja ? (level === 'critical' ? '警告' : '注意') : level;
  const account = formatAccount(window);
  const title = ja
    ? `${window.source}${account} の${label}の枠が ${percent}%`
    : `${window.source} ${label} window${account} ${percent}%`;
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
  const env = notificationName(health.env);
  const instant = new Date(health.lastCollectedAt);
  const hours = Math.floor((now.getTime() - instant.getTime()) / 3_600_000);
  const at = `${shortDay(dayIn(instant, config.timeZone))} ${clockTime(instant, config.timeZone)}`;
  return {
    target: `${health.env}|${stoppedTimestamp(instant.getTime())}`,
    level: 'stopped',
    message: label(messages(config.dashboard.lang).collectionNotification, { env, hours, at }),
  };
}

function budgetAlert(budget: BudgetStatus, { now, config }: AlertSettings): Alert {
  const percent = Math.round(budget.usedPercent);
  const spent = `$${budget.spentUsd.toFixed(2)} / $${budget.budgetUsd.toFixed(2)}`;
  return {
    target: `${budget.source}|budget|${monthOf(dayIn(now, config.timeZone))}`,
    level: 'critical',
    message:
      config.dashboard.lang === 'ja'
        ? `tabane: ${budget.source} の月の予算が ${percent}%（警告、${spent}）`
        : `tabane: ${budget.source} monthly budget ${percent}% (critical, ${spent})`,
  };
}

async function readState(
  path: string,
  platform: string,
  settings: AlertSettings,
): Promise<{ state: WatchState; original?: string }> {
  try {
    const original = await readBoundedTextFile(path, platform, MAX_STATE_BYTES);
    const parsed = stateSchema.safeParse(JSON.parse(original));
    if (parsed.success) return { state: compactState(restoreState(parsed.data), settings), original };
  } catch {
    // Watch state is optional and will be rebuilt after a successful notification.
  }
  return { state: { notified: new Set(), resetTimes: new Map(), observed: new Map() } };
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
      await ctx.run('osascript', ['-e', `display notification ${JSON.stringify(message)} with title "tabane"`], {
        timeoutMs: NOTIFICATION_TIMEOUT_MS,
      });
    } else {
      await ctx.run('notify-send', ['--', 'tabane', message], { timeoutMs: NOTIFICATION_TIMEOUT_MS });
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
      const text = escapeNotificationText(message);
      const response = await ctx.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, content: text, allowed_mentions: { parse: [] } }),
        redirect: 'error',
        signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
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
    const text = escapeNotificationText(message);
    const response = await ctx.fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: slack.channel, text }),
      redirect: 'error',
      signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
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

async function notifyAgmsg(
  message: string,
  { sendScript, team, from, to }: NonNullable<Config['notify']['agmsg']>,
  ctx: AppContext,
): Promise<readonly string[]> {
  try {
    await ctx.run('bash', [sendScript, team, from, to, message], { timeoutMs: NOTIFICATION_TIMEOUT_MS });
    return [];
  } catch {
    return ['agmsg: command failed'];
  }
}

/** Shows a herdr notification with the body bound to a single option. */
export async function notifyHerdr(message: string, bin: string, run: AppContext['run']): Promise<readonly string[]> {
  try {
    // herdr 0.9 takes the first argument after `show` as TITLE even when it starts with `--`, so the title goes first.
    await run(bin, ['notification', 'show', 'tabane', `--body=${message}`, '--sound=request'], {
      timeoutMs: NOTIFICATION_TIMEOUT_MS,
    });
    return [];
  } catch {
    return ['herdr: command failed'];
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
  const agmsg = config.notify.agmsg;
  if (agmsg !== undefined) {
    channels.push({ name: 'agmsg', quotaOnly: true, send: (message) => notifyAgmsg(message, agmsg, ctx) });
  }
  const herdr = config.notify.herdr;
  if (herdr !== undefined) {
    const bin = (herdr === true ? undefined : herdr.bin) ?? 'herdr';
    channels.push({ name: 'herdr', quotaOnly: true, send: (message) => notifyHerdr(message, bin, ctx.run) });
  }
  return channels;
}

/** False when no configured channel can deliver on this platform, so a check can only print nothing. */
export function hasNotificationChannels(config: Config, ctx: AppContext): boolean {
  return notificationChannels(config, ctx).length > 0;
}

interface PendingNotification {
  readonly alert: Alert;
  readonly channel: NotificationChannel;
  readonly key: string;
}

function pendingNotifications(
  alerts: readonly Alert[],
  channels: readonly NotificationChannel[],
  notified: ReadonlySet<string>,
): readonly PendingNotification[] {
  return alerts.flatMap((alert) =>
    channels.flatMap((channel) => {
      if (alert.level === 'stopped' && channel.quotaOnly) return [];
      const key = `${channel.name}|${alert.level}|${alert.target}`;
      if (notified.has(key) || (alert.level === 'caution' && notified.has(`${channel.name}|critical|${alert.target}`)))
        return [];
      return [{ alert, channel, key }];
    }),
  );
}

function recordDelivery(notified: Set<string>, { alert, channel, key }: PendingNotification): void {
  if (alert.level === 'critical') notified.add(`${channel.name}|caution|${alert.target}`);
  notified.add(key);
}

async function deliverNotifications(
  pending: readonly PendingNotification[],
  notified: Set<string>,
  lang: Config['dashboard']['lang'],
): Promise<{ sent: readonly string[]; errors: readonly string[] }> {
  const detailed = new Set<Alert>();
  const summaries = new Set<string>();
  const errors: string[] = [];
  const channels = new Set(pending.map((item) => item.channel));
  const detailCount =
    pending.length <= MAX_DELIVERIES_PER_CHECK ? pending.length : MAX_DELIVERIES_PER_CHECK - channels.size;
  for (const item of pending.slice(0, detailCount)) {
    const failed = await item.channel.send(item.alert.message);
    errors.push(...failed);
    if (failed.length > 0) continue;
    detailed.add(item.alert);
    recordDelivery(notified, item);
  }
  const overflow = pending.slice(detailCount);
  for (const channel of channels) {
    const remaining = overflow.filter((item) => item.channel === channel);
    if (remaining.length === 0) continue;
    const summary = lang === 'ja' ? `tabane: ほか ${remaining.length} 件` : `tabane: ${remaining.length} more alerts`;
    const failed = await channel.send(summary);
    errors.push(...failed);
    if (failed.length > 0) continue;
    summaries.add(summary);
    for (const item of remaining) recordDelivery(notified, item);
  }
  return { sent: [...[...detailed].map((alert) => alert.message), ...summaries], errors };
}

function matchResetCycles(
  windows: readonly { window: AccountWindow; reset: number }[],
  resetTimes: ReadonlyMap<string, number>,
): Map<AccountWindow, string> {
  const previous = new Map<string, { target: string; reset: number }[]>();
  for (const [target, reset] of resetTimes) {
    const prefix = target.slice(0, target.lastIndexOf('|'));
    const cycles = previous.get(prefix);
    if (cycles === undefined) previous.set(prefix, [{ target, reset }]);
    else cycles.push({ target, reset });
  }

  const matches = windows.flatMap(({ window, reset }) =>
    (previous.get(windowPrefix(window)) ?? []).flatMap((cycle) => {
      const distance = Math.abs(reset - cycle.reset);
      return distance <= RESET_TOLERANCE_MS ? [{ window, target: cycle.target, distance }] : [];
    }),
  );
  const targets = new Map<AccountWindow, string>();
  const claimed = new Set<string>();
  for (const { window, target } of matches.sort((a, b) => a.distance - b.distance)) {
    if (targets.has(window) || claimed.has(target)) continue;
    targets.set(window, target);
    claimed.add(target);
  }
  return targets;
}

function windowTargets(
  windows: readonly AccountWindow[],
  { now, config }: AlertSettings,
  state: WatchState,
): WatchState & { targets: ReadonlyMap<AccountWindow, string> } {
  const time = now.getTime();
  const timed = windows.flatMap((window) =>
    window.resetsAt !== null && window.level !== 'reset' ? [{ window, reset: Date.parse(window.resetsAt) }] : [],
  );
  const targets = matchResetCycles(timed, state.resetTimes);
  const resetTimes = new Map(state.resetTimes);
  const observed = new Map(state.observed);
  for (const { window, reset } of timed) {
    let target = targets.get(window);
    if (target === undefined) {
      const base = `${windowPrefix(window)}|${new Date(reset).toISOString()}`;
      target = base;
      // A matched cycle can still own its original timestamp key after its reset has drifted.
      for (let suffix = 1; resetTimes.has(target); suffix++) target = `${base}~${suffix}`;
      targets.set(window, target);
    } else if ((observed.get(target) ?? -Infinity) > time) {
      // A newer check announced or corrected this cycle, so its reset time is more recent than the one seen here.
      continue;
    } else if (resetTimes.get(target) !== reset) {
      // A correction counts as an observation too, so a check that started before it cannot undo it.
      observed.set(target, time);
    }
    resetTimes.set(target, reset);
  }

  // A saved day without an environment can belong to only one account. Prefer the local machine.
  const dayTargets = new Map<string, string>();
  const untimed = windows
    .filter((window) => window.resetsAt === null)
    .sort((a, b) => Number(b.observingEnv === config.env) - Number(a.observingEnv === config.env));
  for (const window of untimed) {
    const day = `${windowPrefix(window)}|${dayIn(new Date(window.observedAt), config.timeZone)}`;
    // accountWindows gives an observation without a reset its own single-environment group.
    const target = `${day}@${window.observingEnv}`;
    targets.set(window, target);
    if (!dayTargets.has(day)) dayTargets.set(day, target);
  }
  const notified = new Set(
    [...state.notified].map((key) => {
      const [, channel, level, target] = notificationKey.exec(key) ?? [];
      const scoped = target === undefined ? undefined : dayTargets.get(target);
      return scoped !== undefined && channel !== undefined && level !== undefined
        ? `${channel}|${level}|${scoped}`
        : key;
    }),
  );
  return { targets, notified, resetTimes, observed };
}

function windowAlerts(
  warnings: readonly AlertWindow[],
  targets: ReadonlyMap<AccountWindow, string>,
  settings: AlertSettings,
): readonly Alert[] {
  return warnings.map((window) => {
    const level = window.usedPercent >= settings.config.goals.warnPercent ? 'critical' : 'caution';
    const target = targets.get(window);
    if (target === undefined) throw new Error('A watch warning must have a notification target');
    return { target, level, message: alertMessage(window, level, settings) };
  });
}

/** Account windows above a threshold, messages delivered this run and per-channel failures. */
export interface WatchResult {
  readonly warnings: readonly AccountWindow[];
  /** Messages sent this run (already-notified cycles are skipped) */
  readonly sent: readonly string[];
  /** Source-read warnings followed by delivery failures */
  readonly errors: readonly string[];
  /** True when at least one notification failed on a channel; it stays unrecorded, so the next check retries it */
  readonly deliveryFailed: boolean;
}

/** One check. `tabane watch` runs it every 15 minutes, or a timer calls `tabane watch --once`. */
export async function watchOnce(
  config: Config,
  ctx: AppContext,
  options: { readonly ledger?: boolean } = {},
): Promise<WatchResult> {
  const now = ctx.now();
  const observationContext = { ...ctx, now: () => now };
  const ledger = options.ledger
    ? await loadDashboardInput(config, observationContext, { sync: true, includeWork: false })
    : undefined;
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
  const settings = { now, config };
  const channels = notificationChannels(config, ctx);
  const stopped =
    ledger?.collection.filter((health) => health.stale).map((health) => stoppedAlert(health, settings)) ?? [];
  const budgets =
    ledger?.budgets.filter((budget) => budget.level === 'warning').map((budget) => budgetAlert(budget, settings)) ?? [];

  return withStateWriteLock(statePath, async () => {
    const { state, original } = await readState(statePath, ctx.environment.platform, settings);
    const { targets, notified, resetTimes, observed } = windowTargets(status.windows, settings, state);
    const alerts = [...windowAlerts(warnings, targets, settings), ...budgets, ...stopped];
    const pending = pendingNotifications(alerts, channels, notified);
    const { sent, errors } = await deliverNotifications(pending, notified, config.dashboard.lang);
    if (original !== undefined || sent.length > 0) {
      const present =
        ledger?.problems.length === 0
          ? new Set([...targets.values(), ...stopped.map((alert) => alert.target)])
          : undefined;
      const delivered = new Set(pending.filter(({ key }) => notified.has(key)).map(({ alert }) => alert.target));
      for (const { target, level } of alerts) {
        const seen = observed.get(target);
        const announced = channels.some((channel) => notified.has(`${channel.name}|${level}|${target}`));
        // A delivery in this check moves the time forward, so a check between two levels cannot erase the later one.
        const advanced = delivered.has(target) && (seen ?? -Infinity) < now.getTime();
        if (advanced || (announced && seen === undefined)) observed.set(target, now.getTime());
      }
      const current = new Set(targets.values());
      const compact = compactState(
        { notified, resetTimes, observed },
        settings,
        present === undefined ? { current } : { present, current },
      );
      const updated = `${JSON.stringify({
        notified: [...compact.notified],
        resetTimes: Object.fromEntries(compact.resetTimes),
        ...(compact.observed.size > 0 ? { observed: Object.fromEntries(compact.observed) } : {}),
      })}\n`;
      if (updated !== original) await writePrivateFile(statePath, updated);
    }
    return { warnings, sent, errors: [...status.failures, ...errors], deliveryFailed: errors.length > 0 };
  });
}
