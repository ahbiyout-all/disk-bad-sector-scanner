/**
 * @file argon2Pure.ts
 * @brief Pure-TypeScript RFC 7693 BLAKE2b & RFC 9106 Argon2 (Argon2id / Argon2i / Argon2d)
 *        key derivation function for LUKS2 keyslot decryption in browser & Node runtimes.
 * @license Apache-2.0
 */

export type Argon2Type = 0 | 1 | 2; // 0 = Argon2d, 1 = Argon2i, 2 = Argon2id

export interface Argon2Params {
  password: Uint8Array;
  salt: Uint8Array;
  timeCost: number;      // t >= 1
  memoryKiB: number;     // m >= 8 * parallelism
  parallelism: number;   // p >= 1
  hashLength: number;    // tagLen >= 4
  type?: Argon2Type;     // default 2 (Argon2id)
  secret?: Uint8Array;
  associatedData?: Uint8Array;
}

// ---------------------------------------------------------------------------
// RFC 7693 BLAKE2b (Pure-TS 32-bit Hi/Lo pairs — zero BigInt overhead)
// ---------------------------------------------------------------------------

// prettier-ignore
const BLAKE2B_IV_LO = new Uint32Array([
  0xf3bcc908, 0x84caa73b, 0xfe94f82b, 0x5f1d36f1,
  0xade682d1, 0x2b3e6c1f, 0xfb41bd6b, 0x137e2179
]);
// prettier-ignore
const BLAKE2B_IV_HI = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

// prettier-ignore
const BLAKE2B_SIGMA = new Uint8Array([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
  11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4,
  7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
  9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13,
  2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
  12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11,
  13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
  6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5,
  10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3
]);

function blake2bCompress(
  hLo: Uint32Array,
  hHi: Uint32Array,
  block: Uint8Array,
  offset: number,
  tLo: number,
  tHi: number,
  isLast: boolean
): void {
  const vLo = new Uint32Array(16);
  const vHi = new Uint32Array(16);
  const mLo = new Uint32Array(16);
  const mHi = new Uint32Array(16);

  for (let i = 0; i < 8; i++) {
    vLo[i] = hLo[i];
    vHi[i] = hHi[i];
    vLo[i + 8] = BLAKE2B_IV_LO[i];
    vHi[i + 8] = BLAKE2B_IV_HI[i];
  }

  vLo[12] ^= tLo;
  vHi[12] ^= tHi;
  if (isLast) {
    vLo[14] ^= 0xffffffff;
    vHi[14] ^= 0xffffffff;
  }

  for (let i = 0; i < 16; i++) {
    const p = offset + i * 8;
    mLo[i] = (block[p] | (block[p + 1] << 8) | (block[p + 2] << 16) | (block[p + 3] << 24)) >>> 0;
    mHi[i] = (block[p + 4] | (block[p + 5] << 8) | (block[p + 6] << 16) | (block[p + 7] << 24)) >>> 0;
  }

  const mix = (a: number, b: number, c: number, d: number, xLo: number, xHi: number, yLo: number, yHi: number) => {
    let sLo = (vLo[a] + vLo[b] + xLo);
    let carry = sLo >= 4294967296 ? (sLo >= 8589934592 ? 2 : 1) : 0;
    vLo[a] = sLo >>> 0;
    vHi[a] = (vHi[a] + vHi[b] + xHi + carry) >>> 0;

    // d = (d ^ a) >>> 32 (swap lo and hi)
    let tmpLo = vLo[d] ^ vLo[a];
    let tmpHi = vHi[d] ^ vHi[a];
    vLo[d] = tmpHi >>> 0;
    vHi[d] = tmpLo >>> 0;

    // c = c + d
    sLo = vLo[c] + vLo[d];
    carry = sLo >= 4294967296 ? 1 : 0;
    vLo[c] = sLo >>> 0;
    vHi[c] = (vHi[c] + vHi[d] + carry) >>> 0;

    // b = (b ^ c) >>> 24
    tmpLo = vLo[b] ^ vLo[c];
    tmpHi = vHi[b] ^ vHi[c];
    vLo[b] = ((tmpLo >>> 24) | (tmpHi << 8)) >>> 0;
    vHi[b] = ((tmpHi >>> 24) | (tmpLo << 8)) >>> 0;

    // a = a + b + y
    sLo = vLo[a] + vLo[b] + yLo;
    carry = sLo >= 4294967296 ? (sLo >= 8589934592 ? 2 : 1) : 0;
    vLo[a] = sLo >>> 0;
    vHi[a] = (vHi[a] + vHi[b] + yHi + carry) >>> 0;

    // d = (d ^ a) >>> 16
    tmpLo = vLo[d] ^ vLo[a];
    tmpHi = vHi[d] ^ vHi[a];
    vLo[d] = ((tmpLo >>> 16) | (tmpHi << 16)) >>> 0;
    vHi[d] = ((tmpHi >>> 16) | (tmpLo << 16)) >>> 0;

    // c = c + d
    sLo = vLo[c] + vLo[d];
    carry = sLo >= 4294967296 ? 1 : 0;
    vLo[c] = sLo >>> 0;
    vHi[c] = (vHi[c] + vHi[d] + carry) >>> 0;

    // b = (b ^ c) >>> 63 (rotate left by 1!)
    tmpLo = vLo[b] ^ vLo[c];
    tmpHi = vHi[b] ^ vHi[c];
    vLo[b] = ((tmpLo << 1) | (tmpHi >>> 31)) >>> 0;
    vHi[b] = ((tmpHi << 1) | (tmpLo >>> 31)) >>> 0;
  };

  for (let r = 0; r < 12; r++) {
    const s = r * 16;
    mix(0, 4, 8, 12, mLo[BLAKE2B_SIGMA[s]], mHi[BLAKE2B_SIGMA[s]], mLo[BLAKE2B_SIGMA[s + 1]], mHi[BLAKE2B_SIGMA[s + 1]]);
    mix(1, 5, 9, 13, mLo[BLAKE2B_SIGMA[s + 2]], mHi[BLAKE2B_SIGMA[s + 2]], mLo[BLAKE2B_SIGMA[s + 3]], mHi[BLAKE2B_SIGMA[s + 3]]);
    mix(2, 6, 10, 14, mLo[BLAKE2B_SIGMA[s + 4]], mHi[BLAKE2B_SIGMA[s + 4]], mLo[BLAKE2B_SIGMA[s + 5]], mHi[BLAKE2B_SIGMA[s + 5]]);
    mix(3, 7, 11, 15, mLo[BLAKE2B_SIGMA[s + 6]], mHi[BLAKE2B_SIGMA[s + 6]], mLo[BLAKE2B_SIGMA[s + 7]], mHi[BLAKE2B_SIGMA[s + 7]]);

    mix(0, 5, 10, 15, mLo[BLAKE2B_SIGMA[s + 8]], mHi[BLAKE2B_SIGMA[s + 8]], mLo[BLAKE2B_SIGMA[s + 9]], mHi[BLAKE2B_SIGMA[s + 9]]);
    mix(1, 6, 11, 12, mLo[BLAKE2B_SIGMA[s + 10]], mHi[BLAKE2B_SIGMA[s + 10]], mLo[BLAKE2B_SIGMA[s + 11]], mHi[BLAKE2B_SIGMA[s + 11]]);
    mix(2, 7, 8, 13, mLo[BLAKE2B_SIGMA[s + 12]], mHi[BLAKE2B_SIGMA[s + 12]], mLo[BLAKE2B_SIGMA[s + 13]], mHi[BLAKE2B_SIGMA[s + 13]]);
    mix(3, 4, 9, 14, mLo[BLAKE2B_SIGMA[s + 14]], mHi[BLAKE2B_SIGMA[s + 14]], mLo[BLAKE2B_SIGMA[s + 15]], mHi[BLAKE2B_SIGMA[s + 15]]);
  }

  for (let i = 0; i < 8; i++) {
    hLo[i] = (hLo[i] ^ vLo[i] ^ vLo[i + 8]) >>> 0;
    hHi[i] = (hHi[i] ^ vHi[i] ^ vHi[i + 8]) >>> 0;
  }
}

export function blake2b(input: Uint8Array, outLen = 64): Uint8Array {
  const safeOutLen = Math.max(1, Math.min(64, outLen));
  const hLo = new Uint32Array(BLAKE2B_IV_LO);
  const hHi = new Uint32Array(BLAKE2B_IV_HI);
  // Param[0] = outLen | (0 << 8) | (1 << 16) | (1 << 24)
  hLo[0] ^= (safeOutLen | 0x01010000) >>> 0;

  let pos = 0;
  let t = 0;
  while (input.length - pos > 128) {
    t += 128;
    const tLo = t >>> 0;
    const tHi = Math.floor(t / 4294967296) >>> 0;
    blake2bCompress(hLo, hHi, input, pos, tLo, tHi, false);
    pos += 128;
  }

  const lastBlock = new Uint8Array(128);
  const rem = input.length - pos;
  if (rem > 0) {
    lastBlock.set(input.subarray(pos));
  }
  t += rem;
  const tLo = t >>> 0;
  const tHi = Math.floor(t / 4294967296) >>> 0;
  blake2bCompress(hLo, hHi, lastBlock, 0, tLo, tHi, true);

  const rawOut = new Uint8Array(64);
  for (let i = 0; i < 8; i++) {
    const lo = hLo[i];
    const hi = hHi[i];
    const p = i * 8;
    rawOut[p] = lo & 0xff;
    rawOut[p + 1] = (lo >>> 8) & 0xff;
    rawOut[p + 2] = (lo >>> 16) & 0xff;
    rawOut[p + 3] = (lo >>> 24) & 0xff;
    rawOut[p + 4] = hi & 0xff;
    rawOut[p + 5] = (hi >>> 8) & 0xff;
    rawOut[p + 6] = (hi >>> 16) & 0xff;
    rawOut[p + 7] = (hi >>> 24) & 0xff;
  }
  return rawOut.subarray(0, safeOutLen).slice();
}

function writeLe32(buf: Uint8Array, off: number, val: number): void {
  const v = val >>> 0;
  buf[off] = v & 0xff;
  buf[off + 1] = (v >>> 8) & 0xff;
  buf[off + 2] = (v >>> 16) & 0xff;
  buf[off + 3] = (v >>> 24) & 0xff;
}

/**
 * RFC 9106 §3.2 Variable-length Blake2b hash H'(tau, X)
 */
export function blake2bLong(input: Uint8Array, outLen: number): Uint8Array {
  const prefixed = new Uint8Array(4 + input.length);
  writeLe32(prefixed, 0, outLen);
  prefixed.set(input, 4);

  if (outLen <= 64) {
    return blake2b(prefixed, outLen);
  }

  const out = new Uint8Array(outLen);
  let v = blake2b(prefixed, 64);
  out.set(v.subarray(0, 32), 0);
  let written = 32;

  while (outLen - written > 64) {
    v = blake2b(v, 64);
    out.set(v.subarray(0, 32), written);
    written += 32;
  }

  const tail = blake2b(v, outLen - written);
  out.set(tail, written);
  return out;
}

// ---------------------------------------------------------------------------
// RFC 9106 Argon2 Compression & Memory Matrix
// ---------------------------------------------------------------------------

// Each 1024-byte block = 128 uint64 words = 256 uint32 ints (lo0, hi0, lo1, hi1, ...)
const BLOCK_U32_WORDS = 256;

// Reusable scratch 1024-byte blocks (represented as 256-uint32 arrays) for G(X, Y)
const SCRATCH_R = new Uint32Array(BLOCK_U32_WORDS);
const SCRATCH_Z = new Uint32Array(BLOCK_U32_WORDS);
const SCRATCH_ZERO = new Uint32Array(BLOCK_U32_WORDS);

function fBlaMka(arr: Uint32Array, aIdx: number, bIdx: number): void {
  const xLo = arr[aIdx * 2];
  const xHi = arr[aIdx * 2 + 1];
  const yLo = arr[bIdx * 2];
  const yHi = arr[bIdx * 2 + 1];

  // Exact 64-bit product xLo * yLo via 16-bit halves
  const a = xLo >>> 16;
  const b = xLo & 0xffff;
  const c = yLo >>> 16;
  const d = yLo & 0xffff;

  const bd = b * d;
  const ad = a * d;
  const bc = b * c;
  const ac = a * c;

  const mid = (bd >>> 16) + (ad & 0xffff) + (bc & 0xffff);
  const mulLo = (((mid & 0xffff) << 16) | (bd & 0xffff)) >>> 0;
  const mulHi = (ac + (ad >>> 16) + (bc >>> 16) + (mid >>> 16)) >>> 0;

  const twoLo = (mulLo << 1) >>> 0;
  const twoHi = ((mulHi << 1) | (mulLo >>> 31)) >>> 0;

  const sumLo = xLo + yLo + twoLo;
  const carry = sumLo >= 4294967296 ? (sumLo >= 8589934592 ? 2 : 1) : 0;
  arr[aIdx * 2] = sumLo >>> 0;
  arr[aIdx * 2 + 1] = (xHi + yHi + twoHi + carry) >>> 0;
}

function rotr64(arr: Uint32Array, targetIdx: number, xorIdx: number, shift: 32 | 24 | 16 | 63): void {
  const lo = arr[targetIdx * 2] ^ arr[xorIdx * 2];
  const hi = arr[targetIdx * 2 + 1] ^ arr[xorIdx * 2 + 1];
  if (shift === 32) {
    arr[targetIdx * 2] = hi >>> 0;
    arr[targetIdx * 2 + 1] = lo >>> 0;
  } else if (shift === 24) {
    arr[targetIdx * 2] = ((lo >>> 24) | (hi << 8)) >>> 0;
    arr[targetIdx * 2 + 1] = ((hi >>> 24) | (lo << 8)) >>> 0;
  } else if (shift === 16) {
    arr[targetIdx * 2] = ((lo >>> 16) | (hi << 16)) >>> 0;
    arr[targetIdx * 2 + 1] = ((hi >>> 16) | (lo << 16)) >>> 0;
  } else {
    // 63 right == 1 left
    arr[targetIdx * 2] = ((lo << 1) | (hi >>> 31)) >>> 0;
    arr[targetIdx * 2 + 1] = ((hi << 1) | (lo >>> 31)) >>> 0;
  }
}

function gStep(arr: Uint32Array, a: number, b: number, c: number, d: number): void {
  fBlaMka(arr, a, b);
  rotr64(arr, d, a, 32);
  fBlaMka(arr, c, d);
  rotr64(arr, b, c, 24);
  fBlaMka(arr, a, b);
  rotr64(arr, d, a, 16);
  fBlaMka(arr, c, d);
  rotr64(arr, b, c, 63);
}

function blamkaRound(
  arr: Uint32Array,
  v0: number, v1: number, v2: number, v3: number,
  v4: number, v5: number, v6: number, v7: number,
  v8: number, v9: number, v10: number, v11: number,
  v12: number, v13: number, v14: number, v15: number
): void {
  gStep(arr, v0, v4, v8, v12);
  gStep(arr, v1, v5, v9, v13);
  gStep(arr, v2, v6, v10, v14);
  gStep(arr, v3, v7, v11, v15);
  gStep(arr, v0, v5, v10, v15);
  gStep(arr, v1, v6, v11, v12);
  gStep(arr, v2, v7, v8, v13);
  gStep(arr, v3, v4, v9, v14);
}

function compressBlockG(
  mem: Uint32Array,
  xOff: number,
  yOff: number,
  outOff: number,
  xorIntoOut: boolean,
  yMem: Uint32Array = mem,
  outMem: Uint32Array = mem
): void {
  for (let i = 0; i < BLOCK_U32_WORDS; i++) {
    const r = (mem[xOff + i] ^ yMem[yOff + i]) >>> 0;
    SCRATCH_R[i] = r;
    SCRATCH_Z[i] = r;
  }

  // Rows (8 groups of 16 u64s)
  for (let row = 0; row < 8; row++) {
    const b = row * 16;
    blamkaRound(
      SCRATCH_Z,
      b, b + 1, b + 2, b + 3,
      b + 4, b + 5, b + 6, b + 7,
      b + 8, b + 9, b + 10, b + 11,
      b + 12, b + 13, b + 14, b + 15
    );
  }

  // Columns (8 groups across rows)
  for (let col = 0; col < 8; col++) {
    const c = col * 2;
    blamkaRound(
      SCRATCH_Z,
      c, c + 1, 16 + c, 17 + c,
      32 + c, 33 + c, 48 + c, 49 + c,
      64 + c, 65 + c, 80 + c, 81 + c,
      96 + c, 97 + c, 112 + c, 113 + c
    );
  }

  if (xorIntoOut) {
    for (let i = 0; i < BLOCK_U32_WORDS; i++) {
      outMem[outOff + i] = (outMem[outOff + i] ^ SCRATCH_R[i] ^ SCRATCH_Z[i]) >>> 0;
    }
  } else {
    for (let i = 0; i < BLOCK_U32_WORDS; i++) {
      outMem[outOff + i] = (SCRATCH_R[i] ^ SCRATCH_Z[i]) >>> 0;
    }
  }
}

function bytesToU32Words(src: Uint8Array, dst: Uint32Array, dstOff: number): void {
  for (let i = 0; i < BLOCK_U32_WORDS; i++) {
    const p = i * 4;
    dst[dstOff + i] = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0;
  }
}

function u32WordsToBytes(src: Uint32Array, srcOff: number): Uint8Array {
  const out = new Uint8Array(1024);
  for (let i = 0; i < BLOCK_U32_WORDS; i++) {
    const w = src[srcOff + i];
    const p = i * 4;
    out[p] = w & 0xff;
    out[p + 1] = (w >>> 8) & 0xff;
    out[p + 2] = (w >>> 16) & 0xff;
    out[p + 3] = (w >>> 24) & 0xff;
  }
  return out;
}

function computeInitialH0(params: Argon2Params, type: Argon2Type, p: number, tagLen: number, m: number, t: number): Uint8Array {
  const pwd = params.password;
  const salt = params.salt;
  const sec = params.secret ?? new Uint8Array(0);
  const ad = params.associatedData ?? new Uint8Array(0);

  const buf = new Uint8Array(40 + pwd.length + salt.length + sec.length + ad.length);
  let pos = 0;
  writeLe32(buf, pos, p); pos += 4;
  writeLe32(buf, pos, tagLen); pos += 4;
  writeLe32(buf, pos, m); pos += 4;
  writeLe32(buf, pos, t); pos += 4;
  writeLe32(buf, pos, 0x13); pos += 4; // Version 1.3
  writeLe32(buf, pos, type); pos += 4;

  writeLe32(buf, pos, pwd.length); pos += 4;
  buf.set(pwd, pos); pos += pwd.length;
  writeLe32(buf, pos, salt.length); pos += 4;
  buf.set(salt, pos); pos += salt.length;
  writeLe32(buf, pos, sec.length); pos += 4;
  buf.set(sec, pos); pos += sec.length;
  writeLe32(buf, pos, ad.length); pos += 4;
  buf.set(ad, pos);

  const h0 = blake2b(buf, 64);
  buf.fill(0);
  return h0;
}

function mapAlphaToIndex(
  j1: number,
  pass: number,
  slice: number,
  indexInSlice: number,
  sameLane: boolean,
  segmentLength: number,
  laneLength: number
): number {
  let referenceAreaSize: number;
  if (pass === 0) {
    if (slice === 0) {
      referenceAreaSize = indexInSlice - 1;
    } else if (sameLane) {
      referenceAreaSize = slice * segmentLength + indexInSlice - 1;
    } else {
      referenceAreaSize = slice * segmentLength + (indexInSlice === 0 ? -1 : 0);
    }
  } else if (sameLane) {
    referenceAreaSize = laneLength - segmentLength + indexInSlice - 1;
  } else {
    referenceAreaSize = laneLength - segmentLength + (indexInSlice === 0 ? -1 : 0);
  }

  // relPos = W - 1 - floor((W * floor(J1^2 / 2^32)) / 2^32)
  // Using BigInt only on this scalar pair avoids float53 rounding errors at 2^64.
  const j1Sq = (BigInt(j1 >>> 0) * BigInt(j1 >>> 0)) >> 32n;
  const relPos = Number(BigInt(referenceAreaSize) - 1n - ((BigInt(referenceAreaSize) * j1Sq) >> 32n));

  let startPos = 0;
  if (pass !== 0) {
    startPos = slice === 3 ? 0 : (slice + 1) * segmentLength;
  }
  return (startPos + relPos) % laneLength;
}

function generateAddresses(
  addrInput: Uint32Array,
  addrOut: Uint32Array,
  tmpBuf: Uint32Array,
  pass: number,
  lane: number,
  slice: number,
  memoryBlocks: number,
  timeCost: number,
  type: Argon2Type,
  counter: number
): void {
  addrInput.fill(0);
  addrInput[0] = pass >>> 0;
  addrInput[2] = lane >>> 0;
  addrInput[4] = slice >>> 0;
  addrInput[6] = memoryBlocks >>> 0;
  addrInput[8] = timeCost >>> 0;
  addrInput[10] = type >>> 0;
  addrInput[12] = counter >>> 0;

  compressBlockG(SCRATCH_ZERO, 0, 0, 0, false, addrInput, tmpBuf);
  compressBlockG(SCRATCH_ZERO, 0, 0, 0, false, tmpBuf, addrOut);
}

interface Argon2PreparedContext {
  type: Argon2Type;
  p: number;
  t: number;
  tagLen: number;
  segmentLength: number;
  laneLength: number;
  memoryBlocks: number;
  mem: Uint32Array;
}

function prepareArgon2Context(params: Argon2Params): Argon2PreparedContext {
  const type: Argon2Type = params.type ?? 2;
  const p = Math.max(1, Math.floor(params.parallelism));
  const t = Math.max(1, Math.floor(params.timeCost));
  const tagLen = Math.max(4, Math.floor(params.hashLength));
  const requestedM = Math.max(8 * p, Math.floor(params.memoryKiB));
  const segmentLength = Math.floor(requestedM / (4 * p));
  const laneLength = segmentLength * 4;
  const memoryBlocks = laneLength * p;

  if (memoryBlocks * 1024 > 512 * 1024 * 1024) {
    throw new Error(
      `Argon2 메모리 요구량(${Math.round((memoryBlocks * 1024) / (1024 * 1024))} MiB)이 웹 런타임 안전 한도(512 MiB)를 초과합니다.`
    );
  }

  const h0 = computeInitialH0(params, type, p, tagLen, requestedM, t);
  const mem = new Uint32Array(memoryBlocks * BLOCK_U32_WORDS);

  const seed = new Uint8Array(72);
  seed.set(h0, 0);
  for (let lane = 0; lane < p; lane++) {
    writeLe32(seed, 68, lane);
    writeLe32(seed, 64, 0);
    const b0 = blake2bLong(seed, 1024);
    bytesToU32Words(b0, mem, (lane * laneLength + 0) * BLOCK_U32_WORDS);
    b0.fill(0);

    writeLe32(seed, 64, 1);
    const b1 = blake2bLong(seed, 1024);
    bytesToU32Words(b1, mem, (lane * laneLength + 1) * BLOCK_U32_WORDS);
    b1.fill(0);
  }
  seed.fill(0);
  h0.fill(0);

  return { type, p, t, tagLen, segmentLength, laneLength, memoryBlocks, mem };
}

function runArgon2Segment(
  ctx: Argon2PreparedContext,
  pass: number,
  slice: number,
  addrInput: Uint32Array,
  addrOut: Uint32Array,
  tmpBuf: Uint32Array
): void {
  const { type, p, t, segmentLength, laneLength, memoryBlocks, mem } = ctx;
  const dataIndependent = type === 1 || (type === 2 && pass === 0 && slice < 2);

  for (let lane = 0; lane < p; lane++) {
    const startIdx = pass === 0 && slice === 0 ? 2 : 0;
    let addrCounter = 1;
    let nextAddrSlot = 128;

    for (let idxInSlice = startIdx; idxInSlice < segmentLength; idxInSlice++) {
      const curPos = slice * segmentLength + idxInSlice;
      const prevPos = curPos === 0 ? laneLength - 1 : curPos - 1;

      let j1: number;
      let j2: number;
      if (dataIndependent) {
        if (nextAddrSlot >= 128) {
          generateAddresses(
            addrInput,
            addrOut,
            tmpBuf,
            pass,
            lane,
            slice,
            memoryBlocks,
            t,
            type,
            addrCounter++
          );
          nextAddrSlot = 0;
        }
        j1 = addrOut[nextAddrSlot * 2];
        j2 = addrOut[nextAddrSlot * 2 + 1];
        nextAddrSlot++;
      } else {
        const prevOff = (lane * laneLength + prevPos) * BLOCK_U32_WORDS;
        j1 = mem[prevOff];
        j2 = mem[prevOff + 1];
      }

      let refLane = j2 % p;
      if (pass === 0 && slice === 0) {
        refLane = lane;
      }

      const refIndex = mapAlphaToIndex(
        j1,
        pass,
        slice,
        idxInSlice,
        refLane === lane,
        segmentLength,
        laneLength
      );

      const curOff = (lane * laneLength + curPos) * BLOCK_U32_WORDS;
      const prevOff = (lane * laneLength + prevPos) * BLOCK_U32_WORDS;
      const refOff = (refLane * laneLength + refIndex) * BLOCK_U32_WORDS;

      compressBlockG(mem, prevOff, refOff, curOff, pass !== 0);
    }
  }
}

function finalizeArgon2(ctx: Argon2PreparedContext): Uint8Array {
  const { p, laneLength, tagLen, mem } = ctx;
  const finalWords = new Uint32Array(BLOCK_U32_WORDS);
  for (let lane = 0; lane < p; lane++) {
    const tailOff = (lane * laneLength + laneLength - 1) * BLOCK_U32_WORDS;
    for (let i = 0; i < BLOCK_U32_WORDS; i++) {
      finalWords[i] ^= mem[tailOff + i];
    }
  }
  const finalBytes = u32WordsToBytes(finalWords, 0);
  const tag = blake2bLong(finalBytes, tagLen);
  finalBytes.fill(0);
  finalWords.fill(0);
  mem.fill(0);
  return tag;
}

export function argon2HashSync(params: Argon2Params): Uint8Array {
  const ctx = prepareArgon2Context(params);
  const addrInput = new Uint32Array(BLOCK_U32_WORDS);
  const addrOut = new Uint32Array(BLOCK_U32_WORDS);
  const tmpBuf = new Uint32Array(BLOCK_U32_WORDS);
  try {
    for (let pass = 0; pass < ctx.t; pass++) {
      for (let slice = 0; slice < 4; slice++) {
        runArgon2Segment(ctx, pass, slice, addrInput, addrOut, tmpBuf);
      }
    }
    return finalizeArgon2(ctx);
  } finally {
    addrInput.fill(0);
    addrOut.fill(0);
    tmpBuf.fill(0);
    ctx.mem.fill(0);
  }
}

export async function argon2HashAsync(
  params: Argon2Params,
  onProgress?: (percent: number) => void
): Promise<Uint8Array> {
  const ctx = prepareArgon2Context(params);
  const addrInput = new Uint32Array(BLOCK_U32_WORDS);
  const addrOut = new Uint32Array(BLOCK_U32_WORDS);
  const tmpBuf = new Uint32Array(BLOCK_U32_WORDS);
  const totalSlices = ctx.t * 4;
  let doneSlices = 0;

  try {
    for (let pass = 0; pass < ctx.t; pass++) {
      for (let slice = 0; slice < 4; slice++) {
        runArgon2Segment(ctx, pass, slice, addrInput, addrOut, tmpBuf);
        doneSlices++;
        onProgress?.(Math.min(99, Math.round((doneSlices / totalSlices) * 100)));
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
    return finalizeArgon2(ctx);
  } finally {
    addrInput.fill(0);
    addrOut.fill(0);
    tmpBuf.fill(0);
    ctx.mem.fill(0);
  }
}
