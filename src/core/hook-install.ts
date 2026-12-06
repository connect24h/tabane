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

export function updateJsonStatusLine(input: string, setting: ReturnType<typeof statusLineSetting>): string {
  const settings = settingsSchema.parse(JSON.parse(input.replace(/^\uFEFF/, '')));
  return JSON.stringify({ ...settings, statusLine: setting }, null, 2) + '\n';
}

export function codexStatusLineDefinition(newline = '\n'): string {
  return ['status_line = [', ...CODEX_STATUS_LINE.map((field) => '  "' + field + '",'), ']'].join(newline);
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

// Basic quoted keys can spell each letter of tui with a Unicode escape.
const TUI_KEY = String.raw`(?:tui|'tui'|"(?:t|\\u0074|\\U00000074)(?:u|\\u0075|\\U00000075)(?:i|\\u0069|\\U00000069)")`;
const TUI_HEADER = new RegExp(String.raw`^\[[ \t]*${TUI_KEY}[ \t]*\]$`, 'u');
const TUI_ASSIGNMENT = new RegExp(String.raw`^${TUI_KEY}[ \t]*[.=]`, 'u');
const STATUS_LINE_KEY = /^(?:status_line|"status_line"|'status_line')[ \t]*=[ \t]*/;

/** Edit the [tui] assignment in place, or return null for a top-level tui key. */
export function updateCodexStatusLine(input: string): string | null {
  const newline = input.includes('\r\n') ? '\r\n' : '\n';
  const definition = codexStatusLineDefinition(newline);
  let header: Statement | undefined;
  let atRoot = true;
  for (const statement of statements(input)) {
    const text = input.slice(statement.start, statement.end);
    if (header === undefined) {
      if (TUI_HEADER.test(text)) header = statement;
      if (text.startsWith('[')) atRoot = false;
      if (atRoot && TUI_ASSIGNMENT.test(text)) return null;
      continue;
    }
    if (text.startsWith('[')) break;
    const key = STATUS_LINE_KEY.exec(text);
    if (key !== null) {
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
