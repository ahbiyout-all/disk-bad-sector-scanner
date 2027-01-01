/**
 * @file bitlockerEngine.ts
 * @brief Windows BitLocker (-FVE-FS-) header inspection, 48-digit recovery password validation, key stretching, and unlock engine.
 * @license Apache-2.0
 */

import { detectVbrBootInfo } from "../partitionParser";
import {
  DecryptedVolumeOverlay,
  getMediaSectorSize,
  getMediaTotalBytes,
  RawMediaTarget,
  readMediaByteRange,
  readU16Le,
  readU32Le,
  readU64Le,
  unwrapBaseMediaTarget,
  yieldToUi
} from "../recovery/recoveryMediaIo";
import {
  AesCipher,
  aesCbcDecryptSector,
  aesCcmDecryptAndVerify,
  formatGuidLe,
  sha256,
  sha256CompressBlock,
  SHA256_IV,
  wipeBytes,
  writeU64LeToBlock,
  xtsDecryptSector
} from "./cryptoPrimitives";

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

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const abortErr = new Error('Operation aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
}

/**
 * Performs BitLocker VMK key stretching:
 * H_0 = 0^32; for i = 0..rounds-1: H_{i+1} = SHA256(H_i || baseKeyHash || salt16 || uint64_le(i))
 */
export async function stretchBitLockerKey(
  baseKeyHash32: Uint8Array,
  salt16: Uint8Array,
  rounds = 1048576,
  onProgress?: (percent: number, detail: string) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (baseKeyHash32.length !== 32 || salt16.length !== 16) {
    throw new Error('BitLocker key stretching requires 32-byte base hash and 16-byte salt.');
  }
  throwIfAborted(signal);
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

  try {
    for (let i = 0; i < rounds; i++) {
      if ((i & 0xfff) === 0) {
        throwIfAborted(signal);
      }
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
        throwIfAborted(signal);
      }
    }

    throwIfAborted(signal);
    return block1.slice(0, 32);
  } finally {
    wipeBytes(block1, block2, state, w);
  }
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
    signal?: AbortSignal;
    onProgress?: (percent: number, detail: string) => void;
  }
): Promise<DecryptedVolumeOverlay> {
  throwIfAborted(options.signal);
  const baseTarget = unwrapBaseMediaTarget(target);
  const totalMedia = getMediaTotalBytes(baseTarget);
  const volLen =
    options.volumeLengthBytes && options.volumeLengthBytes > 0
      ? options.volumeLengthBytes
      : Math.max(0, totalMedia - options.volumeOffsetBytes);

  options.onProgress?.(5, 'BitLocker FVE 메타데이터 헤더 분석 중...');
  const summary = await inspectBitLockerVolumeHeader(baseTarget, options.volumeOffsetBytes, volLen);
  throwIfAborted(options.signal);
  if (!summary.fvekCcm) {
    throw new Error('BitLocker FVEK(볼륨 암호화 키) 엔트리를 찾을 수 없습니다.');
  }

  const rounds = options.stretchRoundsOverride ?? 1048576;
  let vmkBytes: Uint8Array | null = null;
  let protectorUsed = '';

  const sensitiveBuffers: Array<Uint8Array | null | undefined> = [];
  let cData: AesCipher | null = null;
  let cTweak: AesCipher | null = null;
  let plaintextPrefixBytes: Uint8Array | undefined;
  let overlayReturned = false;

  try {
    throwIfAborted(options.signal);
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
        throwIfAborted(options.signal);
        let stretched: Uint8Array | null = null;
        try {
          stretched = vmkInfo.stretchSalt
            ? await stretchBitLockerKey(baseHash, vmkInfo.stretchSalt, rounds, options.onProgress, options.signal)
            : baseHash;
          throwIfAborted(options.signal);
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
          if (err?.name === 'AbortError') throw err;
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
        throwIfAborted(options.signal);
        let stretched: Uint8Array | null = null;
        try {
          stretched = vmkInfo.stretchSalt
            ? await stretchBitLockerKey(baseHash, vmkInfo.stretchSalt, rounds, options.onProgress, options.signal)
            : baseHash;
          throwIfAborted(options.signal);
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
          if (err?.name === 'AbortError') throw err;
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

    overlayReturned = true;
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
    if (!overlayReturned) {
      cData?.wipe();
      cTweak?.wipe();
      if (plaintextPrefixBytes) plaintextPrefixBytes.fill(0);
    }
    wipeBytes(...sensitiveBuffers);
  }
}

