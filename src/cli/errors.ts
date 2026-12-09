import type { ErrorCode } from '../core/errors.ts';
import { errorMessage, TabaneError } from '../core/errors.ts';
import { terminalSafeText } from '../core/terminal-text.ts';
import type { CliIO } from './io.ts';

const HINTS: Readonly<Record<ErrorCode, string>> = {
  CONFIG_MISSING: "Run tabane init to create this machine's configuration.",
  CONFIG_INVALID: 'Check your config and arguments; run tabane --help for usage.',
  LEDGER_UNREADABLE: 'Check your decryption keys and restore the affected ledger file from a backup if needed.',
  KEY_MISSING: 'Check that the configured identity file exists on this machine.',
  KEY_INSECURE: 'Restrict the key file permissions with chmod 600.',
  STORAGE_FAILED: 'Check the storage path, remote settings and access permissions.',
  SOURCE_INVALID: 'Check the source definition and run tabane source test <definition.json>.',
  SOURCE_FAILED: 'Check that the source logs or credentials are readable.',
};

/**
 * Prints an actionable error, with a stack only when explicitly requested. Unexpected messages can quote
 * file names or other input, so terminal control characters are removed before printing.
 */
export function printError(error: unknown, io: CliIO): void {
  const message = error instanceof TabaneError ? error.message : `unexpected error: ${errorMessage(error)}`;
  io.stderr.write(`tabane: ${terminalSafeText(message)}\n`);
  if (error instanceof TabaneError) io.stderr.write(`Hint: ${HINTS[error.code]}\n`);
  if (io.context.environment.variables.TABANE_DEBUG === '1' && error instanceof Error && error.stack) {
    io.stderr.write(`${terminalSafeText(error.stack)}\n`);
  }
}
