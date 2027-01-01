/**
 * @file binaryRead.ts
 * @brief Zero-dependency little/big-endian integer reader helpers safe for
 *        standalone Web Workers (prevents transitive app/workerPool cycles).
 * @license Apache-2.0
 */

export function readU16Le(buf: Uint8Array, off: number): number {
  if (off + 1 >= buf.length) return 0;
  return buf[off] | (buf[off + 1] << 8);
}

export function readU16Be(buf: Uint8Array, off: number): number {
  if (off + 1 >= buf.length) return 0;
  return (buf[off] << 8) | buf[off + 1];
}

export function readU32Le(buf: Uint8Array, off: number): number {
  if (off + 3 >= buf.length) return 0;
  return (
    (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
  );
}

export function readU32Be(buf: Uint8Array, off: number): number {
  if (off + 3 >= buf.length) return 0;
  return (
    ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0
  );
}

export function readU64Le(buf: Uint8Array, off: number): number {
  if (off + 7 >= buf.length) return 0;
  return readU32Le(buf, off) + readU32Le(buf, off + 4) * 4294967296;
}
