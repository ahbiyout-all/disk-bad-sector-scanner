/**
 * @file recoveryMediaIo.ts
 * @brief Fault-tolerant media I/O, container structural validators, overwrite safety guard,
 *        binary little/big-endian readers, and EOF boundary detectors.
 * @license Apache-2.0
 */

import { DiskDrive, LbaCloneDomainInterval } from "../../types";
import { isTauriDesktopRuntime, queryTauriRawSectorBytes } from "../nativeDriveEngine";
import { isBrowserMountedDrive } from "../browserImageMount";
import { AdaptiveScanTracker, BYTES_PER_SI_MB as SHARED_SI_MB } from "../scanSpeedAndEta";
import type {
  PartitionDiscoverySource,
  PartitionGradeBreakdown
} from "../partitionEnhancements";
import type {
  RecoveryDdrescuePlanResult,
  RecoveryWipePatternResult,
  RecoveryWipeVerifyResult
} from "../recoveryDllBridge";

export type ScanDepthMode = "standard" | "deep" | "full";

export interface ScanDepthCustomOverrides {
  maxMftRecordsCap?: number;
  maxDirQueueCap?: number;
  activeFilesPerFsCap?: number;
  ext4MaxGroups?: number;
  usnBudgetBytes?: number;
  jbd2BudgetBytes?: number;
  carveMaxBytes?: number; // 0 = full unallocated media
  carveMaxFiles?: number;
  enableNtfsOrphanMftCarving?: boolean;
  enableNtfsLogFileDeepParse?: boolean;
  enableExfatDirChainFollow?: boolean;
  enableExt4IndirectBlocks?: boolean;
}

export interface ScanDepthProfile {
  depth: ScanDepthMode;
  isCustom: boolean;
  maxMftRecordsCap: number;
  maxDirQueueCap: number;
  activeFilesPerFsCap: number;
  ext4MaxGroups: number;
  i30RunsPerDirCap: number;
  i30RunBytesCap: number;
  usnBudgetBytes: number;
  jbd2BudgetBytes: number;
  fatDirChainCap: number;
  exfatDirReadCap: number;
  carveMaxBytes: number;
  carveMaxFiles: number;
  enableNtfsOrphanMftCarving: boolean;
  enableNtfsLogFileDeepParse: boolean;
  enableExfatDirChainFollow: boolean;
  enableExt4IndirectBlocks: boolean;
}

export function clampNumericCap(val: number | undefined, fallback: number, min: number, max: number): number {
  if (val === undefined || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(val)));
}

export function resolveBaseScanDepthProfile(depth: ScanDepthMode = 'deep'): ScanDepthProfile {
  if (depth === 'standard') {
    return {
      depth: 'standard',
      isCustom: false,
      maxMftRecordsCap: 16_384,
      maxDirQueueCap: 128,
      activeFilesPerFsCap: 1_500,
      ext4MaxGroups: 32,
      i30RunsPerDirCap: 2,
      i30RunBytesCap: 64 * 1024,
      usnBudgetBytes: 512 * 1024,
      jbd2BudgetBytes: 1024 * 1024,
      fatDirChainCap: 8,
      exfatDirReadCap: 128 * 1024,
      carveMaxBytes: 4 * 1024 * 1024,
      carveMaxFiles: 60,
      enableNtfsOrphanMftCarving: false,
      enableNtfsLogFileDeepParse: false,
      enableExfatDirChainFollow: false,
      enableExt4IndirectBlocks: true
    };
  }
  if (depth === 'full') {
    return {
      depth: 'full',
      isCustom: false,
      maxMftRecordsCap: 2_097_152,
      maxDirQueueCap: 16_384,
      activeFilesPerFsCap: 15_000,
      ext4MaxGroups: 4_096,
      i30RunsPerDirCap: 32,
      i30RunBytesCap: 1024 * 1024,
      usnBudgetBytes: 4 * 1024 * 1024,
      jbd2BudgetBytes: 8 * 1024 * 1024,
      fatDirChainCap: 64,
      exfatDirReadCap: 2 * 1024 * 1024,
      carveMaxBytes: 0,
      carveMaxFiles: 2_500,
      enableNtfsOrphanMftCarving: true,
      enableNtfsLogFileDeepParse: true,
      enableExfatDirChainFollow: true,
      enableExt4IndirectBlocks: true
    };
  }
  return {
    depth: 'deep',
    isCustom: false,
    maxMftRecordsCap: 131_072,
    maxDirQueueCap: 1_024,
    activeFilesPerFsCap: 4_000,
    ext4MaxGroups: 256,
    i30RunsPerDirCap: 8,
    i30RunBytesCap: 256 * 1024,
    usnBudgetBytes: 2 * 1024 * 1024,
    jbd2BudgetBytes: 4 * 1024 * 1024,
    fatDirChainCap: 16,
    exfatDirReadCap: 512 * 1024,
    carveMaxBytes: 32 * 1024 * 1024,
    carveMaxFiles: 250,
    enableNtfsOrphanMftCarving: true,
    enableNtfsLogFileDeepParse: true,
    enableExfatDirChainFollow: true,
    enableExt4IndirectBlocks: true
  };
}

export function resolveScanDepthProfile(
  depth: ScanDepthMode = 'deep',
  overrides?: ScanDepthCustomOverrides
): ScanDepthProfile {
  const base = resolveBaseScanDepthProfile(depth);
  if (!overrides) return base;

  const resolved: ScanDepthProfile = {
    ...base,
    maxMftRecordsCap: clampNumericCap(overrides.maxMftRecordsCap, base.maxMftRecordsCap, 1_024, 10_000_000),
    maxDirQueueCap: clampNumericCap(overrides.maxDirQueueCap, base.maxDirQueueCap, 32, 100_000),
    activeFilesPerFsCap: clampNumericCap(overrides.activeFilesPerFsCap, base.activeFilesPerFsCap, 250, 100_000),
    ext4MaxGroups: clampNumericCap(overrides.ext4MaxGroups, base.ext4MaxGroups, 8, 65_536),
    usnBudgetBytes: clampNumericCap(overrides.usnBudgetBytes, base.usnBudgetBytes, 128 * 1024, 64 * 1024 * 1024),
    jbd2BudgetBytes: clampNumericCap(overrides.jbd2BudgetBytes, base.jbd2BudgetBytes, 128 * 1024, 64 * 1024 * 1024),
    carveMaxBytes:
      overrides.carveMaxBytes !== undefined && Number.isFinite(overrides.carveMaxBytes)
        ? overrides.carveMaxBytes <= 0
          ? 0
          : clampNumericCap(overrides.carveMaxBytes, base.carveMaxBytes, 1024 * 1024, 1024 * 1024 * 1024 * 1024)
        : base.carveMaxBytes,
    carveMaxFiles: clampNumericCap(overrides.carveMaxFiles, base.carveMaxFiles, 10, 20_000),
    enableNtfsOrphanMftCarving:
      overrides.enableNtfsOrphanMftCarving ?? base.enableNtfsOrphanMftCarving,
    enableNtfsLogFileDeepParse:
      overrides.enableNtfsLogFileDeepParse ?? base.enableNtfsLogFileDeepParse,
    enableExfatDirChainFollow:
      overrides.enableExfatDirChainFollow ?? base.enableExfatDirChainFollow,
    enableExt4IndirectBlocks:
      overrides.enableExt4IndirectBlocks ?? base.enableExt4IndirectBlocks
  };

  resolved.isCustom =
    resolved.maxMftRecordsCap !== base.maxMftRecordsCap ||
    resolved.maxDirQueueCap !== base.maxDirQueueCap ||
    resolved.activeFilesPerFsCap !== base.activeFilesPerFsCap ||
    resolved.ext4MaxGroups !== base.ext4MaxGroups ||
    resolved.usnBudgetBytes !== base.usnBudgetBytes ||
    resolved.jbd2BudgetBytes !== base.jbd2BudgetBytes ||
    resolved.carveMaxBytes !== base.carveMaxBytes ||
    resolved.carveMaxFiles !== base.carveMaxFiles ||
    resolved.enableNtfsOrphanMftCarving !== base.enableNtfsOrphanMftCarving ||
    resolved.enableNtfsLogFileDeepParse !== base.enableNtfsLogFileDeepParse ||
    resolved.enableExfatDirChainFollow !== base.enableExfatDirChainFollow ||
    resolved.enableExt4IndirectBlocks !== base.enableExt4IndirectBlocks;

  return resolved;
}

export type ScanCoverageStageId =
  | 'ntfs_mft'
  | 'dir_tree'
  | 'ext4_groups'
  | 'journal'
  | 'unallocated_carve';

export interface ScanStageCoverage {
  stage: ScanCoverageStageId;
  labelKo: string;
  labelEn: string;
  scanned: number;
  totalEstimated: number;
  coveragePct: number;
  truncated: boolean;
  skippedCount: number;
  capLimit?: number;
  detailNote?: string;
}

export interface ScanCoverageReport {
  appliedDepth: ScanDepthMode;
  isCustomProfile: boolean;
  isTruncated: boolean;
  truncationReasons: string[];
  stages: ScanStageCoverage[];
  overallCoveragePct: number;
  nextRecommendedDepth?: ScanDepthMode;
}

export interface PartitionContinuationCursor {
  partitionStartLba: number;
  partitionEndLba: number;
  filesystem: 'NTFS' | 'FAT32' | 'exFAT' | 'ext4';
  ntfsNextRecordIndex?: number;
  ntfsTotalMftAvail?: number;
  ntfsOrphanCarveDone?: boolean;
  ntfsNameCacheSnapshot?: Array<[number, { name: string; parent: number; inUse: boolean }]>;
  pendingDirQueue?: Array<{ cluster: number; pathPrefix: string; fromDeletedDir: boolean }>;
  visitedDirClusters?: number[];
  ext4NextGroupIndex?: number;
  ext4TotalGroups?: number;
}

export interface ScanContinuationState {
  partitionCursors: PartitionContinuationCursor[];
  discoveredOffsets: number[];
  carveNextByteOffset?: number;
  carveEndByteBound?: number;
  detectedFilesystem: string;
  priorTotalEntriesScanned: number;
  priorArtifactsCount: number;
}

export interface ScanDepthEstimateEntry {
  depth: ScanDepthMode;
  estimatedSecondsMin: number;
  estimatedSecondsMax: number;
  estimatedLabelKo: string;
  estimatedLabelEn: string;
}

export interface ScanDepthRecommendation {
  recommendedDepth: ScanDepthMode;
  targetScopeBytes: number;
  assumedSpeedMbSec: number;
  interfaceLabel: string;
  reasonKo: string;
  reasonEn: string;
  estimates: Record<ScanDepthMode, ScanDepthEstimateEntry>;
}

function formatDurationRangeLabel(minSec: number, maxSec: number, en: boolean): string {
  const fmt = (sec: number): string => {
    const s = Math.max(1, Math.round(sec));
    if (s < 60) return en ? `${s}s` : `${s}초`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m < 60) {
      return rem >= 5 ? (en ? `${m}m ${rem}s` : `${m}분 ${rem}초`) : en ? `${m}m` : `${m}분`;
    }
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return rm > 0 ? (en ? `${h}h ${rm}m` : `${h}시간 ${rm}분`) : en ? `${h}h` : `${h}시간`;
  };
  if (Math.abs(maxSec - minSec) <= 2 || minSec >= 600) {
    return en ? `~${fmt(Math.round((minSec + maxSec) / 2))}` : `약 ${fmt(Math.round((minSec + maxSec) / 2))}`;
  }
  return en ? `~${fmt(minSec)}–${fmt(maxSec)}` : `약 ${fmt(minSec)}~${fmt(maxSec)}`;
}

export function recommendScanDepthAndEta(params: {
  targetBytes: number;
  interfaceType?: string;
  isLocalFile?: boolean;
  includeJournalAndCarving?: boolean;
}): ScanDepthRecommendation {
  const safeBytes = Math.max(0, Number.isFinite(params.targetBytes) ? params.targetBytes : 0);
  const ifaceUpper = (params.interfaceType || '').toUpperCase();
  let assumedSpeedMbSec = 180;
  let interfaceLabel = 'Storage Media';

  if (params.isLocalFile) {
    assumedSpeedMbSec = 450;
    interfaceLabel = 'Disk Image';
  } else if (ifaceUpper.includes('NVME') || ifaceUpper.includes('PCIE')) {
    assumedSpeedMbSec = 550;
    interfaceLabel = 'NVMe PCIe';
  } else if (ifaceUpper.includes('SATA3') || ifaceUpper.includes('SSD')) {
    assumedSpeedMbSec = 420;
    interfaceLabel = 'SATA3 / SSD';
  } else if (ifaceUpper.includes('SATA2')) {
    assumedSpeedMbSec = 220;
    interfaceLabel = 'SATA2';
  } else if (ifaceUpper.includes('SATA')) {
    assumedSpeedMbSec = 320;
    interfaceLabel = 'SATA';
  } else if (ifaceUpper.includes('USB') || ifaceUpper.includes('SD') || ifaceUpper.includes('MMC')) {
    assumedSpeedMbSec = 110;
    interfaceLabel = 'USB / Flash';
  } else if (ifaceUpper.includes('HDD') || ifaceUpper.includes('SAS')) {
    assumedSpeedMbSec = 140;
    interfaceLabel = 'HDD';
  }

  const sizeGb = safeBytes / (1024 * 1024 * 1024);
  const includeCarving = params.includeJournalAndCarving !== false;

  const estimateFor = (mode: ScanDepthMode): ScanDepthEstimateEntry => {
    const prof = resolveBaseScanDepthProfile(mode);
    const estMetaBytes =
      mode === 'standard'
        ? Math.min(safeBytes, 24 * 1024 * 1024)
        : mode === 'deep'
        ? Math.min(safeBytes, 180 * 1024 * 1024)
        : Math.min(safeBytes, 768 * 1024 * 1024);
    const carveSpan = includeCarving
      ? prof.carveMaxBytes <= 0
        ? safeBytes
        : Math.min(safeBytes, prof.carveMaxBytes)
      : 0;
    const totalIoBytes = estMetaBytes + carveSpan;
    const rawReadSec = (totalIoBytes / BYTES_PER_SI_MB) / Math.max(25, assumedSpeedMbSec);
    // Random seek/decode overhead for MFT/I30/journal hops
    const seekFactor = mode === 'standard' ? 1.0 : mode === 'deep' ? 2.5 : 5.0;
    const baseMin = Math.max(1, Math.round(rawReadSec + seekFactor * (sizeGb > 64 ? 1.8 : 0.7)));
    const baseMax = Math.max(baseMin + 1, Math.round(baseMin * 1.45 + (mode === 'full' ? 3 : 1)));
    return {
      depth: mode,
      estimatedSecondsMin: baseMin,
      estimatedSecondsMax: baseMax,
      estimatedLabelKo: formatDurationRangeLabel(baseMin, baseMax, false),
      estimatedLabelEn: formatDurationRangeLabel(baseMin, baseMax, true)
    };
  };

  let recommendedDepth: ScanDepthMode = 'deep';
  let reasonKo = '일반 용량 볼륨에 적합한 속도와 메타데이터·32MB 카빙 균형 탐색입니다.';
  let reasonEn = 'Balanced metadata traversal plus 32MB carving tailored for general volumes.';

  if (safeBytes > 0 && sizeGb <= 4) {
    recommendedDepth = 'full';
    reasonKo = `대상 범위(${formatByteSize(safeBytes)})가 4GB 이하이므로 전체 전수 스캔도 수 초 내 완료됩니다.`;
    reasonEn = `Target scope (${formatByteSize(safeBytes)}) is under 4 GB — Full Exhaustive scan finishes in seconds.`;
  } else if (sizeGb > 512) {
    recommendedDepth = 'standard';
    reasonKo = `대용량 범위(${formatByteSize(safeBytes)})이므로 빠른 표준 스캔으로 먼저 확인한 뒤 필요 시 이어서 확장 스캔하는 것을 권장합니다.`;
    reasonEn = `Large scope (${formatByteSize(safeBytes)}): start with Standard Quick and escalate incrementally if capped.`;
  }

  return {
    recommendedDepth,
    targetScopeBytes: safeBytes,
    assumedSpeedMbSec,
    interfaceLabel,
    reasonKo,
    reasonEn,
    estimates: {
      standard: estimateFor('standard'),
      deep: estimateFor('deep'),
      full: estimateFor('full')
    }
  };
}


export interface DecryptedVolumeOverlay {
  id: string;
  kind: 'BitLocker' | 'LUKS' | 'VeraCrypt';
  label: string;
  /** Physical disk / image byte offset where this encrypted volume starts */
  volumeOffsetBytes: number;
  /** Encrypted volume length in bytes */
  volumeLengthBytes: number;
  /** Byte offset within volume where encrypted filesystem payload starts (0 for BitLocker, payloadOffset*512 for LUKS) */
  payloadOffsetBytes: number;
  /** Logical plaintext length in bytes (volumeLengthBytes - payloadOffsetBytes) */
  payloadLengthBytes: number;
  /** Cipher sector unit (512 or 4096) */
  cryptoSectorSize: number;
  /** Human-readable cipher description e.g. AES-XTS-256 */
  cipherSummary: string;
  /** Protector / keyslot description e.g. Recovery Password / Keyslot #0 */
  protectorSummary: string;
  /** Decrypts a single sector of size cryptoSectorSize at 0-based payload sector index */
  decryptSector: (sectorIndex: number, ciphertextSector: Uint8Array) => Uint8Array;
  /** Optional plaintext prefix sectors at relOffset 0 (e.g. BitLocker decrypted backup NTFS VBR sectors) */
  plaintextPrefixBytes?: Uint8Array;
  /** Wipes volatile cryptographic key schedules from memory */
  wipeKeys: () => void;
}

export type RawMediaTarget =
  | { kind: 'tauri_drive'; drive: DiskDrive }
  | { kind: 'local_file'; file: File; sectorSize: number }
  | { kind: 'hex_buffer'; bytes: Uint8Array; label: string }
  | {
      kind: 'decrypted_overlay';
      baseTarget: RawMediaTarget;
      overlays: DecryptedVolumeOverlay[];
      label: string;
    };

export function unwrapBaseMediaTarget(target: RawMediaTarget): RawMediaTarget {
  let cur: RawMediaTarget = target;
  while (cur.kind === 'decrypted_overlay') {
    cur = cur.baseTarget;
  }
  return cur;
}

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

export type ArtifactEntryStatus = 'existing' | 'deleted' | 'carved';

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
  /** Distinguishes active files currently in the folder ('existing') from recovery targets ('deleted' | 'carved'). */
  entryStatus?: ArtifactEntryStatus;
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
  originalNameSource?: string;
  originalNameFallback?: string;
  isFragmented?: boolean;
  fragmentCount?: number;
  mergedDuplicateCount?: number;
  /** 1-based partition index from which this artifact originated (set when scanned across partitions). */
  partitionIndex?: number;
  /** Concise human-readable origin label such as "P1 NTFS" or "P2 FAT32 (USB)". */
  partitionLabel?: string;
  /** Physical starting LBA of the owning partition. */
  partitionStartLba?: number;
  /** Partition table scheme of the owning partition. */
  partitionScheme?: 'MBR' | 'GPT' | 'VBR_ORPHAN' | 'DIRECT';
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

export interface DetectedPartitionSummary {
  index: number;
  startLba: number;
  endLba: number;
  filesystem: string;
  label: string;
  scheme: 'MBR' | 'GPT' | 'VBR_ORPHAN' | 'DIRECT';
  volumeLabel?: string;
  sizeFormatted?: string;
  grade?: RecoverabilityGrade;
  confidenceScore?: number;
  hasOverlapConflict?: boolean;
  recommendedSelected?: boolean;
  encryptedKind?: 'BitLocker' | 'LUKS';
  fileCount?: number;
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

export interface EncryptedVolumeNotice {
  startLba: number;
  endLba: number;
  kind: 'BitLocker' | 'LUKS';
  note: string;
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
  encryptedVolumes?: EncryptedVolumeNotice[];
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
  scannedBytes?: number;
  totalScanBytes?: number;
  scanSpeedMbSec?: number;
  etaSeconds?: number | null;
  stageKey?: string;
  byteLinearStage?: boolean;
  coverageReport?: ScanCoverageReport;
  partialFiles?: RecoveredFileArtifact[];
  partialPartitions?: RecoveredPartitionArtifact[];
}

export type RecoveryProgressCallback = (info: RecoveryProgressInfo) => void;

const BYTES_PER_SI_MB = SHARED_SI_MB;

interface MediaIoSample {
  ts: number;
  bytes: number;
  ioMs: number;
}

interface MediaIoMeterState {
  depth: number;
  totalBytes: number;
  totalIoMs: number;
  activeWallMs: number;
  lastSampleTs: number;
  samples: MediaIoSample[];
  tracker: AdaptiveScanTracker;
}

const mediaIoMeterMap = new WeakMap<RawMediaTarget, MediaIoMeterState>();

function nowClockMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function beginMediaIoMeter(target: RawMediaTarget): void {
  const existing = mediaIoMeterMap.get(target);
  if (existing) {
    existing.depth += 1;
    return;
  }
  mediaIoMeterMap.set(target, {
    depth: 1,
    totalBytes: 0,
    totalIoMs: 0,
    activeWallMs: 0,
    lastSampleTs: 0,
    samples: [],
    tracker: new AdaptiveScanTracker({ windowMs: 2500, pauseGapThresholdMs: 1200 })
  });
}

export function endMediaIoMeter(target: RawMediaTarget): void {
  const existing = mediaIoMeterMap.get(target);
  if (!existing) return;
  existing.depth -= 1;
  if (existing.depth <= 0) {
    mediaIoMeterMap.delete(target);
  }
}

export function recordMediaIoSample(
  target: RawMediaTarget,
  bytesRead: number,
  ioMs: number,
  timestampMs = nowClockMs()
): void {
  const meter = mediaIoMeterMap.get(target);
  if (!meter || bytesRead <= 0) return;
  const safeIoMs = Math.max(0.05, Number.isFinite(ioMs) ? ioMs : 0.05);
  meter.totalBytes += bytesRead;
  meter.totalIoMs += safeIoMs;
  if (meter.lastSampleTs > 0) {
    const gap = Math.max(0, timestampMs - meter.lastSampleTs);
    meter.activeWallMs += gap <= 800 ? gap : safeIoMs;
  } else {
    meter.activeWallMs += safeIoMs;
  }
  meter.lastSampleTs = timestampMs;

  meter.samples.push({ ts: timestampMs, bytes: bytesRead, ioMs: safeIoMs });
  // Keep sliding window of recent samples (last 2.5s and capped at 256 samples)
  const cutoff = timestampMs - 2500;
  while (meter.samples.length > 256 || (meter.samples.length > 1 && meter.samples[0].ts < cutoff)) {
    meter.samples.shift();
  }
  meter.tracker.recordIoSample(bytesRead, safeIoMs, timestampMs);
}

export function snapshotMediaIoStats(
  target: RawMediaTarget,
  nowTs = nowClockMs()
): { totalBytes: number; speedMbSec: number } {
  const meter = mediaIoMeterMap.get(target);
  if (!meter || meter.totalBytes <= 0) {
    return { totalBytes: 0, speedMbSec: 0 };
  }

  // Extract continuous post-pause window from recent samples (reset window across >1200ms pause gaps)
  const cutoff = nowTs - 2500;
  let startIdx = 0;
  for (let i = 0; i < meter.samples.length; i++) {
    if (meter.samples[i].ts < cutoff) {
      startIdx = i + 1;
      continue;
    }
    if (i > startIdx && meter.samples[i].ts - meter.samples[i - 1].ts > 1200) {
      startIdx = i;
    }
  }
  const activeSamples = meter.samples.slice(startIdx);

  if (activeSamples.length >= 2) {
    let windowBytes = 0;
    let windowSpanMs = Math.max(0.5, activeSamples[0].ioMs);
    for (let i = 0; i < activeSamples.length; i++) {
      windowBytes += activeSamples[i].bytes;
      if (i > 0) {
        const delta = Math.max(0, activeSamples[i].ts - activeSamples[i - 1].ts);
        windowSpanMs += delta <= 800 ? delta : activeSamples[i].ioMs;
      }
    }
    const rawWindowMbSec = Number(((windowBytes / BYTES_PER_SI_MB) / (Math.max(1, windowSpanMs) / 1000)).toFixed(1));
    return { totalBytes: meter.totalBytes, speedMbSec: rawWindowMbSec };
  }

  if (activeSamples.length === 1) {
    const s = activeSamples[0];
    const spanMs = Math.max(10, s.ioMs);
    const speedMbSec = Number(((s.bytes / BYTES_PER_SI_MB) / (spanMs / 1000)).toFixed(1));
    return { totalBytes: meter.totalBytes, speedMbSec };
  }

  const totalSpanMs = Math.max(20, meter.activeWallMs, meter.totalIoMs);
  const avgMbSec = Number(((meter.totalBytes / BYTES_PER_SI_MB) / (totalSpanMs / 1000)).toFixed(1));
  return { totalBytes: meter.totalBytes, speedMbSec: avgMbSec };
}

export function createScopedProgressReporter(
  target: RawMediaTarget,
  onProgress?: RecoveryProgressCallback
): RecoveryProgressCallback | undefined {
  if (!onProgress) return undefined;
  return (info: RecoveryProgressInfo) => {
    const meter = mediaIoMeterMap.get(target);
    const io = snapshotMediaIoStats(target);
    const resolvedBytes = info.scannedBytes ?? (io.totalBytes > 0 ? io.totalBytes : undefined);
    const resolvedSpeed =
      info.scanSpeedMbSec !== undefined
        ? info.scanSpeedMbSec
        : io.speedMbSec > 0
        ? io.speedMbSec
        : undefined;

    let computedEta = info.etaSeconds;
    if (computedEta === undefined && meter) {
      const snap = meter.tracker.updateProgress({
        percent: info.percent,
        completedUnits: info.processedUnits,
        totalUnits: info.totalUnits,
        scannedBytes: resolvedBytes,
        totalTargetBytes: info.totalScanBytes,
        measuredSpeedMbSec: resolvedSpeed,
        stageKey: info.stageKey,
        byteLinearStage: info.byteLinearStage
      });
      computedEta = snap.etaSeconds;
    }

    onProgress({
      ...info,
      scannedBytes: resolvedBytes,
      scanSpeedMbSec: resolvedSpeed,
      etaSeconds: computedEta
    });
  };
}


export const yieldToUi = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getMediaSectorSize(target: RawMediaTarget): number {
  const base = unwrapBaseMediaTarget(target);
  if (base.kind === 'tauri_drive') {
    return base.drive.hardwareSpecs?.logicalSectorSize || 512;
  }
  if (base.kind === 'local_file') {
    return base.sectorSize >= 512 ? base.sectorSize : 512;
  }
  return 512;
}

export function getMediaTotalBytes(target: RawMediaTarget): number {
  const base = unwrapBaseMediaTarget(target);
  if (base.kind === 'tauri_drive') {
    const sec = getMediaSectorSize(base);
    return Math.max(0, (base.drive.totalSectors || 0) * sec);
  }
  if (base.kind === 'local_file') {
    return base.file.size;
  }
  return base.kind === 'hex_buffer' ? base.bytes.length : 0;
}

/**
 * Reads an arbitrary byte slice from either a Tauri PhysicalDrive, HTML5 File, raw Uint8Array,
 * or a transparent DecryptedVolumeOverlay wrapper (BitLocker / LUKS).
 */
export async function readMediaByteRange(
  target: RawMediaTarget,
  byteOffset: number,
  length: number
): Promise<Uint8Array> {
  const safeOffset = Math.max(0, Math.floor(byteOffset));
  const safeLength = Math.max(0, Math.floor(length));
  if (safeLength === 0) return new Uint8Array(0);

  const trackIo = mediaIoMeterMap.has(target);
  const ioT0 = trackIo ? nowClockMs() : 0;
  const finishRead = (bytes: Uint8Array): Uint8Array => {
    if (trackIo && bytes.length > 0) {
      const tEnd = nowClockMs();
      recordMediaIoSample(target, bytes.length, tEnd - ioT0, tEnd);
    }
    return bytes;
  };

  if (target.kind === 'decrypted_overlay') {
    const totalMedia = getMediaTotalBytes(target.baseTarget);
    if (safeOffset >= totalMedia) return new Uint8Array(0);
    const reqEnd = Math.min(totalMedia, safeOffset + safeLength);
    const out = new Uint8Array(reqEnd - safeOffset);
    const sortedOverlays = [...target.overlays].sort((a, b) => a.volumeOffsetBytes - b.volumeOffsetBytes);

    let pos = safeOffset;
    while (pos < reqEnd) {
      const ov = sortedOverlays.find(
        o => pos >= o.volumeOffsetBytes && pos < o.volumeOffsetBytes + o.volumeLengthBytes
      );

      if (!ov) {
        let nextBoundary = reqEnd;
        for (const o of sortedOverlays) {
          if (o.volumeOffsetBytes > pos && o.volumeOffsetBytes < nextBoundary) {
            nextBoundary = o.volumeOffsetBytes;
          }
        }
        const chunkLen = nextBoundary - pos;
        const raw = await readMediaByteRange(target.baseTarget, pos, chunkLen);
        out.set(raw.subarray(0, Math.min(raw.length, chunkLen)), pos - safeOffset);
        pos = nextBoundary;
        continue;
      }

      const ovEnd = ov.volumeOffsetBytes + ov.volumeLengthBytes;
      const spanEnd = Math.min(reqEnd, ovEnd);
      const relStart = pos - ov.volumeOffsetBytes;
      const relEnd = spanEnd - ov.volumeOffsetBytes;

      if (relStart < ov.payloadLengthBytes) {
        const clampedRelEnd = Math.min(relEnd, ov.payloadLengthBytes);
        let writeRel = relStart;

        if (ov.plaintextPrefixBytes && ov.plaintextPrefixBytes.length > 0 && writeRel < ov.plaintextPrefixBytes.length) {
          const prefixEnd = Math.min(clampedRelEnd, ov.plaintextPrefixBytes.length);
          const prefixLen = prefixEnd - writeRel;
          out.set(ov.plaintextPrefixBytes.subarray(writeRel, prefixEnd), pos - safeOffset);
          writeRel += prefixLen;
        }

        if (writeRel < clampedRelEnd) {
          const secSz = Math.max(512, ov.cryptoSectorSize);
          const firstSec = Math.floor(writeRel / secSz);
          const lastSec = Math.floor((clampedRelEnd - 1) / secSz);
          const physStart = ov.volumeOffsetBytes + ov.payloadOffsetBytes + firstSec * secSz;
          const physLen = (lastSec - firstSec + 1) * secSz;
          const cipherBuf = await readMediaByteRange(target.baseTarget, physStart, physLen);

          for (let secIdx = firstSec; secIdx <= lastSec; secIdx++) {
            const bufOff = (secIdx - firstSec) * secSz;
            if (bufOff + secSz > cipherBuf.length) break;
            const plainSec = ov.decryptSector(secIdx, cipherBuf.subarray(bufOff, bufOff + secSz));
            const secRelStart = secIdx * secSz;
            const copyStart = Math.max(writeRel, secRelStart);
            const copyEnd = Math.min(clampedRelEnd, secRelStart + secSz);
            if (copyEnd > copyStart) {
              out.set(
                plainSec.subarray(copyStart - secRelStart, copyEnd - secRelStart),
                ov.volumeOffsetBytes + copyStart - safeOffset
              );
            }
          }
        }
      }

      pos = spanEnd;
    }

    return finishRead(out);
  }

  if (target.kind === 'hex_buffer') {
    if (safeOffset >= target.bytes.length) return new Uint8Array(0);
    return finishRead(target.bytes.slice(safeOffset, Math.min(target.bytes.length, safeOffset + safeLength)));
  }

  if (target.kind === 'local_file') {
    if (safeOffset >= target.file.size) return new Uint8Array(0);
    const end = Math.min(target.file.size, safeOffset + safeLength);
    const buf = await target.file.slice(safeOffset, end).arrayBuffer();
    return finishRead(new Uint8Array(buf));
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
  return finishRead(out.slice(intraSkip, Math.min(written, intraSkip + safeLength)));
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
    const baseKind = unwrapBaseMediaTarget(target).kind;
    if (baseKind === 'local_file' || baseKind === 'hex_buffer') {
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
  const baseTarget = unwrapBaseMediaTarget(target);
  const destTrim = destPathOrFolderName.trim();
  const destUpper = destTrim.toUpperCase();
  const destLetterMatch = destUpper.match(/^([A-Z]):[\\/]?/);

  if (baseTarget.kind === 'tauri_drive') {
    const mountNorm = (baseTarget.drive.mountPoint || '').trim().toUpperCase();
    const mountLetterMatch = mountNorm.match(/^([A-Z]):/);
    const extraMounts = (baseTarget.drive.hardwareSpecs?.partitions || [])
      .map(p => (p.letterOrMount || '').trim().toUpperCase())
      .filter(Boolean);

    if (destLetterMatch) {
      const dChar = destLetterMatch[1];
      if (mountLetterMatch && mountLetterMatch[1] === dChar) {
        return {
          safe: false,
          isSameDrive: true,
          reason: `복구 대상 경로(${dChar}:)가 스캔 원본 드라이브(${baseTarget.drive.model || mountNorm})와 동일한 볼륨입니다. 삭제된 클러스터 덮어쓰기를 방지하기 위해 차단되었습니다.`
        };
      }
      if (extraMounts.some(m => m.startsWith(`${dChar}:`))) {
        return {
          safe: false,
          isSameDrive: true,
          reason: `복구 대상 드라이브(${dChar}:)가 원본 물리 디스크(${baseTarget.drive.model})에 속한 파티션입니다. 다른 물리 드라이브를 지정하세요.`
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
  } else if (baseTarget.kind === 'local_file') {
    const fName = baseTarget.file.name.trim().toLowerCase();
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

export function readU16Be(buf: Uint8Array, off: number): number {
  if (off + 1 >= buf.length) return 0;
  return ((buf[off] << 8) | buf[off + 1]) >>> 0;
}

export function readU32Be(buf: Uint8Array, off: number): number {
  if (off + 3 >= buf.length) return 0;
  return (((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0);
}

export function readU64Be(buf: Uint8Array, off: number): number {
  if (off + 7 >= buf.length) return 0;
  return readU32Be(buf, off) * 4294967296 + readU32Be(buf, off + 4);
}

export function readU16Le(buf: Uint8Array, off: number): number {
  if (off + 1 >= buf.length) return 0;
  return (buf[off] | (buf[off + 1] << 8)) >>> 0;
}

export function readU32Le(buf: Uint8Array, off: number): number {
  if (off + 3 >= buf.length) return 0;
  return ((buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0);
}

export function readU64Le(buf: Uint8Array, off: number): number {
  if (off + 7 >= buf.length) return 0;
  return readU32Le(buf, off + 4) * 4294967296 + readU32Le(buf, off);
}

export function readSignedVarIntLe(buf: Uint8Array, off: number, len: number): number {
  if (len <= 0 || off + len > buf.length) return 0;
  let val = 0;
  for (let i = 0; i < len; i++) val += buf[off + i] * Math.pow(256, i);
  if ((buf[off + len - 1] & 0x80) !== 0) val -= Math.pow(256, len);
  return val;
}

export function readUnsignedVarIntLe(buf: Uint8Array, off: number, len: number): number {
  if (len <= 0 || off + len > buf.length) return 0;
  let val = 0;
  for (let i = 0; i < len; i++) val += buf[off + i] * Math.pow(256, i);
  return val;
}

const utf16LeDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : null;

export function decodeUtf16LeSegment(buf: Uint8Array, start: number, charCount: number, boundEnd: number): string {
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

export function classifyExtensionCategory(ext: string): RecoveredFileArtifact['category'] {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'cr2', 'nef', 'arw', 'dng'].includes(e)) return 'photos';
  if (['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'xml', 'json', 'csv', 'rtf', 'doc', 'xls', 'ppt'].includes(e)) return 'docs';
  if (['mp4', 'mov', 'avi', 'mkv', 'mp3', 'wav', 'flac', 'webm'].includes(e)) return 'videos';
  if (['zip', '7z', 'rar', 'gz', 'tar'].includes(e)) return 'archives';
  if (['sys', 'dll', 'exe', 'elf', 'sqlite', 'db', 'ntfs', 'boot'].includes(e)) return 'system';
  return 'other';
}

export function matchesCategoryFilter(category: RecoveredFileArtifact['category'], filter: string): boolean {
  if (!filter || filter === 'all') return true;
  return category === filter;
}

export function findSequence(haystack: Uint8Array, needle: number[], fromIdx: number, maxSearchIdx: number): number {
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

export function estimateJpegEnd(buf: Uint8Array, start: number, maxLen: number): { length: number; footerVerified: boolean } {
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

export function estimatePngEnd(buf: Uint8Array, start: number, maxLen: number): { length: number; footerVerified: boolean } {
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

export function detectUtf16LeAsciiNeedle(buf: Uint8Array, start: number, len: number, asciiWord: string): boolean {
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

export function detectAsciiSubstr(buf: Uint8Array, start: number, len: number, needle: string): boolean {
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

export function detectTrimmedPayloadEnd(rawBytes: Uint8Array, sigName: string, fileExtension = ''): { trimmedLen: number; footerVerified: boolean } {
  const ext = (fileExtension || sigName || '').toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg' || sigName.includes('JPEG')) {
    const res = estimateJpegEnd(rawBytes, 0, rawBytes.length);
    if (res.footerVerified) return { trimmedLen: res.length, footerVerified: true };
  } else if (ext === 'png' || sigName.includes('PNG')) {
    const res = estimatePngEnd(rawBytes, 0, rawBytes.length);
    if (res.footerVerified) return { trimmedLen: res.length, footerVerified: true };
  } else if (ext === 'pdf' || sigName.includes('PDF')) {
    const eof = findSequence(rawBytes, [0x25, 0x25, 0x45, 0x4f, 0x46], 5, rawBytes.length - 5);
    if (eof > 5) return { trimmedLen: eof + 5, footerVerified: true };
  } else if (ext === 'zip' || ext === 'docx' || ext === 'xlsx' || ext === 'pptx' || sigName.includes('ZIP')) {
    const eocd = findSequence(rawBytes, [0x50, 0x4b, 0x05, 0x06], 30, rawBytes.length - 22);
    if (eocd > 30) {
      const commentLen = rawBytes[eocd + 20] | (rawBytes[eocd + 21] << 8);
      return { trimmedLen: Math.min(rawBytes.length, eocd + 22 + commentLen), footerVerified: true };
    }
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
