// The two OpenRouter endpoints tabane reads, with schemas for their responses.
// Source: https://openrouter.ai/docs/api-reference (checked 2026-12-03).

import { z } from 'zod';
import { modelNameSchema } from '../../core/usage.ts';
import type { Fetch } from '../../core/http.ts';

export const OPENROUTER_API = 'https://openrouter.ai/api/v1';

/** Every request gives up after this long, so a hanging connection never stalls `tabane collect`. */
export const REQUEST_TIMEOUT_MS = 20_000;

const amount = z.number().nonnegative();
// Counts are documented as integers; null or a missing field means "none" in practice.
const count = z
  .number()
  .nonnegative()
  .nullish()
  .transform((value) => Math.round(value ?? 0));

/**
 * One row of GET /activity: usage of one model through one provider endpoint on one UTC day.
 * Unknown fields are ignored so that additions to the API do not break collection.
 */
export const activityRowSchema = z.looseObject({
  /** UTC day; a time part, if the API ever adds one, is dropped */
  date: z
    .unknown()
    .transform((value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '')),
  model: modelNameSchema,
  prompt_tokens: count,
  completion_tokens: count,
  reasoning_tokens: count,
  cached_tokens: count,
  requests: count,
  /** USD */
  usage: amount.nullish().transform((value) => value ?? 0),
});

// Bound the full response before readActivity parses each row independently.
export const activityResponseSchema = z.looseObject({ data: z.array(z.unknown()).max(100_000) });

/** GET /key: the calling key's spend and limit. */
export const keyInfoSchema = z.looseObject({
  /** Total USD spent with this key */
  usage: amount,
  /** USD spent today (UTC) */
  usage_daily: amount.nullish().transform((value) => value ?? 0),
  limit: amount.nullable().optional(),
  limit_remaining: z.number().nullable().optional(),
});
export type KeyInfo = z.output<typeof keyInfoSchema>;

export const keyResponseSchema = z.looseObject({ data: keyInfoSchema });

/** The activity response is at most 100,000 rows of a few hundred bytes; far larger is not it. */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

/** Raised by readBoundedText; its message holds only the endpoint, so it may pass through as is. */
class ResponseTooLargeError extends Error {
  override readonly name = 'ResponseTooLargeError';
}

/** Reads a response body, giving up past the limit instead of buffering whatever the server sends. */
async function readBoundedText(response: Response, endpoint: string): Promise<string> {
  if (response.body === null) return '';
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new ResponseTooLargeError(`OpenRouter ${endpoint} response is too large`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export interface RequestDeps {
  readonly fetch: Fetch;
  /** Defaults to REQUEST_TIMEOUT_MS; tests shorten it */
  readonly timeoutMs?: number;
}

/**
 * GETs an endpoint with the key and parses the JSON body. Error messages contain the endpoint and
 * status only: never the key, and never the body, which could echo request details.
 */
export async function getJson<T extends z.ZodType>(
  endpoint: '/activity' | '/key',
  key: string,
  schema: T,
  deps: RequestDeps,
  signal: AbortSignal,
): Promise<z.output<T>> {
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await deps.fetch(`${OPENROUTER_API}${endpoint}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      // A redirect would carry the request somewhere we did not choose; refuse it outright.
      redirect: 'error',
      signal: AbortSignal.any([signal, timeout]),
    });
    text = await readBoundedText(response, endpoint);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof ResponseTooLargeError) throw error;
    // The caught error is deliberately not attached as `cause`: fetch implementations may put
    // request details there, and the request carries the key. Its name is enough to act on.
    const reason = timeout.aborted
      ? `did not answer within ${(deps.timeoutMs ?? REQUEST_TIMEOUT_MS) / 1000} s`
      : `request failed (${error instanceof Error ? error.name : 'unknown error'})`;
    // eslint-disable-next-line preserve-caught-error -- see above: the cause may contain the key
    throw new Error(`OpenRouter ${endpoint} ${reason}`);
  }

  if (!response.ok) {
    const hint =
      response.status === 401 || response.status === 403
        ? endpoint === '/activity'
          ? '; the activity mode needs a management key'
          : '; check the key'
        : '';
    throw new Error(`OpenRouter ${endpoint} returned HTTP ${response.status}${hint}`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`OpenRouter ${endpoint} returned invalid JSON`);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const paths = [...new Set(result.error.issues.map((issue) => issue.path.join('.') || '(root)'))].slice(0, 5);
    throw new Error(`OpenRouter ${endpoint} response has an unexpected shape at ${paths.join(', ')}`);
  }
  return result.data;
}
