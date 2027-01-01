/**
 * @file luksEngine.ts
 * @brief Linux LUKS v1/v2 (PBKDF2 & Argon2id/Argon2i) header inspection, AF-split/merge, and unlock engine.
 * @license Apache-2.0
 */

import { runArgon2InWorker } from "../workerPool";
import {
  DecryptedVolumeOverlay,
  getMediaTotalBytes,
  RawMediaTarget,
  readMediaByteRange,
  readU16Be,
  readU32Be,
  unwrapBaseMediaTarget,
  yieldToUi
} from "../recovery/recoveryMediaIo";
import {
  AesCipher,
  aesCbcDecryptSector,
  base64ToBytes,
  constantTimeEqual,
  decodeNullTermAscii,
  readU64Be,
  sha256,
  wipeBytes,
  writeU64LeToBlock,
  xtsDecryptSector
} from "./cryptoPrimitives";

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
  afHashAlg?: string;
  digest?: {
    mkDigest: Uint8Array;
    mkDigestSalt: Uint8Array;
    mkDigestIterations: number;
    mkDigestHash: string;
  };
  encryptionSpec: string;
  keySizeBytes: number;
  argon2MemoryKiB?: number;
  argon2Time?: number;
  argon2Parallel?: number;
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
        kdf?: {
          type?: string;
          hash?: string;
          iterations?: number;
          time?: number;
          memory?: number;
          cpus?: number;
          salt?: string;
        };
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
    const digestEntries = Object.values(meta.digests || {});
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
      const matchedDig =
        digestEntries.find(d => Array.isArray(d.keyslots) && d.keyslots.includes(kIdx)) ||
        firstDig;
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
        afHashAlg: ks.af?.hash || matchedDig?.hash || firstDig?.hash || 'sha256',
        digest: matchedDig?.digest
          ? {
              mkDigest: base64ToBytes(matchedDig.digest),
              mkDigestSalt: matchedDig.salt ? base64ToBytes(matchedDig.salt) : new Uint8Array(0),
              mkDigestIterations: Number(matchedDig.iterations || 100000),
              mkDigestHash: matchedDig.hash || 'sha256'
            }
          : undefined,
        encryptionSpec: ks.area?.encryption || cipherSpec,
        keySizeBytes: Number(ks.key_size || 64),
        argon2MemoryKiB: ks.kdf?.memory !== undefined ? Number(ks.kdf.memory) : undefined,
        argon2Time: ks.kdf?.time !== undefined ? Number(ks.kdf.time) : undefined,
        argon2Parallel: ks.kdf?.cpus !== undefined ? Number(ks.kdf.cpus) : undefined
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
        ? `LUKS2 ${cipherSpec} · Argon2id/Argon2i KDF (${keyslots.length}개 슬롯 · 순수 TS Argon2 복호화 지원)`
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
    signal?: AbortSignal;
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

  const candidateSlots = summary.keyslots.filter(
    s => s.active && (s.kdfType === 'pbkdf2' || s.kdfType === 'argon2id' || s.kdfType === 'argon2i')
  );
  // Prefer PBKDF2 slots first for speed, then Argon2id/Argon2i slots
  candidateSlots.sort((a, b) => (a.kdfType === 'pbkdf2' ? 0 : 1) - (b.kdfType === 'pbkdf2' ? 0 : 1));

  if (candidateSlots.length === 0) {
    wipeBytes(secretBytes);
    throw new Error('활성화된 PBKDF2 또는 Argon2id/Argon2i LUKS 키슬롯이 없습니다.');
  }

  let masterKey: Uint8Array | null = null;
  let unlockedSlotIdx = -1;
  let argon2LimitReason: string | null = null;

  try {
    for (let idx = 0; idx < candidateSlots.length; idx++) {
      if (options.signal?.aborted) {
        const abortErr = new Error('Operation aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const slot = candidateSlots[idx];
      const basePct = 10 + Math.round((idx / candidateSlots.length) * 80);

      const readLen = slot.keySizeBytes * slot.stripes;
      const encSplit = await readMediaByteRange(
        baseTarget,
        options.volumeOffsetBytes + slot.areaOffsetBytes,
        readLen
      );
      if (encSplit.length < readLen) {
        if (slot.kdfType !== 'pbkdf2') {
          argon2LimitReason = `LUKS2 ${slot.kdfType === 'argon2i' ? 'Argon2i' : 'Argon2id'} 키슬롯 영역이 불완전합니다.`;
        }
        continue;
      }

      let slotKey: Uint8Array | null = null;
      let splitPlain: Uint8Array | null = null;
      let candidateMk: Uint8Array | null = null;
      let computedDigest: Uint8Array | null = null;

      try {
        if (slot.kdfType === 'pbkdf2') {
          options.onProgress?.(basePct, `LUKS 키슬롯 #${slot.index} PBKDF2 검증 중 (${slot.iterations.toLocaleString()}회)...`);
          await yieldToUi();
          slotKey = await pbkdf2Derive(
            secretBytes,
            slot.salt,
            slot.iterations,
            slot.keySizeBytes,
            slot.hashAlg
          );
        } else {
          const memKiB = slot.argon2MemoryKiB ?? 65536;
          if (memKiB > 524288) {
            argon2LimitReason = `LUKS2 Argon2id 슬롯 #${slot.index} 메모리(${Math.round(memKiB / 1024)} MiB)가 브라우저 안전 한도(512 MiB)를 초과합니다.`;
            continue;
          }
          options.onProgress?.(basePct, `LUKS2 키슬롯 #${slot.index} ${slot.kdfType.toUpperCase()} (${Math.round(memKiB / 1024)} MiB) 키 유도 중...`);
          await yieldToUi();
          slotKey = await runArgon2InWorker(
            {
              password: secretBytes,
              salt: slot.salt,
              timeCost: slot.argon2Time ?? 4,
              memoryKiB: memKiB,
              parallelism: slot.argon2Parallel ?? 1,
              hashLength: slot.keySizeBytes,
              type: slot.kdfType === 'argon2i' ? 1 : 2
            },
            {
              signal: options.signal,
              onProgress: pct => {
                options.onProgress?.(
                  Math.min(89, basePct + Math.round((pct / 100) * (80 / candidateSlots.length))),
                  `LUKS2 ${slot.kdfType} 키 유도 진행 중 (${Math.round(pct)}%)...`
                );
              }
            }
          );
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

        candidateMk = await afMerge(
          splitPlain,
          slot.keySizeBytes,
          slot.stripes,
          slot.afHashAlg || summary.hashSpec
        );
        const dig = slot.digest || {
          mkDigest: summary.mkDigest,
          mkDigestSalt: summary.mkDigestSalt,
          mkDigestIterations: summary.mkDigestIterations,
          mkDigestHash: summary.mkDigestHash
        };
        if (dig.mkDigest.length > 0) {
          computedDigest = await pbkdf2Derive(
            candidateMk,
            dig.mkDigestSalt,
            dig.mkDigestIterations,
            dig.mkDigest.length,
            dig.mkDigestHash
          );

          if (constantTimeEqual(computedDigest, dig.mkDigest)) {
            masterKey = candidateMk;
            candidateMk = null;
            unlockedSlotIdx = slot.index;
            break;
          }
        }
      } finally {
        wipeBytes(slotKey, splitPlain, candidateMk, computedDigest);
      }
    }

    if (!masterKey) {
      if (argon2LimitReason) {
        throw new Error(argon2LimitReason);
      }
      if (summary.hasArgon2Only) {
        throw new Error('입력한 암호가 LUKS2 Argon2id/Argon2i 활성 키슬롯과 일치하지 않습니다.');
      }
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

