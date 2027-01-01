/**
 * @file cryptoPrimitives.ts
 * @brief FIPS 180-4 SHA-256, FIPS 197 AES-128/192/256, IEEE 1619 XTS-AES, AES-CBC, RFC 3610 AES-CCM, and zeroization helpers.
 * @license Apache-2.0
 */

import {
  readU16Le,
  readU32Be,
  readU32Le
} from "../binaryRead";

// ---------------------------------------------------------------------------
// Utility Helpers & Secure Memory Wiping
// ---------------------------------------------------------------------------

export function wipeBytes(...buffers: Array<Uint8Array | Int32Array | Uint32Array | null | undefined>): void {
  for (const b of buffers) {
    if (b) b.fill(0);
  }
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function readU64Be(buf: Uint8Array, off: number): number {
  if (off + 7 >= buf.length) return 0;
  return readU32Be(buf, off) * 4294967296 + readU32Be(buf, off + 4);
}

export function writeU64LeToBlock(block: Uint8Array, off: number, val: number): void {
  const lo = val >>> 0;
  const hi = Math.floor(val / 4294967296) >>> 0;
  block[off] = lo & 0xff;
  block[off + 1] = (lo >>> 8) & 0xff;
  block[off + 2] = (lo >>> 16) & 0xff;
  block[off + 3] = (lo >>> 24) & 0xff;
  block[off + 4] = hi & 0xff;
  block[off + 5] = (hi >>> 8) & 0xff;
  block[off + 6] = (hi >>> 16) & 0xff;
  block[off + 7] = (hi >>> 24) & 0xff;
}

export function decodeNullTermAscii(buf: Uint8Array, start: number, maxLen: number): string {
  const end = Math.min(buf.length, start + maxLen);
  let out = '';
  for (let i = start; i < end; i++) {
    const c = buf[i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}

export function formatGuidLe(buf: Uint8Array, off: number): string {
  if (off + 16 > buf.length) return '';
  const hex = (n: number, pad = 2) => n.toString(16).toLowerCase().padStart(pad, '0');
  const d1 = readU32Le(buf, off);
  const d2 = readU16Le(buf, off + 4);
  const d3 = readU16Le(buf, off + 6);
  const d4 = Array.from(buf.subarray(off + 8, off + 10)).map(b => hex(b)).join('');
  const d5 = Array.from(buf.subarray(off + 10, off + 16)).map(b => hex(b)).join('');
  return `${hex(d1, 8)}-${hex(d2, 4)}-${hex(d3, 4)}-${d4}-${d5}`;
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const b = Buffer.from(b64, 'base64');
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// FIPS 180-4 Pure-TypeScript SHA-256 (High-Speed Synchronous for 1M Stretch)
// ---------------------------------------------------------------------------

const SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

export const SHA256_IV = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

export function sha256CompressBlock(
  state: Int32Array,
  block: Uint8Array,
  offset: number,
  w: Int32Array
): void {
  for (let i = 0; i < 16; i++) {
    const p = offset + i * 4;
    w[i] = (block[p] << 24) | (block[p + 1] << 16) | (block[p + 2] << 8) | block[p + 3];
  }
  for (let i = 16; i < 64; i++) {
    const w15 = w[i - 15];
    const w2 = w[i - 2];
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }

  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];

  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) | 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) | 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) | 0;
  }

  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
  state[5] = (state[5] + f) | 0;
  state[6] = (state[6] + g) | 0;
  state[7] = (state[7] + h) | 0;
}

export function sha256(data: Uint8Array): Uint8Array {
  const state = new Int32Array(SHA256_IV);
  const w = new Int32Array(64);
  const bitLen = data.length * 8;
  const fullBlocks = Math.floor(data.length / 64);
  for (let i = 0; i < fullBlocks; i++) {
    sha256CompressBlock(state, data, i * 64, w);
  }

  const rem = data.length - fullBlocks * 64;
  const padBlocks = rem >= 56 ? 128 : 64;
  const tail = new Uint8Array(padBlocks);
  tail.set(data.subarray(fullBlocks * 64));
  tail[rem] = 0x80;

  const hiBits = Math.floor(bitLen / 4294967296);
  const loBits = bitLen >>> 0;
  const lenOff = padBlocks - 8;
  tail[lenOff] = (hiBits >>> 24) & 0xff;
  tail[lenOff + 1] = (hiBits >>> 16) & 0xff;
  tail[lenOff + 2] = (hiBits >>> 8) & 0xff;
  tail[lenOff + 3] = hiBits & 0xff;
  tail[lenOff + 4] = (loBits >>> 24) & 0xff;
  tail[lenOff + 5] = (loBits >>> 16) & 0xff;
  tail[lenOff + 6] = (loBits >>> 8) & 0xff;
  tail[lenOff + 7] = loBits & 0xff;

  for (let i = 0; i < padBlocks; i += 64) {
    sha256CompressBlock(state, tail, i, w);
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    const v = state[i];
    out[i * 4] = (v >>> 24) & 0xff;
    out[i * 4 + 1] = (v >>> 16) & 0xff;
    out[i * 4 + 2] = (v >>> 8) & 0xff;
    out[i * 4 + 3] = v & 0xff;
  }
  wipeBytes(state, w, tail);
  return out;
}

// ---------------------------------------------------------------------------
// FIPS 197 AES-128 / AES-192 / AES-256 Block Cipher
// ---------------------------------------------------------------------------

// prettier-ignore
const AES_SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
]);

// prettier-ignore
const AES_INV_SBOX = new Uint8Array([
  0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
  0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
  0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
  0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
  0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
  0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
  0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
  0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
  0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
  0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
  0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
  0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
  0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
  0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
  0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
  0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d
]);

const AES_RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

const XTIME = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  XTIME[i] = ((i << 1) ^ (i & 0x80 ? 0x1b : 0)) & 0xff;
}

function gfMul(a: number, b: number): number {
  let p = 0;
  let aa = a & 0xff;
  let bb = b & 0xff;
  for (let i = 0; i < 8; i++) {
    if (bb & 1) p ^= aa;
    aa = XTIME[aa];
    bb >>>= 1;
  }
  return p;
}

export class AesCipher {
  private readonly nr: number;
  private readonly rk: Uint8Array;
  private readonly state = new Uint8Array(16);

  constructor(key: Uint8Array) {
    if (key.length !== 16 && key.length !== 24 && key.length !== 32) {
      throw new Error(`Unsupported AES key length: ${key.length} bytes`);
    }
    const nk = key.length >>> 2;
    this.nr = nk + 6;
    const totalWords = 4 * (this.nr + 1);
    this.rk = new Uint8Array(totalWords * 4);
    this.rk.set(key);

    for (let i = nk; i < totalWords; i++) {
      const prevOff = (i - 1) * 4;
      let t0 = this.rk[prevOff];
      let t1 = this.rk[prevOff + 1];
      let t2 = this.rk[prevOff + 2];
      let t3 = this.rk[prevOff + 3];

      if (i % nk === 0) {
        const tmp = t0;
        t0 = AES_SBOX[t1] ^ AES_RCON[Math.floor(i / nk) - 1];
        t1 = AES_SBOX[t2];
        t2 = AES_SBOX[t3];
        t3 = AES_SBOX[tmp];
      } else if (nk > 6 && i % nk === 4) {
        t0 = AES_SBOX[t0];
        t1 = AES_SBOX[t1];
        t2 = AES_SBOX[t2];
        t3 = AES_SBOX[t3];
      }

      const backOff = (i - nk) * 4;
      const curOff = i * 4;
      this.rk[curOff] = this.rk[backOff] ^ t0;
      this.rk[curOff + 1] = this.rk[backOff + 1] ^ t1;
      this.rk[curOff + 2] = this.rk[backOff + 2] ^ t2;
      this.rk[curOff + 3] = this.rk[backOff + 3] ^ t3;
    }
  }

  wipe(): void {
    this.rk.fill(0);
    this.state.fill(0);
  }

  encryptBlock(input: Uint8Array, output: Uint8Array, inOff = 0, outOff = 0): void {
    const s = this.state;
    const rk = this.rk;
    for (let i = 0; i < 16; i++) s[i] = input[inOff + i] ^ rk[i];

    for (let round = 1; round < this.nr; round++) {
      // SubBytes + ShiftRows
      const b0 = AES_SBOX[s[0]];
      const b1 = AES_SBOX[s[5]];
      const b2 = AES_SBOX[s[10]];
      const b3 = AES_SBOX[s[15]];
      const b4 = AES_SBOX[s[4]];
      const b5 = AES_SBOX[s[9]];
      const b6 = AES_SBOX[s[14]];
      const b7 = AES_SBOX[s[3]];
      const b8 = AES_SBOX[s[8]];
      const b9 = AES_SBOX[s[13]];
      const b10 = AES_SBOX[s[2]];
      const b11 = AES_SBOX[s[7]];
      const b12 = AES_SBOX[s[12]];
      const b13 = AES_SBOX[s[1]];
      const b14 = AES_SBOX[s[6]];
      const b15 = AES_SBOX[s[11]];

      const ro = round * 16;
      // MixColumns + AddRoundKey
      let t = b0 ^ b1 ^ b2 ^ b3;
      s[0] = b0 ^ XTIME[b0 ^ b1] ^ t ^ rk[ro];
      s[1] = b1 ^ XTIME[b1 ^ b2] ^ t ^ rk[ro + 1];
      s[2] = b2 ^ XTIME[b2 ^ b3] ^ t ^ rk[ro + 2];
      s[3] = b3 ^ XTIME[b3 ^ b0] ^ t ^ rk[ro + 3];

      t = b4 ^ b5 ^ b6 ^ b7;
      s[4] = b4 ^ XTIME[b4 ^ b5] ^ t ^ rk[ro + 4];
      s[5] = b5 ^ XTIME[b5 ^ b6] ^ t ^ rk[ro + 5];
      s[6] = b6 ^ XTIME[b6 ^ b7] ^ t ^ rk[ro + 6];
      s[7] = b7 ^ XTIME[b7 ^ b4] ^ t ^ rk[ro + 7];

      t = b8 ^ b9 ^ b10 ^ b11;
      s[8] = b8 ^ XTIME[b8 ^ b9] ^ t ^ rk[ro + 8];
      s[9] = b9 ^ XTIME[b9 ^ b10] ^ t ^ rk[ro + 9];
      s[10] = b10 ^ XTIME[b10 ^ b11] ^ t ^ rk[ro + 10];
      s[11] = b11 ^ XTIME[b11 ^ b8] ^ t ^ rk[ro + 11];

      t = b12 ^ b13 ^ b14 ^ b15;
      s[12] = b12 ^ XTIME[b12 ^ b13] ^ t ^ rk[ro + 12];
      s[13] = b13 ^ XTIME[b13 ^ b14] ^ t ^ rk[ro + 13];
      s[14] = b14 ^ XTIME[b14 ^ b15] ^ t ^ rk[ro + 14];
      s[15] = b15 ^ XTIME[b15 ^ b12] ^ t ^ rk[ro + 15];
    }

    const last = this.nr * 16;
    output[outOff] = AES_SBOX[s[0]] ^ rk[last];
    output[outOff + 1] = AES_SBOX[s[5]] ^ rk[last + 1];
    output[outOff + 2] = AES_SBOX[s[10]] ^ rk[last + 2];
    output[outOff + 3] = AES_SBOX[s[15]] ^ rk[last + 3];
    output[outOff + 4] = AES_SBOX[s[4]] ^ rk[last + 4];
    output[outOff + 5] = AES_SBOX[s[9]] ^ rk[last + 5];
    output[outOff + 6] = AES_SBOX[s[14]] ^ rk[last + 6];
    output[outOff + 7] = AES_SBOX[s[3]] ^ rk[last + 7];
    output[outOff + 8] = AES_SBOX[s[8]] ^ rk[last + 8];
    output[outOff + 9] = AES_SBOX[s[13]] ^ rk[last + 9];
    output[outOff + 10] = AES_SBOX[s[2]] ^ rk[last + 10];
    output[outOff + 11] = AES_SBOX[s[7]] ^ rk[last + 11];
    output[outOff + 12] = AES_SBOX[s[12]] ^ rk[last + 12];
    output[outOff + 13] = AES_SBOX[s[1]] ^ rk[last + 13];
    output[outOff + 14] = AES_SBOX[s[6]] ^ rk[last + 14];
    output[outOff + 15] = AES_SBOX[s[11]] ^ rk[last + 15];
  }

  decryptBlock(input: Uint8Array, output: Uint8Array, inOff = 0, outOff = 0): void {
    const s = this.state;
    const rk = this.rk;
    const last = this.nr * 16;
    for (let i = 0; i < 16; i++) s[i] = input[inOff + i] ^ rk[last + i];

    for (let round = this.nr - 1; round >= 1; round--) {
      // InvShiftRows + InvSubBytes
      const b0 = AES_INV_SBOX[s[0]];
      const b1 = AES_INV_SBOX[s[13]];
      const b2 = AES_INV_SBOX[s[10]];
      const b3 = AES_INV_SBOX[s[7]];
      const b4 = AES_INV_SBOX[s[4]];
      const b5 = AES_INV_SBOX[s[1]];
      const b6 = AES_INV_SBOX[s[14]];
      const b7 = AES_INV_SBOX[s[11]];
      const b8 = AES_INV_SBOX[s[8]];
      const b9 = AES_INV_SBOX[s[5]];
      const b10 = AES_INV_SBOX[s[2]];
      const b11 = AES_INV_SBOX[s[15]];
      const b12 = AES_INV_SBOX[s[12]];
      const b13 = AES_INV_SBOX[s[9]];
      const b14 = AES_INV_SBOX[s[6]];
      const b15 = AES_INV_SBOX[s[3]];

      const ro = round * 16;
      const u0 = b0 ^ rk[ro], u1 = b1 ^ rk[ro + 1], u2 = b2 ^ rk[ro + 2], u3 = b3 ^ rk[ro + 3];
      s[0] = gfMul(u0, 14) ^ gfMul(u1, 11) ^ gfMul(u2, 13) ^ gfMul(u3, 9);
      s[1] = gfMul(u0, 9) ^ gfMul(u1, 14) ^ gfMul(u2, 11) ^ gfMul(u3, 13);
      s[2] = gfMul(u0, 13) ^ gfMul(u1, 9) ^ gfMul(u2, 14) ^ gfMul(u3, 11);
      s[3] = gfMul(u0, 11) ^ gfMul(u1, 13) ^ gfMul(u2, 9) ^ gfMul(u3, 14);

      const u4 = b4 ^ rk[ro + 4], u5 = b5 ^ rk[ro + 5], u6 = b6 ^ rk[ro + 6], u7 = b7 ^ rk[ro + 7];
      s[4] = gfMul(u4, 14) ^ gfMul(u5, 11) ^ gfMul(u6, 13) ^ gfMul(u7, 9);
      s[5] = gfMul(u4, 9) ^ gfMul(u5, 14) ^ gfMul(u6, 11) ^ gfMul(u7, 13);
      s[6] = gfMul(u4, 13) ^ gfMul(u5, 9) ^ gfMul(u6, 14) ^ gfMul(u7, 11);
      s[7] = gfMul(u4, 11) ^ gfMul(u5, 13) ^ gfMul(u6, 9) ^ gfMul(u7, 14);

      const u8 = b8 ^ rk[ro + 8], u9 = b9 ^ rk[ro + 9], u10 = b10 ^ rk[ro + 10], u11 = b11 ^ rk[ro + 11];
      s[8] = gfMul(u8, 14) ^ gfMul(u9, 11) ^ gfMul(u10, 13) ^ gfMul(u11, 9);
      s[9] = gfMul(u8, 9) ^ gfMul(u9, 14) ^ gfMul(u10, 11) ^ gfMul(u11, 13);
      s[10] = gfMul(u8, 13) ^ gfMul(u9, 9) ^ gfMul(u10, 14) ^ gfMul(u11, 11);
      s[11] = gfMul(u8, 11) ^ gfMul(u9, 13) ^ gfMul(u10, 9) ^ gfMul(u11, 14);

      const u12 = b12 ^ rk[ro + 12], u13 = b13 ^ rk[ro + 13], u14 = b14 ^ rk[ro + 14], u15 = b15 ^ rk[ro + 15];
      s[12] = gfMul(u12, 14) ^ gfMul(u13, 11) ^ gfMul(u14, 13) ^ gfMul(u15, 9);
      s[13] = gfMul(u12, 9) ^ gfMul(u13, 14) ^ gfMul(u14, 11) ^ gfMul(u15, 13);
      s[14] = gfMul(u12, 13) ^ gfMul(u13, 9) ^ gfMul(u14, 14) ^ gfMul(u15, 11);
      s[15] = gfMul(u12, 11) ^ gfMul(u13, 13) ^ gfMul(u14, 9) ^ gfMul(u15, 14);
    }

    output[outOff] = AES_INV_SBOX[s[0]] ^ rk[0];
    output[outOff + 1] = AES_INV_SBOX[s[13]] ^ rk[1];
    output[outOff + 2] = AES_INV_SBOX[s[10]] ^ rk[2];
    output[outOff + 3] = AES_INV_SBOX[s[7]] ^ rk[3];
    output[outOff + 4] = AES_INV_SBOX[s[4]] ^ rk[4];
    output[outOff + 5] = AES_INV_SBOX[s[1]] ^ rk[5];
    output[outOff + 6] = AES_INV_SBOX[s[14]] ^ rk[6];
    output[outOff + 7] = AES_INV_SBOX[s[11]] ^ rk[7];
    output[outOff + 8] = AES_INV_SBOX[s[8]] ^ rk[8];
    output[outOff + 9] = AES_INV_SBOX[s[5]] ^ rk[9];
    output[outOff + 10] = AES_INV_SBOX[s[2]] ^ rk[10];
    output[outOff + 11] = AES_INV_SBOX[s[15]] ^ rk[11];
    output[outOff + 12] = AES_INV_SBOX[s[12]] ^ rk[12];
    output[outOff + 13] = AES_INV_SBOX[s[9]] ^ rk[13];
    output[outOff + 14] = AES_INV_SBOX[s[6]] ^ rk[14];
    output[outOff + 15] = AES_INV_SBOX[s[3]] ^ rk[15];
  }
}

// ---------------------------------------------------------------------------
// IEEE 1619 XTS-AES & AES-CBC Modes
// ---------------------------------------------------------------------------

function gf128MulX(tweak: Uint8Array): void {
  let carry = 0;
  for (let i = 0; i < 16; i++) {
    const nextCarry = (tweak[i] >>> 7) & 1;
    tweak[i] = ((tweak[i] << 1) | carry) & 0xff;
    carry = nextCarry;
  }
  if (carry) tweak[0] ^= 0x87;
}

export function xtsEncryptSector(
  cipherData: AesCipher,
  cipherTweak: AesCipher,
  tweakNumber: number,
  plaintext: Uint8Array
): Uint8Array {
  const tweakIn = new Uint8Array(16);
  writeU64LeToBlock(tweakIn, 0, tweakNumber);
  const tweak = new Uint8Array(16);
  cipherTweak.encryptBlock(tweakIn, tweak);

  const out = new Uint8Array(plaintext.length);
  const fullBlocks = Math.floor(plaintext.length / 16);
  const tmp = new Uint8Array(16);

  for (let b = 0; b < fullBlocks; b++) {
    const off = b * 16;
    for (let i = 0; i < 16; i++) tmp[i] = plaintext[off + i] ^ tweak[i];
    cipherData.encryptBlock(tmp, out, 0, off);
    for (let i = 0; i < 16; i++) out[off + i] ^= tweak[i];
    gf128MulX(tweak);
  }
  return out;
}

export function xtsDecryptSector(
  cipherData: AesCipher,
  cipherTweak: AesCipher,
  tweakNumber: number,
  ciphertext: Uint8Array
): Uint8Array {
  const tweakIn = new Uint8Array(16);
  writeU64LeToBlock(tweakIn, 0, tweakNumber);
  const tweak = new Uint8Array(16);
  cipherTweak.encryptBlock(tweakIn, tweak);

  const out = new Uint8Array(ciphertext.length);
  const fullBlocks = Math.floor(ciphertext.length / 16);
  const tmp = new Uint8Array(16);

  for (let b = 0; b < fullBlocks; b++) {
    const off = b * 16;
    for (let i = 0; i < 16; i++) tmp[i] = ciphertext[off + i] ^ tweak[i];
    cipherData.decryptBlock(tmp, out, 0, off);
    for (let i = 0; i < 16; i++) out[off + i] ^= tweak[i];
    gf128MulX(tweak);
  }
  return out;
}

export function aesCbcEncryptSector(
  cipher: AesCipher,
  iv16: Uint8Array,
  plaintext: Uint8Array
): Uint8Array {
  const out = new Uint8Array(plaintext.length);
  const prev = iv16.slice(0, 16);
  const tmp = new Uint8Array(16);
  for (let off = 0; off + 16 <= plaintext.length; off += 16) {
    for (let i = 0; i < 16; i++) tmp[i] = plaintext[off + i] ^ prev[i];
    cipher.encryptBlock(tmp, out, 0, off);
    prev.set(out.subarray(off, off + 16));
  }
  return out;
}

export function aesCbcDecryptSector(
  cipher: AesCipher,
  iv16: Uint8Array,
  ciphertext: Uint8Array
): Uint8Array {
  const out = new Uint8Array(ciphertext.length);
  const prev = iv16.slice(0, 16);
  const tmp = new Uint8Array(16);
  for (let off = 0; off + 16 <= ciphertext.length; off += 16) {
    cipher.decryptBlock(ciphertext, tmp, off, 0);
    for (let i = 0; i < 16; i++) out[off + i] = tmp[i] ^ prev[i];
    prev.set(ciphertext.subarray(off, off + 16));
  }
  return out;
}

// ---------------------------------------------------------------------------
// RFC 3610 AES-CCM Authenticated Encryption / Decryption (Empty AAD for BitLocker)
// ---------------------------------------------------------------------------

function ccmComputeCtrAndTag(
  keyBytes: Uint8Array,
  nonce: Uint8Array,
  plaintextOrCipher: Uint8Array,
  macLen: number,
  encrypt: boolean
): { payload: Uint8Array; mac: Uint8Array } {
  if (nonce.length < 7 || nonce.length > 13) {
    throw new Error(`Invalid AES-CCM nonce length: ${nonce.length}`);
  }
  const L = 15 - nonce.length;
  const cipher = new AesCipher(keyBytes);
  try {
    const s0 = new Uint8Array(16);
    const ctrBlk = new Uint8Array(16);
    ctrBlk[0] = L - 1;
    ctrBlk.set(nonce, 1);
    cipher.encryptBlock(ctrBlk, s0);

    const payload = new Uint8Array(plaintextOrCipher.length);
    const keystream = new Uint8Array(16);
    let counter = 1;
    for (let off = 0; off < plaintextOrCipher.length; off += 16) {
      let c = counter++;
      for (let i = 15; i >= 16 - L; i--) {
        ctrBlk[i] = c & 0xff;
        c >>>= 8;
      }
      cipher.encryptBlock(ctrBlk, keystream);
      const take = Math.min(16, plaintextOrCipher.length - off);
      for (let i = 0; i < take; i++) {
        payload[off + i] = plaintextOrCipher[off + i] ^ keystream[i];
      }
    }

    const pt = encrypt ? plaintextOrCipher : payload;
    const macBlock = new Uint8Array(16);
    macBlock[0] = (((macLen - 2) / 2) << 3) | (L - 1);
    macBlock.set(nonce, 1);
    let pLen = pt.length;
    for (let i = 15; i >= 16 - L; i--) {
      macBlock[i] = pLen & 0xff;
      pLen >>>= 8;
    }

    const cbc = new Uint8Array(16);
    cipher.encryptBlock(macBlock, cbc);

    const padded = new Uint8Array(16);
    for (let off = 0; off < pt.length; off += 16) {
      padded.fill(0);
      const take = Math.min(16, pt.length - off);
      padded.set(pt.subarray(off, off + take));
      for (let i = 0; i < 16; i++) padded[i] ^= cbc[i];
      cipher.encryptBlock(padded, cbc);
    }

    const mac = new Uint8Array(macLen);
    for (let i = 0; i < macLen; i++) {
      mac[i] = cbc[i] ^ s0[i];
    }
    return { payload, mac };
  } finally {
    cipher.wipe();
  }
}

export function aesCcmEncrypt(
  keyBytes: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  macLen = 16
): { ciphertext: Uint8Array; mac: Uint8Array } {
  const res = ccmComputeCtrAndTag(keyBytes, nonce, plaintext, macLen, true);
  return { ciphertext: res.payload, mac: res.mac };
}

export function aesCcmDecryptAndVerify(
  keyBytes: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  expectedMac: Uint8Array
): Uint8Array {
  const res = ccmComputeCtrAndTag(keyBytes, nonce, ciphertext, expectedMac.length, false);
  if (!constantTimeEqual(res.mac, expectedMac)) {
    wipeBytes(res.payload, res.mac);
    throw new Error('AES-CCM 인증 태그(MAC) 불일치: 올바른 복구 키 또는 암호가 아닙니다.');
  }
  return res.payload;
}

