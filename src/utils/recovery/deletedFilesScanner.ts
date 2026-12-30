/**
 * @file deletedFilesScanner.ts
 * @brief Filesystem deleted-file recovery engine (NTFS $MFT/$I30/$UsnJrnl/$Recycle.Bin,
 *        FAT32 0xE5 + LFN, exFAT, ext4 + JBD2) with cluster collision mapping and deduplication.
 * @license Apache-2.0
 */

import type { VbrBootInfo } from "../../types";
import { isBrowserMountedDrive } from "../browserImageMount";
import { computeThroughputMbSec, isTauriDesktopRuntime } from "../nativeDriveEngine";
import { detectVbrBootInfo } from "../partitionParser";
import {
  DeepRecoverNativeArtifact,
  getDeepRecoverDllStatus,
  readArtifactBytesViaDeepRecoverDllNative,
  readArtifactReportViaDeepRecoverDllNative,
  runNativeDeepRecoverScan
} from "../deepRecoverDllBridge";
import {
  correlateWindowsRecycleBinArtifacts,
  deduplicateRecoveredArtifacts,
  enrichRecoveredArtifactOriginalNames,
  KnownFilenameHint,
  RecycleBinIMetadata,
  ScanPauseController
} from "../recoveryEnhancements";
import {
  ArtifactEntryStatus,
  ArtifactValidationState,
  beginMediaIoMeter,
  classifyExtensionCategory,
  createScopedProgressReporter,
  EncryptedVolumeNotice,
  endMediaIoMeter,
  formatByteSize,
  getMediaSectorSize,
  getMediaTotalBytes,
  mapNativeValidationState,
  matchesCategoryFilter,
  PartitionContinuationCursor,
  RawMediaTarget,
  readFaultTolerantRange,
  readMediaByteRange,
  RecoveredFileArtifact,
  RecoveryProgressCallback,
  RecoveryProgressInfo,
  resolveScanDepthProfile,
  ScanContinuationState,
  ScanCoverageReport,
  ScanCoverageStageId,
  ScanDepthCustomOverrides,
  ScanDepthMode,
  ScanStageCoverage,
  streamByteSpansFaultTolerant
} from "./recoveryMediaIo";
import { scanLostPartitionsReal } from "./partitionScanner";
import { scanSignatureCarvingReal } from "./signatureCarver";
import {
  NumericSpan,
  findBadSectorOverlap,
  formatCollisionLabel,
  looksLikeExfatDirCluster,
  looksLikeFat32DirCluster,
  mapNativeCollisionCode,
  mapNativeJournalSource,
  mergeNumericSpans,
  pointInMergedSpans
} from "./deletedFiles/scannerHelpers";

export {
  findBadSectorOverlap,
  formatCollisionLabel,
  looksLikeExfatDirCluster,
  looksLikeFat32DirCluster,
  mapNativeCollisionCode,
  mapNativeJournalSource,
  mergeNumericSpans,
  pointInMergedSpans
};
export type { NumericSpan };
import { scanExt4PartitionDeletedFiles } from "./deletedFiles/ext4Scanner";
import { scanNtfsPartitionDeletedFiles } from "./deletedFiles/ntfsScanner";
import { scanFat32PartitionDeletedFiles } from "./deletedFiles/fat32Scanner";
import { scanExfatPartitionDeletedFiles } from "./deletedFiles/exfatScanner";
import type { FilesystemPartitionScanContext } from "./deletedFiles/scannerTypes";

export type ScanDeletedFilesRealOptions = {
  fileFilterType?: string;
  scanDepth?: ScanDepthMode;
  scanDepthOverrides?: ScanDepthCustomOverrides;
  includeUnallocatedCarving?: boolean;
  includeJournalAnalysis?: boolean;
  lbaStart?: number;
  lbaEnd?: number;
  badSectorRanges?: Array<{ startLba: number; endLba: number }>;
  continuationFrom?: ScanContinuationState;
  priorArtifacts?: RecoveredFileArtifact[];
  pauseController?: ScanPauseController;
  onLog?: (msg: string) => void;
  onProgress?: RecoveryProgressCallback;
  signal?: AbortSignal;
};

export interface ScanDeletedFilesRealResult {
  files: RecoveredFileArtifact[];
  totalEntriesScanned: number;
  detectedFilesystem: string;
  encryptedVolumes?: EncryptedVolumeNotice[];
  coverageReport: ScanCoverageReport;
  continuationState?: ScanContinuationState;
}

export async function scanDeletedFilesReal(
  target: RawMediaTarget,
  options: ScanDeletedFilesRealOptions = {}
): Promise<ScanDeletedFilesRealResult> {
  beginMediaIoMeter(target);
  try {
    return await scanDeletedFilesRealImpl(target, {
      ...options,
      onProgress: createScopedProgressReporter(target, options.onProgress)
    });
  } finally {
    endMediaIoMeter(target);
  }
}

async function scanDeletedFilesRealImpl(
  target: RawMediaTarget,
  options: ScanDeletedFilesRealOptions = {}
): Promise<ScanDeletedFilesRealResult> {
  const sectorSize = getMediaSectorSize(target);
  const totalBytes = getMediaTotalBytes(target);
  const totalSectors = Math.max(1, Math.floor(totalBytes / sectorSize));
  const lbaBoundStart = options.lbaStart !== undefined && options.lbaStart > 0 ? Math.min(totalSectors - 1, options.lbaStart) : 0;
  const lbaBoundEnd = options.lbaEnd !== undefined && options.lbaEnd > lbaBoundStart ? Math.min(totalSectors - 1, options.lbaEnd) : 0;
  const hasLbaScope = lbaBoundStart > 0 || lbaBoundEnd > 0;
  const filter = options.fileFilterType || 'all';
  const depth: ScanDepthMode = options.scanDepth || 'deep';
  const depthProfile = resolveScanDepthProfile(depth, options.scanDepthOverrides);
  const includeJournal = options.includeJournalAnalysis !== false;
  const includeCarve = options.includeUnallocatedCarving ?? depth !== 'standard';
  const priorArtifacts = options.priorArtifacts || [];
  const continuationFrom = options.continuationFrom;
  const recovered: RecoveredFileArtifact[] = [];
  const recycleBinIMap = new Map<string, RecycleBinIMetadata>();
  const knownNameHints: KnownFilenameHint[] = [];
  const encryptedVolumeMap = new Map<number, EncryptedVolumeNotice>();
  const recordDeletedEncrypted = (v: EncryptedVolumeNotice) => {
    if (!encryptedVolumeMap.has(v.startLba)) {
      encryptedVolumeMap.set(v.startLba, v);
    }
  };
  let encryptedPartitionHits = 0;
  let totalEntriesScanned = continuationFrom?.priorTotalEntriesScanned ?? 0;
  let detectedFs = continuationFrom?.detectedFilesystem || 'Raw / Signature Scan';

  const stageCoverageMap = new Map<ScanCoverageStageId, ScanStageCoverage>();
  const partitionCursors: PartitionContinuationCursor[] = [];
  let continuationCarveNextByte: number | undefined;
  let continuationCarveEndByte: number | undefined;

  const upsertStageCoverage = (entry: ScanStageCoverage) => {
    const prev = stageCoverageMap.get(entry.stage);
    if (!prev) {
      stageCoverageMap.set(entry.stage, entry);
      return;
    }
    const scanned = Math.max(prev.scanned, entry.scanned);
    const totalEstimated = Math.max(prev.totalEstimated, entry.totalEstimated, scanned);
    const coveragePct = totalEstimated > 0 ? Math.min(100, Math.round((scanned / totalEstimated) * 100)) : 100;
    stageCoverageMap.set(entry.stage, {
      ...entry,
      scanned,
      totalEstimated,
      coveragePct,
      truncated: prev.truncated || entry.truncated,
      skippedCount: Math.max(prev.skippedCount, entry.skippedCount)
    });
  };

  const buildCoverageReport = (): ScanCoverageReport => {
    const stages = Array.from(stageCoverageMap.values());
    const truncationReasons = stages
      .filter(s => s.truncated)
      .map(s =>
        s.detailNote ||
        `${s.labelKo} 상한(${s.capLimit ? s.capLimit.toLocaleString() : s.scanned.toLocaleString()}) 도달 · 미탐색 ${s.skippedCount.toLocaleString()}건`
      );
    const isTruncated = truncationReasons.length > 0;
    const overallCoveragePct =
      stages.length > 0
        ? Math.min(100, Math.round(stages.reduce((acc, s) => acc + s.coveragePct, 0) / stages.length))
        : 100;
    const nextRecommendedDepth: ScanDepthMode | undefined = isTruncated
      ? depth === 'standard'
        ? 'deep'
        : depth === 'deep'
        ? 'full'
        : undefined
      : undefined;
    return {
      appliedDepth: depth,
      isCustomProfile: depthProfile.isCustom,
      isTruncated,
      truncationReasons,
      stages,
      overallCoveragePct,
      nextRecommendedDepth
    };
  };

  let lastPartialEmitTs = 0;
  let lastPartialEmitCount = 0;
  const emitProgressWithLiveFiles = (
    percent: number,
    statusText: string,
    processedUnits?: number,
    totalUnits?: number,
    forceSnapshot = false,
    extra?: Partial<RecoveryProgressInfo>
  ) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const shouldEmit =
      forceSnapshot ||
      (recovered.length > lastPartialEmitCount && (now - lastPartialEmitTs >= 200 || recovered.length - lastPartialEmitCount >= 20));
    if (shouldEmit) {
      lastPartialEmitTs = now;
      lastPartialEmitCount = recovered.length;
    }
    const snapshotList = shouldEmit
      ? priorArtifacts.length > 0
        ? [...priorArtifacts, ...recovered]
        : recovered.slice()
      : undefined;
    options.onProgress?.({
      ...extra,
      percent,
      statusText,
      processedUnits,
      totalUnits,
      foundCount: priorArtifacts.length + recovered.length,
      coverageReport: buildCoverageReport(),
      partialFiles: snapshotList
    });
  };

  // Fast Path: Native Windows DiskSentinelDeepRecover.dll when targeting a real Tauri physical drive
  // (bypassed when resuming incrementally or applying custom per-parameter overrides so TS continuation/caps govern cleanly)
  if (
    target.kind === 'tauri_drive' &&
    isTauriDesktopRuntime() &&
    !isBrowserMountedDrive(target.drive) &&
    !continuationFrom &&
    !depthProfile.isCustom
  ) {
    const physPath = target.drive.hardwareSpecs?.devicePhysicalPath || target.drive.mountPoint;
    if (physPath) {
      const dllStatus = await getDeepRecoverDllStatus();
      if (dllStatus.nativeDllLoaded || dllStatus.backendMode === 'rust-ipc-fallback') {
        options.onProgress?.({
          percent: 12,
          statusText: dllStatus.nativeDllLoaded
            ? `네이티브 C++ DLL(${dllStatus.version})로 물리 디스크 직접 스캔 중...`
            : `네이티브 Rust DeepRecover 엔진(${dllStatus.version})으로 물리 디스크 직접 스캔 중...`
        });
        options.onLog?.(
          `[${dllStatus.nativeDllLoaded ? 'DeepRecover DLL' : 'DeepRecover Rust Engine'}] Invoking ${
            dllStatus.nativeDllLoaded ? 'native C++ DSDR_ScanDeletedFilesystemArtifacts' : 'Rust deep_recover_scan_media'
          } on ${physPath}${
            hasLbaScope ? ` (LBA ${lbaBoundStart.toLocaleString()}..${(lbaBoundEnd || totalSectors - 1).toLocaleString()})` : ''
          }...`
        );
        const rawDepth = depth === 'full' ? 2 : depth === 'deep' ? 1 : 0;
        const depthFlags = rawDepth | (!includeCarve ? 0x100 : 0) | (!includeJournal ? 0x200 : 0);
        const nativeScanT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const nativeRes = await runNativeDeepRecoverScan({
          targetPath: physPath,
          mode: 'deleted',
          depthMode: depthFlags,
          maxScanBytes: 0,
          sectorSize,
          lbaStartHint: lbaBoundStart > 0 ? lbaBoundStart : undefined,
          lbaEndHint: lbaBoundEnd > 0 ? lbaBoundEnd : undefined
        });
        const nativeScanElapsedMs = Math.max(
          10,
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - nativeScanT0
        );
        if (
          nativeRes &&
          (nativeRes.engineSource === 'native-deep-recover-dll' ||
            nativeRes.engineSource === 'rust-ipc-fallback') &&
          nativeRes.artifacts.length > 0 &&
          !options.signal?.aborted
        ) {
          const isDllAccelerated = nativeRes.engineSource === 'native-deep-recover-dll';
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
            const isCarvedOrigin =
              cState === 'carved_unallocated' ||
              Boolean((na.journalFlags ?? 0) & 0x40) ||
              na.sourceKind === 6;
            const entryStatus: ArtifactEntryStatus = !na.isDeleted
              ? 'existing'
              : isCarvedOrigin
              ? 'carved'
              : 'deleted';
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
              status:
                entryStatus === 'existing'
                  ? cState === 'bad_sector_overlap'
                    ? formatCollisionLabel(cState, cPct)
                    : 'Existing (Active in Folder)'
                  : formatCollisionLabel(cState, cPct),
              sourceMethod: na.sourceMethod,
              entryStatus,
              shannonEntropy: na.shannonEntropy > 0 ? na.shannonEntropy : undefined,
              crc32Hex: na.crc32 ? `0x${na.crc32.toString(16).toUpperCase().padStart(8, '0')}` : undefined,
              footerVerified: na.footerVerified,
              validationState: resolvedVal,
              validationNote: valNote,
              zeroPaddedSectors: zeroPadEst,
              collisionState: cState,
              conflictPct: cPct,
              conflictingOwnerHint: cHint,
              deletedTimestampIso: entryStatus === 'existing' ? undefined : tsIso,
              modifiedTimestampIso: tsIso,
              journalSource:
                entryStatus === 'existing'
                  ? `${mapNativeJournalSource(na.journalFlags, na.fsKind) || 'FS'} (Active)`
                  : mapNativeJournalSource(na.journalFlags, na.fsKind),
              isOrphanPath: entryStatus === 'existing' ? false : Boolean((na.journalFlags ?? 0) & 0x38),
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
          const enrichedNative = await enrichRecoveredArtifactOriginalNames(correlatedNative, {
            knownHints: knownNameHints,
            onLog: options.onLog,
            signal: options.signal,
            readHeaderBytes: async artifact => {
              if (artifact.offsetBytes > 0 && artifact.sizeBytes > 0 && target.kind === 'tauri_drive') {
                try {
                  const head = await readMediaByteRange(target, artifact.offsetBytes, Math.min(65536, artifact.sizeBytes));
                  if (head && head.length >= 8) return head;
                } catch {
                  // fallback to extractPayload below
                }
              }
              if (artifact.sizeBytes <= 8 * 1024 * 1024) {
                return artifact.extractPayload();
              }
              return null;
            },
            readTailBytes: async artifact => {
              if (artifact.offsetBytes > 0 && artifact.sizeBytes > 65536 && target.kind === 'tauri_drive') {
                try {
                  const tailLen = Math.min(131072, artifact.sizeBytes);
                  const tailOff = artifact.offsetBytes + (artifact.sizeBytes - tailLen);
                  const tail = await readMediaByteRange(target, tailOff, tailLen);
                  if (tail && tail.length >= 16) return tail;
                } catch {
                  // ignore tail read error
                }
              }
              return null;
            }
          });
          const finalNative = deduplicateRecoveredArtifacts(enrichedNative, options.onLog);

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
          const estNativeBytes = Math.max(
            nativeRes.scannedUnits * Math.max(sectorSize, 1024),
            finalNative.reduce((acc, a) => acc + Math.min(a.sizeBytes, 4096), 0)
          );
          const nativeSpeedMbSec = computeThroughputMbSec(estNativeBytes, nativeScanElapsedMs);
          const nativeTruncated = depth !== 'full' && nativeRes.scannedUnits >= depthProfile.maxMftRecordsCap;
          upsertStageCoverage({
            stage: fsLabel === 'ext4' ? 'ext4_groups' : fsLabel === 'NTFS' ? 'ntfs_mft' : 'dir_tree',
            labelKo: `${fsLabel} 네이티브 메타데이터 스캔`,
            labelEn: `${fsLabel} Native Metadata Scan`,
            scanned: nativeRes.scannedUnits,
            totalEstimated: nativeTruncated ? Math.round(nativeRes.scannedUnits * 1.25) : Math.max(1, nativeRes.scannedUnits),
            coveragePct: nativeTruncated ? 80 : 100,
            truncated: nativeTruncated,
            skippedCount: nativeTruncated ? Math.max(1, Math.round(nativeRes.scannedUnits * 0.25)) : 0,
            capLimit: depthProfile.maxMftRecordsCap
          });
          const nativeCoverage = buildCoverageReport();
          options.onLog?.(
            `[${isDllAccelerated ? 'DeepRecover DLL' : 'DeepRecover Rust Engine'}] Completed native scan: ${nativeRes.scannedUnits.toLocaleString()} entries, ${finalNative.length} artifact(s) ready (${nativeSpeedMbSec.toFixed(1)} MB/s).`
          );
          options.onProgress?.({
            percent: 100,
            statusText: `${isDllAccelerated ? '네이티브 C++ DLL' : '네이티브 Rust 엔진'} 삭제 파일 분석 완료 (${nativeRes.scannedUnits.toLocaleString()}개 엔트리 · ${finalNative.length}건 식별)`,
            processedUnits: nativeRes.scannedUnits,
            totalUnits: nativeRes.scannedUnits,
            foundCount: finalNative.length,
            scannedBytes: estNativeBytes,
            totalScanBytes: estNativeBytes,
            scanSpeedMbSec: nativeSpeedMbSec,
            etaSeconds: 0,
            stageKey: 'native_deep_recover',
            coverageReport: nativeCoverage,
            partialFiles: finalNative
          });
          return {
            files: finalNative,
            totalEntriesScanned: nativeRes.scannedUnits,
            detectedFilesystem: fsLabel,
            coverageReport: nativeCoverage
          };
        }
      }
    }
  }

  const maxMftRecordsCap = depthProfile.maxMftRecordsCap;
  const maxDirQueueCap = depthProfile.maxDirQueueCap;
  const activeFilesPerFsCap = depthProfile.activeFilesPerFsCap;
  const discoveredOffsets = new Set<number>(continuationFrom?.discoveredOffsets ?? []);
  const activeByteSpansRaw: NumericSpan[] = [];

  options.onProgress?.({
    percent: 4,
    statusText: '파티션 테이블 및 볼륨 부트 레코드(VBR/ext4 슈퍼블록) 확인 중...',
    stageKey: 'partition_header'
  });

  const ptRes = await scanLostPartitionsReal(
    target,
    options.onLog,
    p => {
      options.onProgress?.({
        percent: 4 + Math.round(p.percent * 0.14),
        statusText: p.statusText,
        processedUnits: p.processedUnits,
        totalUnits: p.totalUnits,
        scannedBytes: p.scannedBytes,
        totalScanBytes: p.totalScanBytes,
        scanSpeedMbSec: p.scanSpeedMbSec,
        stageKey: p.stageKey ?? 'partition_scan',
        byteLinearStage: p.byteLinearStage,
        foundCount: recovered.length
      });
    },
    options.signal,
    options.pauseController,
    {
      depth,
      includeBackupGpt: true,
      includeMultiFsSuperblocks: true,
      includeFullDiskScan: !hasLbaScope
    }
  ).catch(() => null);

  if (ptRes?.encryptedVolumes) {
    for (const ev of ptRes.encryptedVolumes) {
      if (!hasLbaScope || (ev.startLba <= (lbaBoundEnd || totalSectors - 1) && ev.endLba >= lbaBoundStart)) {
        recordDeletedEncrypted(ev);
      }
    }
  }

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

    const baseCtx: FilesystemPartitionScanContext = {
      target,
      part,
      sectorSize,
      totalBytes,
      depth,
      depthProfile,
      includeJournal,
      includeCarve,
      filter,
      options,
      continuationFrom,
      priorArtifacts,
      recovered,
      recycleBinIMap,
      knownNameHints,
      discoveredOffsets,
      activeByteSpansRaw,
      partitionCursors,
      maxMftRecordsCap,
      maxDirQueueCap,
      activeFilesPerFsCap,
      getTotalEntriesScanned: () => totalEntriesScanned,
      addEntriesScanned: (delta: number) => { totalEntriesScanned += delta; },
      setDetectedFs: (fs: string) => { detectedFs = fs; },
      upsertStageCoverage,
      buildCoverageReport,
      emitProgressWithLiveFiles
    };

    // Check Linux ext4 Superblock at partition byte offset + 1024 (magic 0xEF53 at +0x38)
    if (!vbrInfo) {
      await scanExt4PartitionDeletedFiles(baseCtx);
      continue;
    }

    if (vbrInfo.encryptedKind === 'BitLocker' || vbrInfo.encryptedKind === 'LUKS') {
      const encWarn =
        vbrInfo.encryptedNote ||
        `${vbrInfo.encryptedKind} 암호화 볼륨이 감지되었습니다. 복호화 잠금 해제 후 스캔하세요.`;
      detectedFs = vbrInfo.encryptedKind;
      encryptedPartitionHits++;
      recordDeletedEncrypted({
        startLba: part.startLba,
        endLba: part.endLba,
        kind: vbrInfo.encryptedKind,
        note: encWarn
      });
      options.onLog?.(
        `[Encrypted Volume · LBA #${part.startLba.toLocaleString()}] ${encWarn} (원시 암호문 섹터에서 $MFT/FAT 파싱을 건너뜁니다)`
      );
      options.onProgress?.({
        percent: 55,
        statusText: `${vbrInfo.encryptedKind} 암호화 볼륨 감지 — 잠금 해제(복구 키) 후 스캔 필요`,
        foundCount: recovered.length
      });
      continue;
    }

    detectedFs = vbrInfo.filesystem;
    const bps = vbrInfo.bytesPerSector || sectorSize;
    const spc = Math.max(1, vbrInfo.sectorsPerCluster);
    const clusterBytes = spc * bps;

    const vbrCtx = { ...baseCtx, vbr, vbrInfo, bps, spc, clusterBytes };
    if (vbrInfo.filesystem === 'NTFS') {
      await scanNtfsPartitionDeletedFiles(vbrCtx);
    } else if (vbrInfo.filesystem === 'FAT32') {
      await scanFat32PartitionDeletedFiles(vbrCtx);
    } else if (vbrInfo.filesystem === 'exFAT') {
      await scanExfatPartitionDeletedFiles(vbrCtx);
    }
  }

  const detectedEncryptedList = Array.from(encryptedVolumeMap.values());
  const allTargetsEncrypted =
    candidatePartitions.length > 0 &&
    encryptedPartitionHits >= candidatePartitions.length &&
    recovered.length === 0;

  if (allTargetsEncrypted && detectedEncryptedList.length > 0) {
    options.onLog?.(
      `[Encrypted Volume] All scanned partition(s) are ${detectedEncryptedList[0].kind} encrypted — skipping raw signature carving over encrypted ciphertext.`
    );
  }

  // Combined / Fallback Unallocated Signature Carving (deduplicated against discovered FS artifacts, active files & encrypted spans)
  if ((includeCarve || recovered.length === 0) && !allTargetsEncrypted && !options.signal?.aborted) {
    const activeMerged = mergeNumericSpans(activeByteSpansRaw);
    options.onLog?.(
      recovered.length === 0
        ? `[Deleted Scanner] No intact MFT/FAT/exFAT/ext4 deleted entries in window — running raw signature carving fallback...`
        : `[Deleted Scanner] Augmenting FS recovery with unallocated raw signature carving (deduplicated)...`
    );
    const carveMaxBytesForRun = includeCarve
      ? depthProfile.carveMaxBytes
      : depth === 'standard'
      ? 4 * 1024 * 1024
      : 32 * 1024 * 1024;
    const carveMaxFilesForRun = includeCarve ? depthProfile.carveMaxFiles : 120;
    const carveRes = await scanSignatureCarvingReal(target, {
      fileFilterType: filter,
      maxScanBytes: carveMaxBytesForRun,
      maxFiles: carveMaxFilesForRun,
      lbaStart: lbaBoundStart > 0 ? lbaBoundStart : undefined,
      lbaEnd: lbaBoundEnd > 0 ? lbaBoundEnd : undefined,
      startByteOverride: continuationFrom?.carveNextByteOffset,
      badSectorRanges: options.badSectorRanges,
      encryptedVolumeSpans: detectedEncryptedList,
      skipPrecheckEncryptedSpans: true,
      pauseController: options.pauseController,
      onLog: options.onLog,
      onProgress: p => {
        if (p.partialFiles && p.partialFiles.length > 0) {
          const liveMerged = priorArtifacts.length > 0 ? [...priorArtifacts, ...recovered] : recovered.slice();
          for (const cf of p.partialFiles) {
            if (!discoveredOffsets.has(cf.offsetBytes) && !pointInMergedSpans(activeMerged, cf.offsetBytes)) {
              liveMerged.push({
                ...cf,
                path: `\\__Unallocated_Carved\\${cf.name}`,
                entryStatus: 'carved',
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
            scannedBytes: p.scannedBytes,
            totalScanBytes: p.totalScanBytes,
            scanSpeedMbSec: p.scanSpeedMbSec,
            etaSeconds: p.etaSeconds,
            stageKey: 'unallocated_carve',
            byteLinearStage: true,
            foundCount: liveMerged.length,
            coverageReport: buildCoverageReport(),
            partialFiles: liveMerged
          });
        } else {
          options.onProgress?.({
            percent: Math.min(99, 86 + Math.round(p.percent * 0.13)),
            statusText: p.statusText,
            processedUnits: p.processedUnits,
            totalUnits: p.totalUnits,
            scannedBytes: p.scannedBytes,
            totalScanBytes: p.totalScanBytes,
            scanSpeedMbSec: p.scanSpeedMbSec,
            etaSeconds: p.etaSeconds,
            stageKey: 'unallocated_carve',
            byteLinearStage: true,
            foundCount: priorArtifacts.length + recovered.length + (p.foundCount ?? 0),
            coverageReport: buildCoverageReport()
          });
        }
      },
      signal: options.signal
    });
    totalEntriesScanned += carveRes.sectorsScanned;
    continuationCarveNextByte = carveRes.nextByteOffset;
    continuationCarveEndByte = carveRes.endByteBound;
    const carveSpanGoal = Math.max(1, carveRes.endByteBound - (lbaBoundStart > 0 ? lbaBoundStart * sectorSize : 0));
    const carveSpanCovered = Math.max(0, carveRes.nextByteOffset - (lbaBoundStart > 0 ? lbaBoundStart * sectorSize : 0));
    upsertStageCoverage({
      stage: 'unallocated_carve',
      labelKo: '비할당 시그니처 카빙',
      labelEn: 'Unallocated Signature Carving',
      scanned: Math.min(carveSpanGoal, carveSpanCovered),
      totalEstimated: carveSpanGoal,
      coveragePct: Math.min(100, Math.round((Math.min(carveSpanGoal, carveSpanCovered) / carveSpanGoal) * 100)),
      truncated: carveRes.truncatedByCap,
      skippedCount: Math.max(0, carveRes.endByteBound - carveRes.nextByteOffset),
      capLimit: carveMaxBytesForRun > 0 ? carveMaxBytesForRun : undefined,
      detailNote: carveRes.truncatedByCap
        ? `비할당 카빙 범위 상한(${formatByteSize(carveSpanCovered)} / ${formatByteSize(carveSpanGoal)}) 도달 · 잔여 ${formatByteSize(Math.max(0, carveRes.endByteBound - carveRes.nextByteOffset))}`
        : undefined
    });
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
        entryStatus: 'carved',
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

  // Post-scan Correlation: $Recycle.Bin ($I/$R) restoration, genuine original-filename resolver (journals + headers),
  // deduplication (merged with prior artifacts on escalated/continued scans), and 4-axis A-F Recoverability Grading
  const recycleCorrelated = await correlateWindowsRecycleBinArtifacts(recovered, recycleBinIMap, options.onLog);
  const nameEnriched = await enrichRecoveredArtifactOriginalNames(recycleCorrelated, {
    knownHints: knownNameHints,
    onLog: options.onLog,
    signal: options.signal,
    readHeaderBytes: async artifact => {
      if (artifact.offsetBytes > 0 && artifact.sizeBytes > 0) {
        try {
          const head = await readMediaByteRange(target, artifact.offsetBytes, Math.min(65536, artifact.sizeBytes));
          if (head && head.length >= 8) return head;
        } catch {
          // fallback below
        }
      }
      if (artifact.sizeBytes <= 8 * 1024 * 1024) {
        return artifact.extractPayload();
      }
      return null;
    },
    readTailBytes: async artifact => {
      if (artifact.offsetBytes > 0 && artifact.sizeBytes > 65536) {
        try {
          const tailLen = Math.min(131072, artifact.sizeBytes);
          const tailOff = artifact.offsetBytes + (artifact.sizeBytes - tailLen);
          const tail = await readMediaByteRange(target, tailOff, tailLen);
          if (tail && tail.length >= 16) return tail;
        } catch {
          // ignore tail read error
        }
      }
      return null;
    }
  });
  const combinedForDedup = priorArtifacts.length > 0 ? [...priorArtifacts, ...nameEnriched] : nameEnriched;
  const finalRecovered = deduplicateRecoveredArtifacts(combinedForDedup, options.onLog);
  const coverageReport = buildCoverageReport();

  const hasContinuationNeed =
    coverageReport.isTruncated ||
    partitionCursors.length > 0 ||
    (continuationCarveNextByte !== undefined &&
      continuationCarveEndByte !== undefined &&
      continuationCarveNextByte < continuationCarveEndByte);

  const continuationState: ScanContinuationState | undefined = hasContinuationNeed
    ? {
        partitionCursors,
        discoveredOffsets: Array.from(discoveredOffsets),
        carveNextByteOffset: continuationCarveNextByte,
        carveEndByteBound: continuationCarveEndByte,
        detectedFilesystem: detectedFs,
        priorTotalEntriesScanned: totalEntriesScanned,
        priorArtifactsCount: finalRecovered.length
      }
    : undefined;

  options.onProgress?.({
    percent: 100,
    statusText: `삭제 파일 분석 완료 (${totalEntriesScanned.toLocaleString()}개 엔트리 검사 · ${finalRecovered.length}건 추출 준비)`,
    processedUnits: totalEntriesScanned,
    totalUnits: totalEntriesScanned,
    foundCount: finalRecovered.length,
    coverageReport,
    partialFiles: finalRecovered
  });

  return {
    files: finalRecovered,
    totalEntriesScanned,
    detectedFilesystem: detectedFs,
    encryptedVolumes: detectedEncryptedList.length > 0 ? detectedEncryptedList : undefined,
    coverageReport,
    continuationState
  };
}
