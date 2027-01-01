import { z } from 'zod';
import type { LimitWindow } from './usage.ts';

export type StatuslineProvider = 'claude' | 'agy';

const count = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(Math.floor).optional().catch(undefined);
const amount = z.number().optional().catch(undefined);
const text = z.string().trim().min(1).max(256).optional().catch(undefined);
const statuslineSchema = z.object({
  model: z.object({ display_name: text, id: text }).optional().catch(undefined),
  session_id: text,
  conversation_id: text,
  context_window: z
    .object({
      context_window_size: count,
      used_percentage: amount,
      total_input_tokens: count,
      total_output_tokens: count,
      current_usage: z
        .object({ input_tokens: count, cache_creation_input_tokens: count, cache_read_input_tokens: count })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
  cost: z
    .object({ total_cost_usd: amount, total_usd: amount, total_lines_added: count, total_lines_removed: count })
    .optional()
    .catch(undefined),
  agent_state: text,
  cycle_mode: text,
  subagents: z
    .array(z.object({ status: text }).nullable().catch(null))
    .optional()
    .catch(undefined),
  task_count: count,
  artifact_count: count,
});

const sessionStateSchema = z.object({
  sessionKey: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  startedAt: z.number().int().nonnegative(),
  /** Cumulative input tokens at startedAt. Absent in state files written before it was recorded. */
  baselineIn: z.number().int().nonnegative().optional(),
  used: z.number().int().nonnegative().nullable(),
  compactions: z.number().int().nonnegative(),
});

/** Sessions remembered per provider. Eight entries stay well below the 4096-byte read limit of the state file. */
const MAX_SESSIONS = 8;

/**
 * The most recently rendered session, followed by the other recent ones from newest to oldest.
 * Files written before concurrent sessions were tracked hold one session and have no `others`.
 */
export const statuslineHistorySchema = sessionStateSchema
  .extend({
    others: z
      .array(sessionStateSchema.readonly())
      .max(MAX_SESSIONS - 1)
      .readonly()
      .optional(),
  })
  .readonly();

export type StatuslineState = Readonly<z.infer<typeof sessionStateSchema>>;
export type StatuslineHistory = z.infer<typeof statuslineHistorySchema>;
type StatuslineInput = z.infer<typeof statuslineSchema>;

/** Normalize untrusted labels to a single terminal-safe line. */
function label(value: string | undefined): string | undefined {
  const sanitized = value
    ?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|\uFE0F|\u20E3/gu, '')
    .trim();
  return sanitized === '' ? undefined : sanitized;
}

function usedTokens(context: StatuslineInput['context_window'], size: number | null, percent: number | undefined) {
  const current = context?.current_usage;
  const tokens = [current?.input_tokens, current?.cache_creation_input_tokens, current?.cache_read_input_tokens];
  const used = tokens.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (used > 0) return Math.min(used, Number.MAX_SAFE_INTEGER);
  if (size !== null && percent !== undefined) return Math.floor((size * percent) / 100);
  return tokens.includes(0) ? 0 : null;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/** Parse only the fields the local renderer needs. Malformed fields fall back independently. */
export function parseStatusline(json: unknown, provider: StatuslineProvider) {
  const { data } = statuslineSchema.safeParse(json);
  if (data === undefined) return null;
  const context = data.context_window;
  const reportedSize = context?.context_window_size ?? 0;
  const size = reportedSize > 0 ? reportedSize : provider === 'claude' ? 200_000 : null;
  const reported = context?.used_percentage;
  const used = usedTokens(context, size, reported === undefined ? undefined : clampPercent(reported));
  const inferred = size !== null && used !== null ? (100 * used) / size : undefined;
  const percent = reported ?? inferred;
  const agentState = label(data.agent_state) ?? 'idle';
  return {
    sessionId: (provider === 'agy' ? data.conversation_id : undefined) ?? data.session_id,
    model: label(data.model?.display_name) ?? label(data.model?.id) ?? 'Unknown',
    size,
    /** Null when neither a reported percentage nor a usage count with a known capacity is available. */
    percent: percent === undefined ? null : Math.floor(clampPercent(percent)),
    used,
    totalIn: context?.total_input_tokens ?? 0,
    totalOut: context?.total_output_tokens ?? 0,
    cost: provider === 'claude' ? (data.cost?.total_cost_usd ?? 0) : data.cost?.total_usd,
    linesAdded: data.cost?.total_lines_added ?? 0,
    linesRemoved: data.cost?.total_lines_removed ?? 0,
    agentState: agentState === 'tool_use' ? 'tool' : agentState,
    cycleMode: label(data.cycle_mode),
    subagents: data.subagents?.filter((agent) => agent?.status === 'running').length ?? 0,
    tasks: data.task_count ?? 0,
    artifacts: data.artifact_count ?? 0,
  } as const;
}

type Statusline = NonNullable<ReturnType<typeof parseStatusline>>;

/** Compute local session counters from successive observations of the same session. */
export function updateStatuslineState(
  previous: StatuslineState | undefined,
  observation: {
    readonly sessionKey: string | null;
    readonly used: number | null;
    readonly totalIn: number;
    readonly now: number;
  },
): StatuslineState {
  const { sessionKey, used, totalIn, now } = observation;
  if (previous?.sessionKey !== sessionKey || previous.startedAt > now) {
    return { sessionKey, startedAt: now, baselineIn: totalIn, used, compactions: 0 };
  }
  const dropped = used !== null && previous.used !== null && used < previous.used * 0.7;
  const compactions = previous.compactions + Number(dropped);
  // A state without a baseline cannot say how many tokens predate startedAt, so measurement restarts here.
  const origin =
    previous.baselineIn === undefined
      ? { startedAt: now, baselineIn: totalIn }
      : { startedAt: previous.startedAt, baselineIn: previous.baselineIn };
  return { sessionKey, ...origin, used: used ?? previous.used, compactions };
}

function recentSessions(history: StatuslineHistory | undefined): readonly StatuslineState[] {
  if (history === undefined) return [];
  const { others = [], ...latest } = history;
  return [latest, ...others];
}

/** Update the observed session and keep the other recent sessions, dropping the least recently rendered. */
export function updateStatuslineHistory(
  history: StatuslineHistory | undefined,
  observation: Parameters<typeof updateStatuslineState>[1],
): StatuslineHistory {
  const sessions = recentSessions(history);
  const previous = sessions.find(({ sessionKey }) => sessionKey === observation.sessionKey);
  return {
    ...updateStatuslineState(previous, observation),
    others: sessions.filter(({ sessionKey }) => sessionKey !== observation.sessionKey).slice(0, MAX_SESSIONS - 1),
  };
}

function tokens(count: number): string {
  if (count >= 999_950) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

function minutes(value: number): string {
  const whole = Math.floor(value);
  return whole >= 60 ? `${Math.floor(whole / 60)}h${whole % 60}m` : `${whole}m`;
}

function zone(percent: number | null): readonly [string, number] {
  if (percent === null) return ['[??]Unknown', 2];
  if (percent < 50) return ['[OK]Good', 32];
  if (percent < 70) return ['[!!]Caution', 33];
  if (percent < 90) return ['[!!]Warning', 33];
  return ['[XX]Critical', 31];
}

function colorize(enabled: boolean) {
  return (code: number | string, value: string) => (enabled ? `\u001b[${code}m${value}\u001b[0m` : value);
}

type Paint = ReturnType<typeof colorize>;

function limitText(windows: readonly LimitWindow[], provider: StatuslineProvider, paint: Paint): string {
  const round = provider === 'claude' ? Math.floor : Math.round;
  return windows
    .flatMap(({ name, usedPercent }) => {
      if (!/^(?:3p-)?(?:5h|7d)$/.test(name) || usedPercent === null) return [];
      const value = round(usedPercent);
      const color = value >= 80 ? 31 : value >= 60 ? 33 : 32;
      return [`${name}:${paint(color, `${value}%`)}`];
    })
    .join(' ');
}

function agyDetails(status: Statusline, paint: Paint): readonly string[] {
  const colors: Readonly<Record<string, number>> = { idle: 32, working: 36, tool: 33, error: 31 };
  const color = Object.hasOwn(colors, status.agentState) ? colors[status.agentState] : undefined;
  const agent = color === undefined ? status.agentState : paint(color, status.agentState);
  const cycle = status.cycleMode === undefined ? '' : ` ${paint(2, `(${status.cycleMode})`)}`;
  const counters = (
    [
      ['sub', status.subagents],
      ['task', status.tasks],
      ['art', status.artifacts],
    ] as const
  )
    .flatMap(([name, count]) => (count > 0 ? [`${name}:${count}`] : []))
    .join(' ');
  return [`State:${agent}${cycle}`, counters];
}

export function renderStatusline(
  status: Statusline,
  state: StatuslineState,
  options: {
    readonly provider: StatuslineProvider;
    readonly now: number;
    readonly windows: readonly LimitWindow[];
    readonly color: boolean;
  },
): string {
  const paint = colorize(options.color);
  const elapsed = Math.max(1, Math.floor((options.now - state.startedAt) / 1_000));
  // Unknown usage must not read as an empty context, so the remaining capacity and ETA stay unknown too.
  const remaining = status.size === null || status.used === null ? null : Math.max(0, status.size - status.used);
  const addedIn = Math.max(0, status.totalIn - (state.baselineIn ?? status.totalIn));
  const rate = elapsed > 60 ? Math.floor((addedIn * 60) / elapsed) : 0;
  const eta = rate > 0 && remaining !== null && remaining > 0 ? minutes(remaining / rate) : '--';
  const filled = Math.floor(((status.percent ?? 0) * 12) / 100);
  const used = status.used === null ? '--' : tokens(status.used);
  const bar = `[${'#'.repeat(filled)}${'-'.repeat(12 - filled)}]`;
  const [zoneName, zoneColor] = zone(status.percent);
  const line1 = [
    `${paint(`1;${zoneColor}`, status.model)} ${used}/${status.size === null ? '--' : tokens(status.size)} ${paint(zoneColor, bar)} ${status.percent ?? '--'}% ${paint(zoneColor, zoneName)}`,
    `In:${paint(36, tokens(status.totalIn))} Out:${paint(36, tokens(status.totalOut))}`,
    `Rem:${remaining === null ? '--' : paint(32, tokens(remaining))} ETA:${eta}`,
    state.compactions > 0 ? paint(33, `compact:${state.compactions}`) : '',
    limitText(options.windows, options.provider, paint),
  ];
  const line2 = [
    `T:${minutes(elapsed / 60)}`,
    `Burn:${rate > 0 ? tokens(rate) : '--'}/min`,
    status.cost === undefined ? '' : `Cost:$${status.cost.toFixed(2)}`,
    ...(options.provider === 'claude'
      ? [`+${status.linesAdded}/-${status.linesRemoved}lines`]
      : agyDetails(status, paint)),
  ];
  return [line1, line2].map((parts) => parts.filter(Boolean).join(` ${paint(2, '|')} `)).join('\n');
}
