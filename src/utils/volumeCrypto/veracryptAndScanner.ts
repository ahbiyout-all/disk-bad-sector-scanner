/**
 * @file veracryptAndScanner.ts
 * @brief VeraCrypt 512B header unlocking, encrypted volume candidate scanner, and volatile overlay lifecycle helpers.
 * @license Apache-2.0
 */

import { computeSectorEntropySync } from "../forensicsDllBridge";
import { detectExtendedSuperblockInfo, detectVbrBootInfo, parsePartitionTableFromRawBytes } from "../partitionParser";
import { computeCrc32Ieee } from "../storedZip";
import {
  DecryptedVolumeOverlay,
  getMediaSectorSize,
  getMediaTotalBytes,
  RawMediaTarget,
  readMediaByteRange,
  readU32Be,
  readU32Le,
  unwrapBaseMediaTarget,
  yieldToUi
} from "../recovery/recoveryMediaIo";
import {
  inspectBitLockerVolumeHeader,
  type BitLockerHeaderSummary
} from "./bitlockerEngine";
import {
  AesCipher,
  readU64Be,
  wipeBytes,
  xtsDecryptSector
} from "./cryptoPrimitives";
import {
  inspectLuksVolumeHeader,
  pbkdf2Derive,
  type LuksHeaderSummary
} from "./luksEngine";

// ---------------------------------------------------------------------------
// VeraCrypt / TrueCrypt Header Decryption & Volume Overlay
// ---------------------------------------------------------------------------

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const abortErr = new Error('Operation aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
}

export async function unlockVeraCryptVolume(
  target: RawMediaTarget,
  options: {
    volumeOffsetBytes: number;
    volumeLengthBytes?: number;
    label?: string;
    passphrase: string;
    pim?: number;
    hashAlg?: 'sha512' | 'sha256';
    isTrueCrypt?: boolean;
    iterationsOverride?: number;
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

  if (!options.passphrase || options.passphrase.length === 0) {
    throw new Error('VeraCrypt / TrueCrypt 암호(Passphrase)를 입력해 주세요.');
  }
  if (volLen < 512) {
    throw new Error('VeraCrypt 볼륨 크기가 512바이트 미만입니다.');
  }

  options.onProgress?.(10, 'VeraCrypt 볼륨 헤더(512B) 판독 중...');
  const hdr = await readMediaByteRange(baseTarget, options.volumeOffsetBytes, 512);
  throwIfAborted(options.signal);
  if (hdr.length < 512) {
    throw new Error('VeraCrypt 512B 헤더를 읽지 못했습니다.');
  }

  const salt = hdr.subarray(0, 64);
  const encArea = hdr.subarray(64, 512); // 448B encrypted header
  const pim = Math.max(0, Math.floor(options.pim || 0));
  const hashAlg = options.hashAlg || 'sha512';
  const iters =
    options.iterationsOverride !== undefined
      ? Math.max(1, options.iterationsOverride)
      : pim > 0
      ? 15000 + pim * 1000
      : options.isTrueCrypt
      ? 1000
      : 500000;

  options.onProgress?.(25, `VeraCrypt ${hashAlg.toUpperCase()} PBKDF2 키 유도 중 (${iters.toLocaleString()}회)...`);
  await yieldToUi();
  throwIfAborted(options.signal);

  const passBytes = new TextEncoder().encode(options.passphrase);
  let headerKeyMat: Uint8Array | null = null;
  let decHdr: Uint8Array | null = null;
  let masterKey: Uint8Array | null = null;

  try {
    throwIfAborted(options.signal);
    headerKeyMat = await pbkdf2Derive(passBytes, salt, iters, 64, hashAlg);
    throwIfAborted(options.signal);
    const cHdrData = new AesCipher(headerKeyMat.subarray(0, 32));
    const cHdrTweak = new AesCipher(headerKeyMat.subarray(32, 64));
    try {
      decHdr = xtsDecryptSector(cHdrData, cHdrTweak, 0, encArea);
    } finally {
      cHdrData.wipe();
      cHdrTweak.wipe();
    }

    const magic = String.fromCharCode(decHdr[0], decHdr[1], decHdr[2], decHdr[3]);
    if (magic !== 'VERA' && magic !== 'TRUE') {
      throw new Error('VeraCrypt / TrueCrypt 헤더 매직 검증 실패: 암호 또는 해시/PIM 설정이 일치하지 않습니다.');
    }

    const keyCrcStored = readU32Be(decHdr, 8);
    const keyCrcCalc = computeCrc32Ieee(decHdr.subarray(192, 448));
    const hdrCrcStored = readU32Be(decHdr, 188);
    const hdrCrcCalc = computeCrc32Ieee(decHdr.subarray(0, 188));
    if (keyCrcStored !== keyCrcCalc || hdrCrcStored !== hdrCrcCalc) {
      throw new Error('VeraCrypt 복호화된 헤더 CRC32 무결성 검증 실패.');
    }

    const encAreaStart = readU64Be(decHdr, 60) || 131072;
    const encAreaLen = readU64Be(decHdr, 68) || Math.max(0, volLen - encAreaStart);
    masterKey = decHdr.subarray(192, 256).slice();
    const startSectorTweak = Math.floor(encAreaStart / 512);

    const cData = new AesCipher(masterKey.subarray(0, 32));
    const cTweak = new AesCipher(masterKey.subarray(32, 64));

    options.onProgress?.(100, `${magic === 'TRUE' ? 'TrueCrypt' : 'VeraCrypt'} 잠금 해제 완료 (AES-XTS-256)`);

    return {
      id: `veracrypt-${options.volumeOffsetBytes}-${Date.now()}`,
      kind: 'VeraCrypt',
      label: options.label || `${magic === 'TRUE' ? 'TrueCrypt' : 'VeraCrypt'} Volume`,
      volumeOffsetBytes: options.volumeOffsetBytes,
      volumeLengthBytes: volLen,
      payloadOffsetBytes: encAreaStart,
      payloadLengthBytes: encAreaLen,
      cryptoSectorSize: 512,
      cipherSummary: `AES-XTS-256 (${hashAlg.toUpperCase()}${pim > 0 ? ` · PIM=${pim}` : ''})`,
      protectorSummary: magic === 'TRUE' ? 'TrueCrypt Header' : 'VeraCrypt Header',
      decryptSector: (secIdx: number, cipherSec: Uint8Array) =>
        xtsDecryptSector(cData, cTweak, startSectorTweak + secIdx, cipherSec),
      wipeKeys: () => {
        cData.wipe();
        cTweak.wipe();
      }
    };
  } finally {
    wipeBytes(passBytes, headerKeyMat, decHdr, masterKey);
  }
}

// ---------------------------------------------------------------------------
// Unified Media Inspection & Overlay Builder
// ---------------------------------------------------------------------------

export interface DetectedEncryptedVolumeCandidate {
  id: string;
  kind: 'BitLocker' | 'LUKS' | 'VeraCrypt' | 'APFS_Encrypted';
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

  const probeCandidate = async (startLba: number, endLba: number, labelHint?: string, isPartitionEntry = false) => {
    const volOffset = startLba * sectorSize;
    if (seenOffsets.has(volOffset) || volOffset + 512 > totalBytes) return;
    const volLen = Math.max(sectorSize, (endLba - startLba + 1) * sectorSize);
    const probe = await readMediaByteRange(baseTarget, volOffset, Math.min(8192, totalBytes - volOffset));
    if (probe.length < 512) return;
    const vbr = detectVbrBootInfo(Array.from(probe.subarray(0, 512)));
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
      return;
    }
    if (vbr?.encryptedKind === 'LUKS') {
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
      return;
    }

    const extSb = detectExtendedSuperblockInfo(probe, sectorSize, totalSectors);
    if (extSb?.filesystem === 'APFS') {
      const apfsFlags = probe.length >= 52 ? readU32Le(probe, 0x30) : 0;
      const blkSz = extSb.blockOrClusterBytes || 4096;
      let isFileVaultEncrypted = (apfsFlags & 0x04) !== 0;
      if (volLen >= blkSz * 2) {
        const volProbe = await readMediaByteRange(baseTarget, volOffset + blkSz, Math.min(4096, volLen - blkSz));
        if (volProbe.length >= 64 && String.fromCharCode(volProbe[32], volProbe[33], volProbe[34], volProbe[35]) === 'APSB') {
          const fsFlags = readU32Le(volProbe, 0x2c);
          if ((fsFlags & 0x1) === 0) isFileVaultEncrypted = true;
        }
      }
      if (isFileVaultEncrypted) {
        seenOffsets.add(volOffset);
        found.push({
          id: `enc-apfs-${startLba}`,
          kind: 'APFS_Encrypted',
          startLba,
          endLba,
          volumeOffsetBytes: volOffset,
          volumeLengthBytes: volLen,
          label: labelHint || `Apple APFS FileVault2 (LBA ${startLba.toLocaleString()})`,
          diagnosticNote: 'APFS 암호화(FileVault2) 볼륨 감지됨 — macOS 복구 키/키체인 복호화 또는 macOS 마운트 후 스캔이 필요합니다.'
        });
      }
      return;
    }

    if (!vbr && !extSb && (isPartitionEntry || startLba === 0)) {
      const ent = computeSectorEntropySync(Array.from(probe.subarray(0, Math.min(4096, probe.length))));
      const looksPartitionTable =
        startLba === 0 && probe[510] === 0x55 && probe[511] === 0xaa;
      if (!looksPartitionTable && ent.shannonEntropy >= 7.75) {
        seenOffsets.add(volOffset);
        found.push({
          id: `enc-veracrypt-${startLba}`,
          kind: 'VeraCrypt',
          startLba,
          endLba,
          volumeOffsetBytes: volOffset,
          volumeLengthBytes: volLen,
          label: labelHint || `VeraCrypt / High-Entropy Container (LBA ${startLba.toLocaleString()})`,
          diagnosticNote: `고엔트로피(${ent.shannonEntropy.toFixed(2)} bits/B) 미식별 암호 영역 — VeraCrypt/TrueCrypt 헤더 복호화를 시도할 수 있습니다.`
        });
      }
    }
  };

  // Check LBA 0 directly (standalone BitLocker/LUKS/VeraCrypt volume image)
  await probeCandidate(0, totalSectors - 1, 'Direct Encrypted Volume', false);

  // Check MBR / GPT partitions
  const ptBytes = await readMediaByteRange(baseTarget, 0, Math.min(34 * sectorSize, totalBytes));
  if (ptBytes.length >= 512) {
    const pt = parsePartitionTableFromRawBytes(Array.from(ptBytes), sectorSize);
    for (const p of pt.entries) {
      if (p.startLba <= 0 || p.startLba >= totalSectors) continue;
      const safeEnd = Math.min(totalSectors - 1, Math.max(p.startLba, p.endLba));
      await probeCandidate(p.startLba, safeEnd, `${p.name || p.typeName} (#${p.index})`, true);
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


