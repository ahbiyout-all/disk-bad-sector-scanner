/**
 * @file volumeCryptoDecryptor.ts
 * @brief Genuine pure-TypeScript + WebCrypto cryptographic volume decryption engine for
 *        Windows BitLocker (-FVE-FS-) and Linux LUKS v1/v2 (LUKS\xBA\xBE) containers.
 *
 * Implements:
 *  - FIPS 197 AES-128 / AES-192 / AES-256 block cipher
 *  - IEEE 1619 XTS-AES (GF(2^128) tweak multiplication, byte-offset LE & plain64)
 *  - AES-CBC (ESSIV-SHA256, plain64, BitLocker offset-encrypted IV)
 *  - RFC 3610 AES-CCM authenticated decryption/encryption (VMK/FVEK unwrapping + MAC check)
 *  - Pure-TS FIPS 180-4 SHA-256 & 1,048,576-round BitLocker VMK key stretcher
 *  - BitLocker 48-digit recovery password (mod-11 check digits) & UTF-16LE passphrase KDF
 *  - LUKS1 & LUKS2 PBKDF2 header/keyslot parser + AF-merge (anti-forensic splitter)
 *
 * Security: All passphrases, recovery passwords, FVEKs, and LUKS master keys remain strictly
 * in volatile memory and are wiped immediately via wipeBytes() / wipeKeys() on lock or failure.
 * @license Apache-2.0
 */

import { detectVbrBootInfo, parsePartitionTableFromRawBytes } from './partitionParser';
import {
  DecryptedVolumeOverlay,
  getMediaSectorSize,
  getMediaTotalBytes,
  RawMediaTarget,
  readMediaByteRange,
  readU16Be,
  readU16Le,
  readU32Be,
  readU32Le,
  readU64Le,
  unwrapBaseMediaTarget,
  yieldToUi
} from './recovery/recoveryMediaIo';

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

function readU64Be(buf: Uint8Array, off: number): number {
  if (off + 7 >= buf.length) return 0;
  return readU32Be(buf, off) * 4294967296 + readU32Be(buf, off + 4);
}

function writeU64LeToBlock(block: Uint8Array, off: number, val: number): void {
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

function decodeNullTermAscii(buf: Uint8Array, start: number, maxLen: number): string {
  const end = Math.min(buf.length, start + maxLen);
  let out = '';
  for (let i = start; i < end; i++) {
    const c = buf[i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}

function formatGuidLe(buf: Uint8Array, off: number): string {
  if (off + 16 > buf.length) return '';
  const hex = (n: number, pad = 2) => n.toString(16).toLowerCase().padStart(pad, '0');
  const d1 = readU32Le(buf, off);
  const d2 = readU16Le(buf, off + 4);
  const d3 = readU16Le(buf, off + 6);
  const d4 = Array.from(buf.subarray(off + 8, off + 10)).map(b => hex(b)).join('');
  const d5 = Array.from(buf.subarray(off + 10, off + 16)).map(b => hex(b)).join('');
  return `${hex(d1, 8)}-${hex(d2, 4)}-${hex(d3, 4)}-${d4}-${d5}`;
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const b = Buffer.from(b64, 'base64');
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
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

const SHA256_IV = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

function sha256CompressBlock(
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

// ---------------------------------------------------------------------------
// BitLocker 48-Digit Recovery Password & VMK 1,048,576-Round Stretch
// ---------------------------------------------------------------------------

export interface BitLockerRecoveryKeyValidation {
  valid: boolean;
  digitsOnly: string;
  formatted: string;
  intermediateKey: Uint8Array;
  invalidGroupIndexes: number[];
  errorMessage?: string;
}

export function validateBitLockerRecoveryPassword(input: string): BitLockerRecoveryKeyValidation {
  const digits = input.replace(/[^0-9]/g, '');
  const invalidGroupIndexes: number[] = [];

  if (digits.length !== 48) {
    return {
      valid: false,
      digitsOnly: digits,
      formatted: digits,
      intermediateKey: new Uint8Array(0),
      invalidGroupIndexes,
      errorMessage: `BitLocker 복구 키는 정확히 48자리 숫자여야 합니다 (현재 ${digits.length}자리).`
    };
  }

  const intermediateKey = new Uint8Array(16);
  const groups: string[] = [];

  for (let g = 0; g < 8; g++) {
    const grp = digits.slice(g * 6, (g + 1) * 6);
    groups.push(grp);
    const val = parseInt(grp, 10);
    if (!Number.isFinite(val) || val % 11 !== 0 || val >= 720896) {
      invalidGroupIndexes.push(g);
    } else {
      const word = Math.floor(val / 11);
      intermediateKey[g * 2] = word & 0xff;
      intermediateKey[g * 2 + 1] = (word >>> 8) & 0xff;
    }
  }

  if (invalidGroupIndexes.length > 0) {
    wipeBytes(intermediateKey);
    return {
      valid: false,
      digitsOnly: digits,
      formatted: groups.join('-'),
      intermediateKey: new Uint8Array(0),
      invalidGroupIndexes,
      errorMessage: `복구 키 체크섬 오류: ${invalidGroupIndexes.map(i => `${i + 1}번째`).join(', ')} 6자리 그룹이 BitLocker Mod-11 검증 규칙을 통과하지 못했습니다.`
    };
  }

  return {
    valid: true,
    digitsOnly: digits,
    formatted: groups.join('-'),
    intermediateKey,
    invalidGroupIndexes: []
  };
}

/**
 * Generates a valid 48-digit BitLocker recovery password from a 16-byte intermediate key.
 */
export function encodeBitLockerRecoveryPasswordFromKey(intermediateKey16: Uint8Array): string {
  if (intermediateKey16.length !== 16) {
    throw new Error('Intermediate key must be 16 bytes.');
  }
  const groups: string[] = [];
  for (let g = 0; g < 8; g++) {
    const word = intermediateKey16[g * 2] | (intermediateKey16[g * 2 + 1] << 8);
    groups.push(String(word * 11).padStart(6, '0'));
  }
  return groups.join('-');
}

export function deriveBitLockerPassphraseBaseHash(passphrase: string): Uint8Array {
  const utf16 = new Uint8Array(passphrase.length * 2);
  for (let i = 0; i < passphrase.length; i++) {
    const code = passphrase.charCodeAt(i);
    utf16[i * 2] = code & 0xff;
    utf16[i * 2 + 1] = (code >>> 8) & 0xff;
  }
  const h1 = sha256(utf16);
  const h2 = sha256(h1);
  wipeBytes(utf16, h1);
  return h2;
}

/**
 * Performs BitLocker VMK key stretching:
 * H_0 = 0^32; for i = 0..rounds-1: H_{i+1} = SHA256(H_i || baseKeyHash || salt16 || uint64_le(i))
 */
export async function stretchBitLockerKey(
  baseKeyHash32: Uint8Array,
  salt16: Uint8Array,
  rounds = 1048576,
  onProgress?: (percent: number, detail: string) => void
): Promise<Uint8Array> {
  if (baseKeyHash32.length !== 32 || salt16.length !== 16) {
    throw new Error('BitLocker key stretching requires 32-byte base hash and 16-byte salt.');
  }
  const block1 = new Uint8Array(64);
  const block2 = new Uint8Array(64);
  block1.set(baseKeyHash32, 32);
  block2.set(salt16, 0);
  // Message length = 32 + 32 + 16 + 8 = 88 bytes = 704 bits = 0x02C0
  block2[24] = 0x80;
  block2[62] = 0x02;
  block2[63] = 0xc0;

  const state = new Int32Array(8);
  const w = new Int32Array(64);

  for (let i = 0; i < rounds; i++) {
    block2[16] = i & 0xff;
    block2[17] = (i >>> 8) & 0xff;
    block2[18] = (i >>> 16) & 0xff;
    block2[19] = (i >>> 24) & 0xff;
    // block2[20..23] remains 0 since rounds <= 2^20

    state.set(SHA256_IV);
    sha256CompressBlock(state, block1, 0, w);
    sha256CompressBlock(state, block2, 0, w);

    for (let s = 0; s < 8; s++) {
      const v = state[s];
      block1[s * 4] = (v >>> 24) & 0xff;
      block1[s * 4 + 1] = (v >>> 16) & 0xff;
      block1[s * 4 + 2] = (v >>> 8) & 0xff;
      block1[s * 4 + 3] = v & 0xff;
    }

    if (onProgress && (i & 0xffff) === 0xffff) {
      const pct = Math.min(99, Math.round(((i + 1) / rounds) * 100));
      onProgress(pct, `BitLocker 키 스트레칭 진행 중 (${(i + 1).toLocaleString()} / ${rounds.toLocaleString()})...`);
      await yieldToUi();
    }
  }

  const out = block1.slice(0, 32);
  wipeBytes(block1, block2, state, w);
  return out;
}

// ---------------------------------------------------------------------------
// BitLocker Metadata Inspector & Volume Unlocker
// ---------------------------------------------------------------------------

export interface BitLockerVmkInfo {
  guid: string;
  protectionType: number;
  protectionLabel: string;
  stretchSalt?: Uint8Array;
  ccmNonce?: Uint8Array;
  ccmMac?: Uint8Array;
  ccmCiphertext?: Uint8Array;
  clearKeyRaw?: Uint8Array;
}

export interface BitLockerHeaderSummary {
  valid: boolean;
  volumeGuid: string;
  bytesPerSector: number;
  encryptedVolumeSize: number;
  encryptionMethodCode: number;
  encryptionMethodLabel: string;
  metadataOffsets: number[];
  vmks: BitLockerVmkInfo[];
  hasRecoveryPasswordProtector: boolean;
  hasPassphraseProtector: boolean;
  hasClearKeyProtector: boolean;
  hasFvek: boolean;
  fvekCcm?: { nonce: Uint8Array; mac: Uint8Array; ciphertext: Uint8Array };
  volumeHeaderOffset?: number;
  volumeHeaderSize?: number;
  diagnosticNote: string;
}

function getBitLockerMethodInfo(code: number): { label: string; keyLen: number; mode: 'xts' | 'cbc' | 'diffuser' | 'unknown' } {
  const c = code & 0xffff;
  switch (c) {
    case 0x8005:
      return { label: 'AES-XTS-256', keyLen: 64, mode: 'xts' };
    case 0x8004:
      return { label: 'AES-XTS-128', keyLen: 32, mode: 'xts' };
    case 0x8003:
      return { label: 'AES-CBC-256', keyLen: 32, mode: 'cbc' };
    case 0x8002:
      return { label: 'AES-CBC-128', keyLen: 16, mode: 'cbc' };
    case 0x8001:
      return { label: 'AES-CBC-256 + Elephant Diffuser', keyLen: 64, mode: 'diffuser' };
    case 0x8000:
      return { label: 'AES-CBC-128 + Elephant Diffuser', keyLen: 32, mode: 'diffuser' };
    default:
      return { label: `BitLocker Method (0x${c.toString(16)})`, keyLen: 32, mode: 'unknown' };
  }
}

function getBitLockerProtectionLabel(pt: number): string {
  switch (pt) {
    case 0x0000:
      return 'Clear Key';
    case 0x0100:
      return 'TPM';
    case 0x0200:
      return 'Smartcard / Certificate';
    case 0x0500:
      return 'External Startup Key (.BEK)';
    case 0x0800:
      return 'Recovery Password (48-Digit)';
    case 0x2000:
      return 'Passphrase';
    default:
      return `Protector (0x${pt.toString(16).padStart(4, '0')})`;
  }
}

function parseFveDatums(
  buf: Uint8Array,
  startOff: number,
  endOff: number
): {
  vmks: BitLockerVmkInfo[];
  fvekCcm?: { nonce: Uint8Array; mac: Uint8Array; ciphertext: Uint8Array };
  volumeHeaderOffset?: number;
  volumeHeaderSize?: number;
} {
  const vmks: BitLockerVmkInfo[] = [];
  let fvekCcm: { nonce: Uint8Array; mac: Uint8Array; ciphertext: Uint8Array } | undefined;
  let volumeHeaderOffset: number | undefined;
  let volumeHeaderSize: number | undefined;

  let pos = startOff;
  while (pos + 8 <= endOff) {
    const datumSize = readU16Le(buf, pos);
    const entryType = readU16Le(buf, pos + 2);
    const valueType = readU16Le(buf, pos + 4);
    if (datumSize < 8 || pos + datumSize > endOff) break;

    if (entryType === 0x0002 || valueType === 0x0008) {
      // VMK Entry (8B datum header + 16B GUID + 8B nonce + 2B protectionType + 2B padding = 36B before nested sub-datums)
      if (datumSize >= 36) {
        const guid = formatGuidLe(buf, pos + 8);
        const protectionType = readU16Le(buf, pos + 32);
        const info: BitLockerVmkInfo = {
          guid,
          protectionType,
          protectionLabel: getBitLockerProtectionLabel(protectionType)
        };
        let subPos = pos + 36;
        const subEnd = pos + datumSize;
        while (subPos + 8 <= subEnd) {
          const subSize = readU16Le(buf, subPos);
          const subValueType = readU16Le(buf, subPos + 4);
          if (subSize < 8 || subPos + subSize > subEnd) break;

          if (subValueType === 0x0003 && subSize >= 28) {
            // Stretch Key: +8 algo(u32), +12 salt(16B)
            info.stretchSalt = buf.slice(subPos + 12, subPos + 28);
          } else if (subValueType === 0x0005 && subSize > 36) {
            // AES-CCM Encrypted Key: +8 nonce(12B), +20 mac(16B), +36 ciphertext
            info.ccmNonce = buf.slice(subPos + 8, subPos + 20);
            info.ccmMac = buf.slice(subPos + 20, subPos + 36);
            info.ccmCiphertext = buf.slice(subPos + 36, subPos + subSize);
          } else if (subValueType === 0x0001 && subSize >= 12) {
            info.clearKeyRaw = buf.slice(subPos + 12, subPos + subSize);
          }
          subPos += subSize;
        }
        vmks.push(info);
      }
    } else if (entryType === 0x0003 && valueType === 0x0005 && datumSize > 36) {
      fvekCcm = {
        nonce: buf.slice(pos + 8, pos + 20),
        mac: buf.slice(pos + 20, pos + 36),
        ciphertext: buf.slice(pos + 36, pos + datumSize)
      };
    } else if ((entryType === 0x000f || valueType === 0x000f) && datumSize >= 24) {
      volumeHeaderOffset = readU64Le(buf, pos + 8);
      volumeHeaderSize = readU64Le(buf, pos + 16);
    }

    pos += datumSize;
  }

  return { vmks, fvekCcm, volumeHeaderOffset, volumeHeaderSize };
}

export async function inspectBitLockerVolumeHeader(
  target: RawMediaTarget,
  volumeOffsetBytes: number,
  volumeLengthBytes?: number
): Promise<BitLockerHeaderSummary> {
  const baseTarget = unwrapBaseMediaTarget(target);
  const totalBytes = getMediaTotalBytes(baseTarget);
  const volLen = volumeLengthBytes && volumeLengthBytes > 0 ? volumeLengthBytes : Math.max(0, totalBytes - volumeOffsetBytes);
  const vbr = await readMediaByteRange(baseTarget, volumeOffsetBytes, 512);
  if (vbr.length < 512) {
    throw new Error('BitLocker 볼륨 부트 섹터를 읽을 수 없습니다.');
  }
  const fveSig = String.fromCharCode(...vbr.subarray(3, 11));
  if (fveSig !== '-FVE-FS-') {
    throw new Error(`유효한 BitLocker(-FVE-FS-) 시그니처가 아닙니다.`);
  }
  const bytesPerSector = readU16Le(vbr, 11) || getMediaSectorSize(baseTarget) || 512;

  const candidateOffsets = [
    readU64Le(vbr, 0xb0),
    readU64Le(vbr, 0xb8),
    readU64Le(vbr, 0xc0)
  ].filter(off => off >= 512 && off + 112 <= volLen);

  if (candidateOffsets.length === 0) {
    throw new Error('BitLocker FVE 메타데이터 블록 오프셋을 VBR에서 찾을 수 없습니다.');
  }

  for (const metaRelOff of candidateOffsets) {
    const metaBuf = await readMediaByteRange(baseTarget, volumeOffsetBytes + metaRelOff, Math.min(65536, volLen - metaRelOff));
    if (metaBuf.length < 112) continue;
    const blockSig = String.fromCharCode(...metaBuf.subarray(0, 8));
    if (blockSig !== '-FVE-FS-') continue;

    const encryptedVolumeSize = readU64Le(metaBuf, 0x10) || volLen;
    const metadataSize = readU32Le(metaBuf, 0x40);
    const fveHeaderSize = readU32Le(metaBuf, 0x48) || 48;
    const volumeGuid = formatGuidLe(metaBuf, 0x50);
    const encryptionMethodCode = readU32Le(metaBuf, 0x64) || 0x8005;
    const methodInfo = getBitLockerMethodInfo(encryptionMethodCode);

    const entriesStart = 0x40 + fveHeaderSize;
    const entriesEnd = metadataSize > entriesStart && metadataSize <= metaBuf.length
      ? 0x40 + metadataSize <= metaBuf.length
        ? 0x40 + metadataSize
        : metaBuf.length
      : metaBuf.length;

    const parsed = parseFveDatums(metaBuf, entriesStart, Math.min(metaBuf.length, entriesEnd));

    return {
      valid: true,
      volumeGuid,
      bytesPerSector,
      encryptedVolumeSize,
      encryptionMethodCode,
      encryptionMethodLabel: methodInfo.label,
      metadataOffsets: candidateOffsets,
      vmks: parsed.vmks,
      hasRecoveryPasswordProtector: parsed.vmks.some(v => v.protectionType === 0x0800),
      hasPassphraseProtector: parsed.vmks.some(v => v.protectionType === 0x2000),
      hasClearKeyProtector: parsed.vmks.some(v => v.protectionType === 0x0000),
      hasFvek: Boolean(parsed.fvekCcm),
      fvekCcm: parsed.fvekCcm,
      volumeHeaderOffset: parsed.volumeHeaderOffset,
      volumeHeaderSize: parsed.volumeHeaderSize,
      diagnosticNote: `BitLocker ${methodInfo.label} · VMK 보호기 ${parsed.vmks.length}개 (${parsed.vmks.map(v => v.protectionLabel).join(', ')})`
    };
  }

  throw new Error('유효한 BitLocker FVE 메타데이터 블록(-FVE-FS-)을 판독하지 못했습니다.');
}

function unwrapKeyDatumBytes(decryptedDatum: Uint8Array): { algoCode: number; keyBytes: Uint8Array } {
  // Standard Key Datum (0x0001): u16 size, u16 entryType, u16 valueType(0x0001), u16 flags, u32 algo, keyBytes...
  if (decryptedDatum.length >= 12) {
    const dSize = readU16Le(decryptedDatum, 0);
    const vType = readU16Le(decryptedDatum, 4);
    if (vType === 0x0001 && dSize >= 12 && dSize <= decryptedDatum.length) {
      const algoCode = readU32Le(decryptedDatum, 8);
      return { algoCode, keyBytes: decryptedDatum.slice(12, dSize) };
    }
  }
  return { algoCode: 0, keyBytes: decryptedDatum.slice() };
}

export async function unlockBitLockerVolume(
  target: RawMediaTarget,
  options: {
    volumeOffsetBytes: number;
    volumeLengthBytes?: number;
    label?: string;
    recoveryPassword?: string;
    passphrase?: string;
    bekKeyBytes?: Uint8Array;
    stretchRoundsOverride?: number;
    onProgress?: (percent: number, detail: string) => void;
  }
): Promise<DecryptedVolumeOverlay> {
  const baseTarget = unwrapBaseMediaTarget(target);
  const totalMedia = getMediaTotalBytes(baseTarget);
  const volLen =
    options.volumeLengthBytes && options.volumeLengthBytes > 0
      ? options.volumeLengthBytes
      : Math.max(0, totalMedia - options.volumeOffsetBytes);

  options.onProgress?.(5, 'BitLocker FVE 메타데이터 헤더 분석 중...');
  const summary = await inspectBitLockerVolumeHeader(baseTarget, options.volumeOffsetBytes, volLen);
  if (!summary.fvekCcm) {
    throw new Error('BitLocker FVEK(볼륨 암호화 키) 엔트리를 찾을 수 없습니다.');
  }

  const rounds = options.stretchRoundsOverride ?? 1048576;
  let vmkBytes: Uint8Array | null = null;
  let protectorUsed = '';

  const sensitiveBuffers: Array<Uint8Array | null | undefined> = [];

  try {
    if (options.recoveryPassword && options.recoveryPassword.trim().length > 0) {
      const val = validateBitLockerRecoveryPassword(options.recoveryPassword);
      if (!val.valid) {
        throw new Error(val.errorMessage || '올바르지 않은 48자리 BitLocker 복구 키입니다.');
      }
      sensitiveBuffers.push(val.intermediateKey);
      const baseHash = sha256(val.intermediateKey);
      sensitiveBuffers.push(baseHash);

      const recVmks = summary.vmks.filter(v => v.protectionType === 0x0800 && v.ccmNonce && v.ccmMac && v.ccmCiphertext);
      const candidates = recVmks.length > 0 ? recVmks : summary.vmks.filter(v => v.ccmNonce && v.ccmMac && v.ccmCiphertext);
      if (candidates.length === 0) {
        throw new Error('이 BitLocker 볼륨에는 복구 암호(48자리)로 잠금 해제 가능한 VMK 보호기가 없습니다.');
      }

      let lastErr: Error | null = null;
      for (const vmkInfo of candidates) {
        let stretched: Uint8Array | null = null;
        try {
          stretched = vmkInfo.stretchSalt
            ? await stretchBitLockerKey(baseHash, vmkInfo.stretchSalt, rounds, options.onProgress)
            : baseHash;
          const plainDatum = aesCcmDecryptAndVerify(
            stretched,
            vmkInfo.ccmNonce!,
            vmkInfo.ccmCiphertext!,
            vmkInfo.ccmMac!
          );
          const parsed = unwrapKeyDatumBytes(plainDatum);
          wipeBytes(plainDatum);
          vmkBytes = parsed.keyBytes;
          protectorUsed = 'Recovery Password (48-Digit)';
          break;
        } catch (err: any) {
          lastErr = err;
        } finally {
          if (stretched && stretched !== baseHash) wipeBytes(stretched);
        }
      }
      if (!vmkBytes) {
        throw lastErr || new Error('입력한 48자리 BitLocker 복구 키가 일치하지 않습니다.');
      }
    } else if (options.passphrase && options.passphrase.length > 0) {
      const baseHash = deriveBitLockerPassphraseBaseHash(options.passphrase);
      sensitiveBuffers.push(baseHash);

      const passVmks = summary.vmks.filter(v => v.protectionType === 0x2000 && v.ccmNonce && v.ccmMac && v.ccmCiphertext);
      const candidates = passVmks.length > 0 ? passVmks : summary.vmks.filter(v => v.ccmNonce && v.ccmMac && v.ccmCiphertext);
      if (candidates.length === 0) {
        throw new Error('이 BitLocker 볼륨에는 암호(Passphrase)로 잠금 해제 가능한 VMK 보호기가 없습니다.');
      }

      let lastErr: Error | null = null;
      for (const vmkInfo of candidates) {
        let stretched: Uint8Array | null = null;
        try {
          stretched = vmkInfo.stretchSalt
            ? await stretchBitLockerKey(baseHash, vmkInfo.stretchSalt, rounds, options.onProgress)
            : baseHash;
          const plainDatum = aesCcmDecryptAndVerify(
            stretched,
            vmkInfo.ccmNonce!,
            vmkInfo.ccmCiphertext!,
            vmkInfo.ccmMac!
          );
          const parsed = unwrapKeyDatumBytes(plainDatum);
          wipeBytes(plainDatum);
          vmkBytes = parsed.keyBytes;
          protectorUsed = 'BitLocker Passphrase';
          break;
        } catch (err: any) {
          lastErr = err;
        } finally {
          if (stretched && stretched !== baseHash) wipeBytes(stretched);
        }
      }
      if (!vmkBytes) {
        throw lastErr || new Error('입력한 BitLocker 암호(Passphrase)가 일치하지 않습니다.');
      }
    } else if (options.bekKeyBytes && options.bekKeyBytes.length >= 32) {
      const keyNorm = options.bekKeyBytes.length === 32 ? options.bekKeyBytes.slice() : sha256(options.bekKeyBytes);
      sensitiveBuffers.push(keyNorm);
      const candidates = summary.vmks.filter(v => v.ccmNonce && v.ccmMac && v.ccmCiphertext);
      for (const vmkInfo of candidates) {
        try {
          const plainDatum = aesCcmDecryptAndVerify(
            keyNorm,
            vmkInfo.ccmNonce!,
            vmkInfo.ccmCiphertext!,
            vmkInfo.ccmMac!
          );
          const parsed = unwrapKeyDatumBytes(plainDatum);
          wipeBytes(plainDatum);
          vmkBytes = parsed.keyBytes;
          protectorUsed = 'Startup Key (.BEK)';
          break;
        } catch {
          // try next VMK
        }
      }
      if (!vmkBytes) {
        throw new Error('제공된 BEK 키 파일로 VMK를 복호화할 수 없습니다.');
      }
    } else {
      const clearVmk = summary.vmks.find(v => v.protectionType === 0x0000 && v.clearKeyRaw);
      if (clearVmk?.clearKeyRaw) {
        vmkBytes = clearVmk.clearKeyRaw.slice();
        protectorUsed = 'Clear Key';
      } else {
        throw new Error('BitLocker 잠금 해제를 위해 48자리 복구 키, 암호 또는 BEK 키 파일을 입력해 주세요.');
      }
    }

    sensitiveBuffers.push(vmkBytes);
    options.onProgress?.(96, 'FVEK 볼륨 암호화 키 복호화 및 무결성 검증 중...');

    const plainFvekDatum = aesCcmDecryptAndVerify(
      vmkBytes,
      summary.fvekCcm.nonce,
      summary.fvekCcm.ciphertext,
      summary.fvekCcm.mac
    );
    const parsedFvek = unwrapKeyDatumBytes(plainFvekDatum);
    wipeBytes(plainFvekDatum);
    const fvek = parsedFvek.keyBytes;
    sensitiveBuffers.push(fvek);

    const effectiveMethod = getBitLockerMethodInfo(parsedFvek.algoCode || summary.encryptionMethodCode);
    if (effectiveMethod.mode === 'diffuser') {
      throw new Error(`레거시 ${effectiveMethod.label} (Elephant Diffuser) 모드는 현재 지원되지 않습니다 (AES-XTS / AES-CBC 지원).`);
    }
    if (effectiveMethod.mode === 'unknown') {
      throw new Error(`지원되지 않는 BitLocker 암호화 방식입니다: ${effectiveMethod.label}`);
    }

    const secSize = summary.bytesPerSector >= 512 ? summary.bytesPerSector : 512;
    let cData: AesCipher | null = null;
    let cTweak: AesCipher | null = null;

    if (effectiveMethod.mode === 'xts') {
      const half = Math.floor(fvek.length / 2);
      if (half !== 16 && half !== 32) {
        throw new Error(`Invalid BitLocker XTS FVEK length: ${fvek.length}`);
      }
      cData = new AesCipher(fvek.subarray(0, half));
      cTweak = new AesCipher(fvek.subarray(half));
    } else {
      cData = new AesCipher(fvek.subarray(0, Math.min(fvek.length, 32)));
    }

    const decryptSectorWithOffset = (byteOffsetFromVolStart: number, ciphertextSec: Uint8Array): Uint8Array => {
      if (effectiveMethod.mode === 'xts') {
        return xtsDecryptSector(cData!, cTweak!, byteOffsetFromVolStart, ciphertextSec);
      }
      const ivIn = new Uint8Array(16);
      writeU64LeToBlock(ivIn, 0, byteOffsetFromVolStart);
      const iv = new Uint8Array(16);
      cData!.encryptBlock(ivIn, iv);
      return aesCbcDecryptSector(cData!, iv, ciphertextSec);
    };

    // Recover original Volume Header / NTFS Boot Sector if backed up in FVE metadata
    let plaintextPrefixBytes: Uint8Array | undefined;
    if (
      summary.volumeHeaderOffset !== undefined &&
      summary.volumeHeaderSize !== undefined &&
      summary.volumeHeaderSize >= secSize &&
      summary.volumeHeaderOffset + summary.volumeHeaderSize <= volLen
    ) {
      const hdrBytesCap = Math.min(summary.volumeHeaderSize, 65536);
      const encHdr = await readMediaByteRange(
        baseTarget,
        options.volumeOffsetBytes + summary.volumeHeaderOffset,
        hdrBytesCap
      );
      if (encHdr.length >= secSize) {
        const tryAtHeaderOff = decryptSectorWithOffset(summary.volumeHeaderOffset, encHdr.subarray(0, secSize));
        const vbrAtHdrOff = detectVbrBootInfo(Array.from(tryAtHeaderOff.subarray(0, 512)));
        const useVolHdrOffsetAsTweak = Boolean(vbrAtHdrOff?.signatureValid && vbrAtHdrOff.filesystem !== 'BitLocker');

        const baseTweak = useVolHdrOffsetAsTweak ? summary.volumeHeaderOffset : 0;
        const recovered = new Uint8Array(encHdr.length);
        for (let off = 0; off + secSize <= encHdr.length; off += secSize) {
          recovered.set(
            decryptSectorWithOffset(baseTweak + off, encHdr.subarray(off, off + secSize)),
            off
          );
        }
        const checkFirst = detectVbrBootInfo(Array.from(recovered.subarray(0, 512)));
        if (checkFirst?.signatureValid && checkFirst.filesystem !== 'BitLocker') {
          plaintextPrefixBytes = recovered;
        }
      }
    }

    options.onProgress?.(100, `BitLocker 잠금 해제 완료 (${effectiveMethod.label})`);

    return {
      id: `bitlocker-${options.volumeOffsetBytes}-${summary.volumeGuid || Date.now()}`,
      kind: 'BitLocker',
      label: options.label || `BitLocker (${summary.volumeGuid.slice(0, 8)})`,
      volumeOffsetBytes: options.volumeOffsetBytes,
      volumeLengthBytes: volLen,
      payloadOffsetBytes: 0,
      payloadLengthBytes: volLen,
      cryptoSectorSize: secSize,
      cipherSummary: effectiveMethod.label,
      protectorSummary: protectorUsed,
      decryptSector: (sectorIndex: number, ciphertextSector: Uint8Array) =>
        decryptSectorWithOffset(sectorIndex * secSize, ciphertextSector),
      plaintextPrefixBytes,
      wipeKeys: () => {
        cData?.wipe();
        cTweak?.wipe();
        if (plaintextPrefixBytes) plaintextPrefixBytes.fill(0);
      }
    };
  } finally {
    wipeBytes(...sensitiveBuffers);
  }
}

// ---------------------------------------------------------------------------
// Linux LUKS v1 & v2 Parser, AF-Merge & Volume Unlocker
// ---------------------------------------------------------------------------

export interface LuksKeyslotInfo {
  index: number;
  active: boolean;
  kdfType: 'pbkdf2' | 'argon2id' | 'argon2i' | 'unknown';
  iterations: number;
  salt: Uint8Array;
  areaOffsetBytes: number;
  areaSizeBytes: number;
  stripes: number;
  hashAlg: string;
  encryptionSpec: string;
  keySizeBytes: number;
}

export interface LuksHeaderSummary {
  valid: boolean;
  version: 1 | 2;
  uuid: string;
  label: string;
  cipherSpec: string;
  hashSpec: string;
  keyBytes: number;
  payloadOffsetBytes: number;
  cryptoSectorSize: number;
  mkDigest: Uint8Array;
  mkDigestSalt: Uint8Array;
  mkDigestIterations: number;
  mkDigestHash: string;
  keyslots: LuksKeyslotInfo[];
  hasPbkdf2Slot: boolean;
  hasArgon2Only: boolean;
  diagnosticNote: string;
}

function normalizeWebCryptoHash(hashSpec: string): 'SHA-256' | 'SHA-512' | 'SHA-1' | 'SHA-384' {
  const h = hashSpec.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (h === 'sha512') return 'SHA-512';
  if (h === 'sha384') return 'SHA-384';
  if (h === 'sha1') return 'SHA-1';
  return 'SHA-256';
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('이 런타임에서는 WebCrypto SubtleCrypto가 비활성화되어 있습니다.');
  }
  return subtle;
}

export async function pbkdf2Derive(
  secretBytes: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  outBytes: number,
  hashSpec = 'sha256'
): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const safeSecret = new Uint8Array(secretBytes.length);
  safeSecret.set(secretBytes);
  const safeSalt = new Uint8Array(salt.length);
  safeSalt.set(salt);
  const keyMat = await subtle.importKey('raw', safeSecret, { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: safeSalt,
      iterations: Math.max(1, iterations),
      hash: normalizeWebCryptoHash(hashSpec)
    },
    keyMat,
    outBytes * 8
  );
  wipeBytes(safeSecret, safeSalt);
  return new Uint8Array(bits);
}

async function digestBytes(hashSpec: string, data: Uint8Array): Promise<Uint8Array> {
  const alg = normalizeWebCryptoHash(hashSpec);
  if (alg === 'SHA-256') {
    return sha256(data);
  }
  const subtle = getSubtleCrypto();
  const copy = new Uint8Array(data.length);
  copy.set(data);
  const dig = await subtle.digest(alg, copy);
  return new Uint8Array(dig);
}

async function afDiffuse(data: Uint8Array, hashSpec: string): Promise<Uint8Array> {
  const alg = normalizeWebCryptoHash(hashSpec);
  const digestLen = alg === 'SHA-512' ? 64 : alg === 'SHA-384' ? 48 : alg === 'SHA-1' ? 20 : 32;
  const fullChunks = Math.floor(data.length / digestLen);
  const rem = data.length % digestLen;
  const out = new Uint8Array(data.length);

  for (let i = 0; i < fullChunks; i++) {
    const inBuf = new Uint8Array(4 + digestLen);
    inBuf[0] = (i >>> 24) & 0xff;
    inBuf[1] = (i >>> 16) & 0xff;
    inBuf[2] = (i >>> 8) & 0xff;
    inBuf[3] = i & 0xff;
    inBuf.set(data.subarray(i * digestLen, (i + 1) * digestLen), 4);
    const dig = await digestBytes(hashSpec, inBuf);
    out.set(dig.subarray(0, digestLen), i * digestLen);
    wipeBytes(inBuf, dig);
  }
  if (rem > 0) {
    const inBuf = new Uint8Array(4 + rem);
    inBuf[0] = (fullChunks >>> 24) & 0xff;
    inBuf[1] = (fullChunks >>> 16) & 0xff;
    inBuf[2] = (fullChunks >>> 8) & 0xff;
    inBuf[3] = fullChunks & 0xff;
    inBuf.set(data.subarray(fullChunks * digestLen), 4);
    const dig = await digestBytes(hashSpec, inBuf);
    out.set(dig.subarray(0, rem), fullChunks * digestLen);
    wipeBytes(inBuf, dig);
  }
  return out;
}

export async function afMerge(
  splitKey: Uint8Array,
  blockBytes: number,
  stripes: number,
  hashSpec = 'sha256'
): Promise<Uint8Array> {
  if (splitKey.length < blockBytes * stripes) {
    throw new Error(`LUKS split key buffer too small (${splitKey.length} < ${blockBytes * stripes})`);
  }
  let buf = new Uint8Array(blockBytes);
  for (let i = 0; i < stripes - 1; i++) {
    const stripeOff = i * blockBytes;
    for (let j = 0; j < blockBytes; j++) {
      buf[j] ^= splitKey[stripeOff + j];
    }
    const diffused = await afDiffuse(buf, hashSpec);
    wipeBytes(buf);
    buf = diffused;
  }
  const lastOff = (stripes - 1) * blockBytes;
  for (let j = 0; j < blockBytes; j++) {
    buf[j] ^= splitKey[lastOff + j];
  }
  return buf;
}

export async function afSplit(
  masterKey: Uint8Array,
  stripes: number,
  hashSpec = 'sha256',
  rngFn?: (len: number) => Uint8Array
): Promise<Uint8Array> {
  const blockBytes = masterKey.length;
  const out = new Uint8Array(blockBytes * stripes);
  let buf = new Uint8Array(blockBytes);

  for (let i = 0; i < stripes - 1; i++) {
    const rnd = rngFn ? rngFn(blockBytes) : globalThis.crypto.getRandomValues(new Uint8Array(blockBytes));
    out.set(rnd, i * blockBytes);
    for (let j = 0; j < blockBytes; j++) buf[j] ^= rnd[j];
    const diffused = await afDiffuse(buf, hashSpec);
    wipeBytes(buf);
    buf = diffused;
  }
  const lastOff = (stripes - 1) * blockBytes;
  for (let j = 0; j < blockBytes; j++) {
    out[lastOff + j] = masterKey[j] ^ buf[j];
  }
  wipeBytes(buf);
  return out;
}

function buildLuksSectorDecrypter(
  cipherSpec: string,
  keyBytes: Uint8Array,
  sectorSize: number
): { decryptSector: (secIdx: number, cipherSec: Uint8Array) => Uint8Array; wipe: () => void; label: string } {
  const spec = cipherSpec.trim().toLowerCase();
  const isXts = spec.includes('xts');
  const isEssiv = spec.includes('essiv');
  const isCbc = spec.includes('cbc');

  if (isXts || !isCbc) {
    const half = Math.floor(keyBytes.length / 2);
    if (half !== 16 && half !== 32) {
      throw new Error(`지원되지 않는 LUKS XTS 키 길이: ${keyBytes.length}B`);
    }
    const cData = new AesCipher(keyBytes.subarray(0, half));
    const cTweak = new AesCipher(keyBytes.subarray(half));
    return {
      label: `AES-XTS-${half * 8} (${sectorSize}B)`,
      decryptSector: (secIdx: number, cipherSec: Uint8Array) =>
        xtsDecryptSector(cData, cTweak, secIdx, cipherSec),
      wipe: () => {
        cData.wipe();
        cTweak.wipe();
      }
    };
  }

  // CBC mode (cbc-essiv:sha256 or cbc-plain64)
  const cData = new AesCipher(keyBytes);
  const cEssiv = isEssiv ? new AesCipher(sha256(keyBytes)) : null;
  return {
    label: `AES-CBC-${keyBytes.length * 8}${isEssiv ? '-ESSIV' : '-Plain64'} (${sectorSize}B)`,
    decryptSector: (secIdx: number, cipherSec: Uint8Array) => {
      const iv = new Uint8Array(16);
      writeU64LeToBlock(iv, 0, secIdx);
      if (cEssiv) {
        const encIv = new Uint8Array(16);
        cEssiv.encryptBlock(iv, encIv);
        return aesCbcDecryptSector(cData, encIv, cipherSec);
      }
      return aesCbcDecryptSector(cData, iv, cipherSec);
    },
    wipe: () => {
      cData.wipe();
      cEssiv?.wipe();
    }
  };
}

export async function inspectLuksVolumeHeader(
  target: RawMediaTarget,
  volumeOffsetBytes: number
): Promise<LuksHeaderSummary> {
  const baseTarget = unwrapBaseMediaTarget(target);
  const hdrPrefix = await readMediaByteRange(baseTarget, volumeOffsetBytes, 4096);
  if (
    hdrPrefix.length < 592 ||
    hdrPrefix[0] !== 0x4c ||
    hdrPrefix[1] !== 0x55 ||
    hdrPrefix[2] !== 0x4b ||
    hdrPrefix[3] !== 0x53 ||
    hdrPrefix[4] !== 0xba ||
    hdrPrefix[5] !== 0xbe
  ) {
    throw new Error('유효한 LUKS 컨테이너 시그니처(LUKS\\xBA\\xBE)가 아닙니다.');
  }

  const version = readU16Be(hdrPrefix, 6);
  if (version === 1) {
    const cipherName = decodeNullTermAscii(hdrPrefix, 0x08, 32) || 'aes';
    const cipherMode = decodeNullTermAscii(hdrPrefix, 0x28, 32) || 'xts-plain64';
    const hashSpec = decodeNullTermAscii(hdrPrefix, 0x48, 32) || 'sha256';
    const payloadOffsetSectors = readU32Be(hdrPrefix, 0x68);
    const keyBytes = readU32Be(hdrPrefix, 0x6c);
    const mkDigest = hdrPrefix.slice(0x70, 0x84);
    const mkDigestSalt = hdrPrefix.slice(0x84, 0xa4);
    const mkDigestIterations = readU32Be(hdrPrefix, 0xa4) || 1000;
    const uuid = decodeNullTermAscii(hdrPrefix, 0xa8, 40);

    const keyslots: LuksKeyslotInfo[] = [];
    for (let i = 0; i < 8; i++) {
      const slotOff = 0xd0 + i * 48;
      const activeFlag = readU32Be(hdrPrefix, slotOff);
      const iterations = readU32Be(hdrPrefix, slotOff + 4);
      const salt = hdrPrefix.slice(slotOff + 8, slotOff + 40);
      const keyMatOffsetSec = readU32Be(hdrPrefix, slotOff + 40);
      const stripes = readU32Be(hdrPrefix, slotOff + 44) || 4000;
      keyslots.push({
        index: i,
        active: activeFlag === 0x00ac71f3,
        kdfType: 'pbkdf2',
        iterations,
        salt,
        areaOffsetBytes: keyMatOffsetSec * 512,
        areaSizeBytes: keyBytes * stripes,
        stripes,
        hashAlg: hashSpec,
        encryptionSpec: `${cipherName}-${cipherMode}`,
        keySizeBytes: keyBytes
      });
    }

    const activeSlots = keyslots.filter(k => k.active);
    return {
      valid: true,
      version: 1,
      uuid,
      label: `LUKS v1 (${uuid.slice(0, 8)})`,
      cipherSpec: `${cipherName}-${cipherMode}`,
      hashSpec,
      keyBytes,
      payloadOffsetBytes: payloadOffsetSectors * 512,
      cryptoSectorSize: 512,
      mkDigest,
      mkDigestSalt,
      mkDigestIterations,
      mkDigestHash: hashSpec,
      keyslots,
      hasPbkdf2Slot: activeSlots.length > 0,
      hasArgon2Only: false,
      diagnosticNote: `LUKS1 ${cipherName}-${cipherMode} (${keyBytes * 8}-bit key material) · 활성 키슬롯 ${activeSlots.length}개`
    };
  }

  if (version === 2) {
    if (hdrPrefix.length < 4096) {
      throw new Error('LUKS2 바이너리 헤더가 4096바이트 미만입니다.');
    }
    const hdrSize = Math.min(2 * 1024 * 1024, Math.max(8192, readU64Be(hdrPrefix, 0x08)));
    const label = decodeNullTermAscii(hdrPrefix, 0x18, 48);
    const uuid = decodeNullTermAscii(hdrPrefix, 0xa8, 40);
    const jsonBytes = await readMediaByteRange(baseTarget, volumeOffsetBytes + 4096, hdrSize - 4096);
    let endJson = jsonBytes.indexOf(0);
    if (endJson < 0) endJson = jsonBytes.length;
    const jsonText = new TextDecoder().decode(jsonBytes.subarray(0, endJson));
    const meta = JSON.parse(jsonText) as {
      keyslots?: Record<string, {
        type?: string;
        key_size?: number;
        area?: { offset?: string; size?: string; encryption?: string; key_size?: number };
        kdf?: { type?: string; hash?: string; iterations?: number; salt?: string };
        af?: { type?: string; stripes?: number; hash?: string };
      }>;
      segments?: Record<string, { offset?: string; encryption?: string; sector_size?: number }>;
      digests?: Record<string, {
        type?: string;
        hash?: string;
        iterations?: number;
        salt?: string;
        digest?: string;
        keyslots?: string[];
      }>;
    };

    const firstSeg = meta.segments ? Object.values(meta.segments)[0] : undefined;
    const firstDig = meta.digests ? Object.values(meta.digests)[0] : undefined;
    const payloadOffsetBytes = Number(firstSeg?.offset || 0);
    const cryptoSectorSize = Number(firstSeg?.sector_size || 512);
    const cipherSpec = firstSeg?.encryption || 'aes-xts-plain64';

    const keyslots: LuksKeyslotInfo[] = [];
    for (const [kIdx, ks] of Object.entries(meta.keyslots || {})) {
      const kdfTypeRaw = (ks.kdf?.type || '').toLowerCase();
      const kdfType: LuksKeyslotInfo['kdfType'] =
        kdfTypeRaw === 'pbkdf2'
          ? 'pbkdf2'
          : kdfTypeRaw === 'argon2id'
          ? 'argon2id'
          : kdfTypeRaw === 'argon2i'
          ? 'argon2i'
          : 'unknown';
      keyslots.push({
        index: Number(kIdx) || 0,
        active: true,
        kdfType,
        iterations: Number(ks.kdf?.iterations || 100000),
        salt: ks.kdf?.salt ? base64ToBytes(ks.kdf.salt) : new Uint8Array(0),
        areaOffsetBytes: Number(ks.area?.offset || 0),
        areaSizeBytes: Number(ks.area?.size || 0),
        stripes: Number(ks.af?.stripes || 4000),
        hashAlg: ks.kdf?.hash || ks.af?.hash || 'sha256',
        encryptionSpec: ks.area?.encryption || cipherSpec,
        keySizeBytes: Number(ks.key_size || 64)
      });
    }

    const hasPbkdf2Slot = keyslots.some(k => k.kdfType === 'pbkdf2');
    const hasArgon2Only = keyslots.length > 0 && !hasPbkdf2Slot && keyslots.every(k => k.kdfType === 'argon2id' || k.kdfType === 'argon2i');

    return {
      valid: true,
      version: 2,
      uuid,
      label: label || `LUKS v2 (${uuid.slice(0, 8)})`,
      cipherSpec,
      hashSpec: firstDig?.hash || 'sha256',
      keyBytes: keyslots[0]?.keySizeBytes || 64,
      payloadOffsetBytes,
      cryptoSectorSize,
      mkDigest: firstDig?.digest ? base64ToBytes(firstDig.digest) : new Uint8Array(0),
      mkDigestSalt: firstDig?.salt ? base64ToBytes(firstDig.salt) : new Uint8Array(0),
      mkDigestIterations: Number(firstDig?.iterations || 100000),
      mkDigestHash: firstDig?.hash || 'sha256',
      keyslots,
      hasPbkdf2Slot,
      hasArgon2Only,
      diagnosticNote: hasArgon2Only
        ? `LUKS2 ${cipherSpec} · 모든 슬롯이 Argon2id/Argon2i KDF를 사용합니다 (웹 엔진은 PBKDF2 슬롯 자동 복호화 지원).`
        : `LUKS2 ${cipherSpec} · 키슬롯 ${keyslots.length}개`
    };
  }

  throw new Error(`지원되지 않는 LUKS 버전입니다: v${version}`);
}

export async function unlockLuksVolume(
  target: RawMediaTarget,
  options: {
    volumeOffsetBytes: number;
    volumeLengthBytes?: number;
    label?: string;
    passphrase?: string;
    keyfileBytes?: Uint8Array;
    onProgress?: (percent: number, detail: string) => void;
  }
): Promise<DecryptedVolumeOverlay> {
  const baseTarget = unwrapBaseMediaTarget(target);
  const totalMedia = getMediaTotalBytes(baseTarget);
  const volLen =
    options.volumeLengthBytes && options.volumeLengthBytes > 0
      ? options.volumeLengthBytes
      : Math.max(0, totalMedia - options.volumeOffsetBytes);

  options.onProgress?.(5, 'LUKS 컨테이너 헤더 및 키슬롯 분석 중...');
  const summary = await inspectLuksVolumeHeader(baseTarget, options.volumeOffsetBytes);

  const secretBytes =
    options.keyfileBytes && options.keyfileBytes.length > 0
      ? options.keyfileBytes.slice()
      : new TextEncoder().encode(options.passphrase || '');
  if (secretBytes.length === 0) {
    throw new Error('LUKS 암호(Passphrase) 또는 키 파일(Keyfile)을 입력해 주세요.');
  }

  const pbkdf2Slots = summary.keyslots.filter(s => s.active && s.kdfType === 'pbkdf2');
  if (pbkdf2Slots.length === 0) {
    wipeBytes(secretBytes);
    if (summary.hasArgon2Only) {
      throw new Error(
        '이 LUKS2 볼륨의 모든 키슬롯이 Argon2id/Argon2i KDF를 사용합니다. PBKDF2 키슬롯(cryptsetup luksAddKey --pbkdf pbkdf2)을 추가하거나 Tauri 네이티브 환경이 필요합니다.'
      );
    }
    throw new Error('활성화된 PBKDF2 LUKS 키슬롯이 없습니다.');
  }

  let masterKey: Uint8Array | null = null;
  let unlockedSlotIdx = -1;

  try {
    for (let idx = 0; idx < pbkdf2Slots.length; idx++) {
      const slot = pbkdf2Slots[idx];
      const basePct = 10 + Math.round((idx / pbkdf2Slots.length) * 80);
      options.onProgress?.(basePct, `LUKS 키슬롯 #${slot.index} PBKDF2 검증 중 (${slot.iterations.toLocaleString()}회)...`);
      await yieldToUi();

      const slotKey = await pbkdf2Derive(
        secretBytes,
        slot.salt,
        slot.iterations,
        slot.keySizeBytes,
        slot.hashAlg
      );

      let splitPlain: Uint8Array | null = null;
      let candidateMk: Uint8Array | null = null;
      let computedDigest: Uint8Array | null = null;

      try {
        const readLen = slot.keySizeBytes * slot.stripes;
        const encSplit = await readMediaByteRange(
          baseTarget,
          options.volumeOffsetBytes + slot.areaOffsetBytes,
          readLen
        );
        if (encSplit.length < readLen) {
          continue;
        }

        const slotDec = buildLuksSectorDecrypter(slot.encryptionSpec, slotKey, 512);
        splitPlain = new Uint8Array(readLen);
        try {
          for (let s = 0; s * 512 < readLen; s++) {
            const plainSec = slotDec.decryptSector(s, encSplit.subarray(s * 512, (s + 1) * 512));
            splitPlain.set(plainSec, s * 512);
          }
        } finally {
          slotDec.wipe();
        }

        candidateMk = await afMerge(splitPlain, slot.keySizeBytes, slot.stripes, summary.hashSpec);
        computedDigest = await pbkdf2Derive(
          candidateMk,
          summary.mkDigestSalt,
          summary.mkDigestIterations,
          summary.mkDigest.length,
          summary.mkDigestHash
        );

        if (constantTimeEqual(computedDigest, summary.mkDigest)) {
          masterKey = candidateMk;
          candidateMk = null; // ownership transferred
          unlockedSlotIdx = slot.index;
          break;
        }
      } finally {
        wipeBytes(slotKey, splitPlain, candidateMk, computedDigest);
      }
    }

    if (!masterKey) {
      throw new Error('입력한 LUKS 암호 또는 키 파일이 어느 활성 키슬롯과도 일치하지 않습니다.');
    }

    options.onProgress?.(98, `LUKS 마스터 키 검증 성공 (Keyslot #${unlockedSlotIdx}) · 섹터 복호화기 초기화 중...`);
    const dataDec = buildLuksSectorDecrypter(summary.cipherSpec, masterKey, summary.cryptoSectorSize);
    const payloadLen = Math.max(0, volLen - summary.payloadOffsetBytes);

    options.onProgress?.(100, `LUKS v${summary.version} 잠금 해제 완료 (${dataDec.label})`);

    return {
      id: `luks-${options.volumeOffsetBytes}-${summary.uuid || Date.now()}`,
      kind: 'LUKS',
      label: options.label || summary.label,
      volumeOffsetBytes: options.volumeOffsetBytes,
      volumeLengthBytes: volLen,
      payloadOffsetBytes: summary.payloadOffsetBytes,
      payloadLengthBytes: payloadLen,
      cryptoSectorSize: summary.cryptoSectorSize,
      cipherSummary: dataDec.label,
      protectorSummary: `LUKS v${summary.version} Keyslot #${unlockedSlotIdx}`,
      decryptSector: (secIdx: number, cipherSec: Uint8Array) =>
        dataDec.decryptSector(secIdx, cipherSec),
      wipeKeys: () => dataDec.wipe()
    };
  } finally {
    wipeBytes(secretBytes, masterKey);
  }
}

// ---------------------------------------------------------------------------
// Unified Media Inspection & Overlay Builder
// ---------------------------------------------------------------------------

export interface DetectedEncryptedVolumeCandidate {
  id: string;
  kind: 'BitLocker' | 'LUKS';
  startLba: number;
  endLba: number;
  volumeOffsetBytes: number;
  volumeLengthBytes: number;
  label: string;
  diagnosticNote: string;
  bitlockerSummary?: BitLockerHeaderSummary;
  luksSummary?: LuksHeaderSummary;
}

export async function inspectEncryptedVolumesOnTarget(
  target: RawMediaTarget
): Promise<DetectedEncryptedVolumeCandidate[]> {
  const baseTarget = unwrapBaseMediaTarget(target);
  const sectorSize = getMediaSectorSize(baseTarget);
  const totalBytes = getMediaTotalBytes(baseTarget);
  const totalSectors = Math.max(1, Math.floor(totalBytes / sectorSize));
  const found: DetectedEncryptedVolumeCandidate[] = [];
  const seenOffsets = new Set<number>();

  const probeCandidate = async (startLba: number, endLba: number, labelHint?: string) => {
    const volOffset = startLba * sectorSize;
    if (seenOffsets.has(volOffset) || volOffset + 512 > totalBytes) return;
    const volLen = Math.max(sectorSize, (endLba - startLba + 1) * sectorSize);
    const probe = await readMediaByteRange(baseTarget, volOffset, 512);
    if (probe.length < 512) return;
    const vbr = detectVbrBootInfo(Array.from(probe));
    if (vbr?.encryptedKind === 'BitLocker') {
      seenOffsets.add(volOffset);
      let bitlockerSummary: BitLockerHeaderSummary | undefined;
      try {
        bitlockerSummary = await inspectBitLockerVolumeHeader(baseTarget, volOffset, volLen);
      } catch {
        // leave summary undefined if metadata malformed
      }
      found.push({
        id: `enc-bitlocker-${startLba}`,
        kind: 'BitLocker',
        startLba,
        endLba,
        volumeOffsetBytes: volOffset,
        volumeLengthBytes: volLen,
        label: labelHint || `BitLocker Partition (LBA ${startLba.toLocaleString()})`,
        diagnosticNote: bitlockerSummary?.diagnosticNote || vbr.encryptedNote || 'Windows BitLocker Volume',
        bitlockerSummary
      });
    } else if (vbr?.encryptedKind === 'LUKS') {
      seenOffsets.add(volOffset);
      let luksSummary: LuksHeaderSummary | undefined;
      try {
        luksSummary = await inspectLuksVolumeHeader(baseTarget, volOffset);
      } catch {
        // leave summary undefined
      }
      found.push({
        id: `enc-luks-${startLba}`,
        kind: 'LUKS',
        startLba,
        endLba,
        volumeOffsetBytes: volOffset,
        volumeLengthBytes: volLen,
        label: labelHint || luksSummary?.label || `LUKS Container (LBA ${startLba.toLocaleString()})`,
        diagnosticNote: luksSummary?.diagnosticNote || vbr.encryptedNote || 'Linux LUKS Volume',
        luksSummary
      });
    }
  };

  // Check LBA 0 directly (standalone BitLocker/LUKS volume image)
  await probeCandidate(0, totalSectors - 1, 'Direct Encrypted Volume');

  // Check MBR / GPT partitions
  const ptBytes = await readMediaByteRange(baseTarget, 0, Math.min(34 * sectorSize, totalBytes));
  if (ptBytes.length >= 512) {
    const pt = parsePartitionTableFromRawBytes(Array.from(ptBytes), sectorSize);
    for (const p of pt.entries) {
      if (p.startLba <= 0 || p.startLba >= totalSectors) continue;
      const safeEnd = Math.min(totalSectors - 1, Math.max(p.startLba, p.endLba));
      await probeCandidate(p.startLba, safeEnd, `${p.name || p.typeName} (#${p.index})`);
    }
  }

  return found;
}

export function createDecryptedMediaTarget(
  baseTarget: RawMediaTarget,
  overlays: DecryptedVolumeOverlay[]
): RawMediaTarget {
  const cleanBase = unwrapBaseMediaTarget(baseTarget);
  if (overlays.length === 0) return cleanBase;
  return {
    kind: 'decrypted_overlay',
    baseTarget: cleanBase,
    overlays,
    label: `Unlocked (${overlays.map(o => `${o.kind}:${o.cipherSummary}`).join(', ')})`
  };
}

export function wipeAllDecryptedOverlays(overlays: DecryptedVolumeOverlay[]): void {
  for (const ov of overlays) {
    try {
      ov.wipeKeys();
    } catch {
      // ignore wipe errors
    }
  }
}

export { bytesToHex };
