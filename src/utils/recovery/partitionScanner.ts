/**
 * @file partitionScanner.ts
 * @brief MBR, Primary/Backup GPT CRC32, NTFS Backup VBR, BitLocker/LUKS,
 *        and Multi-FS Superblock partition scanner + verified sector patch helpers.
 * @license Apache-2.0
 */

import { PartitionEntryRecord } from "../../types";
import {
  isBrowserMountedDrive,
  getMountedBrowserImageEntry,
  mountBrowserImageFile,
  readMountedBrowserImageRange,
  writeMountedBrowserImageRange,
  exportMountedBrowserImageBlob
} from "../browserImageMount";
import { computeCrc32Ieee } from "../storedZip";
import {
  detectBtrfsSuperblockAt64K,
  detectExtendedSuperblockInfo,
  detectVbrBootInfo,
  parseBackupGptFromTailBytes
} from "../partitionParser";
import {
  ForensicsPartitionInspection,
  runForensicsPartitionInspection
} from "../forensicsDllBridge";
import { enrichPartitionsWithGradingAndConflicts } from "../partitionEnhancements";
import { ScanPauseController } from "../recoveryEnhancements";
import {
  beginMediaIoMeter,
  createScopedProgressReporter,
  endMediaIoMeter,
  formatByteSize,
  getMediaSectorSize,
  getMediaTotalBytes,
  PartitionScanOptions,
  RawMediaTarget,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Le,
  readU32Le,
  readU64Le,
  RealPartitionRecoveryResult,
  RecoveredPartitionArtifact,
  RecoveryProgressCallback,
  ScanDepthMode,
  unwrapBaseMediaTarget,
  yieldToUi
} from "./recoveryMediaIo";

export async function scanLostPartitionsReal(
  target: RawMediaTarget,
  onLog?: (msg: string) => void,
  onProgress?: RecoveryProgressCallback,
  signal?: AbortSignal,
  pauseController?: ScanPauseController,
  options?: PartitionScanOptions
): Promise<RealPartitionRecoveryResult> {
  beginMediaIoMeter(target);
  try {
    return await scanLostPartitionsRealImpl(
      target,
      onLog,
      createScopedProgressReporter(target, onProgress),
      signal,
      pauseController,
      options
    );
  } finally {
    endMediaIoMeter(target);
  }
}

async function scanLostPartitionsRealImpl(
  target: RawMediaTarget,
  onLog?: (msg: string) => void,
  onProgress?: RecoveryProgressCallback,
  signal?: AbortSignal,
  pauseController?: ScanPauseController,
  options?: PartitionScanOptions
): Promise<RealPartitionRecoveryResult> {
  const sectorSize = getMediaSectorSize(target);
  const totalBytes = getMediaTotalBytes(target);
  const totalSectors = Math.max(1, Math.floor(totalBytes / sectorSize));
  const depth: ScanDepthMode = options?.depth || 'deep';
  const includeBackupGpt = options?.includeBackupGpt !== false;
  const includeMultiFsSuperblocks = options?.includeMultiFsSuperblocks !== false;
  const includeFullDiskScan = options?.includeFullDiskScan !== false;
  const badRanges = options?.badSectorRanges;

  onProgress?.({
    percent: 4,
    statusText: `LBA 0..33 MBR/GPT 헤더 판독 중 (${34 * sectorSize} B)...`,
    stageKey: 'partition_header'
  });
  onLog?.(`[Partition Engine] Reading LBA 0..33 (${34 * sectorSize} bytes, sectorSize=${sectorSize}B, depth=${depth})...`);
  const hdrRead = await readFaultTolerantRange(target, 0, 34 * sectorSize, badRanges, {
    maxRetries: 3
  });
  const headerBytes = hdrRead.bytes;
  if (headerBytes.length < 512) {
    throw new Error('대상 미디어에서 LBA 0 (최소 512B) 섹터를 읽을 수 없습니다.');
  }

  onProgress?.({
    percent: 12,
    statusText: 'MBR / Primary GPT 헤더·엔트리 배열 CRC32 검증 중...',
    stageKey: 'partition_header'
  });
  const inspection: ForensicsPartitionInspection = await runForensicsPartitionInspection(
    Array.from(headerBytes),
    sectorSize
  );
  const parsed = inspection.parsed;
  const gptHeaderCrcValid = parsed.gptHeaderCrcValid;
  const gptEntriesCrcValid = inspection.gptEntriesCrcValid ?? parsed.gptEntriesCrcValid;

  onLog?.(
    `[Partition Engine] Primary Scheme=${parsed.scheme}, MBR 0x55AA=${parsed.mbrSignatureValid}, Primary Entries=${parsed.entries.length}${
      parsed.scheme === 'GPT'
        ? `, HeaderCRC=${gptHeaderCrcValid ? 'OK' : 'BAD'}, EntriesCRC=${gptEntriesCrcValid === false ? 'BAD' : 'OK'}`
        : ''
    }`
  );

  // Inspect Tail 34 Sectors for Backup GPT Header + Entry Array (+ NTFS Tail Backup VBR)
  let backupGptVerified = false;
  let backupGptHeaderCrcValid: boolean | undefined;
  let backupGptEntriesCrcValid: boolean | undefined;
  let backupGptRecoveredCount = 0;
  let rawBackupGptBytes: Uint8Array | undefined;
  let backupTailStartLba: number | undefined;
  let backupGptEntries: PartitionEntryRecord[] = [];
  let resolvedDiskGuid = parsed.gptDiskGuid;

  if (includeBackupGpt && totalSectors > 68) {
    backupTailStartLba = Math.max(34, totalSectors - 34);
    const tailLen = (totalSectors - backupTailStartLba) * sectorSize;
    onProgress?.({
      percent: 18,
      statusText: `디스크 말단 Backup GPT 영역 (LBA #${backupTailStartLba.toLocaleString()}~#${(totalSectors - 1).toLocaleString()}) 검증 중...`,
      stageKey: 'partition_header'
    });
    const tailRead = await readFaultTolerantRange(
      target,
      backupTailStartLba * sectorSize,
      tailLen,
      badRanges,
      { maxRetries: 3 }
    );
    rawBackupGptBytes = tailRead.bytes;
    const backupParsed = parseBackupGptFromTailBytes(
      rawBackupGptBytes,
      backupTailStartLba,
      sectorSize,
      totalSectors
    );
    if (backupParsed && backupParsed.found) {
      backupGptVerified = true;
      backupGptHeaderCrcValid = backupParsed.headerCrcValid;
      backupGptEntriesCrcValid = backupParsed.entriesCrcValid;
      backupGptEntries = backupParsed.entries;
      if (!resolvedDiskGuid || resolvedDiskGuid === '00000000-0000-0000-0000-000000000000') {
        resolvedDiskGuid = backupParsed.diskGuid;
      }
      onLog?.(
        `[Backup GPT] Tail LBA #${backupParsed.headerLba.toLocaleString()} detected: HeaderCRC=${backupParsed.headerCrcValid ? 'OK' : 'BAD'}, EntriesCRC=${backupParsed.entriesCrcValid ? 'OK' : 'BAD'}, Entries=${backupParsed.entries.length}`
      );
    } else if (parsed.gptBackupLba && parsed.gptBackupLba > 0 && parsed.gptBackupLba < totalSectors && parsed.gptBackupLba < backupTailStartLba) {
      const altTailStart = Math.max(34, parsed.gptBackupLba - 32);
      const altRead = await readFaultTolerantRange(
        target,
        altTailStart * sectorSize,
        Math.min(34 * sectorSize, (totalSectors - altTailStart) * sectorSize),
        badRanges,
        { maxRetries: 2 }
      );
      const altBackupParsed = parseBackupGptFromTailBytes(altRead.bytes, altTailStart, sectorSize, totalSectors);
      if (altBackupParsed?.found) {
        backupGptVerified = true;
        backupGptHeaderCrcValid = altBackupParsed.headerCrcValid;
        backupGptEntriesCrcValid = altBackupParsed.entriesCrcValid;
        backupGptEntries = altBackupParsed.entries;
        onLog?.(
          `[Backup GPT] Alternate LBA #${altBackupParsed.headerLba.toLocaleString()} verified (${altBackupParsed.entries.length} entries).`
        );
      }
    }
  }

  const rawCandidates: RecoveredPartitionArtifact[] = [];
  const knownStartLbas = new Set<number>();
  const skipProbingSpans: Array<{ startLba: number; endLba: number }> = [];
  const encryptedVolumeMap = new Map<number, { startLba: number; endLba: number; kind: 'BitLocker' | 'LUKS'; note: string }>();

  const recordEncryptedVolume = (
    startLba: number,
    endLba: number,
    kind: 'BitLocker' | 'LUKS',
    note: string
  ) => {
    if (!encryptedVolumeMap.has(startLba)) {
      encryptedVolumeMap.set(startLba, { startLba, endLba, kind, note });
      onLog?.(`[Encrypted Volume] ${kind} at LBA #${startLba.toLocaleString()}~#${endLba.toLocaleString()}: ${note}`);
    }
  };

  const verifyStartAndRoot = async (
    startLba: number,
    estSectors: number,
    fallbackLabel: string
  ): Promise<{
    vbrValid: boolean;
    backupVbrVerified: boolean;
    superblockVerified: boolean;
    fsRootVerified: boolean;
    fsLabel: string;
    volumeLabel?: string;
    detectedSectors?: number;
    headerBytes?: Uint8Array;
    encryptedKind?: 'BitLocker' | 'LUKS' | null;
    encryptedNote?: string;
  }> => {
    let vbrValid = false;
    let backupVbrVerified = false;
    let superblockVerified = false;
    let fsRootVerified = false;
    let fsLabel = fallbackLabel;
    let volumeLabel: string | undefined;
    let detectedSectors: number | undefined;
    let headerBuf: Uint8Array | undefined;
    let encryptedKind: 'BitLocker' | 'LUKS' | null = null;
    let encryptedNote: string | undefined;

    if (startLba > 0 && (startLba + 1) * sectorSize <= totalBytes) {
      const probeLen = Math.min(Math.max(4096, sectorSize * 8), totalBytes - startLba * sectorSize);
      const rd = await readFaultTolerantRange(target, startLba * sectorSize, probeLen, badRanges, {
        maxRetries: 2
      });
      headerBuf = rd.bytes.subarray(0, Math.min(rd.bytes.length, 4096));

      const extSig = includeMultiFsSuperblocks
        ? detectExtendedSuperblockInfo(rd.bytes, sectorSize, totalSectors)
        : null;
      const basicVbr = detectVbrBootInfo(Array.from(rd.bytes.subarray(0, 512)));

      if (basicVbr?.encryptedKind === 'BitLocker' || basicVbr?.encryptedKind === 'LUKS') {
        encryptedKind = basicVbr.encryptedKind;
        encryptedNote = basicVbr.encryptedNote;
      } else if (extSig?.encryptedKind) {
        encryptedKind = extSig.encryptedKind;
        encryptedNote = extSig.detailNote;
      }

      if (extSig) {
        fsLabel = `${extSig.filesystem} (${fallbackLabel})`;
        volumeLabel = extSig.volumeLabel;
        detectedSectors = extSig.estimatedSectors;
        if (extSig.filesystem === 'NTFS' || extSig.filesystem === 'FAT32' || extSig.filesystem === 'exFAT') {
          vbrValid = extSig.signatureValid;
        } else {
          superblockVerified = extSig.signatureValid;
        }

        // Check Backup VBR or Root Metadata for higher axis score
        const vbrBps = basicVbr?.bytesPerSector || sectorSize;
        if (extSig.filesystem === 'NTFS' && rd.bytes.length >= 512) {
          const mftLcn = readU64Le(rd.bytes, 0x30);
          const clusterBytes = extSig.blockOrClusterBytes || vbrBps * 8;
          if (mftLcn > 0 && mftLcn < extSig.estimatedSectors) {
            const mftOff = startLba * sectorSize + mftLcn * clusterBytes;
            if (mftOff + 512 <= totalBytes) {
              const mftHead = await readMediaByteRange(target, mftOff, 512);
              if (mftHead.length >= 4 && String.fromCharCode(...mftHead.slice(0, 4)) === 'FILE') {
                fsRootVerified = true;
              }
            }
          }
          const backupNtfsOff = startLba * sectorSize + extSig.estimatedSectors * vbrBps;
          if (backupNtfsOff + 512 <= totalBytes) {
            const bSec = await readMediaByteRange(target, backupNtfsOff, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'NTFS' && bv.signatureValid) backupVbrVerified = true;
          }
        } else if (extSig.filesystem === 'FAT32') {
          const backupSec = readU16Le(rd.bytes, 50) || 6;
          const backupFatOff = startLba * sectorSize + backupSec * vbrBps;
          if (backupFatOff + 512 <= totalBytes) {
            const bSec = await readMediaByteRange(target, backupFatOff, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'FAT32' && bv.signatureValid) backupVbrVerified = true;
          }
          fsRootVerified = true;
        } else if (extSig.filesystem === 'exFAT') {
          const backupExfatOff = startLba * sectorSize + 12 * vbrBps;
          if (backupExfatOff + 512 <= totalBytes) {
            const bSec = await readMediaByteRange(target, backupExfatOff, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'exFAT' && bv.signatureValid) backupVbrVerified = true;
          }
          fsRootVerified = true;
        } else {
          fsRootVerified = !encryptedKind;
        }
      } else if (basicVbr) {
        vbrValid = basicVbr.signatureValid;
        fsLabel = `${basicVbr.filesystem} (${fallbackLabel})`;
      } else if (includeMultiFsSuperblocks && (startLba * sectorSize + 0x10200) <= totalBytes) {
        const btrfsBytes = await readMediaByteRange(target, startLba * sectorSize + 0x10000, 512);
        const btrfs = detectBtrfsSuperblockAt64K(btrfsBytes, sectorSize, totalSectors);
        if (btrfs) {
          superblockVerified = true;
          fsRootVerified = true;
          fsLabel = `Btrfs (${fallbackLabel})`;
          volumeLabel = btrfs.volumeLabel;
          detectedSectors = btrfs.estimatedSectors;
        }
      }
    }

    return {
      vbrValid,
      backupVbrVerified,
      superblockVerified,
      fsRootVerified,
      fsLabel,
      volumeLabel,
      detectedSectors: detectedSectors || estSectors,
      headerBytes: headerBuf,
      encryptedKind,
      encryptedNote
    };
  };

  // Process Primary Table Entries (MBR or Primary GPT)
  for (let eIdx = 0; eIdx < parsed.entries.length; eIdx++) {
    if (pauseController && !(await pauseController.waitIfPaused(signal))) break;
    if (signal?.aborted) break;
    const entry = parsed.entries[eIdx];
    knownStartLbas.add(entry.startLba);

    onProgress?.({
      percent: 22 + Math.round(((eIdx + 1) / Math.max(1, parsed.entries.length)) * 10),
      statusText: `파티션 #${entry.index} VBR·슈퍼블록 (LBA #${entry.startLba.toLocaleString()}) 검증 중...`,
      processedUnits: eIdx + 1,
      totalUnits: Math.max(1, parsed.entries.length),
      stageKey: 'partition_verify'
    });

    const verified = await verifyStartAndRoot(entry.startLba, entry.sectorCount, entry.typeName);
    if (verified.encryptedKind) {
      recordEncryptedVolume(
        entry.startLba,
        entry.endLba,
        verified.encryptedKind,
        verified.encryptedNote || `${verified.encryptedKind} 암호화 볼륨`
      );
    }
    const bytesSize = entry.sectorCount * sectorSize;
    rawCandidates.push({
      id: `prim-${entry.startLba}-${entry.index}`,
      index: entry.index,
      scheme: entry.scheme === 'GPT' ? 'GPT' : 'MBR',
      typeName: entry.typeName,
      typeCodeOrGuid: entry.typeCodeOrGuid,
      partitionGuid: entry.partitionGuid,
      volumeLabel: verified.volumeLabel || entry.name,
      filesystem: verified.fsLabel,
      startLba: entry.startLba,
      endLba: entry.endLba,
      sectorCount: entry.sectorCount,
      sizeGb: entry.sizeGb,
      sizeFormatted: formatByteSize(bytesSize),
      is4kAligned: entry.is4kAligned,
      vbrValid: verified.vbrValid,
      backupVbrVerified: verified.backupVbrVerified,
      superblockVerified: verified.superblockVerified,
      fsRootVerified: verified.fsRootVerified,
      discoverySources: [entry.scheme === 'GPT' ? 'Primary GPT' : 'MBR'],
      status: verified.encryptedKind
        ? `${verified.encryptedKind} Encrypted Volume (Decryption Key Required)`
        : verified.vbrValid || verified.superblockVerified
        ? 'Partition + Boot/Superblock Intact'
        : 'Table Entry Valid',
      headerBytes: verified.headerBytes
    });

    if ((verified.vbrValid || verified.superblockVerified) && entry.sectorCount > 4096) {
      skipProbingSpans.push({ startLba: entry.startLba + 128, endLba: Math.max(entry.startLba + 128, entry.endLba - 128) });
    }
  }

  // Merge Backup GPT Entries (and highlight entries recovered from Backup GPT when Primary was wiped/damaged)
  for (let bIdx = 0; bIdx < backupGptEntries.length; bIdx++) {
    if (pauseController && !(await pauseController.waitIfPaused(signal))) break;
    if (signal?.aborted) break;
    const entry = backupGptEntries[bIdx];
    const wasInPrimary = knownStartLbas.has(entry.startLba);
    if (!wasInPrimary) {
      backupGptRecoveredCount++;
      knownStartLbas.add(entry.startLba);
    }

    const verified = await verifyStartAndRoot(entry.startLba, entry.sectorCount, entry.typeName);
    if (verified.encryptedKind) {
      recordEncryptedVolume(
        entry.startLba,
        entry.endLba,
        verified.encryptedKind,
        verified.encryptedNote || `${verified.encryptedKind} 암호화 볼륨`
      );
    }
    const bytesSize = entry.sectorCount * sectorSize;
    rawCandidates.push({
      id: `bakgpt-${entry.startLba}-${entry.index}`,
      index: entry.index,
      scheme: 'GPT',
      typeName: entry.typeName,
      typeCodeOrGuid: entry.typeCodeOrGuid,
      partitionGuid: entry.partitionGuid,
      volumeLabel: verified.volumeLabel || entry.name,
      filesystem: verified.fsLabel,
      startLba: entry.startLba,
      endLba: entry.endLba,
      sectorCount: entry.sectorCount,
      sizeGb: entry.sizeGb,
      sizeFormatted: formatByteSize(bytesSize),
      is4kAligned: entry.is4kAligned,
      vbrValid: verified.vbrValid,
      backupVbrVerified: verified.backupVbrVerified,
      superblockVerified: verified.superblockVerified,
      fsRootVerified: verified.fsRootVerified,
      recoveredFromBackupGpt: !wasInPrimary,
      discoverySources: ['Backup GPT'],
      status: verified.encryptedKind
        ? `${verified.encryptedKind} Encrypted Volume`
        : !wasInPrimary
        ? 'Recovered from Backup GPT'
        : 'Backup GPT Verified',
      headerBytes: verified.headerBytes
    });

    if ((verified.vbrValid || verified.superblockVerified) && entry.sectorCount > 4096) {
      skipProbingSpans.push({ startLba: entry.startLba + 128, endLba: Math.max(entry.startLba + 128, entry.endLba - 128) });
    }
  }

  if (backupGptRecoveredCount > 0) {
    onLog?.(
      `[Backup GPT Recovery] Restored ${backupGptRecoveredCount} missing/damaged partition entry(s) from tail Backup GPT!`
    );
  }

  // Probe Tail Sectors for Orphaned NTFS Backup Boot Sectors (Recovers NTFS partitions even if Start VBR was wiped!)
  if (includeBackupGpt && totalSectors > 256) {
    const ntfsTailProbeStart = Math.max(34, totalSectors - Math.min(4096, Math.floor(totalSectors / 2)));
    const ntfsTailCandidates = [totalSectors - 1, totalSectors - 34, totalSectors - 35];
    for (const tailLba of ntfsTailCandidates) {
      if (tailLba < ntfsTailProbeStart || (tailLba + 1) * sectorSize > totalBytes) continue;
      const tailSec = await readMediaByteRange(target, tailLba * sectorSize, sectorSize);
      const tailVbr = detectVbrBootInfo(Array.from(tailSec));
      if (tailVbr && tailVbr.filesystem === 'NTFS' && tailVbr.signatureValid) {
        const ntfsTotalSec = readU64Le(tailSec, 0x28);
        const tailBps = tailVbr.bytesPerSector || sectorSize;
        const ntfsPhysSectors = ntfsTotalSec > 0 ? Math.max(1, Math.ceil((ntfsTotalSec * tailBps) / sectorSize)) : 0;
        if (ntfsTotalSec > 32 && ntfsPhysSectors > 0 && ntfsPhysSectors < totalSectors) {
          const candStart = Math.max(1, tailLba - ntfsPhysSectors);
          if (!knownStartLbas.has(candStart)) {
            knownStartLbas.add(candStart);
            rawCandidates.push({
              id: `ntfs-bak-${candStart}`,
              index: rawCandidates.length + 1,
              scheme: 'VBR_ORPHAN',
              typeName: 'NTFS (via Tail Backup VBR)',
              filesystem: 'NTFS',
              startLba: candStart,
              endLba: candStart + ntfsPhysSectors - 1,
              sectorCount: ntfsPhysSectors,
              sizeGb: Number(((ntfsPhysSectors * sectorSize) / (1024 * 1024 * 1024)).toFixed(3)),
              sizeFormatted: formatByteSize(ntfsPhysSectors * sectorSize),
              is4kAligned: (candStart * sectorSize) % 4096 === 0,
              vbrValid: false,
              backupVbrVerified: true,
              discoverySources: ['Backup VBR'],
              status: 'NTFS Recovered via Tail Backup Boot Sector',
              headerBytes: tailSec
            });
            onLog?.(
              `[NTFS Backup VBR] Located NTFS backup boot sector at LBA #${tailLba.toLocaleString()} -> inferred Start LBA #${candStart.toLocaleString()}`
            );
          }
        }
      }
    }
  }

  // Full-Disk Stride VBR + Multi-FS Superblock Discovery
  let scannedOffsets = 0;
  if (includeFullDiskScan && (!pauseController || !pauseController.isPartialFinishRequested()) && !signal?.aborted) {
    const candidateLbas = new Set<number>([
      34, 63, 128, 2048, 4096, 32768, 65536, 131072, 264192, 524288, 1048576
    ]);

    const mb256Sectors = Math.floor((256 * 1024 * 1024) / sectorSize);
    const fineStepSectors = depth === 'full' ? 128 : 2048; // 64KB in full/forensic, 1MB in standard/deep
    const fineZoneLimit = Math.min(
      totalSectors - 2,
      depth === 'standard'
        ? Math.floor((128 * 1024 * 1024) / sectorSize)
        : Math.floor((512 * 1024 * 1024) / sectorSize)
    );

    for (let lba = fineStepSectors; lba <= fineZoneLimit; lba += fineStepSectors) {
      candidateLbas.add(lba);
    }

    // Extend across the entire remainder of the disk with 1MB-aligned adaptive stride
    if (totalSectors - 2 > fineZoneLimit) {
      const maxRemainingProbes = depth === 'full' ? 2400 : depth === 'deep' ? 1200 : 512;
      const remainSpan = totalSectors - 2 - fineZoneLimit;
      const alignBlock = Math.max(2048, Math.floor((1024 * 1024) / sectorSize));
      const rawStep = Math.ceil(remainSpan / maxRemainingProbes);
      const alignedStep = Math.max(alignBlock, Math.ceil(rawStep / alignBlock) * alignBlock);
      for (let lba = fineZoneLimit + alignedStep; lba < totalSectors - 2; lba += alignedStep) {
        candidateLbas.add(lba);
      }
      // Also probe last 128MB at 1MB stride for trailing recovery/data partitions
      const tailZoneStart = Math.max(fineZoneLimit, totalSectors - Math.floor(mb256Sectors / 2));
      for (let lba = tailZoneStart; lba < totalSectors - 34; lba += alignBlock) {
        candidateLbas.add(lba);
      }
    }

    const candidateList = Array.from(candidateLbas)
      .filter(lba => lba > 0 && (lba + 1) * sectorSize < totalBytes)
      .sort((a, b) => a - b);

    const probeReadBytes = includeMultiFsSuperblocks ? Math.max(4096, sectorSize) : sectorSize;
    let smartSkipUntilLba = -1;

    for (let cIdx = 0; cIdx < candidateList.length; cIdx++) {
      if (pauseController && !(await pauseController.waitIfPaused(signal))) break;
      if (pauseController?.isPartialFinishRequested() || signal?.aborted) break;

      const candLba = candidateList[cIdx];
      if (candLba < smartSkipUntilLba) continue;
      if (knownStartLbas.has(candLba)) continue;

      // Skip probing deep inside verified intact partitions unless in full mode
      if (depth !== 'full' && skipProbingSpans.some(sp => candLba >= sp.startLba && candLba <= sp.endLba)) {
        continue;
      }

      const safeProbeLen = Math.min(probeReadBytes, totalBytes - candLba * sectorSize);
      const sec = await readMediaByteRange(target, candLba * sectorSize, safeProbeLen);
      scannedOffsets++;

      if (scannedOffsets % 8 === 0 || cIdx === candidateList.length - 1) {
        const pct = 34 + Math.round(((cIdx + 1) / Math.max(1, candidateList.length)) * 60);
        const partialEnriched = enrichPartitionsWithGradingAndConflicts(rawCandidates, totalSectors, {
          primaryGptHeaderValid: gptHeaderCrcValid,
          primaryGptEntriesValid: gptEntriesCrcValid,
          backupGptHeaderValid: backupGptHeaderCrcValid,
          backupGptEntriesValid: backupGptEntriesCrcValid,
          mbrSigValid: parsed.mbrSignatureValid
        });
        onProgress?.({
          percent: Math.min(95, pct),
          statusText: `전체 디스크 VBR·슈퍼블록 탐색 중: LBA #${candLba.toLocaleString()} (${scannedOffsets}/${candidateList.length})`,
          processedUnits: scannedOffsets,
          totalUnits: candidateList.length,
          stageKey: 'partition_stride_scan',
          foundCount: partialEnriched.partitions.length,
          partialPartitions: partialEnriched.partitions
        });
        await yieldToUi();
      }

      if (sec.length < 512) continue;

      let extSig = includeMultiFsSuperblocks
        ? detectExtendedSuperblockInfo(sec, sectorSize, totalSectors)
        : null;
      if (!extSig) {
        const basicVbr = detectVbrBootInfo(Array.from(sec.subarray(0, 512)));
        if (basicVbr && basicVbr.signatureValid) {
          let estSec = Math.max(1, totalSectors - candLba);
          const basicBps = basicVbr.bytesPerSector || sectorSize;
          if (basicVbr.filesystem === 'NTFS') {
            const nt = readU64Le(sec, 0x28);
            const ntPhys = nt > 0 ? Math.max(1, Math.ceil((nt * basicBps) / sectorSize)) : 0;
            if (ntPhys > 0 && ntPhys <= totalSectors) estSec = ntPhys;
          } else if (basicVbr.filesystem === 'FAT32') {
            const ft = readU32Le(sec, 32) || readU16Le(sec, 19);
            const ftPhys = ft > 0 ? Math.max(1, Math.ceil((ft * basicBps) / sectorSize)) : 0;
            if (ftPhys > 0 && ftPhys <= totalSectors) estSec = ftPhys;
          }
          extSig = {
            filesystem: basicVbr.filesystem as any,
            estimatedSectors: estSec,
            blockOrClusterBytes: basicVbr.clusterSizeBytes,
            signatureValid: true,
            encryptedKind:
              basicVbr.encryptedKind === 'BitLocker' || basicVbr.encryptedKind === 'LUKS'
                ? basicVbr.encryptedKind
                : undefined,
            detailNote: basicVbr.encryptedNote || `${basicVbr.filesystem} VBR`
          };
        }
      }

      // In full mode, also probe +64KiB for Btrfs superblock
      if (!extSig && includeMultiFsSuperblocks && depth === 'full' && candLba * sectorSize + 0x10200 <= totalBytes) {
        const btrfsSec = await readMediaByteRange(target, candLba * sectorSize + 0x10000, 512);
        extSig = detectBtrfsSuperblockAt64K(btrfsSec, sectorSize, totalSectors);
      }

      if (extSig && extSig.signatureValid) {
        const isVbrFs = extSig.filesystem === 'NTFS' || extSig.filesystem === 'FAT32' || extSig.filesystem === 'exFAT';
        const estSectors = Math.max(1, Math.min(totalSectors - candLba, extSig.estimatedSectors));
        const candEndLba = candLba + estSectors - 1;
        let backupVbrOk = false;

        const rawBps = readU16Le(sec, 11);
        const orphanVbrBps =
          rawBps === 512 || rawBps === 1024 || rawBps === 2048 || rawBps === 4096
            ? rawBps
            : sectorSize;
        if (extSig.filesystem === 'NTFS') {
          const backupNtfsOff = candLba * sectorSize + extSig.estimatedSectors * orphanVbrBps;
          if (backupNtfsOff + 512 <= totalBytes) {
            const bSec = await readMediaByteRange(target, backupNtfsOff, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'NTFS' && bv.signatureValid) backupVbrOk = true;
          }
        } else if (extSig.filesystem === 'FAT32') {
          const backupSec = readU16Le(sec, 50) || 6;
          const backupFatOff = candLba * sectorSize + backupSec * orphanVbrBps;
          if (backupFatOff + 512 <= totalBytes) {
            const bSec = await readMediaByteRange(target, backupFatOff, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'FAT32' && bv.signatureValid) backupVbrOk = true;
          }
        }

        if (extSig.encryptedKind) {
          recordEncryptedVolume(candLba, candEndLba, extSig.encryptedKind, extSig.detailNote);
        }

        knownStartLbas.add(candLba);
        rawCandidates.push({
          id: `orphan-${extSig.filesystem.toLowerCase()}-${candLba}`,
          index: rawCandidates.length + 1,
          scheme: 'VBR_ORPHAN',
          typeName: extSig.encryptedKind ? `${extSig.filesystem} Encrypted Container` : `Orphan ${extSig.filesystem} Volume`,
          filesystem: extSig.filesystem,
          volumeLabel: extSig.volumeLabel,
          startLba: candLba,
          endLba: candEndLba,
          sectorCount: estSectors,
          sizeGb: Number(((estSectors * sectorSize) / (1024 * 1024 * 1024)).toFixed(3)),
          sizeFormatted: formatByteSize(estSectors * sectorSize),
          is4kAligned: (candLba * sectorSize) % 4096 === 0,
          vbrValid: isVbrFs,
          backupVbrVerified: backupVbrOk,
          superblockVerified: !isVbrFs,
          fsRootVerified: !extSig.encryptedKind && (!isVbrFs || backupVbrOk),
          discoverySources: [isVbrFs ? 'Orphan VBR' : 'Superblock'],
          status: extSig.encryptedKind
            ? `${extSig.encryptedKind} Encrypted Volume (Unlock Required)`
            : isVbrFs
            ? 'Lost Partition VBR Discovered'
            : `${extSig.filesystem} Superblock Discovered`,
          headerBytes: sec
        });

        onLog?.(
          `[Discovered Volume] ${extSig.detailNote} at LBA #${candLba.toLocaleString()}~#${candEndLba.toLocaleString()} (${formatByteSize(estSectors * sectorSize)})`
        );

        // Smart-jump past verified intact volume body in non-full scans
        if (depth !== 'full' && estSectors > 4096) {
          smartSkipUntilLba = Math.max(smartSkipUntilLba, candEndLba - 64);
        }
      }
    }
  }

  onProgress?.({
    percent: 97,
    statusText: '파티션 신뢰도 등급(A~F) 산출 및 LBA 중첩 충돌 분석 중...'
  });

  const enriched = enrichPartitionsWithGradingAndConflicts(rawCandidates, totalSectors, {
    primaryGptHeaderValid: gptHeaderCrcValid,
    primaryGptEntriesValid: gptEntriesCrcValid,
    backupGptHeaderValid: backupGptHeaderCrcValid,
    backupGptEntriesValid: backupGptEntriesCrcValid,
    mbrSigValid: parsed.mbrSignatureValid
  });

  if (enriched.overlappingPairCount > 0) {
    onLog?.(
      `[Conflict Solver] Detected ${enriched.overlappingPairCount} overlapping LBA pair(s) across ${enriched.conflictGroupCount} partition(s). Optimal non-overlapping set marked.`
    );
  }

  onProgress?.({
    percent: 100,
    statusText: `파티션 정밀 탐색 완료 (${enriched.partitions.length}개 식별${enriched.conflictGroupCount > 0 ? ` · 중첩 ${enriched.conflictGroupCount}건 분석` : ''})`,
    processedUnits: scannedOffsets + 34,
    totalUnits: scannedOffsets + 34,
    foundCount: enriched.partitions.length,
    partialPartitions: enriched.partitions
  });

  return {
    scheme: parsed.scheme,
    sectorSize,
    mbrSignatureValid: parsed.mbrSignatureValid,
    gptHeaderCrcValid,
    gptEntriesCrcValid,
    gptStoredHeaderCrc32: inspection.storedHeaderCrc32 ?? parsed.gptStoredHeaderCrc32,
    gptComputedHeaderCrc32: inspection.computedHeaderCrc32 ?? parsed.gptComputedHeaderCrc32,
    gptStoredEntriesCrc32: inspection.storedEntriesCrc32 ?? parsed.gptStoredEntriesCrc32,
    gptComputedEntriesCrc32: inspection.computedEntriesCrc32 ?? parsed.gptComputedEntriesCrc32,
    gptDiskGuid: resolvedDiskGuid,
    backupGptVerified,
    backupGptHeaderCrcValid,
    backupGptEntriesCrcValid,
    backupGptRecoveredCount,
    rawBackupGptBytes,
    backupTailStartLba,
    totalMediaSectors: totalSectors,
    conflictGroupCount: enriched.conflictGroupCount,
    overlappingPairCount: enriched.overlappingPairCount,
    encryptedVolumes: Array.from(encryptedVolumeMap.values()),
    partitions: enriched.partitions,
    rawHeaderTableBytes: headerBytes,
    scannedOffsetsCount: scannedOffsets + 34
  };
}

function writeU32LeLocal(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

export function buildMbrRecoveryPatchSector(
  partitions: RecoveredPartitionArtifact[],
  existingLba0?: Uint8Array
): Uint8Array {
  const sec = new Uint8Array(512);
  if (existingLba0 && existingLba0.length >= 446) {
    sec.set(existingLba0.subarray(0, 446), 0);
  }
  const validParts = partitions
    .filter(p => p.startLba > 0 && p.sectorCount > 0 && p.startLba <= 0xffffffff)
    .slice(0, 4);

  for (let i = 0; i < validParts.length; i++) {
    const p = validParts[i];
    const off = 446 + i * 16;
    sec[off] = i === 0 ? 0x80 : 0x00;
    const fsUpper = p.filesystem.toUpperCase();
    sec[off + 4] = fsUpper.includes('FAT32') ? 0x0c : fsUpper.includes('EXT') ? 0x83 : 0x07;
    writeU32LeLocal(sec, off + 8, p.startLba >>> 0);
    writeU32LeLocal(sec, off + 12, p.sectorCount >>> 0);
  }
  sec[510] = 0x55;
  sec[511] = 0xaa;
  return sec;
}

export interface MountedPatchOutcome {
  ok: boolean;
  patchedDriveId: string;
  crc32Hex: string;
  blob: Blob;
  fileName: string;
  bytesWritten: number;
  message: string;
}

export async function applyPatchToMountedOrLocalImage(
  target: RawMediaTarget,
  byteOffset: number,
  payload: Uint8Array
): Promise<MountedPatchOutcome> {
  const baseTarget = unwrapBaseMediaTarget(target);
  if (target.kind === 'decrypted_overlay') {
    const ovOverlap = target.overlays.find(
      ov => byteOffset < ov.volumeOffsetBytes + ov.volumeLengthBytes && byteOffset + payload.length > ov.volumeOffsetBytes
    );
    if (ovOverlap) {
      throw new Error(`복호화 오버레이(${ovOverlap.kind}) 내부 영역에는 직접 섹터 패치를 기록할 수 없습니다.`);
    }
  }
  let driveId: string | null = null;

  if (baseTarget.kind === 'tauri_drive' && isBrowserMountedDrive(baseTarget.drive)) {
    driveId = baseTarget.drive.id;
  } else if (baseTarget.kind === 'local_file') {
    const mounted = await mountBrowserImageFile(baseTarget.file, {
      sectorSize: baseTarget.sectorSize,
      persistToOpfs: false
    });
    driveId = mounted.id;
  }

  if (!driveId || !getMountedBrowserImageEntry(driveId)) {
    throw new Error('마운트된 브라우저 디스크 이미지(.img/.dd) 또는 로컬 이미지 파일을 선택해야 패치를 적용할 수 있습니다.');
  }

  const wr = await writeMountedBrowserImageRange(driveId, byteOffset, payload);
  if (!wr.ok || wr.bytesWritten === 0) {
    throw new Error('이미지 오프셋 범위에 패치를 기록하지 못했습니다.');
  }

  const readBack = await readMountedBrowserImageRange(driveId, byteOffset, payload.length);
  const expectedCrc = computeCrc32Ieee(payload);
  const actualCrc = computeCrc32Ieee(readBack);
  if (expectedCrc !== actualCrc) {
    throw new Error(`패치 재검증 CRC 불일치 (기대 0x${expectedCrc.toString(16)}, 실제 0x${actualCrc.toString(16)})`);
  }

  const exported = await exportMountedBrowserImageBlob(driveId);
  if (!exported) {
    throw new Error('수정된 디스크 이미지(.img)를 내보낼 수 없습니다.');
  }

  return {
    ok: true,
    patchedDriveId: driveId,
    crc32Hex: `0x${actualCrc.toString(16).toUpperCase().padStart(8, '0')}`,
    blob: exported.blob,
    fileName: exported.fileName,
    bytesWritten: wr.bytesWritten,
    message: `오프셋 0x${byteOffset.toString(16).toUpperCase()} (${wr.bytesWritten} B) 패치 및 Read-Back CRC32 검증 완료`
  };
}

export async function applyMultiSegmentPatchToMountedOrLocalImage(
  target: RawMediaTarget,
  segments: Array<{ label: string; byteOffset: number; payload: Uint8Array }>
): Promise<MountedPatchOutcome> {
  if (segments.length === 0) {
    throw new Error('적용할 파티션 테이블 패치 세그먼트가 없습니다.');
  }

  const baseTarget = unwrapBaseMediaTarget(target);
  let driveId: string | null = null;
  if (baseTarget.kind === 'tauri_drive' && isBrowserMountedDrive(baseTarget.drive)) {
    driveId = baseTarget.drive.id;
  } else if (baseTarget.kind === 'local_file') {
    const mounted = await mountBrowserImageFile(baseTarget.file, {
      sectorSize: baseTarget.sectorSize,
      persistToOpfs: false
    });
    driveId = mounted.id;
  }

  if (!driveId || !getMountedBrowserImageEntry(driveId)) {
    throw new Error('마운트된 브라우저 디스크 이미지(.img/.dd) 또는 로컬 이미지 파일을 선택해야 멀티 세그먼트 패치를 적용할 수 있습니다.');
  }

  let totalWritten = 0;
  let lastCrcHex = '0x00000000';
  for (const seg of segments) {
    if (seg.payload.length === 0) continue;
    const wr = await writeMountedBrowserImageRange(driveId, seg.byteOffset, seg.payload);
    if (!wr.ok || wr.bytesWritten === 0) {
      throw new Error(`[${seg.label}] 오프셋 0x${seg.byteOffset.toString(16).toUpperCase()} 쓰기 실패`);
    }
    const readBack = await readMountedBrowserImageRange(driveId, seg.byteOffset, wr.bytesWritten);
    const expectedCrc = computeCrc32Ieee(seg.payload.subarray(0, wr.bytesWritten));
    const actualCrc = computeCrc32Ieee(readBack.subarray(0, wr.bytesWritten));
    if (expectedCrc !== actualCrc) {
      throw new Error(
        `[${seg.label}] Read-Back CRC32 불일치 (기대 0x${expectedCrc.toString(16)}, 실제 0x${actualCrc.toString(16)})`
      );
    }
    lastCrcHex = `0x${actualCrc.toString(16).toUpperCase().padStart(8, '0')}`;
    totalWritten += wr.bytesWritten;
  }

  const exported = await exportMountedBrowserImageBlob(driveId);
  if (!exported) {
    throw new Error('수정된 디스크 이미지(.img)를 내보낼 수 없습니다.');
  }

  return {
    ok: true,
    patchedDriveId: driveId,
    crc32Hex: lastCrcHex,
    blob: exported.blob,
    fileName: exported.fileName,
    bytesWritten: totalWritten,
    message: `${segments.length}개 파티션 테이블 세그먼트 (${totalWritten.toLocaleString()} B) 안전 패치 및 Read-Back CRC32 검증 완료`
  };
}
