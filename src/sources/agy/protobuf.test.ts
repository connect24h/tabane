import { expect, it } from 'vitest';
import { decodeAgyUsage } from './protobuf.ts';

function varint(value: bigint): number[] {
  const bytes: number[] = [];
  let remaining = value;
  while (remaining >= 128n) {
    bytes.push(Number(remaining & 127n) | 128);
    remaining >>= 7n;
  }
  return [...bytes, Number(remaining)];
}

function message(field: number, bytes: readonly number[]): number[] {
  return [...varint(BigInt(field * 8 + 2)), ...varint(BigInt(bytes.length)), ...bytes];
}

function row(bytes: readonly number[]): Uint8Array {
  return new Uint8Array(message(1, message(4, bytes)));
}

it.each([1n << 53n, 1n << 56n, 1n << 63n, (1n << 64n) - 1n])(
  'keeps usage alongside a valid large sibling varint (%s)',
  (large) => {
    const sibling = [72, ...varint(large)];
    const expected = { input: 12, cachedInput: 5, cacheWrite: 0, output: 9 };
    expect(decodeAgyUsage(row([...sibling, 16, 12, 24, 9, 40, 5]))).toEqual(expected);
    expect(
      decodeAgyUsage(new Uint8Array([...sibling, ...message(1, [...sibling, ...message(4, [16, 12, 24, 9, 40, 5])])])),
    ).toEqual(expected);
  },
);

it.each([2, 3, 5])('ignores a row with an unsafe final usage field %s', (field) => {
  expect(decodeAgyUsage(row([16, 12, field * 8, ...varint(1n << 53n)]))).toBeNull();
});

it('accepts safe integer boundaries and cached-only rows', () => {
  expect(decodeAgyUsage(row([40, 5]))).toEqual({ input: 0, cachedInput: 5, cacheWrite: 0, output: 0 });
  expect(decodeAgyUsage(row([16, ...varint(BigInt(Number.MAX_SAFE_INTEGER))]))?.input).toBe(Number.MAX_SAFE_INTEGER);
});

it('merges repeated messages and keeps the final scalar, including after an unsafe value', () => {
  const bytes = [
    ...message(1, message(4, [16, ...varint(1n << 63n), 24, 3])),
    ...message(1, [...message(4, [16, 12, 24, 7]), ...message(4, [24, 9, 40, 5])]),
  ];
  expect(decodeAgyUsage(new Uint8Array(bytes))).toEqual({ input: 12, cachedInput: 5, cacheWrite: 0, output: 9 });
});

it('rejects truncated, overflowing and overlong varints', () => {
  for (const bytes of [
    [72, 128],
    [72, ...Array<number>(9).fill(255), 2],
    [72, ...Array<number>(10).fill(128), 0],
  ]) {
    expect(decodeAgyUsage(row([...bytes, 16, 12]))).toBeNull();
  }
});
