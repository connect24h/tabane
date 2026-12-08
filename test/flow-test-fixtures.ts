import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const CLAUDE_MODEL = 'claude-opus-5-5';

/** A synthetic Claude Code assistant message with cached input. */
export function claudeLine(id: string, at: string, input: number): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: {
      id,
      role: 'assistant',
      model: CLAUDE_MODEL,
      usage: { input_tokens: input, output_tokens: 10, cache_read_input_tokens: 100 },
    },
  });
}

/** Writes synthetic Claude Code JSONL at the default projects path. */
export async function writeClaudeLog(home: string, lines: readonly string[]): Promise<void> {
  const dir = join(home, '.claude', 'projects', 'synthetic-project');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'session.jsonl'), `${lines.join('\n')}\n`);
}

/** A synthetic Codex token_count record with cumulative session totals. */
export function codexLine(timestamp: string, input_tokens: number, output_tokens: number): string {
  return JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens, output_tokens, cached_input_tokens: 3 },
      },
    },
  });
}
