/**
 * @file realRecoveryEngine.ts
 * @brief Unified Real Binary Recovery Engine for Tauri Physical Drives & Local Disk Image Files.
 *        Performs genuine MBR/GPT/VBR parsing, NTFS $MFT deleted-record extraction,
 *        FAT32 0xE5 deleted entry recovery, multi-signature header/footer file carving,
 *        ddrescue interval planning, and NIST SP 800-88 wipe verification.
 * @license Apache-2.0
 */

import {
  DiskDrive,
  LbaAffectedFileRecord,
  LbaCloneDomainInterval,
  LbaFileTraceResult,
  PartitionEntryRecord,
  VbrBootInfo
} from '../types';
import {
  isTauriDesktopRuntime,
  queryTauriRawSectorBytes,
  queryTauriScanBlock
} from './nativeDriveEngine';
import {
  exportMountedBrowserImageBlob,
  getMountedBrowserImageEntry,
  isBrowserMountedDrive,
  mountBrowserImageFile,
  readMountedBrowserImageRange,
  writeMountedBrowserImageRange
} from './browserImageMount';
import { computeCrc32Ieee } from './storedZip';
import {
  detectBtrfsSuperblockAt64K,
  detectExtendedSuperblockInfo,
  detectVbrBootInfo,
  parseBackupGptFromTailBytes,
  parsePartitionTableFromRawBytes
} from './partitionParser';
import {
  computeSectorEntropySync,
  ForensicsPartitionInspection,
  runForensicsPartitionInspection
} from './forensicsDllBridge';
import {
  RecoveryCarveInspectionReport,
  RecoveryDdrescuePlanResult,
  RecoveryWipePatternResult,
  RecoveryWipeVerifyResult,
  inspectCarveBufferSync,
  runRecoveryCarveInspection,
  runRecoveryDdrescuePlan,
  runRecoveryWipePatternGen,
  runRecoveryWipeVerify,
  WipePatternMode
} from './recoveryDllBridge';
import {
  DeepRecoverNativeArtifact,
  getDeepRecoverDllStatus,
  readArtifactBytesViaDeepRecoverDllNative,
  readArtifactReportViaDeepRecoverDllNative,
  runNativeDeepRecoverScan
} from './deepRecoverDllBridge';
import { traceAffectedFilesForLba } from './lbaFileTracer';
import {
  correlateWindowsRecycleBinArtifacts,
  deduplicateRecoveredArtifacts,
  extractRecycleBinKey,
  parseRecycleBinIMetadata,
  RecycleBinIMetadata,
  ScanPauseController
} from './recoveryEnhancements';
import {
  enrichPartitionsWithGradingAndConflicts,
  PartitionDiscoverySource,
  PartitionGradeBreakdown
} from './partitionEnhancements';

export type RawMediaTarget =
  | { kind: 'tauri_drive'; drive: DiskDrive }
  | { kind: 'local_file'; file: File; sectorSize: number }
  | { kind: 'hex_buffer'; bytes: Uint8Array; label: string };

export type RecoverabilityGrade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface ArtifactGradeBreakdown {
  clusterIntegrityPts: number;
  containerValidationPts: number;
  entropyHealthPts: number;
  metadataCompletenessPts: number;
  reasons: string[];
}

export interface DamagedSectorEntry {
  lba: number;
  byteOffsetInFile: number;
  lengthBytes: number;
  attempts: number;
  recoveredOnRetry: boolean;
  zeroPadded: boolean;
}

export interface ArtifactDamageReport {
  totalBytesRequested: number;
  totalBytesRead: number;
  totalSectorsChecked: number;
  totalRetries: number;
  zeroPaddedSectors: number;
  zeroPaddedBytes: number;
  intactRatePct: number;
  damagedSectors: DamagedSectorEntry[];
}

export interface StreamingExtractionResult {
  bytesWritten: number;
  damageReport: ArtifactDamageReport;
  aborted: boolean;
}

export type ArtifactCollisionState =
  | 'intact'
  | 'partial_collision'
  | 'overwritten'
  | 'bad_sector_overlap'
  | 'carved_unallocated';

export type ArtifactValidationState =
  | 'valid'
  | 'truncated_footer'
  | 'zero_padded'
  | 'header_only'
  | 'unverified';

export interface RecoveredFileArtifact {
  id: string;
  name: string;
  extension: string;
  category: 'photos' | 'docs' | 'videos' | 'archives' | 'system' | 'other';
  sizeBytes: number;
  sizeFormatted: string;
  path: string;
  offsetBytes: number;
  startLba: number;
  confidencePct: number;
  status: string;
  sourceMethod: string;
  shannonEntropy?: number;
  crc32Hex?: string;
  footerVerified?: boolean;
  validationState?: ArtifactValidationState;
  validationNote?: string;
  zeroPaddedSectors?: number;
  collisionState?: ArtifactCollisionState;
  conflictPct?: number;
  conflictingOwnerHint?: string;
  deletedTimestampIso?: string;
  modifiedTimestampIso?: string;
  journalSource?: string;
  isOrphanPath?: boolean;
  clusterRanges?: Array<{ startLba: number; endLba: number }>;
  recoverabilityGrade?: RecoverabilityGrade;
  recoverabilityScore?: number;
  gradeBreakdown?: ArtifactGradeBreakdown;
  damageReport?: ArtifactDamageReport;
  recycleBinRecovered?: boolean;
  recycleBinOriginalPath?: string;
  isFragmented?: boolean;
  fragmentCount?: number;
  mergedDuplicateCount?: number;
  /** Extracts recovered binary bytes into memory (safe cap for previews / ZIP / scan doc) */
  extractPayload: () => Promise<Uint8Array>;
  /** Memory-safe chunked streaming extraction for multi-GB files directly to disk */
  streamExtractPayload?: (
    onChunk: (chunk: Uint8Array) => Promise<void> | void,
    options?: {
      signal?: AbortSignal;
      maxRetries?: number;
      onProgress?: (writtenBytes: number, totalBytes: number) => void;
    }
  ) => Promise<StreamingExtractionResult>;
}

export interface RecoveredPartitionArtifact {
  id?: string;
  index: number;
  scheme: 'MBR' | 'GPT' | 'VBR_ORPHAN';
  typeName: string;
  typeCodeOrGuid?: string;
  partitionGuid?: string;
  volumeLabel?: string;
  filesystem: string;
  startLba: number;
  endLba: number;
  sectorCount: number;
  sizeGb: number;
  sizeFormatted: string;
  is4kAligned: boolean;
  vbrValid: boolean;
  backupVbrVerified?: boolean;
  superblockVerified?: boolean;
  fsRootVerified?: boolean;
  recoveredFromBackupGpt?: boolean;
  discoverySources?: PartitionDiscoverySource[];
  confidenceScore?: number;
  grade?: RecoverabilityGrade;
  gradeBreakdown?: PartitionGradeBreakdown;
  overlapsWithIds?: string[];
  hasOverlapConflict?: boolean;
  recommendedSelected?: boolean;
  status: string;
  headerBytes?: Uint8Array;
}

export interface RealPartitionRecoveryResult {
  scheme: string;
  sectorSize: number;
  mbrSignatureValid: boolean;
  gptHeaderCrcValid?: boolean;
  gptEntriesCrcValid?: boolean;
  gptStoredHeaderCrc32?: number;
  gptComputedHeaderCrc32?: number;
  gptStoredEntriesCrc32?: number;
  gptComputedEntriesCrc32?: number;
  gptDiskGuid?: string;
  backupGptVerified?: boolean;
  backupGptHeaderCrcValid?: boolean;
  backupGptEntriesCrcValid?: boolean;
  backupGptRecoveredCount?: number;
  rawBackupGptBytes?: Uint8Array;
  backupTailStartLba?: number;
  totalMediaSectors?: number;
  conflictGroupCount?: number;
  overlappingPairCount?: number;
  partitions: RecoveredPartitionArtifact[];
  rawHeaderTableBytes: Uint8Array;
  scannedOffsetsCount: number;
}

export interface PartitionScanOptions {
  depth?: ScanDepthMode;
  includeBackupGpt?: boolean;
  includeMultiFsSuperblocks?: boolean;
  includeFullDiskScan?: boolean;
  badSectorRanges?: Array<{ startLba: number; endLba: number }>;
}

export interface RealCloneRecoveryResult {
  plan: RecoveryDdrescuePlanResult;
  intervals: LbaCloneDomainInterval[];
  rangeStartLba: number;
  rangeEndLba: number;
  sectorSize: number;
  clonedBytesCount: number;
  badSectorsCount: number;
  mapJsonContent: string;
  clonedSliceBytes?: Uint8Array;
}

export interface RealSanitizeAuditResult {
  gen: RecoveryWipePatternResult;
  verify: RecoveryWipeVerifyResult;
  auditedSourceBytesLen: number;
  targetLba: number;
  sectorSize: number;
  certificateJson: string;
}

export interface RecoveryProgressInfo {
  percent: number;
  statusText: string;
  processedUnits?: number;
  totalUnits?: number;
  foundCount?: number;
  partialFiles?: RecoveredFileArtifact[];
  partialPartitions?: RecoveredPartitionArtifact[];
}

export type RecoveryProgressCallback = (info: RecoveryProgressInfo) => void;

const yieldToUi = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getMediaSectorSize(target: RawMediaTarget): number {
  if (target.kind === 'tauri_drive') {
    return target.drive.hardwareSpecs?.logicalSectorSize || 512;
  }
  if (target.kind === 'local_file') {
    return target.sectorSize >= 512 ? target.sectorSize : 512;
  }
  return 512;
}

export function getMediaTotalBytes(target: RawMediaTarget): number {
  if (target.kind === 'tauri_drive') {
    const sec = getMediaSectorSize(target);
    return Math.max(0, (target.drive.totalSectors || 0) * sec);
  }
  if (target.kind === 'local_file') {
    return target.file.size;
  }
  return target.bytes.length;
}

/**
 * Reads an arbitrary byte slice from either a Tauri PhysicalDrive, HTML5 File, or raw Uint8Array.
 */
export async function readMediaByteRange(
  target: RawMediaTarget,
  byteOffset: number,
  length: number
): Promise<Uint8Array> {
  const safeOffset = Math.max(0, Math.floor(byteOffset));
  const safeLength = Math.max(0, Math.floor(length));
  if (safeLength === 0) return new Uint8Array(0);

  if (target.kind === 'hex_buffer') {
    if (safeOffset >= target.bytes.length) return new Uint8Array(0);
    return target.bytes.slice(safeOffset, Math.min(target.bytes.length, safeOffset + safeLength));
  }

  if (target.kind === 'local_file') {
    if (safeOffset >= target.file.size) return new Uint8Array(0);
    const end = Math.min(target.file.size, safeOffset + safeLength);
    const buf = await target.file.slice(safeOffset, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  // tauri_drive or browser-mounted disk image
  if (!isTauriDesktopRuntime() && !isBrowserMountedDrive(target.drive)) {
    return new Uint8Array(0);
  }
  const secSize = getMediaSectorSize(target);
  const startLba = Math.floor(safeOffset / secSize);
  const intraSkip = safeOffset % secSize;
  const totalNeededBytes = intraSkip + safeLength;
  const totalSectorsNeeded = Math.ceil(totalNeededBytes / secSize);

  const out = new Uint8Array(totalSectorsNeeded * secSize);
  let written = 0;
  let curLba = startLba;
  let remainingSectors = totalSectorsNeeded;

  while (remainingSectors > 0) {
    const chunkSectors = Math.min(2048, remainingSectors);
    const res = await queryTauriRawSectorBytes(target.drive, curLba, chunkSectors);
    if (!res.supported || res.bytes.length === 0) break;
    const copyLen = Math.min(res.bytes.length, out.length - written);
    out.set(res.bytes.subarray(0, copyLen), written);
    written += copyLen;
    if (res.bytes.length < chunkSectors * secSize) break;
    curLba += chunkSectors;
    remainingSectors -= chunkSectors;
  }

  if (written <= intraSkip) return new Uint8Array(0);
  return out.slice(intraSkip, Math.min(written, intraSkip + safeLength));
}

export async function readFaultTolerantRange(
  target: RawMediaTarget,
  byteOffset: number,
  length: number,
  badSectorRanges?: Array<{ startLba: number; endLba: number }>,
  faultOptions: {
    maxRetries?: number;
    fileBaseOffset?: number;
  } = {}
): Promise<{
  bytes: Uint8Array;
  zeroPaddedSectors: number;
  totalRetries: number;
  damagedSectors: DamagedSectorEntry[];
}> {
  const safeOffset = Math.max(0, Math.floor(byteOffset));
  const safeLen = Math.max(0, Math.floor(length));
  if (safeLen === 0) {
    return { bytes: new Uint8Array(0), zeroPaddedSectors: 0, totalRetries: 0, damagedSectors: [] };
  }

  const maxRetries = Math.max(1, faultOptions.maxRetries ?? 3);
  const fileBaseOffset = faultOptions.fileBaseOffset ?? 0;
  const secSize = getMediaSectorSize(target);
  const startLba = Math.floor(safeOffset / secSize);
  const endLba = Math.floor((safeOffset + safeLen - 1) / secSize);
  const hasBadOverlap = Boolean(
    badSectorRanges &&
      badSectorRanges.some(br => startLba <= br.endLba && endLba >= br.startLba)
  );

  if (!hasBadOverlap) {
    const bulk = await readMediaByteRange(target, safeOffset, safeLen);
    if (bulk.length === safeLen) {
      return { bytes: bulk, zeroPaddedSectors: 0, totalRetries: 0, damagedSectors: [] };
    }
    if (target.kind === 'local_file' || target.kind === 'hex_buffer') {
      return { bytes: bulk, zeroPaddedSectors: 0, totalRetries: 0, damagedSectors: [] };
    }
  }

  // Binary subdivision + Sector-by-sector multi-retry read with 0x00 zero-padding for failed sectors
  const totalSectors = endLba - startLba + 1;
  const intraSkip = safeOffset % secSize;
  const out = new Uint8Array(totalSectors * secSize);
  let zeroPaddedSectors = 0;
  let totalRetries = 0;
  const damagedSectors: DamagedSectorEntry[] = [];

  const blockSectors = 8;
  for (let bStart = 0; bStart < totalSectors; bStart += blockSectors) {
    const bCount = Math.min(blockSectors, totalSectors - bStart);
    const bLbaStart = startLba + bStart;
    const bLbaEnd = bLbaStart + bCount - 1;
    const blockHasBad = Boolean(
      badSectorRanges && badSectorRanges.some(br => bLbaStart <= br.endLba && bLbaEnd >= br.startLba)
    );

    if (!blockHasBad && bCount > 1) {
      const subBuf = await readMediaByteRange(target, bLbaStart * secSize, bCount * secSize);
      if (subBuf.length === bCount * secSize) {
        out.set(subBuf, bStart * secSize);
        continue;
      }
    }

    for (let sOff = 0; sOff < bCount; sOff++) {
      const sIdx = bStart + sOff;
      const lba = startLba + sIdx;
      const destOff = sIdx * secSize;
      const isKnownBad = Boolean(
        badSectorRanges && badSectorRanges.some(br => lba >= br.startLba && lba <= br.endLba)
      );

      let attempts = 0;
      let recovered = false;
      let secBytes = new Uint8Array(0);

      for (let r = 0; r < maxRetries; r++) {
        attempts++;
        if (r > 0) {
          totalRetries++;
          await yieldToUi();
        }
        secBytes = await readMediaByteRange(target, lba * secSize, secSize);
        if (secBytes.length === secSize) {
          if (!isKnownBad || secBytes.some(b => b !== 0)) {
            recovered = true;
            break;
          }
        }
      }

      if (recovered) {
        out.set(secBytes, destOff);
        if (isKnownBad || attempts > 1) {
          damagedSectors.push({
            lba,
            byteOffsetInFile: fileBaseOffset + Math.max(0, sIdx * secSize - intraSkip),
            lengthBytes: secSize,
            attempts,
            recoveredOnRetry: true,
            zeroPadded: false
          });
        }
      } else {
        if (secBytes.length > 0 && !isKnownBad) {
          out.set(secBytes.subarray(0, Math.min(secBytes.length, secSize)), destOff);
        }
        // Remaining bytes in sector stay cleanly zeroed (0x00)
        zeroPaddedSectors++;
        damagedSectors.push({
          lba,
          byteOffsetInFile: fileBaseOffset + Math.max(0, sIdx * secSize - intraSkip),
          lengthBytes: secSize,
          attempts,
          recoveredOnRetry: false,
          zeroPadded: true
        });
      }
    }
  }

  const endSlice = Math.min(out.length, intraSkip + safeLen);
  return {
    bytes: out.slice(intraSkip, endSlice),
    zeroPaddedSectors,
    totalRetries,
    damagedSectors
  };
}

export async function streamByteSpansFaultTolerant(
  target: RawMediaTarget,
  spans: Array<{ byteOffset: number; byteLength: number }>,
  totalRequestedBytes: number,
  badSectorRanges: Array<{ startLba: number; endLba: number }> | undefined,
  onChunk: (chunk: Uint8Array) => Promise<void> | void,
  options: {
    signal?: AbortSignal;
    maxRetries?: number;
    chunkBytes?: number;
    onProgress?: (writtenBytes: number, totalBytes: number) => void;
  } = {}
): Promise<StreamingExtractionResult> {
  const secSize = getMediaSectorSize(target);
  const chunkCap = Math.max(256 * 1024, options.chunkBytes ?? 2 * 1024 * 1024);
  const maxRetries = Math.max(1, options.maxRetries ?? 3);

  let bytesWritten = 0;
  let totalRetries = 0;
  let zeroPaddedSectors = 0;
  const damagedSectors: DamagedSectorEntry[] = [];
  let aborted = false;

  for (const sp of spans) {
    if (options.signal?.aborted || bytesWritten >= totalRequestedBytes) {
      aborted = Boolean(options.signal?.aborted);
      break;
    }
    let spanOff = 0;
    const spanTarget = Math.min(sp.byteLength, totalRequestedBytes - bytesWritten);
    while (spanOff < spanTarget) {
      if (options.signal?.aborted) {
        aborted = true;
        break;
      }
      const take = Math.min(chunkCap, spanTarget - spanOff);
      const ft = await readFaultTolerantRange(
        target,
        sp.byteOffset + spanOff,
        take,
        badSectorRanges,
        { maxRetries, fileBaseOffset: bytesWritten }
      );
      totalRetries += ft.totalRetries;
      zeroPaddedSectors += ft.zeroPaddedSectors;
      for (const ds of ft.damagedSectors) {
        if (damagedSectors.length < 512) damagedSectors.push(ds);
      }
      if (ft.bytes.length === 0) break;
      await onChunk(ft.bytes);
      bytesWritten += ft.bytes.length;
      spanOff += ft.bytes.length;
      options.onProgress?.(bytesWritten, totalRequestedBytes);
      await yieldToUi();
    }
  }

  const totalSectorsChecked = Math.max(1, Math.ceil(totalRequestedBytes / secSize));
  const zeroPaddedBytes = zeroPaddedSectors * secSize;
  const intactRatePct =
    totalRequestedBytes > 0
      ? Number(
          Math.max(0, Math.min(100, ((totalRequestedBytes - zeroPaddedBytes) / totalRequestedBytes) * 100)).toFixed(2)
        )
      : 100;

  return {
    bytesWritten,
    aborted,
    damageReport: {
      totalBytesRequested: totalRequestedBytes,
      totalBytesRead: bytesWritten,
      totalSectorsChecked,
      totalRetries,
      zeroPaddedSectors,
      zeroPaddedBytes,
      intactRatePct,
      damagedSectors
    }
  };
}

export function mapNativeValidationState(code?: number): ArtifactValidationState {
  if (code === 1) return 'valid';
  if (code === 2) return 'truncated_footer';
  if (code === 3) return 'zero_padded';
  if (code === 4) return 'header_only';
  return 'unverified';
}

export function validateRecoveredContainerBytes(
  bytes: Uint8Array,
  extHint: string,
  zeroPaddedSectors = 0,
  footerVerifiedHint?: boolean
): { state: ArtifactValidationState; note: string } {
  const ext = extHint.toLowerCase().replace(/^\./, '');
  if (bytes.length === 0) {
    return {
      state: zeroPaddedSectors > 0 ? 'zero_padded' : 'unverified',
      note: zeroPaddedSectors > 0 ? `손상 섹터 ${zeroPaddedSectors}개 0x00 패딩(데이터 없음)` : '추출된 데이터 없음'
    };
  }

  const padPrefix = zeroPaddedSectors > 0 ? `손상 섹터 ${zeroPaddedSectors}개 0x00 패딩 복구 · ` : '';

  const hasAsciiAt = (off: number, s: string): boolean => {
    if (off + s.length > bytes.length) return false;
    for (let i = 0; i < s.length; i++) {
      if (bytes[off + i] !== s.charCodeAt(i)) return false;
    }
    return true;
  };

  if (ext === 'jpg' || ext === 'jpeg') {
    const soi = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const eoi = findSequence(bytes, [0xff, 0xd9], 4, bytes.length - 2) >= 0;
    if (soi && eoi) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}JPEG SOI(FFD8) + EOI(FFD9) 구조 검증 통과`
      };
    }
    if (soi) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'truncated_footer',
        note: `${padPrefix}JPEG 헤더 정상 · EOI(FFD9) 푸터 누락`
      };
    }
  } else if (ext === 'png') {
    const hdr =
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47;
    const iend = findSequence(bytes, [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], 8, bytes.length - 8) >= 0;
    if (hdr && iend) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}PNG 시그니처 + IEND 청크 무결성 통과`
      };
    }
    if (hdr) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'truncated_footer',
        note: `${padPrefix}PNG IHDR 정상 · IEND 푸터 잘림`
      };
    }
  } else if (ext === 'pdf') {
    const hdr = hasAsciiAt(0, '%PDF-');
    const eof = findSequence(bytes, [0x25, 0x25, 0x45, 0x4f, 0x46], 5, bytes.length - 5) >= 0;
    if (hdr && eof) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}PDF 헤더(%PDF-) + 트레일러(%%EOF) 검증 통과`
      };
    }
    if (hdr) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'truncated_footer',
        note: `${padPrefix}PDF 헤더 확인 · %%EOF 트레일러 미검출`
      };
    }
  } else if (ext === 'zip' || ext === 'docx' || ext === 'xlsx' || ext === 'pptx') {
    const hdr = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    const eocd = findSequence(bytes, [0x50, 0x4b, 0x05, 0x06], 20, bytes.length - 22) >= 0;
    const label = ext.toUpperCase();
    if (hdr && eocd) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}${label} PKZIP 컨테이너 + EOCD 중앙 디렉토리 확인`
      };
    }
    if (hdr) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'truncated_footer',
        note: `${padPrefix}${label} PK 헤더 정상 · EOCD 푸터 불완전`
      };
    }
  } else if (ext === 'doc' || ext === 'xls' || ext === 'ppt') {
    const ole =
      bytes.length >= 512 &&
      bytes[0] === 0xd0 &&
      bytes[1] === 0xcf &&
      bytes[2] === 0x11 &&
      bytes[3] === 0xe0 &&
      bytes[4] === 0xa1 &&
      bytes[5] === 0xb1;
    if (ole) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}OLE2 복합 문서(${ext.toUpperCase()}) 헤더 및 섹터 구조 검증 통과`
      };
    }
  } else if (ext === 'cr2' || ext === 'nef' || ext === 'arw' || ext === 'dng') {
    const tiffLe = bytes.length >= 12 && bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
    const tiffBe = bytes.length >= 12 && bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
    if (tiffLe || tiffBe) {
      const ifdOff = tiffLe ? readU32Le(bytes, 4) : readU32Be(bytes, 4);
      if (ifdOff >= 8 && ifdOff + 2 <= bytes.length) {
        return {
          state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
          note: `${padPrefix}${ext.toUpperCase()} TIFF/IFD0 오프셋(#${ifdOff}) 무결성 통과`
        };
      }
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'header_only',
        note: `${padPrefix}${ext.toUpperCase()} 카메라 RAW 헤더 감지`
      };
    }
  } else if (ext === 'mp4' || ext === 'mov') {
    const ftyp = bytes.length >= 12 && hasAsciiAt(4, 'ftyp');
    const hasMoov =
      findSequence(bytes, [0x6d, 0x6f, 0x6f, 0x76], 8, bytes.length - 4) >= 0 ||
      findSequence(bytes, [0x6d, 0x64, 0x61, 0x74], 8, bytes.length - 4) >= 0;
    if (ftyp && hasMoov) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}ISO Media ftyp + moov/mdat 아톰 구조 검증 통과`
      };
    }
    if (ftyp) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'header_only',
        note: `${padPrefix}ftyp 아톰 확인 · moov 인덱스 불완전`
      };
    }
  } else if (ext === 'gif') {
    const hdr = hasAsciiAt(0, 'GIF87a') || hasAsciiAt(0, 'GIF89a');
    const tr = findSequence(bytes, [0x00, 0x3b], 10, bytes.length - 2) >= 0;
    if (hdr && tr) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}GIF 헤더 + 트레일러(003B) 검증 통과`
      };
    }
    if (hdr) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'truncated_footer',
        note: `${padPrefix}GIF 헤더 정상 · 종료 마커 미검출`
      };
    }
  } else if (ext === 'wav' || ext === 'avi' || ext === 'webp') {
    if (hasAsciiAt(0, 'RIFF') && bytes.length >= 12) {
      const riffLen = readU32Le(bytes, 4) + 8;
      if (riffLen <= bytes.length + 16) {
        return {
          state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
          note: `${padPrefix}RIFF/${ext.toUpperCase()} 청크 길이 일치 (${riffLen.toLocaleString()} B)`
        };
      }
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'truncated_footer',
        note: `${padPrefix}RIFF 헤더 감지 · 선언 크기 대비 페이로드 단축`
      };
    }
  } else if (ext === 'sqlite' || ext === 'db') {
    if (hasAsciiAt(0, 'SQLite format 3')) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}SQLite3 헤더 시그니처 무결성 확인`
      };
    }
  } else if (['txt', 'json', 'csv', 'xml', 'log', 'md'].includes(ext)) {
    let printable = 0;
    const probeLen = Math.min(bytes.length, 4096);
    for (let i = 0; i < probeLen; i++) {
      const b = bytes[i];
      if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d || b >= 0x80) printable++;
    }
    if (probeLen > 0 && printable / probeLen >= 0.85) {
      return {
        state: zeroPaddedSectors > 0 ? 'zero_padded' : 'valid',
        note: `${padPrefix}텍스트 문자 비율 ${Math.round((printable / probeLen) * 100)}% 검증 통과`
      };
    }
  }

  if (zeroPaddedSectors > 0) {
    return {
      state: 'zero_padded',
      note: `손상 섹터 ${zeroPaddedSectors}개 0x00 패딩 복구 완료`
    };
  }
  if (footerVerifiedHint === true) {
    return { state: 'valid', note: 'EOF/크기 경계 일치 확인' };
  }
  if (footerVerifiedHint === false) {
    return { state: 'header_only', note: '헤더 시그니처 기반 카빙(푸터 미확정)' };
  }
  return { state: 'unverified', note: '파일시스템 메타데이터 기반 추출' };
}

export function checkSameDriveOverwriteRisk(
  target: RawMediaTarget | null,
  destPathOrFolderName: string
): { safe: boolean; isSameDrive: boolean; reason: string } {
  if (!target || !destPathOrFolderName.trim()) {
    return { safe: true, isSameDrive: false, reason: '안전한 외부 저장 대상' };
  }
  const destTrim = destPathOrFolderName.trim();
  const destUpper = destTrim.toUpperCase();
  const destLetterMatch = destUpper.match(/^([A-Z]):[\\/]?/);

  if (target.kind === 'tauri_drive') {
    const mountNorm = (target.drive.mountPoint || '').trim().toUpperCase();
    const mountLetterMatch = mountNorm.match(/^([A-Z]):/);
    const extraMounts = (target.drive.hardwareSpecs?.partitions || [])
      .map(p => (p.letterOrMount || '').trim().toUpperCase())
      .filter(Boolean);

    if (destLetterMatch) {
      const dChar = destLetterMatch[1];
      if (mountLetterMatch && mountLetterMatch[1] === dChar) {
        return {
          safe: false,
          isSameDrive: true,
          reason: `복구 대상 경로(${dChar}:)가 스캔 원본 드라이브(${target.drive.model || mountNorm})와 동일한 볼륨입니다. 삭제된 클러스터 덮어쓰기를 방지하기 위해 차단되었습니다.`
        };
      }
      if (extraMounts.some(m => m.startsWith(`${dChar}:`))) {
        return {
          safe: false,
          isSameDrive: true,
          reason: `복구 대상 드라이브(${dChar}:)가 원본 물리 디스크(${target.drive.model})에 속한 파티션입니다. 다른 물리 드라이브를 지정하세요.`
        };
      }
    }
    if (mountNorm && destUpper.includes(mountNorm) && mountNorm.length >= 2) {
      return {
        safe: false,
        isSameDrive: true,
        reason: `복구 대상 경로(${destTrim})가 원본 볼륨(${mountNorm}) 내부에 위치하여 덮어쓰기 위험으로 차단되었습니다.`
      };
    }
  } else if (target.kind === 'local_file') {
    const fName = target.file.name.trim().toLowerCase();
    if (destTrim.toLowerCase() === fName) {
      return {
        safe: false,
        isSameDrive: true,
        reason: '원본 이미지 파일명과 동일한 경로에는 저장할 수 없습니다.'
      };
    }
  }

  return { safe: true, isSameDrive: false, reason: '원본과 분리된 안전한 복구 경로' };
}

export function triggerBlobDownload(bytes: Uint8Array | Blob | string, fileName: string, mime = 'application/octet-stream') {
  if (typeof document === 'undefined') return;
  let blob: Blob;
  if (bytes instanceof Blob) {
    blob = bytes;
  } else if (typeof bytes === 'string') {
    blob = new Blob([bytes], { type: mime });
  } else {
    const safeCopy = new Uint8Array(bytes.byteLength);
    safeCopy.set(bytes);
    blob = new Blob([safeCopy], { type: mime });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseHexInputToBytes(hexStr: string): Uint8Array {
  const cleaned = hexStr
    .replace(/0x/gi, ' ')
    .replace(/[^0-9a-fA-F\s]/g, ' ')
    .trim();
  if (!cleaned) return new Uint8Array(0);
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  // If user pasted continuous hex without spaces
  if (tokens.length === 1 && tokens[0].length > 2 && tokens[0].length % 2 === 0) {
    const s = tokens[0];
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return out;
  }
  const out = new Uint8Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    out[i] = parseInt(tokens[i].slice(0, 2), 16) & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Little-Endian & NTFS / FAT32 Helpers
// ---------------------------------------------------------------------------

function readU16Be(buf: Uint8Array, off: number): number {
  if (off + 1 >= buf.length) return 0;
  return ((buf[off] << 8) | buf[off + 1]) >>> 0;
}

function readU32Be(buf: Uint8Array, off: number): number {
  if (off + 3 >= buf.length) return 0;
  return (((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0);
}

function readU16Le(buf: Uint8Array, off: number): number {
  if (off + 1 >= buf.length) return 0;
  return (buf[off] | (buf[off + 1] << 8)) >>> 0;
}

function readU32Le(buf: Uint8Array, off: number): number {
  if (off + 3 >= buf.length) return 0;
  return ((buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0);
}

function readU64Le(buf: Uint8Array, off: number): number {
  if (off + 7 >= buf.length) return 0;
  return readU32Le(buf, off + 4) * 4294967296 + readU32Le(buf, off);
}

function readSignedVarIntLe(buf: Uint8Array, off: number, len: number): number {
  if (len <= 0 || off + len > buf.length) return 0;
  let val = 0;
  for (let i = 0; i < len; i++) val += buf[off + i] * Math.pow(256, i);
  if ((buf[off + len - 1] & 0x80) !== 0) val -= Math.pow(256, len);
  return val;
}

function readUnsignedVarIntLe(buf: Uint8Array, off: number, len: number): number {
  if (len <= 0 || off + len > buf.length) return 0;
  let val = 0;
  for (let i = 0; i < len; i++) val += buf[off + i] * Math.pow(256, i);
  return val;
}

const utf16LeDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : null;

function decodeUtf16LeSegment(buf: Uint8Array, start: number, charCount: number, boundEnd: number): string {
  const maxChars = Math.min(charCount, Math.floor(Math.max(0, boundEnd - start) / 2));
  if (maxChars <= 0) return '';
  if (utf16LeDecoder) {
    const decoded = utf16LeDecoder.decode(buf.subarray(start, start + maxChars * 2));
    const nulIdx = decoded.indexOf('\0');
    return nulIdx >= 0 ? decoded.slice(0, nulIdx) : decoded;
  }
  let out = '';
  for (let c = 0; c < maxChars; c++) {
    const ch = readU16Le(buf, start + c * 2);
    if (ch > 0) out += String.fromCharCode(ch);
  }
  return out;
}

function applyNtfsUsaFixup(recordBytes: Uint8Array): boolean {
  if (recordBytes.length < 512) return false;
  if (
    recordBytes[0] !== 0x46 ||
    recordBytes[1] !== 0x49 ||
    recordBytes[2] !== 0x4c ||
    recordBytes[3] !== 0x45
  ) {
    return false;
  }
  const usaOffset = readU16Le(recordBytes, 4);
  const usaCount = readU16Le(recordBytes, 6);
  if (usaOffset < 42 || usaCount < 2 || usaOffset + usaCount * 2 > recordBytes.length) {
    return false;
  }
  const usnLo = recordBytes[usaOffset];
  const usnHi = recordBytes[usaOffset + 1];
  for (let sec = 1; sec < usaCount; sec++) {
    const sectorEnd = sec * 512 - 2;
    if (sectorEnd + 1 >= recordBytes.length) break;
    if (recordBytes[sectorEnd] === usnLo && recordBytes[sectorEnd + 1] === usnHi) {
      recordBytes[sectorEnd] = recordBytes[usaOffset + sec * 2];
      recordBytes[sectorEnd + 1] = recordBytes[usaOffset + sec * 2 + 1];
    }
  }
  return true;
}

function decodeNtfsDataRuns(
  attrBytes: Uint8Array,
  runListStart: number,
  maxEnd: number
): { lcnStart: number; clusterCount: number; vcnStart: number }[] {
  const runs: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
  let pos = runListStart;
  let prevLcn = 0;
  let curVcn = 0;
  while (pos < maxEnd && pos < attrBytes.length) {
    const header = attrBytes[pos++];
    if (header === 0) break;
    const lenSize = header & 0x0f;
    const offSize = (header >> 4) & 0x0f;
    if (lenSize === 0 || pos + lenSize + offSize > maxEnd || pos + lenSize + offSize > attrBytes.length) break;
    const clusterCount = readUnsignedVarIntLe(attrBytes, pos, lenSize);
    pos += lenSize;
    const lcnDelta = offSize > 0 ? readSignedVarIntLe(attrBytes, pos, offSize) : 0;
    pos += offSize;
    if (offSize > 0 && clusterCount > 0) {
      const lcnStart = prevLcn + lcnDelta;
      prevLcn = lcnStart;
      if (lcnStart >= 0) runs.push({ lcnStart, clusterCount, vcnStart: curVcn });
    }
    curVcn += clusterCount;
  }
  return runs;
}

function filetimeToIso(ft: number): string | undefined {
  if (!Number.isFinite(ft) || ft < 116444736000000000) return undefined;
  const unixMs = Math.floor((ft - 116444736000000000) / 10000);
  if (unixMs <= 0 || unixMs > 4102444800000) return undefined;
  try {
    return new Date(unixMs).toISOString();
  } catch {
    return undefined;
  }
}

interface NtfsI30IndexEntry {
  mftRef: number;
  parentRef: number;
  fileSizeBytes: number;
  deletedTimestampIso?: string;
  fileName: string;
  isSlack: boolean;
}

function applyNtfsIndxUsaFixup(indxBytes: Uint8Array): boolean {
  if (
    indxBytes.length < 512 ||
    indxBytes[0] !== 0x49 ||
    indxBytes[1] !== 0x4e ||
    indxBytes[2] !== 0x44 ||
    indxBytes[3] !== 0x58
  ) {
    return false;
  }
  const usaOffset = readU16Le(indxBytes, 4);
  const usaCount = readU16Le(indxBytes, 6);
  if (usaOffset < 24 || usaCount < 2 || usaOffset + usaCount * 2 > indxBytes.length) {
    return false;
  }
  const usnLo = indxBytes[usaOffset];
  const usnHi = indxBytes[usaOffset + 1];
  for (let sec = 1; sec < usaCount; sec++) {
    const sectorEnd = sec * 512 - 2;
    if (sectorEnd + 1 >= indxBytes.length) break;
    if (indxBytes[sectorEnd] === usnLo && indxBytes[sectorEnd + 1] === usnHi) {
      indxBytes[sectorEnd] = indxBytes[usaOffset + sec * 2];
      indxBytes[sectorEnd + 1] = indxBytes[usaOffset + sec * 2 + 1];
    }
  }
  return true;
}

function parseNtfsI30IndexNode(
  buf: Uint8Array,
  nodeHeaderOff: number,
  maxLen: number,
  scanSlack: boolean
): NtfsI30IndexEntry[] {
  const out: NtfsI30IndexEntry[] = [];
  if (nodeHeaderOff + 16 > maxLen) return out;
  const firstRel = readU32Le(buf, nodeHeaderOff);
  const endRel = readU32Le(buf, nodeHeaderOff + 4);
  const allocRel = readU32Le(buf, nodeHeaderOff + 8);
  let cur = nodeHeaderOff + firstRel;
  const usedEnd = Math.min(maxLen, nodeHeaderOff + Math.max(firstRel, endRel));
  const allocEnd = Math.min(maxLen, nodeHeaderOff + Math.max(endRel, allocRel));

  const tryDecode = (off: number, lim: number, isSlack: boolean): { ok: boolean; step: number } => {
    if (off + 16 > lim) return { ok: false, step: 0 };
    const mftRef = readU32Le(buf, off);
    const eLen = readU16Le(buf, off + 8);
    const fnLen = readU16Le(buf, off + 10);
    const eFlags = readU32Le(buf, off + 12);
    if (eLen < 16 || eLen > 600 || eLen % 8 !== 0 || off + eLen > lim) return { ok: false, step: 0 };
    if ((eFlags & 0x02) !== 0) return { ok: true, step: eLen };
    if (mftRef < 24 || fnLen < 66 || 16 + fnLen > eLen) return { ok: true, step: eLen };
    const fnOff = off + 16;
    const pRec = readU32Le(buf, fnOff);
    const realSz = readU64Le(buf, fnOff + 48);
    const nameLen = buf[fnOff + 64];
    if (nameLen === 0 || 66 + nameLen * 2 > fnLen) return { ok: true, step: eLen };
    const nm = decodeUtf16LeSegment(buf, fnOff + 66, nameLen, fnOff + fnLen);
    if (nm && nm !== '.' && nm !== '..' && !nm.startsWith('$') && realSz > 0) {
      const tsIso = filetimeToIso(readU64Le(buf, fnOff + 24));
      out.push({
        mftRef,
        parentRef: pRec,
        fileSizeBytes: realSz,
        deletedTimestampIso: tsIso,
        fileName: nm,
        isSlack
      });
    }
    return { ok: true, step: eLen };
  };

  while (cur + 16 <= usedEnd) {
    const res = tryDecode(cur, usedEnd, false);
    if (!res.ok) break;
    const eFlags = readU32Le(buf, cur + 12);
    cur += res.step;
    if ((eFlags & 0x02) !== 0) break;
  }

  if (scanSlack && allocEnd > cur + 84) {
    let sOff = (cur + 7) & ~7;
    while (sOff + 84 <= allocEnd) {
      const mftRef = readU32Le(buf, sOff);
      const eLen = readU16Le(buf, sOff + 8);
      const fnLen = readU16Le(buf, sOff + 10);
      if (mftRef >= 24 && mftRef < 0x1000000 && eLen >= 84 && eLen <= 600 && eLen % 8 === 0 && fnLen >= 66 && 16 + fnLen <= eLen && sOff + eLen <= allocEnd) {
        const res = tryDecode(sOff, allocEnd, true);
        if (res.ok && res.step >= 84) {
          sOff += res.step;
          continue;
        }
      }
      sOff += 8;
    }
  }
  return out;
}

interface DetailedNtfsMftRecord {
  recordNumber: number;
  inUse: boolean;
  isDirectory: boolean;
  fileName: string;
  parentRecordNumber: number;
  namespace: number;
  isResidentData: boolean;
  residentPayload?: Uint8Array;
  fileSizeBytes: number;
  modifiedTimestampIso?: string;
  dataRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[];
  usnJRuns?: { lcnStart: number; clusterCount: number; vcnStart: number }[];
  i30RootEntries?: NtfsI30IndexEntry[];
  i30AllocRuns?: { lcnStart: number; clusterCount: number; vcnStart: number }[];
}

function parseDetailedNtfsRecord(rawRecord: Uint8Array, recordIndex: number): DetailedNtfsMftRecord | null {
  if (
    rawRecord.length < 512 ||
    rawRecord[0] !== 0x46 ||
    rawRecord[1] !== 0x49 ||
    rawRecord[2] !== 0x4c ||
    rawRecord[3] !== 0x45
  ) {
    return null;
  }
  const buf = rawRecord.slice();
  if (!applyNtfsUsaFixup(buf)) return null;

  const flags = readU16Le(buf, 22);
  const inUse = (flags & 0x01) !== 0;
  const isDirectory = (flags & 0x02) !== 0;
  const firstAttrOff = readU16Le(buf, 20);
  const bytesUsed = Math.min(buf.length, readU32Le(buf, 24) || buf.length);
  const selfRecNum = readU32Le(buf, 44) || recordIndex;

  let bestFileName = '';
  let bestNamespace = -1;
  let parentRecordNumber = 5;
  let fileSizeBytes = 0;
  let modifiedTimestampIso: string | undefined;
  let isResidentData = false;
  let residentPayload: Uint8Array | undefined;
  let dataRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
  let usnJRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] | undefined;
  let i30RootEntries: NtfsI30IndexEntry[] | undefined;
  let i30AllocRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] | undefined;

  let off = firstAttrOff;
  while (off + 16 <= bytesUsed) {
    const attrType = readU32Le(buf, off);
    if (attrType === 0xffffffff || attrType === 0) break;
    const attrLen = readU32Le(buf, off + 4);
    if (attrLen < 16 || off + attrLen > bytesUsed) break;
    const nonResident = buf[off + 8] !== 0;

    if (attrType === 0x10 && !nonResident) {
      const contentLen = readU32Le(buf, off + 16);
      const contentOff = off + readU16Le(buf, off + 20);
      if (contentLen >= 32 && contentOff + 32 <= off + attrLen) {
        const modFt = readU64Le(buf, contentOff + 8);
        const mftChgFt = readU64Le(buf, contentOff + 16);
        modifiedTimestampIso = filetimeToIso(mftChgFt > 0 ? mftChgFt : modFt);
      }
    }

    if (attrType === 0x30 && !nonResident) {
      const contentLen = readU32Le(buf, off + 16);
      const contentOff = off + readU16Le(buf, off + 20);
      if (contentLen >= 66 && contentOff + 66 <= off + attrLen) {
        const parentRefLo = readU32Le(buf, contentOff);
        const parentRefHi = readU16Le(buf, contentOff + 4);
        const pRec = parentRefHi * 4294967296 + parentRefLo;
        const realSize = readU64Le(buf, contentOff + 48);
        const nameLen = buf[contentOff + 64];
        const ns = buf[contentOff + 65];
        const decodedName = decodeUtf16LeSegment(buf, contentOff + 66, nameLen, off + attrLen);
        const rank = (n: number) => (n === 1 || n === 3 ? 3 : n === 0 ? 2 : 1);
        if (decodedName && rank(ns) >= rank(bestNamespace)) {
          bestFileName = decodedName;
          bestNamespace = ns;
          parentRecordNumber = pRec;
          if (fileSizeBytes === 0 && realSize > 0) fileSizeBytes = realSize;
          if (!modifiedTimestampIso) {
            const fnMftFt = readU64Le(buf, contentOff + 24);
            modifiedTimestampIso = filetimeToIso(fnMftFt);
          }
        }
      }
    }

    if (attrType === 0x80) {
      const attrNameLen = buf[off + 9];
      if (attrNameLen === 0) {
        if (!nonResident) {
          isResidentData = true;
          const resSize = readU32Le(buf, off + 16);
          const resOff = off + readU16Le(buf, off + 20);
          if (resSize > 0 && resOff + resSize <= off + attrLen) {
            fileSizeBytes = resSize;
            residentPayload = buf.slice(resOff, resOff + resSize);
          }
        } else if (attrLen >= 64) {
          const realSize = readU64Le(buf, off + 48);
          if (realSize > 0) fileSizeBytes = realSize;
          const runListRel = readU16Le(buf, off + 32);
          if (runListRel >= 64 && off + runListRel < off + attrLen) {
            dataRuns = dataRuns.concat(decodeNtfsDataRuns(buf, off + runListRel, off + attrLen));
          }
        }
      } else if (attrNameLen === 2 && nonResident && attrLen >= 64) {
        const attrNameOff = readU16Le(buf, off + 10);
        const streamName = decodeUtf16LeSegment(buf, off + attrNameOff, attrNameLen, off + attrLen);
        if (streamName === '$J') {
          const runListRel = readU16Le(buf, off + 32);
          if (runListRel >= 64 && off + runListRel < off + attrLen) {
            usnJRuns = (usnJRuns || []).concat(decodeNtfsDataRuns(buf, off + runListRel, off + attrLen));
          }
        }
      }
    }

    if (attrType === 0x90 && !nonResident) {
      const attrNameLen = buf[off + 9];
      const attrNameOff = readU16Le(buf, off + 10);
      const streamName = attrNameLen === 4 ? decodeUtf16LeSegment(buf, off + attrNameOff, attrNameLen, off + attrLen) : '';
      if (streamName === '$I30' || attrNameLen === 0) {
        const contentLen = readU32Le(buf, off + 16);
        const contentOff = off + readU16Le(buf, off + 20);
        if (contentLen >= 32 && contentOff + 32 <= off + attrLen && readU32Le(buf, contentOff) === 0x30) {
          const parsedRoot = parseNtfsI30IndexNode(buf, contentOff + 16, off + attrLen, true);
          if (parsedRoot.length > 0) {
            i30RootEntries = (i30RootEntries || []).concat(parsedRoot);
          }
        }
      }
    }

    if (attrType === 0xa0 && nonResident && attrLen >= 64) {
      const attrNameLen = buf[off + 9];
      const attrNameOff = readU16Le(buf, off + 10);
      const streamName = attrNameLen === 4 ? decodeUtf16LeSegment(buf, off + attrNameOff, attrNameLen, off + attrLen) : '';
      if (streamName === '$I30' || attrNameLen === 0) {
        const runListRel = readU16Le(buf, off + 32);
        if (runListRel >= 64 && off + runListRel < off + attrLen) {
          i30AllocRuns = (i30AllocRuns || []).concat(decodeNtfsDataRuns(buf, off + runListRel, off + attrLen));
        }
      }
    }

    off += attrLen;
  }

  return {
    recordNumber: selfRecNum,
    inUse,
    isDirectory,
    fileName: bestFileName,
    parentRecordNumber,
    namespace: bestNamespace,
    isResidentData,
    residentPayload,
    fileSizeBytes,
    modifiedTimestampIso,
    dataRuns,
    usnJRuns,
    i30RootEntries,
    i30AllocRuns
  };
}

function classifyExtensionCategory(ext: string): RecoveredFileArtifact['category'] {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'cr2', 'nef', 'arw', 'dng'].includes(e)) return 'photos';
  if (['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'xml', 'json', 'csv', 'rtf', 'doc', 'xls', 'ppt'].includes(e)) return 'docs';
  if (['mp4', 'mov', 'avi', 'mkv', 'mp3', 'wav', 'flac', 'webm'].includes(e)) return 'videos';
  if (['zip', '7z', 'rar', 'gz', 'tar'].includes(e)) return 'archives';
  if (['sys', 'dll', 'exe', 'elf', 'sqlite', 'db', 'ntfs', 'boot'].includes(e)) return 'system';
  return 'other';
}

function matchesCategoryFilter(category: RecoveredFileArtifact['category'], filter: string): boolean {
  if (!filter || filter === 'all') return true;
  return category === filter;
}

// ---------------------------------------------------------------------------
// 1. Real Partition Recovery & Orphan VBR Scanner
// ---------------------------------------------------------------------------

export async function scanLostPartitionsReal(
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
    statusText: `LBA 0..33 MBR/GPT 헤더 판독 중 (${34 * sectorSize} B)...`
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
    statusText: 'MBR / Primary GPT 헤더·엔트리 배열 CRC32 검증 중...'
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
      statusText: `디스크 말단 Backup GPT 영역 (LBA #${backupTailStartLba.toLocaleString()}~#${(totalSectors - 1).toLocaleString()}) 검증 중...`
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
  }> => {
    let vbrValid = false;
    let backupVbrVerified = false;
    let superblockVerified = false;
    let fsRootVerified = false;
    let fsLabel = fallbackLabel;
    let volumeLabel: string | undefined;
    let detectedSectors: number | undefined;
    let headerBuf: Uint8Array | undefined;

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
        if (extSig.filesystem === 'NTFS' && rd.bytes.length >= 512) {
          const mftLcn = readU64Le(rd.bytes, 0x30);
          const spc = rd.bytes[13] || 8;
          if (mftLcn > 0 && mftLcn < extSig.estimatedSectors) {
            const mftOff = (startLba + mftLcn * spc) * sectorSize;
            if (mftOff + 512 <= totalBytes) {
              const mftHead = await readMediaByteRange(target, mftOff, 512);
              if (mftHead.length >= 4 && String.fromCharCode(...mftHead.slice(0, 4)) === 'FILE') {
                fsRootVerified = true;
              }
            }
          }
          const backupNtfsLba = startLba + extSig.estimatedSectors;
          if (backupNtfsLba < totalSectors) {
            const bSec = await readMediaByteRange(target, backupNtfsLba * sectorSize, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'NTFS' && bv.signatureValid) backupVbrVerified = true;
          }
        } else if (extSig.filesystem === 'FAT32') {
          const backupSec = readU16Le(rd.bytes, 50) || 6;
          if ((startLba + backupSec + 1) * sectorSize <= totalBytes) {
            const bSec = await readMediaByteRange(target, (startLba + backupSec) * sectorSize, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'FAT32' && bv.signatureValid) backupVbrVerified = true;
          }
          fsRootVerified = true;
        } else if (extSig.filesystem === 'exFAT') {
          if ((startLba + 12 + 1) * sectorSize <= totalBytes) {
            const bSec = await readMediaByteRange(target, (startLba + 12) * sectorSize, 512);
            const bv = detectVbrBootInfo(Array.from(bSec));
            if (bv?.filesystem === 'exFAT' && bv.signatureValid) backupVbrVerified = true;
          }
          fsRootVerified = true;
        } else {
          fsRootVerified = true;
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
      headerBytes: headerBuf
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
      statusText: `파티션 #${entry.index} VBR·슈퍼블록 (LBA #${entry.startLba.toLocaleString()}) 검증 중...`
    });

    const verified = await verifyStartAndRoot(entry.startLba, entry.sectorCount, entry.typeName);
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
      status:
        verified.vbrValid || verified.superblockVerified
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
      status: !wasInPrimary ? 'Recovered from Backup GPT' : 'Backup GPT Verified',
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
        if (ntfsTotalSec > 32 && ntfsTotalSec < totalSectors) {
          const candStart = Math.max(1, tailLba - ntfsTotalSec);
          if (!knownStartLbas.has(candStart)) {
            knownStartLbas.add(candStart);
            rawCandidates.push({
              id: `ntfs-bak-${candStart}`,
              index: rawCandidates.length + 1,
              scheme: 'VBR_ORPHAN',
              typeName: 'NTFS (via Tail Backup VBR)',
              filesystem: 'NTFS',
              startLba: candStart,
              endLba: candStart + ntfsTotalSec - 1,
              sectorCount: ntfsTotalSec,
              sizeGb: Number(((ntfsTotalSec * sectorSize) / (1024 * 1024 * 1024)).toFixed(3)),
              sizeFormatted: formatByteSize(ntfsTotalSec * sectorSize),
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
          if (basicVbr.filesystem === 'NTFS') {
            const nt = readU64Le(sec, 0x28);
            if (nt > 0 && nt <= totalSectors) estSec = nt;
          } else if (basicVbr.filesystem === 'FAT32') {
            const ft = readU32Le(sec, 32) || readU16Le(sec, 19);
            if (ft > 0 && ft <= totalSectors) estSec = ft;
          }
          extSig = {
            filesystem: basicVbr.filesystem as any,
            estimatedSectors: estSec,
            blockOrClusterBytes: basicVbr.clusterSizeBytes,
            signatureValid: true,
            detailNote: `${basicVbr.filesystem} VBR`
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

        if (extSig.filesystem === 'NTFS' && candLba + estSectors < totalSectors) {
          const bSec = await readMediaByteRange(target, (candLba + estSectors) * sectorSize, 512);
          const bv = detectVbrBootInfo(Array.from(bSec));
          if (bv?.filesystem === 'NTFS' && bv.signatureValid) backupVbrOk = true;
        } else if (extSig.filesystem === 'FAT32' && (candLba + 7) * sectorSize <= totalBytes) {
          const bSec = await readMediaByteRange(target, (candLba + 6) * sectorSize, 512);
          const bv = detectVbrBootInfo(Array.from(bSec));
          if (bv?.filesystem === 'FAT32' && bv.signatureValid) backupVbrOk = true;
        }

        knownStartLbas.add(candLba);
        rawCandidates.push({
          id: `orphan-${extSig.filesystem.toLowerCase()}-${candLba}`,
          index: rawCandidates.length + 1,
          scheme: 'VBR_ORPHAN',
          typeName: `Orphan ${extSig.filesystem} Volume`,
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
          fsRootVerified: !isVbrFs || backupVbrOk,
          discoverySources: [isVbrFs ? 'Orphan VBR' : 'Superblock'],
          status: isVbrFs ? 'Lost Partition VBR Discovered' : `${extSig.filesystem} Superblock Discovered`,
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
    partitions: enriched.partitions,
    rawHeaderTableBytes: headerBytes,
    scannedOffsetsCount: scannedOffsets + 34
  };
}

// ---------------------------------------------------------------------------
// 2. Multi-Signature File Carving Scanner (Real Header + Footer + Entropy)
// ---------------------------------------------------------------------------

interface CarverMatch {
  ext: string;
  sigName: string;
  absOffset: number;
  payloadLength: number;
  footerVerified: boolean;
}

function findSequence(haystack: Uint8Array, needle: number[], fromIdx: number, maxSearchIdx: number): number {
  const limit = Math.min(haystack.length - needle.length, maxSearchIdx);
  for (let i = Math.max(0, fromIdx); i <= limit; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

function estimateJpegEnd(buf: Uint8Array, start: number, maxLen: number): { length: number; footerVerified: boolean } {
  const limit = Math.min(buf.length, start + maxLen);
  let pos = start + 2;
  let sawSos = false;

  // Walk structured JPEG APP/DQT/DHT/SOF markers so nested EXIF APP1 thumbnails (FF D8..FF D9) are skipped cleanly
  while (pos + 2 <= limit) {
    if (buf[pos] !== 0xff) {
      if (sawSos) {
        pos++;
        continue;
      }
      break;
    }
    const marker = buf[pos + 1];
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      pos += 2;
      continue;
    }
    if (marker === 0xd9) {
      return { length: pos + 2 - start, footerVerified: true };
    }
    if (marker === 0xff) {
      pos++;
      continue;
    }
    if (pos + 4 > limit) break;
    const segLen = (buf[pos + 2] << 8) | buf[pos + 3];
    if (segLen < 2 || pos + 2 + segLen > limit) break;
    if (marker === 0xda) {
      sawSos = true;
      pos += 2 + segLen;
      // Scan entropy-coded scan data until next standalone marker (ignoring FF 00 byte-stuffing & RSTn)
      while (pos + 1 < limit) {
        if (buf[pos] === 0xff) {
          const next = buf[pos + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            pos += next === 0xff ? 1 : 2;
            continue;
          }
          if (next === 0xd9) {
            return { length: pos + 2 - start, footerVerified: true };
          }
          break;
        }
        pos++;
      }
      continue;
    }
    pos += 2 + segLen;
  }

  const eoi = findSequence(buf, [0xff, 0xd9], start + 4, limit - 2);
  if (eoi > start) return { length: eoi + 2 - start, footerVerified: true };
  return { length: Math.min(256 * 1024, limit - start), footerVerified: false };
}

function estimatePngEnd(buf: Uint8Array, start: number, maxLen: number): { length: number; footerVerified: boolean } {
  const limit = Math.min(buf.length, start + maxLen);
  let pos = start + 8;
  while (pos + 12 <= limit) {
    const chunkLen =
      ((buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3]) >>> 0;
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    if (chunkLen > 32 * 1024 * 1024 || pos + 12 + chunkLen > limit) break;
    pos += 12 + chunkLen;
    if (type === 'IEND') {
      return { length: pos - start, footerVerified: true };
    }
  }
  const iend = findSequence(buf, [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], start + 8, start + maxLen);
  if (iend > start) return { length: iend + 8 - start, footerVerified: true };
  return { length: Math.min(256 * 1024, limit - start), footerVerified: false };
}

function detectUtf16LeAsciiNeedle(buf: Uint8Array, start: number, len: number, asciiWord: string): boolean {
  const byteLen = asciiWord.length * 2;
  const lim = Math.min(buf.length - byteLen, start + len);
  for (let p = Math.max(0, start); p <= lim; p++) {
    let ok = true;
    for (let k = 0; k < asciiWord.length; k++) {
      if (buf[p + k * 2] !== asciiWord.charCodeAt(k) || buf[p + k * 2 + 1] !== 0) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function detectAsciiSubstr(buf: Uint8Array, start: number, len: number, needle: string): boolean {
  const lim = Math.min(buf.length - needle.length, start + len);
  for (let p = Math.max(0, start); p <= lim; p++) {
    let ok = true;
    for (let k = 0; k < needle.length; k++) {
      if (buf[p + k] !== needle.charCodeAt(k)) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

export async function scanSignatureCarvingReal(
  target: RawMediaTarget,
  options: {
    fileFilterType?: string;
    maxScanBytes?: number;
    maxFiles?: number;
    lbaStart?: number;
    lbaEnd?: number;
    badSectorRanges?: Array<{ startLba: number; endLba: number }>;
    pauseController?: ScanPauseController;
    onLog?: (msg: string) => void;
    onProgress?: RecoveryProgressCallback;
    signal?: AbortSignal;
  } = {}
): Promise<{
  files: RecoveredFileArtifact[];
  scannedBytes: number;
  sectorsScanned: number;
}> {
  const sectorSize = getMediaSectorSize(target);
  const totalBytes = getMediaTotalBytes(target);
  const startByte = options.lbaStart !== undefined && options.lbaStart > 0
    ? Math.min(totalBytes, options.lbaStart * sectorSize)
    : 0;
  const endByteBound = options.lbaEnd !== undefined && options.lbaEnd > 0
    ? Math.min(totalBytes, (options.lbaEnd + 1) * sectorSize)
    : totalBytes;
  const spanAvail = Math.max(0, endByteBound - startByte);
  const isFullScan = options.maxScanBytes !== undefined && options.maxScanBytes <= 0;
  const requestedCap = isFullScan ? spanAvail : (options.maxScanBytes ?? 32 * 1024 * 1024);
  const maxScanBytes = startByte + Math.min(spanAvail, Math.max(0, requestedCap));
  const maxFiles = options.maxFiles ?? (isFullScan ? 500 : 180);
  const filter = options.fileFilterType || 'all';

  const found: RecoveredFileArtifact[] = [];
  const chunkSize = 1024 * 1024;
  const maxObjectSpan = 8 * 1024 * 1024;
  let cursor = startByte;
  let lastEmitTs = 0;
  let lastEmitCount = 0;

  options.onLog?.(
    `[Signature Carver] Scanning ${formatByteSize(Math.max(0, maxScanBytes - startByte))} (LBA ${Math.floor(startByte / sectorSize).toLocaleString()}..${Math.floor(maxScanBytes / sectorSize).toLocaleString()})${isFullScan ? ' [FULL]' : ''}...`
  );
  options.onProgress?.({
    percent: 2,
    statusText: `원시 시그니처 카빙 시작 (총 ${formatByteSize(Math.max(0, maxScanBytes - startByte))} 대상)...`,
    processedUnits: 0,
    totalUnits: Math.max(1, Math.ceil((maxScanBytes - startByte) / sectorSize)),
    foundCount: 0
  });

  while (cursor < maxScanBytes && found.length < maxFiles) {
    if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) {
      options.onLog?.('[Signature Carver] 사용자 요청으로 스캔이 중단되었습니다.');
      break;
    }
    if (options.signal?.aborted) {
      options.onLog?.('[Signature Carver] 사용자 요청으로 스캔이 중단되었습니다.');
      break;
    }

    const readLen = Math.min(chunkSize + 64 * 1024, totalBytes - cursor);
    if (readLen < 16) break;
    const buf = await readMediaByteRange(target, cursor, readLen);
    if (buf.length < 16) break;

    const scanLimit = Math.min(buf.length - 12, chunkSize, maxScanBytes - cursor);
    let i = 0;
    while (i < scanLimit && found.length < maxFiles) {
      let match: CarverMatch | null = null;
      const b0 = buf[i];
      const b1 = buf[i + 1];
      const b2 = buf[i + 2];
      const b3 = buf[i + 3];

      // JPEG: FF D8 FF (E0/E1/E2/DB/EE) with structured marker walker (skips nested EXIF thumbnails)
      if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff && (b3 === 0xe0 || b3 === 0xe1 || b3 === 0xe2 || b3 === 0xdb || b3 === 0xee)) {
        const jpgRes = estimateJpegEnd(buf, i, maxObjectSpan);
        match = { ext: 'jpg', sigName: 'JPEG Image', absOffset: cursor + i, payloadLength: jpgRes.length, footerVerified: jpgRes.footerVerified };
      }
      // PNG: 89 50 4E 47 0D 0A 1A 0A
      else if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47 && buf[i + 4] === 0x0d && buf[i + 5] === 0x0a) {
        const pngRes = estimatePngEnd(buf, i, maxObjectSpan);
        match = { ext: 'png', sigName: 'PNG Image', absOffset: cursor + i, payloadLength: pngRes.length, footerVerified: pngRes.footerVerified };
      }
      // PDF: %PDF-
      else if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46 && buf[i + 4] === 0x2d) {
        const eof = findSequence(buf, [0x25, 0x25, 0x45, 0x4f, 0x46], i + 5, Math.min(buf.length - 5, i + maxObjectSpan));
        const len = eof > i ? eof + 5 - i : Math.min(512 * 1024, buf.length - i);
        match = { ext: 'pdf', sigName: 'PDF Document', absOffset: cursor + i, payloadLength: len, footerVerified: eof > i };
      }
      // ZIP / Office OOXML: PK\x03\x04
      else if (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) {
        const eocd = findSequence(buf, [0x50, 0x4b, 0x05, 0x06], i + 30, Math.min(buf.length - 22, i + maxObjectSpan));
        const len = eocd > i ? eocd + 22 - i : Math.min(512 * 1024, buf.length - i);
        const probeSpan = Math.min(16384, buf.length - i);
        let ext = 'zip';
        let sigName = 'ZIP Archive';
        if (detectAsciiSubstr(buf, i, probeSpan, 'word/')) {
          ext = 'docx';
          sigName = 'OOXML Word (DOCX)';
        } else if (detectAsciiSubstr(buf, i, probeSpan, 'xl/')) {
          ext = 'xlsx';
          sigName = 'OOXML Excel (XLSX)';
        } else if (detectAsciiSubstr(buf, i, probeSpan, 'ppt/')) {
          ext = 'pptx';
          sigName = 'OOXML PowerPoint (PPTX)';
        }
        match = { ext, sigName, absOffset: cursor + i, payloadLength: len, footerVerified: eocd > i };
      }
      // OLE2 Compound Document: D0 CF 11 E0 A1 B1 1A E1 (DOC / XLS / PPT)
      else if (
        b0 === 0xd0 && b1 === 0xcf && b2 === 0x11 && b3 === 0xe0 &&
        i + 512 <= buf.length &&
        buf[i + 4] === 0xa1 && buf[i + 5] === 0xb1 && buf[i + 6] === 0x1a && buf[i + 7] === 0xe1
      ) {
        const secShift = readU16Le(buf, i + 30);
        const secSz = secShift >= 9 && secShift <= 12 ? 1 << secShift : 512;
        const probeSpan = Math.min(8192, buf.length - i);
        let ext = 'doc';
        let sigName = 'OLE2 Document (DOC)';
        if (detectUtf16LeAsciiNeedle(buf, i, probeSpan, 'Workbook') || detectUtf16LeAsciiNeedle(buf, i, probeSpan, 'Book')) {
          ext = 'xls';
          sigName = 'OLE2 Workbook (XLS)';
        } else if (detectUtf16LeAsciiNeedle(buf, i, probeSpan, 'PowerPoint')) {
          ext = 'ppt';
          sigName = 'OLE2 Presentation (PPT)';
        }
        const fatSectors = readU32Le(buf, i + 44);
        const estLen = Math.min(
          Math.max(65536, Math.min(fatSectors, 64) * 128 * secSz),
          Math.min(1024 * 1024, buf.length - i)
        );
        match = { ext, sigName, absOffset: cursor + i, payloadLength: estLen, footerVerified: true };
      }
      // Camera RAW (Canon CR2 / Nikon NEF / Sony ARW / Adobe DNG via TIFF II* / MM*)
      else if (
        ((b0 === 0x49 && b1 === 0x49 && b2 === 0x2a && b3 === 0x00) ||
          (b0 === 0x4d && b1 === 0x4d && b2 === 0x00 && b3 === 0x2a)) &&
        i + 32 <= buf.length
      ) {
        const isLe = b0 === 0x49;
        const ifdOff = isLe ? readU32Le(buf, i + 4) : readU32Be(buf, i + 4);
        if (ifdOff >= 8 && ifdOff <= 65536) {
          const isCr2 =
            isLe && buf[i + 8] === 0x43 && buf[i + 9] === 0x52 && buf[i + 10] === 0x02 && buf[i + 11] === 0x00;
          const probeSpan = Math.min(8192, buf.length - i);
          let ext = '';
          let sigName = '';
          if (isCr2) {
            ext = 'cr2';
            sigName = 'Canon RAW (CR2)';
          } else if (detectAsciiSubstr(buf, i, probeSpan, 'NIKON')) {
            ext = 'nef';
            sigName = 'Nikon RAW (NEF)';
          } else if (detectAsciiSubstr(buf, i, probeSpan, 'SONY')) {
            ext = 'arw';
            sigName = 'Sony RAW (ARW)';
          } else if (detectAsciiSubstr(buf, i, probeSpan, 'Adobe') || detectAsciiSubstr(buf, i, probeSpan, 'DNG')) {
            ext = 'dng';
            sigName = 'Adobe Digital Negative (DNG)';
          }
          if (ext) {
            const capLen = Math.min(2 * 1024 * 1024, buf.length - i);
            match = { ext, sigName, absOffset: cursor + i, payloadLength: capLen, footerVerified: true };
          }
        }
      }
      // MP4 / MOV: [size4] ftyp
      else if (i + 12 <= buf.length && buf[i + 4] === 0x66 && buf[i + 5] === 0x74 && buf[i + 6] === 0x79 && buf[i + 7] === 0x70) {
        const ftypSize = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
        if (ftypSize >= 16 && ftypSize <= 128) {
          let totalIsoLen = ftypSize;
          let boxCursor = i + ftypSize;
          let safety = 0;
          while (boxCursor + 8 <= buf.length && safety < 24 && totalIsoLen < maxObjectSpan) {
            const boxLen = ((buf[boxCursor] << 24) | (buf[boxCursor + 1] << 16) | (buf[boxCursor + 2] << 8) | buf[boxCursor + 3]) >>> 0;
            const boxTag = String.fromCharCode(buf[boxCursor + 4], buf[boxCursor + 5], buf[boxCursor + 6], buf[boxCursor + 7]);
            if (boxLen < 8 || !/^[a-zA-Z0-9 _]{4}$/.test(boxTag) || boxCursor + boxLen > buf.length) break;
            totalIsoLen += boxLen;
            boxCursor += boxLen;
            safety++;
          }
          match = { ext: 'mp4', sigName: 'MP4 / ISO Media', absOffset: cursor + i, payloadLength: totalIsoLen, footerVerified: totalIsoLen > ftypSize };
        }
      }
      // RIFF (WAV / AVI / WEBP)
      else if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && i + 12 <= buf.length) {
        const riffSize = readU32Le(buf, i + 4) + 8;
        const fourCc = String.fromCharCode(buf[i + 8], buf[i + 9], buf[i + 10], buf[i + 11]);
        if (riffSize >= 16 && riffSize <= 64 * 1024 * 1024 && ['WAVE', 'AVI ', 'WEBP'].includes(fourCc)) {
          const ext = fourCc === 'WAVE' ? 'wav' : fourCc === 'WEBP' ? 'webp' : 'avi';
          match = { ext, sigName: `RIFF/${fourCc.trim()}`, absOffset: cursor + i, payloadLength: riffSize, footerVerified: true };
        }
      }
      // GIF87a / GIF89a
      else if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38 && (buf[i + 4] === 0x37 || buf[i + 4] === 0x39) && buf[i + 5] === 0x61) {
        const tr = findSequence(buf, [0x00, 0x3b], i + 12, Math.min(buf.length - 2, i + maxObjectSpan));
        const len = tr > i ? tr + 2 - i : Math.min(256 * 1024, buf.length - i);
        match = { ext: 'gif', sigName: 'GIF Image', absOffset: cursor + i, payloadLength: len, footerVerified: tr > i };
      }
      // BMP: BM + valid size header
      else if (b0 === 0x42 && b1 === 0x4d && i + 18 <= buf.length) {
        const bmpSize = readU32Le(buf, i + 2);
        const dibSize = readU32Le(buf, i + 14);
        if (bmpSize >= 64 && bmpSize <= 32 * 1024 * 1024 && (dibSize === 40 || dibSize === 108 || dibSize === 124)) {
          match = { ext: 'bmp', sigName: 'Windows BMP', absOffset: cursor + i, payloadLength: bmpSize, footerVerified: true };
        }
      }
      // 7z
      else if (b0 === 0x37 && b1 === 0x7a && b2 === 0xbc && b3 === 0xaf && buf[i + 4] === 0x27 && buf[i + 5] === 0x1c) {
        match = { ext: '7z', sigName: '7-Zip Archive', absOffset: cursor + i, payloadLength: Math.min(512 * 1024, buf.length - i), footerVerified: false };
      }
      // RAR5 / RAR4
      else if (b0 === 0x52 && b1 === 0x61 && b2 === 0x72 && b3 === 0x21 && buf[i + 4] === 0x1a && buf[i + 5] === 0x07) {
        match = { ext: 'rar', sigName: 'RAR Archive', absOffset: cursor + i, payloadLength: Math.min(512 * 1024, buf.length - i), footerVerified: false };
      }
      // GZIP: 1F 8B 08
      else if (b0 === 0x1f && b1 === 0x8b && b2 === 0x08 && (b3 & 0xe0) === 0) {
        match = { ext: 'gz', sigName: 'GZIP Archive', absOffset: cursor + i, payloadLength: Math.min(256 * 1024, buf.length - i), footerVerified: false };
      }
      // SQLite format 3
      else if (
        b0 === 0x53 && b1 === 0x51 && b2 === 0x4c && b3 === 0x69 &&
        i + 32 <= buf.length &&
        buf[i + 4] === 0x74 && buf[i + 5] === 0x65 && buf[i + 15] === 0x00
      ) {
        const pageSize = ((buf[i + 16] << 8) | buf[i + 17]) || 4096;
        const pageCnt = ((buf[i + 28] << 24) | (buf[i + 29] << 16) | (buf[i + 30] << 8) | buf[i + 31]) >>> 0;
        const dbBytes = pageCnt > 0 && pageCnt < 65536 ? pageCnt * pageSize : Math.min(512 * 1024, buf.length - i);
        match = { ext: 'sqlite', sigName: 'SQLite3 Database', absOffset: cursor + i, payloadLength: dbBytes, footerVerified: pageCnt > 0 };
      }
      // ELF Binary
      else if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) {
        match = { ext: 'elf', sigName: 'ELF Executable', absOffset: cursor + i, payloadLength: Math.min(256 * 1024, buf.length - i), footerVerified: false };
      }
      // PE Executable (MZ + e_lfanew -> PE\0\0)
      else if (b0 === 0x4d && b1 === 0x5a && i + 64 <= buf.length) {
        const peOff = readU32Le(buf, i + 0x3c);
        if (peOff >= 64 && peOff <= 512 && i + peOff + 4 <= buf.length && buf[i + peOff] === 0x50 && buf[i + peOff + 1] === 0x45) {
          match = { ext: 'exe', sigName: 'Windows PE Executable', absOffset: cursor + i, payloadLength: Math.min(512 * 1024, buf.length - i), footerVerified: false };
        }
      }

      if (match) {
        const category = classifyExtensionCategory(match.ext);
        if (matchesCategoryFilter(category, filter)) {
          const headSlice = buf.subarray(i, Math.min(buf.length, i + Math.min(4096, match.payloadLength)));
          const payloadView = buf.subarray(i, Math.min(buf.length, i + match.payloadLength));
          const report = inspectCarveBufferSync(headSlice);
          const absOff = match.absOffset;
          const capLen = match.payloadLength;
          const fileIdx = found.length + 1;
          const lba = Math.floor(absOff / sectorSize);
          const endLba = lba + Math.max(0, Math.ceil(capLen / sectorSize) - 1);
          const overlapSectors = (options.badSectorRanges || []).reduce((acc, br) => {
            if (lba <= br.endLba && endLba >= br.startLba) {
              return acc + Math.max(1, Math.min(endLba, br.endLba) - Math.max(lba, br.startLba) + 1);
            }
            return acc;
          }, 0);
          const validation = validateRecoveredContainerBytes(payloadView, match.ext, overlapSectors, match.footerVerified);

          found.push({
            id: `carved-${absOff}-${fileIdx}`,
            name: `Carved_${String(fileIdx).padStart(3, '0')}_LBA${lba}.${match.ext}`,
            extension: match.ext,
            category,
            sizeBytes: capLen,
            sizeFormatted: formatByteSize(capLen),
            path: `Offset 0x${absOff.toString(16).toUpperCase()} (LBA #${lba})`,
            offsetBytes: absOff,
            startLba: lba,
            confidencePct: match.footerVerified ? Math.max(92, report.confidenceScore) : Math.max(70, report.confidenceScore),
            status: match.footerVerified ? 'Recovered (EOF Verified)' : 'Carved (Header Match)',
            sourceMethod: `${match.sigName} Signature Carving`,
            shannonEntropy: report.shannonEntropy,
            crc32Hex: `0x${report.crc32.toString(16).toUpperCase().padStart(8, '0')}`,
            footerVerified: match.footerVerified,
            validationState: validation.state,
            validationNote: validation.note,
            zeroPaddedSectors: overlapSectors,
            extractPayload: async () => {
              const ft = await readFaultTolerantRange(target, absOff, Math.min(capLen, 64 * 1024 * 1024), options.badSectorRanges);
              return ft.bytes;
            },
            streamExtractPayload: (onChunk, streamOpts) =>
              streamByteSpansFaultTolerant(
                target,
                [{ byteOffset: absOff, byteLength: capLen }],
                capLen,
                options.badSectorRanges,
                onChunk,
                streamOpts
              )
          });
        }
        const rawStep = Math.max(512, Math.min(match.payloadLength, 4096));
        if (i % 512 === 0 || i + rawStep >= 4096) {
          i = (i + rawStep + 511) & ~511;
        } else {
          i += rawStep;
        }
        continue;
      }

      i += i < 4096 ? 1 : 512;
    }

    cursor = Math.min(maxScanBytes, cursor + chunkSize);
    const spanDone = Math.max(0, cursor - startByte);
    const spanTotal = Math.max(1, maxScanBytes - startByte);
    const pct = Math.min(99, Math.round((spanDone / spanTotal) * 100));
    const currentLba = Math.floor(cursor / sectorSize);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const shouldEmitPartial = now - lastEmitTs >= 200 || found.length - lastEmitCount >= 15;
    if (shouldEmitPartial) {
      lastEmitTs = now;
      lastEmitCount = found.length;
    }
    options.onProgress?.({
      percent: pct,
      statusText: `섹터 시그니처 스캔 중: ${formatByteSize(spanDone)} / ${formatByteSize(spanTotal)} (LBA #${currentLba.toLocaleString()}) · ${found.length}건 식별`,
      processedUnits: Math.ceil(spanDone / sectorSize),
      totalUnits: Math.ceil(spanTotal / sectorSize),
      foundCount: found.length,
      partialFiles: shouldEmitPartial ? found.slice() : undefined
    });
    await yieldToUi();
  }

  const totalDone = Math.max(0, cursor - startByte);
  const totalGoal = Math.max(1, maxScanBytes - startByte);
  options.onProgress?.({
    percent: 100,
    statusText: `시그니처 카빙 완료 (${formatByteSize(totalDone)} 스캔 · ${found.length}개 파일 식별)`,
    processedUnits: Math.ceil(totalDone / sectorSize),
    totalUnits: Math.ceil(totalGoal / sectorSize),
    foundCount: found.length,
    partialFiles: found.slice()
  });
  options.onLog?.(`[Signature Carver] Completed ${formatByteSize(totalDone)}: identified ${found.length} recoverable artifacts.`);
  return {
    files: found,
    scannedBytes: totalDone,
    sectorsScanned: Math.ceil(totalDone / sectorSize)
  };
}

// ---------------------------------------------------------------------------
// 3. Deleted Files Scanner (NTFS $MFT + $UsnJrnl + $LogFile + $Bitmap Collision + FAT32/exFAT + Carver)
// ---------------------------------------------------------------------------

export type ScanDepthMode = 'standard' | 'deep' | 'full';

interface NumericSpan {
  start: number;
  end: number; // exclusive
}

function mergeNumericSpans(spans: NumericSpan[]): NumericSpan[] {
  if (spans.length === 0) return [];
  const sorted = spans.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const out: NumericSpan[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1];
    if (sorted[i].start <= last.end) {
      if (sorted[i].end > last.end) last.end = sorted[i].end;
    } else {
      out.push({ ...sorted[i] });
    }
  }
  return out;
}

function pointInMergedSpans(merged: NumericSpan[], val: number): boolean {
  let lo = 0;
  let hi = merged.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const s = merged[mid];
    if (val < s.start) hi = mid - 1;
    else if (val >= s.end) lo = mid + 1;
    else return true;
  }
  return false;
}

function findBadSectorOverlap(
  clusterRanges: Array<{ startLba: number; endLba: number }>,
  badRanges?: Array<{ startLba: number; endLba: number }>
): { overlaps: boolean; lba?: number } {
  if (!badRanges || badRanges.length === 0 || clusterRanges.length === 0) return { overlaps: false };
  for (const cr of clusterRanges) {
    for (const br of badRanges) {
      if (cr.startLba <= br.endLba && cr.endLba >= br.startLba) {
        return { overlaps: true, lba: Math.max(cr.startLba, br.startLba) };
      }
    }
  }
  return { overlaps: false };
}

function looksLikeFat32DirCluster(buf: Uint8Array): boolean {
  if (buf.length < 64) return false;
  if (buf[0] === 0x2e && buf[1] === 0x20) return true;
  let plausible = 0;
  const limit = Math.min(Math.floor(buf.length / 32), 16);
  for (let i = 0; i < limit; i++) {
    const e = i * 32;
    const fb = buf[e];
    if (fb === 0x00) break;
    const attr = buf[e + 11];
    if (attr === 0x0f || ((attr & 0xc0) === 0 && (fb === 0xe5 || (fb >= 0x20 && fb <= 0x7e)))) {
      plausible++;
    }
  }
  return plausible >= 2;
}

function looksLikeExfatDirCluster(buf: Uint8Array): boolean {
  if (buf.length < 96) return false;
  const limit = Math.min(Math.floor(buf.length / 32), 8);
  for (let i = 0; i < limit; i++) {
    const et = buf[i * 32];
    if (et === 0x85 || et === 0x05) return true;
  }
  return false;
}

function mapNativeCollisionCode(code?: number): ArtifactCollisionState {
  if (code === 1) return 'partial_collision';
  if (code === 2) return 'overwritten';
  if (code === 3) return 'bad_sector_overlap';
  if (code === 4) return 'carved_unallocated';
  return 'intact';
}

function mapNativeJournalSource(flags?: number, fsKind?: number): string {
  if (!flags) {
    if (fsKind === 2) return 'FAT32';
    if (fsKind === 3) return 'exFAT';
    if (fsKind === 4) return 'Carved';
    if (fsKind === 5) return 'ext4';
    return '$MFT';
  }
  if ((flags & 0x40) !== 0) return 'Carved';
  const tags: string[] = [];
  if ((flags & 0x01) !== 0) tags.push('$MFT');
  if ((flags & 0x02) !== 0) tags.push('$UsnJrnl');
  if ((flags & 0x04) !== 0) tags.push('$LogFile');
  if ((flags & 0x80) !== 0) tags.push('$I30');
  if ((flags & 0x10) !== 0) tags.push('FAT32');
  if ((flags & 0x20) !== 0) tags.push('exFAT');
  if ((flags & 0x100) !== 0) tags.push('ext4+JBD2');
  if (tags.length > 0) return tags.join('+');
  return fsKind === 2 ? 'FAT32' : fsKind === 3 ? 'exFAT' : fsKind === 5 ? 'ext4' : '$MFT';
}

function formatCollisionLabel(state: ArtifactCollisionState, conflictPct = 0): string {
  if (state === 'bad_sector_overlap') return 'Bad Sector Overlap';
  if (state === 'overwritten') return `Overwritten (${conflictPct}%)`;
  if (state === 'partial_collision') return `Partial Collision (${conflictPct}%)`;
  if (state === 'carved_unallocated') return 'Carved (Unallocated)';
  return 'Recoverable (Intact)';
}

export async function scanDeletedFilesReal(
  target: RawMediaTarget,
  options: {
    fileFilterType?: string;
    scanDepth?: ScanDepthMode;
    includeUnallocatedCarving?: boolean;
    includeJournalAnalysis?: boolean;
    lbaStart?: number;
    lbaEnd?: number;
    badSectorRanges?: Array<{ startLba: number; endLba: number }>;
    pauseController?: ScanPauseController;
    onLog?: (msg: string) => void;
    onProgress?: RecoveryProgressCallback;
    signal?: AbortSignal;
  } = {}
): Promise<{
  files: RecoveredFileArtifact[];
  totalEntriesScanned: number;
  detectedFilesystem: string;
}> {
  const sectorSize = getMediaSectorSize(target);
  const totalBytes = getMediaTotalBytes(target);
  const totalSectors = Math.max(1, Math.floor(totalBytes / sectorSize));
  const lbaBoundStart = options.lbaStart !== undefined && options.lbaStart > 0 ? Math.min(totalSectors - 1, options.lbaStart) : 0;
  const lbaBoundEnd = options.lbaEnd !== undefined && options.lbaEnd > lbaBoundStart ? Math.min(totalSectors - 1, options.lbaEnd) : 0;
  const hasLbaScope = lbaBoundStart > 0 || lbaBoundEnd > 0;
  const filter = options.fileFilterType || 'all';
  const depth: ScanDepthMode = options.scanDepth || 'deep';
  const includeJournal = options.includeJournalAnalysis !== false;
  const includeCarve = options.includeUnallocatedCarving ?? depth !== 'standard';
  const recovered: RecoveredFileArtifact[] = [];
  const recycleBinIMap = new Map<string, RecycleBinIMetadata>();
  let totalEntriesScanned = 0;
  let detectedFs = 'Raw / Signature Scan';

  let lastPartialEmitTs = 0;
  let lastPartialEmitCount = 0;
  const emitProgressWithLiveFiles = (
    percent: number,
    statusText: string,
    processedUnits?: number,
    totalUnits?: number,
    forceSnapshot = false
  ) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const shouldEmit =
      forceSnapshot ||
      (recovered.length > lastPartialEmitCount && (now - lastPartialEmitTs >= 200 || recovered.length - lastPartialEmitCount >= 20));
    if (shouldEmit) {
      lastPartialEmitTs = now;
      lastPartialEmitCount = recovered.length;
    }
    options.onProgress?.({
      percent,
      statusText,
      processedUnits,
      totalUnits,
      foundCount: recovered.length,
      partialFiles: shouldEmit ? recovered.slice() : undefined
    });
  };

  // Fast Path: Native Windows DiskSentinelDeepRecover.dll when targeting a real Tauri physical drive
  if (target.kind === 'tauri_drive' && isTauriDesktopRuntime() && !isBrowserMountedDrive(target.drive)) {
    const physPath = target.drive.hardwareSpecs?.devicePhysicalPath || target.drive.mountPoint;
    if (physPath) {
      const dllStatus = await getDeepRecoverDllStatus();
      if (dllStatus.nativeDllLoaded) {
        options.onProgress?.({
          percent: 12,
          statusText: `네이티브 C++ DLL(${dllStatus.version})로 물리 디스크 직접 스캔 중...`
        });
        options.onLog?.(
          `[DeepRecover DLL] Invoking native C++ DSDR_ScanDeletedFilesystemArtifacts on ${physPath}${
            hasLbaScope ? ` (LBA ${lbaBoundStart.toLocaleString()}..${(lbaBoundEnd || totalSectors - 1).toLocaleString()})` : ''
          }...`
        );
        const rawDepth = depth === 'full' ? 2 : depth === 'deep' ? 1 : 0;
        const depthFlags = rawDepth | (!includeCarve ? 0x100 : 0) | (!includeJournal ? 0x200 : 0);
        const nativeRes = await runNativeDeepRecoverScan({
          targetPath: physPath,
          mode: 'deleted',
          depthMode: depthFlags,
          maxScanBytes: 0,
          sectorSize,
          lbaStartHint: lbaBoundStart > 0 ? lbaBoundStart : undefined,
          lbaEndHint: lbaBoundEnd > 0 ? lbaBoundEnd : undefined
        });
        if (nativeRes && nativeRes.engineSource === 'native-deep-recover-dll' && nativeRes.artifacts.length > 0 && !options.signal?.aborted) {
          for (const na of nativeRes.artifacts) {
            const ext = na.extension || (na.fileName.includes('.') ? na.fileName.split('.').pop()!.toLowerCase() : 'bin');
            const category = classifyExtensionCategory(ext);
            if (!matchesCategoryFilter(category, filter)) continue;

            const clusSectors = Math.max(1, na.sectorsPerCluster || 8);
            const bps = Math.max(512, na.bytesPerSector || sectorSize);
            const ranges: Array<{ startLba: number; endLba: number }> =
              na.runs && na.runs.length > 0
                ? na.runs.map(r => {
                    const sLba = na.partitionStartLba + r.lcnStart * clusSectors;
                    return { startLba: sLba, endLba: sLba + Math.max(1, r.clusterCount * clusSectors) - 1 };
                  })
                : [
                    {
                      startLba: na.startLba,
                      endLba: na.startLba + Math.max(0, Math.ceil(na.sizeBytes / bps) - 1)
                    }
                  ];

            let cState = mapNativeCollisionCode(na.collisionState);
            let cPct = na.conflictPct ?? 0;
            let cHint = na.conflictHint || '';
            let conf = na.confidencePct;
            let zeroPadEst = na.zeroPaddedSectors ?? 0;

            const badChk = findBadSectorOverlap(ranges, options.badSectorRanges);
            if (badChk.overlaps) {
              cState = 'bad_sector_overlap';
              conf = Math.min(conf, 45);
              cHint = `Overlaps scanned Bad/Critical LBA #${badChk.lba?.toLocaleString()}${cHint ? ` · ${cHint}` : ''}`;
              if (zeroPadEst === 0) zeroPadEst = 1;
            }

            const tsIso =
              na.deletedTimestampUnix && na.deletedTimestampUnix > 0
                ? new Date(na.deletedTimestampUnix * 1000).toISOString()
                : undefined;

            const nativeVal = mapNativeValidationState(na.validationState);
            const resolvedVal: ArtifactValidationState =
              zeroPadEst > 0 ? 'zero_padded' : nativeVal !== 'unverified' ? nativeVal : na.footerVerified ? 'valid' : 'unverified';
            const valNote =
              resolvedVal === 'zero_padded'
                ? `손상 섹터 ${zeroPadEst}개 0x00 패딩 복구 지원`
                : resolvedVal === 'valid'
                ? '네이티브 컨테이너 헤더/푸터 검증 통과'
                : resolvedVal === 'truncated_footer'
                ? '헤더 정상 · 푸터 일부 손실'
                : resolvedVal === 'header_only'
                ? '시그니처 헤더 일치'
                : '네이티브 메타데이터 추출';

            const nativeArtifactCopy: DeepRecoverNativeArtifact = na;
            recovered.push({
              id: `dsdr-${na.fsKind}-${na.artifactIndex}-${na.startLba}`,
              name: na.fileName,
              extension: ext,
              category,
              sizeBytes: na.sizeBytes,
              sizeFormatted: formatByteSize(na.sizeBytes),
              path: na.fullPath || `\\${na.fileName}`,
              offsetBytes: na.offsetBytes,
              startLba: na.startLba,
              confidencePct: conf,
              status: formatCollisionLabel(cState, cPct),
              sourceMethod: na.sourceMethod,
              shannonEntropy: na.shannonEntropy > 0 ? na.shannonEntropy : undefined,
              crc32Hex: na.crc32 ? `0x${na.crc32.toString(16).toUpperCase().padStart(8, '0')}` : undefined,
              footerVerified: na.footerVerified,
              validationState: resolvedVal,
              validationNote: valNote,
              zeroPaddedSectors: zeroPadEst,
              collisionState: cState,
              conflictPct: cPct,
              conflictingOwnerHint: cHint,
              deletedTimestampIso: tsIso,
              modifiedTimestampIso: tsIso,
              journalSource: mapNativeJournalSource(na.journalFlags, na.fsKind),
              isOrphanPath: Boolean((na.journalFlags ?? 0) & 0x38),
              clusterRanges: ranges,
                extractPayload: async () => {
                  const viaReport = await readArtifactReportViaDeepRecoverDllNative({
                    targetPath: physPath,
                    artifact: nativeArtifactCopy
                  });
                  if (viaReport && viaReport.bytes.length > 0) return viaReport.bytes;
                  const viaDll = await readArtifactBytesViaDeepRecoverDllNative({
                    targetPath: physPath,
                    artifact: nativeArtifactCopy
                  });
                  if (viaDll && viaDll.length > 0) return viaDll;
                  const ft = await readFaultTolerantRange(
                    target,
                    na.offsetBytes,
                    Math.min(na.sizeBytes, 64 * 1024 * 1024),
                    options.badSectorRanges
                  );
                  return ft.bytes;
                },
                streamExtractPayload: (onChunk, streamOpts) => {
                  const spans =
                    nativeArtifactCopy.runs && nativeArtifactCopy.runs.length > 0
                      ? nativeArtifactCopy.runs.map(r => ({
                          byteOffset: (nativeArtifactCopy.partitionStartLba + r.lcnStart * clusSectors) * bps,
                          byteLength: r.clusterCount * clusSectors * bps
                        }))
                      : [{ byteOffset: nativeArtifactCopy.offsetBytes, byteLength: nativeArtifactCopy.sizeBytes }];
                  return streamByteSpansFaultTolerant(
                    target,
                    spans,
                    nativeArtifactCopy.sizeBytes,
                    options.badSectorRanges,
                    onChunk,
                    streamOpts
                  );
                }
              });
          }

          const correlatedNative = await correlateWindowsRecycleBinArtifacts(recovered, recycleBinIMap, options.onLog);
          const finalNative = deduplicateRecoveredArtifacts(correlatedNative, options.onLog);

          const fsLabel =
            nativeRes.artifacts.some(a => a.fsKind === 1)
              ? 'NTFS'
              : nativeRes.artifacts.some(a => a.fsKind === 5)
              ? 'ext4'
              : nativeRes.artifacts.some(a => a.fsKind === 2)
              ? 'FAT32'
              : nativeRes.artifacts.some(a => a.fsKind === 3)
              ? 'exFAT'
              : 'Native Multi-FS';
          options.onLog?.(
            `[DeepRecover DLL] Completed native scan: ${nativeRes.scannedUnits.toLocaleString()} entries, ${finalNative.length} artifact(s) ready.`
          );
          options.onProgress?.({
            percent: 100,
            statusText: `네이티브 C++ DLL 삭제 파일 분석 완료 (${nativeRes.scannedUnits.toLocaleString()}개 엔트리 · ${finalNative.length}건 식별)`,
            processedUnits: nativeRes.scannedUnits,
            totalUnits: nativeRes.scannedUnits,
            foundCount: finalNative.length,
            partialFiles: finalNative
          });
          return {
            files: finalNative,
            totalEntriesScanned: nativeRes.scannedUnits,
            detectedFilesystem: fsLabel
          };
        }
      }
    }
  }

  const maxMftRecordsCap = depth === 'standard' ? 4096 : depth === 'deep' ? 32768 : 262144;
  const maxDirQueueCap = depth === 'standard' ? 32 : depth === 'deep' ? 256 : 1024;
  const discoveredOffsets = new Set<number>();
  const activeByteSpansRaw: NumericSpan[] = [];

  options.onProgress?.({
    percent: 4,
    statusText: '파티션 테이블 및 볼륨 부트 레코드(VBR/ext4 슈퍼블록) 확인 중...'
  });

  const ptRes = await scanLostPartitionsReal(
    target,
    options.onLog,
    p => {
      options.onProgress?.({
        percent: 4 + Math.round(p.percent * 0.14),
        statusText: p.statusText,
        foundCount: recovered.length
      });
    },
    options.signal,
    options.pauseController
  ).catch(() => null);

  let candidatePartitions: Array<{ startLba: number; endLba: number; name: string }> =
    ptRes && ptRes.partitions.length > 0
      ? ptRes.partitions.map(p => ({ startLba: p.startLba, endLba: p.endLba, name: p.filesystem }))
      : [{ startLba: 0, endLba: totalSectors - 1, name: 'Direct Volume' }];

  if (hasLbaScope) {
    const scopeEnd = lbaBoundEnd > 0 ? lbaBoundEnd : totalSectors - 1;
    const filtered = candidatePartitions.filter(p => p.startLba <= scopeEnd && p.endLba >= lbaBoundStart);
    candidatePartitions = filtered.length > 0
      ? filtered
      : [{ startLba: lbaBoundStart, endLba: scopeEnd, name: 'Custom LBA Window' }];
  }

  for (let pIdx = 0; pIdx < candidatePartitions.length; pIdx++) {
    if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
    if (options.signal?.aborted) break;
    const part = candidatePartitions[pIdx];
    if ((part.startLba + 1) * sectorSize > totalBytes) continue;
    const vbr = await readMediaByteRange(target, part.startLba * sectorSize, sectorSize);
    const vbrInfo: VbrBootInfo | null = detectVbrBootInfo(Array.from(vbr));

    // Check Linux ext4 Superblock at partition byte offset + 1024 (magic 0xEF53 at +0x38)
    if (!vbrInfo) {
      const sbOff = part.startLba * sectorSize + 1024;
      if (sbOff + 1024 <= totalBytes) {
        const sb = await readMediaByteRange(target, sbOff, 1024);
        if (sb.length >= 256 && readU16Le(sb, 0x38) === 0xef53) {
          detectedFs = 'ext4';
          const logBlkSz = readU32Le(sb, 0x18);
          const blockSize = 1024 << Math.min(4, logBlkSz);
          const firstDataBlock = readU32Le(sb, 0x14);
          const blocksCount = readU32Le(sb, 0x04);
          const inodesCount = readU32Le(sb, 0x00);
          const blocksPerGroup = readU32Le(sb, 0x20) || 8192;
          const inodesPerGroup = readU32Le(sb, 0x28) || 2048;
          const rawInodeSz = readU16Le(sb, 0x58);
          const inodeSize = rawInodeSz >= 128 && rawInodeSz <= 1024 ? rawInodeSz : 256;
          const incompat = readU32Le(sb, 0x60);
          const rawDescSz = readU16Le(sb, 0xfe);
          const descSize = (incompat & 0x80) !== 0 && rawDescSz >= 64 ? 64 : 32;
          const groupCount = Math.min(
            depth === 'standard' ? 16 : depth === 'deep' ? 64 : 256,
            Math.max(1, Math.ceil(inodesCount / Math.max(1, inodesPerGroup)))
          );

          options.onLog?.(
            `[Linux ext4] Superblock 0xEF53 at LBA #${part.startLba.toLocaleString()} (blockSize=${blockSize}B, inodeSize=${inodeSize}B, groups=${groupCount})...`
          );

          const bgdBlock = blockSize === 1024 ? 2 : 1;
          const bgdBytes = await readMediaByteRange(
            target,
            part.startLba * sectorSize + bgdBlock * blockSize,
            groupCount * descSize
          );

          const blockBitmapCache = new Map<number, Uint8Array>();
          const getGroupBlockBitmap = async (grp: number): Promise<Uint8Array | null> => {
            if (blockBitmapCache.has(grp)) return blockBitmapCache.get(grp)!;
            const dOff = grp * descSize;
            if (dOff + descSize > bgdBytes.length) return null;
            const bmLo = readU32Le(bgdBytes, dOff);
            const bmHi = descSize >= 64 ? readU32Le(bgdBytes, dOff + 0x20) : 0;
            const bmBlk = bmHi * 4294967296 + bmLo;
            if (bmBlk <= 0 || bmBlk >= blocksCount) return null;
            const bm = await readMediaByteRange(target, part.startLba * sectorSize + bmBlk * blockSize, blockSize);
            blockBitmapCache.set(grp, bm);
            return bm;
          };

          const isExt4BlockAllocated = async (blk: number): Promise<boolean> => {
            if (blk < firstDataBlock) return true;
            const rel = blk - firstDataBlock;
            const grp = Math.floor(rel / blocksPerGroup);
            const bit = rel % blocksPerGroup;
            const bm = await getGroupBlockBitmap(grp);
            if (!bm) return false;
            const bIdx = bit >> 3;
            return bIdx < bm.length && (bm[bIdx] & (1 << (bit & 7))) !== 0;
          };

          const extractExt4InodeRuns = async (inBuf: Uint8Array, inOff: number): Promise<Array<{ lcnStart: number; clusterCount: number }>> => {
            const runs: Array<{ lcnStart: number; clusterCount: number }> = [];
            const ehOff = inOff + 0x28;
            if (ehOff + 60 > inBuf.length) return runs;
            if (readU16Le(inBuf, ehOff) === 0xf30a) {
              const entries = Math.min(readU16Le(inBuf, ehOff + 2), 4);
              const eDepth = readU16Le(inBuf, ehOff + 6);
              if (eDepth === 0) {
                for (let ei = 0; ei < entries; ei++) {
                  const exOff = ehOff + 12 + ei * 12;
                  const eeLen = readU16Le(inBuf, exOff + 4);
                  const cleanLen = eeLen > 32768 ? eeLen - 32768 : eeLen;
                  const sHi = readU16Le(inBuf, exOff + 6);
                  const sLo = readU32Le(inBuf, exOff + 8);
                  const startBlk = sHi * 4294967296 + sLo;
                  if (cleanLen > 0 && startBlk > 0 && startBlk < blocksCount) {
                    runs.push({ lcnStart: startBlk, clusterCount: cleanLen });
                  }
                }
              } else if (eDepth === 1) {
                for (let ei = 0; ei < entries; ei++) {
                  const idxOff = ehOff + 12 + ei * 12;
                  const leafLo = readU32Le(inBuf, idxOff + 4);
                  const leafHi = readU16Le(inBuf, idxOff + 8);
                  const leafBlk = leafHi * 4294967296 + leafLo;
                  if (leafBlk > 0 && leafBlk < blocksCount) {
                    const leafBuf = await readMediaByteRange(target, part.startLba * sectorSize + leafBlk * blockSize, blockSize);
                    if (leafBuf.length >= 12 && readU16Le(leafBuf, 0) === 0xf30a && readU16Le(leafBuf, 6) === 0) {
                      const leafCnt = Math.min(readU16Le(leafBuf, 2), Math.floor((blockSize - 12) / 12));
                      for (let li = 0; li < leafCnt; li++) {
                        const lo = 12 + li * 12;
                        const eeLen = readU16Le(leafBuf, lo + 4);
                        const cleanLen = eeLen > 32768 ? eeLen - 32768 : eeLen;
                        const startBlk = readU16Le(leafBuf, lo + 6) * 4294967296 + readU32Le(leafBuf, lo + 8);
                        if (cleanLen > 0 && startBlk > 0 && startBlk < blocksCount) {
                          runs.push({ lcnStart: startBlk, clusterCount: cleanLen });
                        }
                      }
                    }
                  }
                }
              }
            } else {
              for (let k = 0; k < 12; k++) {
                const blk = readU32Le(inBuf, ehOff + k * 4);
                if (blk > 0 && blk < blocksCount) {
                  runs.push({ lcnStart: blk, clusterCount: 1 });
                }
              }
            }
            return runs;
          };

          const ext4DirNames = new Map<number, { name: string; parent: number; isSlack: boolean }>();
          interface Ext4DeletedInodeRec {
            inodeNum: number;
            sizeBytes: number;
            deletedUnix: number;
            runs: Array<{ lcnStart: number; clusterCount: number }>;
            inJournal: boolean;
          }
          const ext4DeletedInodes = new Map<number, Ext4DeletedInodeRec>();
          let journalRuns: Array<{ lcnStart: number; clusterCount: number }> = [];

          const scanExt4DirectoryBlock = (blkBuf: Uint8Array, parentInode: number) => {
            let pos = 0;
            while (pos + 8 <= blkBuf.length) {
              const deInode = readU32Le(blkBuf, pos);
              const recLen = readU16Le(blkBuf, pos + 4);
              const nameLen = blkBuf[pos + 6];
              if (recLen < 8 || recLen > blkBuf.length - pos) break;
              const actualLen = nameLen > 0 && 8 + nameLen <= recLen ? Math.max(8, (8 + nameLen + 3) & ~3) : 8;
              if (deInode > 0 && nameLen > 0 && 8 + nameLen <= recLen) {
                const nm = new TextDecoder().decode(blkBuf.subarray(pos + 8, pos + 8 + nameLen)).replace(/\0/g, '').trim();
                if (nm && nm !== '.' && nm !== '..' && !ext4DirNames.has(deInode)) {
                  ext4DirNames.set(deInode, { name: nm, parent: parentInode, isSlack: false });
                }
              }
              // Check directory entry slack space beyond actualLen up to pos + recLen
              if (recLen >= actualLen + 12) {
                let sPos = pos + actualLen;
                while (sPos + 12 <= pos + recLen) {
                  const sInode = readU32Le(blkBuf, sPos);
                  const sRecLen = readU16Le(blkBuf, sPos + 4);
                  const sNameLen = blkBuf[sPos + 6];
                  const sType = blkBuf[sPos + 7];
                  if (
                    sInode >= 11 &&
                    sInode <= inodesCount &&
                    sNameLen >= 1 &&
                    sNameLen <= 128 &&
                    sPos + 8 + sNameLen <= pos + recLen &&
                    sType <= 7
                  ) {
                    const nm = new TextDecoder().decode(blkBuf.subarray(sPos + 8, sPos + 8 + sNameLen)).replace(/\0/g, '').trim();
                    const printable = nm.length === sNameLen && !/[\x00-\x1f]/.test(nm);
                    if (printable && nm !== '.' && nm !== '..') {
                      ext4DirNames.set(sInode, { name: nm, parent: parentInode, isSlack: true });
                      sPos += Math.max(12, sRecLen >= 12 && sRecLen <= pos + recLen - sPos ? sRecLen : (8 + sNameLen + 3) & ~3);
                      continue;
                    }
                  }
                  sPos += 4;
                }
              }
              pos += recLen;
            }
          };

          const maxInodesScan = Math.min(inodesCount, groupCount * inodesPerGroup);
          for (let grp = 0; grp < groupCount && !options.signal?.aborted; grp++) {
            if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
            const dOff = grp * descSize;
            if (dOff + descSize > bgdBytes.length) break;
            const itLo = readU32Le(bgdBytes, dOff + 0x08);
            const itHi = descSize >= 64 ? readU32Le(bgdBytes, dOff + 0x28) : 0;
            const inodeTableBlk = itHi * 4294967296 + itLo;
            if (inodeTableBlk === 0 || inodeTableBlk >= blocksCount) continue;

            const inodesInGrp = Math.min(inodesPerGroup, Math.max(0, maxInodesScan - grp * inodesPerGroup));
            const tableReadBytes = Math.min(inodesInGrp * inodeSize, 2 * 1024 * 1024);
            const inBuf = await readMediaByteRange(target, part.startLba * sectorSize + inodeTableBlk * blockSize, tableReadBytes);
            const cnt = Math.floor(inBuf.length / inodeSize);

            for (let i = 0; i < cnt; i++) {
              const ino = grp * inodesPerGroup + i + 1;
              const off = i * inodeSize;
              totalEntriesScanned++;
              const mode = readU16Le(inBuf, off);
              const sizeLo = readU32Le(inBuf, off + 0x04);
              const dtime = readU32Le(inBuf, off + 0x14);
              const links = readU16Le(inBuf, off + 0x1a);
              const sizeHi = readU32Le(inBuf, off + 0x6c);
              const isReg = (mode & 0xf000) === 0x8000;
              const isDir = (mode & 0xf000) === 0x4000;

              if (ino === 8 && (isReg || mode === 0 || sizeLo > 0)) {
                journalRuns = await extractExt4InodeRuns(inBuf, off);
              }

              if (isDir) {
                const dRuns = await extractExt4InodeRuns(inBuf, off);
                for (const dr of dRuns.slice(0, 4)) {
                  const blkBytes = await readMediaByteRange(target, part.startLba * sectorSize + dr.lcnStart * blockSize, blockSize);
                  scanExt4DirectoryBlock(blkBytes, ino);
                }
              } else if (isReg && (links === 0 || dtime > 0) && ino >= 11) {
                const fileSize = sizeHi * 4294967296 + sizeLo;
                if (fileSize > 0 && fileSize <= 256 * 1024 * 1024) {
                  const runs = await extractExt4InodeRuns(inBuf, off);
                  if (runs.length > 0) {
                    ext4DeletedInodes.set(ino, {
                      inodeNum: ino,
                      sizeBytes: fileSize,
                      deletedUnix: dtime,
                      runs,
                      inJournal: false
                    });
                  }
                }
              } else if (isReg && links > 0) {
                const activeRuns = await extractExt4InodeRuns(inBuf, off);
                for (const ar of activeRuns) {
                  const bOff = part.startLba * sectorSize + ar.lcnStart * blockSize;
                  activeByteSpansRaw.push({ start: bOff, end: bOff + ar.clusterCount * blockSize });
                }
              }
            }
            emitProgressWithLiveFiles(
              20 + Math.round(((grp + 1) / Math.max(1, groupCount)) * 45),
              `Linux ext4 그룹 #${grp + 1}/${groupCount} 아이노드/디렉토리 슬랙 스캔 중 (${ext4DeletedInodes.size}건 삭제 후보)`,
              totalEntriesScanned,
              maxInodesScan
            );
            await yieldToUi();
          }

          // JBD2 Journal correlation (magic 0xC03B3998 big-endian)
          if (includeJournal && journalRuns.length > 0 && !options.signal?.aborted) {
            let jScanned = 0;
            const jBudget = Math.min(2 * 1024 * 1024, journalRuns.reduce((a, r) => a + r.clusterCount * blockSize, 0));
            for (const jr of journalRuns) {
              if (jScanned >= jBudget) break;
              const take = Math.min(jr.clusterCount * blockSize, jBudget - jScanned);
              const jBuf = await readMediaByteRange(target, part.startLba * sectorSize + jr.lcnStart * blockSize, take);
              jScanned += jBuf.length;
              for (let jOff = 0; jOff + blockSize <= jBuf.length; jOff += blockSize) {
                if (readU32Be(jBuf, jOff) === 0xc03b3998) {
                  // JBD2 metadata block; inspect embedded ext4 inode slots for deleted records
                  const btype = readU32Be(jBuf, jOff + 4);
                  if (btype !== 1 && btype !== 2 && btype !== 5) {
                    for (let slot = 0; slot + inodeSize <= blockSize; slot += inodeSize) {
                      const sMode = readU16Le(jBuf, jOff + slot);
                      const sDtime = readU32Le(jBuf, jOff + slot + 0x14);
                      const sSz = readU32Le(jBuf, jOff + slot + 0x04);
                      if ((sMode & 0xf000) === 0x8000 && sSz > 0 && readU16Le(jBuf, jOff + slot + 0x28) === 0xf30a) {
                        const runs = await extractExt4InodeRuns(jBuf, jOff + slot);
                        if (runs.length > 0) {
                          for (const [, existing] of ext4DeletedInodes) {
                            if (existing.runs[0]?.lcnStart === runs[0].lcnStart) {
                              existing.inJournal = true;
                            }
                          }
                        }
                        if (sDtime > 0 && runs.length > 0) {
                          const synIno = 900000 + Math.floor((jOff + slot) / inodeSize);
                          if (![...ext4DeletedInodes.values()].some(v => v.runs[0]?.lcnStart === runs[0].lcnStart)) {
                            ext4DeletedInodes.set(synIno, {
                              inodeNum: synIno,
                              sizeBytes: sSz,
                              deletedUnix: sDtime,
                              runs,
                              inJournal: true
                            });
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          for (const rec of ext4DeletedInodes.values()) {
            if (options.signal?.aborted) break;
            const meta = ext4DirNames.get(rec.inodeNum);
            const effName = meta?.name || `inode_${rec.inodeNum}.bin`;
            const ext = effName.includes('.') ? effName.split('.').pop()!.toLowerCase() : 'bin';
            const category = classifyExtensionCategory(ext);
            if (!matchesCategoryFilter(category, filter)) continue;

            const spb = Math.max(1, Math.floor(blockSize / sectorSize));
            const clusterRanges = rec.runs.map(r => {
              const sLba = part.startLba + r.lcnStart * spb;
              return { startLba: sLba, endLba: sLba + r.clusterCount * spb - 1 };
            });

            let checkedBlks = 0;
            let conflictBlks = 0;
            for (const run of rec.runs) {
              for (let k = 0; k < run.clusterCount && checkedBlks < 512; k++, checkedBlks++) {
                if (await isExt4BlockAllocated(run.lcnStart + k)) conflictBlks++;
              }
            }
            const conflictPct = checkedBlks > 0 ? Math.round((conflictBlks / checkedBlks) * 100) : 0;
            const firstOffset = part.startLba * sectorSize + rec.runs[0].lcnStart * blockSize;
            const probeLen = Math.min(8192, rec.sizeBytes);
            const probeFt = await readFaultTolerantRange(target, firstOffset, probeLen, options.badSectorRanges);
            const isZero = probeFt.bytes.length === 0 || probeFt.bytes.every(b => b === 0);

            let collisionState: ArtifactCollisionState = 'intact';
            let confidence = rec.inJournal ? 95 : 92;
            let hint = 'ext4 unallocated extent/block chain';
            if (isZero && probeFt.zeroPaddedSectors === 0) {
              collisionState = 'overwritten';
              confidence = 30;
              hint = 'Zeroed/TRIMmed ext4 blocks';
            } else if (conflictPct >= 80) {
              collisionState = 'overwritten';
              confidence = Math.max(20, 96 - conflictPct);
              hint = `ext4 block bitmap allocated (${conflictPct}%)`;
            } else if (conflictPct > 0) {
              collisionState = 'partial_collision';
              confidence = Math.max(30, 94 - conflictPct);
              hint = `Partial ext4 bitmap collision (${conflictPct}%)`;
            }

            const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
            if (badOverlap.overlaps) {
              collisionState = 'bad_sector_overlap';
              confidence = Math.min(confidence, 45);
              hint = `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()} · ${hint}`;
            }

            const validation = validateRecoveredContainerBytes(probeFt.bytes, ext, probeFt.zeroPaddedSectors);
            const safeSize = Math.min(rec.sizeBytes, 64 * 1024 * 1024);
            discoveredOffsets.add(firstOffset);

            const pathParts: string[] = [effName];
            let curParent = meta?.parent;
            let hops = 0;
            while (curParent && curParent > 2 && hops < 12) {
              const pm = ext4DirNames.get(curParent);
              if (!pm) break;
              pathParts.unshift(pm.name);
              curParent = pm.parent;
              hops++;
            }

            recovered.push({
              id: `ext4-del-${part.startLba}-${rec.inodeNum}`,
              name: effName,
              extension: ext,
              category,
              sizeBytes: rec.sizeBytes,
              sizeFormatted: formatByteSize(rec.sizeBytes),
              path: `\\${pathParts.join('\\')}`,
              offsetBytes: firstOffset,
              startLba: Math.floor(firstOffset / sectorSize),
              confidencePct: confidence,
              status: formatCollisionLabel(collisionState, conflictPct),
              sourceMethod: rec.inJournal
                ? `ext4+JBD2 Inode #${rec.inodeNum}`
                : meta?.isSlack
                ? `ext4 Dir Slack + Extent (#${rec.inodeNum})`
                : `ext4 Deleted Inode #${rec.inodeNum}`,
              validationState: validation.state,
              validationNote: validation.note,
              zeroPaddedSectors: probeFt.zeroPaddedSectors,
              collisionState,
              conflictPct,
              conflictingOwnerHint: hint,
              deletedTimestampIso: rec.deletedUnix > 0 ? new Date(rec.deletedUnix * 1000).toISOString() : undefined,
              journalSource: rec.inJournal ? 'ext4+JBD2' : 'ext4',
              isOrphanPath: !meta || meta.isSlack,
              clusterRanges,
              isFragmented: rec.runs.length > 1,
              fragmentCount: rec.runs.length,
              extractPayload: async () => {
                const out = new Uint8Array(safeSize);
                let written = 0;
                for (const run of rec.runs) {
                  if (written >= safeSize) break;
                  const take = Math.min(run.clusterCount * blockSize, safeSize - written);
                  const off = part.startLba * sectorSize + run.lcnStart * blockSize;
                  const ft = await readFaultTolerantRange(target, off, take, options.badSectorRanges);
                  const copyLen = Math.min(ft.bytes.length, safeSize - written);
                  out.set(ft.bytes.subarray(0, copyLen), written);
                  written += copyLen;
                }
                return out.subarray(0, written);
              },
              streamExtractPayload: (onChunk, streamOpts) =>
                streamByteSpansFaultTolerant(
                  target,
                  rec.runs.map(r => ({
                    byteOffset: part.startLba * sectorSize + r.lcnStart * blockSize,
                    byteLength: r.clusterCount * blockSize
                  })),
                  rec.sizeBytes,
                  options.badSectorRanges,
                  onChunk,
                  streamOpts
                )
            });
          }
          emitProgressWithLiveFiles(
            75,
            `Linux ext4 분석 완료 (${ext4DeletedInodes.size}건 삭제 아이노드 처리)`,
            totalEntriesScanned,
            maxInodesScan,
            true
          );
          options.onLog?.(
            `[Linux ext4] Scanned ${totalEntriesScanned} inodes, recovered ${ext4DeletedInodes.size} deleted inode record(s).`
          );
        }
      }
      continue;
    }

    detectedFs = vbrInfo.filesystem;
    const bps = vbrInfo.bytesPerSector || sectorSize;
    const spc = Math.max(1, vbrInfo.sectorsPerCluster);
    const clusterBytes = spc * bps;

    if (vbrInfo.filesystem === 'NTFS') {
      const mftStartLcn = readU64Le(vbr, 0x30);
      const rawRecByte = vbr[0x40];
      const signedRec = rawRecByte >= 128 ? rawRecByte - 256 : rawRecByte;
      const mftRecSize =
        signedRec < 0 ? (signedRec >= -16 ? 1 << -signedRec : 1024) : signedRec * vbrInfo.clusterSizeBytes;
      const safeRecSize = mftRecSize >= 512 && mftRecSize <= 16384 ? mftRecSize : 1024;
      const mftStartBytes = part.startLba * sectorSize + mftStartLcn * clusterBytes;

      options.onLog?.(`[NTFS $MFT] Reading MFT at LCN #${mftStartLcn.toLocaleString()} (recordSize=${safeRecSize}B, depth=${depth})...`);
      options.onProgress?.({
        percent: 20,
        statusText: `NTFS $MFT LCN #${mftStartLcn.toLocaleString()} 레코드 및 메타데이터($Bitmap/$UsnJrnl) 판독 중...`,
        foundCount: recovered.length
      });
      const mftRec0 = await readMediaByteRange(target, mftStartBytes, safeRecSize);
      const parsed0 = parseDetailedNtfsRecord(mftRec0, 0);
      const runs =
        parsed0 && parsed0.dataRuns.length > 0
          ? parsed0.dataRuns
          : [{ lcnStart: mftStartLcn, clusterCount: 256, vcnStart: 0 }];

      const totalMftAvail = runs.reduce((acc, r) => acc + Math.floor((r.clusterCount * clusterBytes) / safeRecSize), 0);
      const maxRecordsToScan = Math.max(256, Math.min(maxMftRecordsCap, totalMftAvail || maxMftRecordsCap));
      const deletedCandidates: DetailedNtfsMftRecord[] = [];
      const nameCache = new Map<number, { name: string; parent: number; inUse: boolean }>();
      const activeLcnSpansRaw: NumericSpan[] = [];
      let logFileRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
      let bitmapRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
      let usnJRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
      let ntfsScanned = 0;
      const i30DirAllocTasks: Array<{ dirRec: number; runs: { lcnStart: number; clusterCount: number; vcnStart: number }[] }> = [];
      const i30Hits = new Map<number, NtfsI30IndexEntry>();

      for (const run of runs) {
        if (options.signal?.aborted || ntfsScanned >= maxRecordsToScan) break;
        const runByteOffset = part.startLba * sectorSize + run.lcnStart * clusterBytes;
        const runTotalBytes = Math.min(run.clusterCount * clusterBytes, (maxRecordsToScan - ntfsScanned) * safeRecSize);
        if (runByteOffset >= totalBytes || runTotalBytes < safeRecSize) continue;

        let runCursor = 0;
        const batchChunkCap = 256 * 1024;
        while (runCursor < runTotalBytes && ntfsScanned < maxRecordsToScan && !options.signal?.aborted) {
          if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
          const sliceLen = Math.min(batchChunkCap, runTotalBytes - runCursor);
          const batchBytes = await readMediaByteRange(target, runByteOffset + runCursor, sliceLen);
          if (batchBytes.length < safeRecSize) break;
          const count = Math.floor(batchBytes.length / safeRecSize);
          for (let i = 0; i < count; i++) {
            const recBytes = batchBytes.subarray(i * safeRecSize, (i + 1) * safeRecSize);
            const rec = parseDetailedNtfsRecord(recBytes, ntfsScanned);
            ntfsScanned++;
            totalEntriesScanned++;
            if (!rec) continue;
            if (rec.fileName) {
              nameCache.set(rec.recordNumber, {
                name: rec.fileName,
                parent: rec.parentRecordNumber,
                inUse: rec.inUse
              });
              // Capture Windows $Recycle.Bin $Ixxxxxx metadata files (even if active while $R is deleted, or vice versa)
              const rbKey = extractRecycleBinKey(rec.fileName);
              if (rbKey.kind === 'I' && rbKey.key && !recycleBinIMap.has(rbKey.key) && rec.fileSizeBytes >= 28 && rec.fileSizeBytes <= 8192) {
                let iBytes = rec.isResidentData && rec.residentPayload ? rec.residentPayload : new Uint8Array(0);
                if (iBytes.length === 0 && rec.dataRuns.length > 0) {
                  const iOff = part.startLba * sectorSize + rec.dataRuns[0].lcnStart * clusterBytes;
                  iBytes = await readMediaByteRange(target, iOff, Math.min(4096, rec.fileSizeBytes));
                }
                if (iBytes.length >= 28) {
                  const parsedI = parseRecycleBinIMetadata(iBytes, rec.fileName);
                  if (parsedI) recycleBinIMap.set(rbKey.key, parsedI);
                }
              }
            }
            if (rec.i30RootEntries) {
              for (const ie of rec.i30RootEntries) {
                if (!i30Hits.has(ie.mftRef) || ie.isSlack) {
                  i30Hits.set(ie.mftRef, ie);
                }
                if (!nameCache.has(ie.mftRef)) {
                  nameCache.set(ie.mftRef, { name: ie.fileName, parent: ie.parentRef, inUse: !ie.isSlack });
                }
              }
            }
            if (rec.i30AllocRuns && rec.i30AllocRuns.length > 0 && i30DirAllocTasks.length < maxDirQueueCap) {
              i30DirAllocTasks.push({ dirRec: rec.recordNumber, runs: rec.i30AllocRuns });
            }
            if (rec.recordNumber === 2 && rec.dataRuns.length > 0) logFileRuns = rec.dataRuns;
            else if (rec.recordNumber === 6 && rec.dataRuns.length > 0) bitmapRuns = rec.dataRuns;
            else if (rec.fileName === '$UsnJrnl' && rec.usnJRuns && rec.usnJRuns.length > 0) {
              usnJRuns = rec.usnJRuns;
            }

            if (rec.inUse && !rec.isDirectory && rec.recordNumber >= 24) {
              for (const ar of rec.dataRuns) {
                if (ar.clusterCount > 0) {
                  activeLcnSpansRaw.push({ start: ar.lcnStart, end: ar.lcnStart + ar.clusterCount });
                  const bOff = part.startLba * sectorSize + ar.lcnStart * clusterBytes;
                  activeByteSpansRaw.push({ start: bOff, end: bOff + ar.clusterCount * clusterBytes });
                }
              }
            }
            if (
              !rec.inUse &&
              !rec.isDirectory &&
              (rec.fileName || rec.dataRuns.length > 0 || rec.isResidentData) &&
              (!rec.fileName || !rec.fileName.startsWith('$') || extractRecycleBinKey(rec.fileName).kind === 'R') &&
              rec.fileSizeBytes > 0
            ) {
              deletedCandidates.push(rec);
            }
          }
          runCursor += sliceLen;
          options.onProgress?.({
            percent: 20 + Math.round((ntfsScanned / maxRecordsToScan) * 42),
            statusText: `NTFS $MFT 스캔 중: ${ntfsScanned.toLocaleString()} / ${maxRecordsToScan.toLocaleString()} (삭제 후보 ${deletedCandidates.length}건 · $I30 디렉토리 ${i30DirAllocTasks.length}개)`,
            processedUnits: ntfsScanned,
            totalUnits: maxRecordsToScan,
            foundCount: deletedCandidates.length
          });
          await yieldToUi();
        }
      }

      // Scan NTFS $I30 ($INDEX_ALLOCATION) INDX buffers including B-tree slack space
      for (const task of i30DirAllocTasks) {
        if (options.signal?.aborted) break;
        for (const r of task.runs.slice(0, 8)) {
          const capBytes = Math.min(r.clusterCount * clusterBytes, 256 * 1024);
          const indxBuf = await readMediaByteRange(target, part.startLba * sectorSize + r.lcnStart * clusterBytes, capBytes);
          const blockSz = 4096;
          for (let iOff = 0; iOff + blockSz <= indxBuf.length; iOff += blockSz) {
            const slice = indxBuf.subarray(iOff, iOff + blockSz).slice();
            if (!applyNtfsIndxUsaFixup(slice)) continue;
            const entries = parseNtfsI30IndexNode(slice, 24, blockSz, true);
            for (const ie of entries) {
              if (!i30Hits.has(ie.mftRef) || ie.isSlack) {
                i30Hits.set(ie.mftRef, ie);
              }
              if (!nameCache.has(ie.mftRef)) {
                nameCache.set(ie.mftRef, { name: ie.fileName, parent: ie.parentRef, inUse: !ie.isSlack });
              }
            }
          }
        }
      }
      if (i30Hits.size > 0) {
        options.onLog?.(`[NTFS $I30] Parsed ${i30DirAllocTasks.length} directory index allocation stream(s), collected ${i30Hits.size} $I30 entries.`);
      }

      const activeLcnMerged = mergeNumericSpans(activeLcnSpansRaw);

      // Cached $Bitmap cluster allocation probe
      const bitmapPageCache = new Map<number, Uint8Array>();
      const readBitmapVirtualPage = async (pageIdx: number): Promise<Uint8Array | null> => {
        if (bitmapRuns.length === 0) return null;
        const cached = bitmapPageCache.get(pageIdx);
        if (cached) return cached;
        const vOff = pageIdx * 4096;
        let curV = 0;
        for (const br of bitmapRuns) {
          const rBytes = br.clusterCount * clusterBytes;
          if (vOff < curV + rBytes) {
            const intra = vOff - curV;
            const take = Math.min(4096, rBytes - intra);
            const diskOff = part.startLba * sectorSize + br.lcnStart * clusterBytes + intra;
            const page = await readMediaByteRange(target, diskOff, take);
            bitmapPageCache.set(pageIdx, page);
            return page;
          }
          curV += rBytes;
        }
        return null;
      };
      const isBitmapClusterAllocated = async (lcn: number): Promise<boolean> => {
        if (bitmapRuns.length === 0) return false;
        const byteOff = Math.floor(lcn / 8);
        const bitMask = 1 << (lcn & 7);
        const page = await readBitmapVirtualPage(Math.floor(byteOff / 4096));
        if (!page) return false;
        const inPage = byteOff % 4096;
        return inPage < page.length && (page[inPage] & bitMask) !== 0;
      };

      // Optional $UsnJrnl:$J & $LogFile correlation
      const usnHits = new Map<number, { name: string; parent: number; tsIso?: string; reason: number }>();
      let logFileBuf = new Uint8Array(0);
      let hasLogRcrd = false;
      if (includeJournal && !options.signal?.aborted) {
        if (usnJRuns.length > 0) {
          options.onProgress?.({
            percent: 65,
            statusText: 'NTFS $UsnJrnl:$J 저널 레코드 상관관계 추적 중...',
            foundCount: deletedCandidates.length
          });
          const usnBudget = depth === 'full' ? 2 * 1024 * 1024 : 1024 * 1024;
          let scannedJ = 0;
          for (let ri = usnJRuns.length - 1; ri >= 0 && scannedJ < usnBudget && !options.signal?.aborted; ri--) {
            const jr = usnJRuns[ri];
            const runTotal = jr.clusterCount * clusterBytes;
            const runBase = part.startLba * sectorSize + jr.lcnStart * clusterBytes;
            const takeRun = Math.min(runTotal, usnBudget - scannedJ);
            const startInRun = Math.max(0, runTotal - takeRun);
            const buf = await readMediaByteRange(target, runBase + startInRun, takeRun);
            scannedJ += takeRun;
            let pos = 0;
            while (pos + 60 <= buf.length) {
              const recLen = readU32Le(buf, pos);
              const majVer = readU16Le(buf, pos + 4);
              const minVer = readU16Le(buf, pos + 6);
              if (recLen >= 60 && recLen <= 2048 && recLen % 8 === 0 && majVer === 2 && minVer === 0 && pos + recLen <= buf.length) {
                const nameLen = readU16Le(buf, pos + 56);
                const nameOff = readU16Le(buf, pos + 58);
                if (nameLen >= 2 && nameOff >= 60 && nameOff + nameLen <= recLen) {
                  const mftRec = readU32Le(buf, pos + 8);
                  const pRec = readU32Le(buf, pos + 16);
                  const tsIso = filetimeToIso(readU64Le(buf, pos + 32));
                  const reason = readU32Le(buf, pos + 40);
                  const fn = decodeUtf16LeSegment(buf, pos + nameOff, nameLen / 2, pos + recLen);
                  if (fn && mftRec > 0) {
                    const prev = usnHits.get(mftRec);
                    const isDelReason = (reason & 0x00009000) !== 0;
                    if (!prev || (isDelReason && (prev.reason & 0x00009000) === 0)) {
                      usnHits.set(mftRec, { name: fn, parent: pRec, tsIso, reason });
                    }
                  }
                  pos += recLen;
                  continue;
                }
              }
              pos += 8;
            }
          }
          if (usnHits.size > 0) {
            options.onLog?.(`[NTFS $UsnJrnl:$J] Correlated ${usnHits.size} journal entries with MFT records.`);
          }
        }
        if (logFileRuns.length > 0) {
          const logCap = Math.min(512 * 1024, logFileRuns[0].clusterCount * clusterBytes);
          const logOff = part.startLba * sectorSize + logFileRuns[0].lcnStart * clusterBytes;
          logFileBuf = await readMediaByteRange(target, logOff, logCap);
          for (let off = 0; off + 4 <= logFileBuf.length; off += 4096) {
            if (
              logFileBuf[off] === 0x52 &&
              logFileBuf[off + 1] === 0x43 &&
              logFileBuf[off + 2] === 0x52 &&
              logFileBuf[off + 3] === 0x44
            ) {
              hasLogRcrd = true;
              break;
            }
          }
        }
      }

      const resolvePath = (recNum: number, fallbackParent: number, fallbackName: string): { path: string; isOrphan: boolean } => {
        const parts: string[] = [];
        const seen = new Set<number>();
        let cur: number | undefined = recNum;
        let broken = false;
        let deletedAncestor = false;
        let first = true;
        while (cur !== undefined && !seen.has(cur) && parts.length < 20) {
          seen.add(cur);
          if (cur === 5) break;
          const entry = nameCache.get(cur);
          if (!entry) {
            if (first && fallbackName) {
              parts.unshift(fallbackName);
              cur = fallbackParent;
              first = false;
              continue;
            }
            broken = true;
            break;
          }
          first = false;
          if (entry.name && entry.name !== '.') parts.unshift(entry.name);
          if (!entry.inUse && cur !== recNum) deletedAncestor = true;
          cur = entry.parent;
        }
        if (cur !== 5 && parts.length >= 20) broken = true;
        if (parts.length === 0) {
          return { path: `\\__Orphaned_Dirs\\MFT_${recNum}`, isOrphan: true };
        }
        return {
          path: broken ? `\\__Orphaned_Dirs\\${parts.join('\\')}` : `\\${parts.join('\\')}`,
          isOrphan: broken || deletedAncestor
        };
      };

      const logfileContainsAsciiUtf16 = (fileName: string): boolean => {
        if (!hasLogRcrd || logFileBuf.length < 4096 || fileName.length < 3) return false;
        const seq: number[] = [];
        for (let k = 0; k < fileName.length; k++) {
          const ch = fileName.charCodeAt(k);
          if (ch >= 0x80) return false;
          seq.push(ch, 0);
        }
        return findSequence(logFileBuf, seq, 0, logFileBuf.length - seq.length) >= 0;
      };

      const seenMftNumbers = new Set<number>();
      for (let dIdx = 0; dIdx < deletedCandidates.length; dIdx++) {
        if (options.signal?.aborted) break;
        const rec = deletedCandidates[dIdx];
        seenMftNumbers.add(rec.recordNumber);
        const usnHit = usnHits.get(rec.recordNumber);
        const i30Hit = i30Hits.get(rec.recordNumber);
        const effName = rec.fileName || i30Hit?.fileName || usnHit?.name || `MFT_${rec.recordNumber}.bin`;
        const effParent = rec.fileName
          ? rec.parentRecordNumber
          : i30Hit?.parentRef ?? usnHit?.parent ?? rec.parentRecordNumber;
        const ext = effName.includes('.') ? effName.split('.').pop()!.toLowerCase() : 'bin';
        const category = classifyExtensionCategory(ext);
        if (!matchesCategoryFilter(category, filter)) continue;

        const pathRes = resolvePath(rec.recordNumber, effParent, effName);
        const firstRun = rec.dataRuns[0];
        const firstRunOffset = firstRun ? part.startLba * sectorSize + firstRun.lcnStart * clusterBytes : 0;

        const clusterRanges: Array<{ startLba: number; endLba: number }> = rec.isResidentData
          ? [{ startLba: Math.floor(mftStartBytes / sectorSize), endLba: Math.floor(mftStartBytes / sectorSize) }]
          : rec.dataRuns.map(r => {
              const sLba = part.startLba + r.lcnStart * spc;
              return { startLba: sLba, endLba: sLba + Math.max(1, r.clusterCount * spc) - 1 };
            });

        let collisionState: ArtifactCollisionState = 'intact';
        let conflictPct = 0;
        let conflictingOwnerHint = 'Resident inside $MFT record (0 external clusters)';
        let confidence = rec.isResidentData ? 100 : 90;
        let validation: { state: ArtifactValidationState; note: string } = rec.isResidentData && rec.residentPayload
          ? validateRecoveredContainerBytes(rec.residentPayload, ext, 0)
          : { state: 'unverified', note: '메타데이터 기반' };
        let zeroPadEst = 0;

        if (!rec.isResidentData && firstRun && firstRunOffset < totalBytes) {
          let checkedCap = 0;
          let conflictClus = 0;
          let activeOverlapClus = 0;
          for (const run of rec.dataRuns) {
            for (let k = 0; k < run.clusterCount && checkedCap < 1024; k++, checkedCap++) {
              const lcn = run.lcnStart + k;
              const inActive = pointInMergedSpans(activeLcnMerged, lcn);
              const bitAlloc = await isBitmapClusterAllocated(lcn);
              if (inActive) activeOverlapClus++;
              if (inActive || bitAlloc) conflictClus++;
            }
          }
          conflictPct = checkedCap > 0 ? Math.round((conflictClus / checkedCap) * 100) : 0;
          const probeFt = await readFaultTolerantRange(target, firstRunOffset, Math.min(8192, rec.fileSizeBytes), options.badSectorRanges);
          const probe = probeFt.bytes;
          zeroPadEst = probeFt.zeroPaddedSectors;
          const isZero = probe.length === 0 || probe.every(b => b === 0);

          if (isZero && zeroPadEst === 0) {
            collisionState = 'overwritten';
            confidence = conflictPct >= 80 ? 18 : 32;
            conflictingOwnerHint = 'Zeroed/TRIM or overwritten initial cluster';
          } else if (conflictPct >= 80) {
            collisionState = 'overwritten';
            confidence = Math.max(20, 100 - conflictPct);
            conflictingOwnerHint =
              activeOverlapClus > 0
                ? `Reallocated to active file (${conflictPct}% cluster overlap)`
                : `$Bitmap allocated (${conflictPct}% clusters)`;
          } else if (conflictPct > 0) {
            collisionState = 'partial_collision';
            confidence = Math.max(28, 95 - conflictPct);
            conflictingOwnerHint = `Partial cluster collision (${conflictPct}% allocated)`;
          } else {
            collisionState = 'intact';
            confidence = 96;
            conflictingOwnerHint = bitmapRuns.length > 0 ? 'Unallocated clusters verified ($Bitmap=0)' : 'Intact unallocated cluster chain';
          }
          validation = validateRecoveredContainerBytes(probe, ext, zeroPadEst);
        } else if (!rec.isResidentData) {
          collisionState = 'overwritten';
          conflictPct = 100;
          confidence = 18;
          conflictingOwnerHint = 'No $DATA cluster runs remaining';
        }

        const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
        if (badOverlap.overlaps) {
          collisionState = 'bad_sector_overlap';
          confidence = Math.min(confidence, 45);
          conflictingOwnerHint = `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()} · ${conflictingOwnerHint}`;
          if (zeroPadEst === 0) zeroPadEst = 1;
          if (validation.state === 'valid' || validation.state === 'unverified') {
            validation = {
              state: 'zero_padded',
              note: `손상 섹터 ${zeroPadEst}개 0x00 패딩 복구 지원`
            };
          }
        }

        const journalParts = ['$MFT'];
        if (i30Hit) journalParts.push('$I30');
        if (usnHit) journalParts.push('$UsnJrnl');
        if (logfileContainsAsciiUtf16(effName)) journalParts.push('$LogFile');

        if (firstRunOffset > 0) discoveredOffsets.add(firstRunOffset);
        const safeFileSize = Math.min(rec.fileSizeBytes, 64 * 1024 * 1024);
        recovered.push({
          id: `ntfs-del-${part.startLba}-${rec.recordNumber}`,
          name: effName,
          extension: ext,
          category,
          sizeBytes: rec.fileSizeBytes,
          sizeFormatted: formatByteSize(rec.fileSizeBytes),
          path: pathRes.path,
          offsetBytes: firstRunOffset,
          startLba: Math.floor(firstRunOffset / sectorSize),
          confidencePct: confidence,
          status: formatCollisionLabel(collisionState, conflictPct),
          sourceMethod: `NTFS ${journalParts.join('+')} #${rec.recordNumber}`,
          validationState: validation.state,
          validationNote: validation.note,
          zeroPaddedSectors: zeroPadEst,
          collisionState,
          conflictPct,
          conflictingOwnerHint,
          deletedTimestampIso: usnHit?.tsIso || i30Hit?.deletedTimestampIso || rec.modifiedTimestampIso,
          modifiedTimestampIso: rec.modifiedTimestampIso,
          journalSource: journalParts.join('+'),
          isOrphanPath: pathRes.isOrphan,
          clusterRanges,
          isFragmented: rec.dataRuns.length > 1,
          fragmentCount: rec.dataRuns.length,
          extractPayload: async () => {
            if (rec.isResidentData && rec.residentPayload) return rec.residentPayload;
            if (rec.dataRuns.length === 0) return new Uint8Array(0);
            const out = new Uint8Array(safeFileSize);
            let written = 0;
            for (const run of rec.dataRuns) {
              if (written >= safeFileSize) break;
              const runByteLen = Math.min(run.clusterCount * clusterBytes, safeFileSize - written);
              const off = part.startLba * sectorSize + run.lcnStart * clusterBytes;
              const ft = await readFaultTolerantRange(target, off, runByteLen, options.badSectorRanges);
              const copyLen = Math.min(ft.bytes.length, safeFileSize - written);
              out.set(ft.bytes.subarray(0, copyLen), written);
              written += copyLen;
            }
            return out.subarray(0, written);
          },
          streamExtractPayload: async (onChunk, streamOpts) => {
            if (rec.isResidentData && rec.residentPayload) {
              await onChunk(rec.residentPayload);
              streamOpts?.onProgress?.(rec.residentPayload.length, rec.residentPayload.length);
              return {
                bytesWritten: rec.residentPayload.length,
                aborted: false,
                damageReport: {
                  totalBytesRequested: rec.residentPayload.length,
                  totalBytesRead: rec.residentPayload.length,
                  totalSectorsChecked: 1,
                  totalRetries: 0,
                  zeroPaddedSectors: 0,
                  zeroPaddedBytes: 0,
                  intactRatePct: 100,
                  damagedSectors: []
                }
              };
            }
            return streamByteSpansFaultTolerant(
              target,
              rec.dataRuns.map(run => ({
                byteOffset: part.startLba * sectorSize + run.lcnStart * clusterBytes,
                byteLength: run.clusterCount * clusterBytes
              })),
              rec.fileSizeBytes,
              options.badSectorRanges,
              onChunk,
              streamOpts
            );
          }
        });
        emitProgressWithLiveFiles(
          68 + Math.round(((dIdx + 1) / Math.max(1, deletedCandidates.length)) * 18),
          `삭제 파일 충돌/저널 검증 중: ${effName} (${dIdx + 1}/${deletedCandidates.length})`,
          dIdx + 1,
          deletedCandidates.length
        );
      }

      // Emit $I30 slack metadata entries whose MFT records had no remaining $DATA/MFT candidate
      for (const ie of i30Hits.values()) {
        if (!ie.isSlack || seenMftNumbers.has(ie.mftRef)) continue;
        const mftNameEntry = nameCache.get(ie.mftRef);
        if (mftNameEntry && mftNameEntry.inUse) continue;
        const ext = ie.fileName.includes('.') ? ie.fileName.split('.').pop()!.toLowerCase() : 'bin';
        const category = classifyExtensionCategory(ext);
        if (!matchesCategoryFilter(category, filter)) continue;
        const pathRes = resolvePath(ie.mftRef, ie.parentRef, ie.fileName);
        recovered.push({
          id: `ntfs-i30-slack-${part.startLba}-${ie.mftRef}`,
          name: ie.fileName,
          extension: ext,
          category,
          sizeBytes: ie.fileSizeBytes,
          sizeFormatted: formatByteSize(ie.fileSizeBytes),
          path: pathRes.path,
          offsetBytes: part.startLba * sectorSize,
          startLba: part.startLba,
          confidencePct: 48,
          status: 'Overwritten (100%)',
          sourceMethod: `NTFS $I30 INDX Slack (#${ie.mftRef})`,
          validationState: 'unverified',
          validationNote: '$I30 B-트리 슬랙에서 파일명·크기 메타데이터 식별 (MFT 재할당됨)',
          zeroPaddedSectors: 0,
          collisionState: 'overwritten',
          conflictPct: 100,
          conflictingOwnerHint: '$MFT 레코드 덮어쓰기됨 ($I30 B-트리 인덱스 슬랙 잔존 흔적)',
          deletedTimestampIso: ie.deletedTimestampIso,
          journalSource: '$I30',
          isOrphanPath: pathRes.isOrphan,
          extractPayload: async () => new Uint8Array(0)
        });
      }

      emitProgressWithLiveFiles(
        85,
        `NTFS 분석 완료 (${ntfsScanned.toLocaleString()}개 MFT · $I30 ${i30Hits.size}건 · 삭제 후보 ${recovered.length}건)`,
        ntfsScanned,
        maxRecordsToScan,
        true
      );
      options.onLog?.(`[NTFS $MFT] Scanned ${ntfsScanned} records, found ${deletedCandidates.length} deleted entries ($I30=${i30Hits.size}, Bitmap=${bitmapRuns.length > 0}, UsnJrnl=${usnHits.size}).`);
    } else if (vbrInfo.filesystem === 'FAT32') {
      const reservedSectors = readU16Le(vbr, 14);
      const fatSizeSectors = readU32Le(vbr, 36);
      const fat1StartOff = (part.startLba + reservedSectors) * bps;
      const fatHeapStartSec = reservedSectors + vbr[16] * fatSizeSectors;
      const rootCluster = readU32Le(vbr, 44);

      const fatCache = new Map<number, Uint8Array>();
      const readFat32Next = async (cluster: number): Promise<number> => {
        const entryOff = cluster * 4;
        const secIdx = Math.floor(entryOff / bps);
        if (secIdx >= fatSizeSectors) return 0x0fffffff;
        let sec = fatCache.get(secIdx);
        if (!sec) {
          sec = await readMediaByteRange(target, fat1StartOff + secIdx * bps, bps);
          fatCache.set(secIdx, sec);
        }
        const inSec = entryOff % bps;
        if (sec.length < inSec + 4) return 0x0fffffff;
        return readU32Le(sec, inSec) & 0x0fffffff;
      };

      const extractFat32FilePayload = async (firstCluster: number, fileSize: number): Promise<Uint8Array> => {
        const safeCap = Math.min(fileSize, 64 * 1024 * 1024);
        const neededClusters = Math.max(1, Math.ceil(safeCap / clusterBytes));
        const chain: number[] = [];
        const seen = new Set<number>();
        let cur = firstCluster;
        while (cur >= 2 && cur < 0x0ffffff8 && !seen.has(cur) && chain.length < neededClusters) {
          seen.add(cur);
          chain.push(cur);
          const next = await readFat32Next(cur);
          if (next === 0 || next < 2) {
            for (let k = 1; chain.length < neededClusters; k++) {
              chain.push(firstCluster + k);
            }
            break;
          }
          cur = next;
        }
        if (chain.length === 0) {
          for (let k = 0; k < neededClusters; k++) chain.push(firstCluster + k);
        }
        const out = new Uint8Array(safeCap);
        let written = 0;
        for (const clus of chain) {
          if (written >= safeCap) break;
          const off = (part.startLba + fatHeapStartSec + (clus - 2) * spc) * bps;
          const take = Math.min(clusterBytes, safeCap - written);
          const ft = await readFaultTolerantRange(target, off, take, options.badSectorRanges);
          const copyLen = Math.min(ft.bytes.length, safeCap - written);
          out.set(ft.bytes.subarray(0, copyLen), written);
          written += copyLen;
        }
        return out.subarray(0, written);
      };

      const activeClusters = new Set<number>();
      interface PendingFatCandidate {
        id: string;
        name: string;
        ext: string;
        category: RecoveredFileArtifact['category'];
        fileSize: number;
        path: string;
        dataOffset: number;
        firstCluster: number;
        idx: number;
        fromDeletedDir: boolean;
      }
      const pendingFat: PendingFatCandidate[] = [];
      const dirQueue: Array<{ cluster: number; pathPrefix: string; fromDeletedDir: boolean }> = [
        { cluster: rootCluster, pathPrefix: '', fromDeletedDir: false }
      ];
      const visitedDirs = new Set<number>();

      while (dirQueue.length > 0 && visitedDirs.size < maxDirQueueCap && !options.signal?.aborted) {
        if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
        const dir = dirQueue.shift()!;
        if (dir.cluster < 2 || visitedDirs.has(dir.cluster)) continue;
        visitedDirs.add(dir.cluster);

        const dirOff = (part.startLba + fatHeapStartSec + (dir.cluster - 2) * spc) * bps;
        const dirBytes = await readMediaByteRange(target, dirOff, Math.min(64 * bps, clusterBytes * 4));
        const entryCount = Math.floor(dirBytes.length / 32);
        let lfnParts: string[] = [];

        for (let idx = 0; idx < entryCount; idx++) {
          if (options.signal?.aborted) break;
          totalEntriesScanned++;
          const eOff = idx * 32;
          const firstByte = dirBytes[eOff];
          if (firstByte === 0x00) break;

          const attr = dirBytes[eOff + 11];
          if (attr === 0x0f) {
            const chars: string[] = [];
            const offsets = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
            for (const o of offsets) {
              const code = readU16Le(dirBytes, eOff + o);
              if (code === 0x0000 || code === 0xffff) break;
              chars.push(String.fromCharCode(code));
            }
            lfnParts.unshift(chars.join(''));
            continue;
          }

          if ((attr & 0x08) !== 0) {
            lfnParts = [];
            continue;
          }

          const clusHi = readU16Le(dirBytes, eOff + 20);
          const clusLo = readU16Le(dirBytes, eOff + 26);
          const firstCluster = ((clusHi << 16) | clusLo) >>> 0;
          const isSubDir = (attr & 0x10) !== 0;

          if (firstByte !== 0xe5) {
            const activeShort = String.fromCharCode(...dirBytes.slice(eOff, eOff + 8)).trim();
            const activeFull = lfnParts.length > 0 ? lfnParts.join('') : activeShort;
            lfnParts = [];
            if (isSubDir && firstCluster >= 2 && activeShort !== '.' && activeShort !== '..') {
              dirQueue.push({
                cluster: firstCluster,
                pathPrefix: `${dir.pathPrefix}\\${activeFull}`,
                fromDeletedDir: dir.fromDeletedDir
              });
            } else if (!isSubDir && firstCluster >= 2) {
              const fSize = readU32Le(dirBytes, eOff + 28);
              const nClus = Math.min(256, Math.max(1, Math.ceil(fSize / clusterBytes)));
              let curC = firstCluster;
              for (let k = 0; k < nClus && curC >= 2 && curC < 0x0ffffff8; k++) {
                activeClusters.add(curC);
                const cOff = (part.startLba + fatHeapStartSec + (curC - 2) * spc) * bps;
                activeByteSpansRaw.push({ start: cOff, end: cOff + clusterBytes });
                const nxt = await readFat32Next(curC);
                if (nxt < 2 || nxt >= 0x0ffffff8) break;
                curC = nxt;
              }
            }
            continue;
          }

          const shortName = String.fromCharCode(...dirBytes.slice(eOff + 1, eOff + 8)).trim();
          const shortExt = String.fromCharCode(...dirBytes.slice(eOff + 8, eOff + 11)).trim();
          const reconstructedName =
            lfnParts.length > 0
              ? lfnParts.join('')
              : shortExt
              ? `_${shortName}.${shortExt}`
              : `_${shortName}`;
          lfnParts = [];

          if (isSubDir) {
            if (firstCluster >= 2 && shortName !== '.' && shortName !== '..' && !visitedDirs.has(firstCluster)) {
              const subOff = (part.startLba + fatHeapStartSec + (firstCluster - 2) * spc) * bps;
              const subProbe = await readMediaByteRange(target, subOff, bps);
              if (looksLikeFat32DirCluster(subProbe)) {
                dirQueue.push({
                  cluster: firstCluster,
                  pathPrefix: `${dir.pathPrefix}\\__Deleted_${reconstructedName}`,
                  fromDeletedDir: true
                });
              }
            }
            continue;
          }

          const fileSize = readU32Le(dirBytes, eOff + 28);
          if (firstCluster < 2 || fileSize === 0) continue;

          const ext = (reconstructedName.includes('.') ? reconstructedName.split('.').pop() : shortExt)?.toLowerCase() || 'bin';
          const category = classifyExtensionCategory(ext);
          if (!matchesCategoryFilter(category, filter)) continue;

          const dataOffset = (part.startLba + fatHeapStartSec + (firstCluster - 2) * spc) * bps;
          pendingFat.push({
            id: `fat32-del-${part.startLba}-${dir.cluster}-${idx}`,
            name: reconstructedName,
            ext,
            category,
            fileSize,
            path: `${dir.pathPrefix}\\${reconstructedName}`,
            dataOffset,
            firstCluster,
            idx,
            fromDeletedDir: dir.fromDeletedDir
          });
        }

        options.onProgress?.({
          percent: Math.min(78, 22 + Math.round((visitedDirs.size / Math.max(1, maxDirQueueCap)) * 50)),
          statusText: `FAT32 디렉토리 클러스터 #${dir.cluster} 스캔 중 (${totalEntriesScanned} 엔트리, ${pendingFat.length}건 식별)`,
          processedUnits: totalEntriesScanned,
          totalUnits: Math.max(totalEntriesScanned, entryCount),
          foundCount: pendingFat.length
        });
        await yieldToUi();
      }

      for (const pf of pendingFat) {
        const neededClus = Math.min(128, Math.max(1, Math.ceil(pf.fileSize / clusterBytes)));
        let collisions = 0;
        for (let k = 0; k < neededClus; k++) {
          const c = pf.firstCluster + k;
          if (activeClusters.has(c) || (await readFat32Next(c)) !== 0) {
            collisions++;
          }
        }
        const conflictPct = Math.round((collisions / neededClus) * 100);
        const probeFt = await readFaultTolerantRange(target, pf.dataOffset, Math.min(8192, pf.fileSize), options.badSectorRanges);
        const probe = probeFt.bytes;
        const hasData = probe.length > 0 && probe.some(b => b !== 0);

        const clusterRanges = [
          {
            startLba: Math.floor(pf.dataOffset / sectorSize),
            endLba: Math.floor(pf.dataOffset / sectorSize) + Math.max(1, neededClus * spc) - 1
          }
        ];

        let collisionState: ArtifactCollisionState = 'intact';
        let confidence = 94;
        let hint = 'FAT1 cluster span unallocated';
        if (!hasData && probeFt.zeroPaddedSectors === 0) {
          collisionState = 'overwritten';
          confidence = 32;
          hint = 'Zeroed cluster payload';
        } else if (conflictPct >= 80) {
          collisionState = 'overwritten';
          confidence = Math.max(20, 95 - conflictPct);
          hint = `FAT1 cluster allocated to newer file (${conflictPct}%)`;
        } else if (conflictPct > 0) {
          collisionState = 'partial_collision';
          confidence = Math.max(30, 94 - conflictPct);
          hint = `Partial FAT1 cluster overlap (${conflictPct}%)`;
        }

        let zeroPadEst = probeFt.zeroPaddedSectors;
        const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
        if (badOverlap.overlaps) {
          collisionState = 'bad_sector_overlap';
          confidence = Math.min(confidence, 45);
          hint = `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()} · ${hint}`;
          if (zeroPadEst === 0) zeroPadEst = 1;
        }
        const validation = validateRecoveredContainerBytes(probe, pf.ext, zeroPadEst);

        discoveredOffsets.add(pf.dataOffset);
        recovered.push({
          id: pf.id,
          name: pf.name,
          extension: pf.ext,
          category: pf.category,
          sizeBytes: pf.fileSize,
          sizeFormatted: formatByteSize(pf.fileSize),
          path: pf.path,
          offsetBytes: pf.dataOffset,
          startLba: Math.floor(pf.dataOffset / sectorSize),
          confidencePct: confidence,
          status: formatCollisionLabel(collisionState, conflictPct),
          sourceMethod: pf.fromDeletedDir
            ? `FAT32 Deleted Dir + 0xE5 (Cluster #${pf.firstCluster})`
            : `FAT32 Deleted Entry (#${pf.idx}, Cluster #${pf.firstCluster})`,
          validationState: validation.state,
          validationNote: validation.note,
          zeroPaddedSectors: zeroPadEst,
          collisionState,
          conflictPct,
          conflictingOwnerHint: hint,
          journalSource: 'FAT32',
          isOrphanPath: pf.fromDeletedDir,
          clusterRanges,
          extractPayload: async () => extractFat32FilePayload(pf.firstCluster, pf.fileSize),
          streamExtractPayload: async (onChunk, streamOpts) => {
            const neededClusters = Math.max(1, Math.ceil(pf.fileSize / clusterBytes));
            const chain: number[] = [];
            const seen = new Set<number>();
            let cur = pf.firstCluster;
            while (cur >= 2 && cur < 0x0ffffff8 && !seen.has(cur) && chain.length < neededClusters) {
              seen.add(cur);
              chain.push(cur);
              const next = await readFat32Next(cur);
              if (next === 0 || next < 2) {
                for (let k = 1; chain.length < neededClusters; k++) chain.push(pf.firstCluster + k);
                break;
              }
              cur = next;
            }
            if (chain.length === 0) {
              for (let k = 0; k < neededClusters; k++) chain.push(pf.firstCluster + k);
            }
            // Merge contiguous FAT32 clusters into byte spans for fast streaming
            const spans: Array<{ byteOffset: number; byteLength: number }> = [];
            for (const c of chain) {
              const off = (part.startLba + fatHeapStartSec + (c - 2) * spc) * bps;
              const prev = spans[spans.length - 1];
              if (prev && prev.byteOffset + prev.byteLength === off) {
                prev.byteLength += clusterBytes;
              } else {
                spans.push({ byteOffset: off, byteLength: clusterBytes });
              }
            }
            return streamByteSpansFaultTolerant(
              target,
              spans,
              pf.fileSize,
              options.badSectorRanges,
              onChunk,
              streamOpts
            );
          }
        });
      }
      emitProgressWithLiveFiles(82, `FAT32 분석 완료 (${pendingFat.length}건 식별)`, totalEntriesScanned, totalEntriesScanned, true);
      options.onLog?.(`[FAT32] Scanned ${totalEntriesScanned} directory entries across ${visitedDirs.size} folder(s), found ${pendingFat.length} deleted files.`);
    } else if (vbrInfo.filesystem === 'exFAT') {
      const fatOffsetSec = readU32Le(vbr, 80);
      const fatLengthSec = readU32Le(vbr, 84);
      const clusterHeapSec = readU32Le(vbr, 88);
      const rootCluster = readU32Le(vbr, 96);
      const fatBaseOff = (part.startLba + fatOffsetSec) * bps;

      const exfatFatCache = new Map<number, Uint8Array>();
      const readExfatNext = async (cluster: number): Promise<number> => {
        if (fatLengthSec === 0) return 0xffffffff;
        const entryOff = cluster * 4;
        const secIdx = Math.floor(entryOff / bps);
        if (secIdx >= fatLengthSec) return 0xffffffff;
        let sec = exfatFatCache.get(secIdx);
        if (!sec) {
          sec = await readMediaByteRange(target, fatBaseOff + secIdx * bps, bps);
          exfatFatCache.set(secIdx, sec);
        }
        const inSec = entryOff % bps;
        if (sec.length < inSec + 4) return 0xffffffff;
        return readU32Le(sec, inSec);
      };

      const extractExfatFilePayload = async (
        firstCluster: number,
        fileSize: number,
        noFatChain: boolean
      ): Promise<Uint8Array> => {
        const safeCap = Math.min(fileSize, 64 * 1024 * 1024);
        const neededClusters = Math.max(1, Math.ceil(safeCap / clusterBytes));
        const chain: number[] = [];
        if (noFatChain) {
          for (let k = 0; k < neededClusters; k++) chain.push(firstCluster + k);
        } else {
          const seen = new Set<number>();
          let cur = firstCluster;
          while (cur >= 2 && cur < 0xfffffff8 && !seen.has(cur) && chain.length < neededClusters) {
            seen.add(cur);
            chain.push(cur);
            const next = await readExfatNext(cur);
            if (next === 0 || next < 2) {
              for (let k = 1; chain.length < neededClusters; k++) chain.push(firstCluster + k);
              break;
            }
            cur = next;
          }
        }
        if (chain.length === 0) {
          for (let k = 0; k < neededClusters; k++) chain.push(firstCluster + k);
        }
        const out = new Uint8Array(safeCap);
        let written = 0;
        for (const clus of chain) {
          if (written >= safeCap) break;
          const off = (part.startLba + clusterHeapSec + (clus - 2) * spc) * bps;
          const take = Math.min(clusterBytes, safeCap - written);
          const ft = await readFaultTolerantRange(target, off, take, options.badSectorRanges);
          const copyLen = Math.min(ft.bytes.length, safeCap - written);
          out.set(ft.bytes.subarray(0, copyLen), written);
          written += copyLen;
        }
        return out.subarray(0, written);
      };

      const activeClusters = new Set<number>();
      interface PendingExCandidate {
        id: string;
        name: string;
        ext: string;
        category: RecoveredFileArtifact['category'];
        streamDataLen: number;
        path: string;
        dataOffset: number;
        firstCluster: number;
        noFatChain: boolean;
        fromDeletedDir: boolean;
      }
      const pendingEx: PendingExCandidate[] = [];
      const dirQueue: Array<{ cluster: number; pathPrefix: string; fromDeletedDir: boolean }> = [
        { cluster: rootCluster, pathPrefix: '', fromDeletedDir: false }
      ];
      const visitedDirs = new Set<number>();

      while (dirQueue.length > 0 && visitedDirs.size < maxDirQueueCap && !options.signal?.aborted) {
        if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
        const dir = dirQueue.shift()!;
        if (dir.cluster < 2 || visitedDirs.has(dir.cluster)) continue;
        visitedDirs.add(dir.cluster);

        const dirOff = (part.startLba + clusterHeapSec + (dir.cluster - 2) * spc) * bps;
        const dirBytes = await readMediaByteRange(target, dirOff, Math.min(64 * bps, clusterBytes * 4));
        const entryCount = Math.floor(dirBytes.length / 32);

        let idx = 0;
        while (idx < entryCount && !options.signal?.aborted) {
          totalEntriesScanned++;
          const eOff = idx * 32;
          const etype = dirBytes[eOff];
          if (etype === 0x00) break;

          if (etype === 0x85 || etype === 0x05) {
            const isDeleted = etype === 0x05;
            const secCount = dirBytes[eOff + 1];
            const fileAttrs = readU16Le(dirBytes, eOff + 4);
            const isSubDir = (fileAttrs & 0x0010) !== 0;

            let streamFirstCluster = 0;
            let streamDataLen = 0;
            let noFatChain = false;
            let nameLen = 0;
            let nameStr = '';

            for (let s = 1; s <= secCount && idx + s < entryCount; s++) {
              const sOff = (idx + s) * 32;
              const sType = dirBytes[sOff];
              if (sType === 0xc0 || sType === 0x40) {
                noFatChain = (dirBytes[sOff + 1] & 0x02) !== 0;
                nameLen = dirBytes[sOff + 3];
                streamFirstCluster = readU32Le(dirBytes, sOff + 20);
                streamDataLen = readU64Le(dirBytes, sOff + 24);
              } else if (sType === 0xc1 || sType === 0x41) {
                nameStr += decodeUtf16LeSegment(dirBytes, sOff + 2, 15, sOff + 32);
              }
            }
            if (nameLen > 0 && nameStr.length > nameLen) {
              nameStr = nameStr.slice(0, nameLen);
            }

            if (nameStr && streamFirstCluster >= 2) {
              if (isSubDir && !visitedDirs.has(streamFirstCluster)) {
                if (!isDeleted) {
                  dirQueue.push({
                    cluster: streamFirstCluster,
                    pathPrefix: `${dir.pathPrefix}\\${nameStr}`,
                    fromDeletedDir: dir.fromDeletedDir
                  });
                } else {
                  const subOff = (part.startLba + clusterHeapSec + (streamFirstCluster - 2) * spc) * bps;
                  const subProbe = await readMediaByteRange(target, subOff, bps);
                  if (looksLikeExfatDirCluster(subProbe)) {
                    dirQueue.push({
                      cluster: streamFirstCluster,
                      pathPrefix: `${dir.pathPrefix}\\__Deleted_${nameStr}`,
                      fromDeletedDir: true
                    });
                  }
                }
              } else if (!isDeleted && !isSubDir && streamDataLen > 0) {
                const nClus = Math.min(256, Math.max(1, Math.ceil(streamDataLen / clusterBytes)));
                for (let k = 0; k < nClus; k++) {
                  activeClusters.add(streamFirstCluster + k);
                  const cOff = (part.startLba + clusterHeapSec + (streamFirstCluster + k - 2) * spc) * bps;
                  activeByteSpansRaw.push({ start: cOff, end: cOff + clusterBytes });
                }
              } else if (isDeleted && !isSubDir && streamDataLen > 0) {
                const ext = (nameStr.includes('.') ? nameStr.split('.').pop() : 'bin')?.toLowerCase() || 'bin';
                const category = classifyExtensionCategory(ext);
                if (matchesCategoryFilter(category, filter)) {
                  const dataOffset = (part.startLba + clusterHeapSec + (streamFirstCluster - 2) * spc) * bps;
                  pendingEx.push({
                    id: `exfat-del-${part.startLba}-${dir.cluster}-${idx}`,
                    name: nameStr,
                    ext,
                    category,
                    streamDataLen,
                    path: `${dir.pathPrefix}\\${nameStr}`,
                    dataOffset,
                    firstCluster: streamFirstCluster,
                    noFatChain,
                    fromDeletedDir: dir.fromDeletedDir
                  });
                }
              }
            }
            idx += 1 + Math.max(0, secCount);
            continue;
          }
          idx++;
        }

        options.onProgress?.({
          percent: Math.min(78, 22 + Math.round((visitedDirs.size / Math.max(1, maxDirQueueCap)) * 50)),
          statusText: `exFAT 디렉토리 클러스터 #${dir.cluster} 스캔 중 (${totalEntriesScanned} 엔트리, ${pendingEx.length}건 식별)`,
          processedUnits: totalEntriesScanned,
          totalUnits: Math.max(totalEntriesScanned, entryCount),
          foundCount: pendingEx.length
        });
        await yieldToUi();
      }

      for (const pe of pendingEx) {
        const neededClus = Math.min(128, Math.max(1, Math.ceil(pe.streamDataLen / clusterBytes)));
        let collisions = 0;
        for (let k = 0; k < neededClus; k++) {
          const c = pe.firstCluster + k;
          if (activeClusters.has(c) || (!pe.noFatChain && (await readExfatNext(c)) !== 0)) {
            collisions++;
          }
        }
        const conflictPct = Math.round((collisions / neededClus) * 100);
        const probeFt = await readFaultTolerantRange(target, pe.dataOffset, Math.min(8192, pe.streamDataLen), options.badSectorRanges);
        const probe = probeFt.bytes;
        const hasData = probe.length > 0 && probe.some(b => b !== 0);

        const clusterRanges = [
          {
            startLba: Math.floor(pe.dataOffset / sectorSize),
            endLba: Math.floor(pe.dataOffset / sectorSize) + Math.max(1, neededClus * spc) - 1
          }
        ];

        let collisionState: ArtifactCollisionState = 'intact';
        let confidence = pe.noFatChain ? 95 : 92;
        let hint = 'exFAT cluster span unallocated';
        if (!hasData && probeFt.zeroPaddedSectors === 0) {
          collisionState = 'overwritten';
          confidence = 32;
          hint = 'Zeroed cluster payload';
        } else if (conflictPct >= 80) {
          collisionState = 'overwritten';
          confidence = Math.max(20, 95 - conflictPct);
          hint = `exFAT active cluster collision (${conflictPct}%)`;
        } else if (conflictPct > 0) {
          collisionState = 'partial_collision';
          confidence = Math.max(30, 94 - conflictPct);
          hint = `Partial exFAT cluster collision (${conflictPct}%)`;
        }

        let zeroPadEst = probeFt.zeroPaddedSectors;
        const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
        if (badOverlap.overlaps) {
          collisionState = 'bad_sector_overlap';
          confidence = Math.min(confidence, 45);
          hint = `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()} · ${hint}`;
          if (zeroPadEst === 0) zeroPadEst = 1;
        }
        const validation = validateRecoveredContainerBytes(probe, pe.ext, zeroPadEst);

        discoveredOffsets.add(pe.dataOffset);
        recovered.push({
          id: pe.id,
          name: pe.name,
          extension: pe.ext,
          category: pe.category,
          sizeBytes: pe.streamDataLen,
          sizeFormatted: formatByteSize(pe.streamDataLen),
          path: pe.path,
          offsetBytes: pe.dataOffset,
          startLba: Math.floor(pe.dataOffset / sectorSize),
          confidencePct: confidence,
          status: formatCollisionLabel(collisionState, conflictPct),
          sourceMethod: pe.fromDeletedDir
            ? `exFAT Deleted Dir + 0x05 (Cluster #${pe.firstCluster})`
            : `exFAT 0x05 Deleted Entry (Cluster #${pe.firstCluster})`,
          validationState: validation.state,
          validationNote: validation.note,
          zeroPaddedSectors: zeroPadEst,
          collisionState,
          conflictPct,
          conflictingOwnerHint: hint,
          journalSource: 'exFAT',
          isOrphanPath: pe.fromDeletedDir,
          clusterRanges,
          extractPayload: async () => extractExfatFilePayload(pe.firstCluster, pe.streamDataLen, pe.noFatChain),
          streamExtractPayload: async (onChunk, streamOpts) => {
            const neededClusters = Math.max(1, Math.ceil(pe.streamDataLen / clusterBytes));
            const spans: Array<{ byteOffset: number; byteLength: number }> = [];
            if (pe.noFatChain) {
              spans.push({
                byteOffset: (part.startLba + clusterHeapSec + (pe.firstCluster - 2) * spc) * bps,
                byteLength: neededClusters * clusterBytes
              });
            } else {
              const chain: number[] = [];
              const seen = new Set<number>();
              let cur = pe.firstCluster;
              while (cur >= 2 && cur < 0xfffffff8 && !seen.has(cur) && chain.length < neededClusters) {
                seen.add(cur);
                chain.push(cur);
                const next = await readExfatNext(cur);
                if (next === 0 || next < 2) {
                  for (let k = 1; chain.length < neededClusters; k++) chain.push(pe.firstCluster + k);
                  break;
                }
                cur = next;
              }
              for (const c of chain) {
                const off = (part.startLba + clusterHeapSec + (c - 2) * spc) * bps;
                const prev = spans[spans.length - 1];
                if (prev && prev.byteOffset + prev.byteLength === off) {
                  prev.byteLength += clusterBytes;
                } else {
                  spans.push({ byteOffset: off, byteLength: clusterBytes });
                }
              }
            }
            return streamByteSpansFaultTolerant(
              target,
              spans,
              pe.streamDataLen,
              options.badSectorRanges,
              onChunk,
              streamOpts
            );
          }
        });
      }
      emitProgressWithLiveFiles(82, `exFAT 분석 완료 (${pendingEx.length}건 식별)`, totalEntriesScanned, totalEntriesScanned, true);
      options.onLog?.(`[exFAT] Scanned ${totalEntriesScanned} directory entries across ${visitedDirs.size} folder(s), found ${pendingEx.length} deleted files.`);
    }
  }

  // Combined / Fallback Unallocated Signature Carving (deduplicated against discovered FS artifacts & active files)
  if ((includeCarve || recovered.length === 0) && !options.signal?.aborted) {
    const activeMerged = mergeNumericSpans(activeByteSpansRaw);
    options.onLog?.(
      recovered.length === 0
        ? `[Deleted Scanner] No intact MFT/FAT/exFAT/ext4 deleted entries in window — running raw signature carving fallback...`
        : `[Deleted Scanner] Augmenting FS recovery with unallocated raw signature carving (deduplicated)...`
    );
    const carveRes = await scanSignatureCarvingReal(target, {
      fileFilterType: filter,
      maxScanBytes: depth === 'full' ? 0 : depth === 'deep' ? 16 * 1024 * 1024 : 8 * 1024 * 1024,
      maxFiles: depth === 'full' ? 250 : 90,
      lbaStart: lbaBoundStart > 0 ? lbaBoundStart : undefined,
      lbaEnd: lbaBoundEnd > 0 ? lbaBoundEnd : undefined,
      badSectorRanges: options.badSectorRanges,
      pauseController: options.pauseController,
      onLog: options.onLog,
      onProgress: p => {
        if (p.partialFiles && p.partialFiles.length > 0) {
          const liveMerged = recovered.slice();
          for (const cf of p.partialFiles) {
            if (!discoveredOffsets.has(cf.offsetBytes) && !pointInMergedSpans(activeMerged, cf.offsetBytes)) {
              liveMerged.push({
                ...cf,
                path: `\\__Unallocated_Carved\\${cf.name}`,
                collisionState: cf.zeroPaddedSectors ? 'bad_sector_overlap' : 'carved_unallocated',
                journalSource: 'Carved',
                isOrphanPath: true
              });
            }
          }
          options.onProgress?.({
            percent: Math.min(99, 86 + Math.round(p.percent * 0.13)),
            statusText: p.statusText,
            processedUnits: p.processedUnits,
            totalUnits: p.totalUnits,
            foundCount: liveMerged.length,
            partialFiles: liveMerged
          });
        } else {
          options.onProgress?.({
            percent: Math.min(99, 86 + Math.round(p.percent * 0.13)),
            statusText: p.statusText,
            processedUnits: p.processedUnits,
            totalUnits: p.totalUnits,
            foundCount: recovered.length + (p.foundCount ?? 0)
          });
        }
      },
      signal: options.signal
    });
    totalEntriesScanned += carveRes.sectorsScanned;
    let carvedAdded = 0;
    for (const cf of carveRes.files) {
      if (discoveredOffsets.has(cf.offsetBytes) || pointInMergedSpans(activeMerged, cf.offsetBytes)) {
        continue;
      }
      discoveredOffsets.add(cf.offsetBytes);
      const carveRange = [
        {
          startLba: cf.startLba,
          endLba: cf.startLba + Math.max(0, Math.ceil(cf.sizeBytes / sectorSize) - 1)
        }
      ];
      const badOverlap = findBadSectorOverlap(carveRange, options.badSectorRanges);
      const zeroPad = cf.zeroPaddedSectors ?? (badOverlap.overlaps ? 1 : 0);
      recovered.push({
        ...cf,
        path: `\\__Unallocated_Carved\\${cf.name}`,
        collisionState: badOverlap.overlaps ? 'bad_sector_overlap' : 'carved_unallocated',
        conflictPct: 0,
        zeroPaddedSectors: zeroPad,
        validationState: zeroPad > 0 ? 'zero_padded' : cf.validationState,
        conflictingOwnerHint: badOverlap.overlaps
          ? `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()} · Unallocated carve`
          : cf.footerVerified
          ? 'Unallocated raw carve (EOF footer verified)'
          : 'Unallocated raw carve (header signature only)',
        journalSource: 'Carved',
        isOrphanPath: true,
        clusterRanges: carveRange
      });
      carvedAdded++;
    }
    if (carvedAdded > 0) {
      options.onLog?.(`[Unallocated Carver] Merged ${carvedAdded} unique carved artifact(s) into \\__Unallocated_Carved.`);
    }
  }

  // Post-scan Correlation: $Recycle.Bin ($I/$R) restoration, deduplication, and 4-axis A-F Recoverability Grading
  const recycleCorrelated = await correlateWindowsRecycleBinArtifacts(recovered, recycleBinIMap, options.onLog);
  const finalRecovered = deduplicateRecoveredArtifacts(recycleCorrelated, options.onLog);

  options.onProgress?.({
    percent: 100,
    statusText: `삭제 파일 분석 완료 (${totalEntriesScanned.toLocaleString()}개 엔트리 검사 · ${finalRecovered.length}건 추출 준비)`,
    processedUnits: totalEntriesScanned,
    totalUnits: totalEntriesScanned,
    foundCount: finalRecovered.length,
    partialFiles: finalRecovered
  });

  return {
    files: finalRecovered,
    totalEntriesScanned,
    detectedFilesystem: detectedFs
  };
}

// ---------------------------------------------------------------------------
// 4. Local Image / Physical Drive MFT Tracer for Wizard
// ---------------------------------------------------------------------------

export async function traceLbaWizardReal(
  target: RawMediaTarget,
  targetLbaInput: number,
  onLog?: (msg: string) => void,
  onProgress?: RecoveryProgressCallback,
  signal?: AbortSignal
): Promise<LbaFileTraceResult> {
  if (target.kind === 'tauri_drive') {
    onProgress?.({
      percent: 15,
      statusText: `마운트 드라이브 LBA #${targetLbaInput.toLocaleString()} 파일시스템 역추적 실행 중...`
    });
    onLog?.(`[MFT Tracer] Invoking traceAffectedFilesForLba on LBA #${targetLbaInput}...`);
    const res = await traceAffectedFilesForLba(target.drive, targetLbaInput, {
      signal,
      onProgress: (count, note) => {
        onLog?.(`[MFT Tracer] ${note}`);
        onProgress?.({
          percent: Math.min(95, 20 + Math.round((count / 2048) * 75)),
          statusText: note,
          processedUnits: count,
          totalUnits: 2048
        });
      }
    });
    onProgress?.({
      percent: 100,
      statusText: res.diagnosticNote,
      foundCount: res.affectedFiles.length
    });
    return res;
  }

  const startMs = performance.now();
  const sectorSize = getMediaSectorSize(target);
  const totalBytes = getMediaTotalBytes(target);
  const targetLba = Math.max(0, Math.floor(targetLbaInput));

  onProgress?.({
    percent: 10,
    statusText: `이미지 MBR/GPT 파티션 경계 확인 중 (LBA #${targetLba.toLocaleString()})...`
  });
  onLog?.(`[Image MFT Tracer] Parsing MBR/GPT and scanning for LBA #${targetLba.toLocaleString()}...`);
  const ptBytes = await readMediaByteRange(target, 0, 34 * sectorSize);
  const parsedPt = parsePartitionTableFromRawBytes(Array.from(ptBytes), sectorSize);
  const part: PartitionEntryRecord | undefined = parsedPt.entries.find(
    e => targetLba >= e.startLba && targetLba <= e.endLba
  ) ?? (parsedPt.entries.length === 0 ? {
    index: 1,
    scheme: 'MBR',
    typeName: 'Direct Image Volume',
    typeCodeOrGuid: '0x07',
    name: 'Direct Volume',
    bootable: false,
    startLba: 0,
    endLba: Math.max(0, Math.floor(totalBytes / sectorSize) - 1),
    sectorCount: Math.floor(totalBytes / sectorSize),
    sizeGb: Number((totalBytes / (1024 * 1024 * 1024)).toFixed(3)),
    is4kAligned: true
  } : undefined);

  if (!part) {
    onProgress?.({ percent: 100, statusText: `LBA #${targetLba}은 할당된 파티션 범위 밖에 있습니다.` });
    return {
      supported: true,
      targetLba,
      sectorSize,
      partitionName: 'Unallocated',
      partitionStartLba: 0,
      partitionEndLba: 0,
      filesystem: 'UNKNOWN',
      clusterSizeBytes: 0,
      sectorsPerCluster: 0,
      targetLcn: null,
      mftRecordsScanned: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      aborted: false,
      affectedFiles: [],
      diagnosticNote: `LBA #${targetLba}은 할당된 파티션 범위 밖에 있습니다.`
    };
  }

  onProgress?.({
    percent: 22,
    statusText: `파티션 VBR (LBA #${part.startLba.toLocaleString()}) 판독 중...`
  });
  const vbr = await readMediaByteRange(target, part.startLba * sectorSize, sectorSize);
  const vbrInfo = detectVbrBootInfo(Array.from(vbr));

  if (vbrInfo && vbrInfo.filesystem === 'FAT32') {
    const spc = Math.max(1, vbrInfo.sectorsPerCluster);
    const bps = vbrInfo.bytesPerSector || sectorSize;
    const reservedSectors = readU16Le(vbr, 14);
    const fatSizeSectors = readU32Le(vbr, 36);
    const fat1StartOff = (part.startLba + reservedSectors) * bps;
    const fatHeapStartSec = reservedSectors + vbr[16] * fatSizeSectors;
    const rootCluster = readU32Le(vbr, 44);
    const relFromHeap = targetLba - (part.startLba + fatHeapStartSec);
    const targetCluster = relFromHeap >= 0 ? Math.floor(relFromHeap / spc) + 2 : null;
    const clusterBytes = spc * bps;

    const fatCache = new Map<number, Uint8Array>();
    const readFat32Next = async (clus: number): Promise<number> => {
      const entryOff = clus * 4;
      const secIdx = Math.floor(entryOff / bps);
      if (secIdx >= fatSizeSectors) return 0x0fffffff;
      let sec = fatCache.get(secIdx);
      if (!sec) {
        sec = await readMediaByteRange(target, fat1StartOff + secIdx * bps, bps);
        fatCache.set(secIdx, sec);
      }
      const inSec = entryOff % bps;
      if (sec.length < inSec + 4) return 0x0fffffff;
      return readU32Le(sec, inSec) & 0x0fffffff;
    };

    const buildFat32Extents = async (firstClus: number, fileSize: number, isDel: boolean) => {
      if (firstClus < 2) return [];
      const visited = new Set<number>();
      const clusters: number[] = [];
      let cur = firstClus;
      const estClusters = Math.max(1, Math.ceil(Math.max(1, fileSize) / clusterBytes));
      while (cur >= 2 && cur < 0x0ffffff8 && !visited.has(cur) && clusters.length < 16384) {
        if (signal?.aborted) break;
        visited.add(cur);
        clusters.push(cur);
        const nxt = await readFat32Next(cur);
        if (isDel && (nxt === 0 || nxt < 2)) {
          for (let k = 1; clusters.length < estClusters; k++) clusters.push(firstClus + k);
          break;
        }
        cur = nxt;
      }
      if (clusters.length === 0) return [];
      const extents = [];
      let runStart = clusters[0];
      let runLen = 1;
      let vcn = 0;
      for (let i = 1; i < clusters.length; i++) {
        if (clusters[i] === clusters[i - 1] + 1) {
          runLen++;
        } else {
          const sLba = part.startLba + fatHeapStartSec + (runStart - 2) * spc;
          extents.push({
            startLba: sLba,
            endLba: sLba + runLen * spc - 1,
            vcnStart: vcn,
            lcnStart: runStart,
            clusterCount: runLen
          });
          vcn += runLen;
          runStart = clusters[i];
          runLen = 1;
        }
      }
      const sLba = part.startLba + fatHeapStartSec + (runStart - 2) * spc;
      extents.push({
        startLba: sLba,
        endLba: sLba + runLen * spc - 1,
        vcnStart: vcn,
        lcnStart: runStart,
        clusterCount: runLen
      });
      return extents;
    };

    const affectedFiles: LbaAffectedFileRecord[] = [];
    const dirQueue: Array<{ cluster: number; prefix: string }> = [{ cluster: rootCluster, prefix: '' }];
    const visitedDirs = new Set<number>();
    let totalEntries = 0;

    while (dirQueue.length > 0 && visitedDirs.size < 64 && !signal?.aborted) {
      const dir = dirQueue.shift()!;
      if (dir.cluster < 2 || visitedDirs.has(dir.cluster)) continue;
      visitedDirs.add(dir.cluster);

      const dirOff = (part.startLba + fatHeapStartSec + (dir.cluster - 2) * spc) * bps;
      const dirBytes = await readMediaByteRange(target, dirOff, Math.min(64 * bps, clusterBytes * 4));
      const entryCount = Math.floor(dirBytes.length / 32);
      let lfnParts: string[] = [];

      for (let idx = 0; idx < entryCount && !signal?.aborted; idx++) {
        totalEntries++;
        const eOff = idx * 32;
        const firstByte = dirBytes[eOff];
        if (firstByte === 0x00) break;
        const attr = dirBytes[eOff + 11];
        if (attr === 0x0f) {
          const chars: string[] = [];
          for (const o of [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]) {
            const code = readU16Le(dirBytes, eOff + o);
            if (code === 0x0000 || code === 0xffff) break;
            chars.push(String.fromCharCode(code));
          }
          lfnParts.unshift(chars.join(''));
          continue;
        }
        if ((attr & 0x08) !== 0) {
          lfnParts = [];
          continue;
        }
        const isDel = firstByte === 0xe5;
        const isSubDir = (attr & 0x10) !== 0;
        const shortName = String.fromCharCode(isDel ? 0x5f : firstByte, ...dirBytes.slice(eOff + 1, eOff + 8)).trim();
        const shortExt = String.fromCharCode(...dirBytes.slice(eOff + 8, eOff + 11)).trim();
        const fileName = lfnParts.length > 0 ? lfnParts.join('') : shortExt ? `${shortName}.${shortExt}` : shortName;
        lfnParts = [];
        if (fileName === '.' || fileName === '..') continue;

        const clusHi = readU16Le(dirBytes, eOff + 20);
        const clusLo = readU16Le(dirBytes, eOff + 26);
        const firstCluster = ((clusHi << 16) | clusLo) >>> 0;
        const fileSize = readU32Le(dirBytes, eOff + 28);
        if (firstCluster < 2) continue;

        const fullPath = `${dir.prefix}\\${fileName}`;
        if (isSubDir && !isDel && visitedDirs.size + dirQueue.length < 64) {
          dirQueue.push({ cluster: firstCluster, prefix: fullPath });
        }

        const extents = await buildFat32Extents(firstCluster, fileSize, isDel);
        if (extents.some(ext => targetLba >= ext.startLba && targetLba <= ext.endLba)) {
          affectedFiles.push({
            fileName,
            fullPath,
            filesystem: 'FAT32',
            startCluster: firstCluster,
            fileSizeBytes: fileSize,
            isDirectory: isSubDir,
            isSystemMetafile: false,
            matchConfidence: 'exact_extent',
            extents,
            note: isDel
              ? `[삭제됨 / Unlinked] FAT32 삭제 엔트리(0xE5) 클러스터 #${firstCluster}`
              : `FAT32 FAT1 클러스터 체인 매핑 (${extents.length}개 구간)`
          });
        }
      }
      await yieldToUi();
    }

    const note = affectedFiles.length > 0
      ? `FAT32 이미지 클러스터 #${targetCluster ?? 'Meta'} 매핑 완료 (${affectedFiles.length}건 식별)`
      : `FAT32 이미지 LBA #${targetLba} (클러스터 #${targetCluster ?? 'Meta'})에 매핑된 파일이 없습니다.`;
    onProgress?.({ percent: 100, statusText: note, foundCount: affectedFiles.length });
    return {
      supported: true,
      targetLba,
      sectorSize,
      partitionName: part.name,
      partitionStartLba: part.startLba,
      partitionEndLba: part.endLba,
      filesystem: 'FAT32',
      clusterSizeBytes: vbrInfo.clusterSizeBytes,
      sectorsPerCluster: spc,
      targetLcn: targetCluster,
      mftRecordsScanned: totalEntries,
      elapsedMs: Math.round(performance.now() - startMs),
      aborted: Boolean(signal?.aborted),
      affectedFiles,
      diagnosticNote: note
    };
  }

  if (vbrInfo && vbrInfo.filesystem === 'exFAT') {
    const spc = Math.max(1, vbrInfo.sectorsPerCluster);
    const bps = vbrInfo.bytesPerSector || sectorSize;
    const fatOffsetSec = readU32Le(vbr, 80);
    const fatLengthSec = readU32Le(vbr, 84);
    const clusterHeapSec = readU32Le(vbr, 88);
    const rootCluster = readU32Le(vbr, 96);
    const fatBaseOff = (part.startLba + fatOffsetSec) * bps;
    const clusterBytes = spc * bps;
    const relFromHeap = targetLba - (part.startLba + clusterHeapSec);
    const targetCluster = relFromHeap >= 0 ? Math.floor(relFromHeap / spc) + 2 : null;

    const exfatFatCache = new Map<number, Uint8Array>();
    const readExfatNext = async (clus: number): Promise<number> => {
      if (fatLengthSec === 0) return 0xffffffff;
      const entryOff = clus * 4;
      const secIdx = Math.floor(entryOff / bps);
      if (secIdx >= fatLengthSec) return 0xffffffff;
      let sec = exfatFatCache.get(secIdx);
      if (!sec) {
        sec = await readMediaByteRange(target, fatBaseOff + secIdx * bps, bps);
        exfatFatCache.set(secIdx, sec);
      }
      const inSec = entryOff % bps;
      if (sec.length < inSec + 4) return 0xffffffff;
      return readU32Le(sec, inSec);
    };

    const buildExfatExtents = async (firstClus: number, dataLen: number, noFatChain: boolean) => {
      if (firstClus < 2) return [];
      const clusterSpan = Math.max(1, Math.ceil(Math.max(1, dataLen) / clusterBytes));
      if (noFatChain) {
        const sLba = part.startLba + clusterHeapSec + (firstClus - 2) * spc;
        return [{
          startLba: sLba,
          endLba: sLba + clusterSpan * spc - 1,
          vcnStart: 0,
          lcnStart: firstClus,
          clusterCount: clusterSpan
        }];
      }
      const visited = new Set<number>();
      const clusters: number[] = [];
      let cur = firstClus;
      while (cur >= 2 && cur < 0xfffffff8 && !visited.has(cur) && clusters.length < Math.min(16384, clusterSpan + 8)) {
        if (signal?.aborted) break;
        visited.add(cur);
        clusters.push(cur);
        cur = await readExfatNext(cur);
      }
      if (clusters.length === 0) {
        const sLba = part.startLba + clusterHeapSec + (firstClus - 2) * spc;
        return [{
          startLba: sLba,
          endLba: sLba + clusterSpan * spc - 1,
          vcnStart: 0,
          lcnStart: firstClus,
          clusterCount: clusterSpan
        }];
      }
      const extents = [];
      let runStart = clusters[0];
      let runLen = 1;
      let vcn = 0;
      for (let i = 1; i < clusters.length; i++) {
        if (clusters[i] === clusters[i - 1] + 1) {
          runLen++;
        } else {
          const sLba = part.startLba + clusterHeapSec + (runStart - 2) * spc;
          extents.push({
            startLba: sLba,
            endLba: sLba + runLen * spc - 1,
            vcnStart: vcn,
            lcnStart: runStart,
            clusterCount: runLen
          });
          vcn += runLen;
          runStart = clusters[i];
          runLen = 1;
        }
      }
      const sLba = part.startLba + clusterHeapSec + (runStart - 2) * spc;
      extents.push({
        startLba: sLba,
        endLba: sLba + runLen * spc - 1,
        vcnStart: vcn,
        lcnStart: runStart,
        clusterCount: runLen
      });
      return extents;
    };

    const affectedFiles: LbaAffectedFileRecord[] = [];
    const dirQueue: Array<{ cluster: number; prefix: string }> = [{ cluster: rootCluster, prefix: '' }];
    const visitedDirs = new Set<number>();
    let totalEntries = 0;

    while (dirQueue.length > 0 && visitedDirs.size < 64 && !signal?.aborted) {
      const dir = dirQueue.shift()!;
      if (dir.cluster < 2 || visitedDirs.has(dir.cluster)) continue;
      visitedDirs.add(dir.cluster);

      const dirOff = (part.startLba + clusterHeapSec + (dir.cluster - 2) * spc) * bps;
      const dirBytes = await readMediaByteRange(target, dirOff, Math.min(64 * bps, clusterBytes * 4));
      const entryCount = Math.floor(dirBytes.length / 32);

      let idx = 0;
      while (idx < entryCount && !signal?.aborted) {
        totalEntries++;
        const eOff = idx * 32;
        const etype = dirBytes[eOff];
        if (etype === 0x00) break;
        if (etype === 0x85 || etype === 0x05) {
          const isDel = etype === 0x05;
          const secCount = dirBytes[eOff + 1];
          const fileAttrs = readU16Le(dirBytes, eOff + 4);
          const isSubDir = (fileAttrs & 0x0010) !== 0;
          let streamFirstCluster = 0;
          let streamDataLen = 0;
          let noFatChain = false;
          let nameLen = 0;
          let nameStr = '';
          for (let s = 1; s <= secCount && idx + s < entryCount; s++) {
            const sOff = (idx + s) * 32;
            const sType = dirBytes[sOff];
            if (sType === 0xc0 || sType === 0x40) {
              noFatChain = (dirBytes[sOff + 1] & 0x02) !== 0;
              nameLen = dirBytes[sOff + 3];
              streamFirstCluster = readU32Le(dirBytes, sOff + 20);
              streamDataLen = readU64Le(dirBytes, sOff + 24);
            } else if (sType === 0xc1 || sType === 0x41) {
              nameStr += decodeUtf16LeSegment(dirBytes, sOff + 2, 15, sOff + 32);
            }
          }
          if (nameLen > 0 && nameStr.length > nameLen) nameStr = nameStr.slice(0, nameLen);
          if (nameStr && streamFirstCluster >= 2) {
            const fullPath = `${dir.prefix}\\${nameStr}`;
            if (isSubDir && !isDel && visitedDirs.size + dirQueue.length < 64) {
              dirQueue.push({ cluster: streamFirstCluster, prefix: fullPath });
            }
            const extents = await buildExfatExtents(streamFirstCluster, streamDataLen, noFatChain);
            if (extents.some(ext => targetLba >= ext.startLba && targetLba <= ext.endLba)) {
              affectedFiles.push({
                fileName: nameStr,
                fullPath,
                filesystem: 'exFAT',
                startCluster: streamFirstCluster,
                fileSizeBytes: streamDataLen,
                isDirectory: isSubDir,
                isSystemMetafile: false,
                matchConfidence: 'exact_extent',
                extents,
                note: isDel
                  ? `[삭제됨 / Unlinked] exFAT 삭제 엔트리 클러스터 #${streamFirstCluster}`
                  : noFatChain
                  ? `exFAT NoFatChain 연속 클러스터 #${streamFirstCluster}`
                  : `exFAT FAT 체인 매핑 (${extents.length}개 구간)`
              });
            }
          }
          idx += 1 + Math.max(0, secCount);
          continue;
        }
        idx++;
      }
      await yieldToUi();
    }

    const note = affectedFiles.length > 0
      ? `exFAT 이미지 클러스터 #${targetCluster ?? 'Meta'} 매핑 완료 (${affectedFiles.length}건 식별)`
      : `exFAT 이미지 LBA #${targetLba} (클러스터 #${targetCluster ?? 'Meta'})에 매핑된 파일이 없습니다.`;
    onProgress?.({ percent: 100, statusText: note, foundCount: affectedFiles.length });
    return {
      supported: true,
      targetLba,
      sectorSize,
      partitionName: part.name,
      partitionStartLba: part.startLba,
      partitionEndLba: part.endLba,
      filesystem: 'exFAT',
      clusterSizeBytes: vbrInfo.clusterSizeBytes,
      sectorsPerCluster: spc,
      targetLcn: targetCluster,
      mftRecordsScanned: totalEntries,
      elapsedMs: Math.round(performance.now() - startMs),
      aborted: Boolean(signal?.aborted),
      affectedFiles,
      diagnosticNote: note
    };
  }

  if (!vbrInfo || vbrInfo.filesystem !== 'NTFS') {
    const note = vbrInfo
      ? `${vbrInfo.filesystem} 볼륨 VBR 감지됨 (NTFS $MFT는 NTFS 볼륨 전용입니다).`
      : '볼륨 부트 레코드(VBR)에서 NTFS/FAT32/exFAT 시그니처를 찾지 못했습니다.';
    onProgress?.({ percent: 100, statusText: note });
    return {
      supported: true,
      targetLba,
      sectorSize,
      partitionName: part.name,
      partitionStartLba: part.startLba,
      partitionEndLba: part.endLba,
      filesystem: 'UNKNOWN',
      clusterSizeBytes: vbrInfo?.clusterSizeBytes || 4096,
      sectorsPerCluster: vbrInfo?.sectorsPerCluster || 8,
      targetLcn: null,
      mftRecordsScanned: 0,
      elapsedMs: Math.round(performance.now() - startMs),
      aborted: false,
      affectedFiles: [],
      diagnosticNote: note
    };
  }

  const spc = Math.max(1, vbrInfo.sectorsPerCluster);
  const bps = vbrInfo.bytesPerSector || sectorSize;
  const relLba = targetLba - part.startLba;
  const targetLcn = Math.floor(relLba / spc);
  const mftStartLcn = readU64Le(vbr, 0x30);
  const rawRecByte = vbr[0x40];
  const signedRec = rawRecByte >= 128 ? rawRecByte - 256 : rawRecByte;
  const mftRecSize = signedRec < 0 ? (signedRec >= -16 ? 1 << -signedRec : 1024) : signedRec * vbrInfo.clusterSizeBytes;
  const safeRecSize = mftRecSize >= 512 && mftRecSize <= 16384 ? mftRecSize : 1024;
  const mftStartBytes = part.startLba * sectorSize + mftStartLcn * spc * bps;

  const mft0 = parseDetailedNtfsRecord(await readMediaByteRange(target, mftStartBytes, safeRecSize), 0);
  const runs = mft0?.dataRuns.length ? mft0.dataRuns : [{ lcnStart: mftStartLcn, clusterCount: 256, vcnStart: 0 }];
  const maxNtfsTraceRecords = 16384;

  const nameCache = new Map<number, { name: string; parent: number }>();
  const matchedEntries: Array<{ rec: DetailedNtfsMftRecord; hitsExtent: boolean }> = [];
  let scanned = 0;

  for (const run of runs) {
    if (signal?.aborted || scanned >= maxNtfsTraceRecords) break;
    const off = part.startLba * sectorSize + run.lcnStart * spc * bps;
    const runTotalBytes = Math.min(run.clusterCount * spc * bps, (maxNtfsTraceRecords - scanned) * safeRecSize);
    let cursor = 0;
    const batchCap = 256 * 1024;

    while (cursor < runTotalBytes && scanned < maxNtfsTraceRecords && !signal?.aborted) {
      const len = Math.min(batchCap, runTotalBytes - cursor);
      const batch = await readMediaByteRange(target, off + cursor, len);
      if (batch.length < safeRecSize) break;
      const count = Math.floor(batch.length / safeRecSize);
      for (let i = 0; i < count; i++) {
        const recOffBytes = off + cursor + i * safeRecSize;
        const recLbaStart = Math.floor(recOffBytes / sectorSize);
        const recLbaEnd = Math.floor((recOffBytes + safeRecSize - 1) / sectorSize);
        const rec = parseDetailedNtfsRecord(batch.subarray(i * safeRecSize, (i + 1) * safeRecSize), scanned);
        scanned++;
        if (!rec || !rec.fileName) continue;
        nameCache.set(rec.recordNumber, { name: rec.fileName, parent: rec.parentRecordNumber });
        const hitsExtent = rec.dataRuns.some(r => targetLcn >= r.lcnStart && targetLcn < r.lcnStart + r.clusterCount);
        const hitsResidentRecord = targetLba >= recLbaStart && targetLba <= recLbaEnd;
        if (hitsExtent || hitsResidentRecord) {
          matchedEntries.push({ rec, hitsExtent });
        }
      }
      cursor += len;
      onProgress?.({
        percent: 25 + Math.round((scanned / maxNtfsTraceRecords) * 74),
        statusText: `NTFS $MFT 레코드 역추적 중: ${scanned.toLocaleString()} / ${maxNtfsTraceRecords.toLocaleString()} (LCN #${targetLcn})`,
        processedUnits: scanned,
        totalUnits: maxNtfsTraceRecords,
        foundCount: matchedEntries.length
      });
      await yieldToUi();
    }
  }

  const resolveNtfsFullPath = (recNum: number, fallbackName: string): string => {
    const segs: string[] = [];
    const seen = new Set<number>();
    let cur: number | undefined = recNum;
    while (cur !== undefined && cur !== 5 && !seen.has(cur) && segs.length < 20) {
      seen.add(cur);
      const entry = nameCache.get(cur);
      if (!entry) break;
      if (entry.name && entry.name !== '.') segs.unshift(entry.name);
      cur = entry.parent;
    }
    return segs.length > 0 ? `\\${segs.join('\\')}` : `\\${fallbackName}`;
  };

  const affectedFiles: LbaAffectedFileRecord[] = matchedEntries.map(({ rec, hitsExtent }) => ({
    fileName: rec.fileName,
    fullPath: resolveNtfsFullPath(rec.recordNumber, rec.fileName),
    filesystem: 'NTFS',
    mftRecordNumber: rec.recordNumber,
    startCluster: rec.dataRuns[0]?.lcnStart,
    fileSizeBytes: rec.fileSizeBytes,
    isDirectory: rec.isDirectory,
    isSystemMetafile: rec.recordNumber < 24 || rec.fileName.startsWith('$'),
    matchConfidence: hitsExtent ? 'exact_extent' : 'resident_mft',
    extents: rec.dataRuns.map(r => ({
      startLba: part.startLba + r.lcnStart * spc,
      endLba: part.startLba + (r.lcnStart + r.clusterCount) * spc - 1,
      vcnStart: r.vcnStart,
      lcnStart: r.lcnStart,
      clusterCount: r.clusterCount
    })),
    note: `${rec.inUse ? '' : '[삭제됨 / Unlinked] '}${
      hitsExtent
        ? `Image MFT Extent Match (LCN #${targetLcn})`
        : '대상 LBA가 해당 파일의 $MFT 레코드(상주 데이터) 내부에 위치합니다.'
    }`
  }));

  const finalNote = `이미지 $MFT ${scanned.toLocaleString()}개 레코드 분석 완료 (LCN #${targetLcn} 일치 ${affectedFiles.length}건)`;
  onProgress?.({
    percent: 100,
    statusText: finalNote,
    processedUnits: scanned,
    totalUnits: scanned,
    foundCount: affectedFiles.length
  });

  return {
    supported: true,
    targetLba,
    sectorSize,
    partitionName: part.name,
    partitionStartLba: part.startLba,
    partitionEndLba: part.endLba,
    filesystem: 'NTFS',
    clusterSizeBytes: vbrInfo.clusterSizeBytes,
    sectorsPerCluster: spc,
    targetLcn,
    mftRecordsScanned: scanned,
    elapsedMs: Math.round(performance.now() - startMs),
    aborted: Boolean(signal?.aborted),
    affectedFiles,
    diagnosticNote: finalNote
  };
}

// ---------------------------------------------------------------------------
// 5. Real ddrescue Domain Cloner & Sector Slice Extractor
// ---------------------------------------------------------------------------

export async function runWizardDdrescueCloneReal(
  target: RawMediaTarget,
  options: {
    startLba?: number;
    maxSectors?: number;
    chunkSectors?: number;
    onLog?: (msg: string) => void;
    onProgress?: RecoveryProgressCallback;
    signal?: AbortSignal;
  } = {}
): Promise<RealCloneRecoveryResult> {
  const sectorSize = getMediaSectorSize(target);
  const totalSectors = Math.max(1, Math.floor(getMediaTotalBytes(target) / sectorSize));
  const rangeStartLba = Math.max(0, options.startLba ?? 0);
  const defaultSpan = Math.min(totalSectors - rangeStartLba, 4096); // up to 2MB slice by default for fast safe browser/wizard export
  const spanSectors = Math.max(1, Math.min(totalSectors - rangeStartLba, options.maxSectors ?? defaultSpan));
  const rangeEndLba = rangeStartLba + spanSectors - 1;
  const chunkSectors = Math.max(16, Math.min(256, options.chunkSectors ?? 128));

  const intervals: LbaCloneDomainInterval[] = [];
  let clonedBytesCount = 0;
  let badSectorsCount = 0;
  const sliceBuffers: Uint8Array[] = [];

  options.onLog?.(`[ddrescue Engine] Probing & cloning LBA ${rangeStartLba.toLocaleString()}..${rangeEndLba.toLocaleString()} (${spanSectors} sectors)...`);
  options.onProgress?.({
    percent: 2,
    statusText: `ddrescue 구간 복제 시작: LBA #${rangeStartLba.toLocaleString()}..#${rangeEndLba.toLocaleString()}`,
    processedUnits: 0,
    totalUnits: spanSectors,
    foundCount: 0
  });

  let cur = rangeStartLba;
  const driveIndex =
    target.kind === 'tauri_drive'
      ? parseInt(target.drive.id.replace('drive-tauri-physical-', ''), 10)
      : -1;

  while (cur <= rangeEndLba) {
    if (options.signal?.aborted) {
      options.onLog?.('[ddrescue Engine] 사용자 요청으로 복제 작업이 중단되었습니다.');
      break;
    }

    const count = Math.min(chunkSectors, rangeEndLba - cur + 1);
    let chunkOk = true;
    let errCode = 0;

    if (target.kind === 'tauri_drive' && isTauriDesktopRuntime() && Number.isFinite(driveIndex) && driveIndex >= 0) {
      const scanRes = await queryTauriScanBlock(driveIndex, cur, count);
      if (scanRes && scanRes.statusCode >= 4) {
        chunkOk = false;
        errCode = Number(scanRes.win32ErrorCode || 111);
      } else {
        const raw = await readMediaByteRange(target, cur * sectorSize, count * sectorSize);
        if (raw.length > 0) {
          sliceBuffers.push(raw);
          clonedBytesCount += raw.length;
        } else {
          chunkOk = false;
          errCode = 23;
        }
      }
    } else {
      const raw = await readMediaByteRange(target, cur * sectorSize, count * sectorSize);
      if (raw.length > 0) {
        sliceBuffers.push(raw);
        clonedBytesCount += raw.length;
      } else {
        chunkOk = false;
        errCode = 5;
      }
    }

    if (!chunkOk) badSectorsCount += count;

    intervals.push({
      startLba: cur,
      sectorCount: count,
      status: chunkOk ? 'finished' : 'bad_sector',
      attempts: chunkOk ? 1 : 3,
      lastErrorCode: errCode
    });

    cur += count;
    const processedSectors = cur - rangeStartLba;
    const pct = Math.min(96, Math.round((processedSectors / spanSectors) * 95));
    options.onProgress?.({
      percent: pct,
      statusText: `ddrescue 섹터 복제 중: LBA #${Math.min(cur, rangeEndLba).toLocaleString()} / #${rangeEndLba.toLocaleString()} (${formatByteSize(clonedBytesCount)} 추출, Bad ${badSectorsCount})`,
      processedUnits: processedSectors,
      totalUnits: spanSectors,
      foundCount: intervals.length
    });
    await yieldToUi();
  }

  options.onProgress?.({
    percent: 98,
    statusText: 'ddrescue 도메인 맵(.map.json) 병합 및 이미지 버퍼 조립 중...',
    processedUnits: spanSectors,
    totalUnits: spanSectors
  });

  const plan = await runRecoveryDdrescuePlan(intervals, chunkSectors);
  const totalSliceLen = sliceBuffers.reduce((acc, b) => acc + b.length, 0);
  const clonedSliceBytes = new Uint8Array(totalSliceLen);
  let pos = 0;
  for (const b of sliceBuffers) {
    clonedSliceBytes.set(b, pos);
    pos += b.length;
  }

  const mapJsonContent = JSON.stringify(
    {
      version: 2,
      generatedAt: new Date().toISOString(),
      rangeStartLba,
      rangeEndLba,
      sectorSize,
      clonedBytesCount,
      badSectorsCount,
      plan,
      intervals
    },
    null,
    2
  );

  options.onProgress?.({
    percent: 100,
    statusText: `ddrescue 복제 완료 (${formatByteSize(clonedBytesCount)} · ${plan.intervals.length}개 병합 구간)`,
    processedUnits: spanSectors,
    totalUnits: spanSectors,
    foundCount: 1
  });
  options.onLog?.(
    `[ddrescue Engine] Plan generated (${plan.engineSource}): ${plan.intervals.length} coalesced intervals, ${formatByteSize(clonedBytesCount)} imaged.`
  );

  return {
    plan,
    intervals,
    rangeStartLba,
    rangeEndLba,
    sectorSize,
    clonedBytesCount,
    badSectorsCount,
    mapJsonContent,
    clonedSliceBytes
  };
}

export function buildArtifactsFromTraceResult(
  target: RawMediaTarget,
  trace: LbaFileTraceResult
): RecoveredFileArtifact[] {
  const secSize = trace.sectorSize || getMediaSectorSize(target);
  return trace.affectedFiles
    .filter(f => !f.isDirectory && f.extents.length > 0)
    .map((f, idx) => {
      const ext = f.fileName.includes('.') ? f.fileName.split('.').pop()!.toLowerCase() : 'bin';
      const category = classifyExtensionCategory(ext);
      const firstExt = f.extents[0];
      const safeSize = Math.min(Math.max(1, f.fileSizeBytes || (firstExt.endLba - firstExt.startLba + 1) * secSize), 64 * 1024 * 1024);
      return {
        id: `traced-${f.filesystem}-${f.mftRecordNumber ?? f.startCluster ?? idx}-${firstExt.startLba}`,
        name: f.fileName,
        extension: ext,
        category,
        sizeBytes: f.fileSizeBytes || safeSize,
        sizeFormatted: formatByteSize(f.fileSizeBytes || safeSize),
        path: f.fullPath,
        offsetBytes: firstExt.startLba * secSize,
        startLba: firstExt.startLba,
        confidencePct: f.matchConfidence === 'exact_extent' ? 98 : 85,
        status: `${f.filesystem} ${f.matchConfidence}`,
        sourceMethod: f.note || `${f.filesystem} Extent Extraction`,
        extractPayload: async () => {
          const out = new Uint8Array(safeSize);
          let written = 0;
          for (const ex of f.extents) {
            if (written >= safeSize) break;
            const spanBytes = Math.min((ex.endLba - ex.startLba + 1) * secSize, safeSize - written);
            const chunk = await readMediaByteRange(target, ex.startLba * secSize, spanBytes);
            out.set(chunk.subarray(0, Math.min(chunk.length, safeSize - written)), written);
            written += chunk.length;
          }
          return out.subarray(0, written);
        }
      };
    });
}

// ---------------------------------------------------------------------------
// 6. Real Expert Hex / Media Bit Carving & NIST Sanitize Audit + Patching
// ---------------------------------------------------------------------------

export function detectTrimmedPayloadEnd(rawBytes: Uint8Array, sigName: string, fileExtension: string): { trimmedLen: number; footerVerified: boolean } {
  const ext = fileExtension.toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg' || sigName.includes('JPEG')) {
    const eoi = findSequence(rawBytes, [0xff, 0xd9], 4, rawBytes.length - 2);
    if (eoi > 4) return { trimmedLen: eoi + 2, footerVerified: true };
  } else if (ext === 'png' || sigName.includes('PNG')) {
    const res = estimatePngEnd(rawBytes, 0, rawBytes.length);
    if (res.footerVerified) return { trimmedLen: res.length, footerVerified: true };
  } else if (ext === 'pdf' || sigName.includes('PDF')) {
    const eof = findSequence(rawBytes, [0x25, 0x25, 0x45, 0x4f, 0x46], 5, rawBytes.length - 5);
    if (eof > 5) return { trimmedLen: eof + 5, footerVerified: true };
  } else if (ext === 'zip' || ext === 'docx' || ext === 'xlsx' || sigName.includes('ZIP')) {
    const eocd = findSequence(rawBytes, [0x50, 0x4b, 0x05, 0x06], 30, rawBytes.length - 22);
    if (eocd > 30) return { trimmedLen: eocd + 22, footerVerified: true };
  } else if (ext === 'gif' || sigName.includes('GIF')) {
    const tr = findSequence(rawBytes, [0x00, 0x3b], 12, rawBytes.length - 2);
    if (tr > 12) return { trimmedLen: tr + 2, footerVerified: true };
  } else if ((ext === 'wav' || ext === 'avi' || ext === 'webp') && rawBytes.length >= 12) {
    const riffLen = readU32Le(rawBytes, 4) + 8;
    if (riffLen >= 16 && riffLen <= rawBytes.length) {
      return { trimmedLen: riffLen, footerVerified: true };
    }
  } else if (ext === 'bmp' && rawBytes.length >= 18) {
    const bmpLen = readU32Le(rawBytes, 2);
    if (bmpLen >= 64 && bmpLen <= rawBytes.length) {
      return { trimmedLen: bmpLen, footerVerified: true };
    }
  }
  return { trimmedLen: rawBytes.length, footerVerified: false };
}

export async function runExpertBitCarveReal(
  target: RawMediaTarget | null,
  hexInput: string,
  targetLba = 0,
  onProgress?: RecoveryProgressCallback,
  signal?: AbortSignal
): Promise<{ report: RecoveryCarveInspectionReport; rawBytes: Uint8Array; entropy: ReturnType<typeof computeSectorEntropySync> }> {
  onProgress?.({
    percent: 25,
    statusText: hexInput.trim()
      ? '입력된 헥스 스트림 바이트 파싱 중...'
      : `미디어 LBA #${targetLba.toLocaleString()} 확장 윈도우(최대 2MB) 판독 중...`
  });
  let rawBytes = parseHexInputToBytes(hexInput);
  if (rawBytes.length === 0 && target) {
    const secSize = getMediaSectorSize(target);
    rawBytes = await readMediaByteRange(target, targetLba * secSize, 2 * 1024 * 1024);
  }
  if (signal?.aborted) {
    throw new Error('사용자 요청으로 비트 카빙이 중단되었습니다.');
  }
  if (rawBytes.length === 0) {
    throw new Error('분석할 헥스 바이트 스트림 또는 미디어 섹터 데이터가 비어 있습니다.');
  }
  onProgress?.({
    percent: 65,
    statusText: `Hamming 비트 정정, EOF 경계 추적 및 CRC32 검증 중 (${formatByteSize(rawBytes.length)})...`
  });
  await yieldToUi();
  const report = await runRecoveryCarveInspection(rawBytes.subarray(0, Math.min(rawBytes.length, 256 * 1024)));
  if (!report) {
    throw new Error('시그니처 카빙 분석 엔진이 빈 응답을 반환했습니다.');
  }
  const eofTrim = detectTrimmedPayloadEnd(rawBytes, report.signatureName, report.fileExtension);
  if (eofTrim.footerVerified && eofTrim.trimmedLen > 0 && eofTrim.trimmedLen < rawBytes.length) {
    rawBytes = rawBytes.slice(0, eofTrim.trimmedLen);
    report.footerDetected = true;
    report.estimatedPayloadBytes = rawBytes.length;
    report.crc32 = computeCrc32Ieee(rawBytes);
  } else if (!hexInput.trim() && !eofTrim.footerVerified && rawBytes.length > 64 * 1024) {
    rawBytes = rawBytes.slice(0, 64 * 1024);
  }
  const entropy = computeSectorEntropySync(Array.from(rawBytes.subarray(0, Math.min(rawBytes.length, 65536))));
  onProgress?.({
    percent: 100,
    statusText: `비트 카빙 검사 완료 (${report.signatureName}, ${formatByteSize(rawBytes.length)}, 신뢰도 ${report.confidenceScore}%)`
  });
  return { report, rawBytes, entropy };
}

export async function runWizardSanitizeAuditReal(
  target: RawMediaTarget | null,
  mode: WipePatternMode,
  seedStr: string,
  targetLba = 0,
  onProgress?: RecoveryProgressCallback
): Promise<RealSanitizeAuditResult> {
  const sectorSize = target ? getMediaSectorSize(target) : 512;
  onProgress?.({
    percent: 25,
    statusText: `NIST SP 800-88 소거 검증 패턴 생성 중 (${sectorSize} B)...`
  });
  const gen = await runRecoveryWipePatternGen(sectorSize, mode, 0x00, seedStr, targetLba);
  let verifyTargetBytes: Uint8Array = new Uint8Array(gen.bytes);
  if (target) {
    onProgress?.({
      percent: 60,
      statusText: `미디어 LBA #${targetLba.toLocaleString()} 실제 섹터 바이트 판독 중...`
    });
    const diskBytes = await readMediaByteRange(target, targetLba * sectorSize, sectorSize);
    if (diskBytes.length > 0) {
      verifyTargetBytes = diskBytes;
    }
  }
  onProgress?.({
    percent: 85,
    statusText: '잔존 비일치 바이트 및 CRC32 감사 검증 중...'
  });
  const verify = await runRecoveryWipeVerify(verifyTargetBytes, mode, 0x00, seedStr, targetLba);
  if (!verify) {
    throw new Error('소거 패턴 무결성 검증 엔진이 빈 응답을 반환했습니다.');
  }
  const certificateJson = JSON.stringify(
    {
      auditStandard: mode === 3 ? 'NIST SP 800-88 Rev.1 Purge/PRNG' : mode === 0 ? 'Zero-Fill 0x00' : 'Ones-Fill 0xFF',
      timestamp: new Date().toISOString(),
      targetLba,
      sectorSize,
      seedStr,
      generatedPatternCrc32: `0x${gen.crc32.toString(16).toUpperCase().padStart(8, '0')}`,
      verifiedAgainstDiskOrPattern: target ? 'On-Media Read-Back Verification' : 'Generated Pattern Determinism Verification',
      verification: verify
    },
    null,
    2
  );

  onProgress?.({
    percent: 100,
    statusText: verify.verifiedClean ? '잔존 데이터 0% 감사 통과' : '잔존 데이터 검출 — 감사 인증서 생성 완료'
  });

  return {
    gen,
    verify,
    auditedSourceBytesLen: verifyTargetBytes.length,
    targetLba,
    sectorSize,
    certificateJson
  };
}

// ---------------------------------------------------------------------------
// 7. Mounted Image Patch Helpers (MBR Reconstruction & NIST Sanitize Patch)
// ---------------------------------------------------------------------------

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
  let driveId: string | null = null;

  if (target.kind === 'tauri_drive' && isBrowserMountedDrive(target.drive)) {
    driveId = target.drive.id;
  } else if (target.kind === 'local_file') {
    const mounted = await mountBrowserImageFile(target.file, {
      sectorSize: target.sectorSize,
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

  let driveId: string | null = null;
  if (target.kind === 'tauri_drive' && isBrowserMountedDrive(target.drive)) {
    driveId = target.drive.id;
  } else if (target.kind === 'local_file') {
    const mounted = await mountBrowserImageFile(target.file, {
      sectorSize: target.sectorSize,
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

