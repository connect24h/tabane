import type { AppContext } from '../app/context.ts';

/** Writable text destination, independent of a process or terminal. */
export interface TextOutput {
  write(text: string): unknown;
}

/** Process dependencies supplied by the executable or a test. */
export interface CliIO {
  readonly stdout: TextOutput;
  readonly stderr: TextOutput;
  readonly stdin: AsyncIterable<string | Uint8Array>;
  /** Available for commands initiated in an interactive terminal. */
  readonly prompt?: (question: string) => Promise<string>;
  readonly context: AppContext;
  readonly signal?: AbortSignal;
  readonly exitCode?: (code: number) => void;
}

/** Runs a parsed command and returns its exit code. */
export type Command = (args: readonly string[], io: CliIO) => Promise<number>;
