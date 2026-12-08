import { z } from 'zod';

export type HookClient = 'claude' | 'agy' | 'codex';
export type HookInstallTarget = HookClient | 'all';

const settingsSchema = z.custom<Record<string, unknown>>(
  (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
);
const CODEX_STATUS_LINE = [
  'model-with-reasoning',
  'context-used',
  'context-remaining',
  'used-tokens',
  'five-hour-limit',
  'weekly-limit',
  'estimated-thread-cost',
  'run-state',
  'git-branch',
] as const;

/** Quote one executable name for the shell used by both status-line clients. */
export function statusLineSetting(client: 'claude' | 'agy', bin: string) {
  const executable = /^[A-Za-z0-9_./-]+$/.test(bin) ? bin : "'" + bin.replaceAll("'", "'\\''") + "'";
  return { type: 'command', command: executable + ' hook ' + client + '-statusline --rich' } as const;
}

export function updateJsonStatusLine(input: string, setting: ReturnType<typeof statusLineSetting>) {
  const settings = settingsSchema.parse(JSON.parse(input.replace(/^\uFEFF/, '')));
  const existing = settingsSchema.safeParse(settings.statusLine).data;
  if (existing?.type === setting.type && existing.command === setting.command && Object.keys(existing).length === 2) {
    return { after: input, replacesExisting: false };
  }
  return {
    after: JSON.stringify({ ...settings, statusLine: setting }, null, 2) + '\n',
    replacesExisting: Object.hasOwn(settings, 'statusLine'),
  };
}

export function codexStatusLineDefinition(newline = '\n'): string {
  return ['status_line = [', ...CODEX_STATUS_LINE.map((field) => '  "' + field + '",'), ']'].join(newline);
}

/** Classify the status line from parsed TOML without relying on its formatting. */
export function codexStatusLineState(settings: unknown): 'missing' | 'matching' | 'different' {
  const tui = settingsSchema.safeParse(settingsSchema.safeParse(settings).data?.tui).data;
  const value = tui?.status_line;
  if (value === undefined) return 'missing';
  return Array.isArray(value) &&
    value.length === CODEX_STATUS_LINE.length &&
    CODEX_STATUS_LINE.every((field, index) => field === value[index])
    ? 'matching'
    : 'different';
}

interface Statement {
  readonly start: number;
  readonly end: number;
}

// Match quoted strings before comments and brackets so a table or key inside a multiline value is
// invisible to the editor. A logical statement spans newlines inside arrays and inline tables.
const TOML_TOKEN =
  /"""(?:\\[\s\S]|"(?!"")|[^"\\])*"{3,5}|'''(?:'(?!'')|[^'])*'{3,5}|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*|\r?\n|[^\S\r\n]+|[[\]{}]|[^\s"'#[\]{}]+|./gu;

function* statements(input: string): Generator<Statement> {
  let depth = 0;
  let start: number | undefined;
  let end = 0;
  for (const { 0: token, index } of input.matchAll(TOML_TOKEN)) {
    if ((token === '\n' || token === '\r\n') && depth === 0) {
      if (start !== undefined) yield { start, end };
      start = undefined;
    }
    if (token.startsWith('#') || token.trim() === '') continue;
    start ??= index;
    end = index + token.length;
    if (token === '[' || token === '{') depth++;
    if (token === ']' || token === '}') depth--;
  }
  if (start !== undefined) yield { start, end };
}

const TOML_KEY = String.raw`([A-Za-z0-9_-]+|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*')`;
const TABLE_HEADER = new RegExp(String.raw`^\[[ \t]*${TOML_KEY}[ \t]*\]$`, 'u');
const KEY_PREFIX = new RegExp(String.raw`^${TOML_KEY}[ \t]*[.=]`, 'u');
const SIMPLE_ASSIGNMENT = new RegExp(String.raw`^${TOML_KEY}[ \t]*=[ \t]*`, 'u');

function decodeKey(key: string | undefined): string | undefined {
  if (key?.startsWith("'")) return key.slice(1, -1);
  if (!key?.startsWith('"')) return key;
  // Only Unicode escapes can decode to a character in the keys we edit.
  return key
    .slice(1, -1)
    .replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|.)/gu, (escape, short: unknown, long: unknown) => {
      const digits = typeof short === 'string' ? short : typeof long === 'string' ? long : '';
      const value = Number.parseInt(digits, 16);
      return value <= 0x10ffff ? String.fromCodePoint(value) : escape;
    });
}

/** Edit the [tui] assignment in place, or return null for a top-level tui key. */
export function updateCodexStatusLine(input: string): string | null {
  const newline = input.includes('\r\n') ? '\r\n' : '\n';
  const definition = codexStatusLineDefinition(newline);
  let header: Statement | undefined;
  let atRoot = true;
  for (const statement of statements(input)) {
    const text = input.slice(statement.start, statement.end);
    if (header === undefined) {
      if (decodeKey(TABLE_HEADER.exec(text)?.[1]) === 'tui') header = statement;
      if (text.startsWith('[')) atRoot = false;
      if (atRoot && decodeKey(KEY_PREFIX.exec(text)?.[1]) === 'tui') return null;
      continue;
    }
    if (text.startsWith('[')) break;
    const key = SIMPLE_ASSIGNMENT.exec(text);
    if (key !== null && decodeKey(key[1]) === 'status_line') {
      const value = definition.slice('status_line = '.length);
      return input.slice(0, statement.start + key[0].length) + value + input.slice(statement.end);
    }
  }
  if (header !== undefined) {
    const end = input.indexOf('\n', header.end);
    if (end === -1) return input + newline + definition + newline;
    return input.slice(0, end + 1) + definition + newline + input.slice(end + 1);
  }
  const separator = input === '' ? '' : input.endsWith('\n') ? newline : newline + newline;
  return input + separator + '[tui]' + newline + definition + newline;
}
