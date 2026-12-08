// Antigravity's gen_metadata.data layout is undocumented; token counts are estimates.
// The field mapping is inferred from sample Antigravity conversation databases, checked 2026-12-03.
// Field 1 -> field 4 holds usage: 2 = uncached input, 5 = cached input, 3 = output.
// Output field 3 matched thinking (9) + text (10) in those samples; this is an estimate, not a published schema.
import { tokenCountsSchema } from '../../core/usage.ts';
import type { TokenCounts } from '../../core/usage.ts';

type Field =
  | { readonly field: number; readonly wire: 0; readonly value: bigint }
  | { readonly field: number; readonly wire: 2; readonly value: Uint8Array };

function readVarint(buffer: Uint8Array, start: number): readonly [bigint, number] {
  let result = 0n;
  for (let offset = 0; offset < 10; offset++) {
    const byte = buffer[start + offset];
    if (byte === undefined) throw new Error('Truncated protobuf varint');
    if (offset === 9 && byte > 1) throw new Error('Protobuf varint exceeds 64 bits');
    result |= BigInt(byte & 0x7f) << BigInt(offset * 7);
    if (byte < 0x80) return [result, start + offset + 1];
  }
  throw new Error('Protobuf varint too long');
}

function parseFields(buffer: Uint8Array): readonly Field[] {
  const fields: Field[] = [];
  let index = 0;
  while (index < buffer.length) {
    const [key, next] = readVarint(buffer, index);
    index = next;
    if (key > 0xffffffffn) throw new Error('Invalid protobuf tag');
    const field = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (field === 0) throw new Error('Invalid protobuf field');
    if (wire === 0) {
      const [value, end] = readVarint(buffer, index);
      fields.push({ field, wire, value });
      index = end;
    } else if (wire === 2) {
      const [length, end] = readVarint(buffer, index);
      if (length > BigInt(buffer.length - end)) throw new Error('Truncated protobuf field');
      fields.push({ field, wire, value: buffer.subarray(end, end + Number(length)) });
      index = end + Number(length);
    } else if (wire === 1 || wire === 5) {
      index += wire === 1 ? 8 : 4;
      if (index > buffer.length) throw new Error('Truncated fixed protobuf field');
    } else {
      throw new Error('Unsupported protobuf wire type');
    }
  }
  return fields;
}

function messageFields(fields: readonly Field[], field: number): readonly Field[] {
  // Singular protobuf submessages merge across occurrences; scalars inside them are last-wins.
  return fields.flatMap((item) => (item.field === field && item.wire === 2 ? parseFields(item.value) : []));
}

/** Reads the step creation time (field 1, a protobuf Timestamp) from steps.metadata. */
export function decodeAgyStepTime(buffer: Uint8Array): Date | null {
  // Matches gen_metadata.idx to steps.idx in local Antigravity databases checked 2026-12-09.
  try {
    const fields = messageFields(parseFields(buffer), 1);
    const integers = fields.filter((field) => field.wire === 0);
    const seconds = integers.findLast((field) => field.field === 1)?.value;
    const nanos = integers.findLast((field) => field.field === 2)?.value ?? 0n;
    if (seconds === undefined || seconds > 253402300799n || nanos > 999999999n) return null;
    return new Date(Number(seconds * 1000n + nanos / 1000000n));
  } catch {
    return null;
  }
}

/** Decodes the estimated usage fields in one SQLite blob; unknown or malformed shapes are skipped. */
export function decodeAgyUsage(buffer: Uint8Array): TokenCounts | null {
  try {
    const usage = messageFields(messageFields(parseFields(buffer), 1), 4);
    const integers = new Map<number, bigint>();
    for (const field of usage) {
      if (field.wire === 0 && [2, 3, 5].includes(field.field)) integers.set(field.field, field.value);
    }
    if (integers.size === 0 || [...integers.values()].some((value) => value > BigInt(Number.MAX_SAFE_INTEGER)))
      return null;
    const parsed = tokenCountsSchema.safeParse({
      input: Number(integers.get(2) ?? 0n),
      cachedInput: Number(integers.get(5) ?? 0n),
      cacheWrite: 0,
      output: Number(integers.get(3) ?? 0n),
    });
    return parsed.success ? parsed.data : null;
  } catch {
    // A CLI upgrade or a partially written record can have a different protobuf shape.
    return null;
  }
}
