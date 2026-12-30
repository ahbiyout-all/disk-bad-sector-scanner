/**
 * @file scanResultDocument.ts
 * @brief Serializes and hydrates DiskSentinel Recovery Wizard scan snapshots (.dsscan.json)
 *        so users can save disk scan results to a portable document and resume file preview,
 *        ZIP/folder recovery, and partition/audit inspection later WITHOUT re-scanning the disk.
 * @license Apache-2.0
 */

import { LbaFileTraceResult } from '../types';
import {
  DetectedPartitionSummary,
  EncryptedVolumeNotice,
  formatByteSize,
  getMediaSectorSize,
  RawMediaTarget,
  readFaultTolerantRange,
  RealCloneRecoveryResult,
  RealPartitionRecoveryResult,
  RealSanitizeAuditResult,
  RecoveredFileArtifact,
  RecoveredPartitionArtifact,
  ScanCoverageReport,
  ScanDepthCustomOverrides,
  ScanDepthMode,
  streamByteSpansFaultTolerant,
  StreamingExtractionResult
} from './realRecoveryEngine';
import { enrichArtifactWithGrading } from './recoveryEnhancements';
import { enrichPartitionsWithGradingAndConflicts } from './partitionEnhancements';
import { computeCrc32Ieee } from './storedZip';
import { RecoveryCarveInspectionReport, WipePatternMode } from './recoveryDllBridge';
import { computeSectorEntropySync } from './forensicsDllBridge';
import type { RecoverySummaryData } from '../components/RecoveryCompletionSummaryModal';

export const SCAN_DOC_MAGIC = 'DISKSENTINEL_SCAN_DOC_V1' as const;
export const SCAN_DOC_SCHEMA_VERSION = 1 as const;

// Safe payload embedding limits for portable JSON scan documents
export const MAX_SINGLE_ARTIFACT_EMBED_BYTES = 2 * 1024 * 1024; // 2 MB per file
export const MAX_TOTAL_EMBED_BYTES = 28 * 1024 * 1024; // 28 MB total embedded bytes

export type WizardScenario =
  | 'deleted_files'
  | 'formatted_drive'
  | 'lost_partition'
  | 'bad_sector_clone'
  | 'carving'
  | 'mft'
  | 'sanitize';

export type WizardResultSummary =
  | {
      type: 'deleted_files' | 'formatted_drive';
      files: RecoveredFileArtifact[];
      detectedFilesystem?: string;
      detectedPartitions?: DetectedPartitionSummary[];
      scannedCount: number;
      encryptedVolumes?: EncryptedVolumeNotice[];
      coverageReport?: ScanCoverageReport;
    }
  | {
      type: 'lost_partition';
      result: RealPartitionRecoveryResult;
    }
  | {
      type: 'bad_sector_clone';
      result: RealCloneRecoveryResult;
    }
  | {
      type: 'carving';
      report: RecoveryCarveInspectionReport;
      entropy: ReturnType<typeof computeSectorEntropySync>;
      rawBytes: Uint8Array;
    }
  | {
      type: 'mft';
      trace: LbaFileTraceResult;
    }
  | {
      type: 'sanitize';
      audit: RealSanitizeAuditResult;
    };

export interface WizardScanOptionsSnapshot {
  fileFilterType: string;
  scanDepth: ScanDepthMode;
  scanDepthOverrides?: ScanDepthCustomOverrides;
  scanScopeMode: 'full_media' | 'partition' | 'custom_lba';
  customStartLba: number;
  customEndLba: number;
  includeJournalAndCarving: boolean;
  preserveFolderStructure: boolean;
  maxScanMb: number;
  cloneStartLba: number;
  cloneSectorSpan: number;
  carveTargetLba: number;
  carveInputHex: string;
  mftTargetLba: number;
  wipeMode: WipePatternMode;
  wipeSeedStr: string;
  wipeTargetLba: number;
  sanitizeApplyPatch: boolean;
}

export interface ScanTargetSnapshot {
  targetMode: 'drive' | 'file';
  targetLabel: string;
  driveId?: string;
  driveModel?: string;
  devicePhysicalPath?: string;
  mountPoint?: string;
  localFileName?: string;
  localFileSize?: number;
  localSectorSize?: number;
}

export interface SerializedRecoveredArtifact
  extends Omit<RecoveredFileArtifact, 'extractPayload' | 'streamExtractPayload'> {
  payloadBase64?: string;
  payloadEmbeddedBytes?: number;
  payloadOmittedReason?: 'too_large' | 'budget_exceeded' | 'empty_or_unreadable';
}

export type SerializedPartitionArtifact = Omit<RecoveredPartitionArtifact, 'headerBytes'> & {
  headerBytesBase64?: string;
};

export type SerializedResultSummary =
  | {
      type: 'deleted_files' | 'formatted_drive';
      detectedFilesystem?: string;
      detectedPartitions?: DetectedPartitionSummary[];
      scannedCount: number;
      encryptedVolumes?: EncryptedVolumeNotice[];
      coverageReport?: ScanCoverageReport;
    }
  | {
      type: 'lost_partition';
      result: Omit<RealPartitionRecoveryResult, 'rawHeaderTableBytes' | 'rawBackupGptBytes' | 'partitions'> & {
        rawHeaderTableBase64: string;
        rawBackupGptBase64?: string;
        partitions: SerializedPartitionArtifact[];
      };
    }
  | {
      type: 'bad_sector_clone';
      result: Omit<RealCloneRecoveryResult, 'clonedSliceBytes'> & {
        clonedSliceBase64?: string;
      };
    }
  | {
      type: 'carving';
      report: RecoveryCarveInspectionReport;
      entropy: ReturnType<typeof computeSectorEntropySync>;
      rawBytesBase64: string;
    }
  | {
      type: 'mft';
      trace: LbaFileTraceResult;
    }
  | {
      type: 'sanitize';
      audit: RealSanitizeAuditResult;
    };

export interface SavedRecoveryScanDocument {
  magic: typeof SCAN_DOC_MAGIC;
  schemaVersion: typeof SCAN_DOC_SCHEMA_VERSION;
  createdAtIso: string;
  appEngineVersion: string;
  activeScenario: WizardScenario;
  targetSnapshot: ScanTargetSnapshot;
  scanOptions: WizardScanOptionsSnapshot;
  completionSummaryData: RecoverySummaryData;
  executionLog: string[];
  resultSummary: SerializedResultSummary | null;
  artifacts: SerializedRecoveredArtifact[];
  stats: {
    totalArtifacts: number;
    embeddedPayloadArtifacts: number;
    totalEmbeddedBytes: number;
    omittedPayloadArtifacts: number;
  };
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    parts.push(String.fromCharCode.apply(null, Array.from(sub)));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export interface SerializeScanDocInput {
  appEngineVersion: string;
  activeScenario: WizardScenario;
  targetSnapshot: ScanTargetSnapshot;
  scanOptions: WizardScanOptionsSnapshot;
  completionSummaryData: RecoverySummaryData;
  executionLog: string[];
  resultSummary: WizardResultSummary | null;
  artifacts: RecoveredFileArtifact[];
  onProgress?: (processed: number, total: number) => void;
}

export async function serializeScanDocument(
  input: SerializeScanDocInput
): Promise<SavedRecoveryScanDocument> {
  const serializedArtifacts: SerializedRecoveredArtifact[] = [];
  let totalEmbeddedBytes = 0;
  let embeddedPayloadArtifacts = 0;
  let omittedPayloadArtifacts = 0;

  for (let i = 0; i < input.artifacts.length; i++) {
    const a = input.artifacts[i];
    const { extractPayload, streamExtractPayload: _streamExtract, ...rest } = a;
    let payloadBase64: string | undefined;
    let payloadEmbeddedBytes: number | undefined;
    let payloadOmittedReason: SerializedRecoveredArtifact['payloadOmittedReason'];
    let resolvedCrc32 = rest.crc32Hex;

    if (a.sizeBytes > MAX_SINGLE_ARTIFACT_EMBED_BYTES) {
      payloadOmittedReason = 'too_large';
      omittedPayloadArtifacts++;
    } else if (totalEmbeddedBytes >= MAX_TOTAL_EMBED_BYTES) {
      payloadOmittedReason = 'budget_exceeded';
      omittedPayloadArtifacts++;
    } else {
      try {
        const bytes = await extractPayload();
        if (bytes.length === 0) {
          payloadOmittedReason = 'empty_or_unreadable';
          omittedPayloadArtifacts++;
        } else if (bytes.length > MAX_SINGLE_ARTIFACT_EMBED_BYTES) {
          payloadOmittedReason = 'too_large';
          omittedPayloadArtifacts++;
        } else if (totalEmbeddedBytes + bytes.length > MAX_TOTAL_EMBED_BYTES) {
          payloadOmittedReason = 'budget_exceeded';
          omittedPayloadArtifacts++;
        } else {
          payloadBase64 = uint8ArrayToBase64(bytes);
          payloadEmbeddedBytes = bytes.length;
          totalEmbeddedBytes += bytes.length;
          embeddedPayloadArtifacts++;
          if (!resolvedCrc32) {
            const crc = computeCrc32Ieee(bytes);
            resolvedCrc32 = `0x${crc.toString(16).toUpperCase().padStart(8, '0')}`;
          }
        }
      } catch {
        payloadOmittedReason = 'empty_or_unreadable';
        omittedPayloadArtifacts++;
      }
    }

    serializedArtifacts.push({
      ...rest,
      crc32Hex: resolvedCrc32,
      sizeFormatted: rest.sizeFormatted || formatByteSize(rest.sizeBytes),
      ...(payloadBase64 ? { payloadBase64, payloadEmbeddedBytes } : {}),
      ...(payloadOmittedReason ? { payloadOmittedReason } : {})
    });

    if (input.onProgress && (i % 8 === 0 || i === input.artifacts.length - 1)) {
      input.onProgress(i + 1, input.artifacts.length);
    }
  }

  let serializedSummary: SerializedResultSummary | null = null;
  if (input.resultSummary) {
    const rs = input.resultSummary;
    if (rs.type === 'deleted_files' || rs.type === 'formatted_drive') {
      serializedSummary = {
        type: rs.type,
        detectedFilesystem: rs.detectedFilesystem,
        ...(rs.detectedPartitions && rs.detectedPartitions.length > 0
          ? { detectedPartitions: rs.detectedPartitions }
          : {}),
        scannedCount: rs.scannedCount,
        ...(rs.coverageReport ? { coverageReport: rs.coverageReport } : {}),
        ...(rs.encryptedVolumes && rs.encryptedVolumes.length > 0
          ? { encryptedVolumes: rs.encryptedVolumes }
          : {})
      };
    } else if (rs.type === 'lost_partition') {
      const { rawHeaderTableBytes, rawBackupGptBytes, partitions, ...restRes } = rs.result;
      serializedSummary = {
        type: 'lost_partition',
        result: {
          ...restRes,
          rawHeaderTableBase64: uint8ArrayToBase64(rawHeaderTableBytes),
          ...(rawBackupGptBytes && rawBackupGptBytes.length > 0
            ? { rawBackupGptBase64: uint8ArrayToBase64(rawBackupGptBytes) }
            : {}),
          partitions: partitions.map(p => {
            const { headerBytes, ...pRest } = p;
            return {
              ...pRest,
              ...(headerBytes && headerBytes.length > 0
                ? { headerBytesBase64: uint8ArrayToBase64(headerBytes) }
                : {})
            };
          })
        }
      };
    } else if (rs.type === 'bad_sector_clone') {
      const { clonedSliceBytes, ...restRes } = rs.result;
      const canEmbedSlice =
        clonedSliceBytes &&
        clonedSliceBytes.length > 0 &&
        clonedSliceBytes.length <= 8 * 1024 * 1024;
      serializedSummary = {
        type: 'bad_sector_clone',
        result: {
          ...restRes,
          ...(canEmbedSlice
            ? { clonedSliceBase64: uint8ArrayToBase64(clonedSliceBytes) }
            : {})
        }
      };
    } else if (rs.type === 'carving') {
      serializedSummary = {
        type: 'carving',
        report: rs.report,
        entropy: rs.entropy,
        rawBytesBase64: uint8ArrayToBase64(
          rs.rawBytes.subarray(0, Math.min(rs.rawBytes.length, MAX_SINGLE_ARTIFACT_EMBED_BYTES))
        )
      };
    } else if (rs.type === 'mft') {
      serializedSummary = {
        type: 'mft',
        trace: rs.trace
      };
    } else if (rs.type === 'sanitize') {
      serializedSummary = {
        type: 'sanitize',
        audit: rs.audit
      };
    }
  }

  return {
    magic: SCAN_DOC_MAGIC,
    schemaVersion: SCAN_DOC_SCHEMA_VERSION,
    createdAtIso: new Date().toISOString(),
    appEngineVersion: input.appEngineVersion,
    activeScenario: input.activeScenario,
    targetSnapshot: input.targetSnapshot,
    scanOptions: input.scanOptions,
    completionSummaryData: input.completionSummaryData,
    executionLog: input.executionLog,
    resultSummary: serializedSummary,
    artifacts: serializedArtifacts,
    stats: {
      totalArtifacts: serializedArtifacts.length,
      embeddedPayloadArtifacts,
      totalEmbeddedBytes,
      omittedPayloadArtifacts
    }
  };
}

export function parseScanDocumentJson(jsonText: string): SavedRecoveryScanDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText, (key, value) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return undefined;
      }
      return value;
    });
  } catch {
    throw new Error('올바른 JSON 형식의 디스크 스캔 결과 문서가 아닙니다.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('스캔 결과 문서 구조가 손상되었거나 비어 있습니다.');
  }
  const doc = parsed as Partial<SavedRecoveryScanDocument>;
  if (doc.magic !== SCAN_DOC_MAGIC || doc.schemaVersion !== SCAN_DOC_SCHEMA_VERSION) {
    throw new Error(
      '지원되지 않는 문서 형식입니다. DiskSentinel 스캔 결과 문서(.dsscan.json)를 선택해 주세요.'
    );
  }
  if (!Array.isArray(doc.artifacts) || !doc.activeScenario) {
    throw new Error('스캔 결과 문서에 아티팩트 목록 또는 시나리오 메타데이터가 누락되었습니다.');
  }
  doc.artifacts = doc.artifacts.filter(
    (item): item is SavedRecoveryScanDocument['artifacts'][number] =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof item.id === 'string' &&
      typeof item.name === 'string' &&
      typeof item.sizeBytes === 'number' &&
      Number.isFinite(item.sizeBytes) &&
      item.sizeBytes >= 0
  );
  return doc as SavedRecoveryScanDocument;
}

async function readClusterRangesFallback(
  target: RawMediaTarget,
  ranges: Array<{ startLba: number; endLba: number }>,
  expectedSizeBytes: number
): Promise<Uint8Array> {
  const secSize = getMediaSectorSize(target);
  const chunks: Uint8Array[] = [];
  let collected = 0;
  const maxBytes = expectedSizeBytes > 0 ? expectedSizeBytes : 16 * 1024 * 1024;

  for (const r of ranges) {
    if (collected >= maxBytes) break;
    const sectorCount = Math.max(1, r.endLba - r.startLba + 1);
    const wantBytes = Math.min(sectorCount * secSize, maxBytes - collected);
    const res = await readFaultTolerantRange(target, r.startLba * secSize, wantBytes);
    if (res.bytes.length > 0) {
      chunks.push(res.bytes);
      collected += res.bytes.length;
    }
  }
  if (chunks.length === 0) return new Uint8Array(0);
  const out = new Uint8Array(Math.min(collected, maxBytes));
  let offset = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, out.length - offset);
    if (take <= 0) break;
    out.set(c.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

export function hydrateArtifactsFromScanDocument(
  doc: SavedRecoveryScanDocument,
  resolveMediaTargetFn?: () => RawMediaTarget | null
): RecoveredFileArtifact[] {
  return doc.artifacts.map(item => {
    const { payloadBase64, payloadEmbeddedBytes: _e, payloadOmittedReason: _o, ...meta } = item;
    let decodedCache: Uint8Array | null = null;

    const extractPayload = async (): Promise<Uint8Array> => {
      if (payloadBase64 && payloadBase64.length > 0) {
        if (!decodedCache) {
          decodedCache = base64ToUint8Array(payloadBase64);
        }
        return new Uint8Array(decodedCache);
      }

      // Direct LBA/runlist fallback read (without re-scanning) if original target is attached
      const liveTarget = resolveMediaTargetFn ? resolveMediaTargetFn() : null;
      if (liveTarget) {
        if (meta.clusterRanges && meta.clusterRanges.length > 0) {
          const fromRuns = await readClusterRangesFallback(
            liveTarget,
            meta.clusterRanges,
            meta.sizeBytes
          );
          if (fromRuns.length > 0) return fromRuns;
        }
        if (meta.offsetBytes >= 0 && meta.sizeBytes > 0) {
          const slice = await readFaultTolerantRange(
            liveTarget,
            meta.offsetBytes,
            meta.sizeBytes
          );
          if (slice.bytes.length > 0) return slice.bytes;
        }
      }

      return new Uint8Array(0);
    };

    const streamExtractPayload = async (
      onChunk: (chunk: Uint8Array) => Promise<void> | void,
      options?: {
        signal?: AbortSignal;
        maxRetries?: number;
        onProgress?: (writtenBytes: number, totalBytes: number) => void;
      }
    ): Promise<StreamingExtractionResult> => {
      if (payloadBase64 && payloadBase64.length > 0) {
        if (!decodedCache) {
          decodedCache = base64ToUint8Array(payloadBase64);
        }
        const chunkLen = 2 * 1024 * 1024;
        let written = 0;
        let aborted = false;
        for (let off = 0; off < decodedCache.length; off += chunkLen) {
          if (options?.signal?.aborted) {
            aborted = true;
            break;
          }
          const sub = decodedCache.subarray(off, Math.min(decodedCache.length, off + chunkLen));
          await onChunk(sub);
          written += sub.length;
          options?.onProgress?.(written, decodedCache.length);
        }
        return {
          bytesWritten: written,
          aborted,
          damageReport: meta.damageReport ?? {
            totalBytesRequested: decodedCache.length,
            totalBytesRead: written,
            totalSectorsChecked: Math.max(1, Math.ceil(decodedCache.length / 512)),
            totalRetries: 0,
            zeroPaddedSectors: meta.zeroPaddedSectors ?? 0,
            zeroPaddedBytes: (meta.zeroPaddedSectors ?? 0) * 512,
            intactRatePct: 100,
            damagedSectors: []
          }
        };
      }

      const liveTarget = resolveMediaTargetFn ? resolveMediaTargetFn() : null;
      if (liveTarget) {
        const secSize = getMediaSectorSize(liveTarget);
        const spans: Array<{ byteOffset: number; byteLength: number }> = [];
        if (meta.clusterRanges && meta.clusterRanges.length > 0) {
          for (const r of meta.clusterRanges) {
            const len = Math.max(1, r.endLba - r.startLba + 1) * secSize;
            spans.push({ byteOffset: r.startLba * secSize, byteLength: len });
          }
        } else if (meta.offsetBytes >= 0 && meta.sizeBytes > 0) {
          spans.push({ byteOffset: meta.offsetBytes, byteLength: meta.sizeBytes });
        }
        if (spans.length > 0) {
          return streamByteSpansFaultTolerant(
            liveTarget,
            spans,
            meta.sizeBytes,
            undefined,
            onChunk,
            options
          );
        }
      }

      return {
        bytesWritten: 0,
        aborted: false,
        damageReport: meta.damageReport ?? {
          totalBytesRequested: meta.sizeBytes,
          totalBytesRead: 0,
          totalSectorsChecked: 1,
          totalRetries: 0,
          zeroPaddedSectors: meta.zeroPaddedSectors ?? 0,
          zeroPaddedBytes: (meta.zeroPaddedSectors ?? 0) * 512,
          intactRatePct: 0,
          damagedSectors: []
        }
      };
    };

    return enrichArtifactWithGrading({
      ...meta,
      extractPayload,
      streamExtractPayload
    });
  });
}

export function hydrateResultSummaryFromScanDocument(
  doc: SavedRecoveryScanDocument,
  hydratedArtifacts: RecoveredFileArtifact[]
): WizardResultSummary | null {
  const rs = doc.resultSummary;
  if (!rs) return null;

  if (rs.type === 'deleted_files' || rs.type === 'formatted_drive') {
    return {
      type: rs.type,
      files: hydratedArtifacts,
      detectedFilesystem: rs.detectedFilesystem,
      ...(rs.detectedPartitions && rs.detectedPartitions.length > 0
        ? { detectedPartitions: rs.detectedPartitions }
        : {}),
      scannedCount: rs.scannedCount,
      ...(rs.coverageReport ? { coverageReport: rs.coverageReport } : {}),
      ...(rs.encryptedVolumes && rs.encryptedVolumes.length > 0
        ? { encryptedVolumes: rs.encryptedVolumes }
        : {})
    };
  }
  if (rs.type === 'lost_partition') {
    const { rawHeaderTableBase64, rawBackupGptBase64, partitions, ...restRes } = rs.result;
    const rawParts: RecoveredPartitionArtifact[] = partitions.map(p => {
      const { headerBytesBase64, ...pRest } = p;
      return {
        ...pRest,
        ...(headerBytesBase64 ? { headerBytes: base64ToUint8Array(headerBytesBase64) } : {})
      };
    });
    const totalSectorsHint =
      restRes.totalMediaSectors ||
      rawParts.reduce((mx, p) => Math.max(mx, p.endLba + 34), 0);
    const enriched = enrichPartitionsWithGradingAndConflicts(rawParts, totalSectorsHint, {
      primaryGptHeaderValid: restRes.gptHeaderCrcValid,
      primaryGptEntriesValid: restRes.gptEntriesCrcValid,
      backupGptHeaderValid: restRes.backupGptHeaderCrcValid,
      backupGptEntriesValid: restRes.backupGptEntriesCrcValid,
      mbrSigValid: restRes.mbrSignatureValid
    });
    return {
      type: 'lost_partition',
      result: {
        ...restRes,
        totalMediaSectors: totalSectorsHint,
        conflictGroupCount: enriched.conflictGroupCount,
        overlappingPairCount: enriched.overlappingPairCount,
        rawHeaderTableBytes: base64ToUint8Array(rawHeaderTableBase64),
        ...(rawBackupGptBase64 ? { rawBackupGptBytes: base64ToUint8Array(rawBackupGptBase64) } : {}),
        partitions: enriched.partitions
      }
    };
  }
  if (rs.type === 'bad_sector_clone') {
    const { clonedSliceBase64, ...restRes } = rs.result;
    return {
      type: 'bad_sector_clone',
      result: {
        ...restRes,
        ...(clonedSliceBase64
          ? { clonedSliceBytes: base64ToUint8Array(clonedSliceBase64) }
          : {})
      }
    };
  }
  if (rs.type === 'carving') {
    return {
      type: 'carving',
      report: rs.report,
      entropy: rs.entropy,
      rawBytes: base64ToUint8Array(rs.rawBytesBase64)
    };
  }
  if (rs.type === 'mft') {
    return {
      type: 'mft',
      trace: rs.trace
    };
  }
  if (rs.type === 'sanitize') {
    return {
      type: 'sanitize',
      audit: rs.audit
    };
  }
  return null;
}
