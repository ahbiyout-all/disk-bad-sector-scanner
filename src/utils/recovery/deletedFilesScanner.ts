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
  DetectedPartitionSummary,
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
  buildDetectedPartitionSummaries,
  createArtifactHeaderTailReaders,
  createPartitionProgressMapper,
  findBadSectorOverlap,
  formatCollisionLabel,
  formatMultiFilesystemSummary,
  formatPartitionLabel,
  looksLikeExfatDirCluster,
  looksLikeFat32DirCluster,
  mapNativeCollisionCode,
  mapNativeFsKindToLabel,
  mapNativeJournalSource,
  mergeNumericSpans,
  pointInMergedSpans,
  resolveCandidatePartitions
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
import { scanHfsPlusPartitionDeletedFiles } from "./deletedFiles/hfsPlusScanner";
import { scanXfsPartitionDeletedFiles } from "./deletedFiles/xfsScanner";
import { scanApfsPartitionDeletedFiles } from "./deletedFiles/apfsScanner";
import { scanBtrfsPartitionDeletedFiles } from "./deletedFiles/btrfsScanner";
import type { CandidatePartitionSpan, FilesystemPartitionScanContext } from "./deletedFiles/scannerTypes";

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
  detectedPartitions?: DetectedPartitionSummary[];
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
  const detectedFsList: string[] = [];
  const encryptedVolumeMap = new Map<number, EncryptedVolumeNotice>();
  const recordDeletedEncrypted = (v: EncryptedVolumeNotice) => {
    if (!encryptedVolumeMap.has(v.startLba)) {
      encryptedVolumeMap.set(v.startLba, v);
    }
  };
  let encryptedPartitionHits = 0;
  let totalEntriesScanned = continuationFrom?.priorTotalEntriesScanned ?? 0;
  let detectedFs = continuationFrom?.detectedFilesystem || 'Raw / Signature Scan';
  let highestEmittedPct = 0;
  const emitMonotonicProgress = (info: RecoveryProgressInfo) => {
    const safePct = Math.min(100, Math.max(highestEmittedPct, info.percent));
    highestEmittedPct = safePct;
    options.onProgress?.({ ...info, percent: safePct });
  };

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
          const nativePartMetaByLba = new Map<number, DetectedPartitionSummary>();
          const nativeFsLabels: string[] = [];
          const nativeGroupedByPart = new Map<number, RecoveredFileArtifact[]>();
          for (const na of nativeRes.artifacts) {
            const ext = na.extension || (na.fileName.includes('.') ? na.fileName.split('.').pop()!.toLowerCase() : 'bin');
            const category = classifyExtensionCategory(ext);
            if (!matchesCategoryFilter(category, filter)) continue;

            const partStartLba = na.partitionStartLba ?? 0;
            let partMeta = nativePartMetaByLba.get(partStartLba);
            if (!partMeta) {
              const partFs = mapNativeFsKindToLabel(na.fsKind);
              if (!nativeFsLabels.includes(partFs) && partFs !== 'Unknown') nativeFsLabels.push(partFs);
              const nextIdx = nativePartMetaByLba.size + 1;
              partMeta = {
                index: nextIdx,
                startLba: partStartLba,
                endLba: partStartLba,
                filesystem: partFs,
                label: formatPartitionLabel(nextIdx, partFs),
                scheme: 'DIRECT'
              };
              nativePartMetaByLba.set(partStartLba, partMeta);
            }

            const clusBytes = Math.max(1, na.sectorsPerCluster || 8) * Math.max(512, na.bytesPerSector || sectorSize);
            const ranges: Array<{ startLba: number; endLba: number }> =
              na.runs && na.runs.length > 0
                ? na.runs.map(r => {
                    const startByte = partStartLba * sectorSize + r.lcnStart * clusBytes;
                    const sLba = Math.floor(startByte / sectorSize);
                    return { startLba: sLba, endLba: Math.max(sLba, Math.ceil((startByte + Math.max(1, r.clusterCount) * clusBytes) / sectorSize) - 1) };
                  })
                : [{ startLba: na.startLba, endLba: na.startLba + Math.max(0, Math.ceil(na.sizeBytes / sectorSize) - 1) }];

            for (const rng of ranges) {
              if (rng.endLba > partMeta.endLba) partMeta.endLba = rng.endLba;
            }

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
              na.deletedTimestampUnix && na.deletedTimestampUnix > 0 && na.deletedTimestampUnix <= 4102444800 && Number.isFinite(new Date(na.deletedTimestampUnix * 1000).getTime())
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
            const builtArtifact: RecoveredFileArtifact = {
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
              partitionIndex: partMeta.index,
              partitionLabel: partMeta.label,
              partitionStartLba: partMeta.startLba,
              partitionScheme: partMeta.scheme,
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
                          byteOffset: (nativeArtifactCopy.partitionStartLba ?? 0) * sectorSize + r.lcnStart * clusBytes,
                          byteLength: r.clusterCount * clusBytes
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
              };
            recovered.push(builtArtifact);
            const grp = nativeGroupedByPart.get(partStartLba) || [];
            grp.push(builtArtifact);
            nativeGroupedByPart.set(partStartLba, grp);
          }

          const enrichedNativeAll: RecoveredFileArtifact[] = [];
          const nativeReaders = createArtifactHeaderTailReaders(target, true);
          for (const [, partArtifacts] of nativeGroupedByPart.entries()) {
            const correlatedPart = await correlateWindowsRecycleBinArtifacts(
              partArtifacts,
              new Map<string, RecycleBinIMetadata>(),
              options.onLog
            );
            const enrichedPart = await enrichRecoveredArtifactOriginalNames(correlatedPart, {
              knownHints: [],
              onLog: options.onLog,
              signal: options.signal,
              ...nativeReaders
            });
            enrichedNativeAll.push(...enrichedPart);
          }
          const finalNative = deduplicateRecoveredArtifacts(enrichedNativeAll, options.onLog);
          const nativePartitions = Array.from(nativePartMetaByLba.values()).map(pm => ({
            ...pm,
            fileCount: finalNative.filter(f => f.partitionStartLba === pm.startLba).length
          }));
          const fsLabel = formatMultiFilesystemSummary(
            nativeFsLabels,
            nativePartitions.length,
            'Native Multi-FS'
          );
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
            detectedPartitions: nativePartitions.length > 0 ? nativePartitions : undefined,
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
      emitMonotonicProgress({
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

  const candidatePartitions: CandidatePartitionSpan[] = resolveCandidatePartitions({
    partitions: ptRes?.partitions,
    totalSectors,
    hasLbaScope,
    lbaBoundStart,
    lbaBoundEnd
  });

  const isMultiPartitionScan = candidatePartitions.length > 1;
  const detectedPartitionsMeta: DetectedPartitionSummary[] =
    buildDetectedPartitionSummaries(candidatePartitions);

  if (isMultiPartitionScan) {
    const overlapCount = candidatePartitions.filter(p => p.hasOverlapConflict).length;
    options.onLog?.(
      `[Multi-Partition] Detected ${candidatePartitions.length} partitions — isolating $Recycle.Bin, filename hints, and progress per partition${
        overlapCount > 0 ? ` (${overlapCount} overlapping candidate(s) retained for recovery)` : ''
      }.`
    );
  }

  const nameEnrichReaders = createArtifactHeaderTailReaders(target, false);

  for (let pIdx = 0; pIdx < candidatePartitions.length; pIdx++) {
    if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
    if (options.signal?.aborted) break;
    const part = candidatePartitions[pIdx];
    const partMeta = detectedPartitionsMeta[pIdx];
    const partIndex1 = pIdx + 1;
    const partScheme = part.scheme || 'DIRECT';
    if ((part.startLba + 1) * sectorSize > totalBytes) continue;

    // Monotonic progress slice within [18..85] across partitions
    const sliceStart = 18 + Math.round((pIdx / candidatePartitions.length) * 67);
    const sliceEnd = 18 + Math.round(((pIdx + 1) / candidatePartitions.length) * 67);
    const partPrefix = isMultiPartitionScan
      ? `[파티션 ${partIndex1}/${candidatePartitions.length} · ${partMeta.label}] `
      : '';

    const partRecovered: RecoveredFileArtifact[] = [];
    const partRecycleBinIMap = new Map<string, RecycleBinIMetadata>();
    const partKnownNameHints: KnownFilenameHint[] = [];
    const tagArtifactWithPartition = (a: RecoveredFileArtifact): RecoveredFileArtifact => ({
      ...a,
      partitionIndex: partIndex1,
      partitionLabel: partMeta.label,
      partitionStartLba: part.startLba,
      partitionScheme: partScheme
    });

    const mapPartProgress = createPartitionProgressMapper({
      isMultiPartition: isMultiPartitionScan,
      partPrefix,
      sliceStart,
      sliceEnd,
      getFoundCount: () => priorArtifacts.length + recovered.length + partRecovered.length
    });

    const partOptions: ScanDeletedFilesRealOptions = {
      ...options,
      onProgress: options.onProgress
        ? info => {
            emitMonotonicProgress(mapPartProgress(info));
          }
        : undefined
    };

    let partLastEmitTs = 0;
    let partLastEmitCount = 0;
    const partEmitProgressWithLiveFiles = (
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
        (partRecovered.length > partLastEmitCount &&
          (now - partLastEmitTs >= 200 || partRecovered.length - partLastEmitCount >= 20));
      if (shouldEmit) {
        partLastEmitTs = now;
        partLastEmitCount = partRecovered.length;
      }
      const snapshotList = shouldEmit
        ? [
            ...priorArtifacts,
            ...recovered,
            ...partRecovered.map(tagArtifactWithPartition)
          ]
        : undefined;
      emitMonotonicProgress(
        mapPartProgress({
          ...extra,
          percent,
          statusText,
          processedUnits,
          totalUnits,
          foundCount: priorArtifacts.length + recovered.length + partRecovered.length,
          coverageReport: buildCoverageReport(),
          partialFiles: snapshotList
        })
      );
    };

    const recordPartFs = (fs: string) => {
      const clean = (fs || '').trim();
      if (!clean) return;
      if (!detectedFsList.includes(clean)) detectedFsList.push(clean);
      partMeta.filesystem = clean;
      partMeta.label = formatPartitionLabel(partIndex1, clean, part.volumeLabel);
    };

    const vbr = await readMediaByteRange(target, part.startLba * sectorSize, sectorSize);
    const vbrInfo: VbrBootInfo | null = detectVbrBootInfo(Array.from(vbr));

    const baseCtx: FilesystemPartitionScanContext = {
      target,
      part: { ...part, index: partIndex1, label: partMeta.label },
      sectorSize,
      totalBytes,
      depth,
      depthProfile,
      includeJournal,
      includeCarve,
      filter,
      options: partOptions,
      continuationFrom,
      priorArtifacts,
      recovered: partRecovered,
      recycleBinIMap: partRecycleBinIMap,
      knownNameHints: partKnownNameHints,
      discoveredOffsets,
      activeByteSpansRaw,
      partitionCursors,
      maxMftRecordsCap,
      maxDirQueueCap,
      activeFilesPerFsCap,
      getTotalEntriesScanned: () => totalEntriesScanned,
      addEntriesScanned: (delta: number) => { totalEntriesScanned += delta; },
      setDetectedFs: recordPartFs,
      upsertStageCoverage,
      buildCoverageReport,
      emitProgressWithLiveFiles: partEmitProgressWithLiveFiles
    };

    // Check Multi-OS Superblocks (ext4, XFS, HFS+/HFSX, APFS, Btrfs) when no DOS/Windows VBR was matched
    if (!vbrInfo) {
      if (isTauriDesktopRuntime()) {
        try {
          const sampleLen = Math.min(262144, Math.max(0, totalBytes - part.startLba * sectorSize));
          const { invokeV5InspectMultiOsFs } = await import('../nativeEngine/v5ParityBridges');
          const nativeMulti = sampleLen >= 4096 ? await invokeV5InspectMultiOsFs(await readMediaByteRange(target, part.startLba * sectorSize, sampleLen)) : null;
          if (nativeMulti?.superblock) options.onLog?.(`[Rust v5.1 Multi-OS · LBA #${part.startLba.toLocaleString()}] ${nativeMulti.superblock.kind.toUpperCase()} superblock (${nativeMulti.superblock.detail}) · markers=${nativeMulti.hitCount}`);
        } catch { /* fall through to TS multi-OS scanners */ }
      }
      await scanExt4PartitionDeletedFiles(baseCtx);
      await scanXfsPartitionDeletedFiles(baseCtx);
      await scanHfsPlusPartitionDeletedFiles(baseCtx);
      await scanApfsPartitionDeletedFiles(baseCtx);
      await scanBtrfsPartitionDeletedFiles(baseCtx);
    } else if (vbrInfo.encryptedKind === 'BitLocker' || vbrInfo.encryptedKind === 'LUKS') {
      const encWarn =
        vbrInfo.encryptedNote ||
        `${vbrInfo.encryptedKind} 암호화 볼륨이 감지되었습니다. 복호화 잠금 해제 후 스캔하세요.`;
      recordPartFs(vbrInfo.encryptedKind);
      partMeta.encryptedKind = vbrInfo.encryptedKind;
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
      emitMonotonicProgress(
        mapPartProgress({
          percent: 55,
          statusText: `${vbrInfo.encryptedKind} 암호화 볼륨 감지 — 잠금 해제(복구 키) 후 스캔 필요`,
          foundCount: priorArtifacts.length + recovered.length
        })
      );
      continue;
    } else {
      recordPartFs(vbrInfo.filesystem);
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

    // Strictly isolate $Recycle.Bin correlation and journal filename hints inside this partition
    if (partRecovered.length > 0) {
      const taggedPartArtifacts = partRecovered.map(tagArtifactWithPartition);
      const partCorrelated = await correlateWindowsRecycleBinArtifacts(
        taggedPartArtifacts,
        partRecycleBinIMap,
        options.onLog
      );
      const partEnriched = await enrichRecoveredArtifactOriginalNames(partCorrelated, {
        knownHints: partKnownNameHints,
        onLog: options.onLog,
        signal: options.signal,
        ...nameEnrichReaders
      });
      for (const art of partEnriched) {
        recovered.push(tagArtifactWithPartition(art));
      }
    }
  }

  detectedFs = formatMultiFilesystemSummary(detectedFsList, candidatePartitions.length, detectedFs);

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
          emitMonotonicProgress({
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
          emitMonotonicProgress({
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
    const carvedPending: RecoveredFileArtifact[] = [];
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
      carvedPending.push({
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
    if (carvedPending.length > 0) {
      const carvedEnriched = await enrichRecoveredArtifactOriginalNames(carvedPending, {
        knownHints: [],
        onLog: options.onLog,
        signal: options.signal,
        ...nameEnrichReaders
      });
      recovered.push(...carvedEnriched);
    }
    if (carvedAdded > 0) {
      options.onLog?.(`[Unallocated Carver] Merged ${carvedAdded} unique carved artifact(s) into \\__Unallocated_Carved.`);
    }
  }

  // Post-scan deduplication (per-partition $Recycle.Bin & original-filename enrichment already completed above)
  const combinedForDedup = priorArtifacts.length > 0 ? [...priorArtifacts, ...recovered] : recovered;
  const finalRecovered = deduplicateRecoveredArtifacts(combinedForDedup, options.onLog);
  const finalizedPartitions = detectedPartitionsMeta.map(pm => ({
    ...pm,
    fileCount: finalRecovered.filter(f => f.partitionStartLba === pm.startLba).length
  }));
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

  emitMonotonicProgress({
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
    detectedPartitions: finalizedPartitions.length > 0 ? finalizedPartitions : undefined,
    encryptedVolumes: detectedEncryptedList.length > 0 ? detectedEncryptedList : undefined,
    coverageReport,
    continuationState
  };
}
