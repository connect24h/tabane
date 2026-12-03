/** Stable codes for failures a user can act on. The CLI maps them to messages and exit codes. */
export type ErrorCode =
  | 'CONFIG_MISSING'
  | 'CONFIG_INVALID'
  | 'LEDGER_UNREADABLE'
  | 'KEY_MISSING'
  | 'STORAGE_FAILED'
  | 'SOURCE_INVALID'
  | 'SOURCE_FAILED'
  | 'KEY_INSECURE';

/** An expected failure with a stable code. Messages must never contain secrets or file contents. */
export class TabaneError extends Error {
  override readonly name = 'TabaneError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Returns a short message for any thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
