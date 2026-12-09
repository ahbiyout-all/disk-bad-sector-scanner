/**
 * @file deletedFilesScanner.ts
 * @brief Filesystem deleted-file recovery engine (NTFS $MFT/$I30/$UsnJrnl/$Recycle.Bin,
 *        FAT32 0xE5 + LFN, exFAT, ext4 + JBD2) with cluster collision mapping and deduplication.
 * @license Apache-2.0
 */

import type { VbrBootInfo } from "../../types";
import { isBrowserMountedDrive } from "../browserImageMount";
import { isTauriDesktopRuntime } from "../nativeDriveEngine";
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
  detectContainerExtensionFromMagic,
  enrichRecoveredArtifactOriginalNames,
  extractEmbeddedOriginalFilenameFromBytes,
  extractRecycleBinKey,
  isBetterFilename,
  isDosShortAlias,
  KnownFilenameHint,
  parseRecycleBinIMetadata,
  RecycleBinIMetadata,
  ScanPauseController
} from "../recoveryEnhancements";
import {
  ArtifactCollisionState,
  ArtifactEntryStatus,
  ArtifactValidationState,
  beginMediaIoMeter,
  classifyExtensionCategory,
  createScopedProgressReporter,
  decodeUtf16LeSegment,
  EncryptedVolumeNotice,
  endMediaIoMeter,
  findSequence,
  formatByteSize,
  getMediaSectorSize,
  getMediaTotalBytes,
  mapNativeValidationState,
  matchesCategoryFilter,
  RawMediaTarget,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Le,
  readU32Be,
  readU32Le,
  readU64Le,
  RecoveredFileArtifact,
  RecoveryProgressCallback,
  ScanDepthMode,
  streamByteSpansFaultTolerant,
  validateRecoveredContainerBytes,
  yieldToUi
} from "./recoveryMediaIo";
import {
  applyNtfsIndxUsaFixup,
  DetailedNtfsMftRecord,
  filetimeToIso,
  NtfsI30IndexEntry,
  parseDetailedNtfsRecord,
  parseNtfsI30IndexNode
} from "./ntfsMftBinary";
import { scanLostPartitionsReal } from "./partitionScanner";
import { scanSignatureCarvingReal } from "./signatureCarver";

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

export type ScanDeletedFilesRealOptions = {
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
};

export async function scanDeletedFilesReal(
  target: RawMediaTarget,
  options: ScanDeletedFilesRealOptions = {}
): Promise<{
  files: RecoveredFileArtifact[];
  totalEntriesScanned: number;
  detectedFilesystem: string;
  encryptedVolumes?: EncryptedVolumeNotice[];
}> {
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
): Promise<{
  files: RecoveredFileArtifact[];
  totalEntriesScanned: number;
  detectedFilesystem: string;
  encryptedVolumes?: EncryptedVolumeNotice[];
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
  const knownNameHints: KnownFilenameHint[] = [];
  const encryptedVolumeMap = new Map<number, EncryptedVolumeNotice>();
  const recordDeletedEncrypted = (v: EncryptedVolumeNotice) => {
    if (!encryptedVolumeMap.has(v.startLba)) {
      encryptedVolumeMap.set(v.startLba, v);
    }
  };
  let encryptedPartitionHits = 0;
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
          const nativeSpeedMbSec = Number(
            ((estNativeBytes / 1_000_000) / (nativeScanElapsedMs / 1000)).toFixed(1)
          );
          options.onLog?.(
            `[DeepRecover DLL] Completed native scan: ${nativeRes.scannedUnits.toLocaleString()} entries, ${finalNative.length} artifact(s) ready (${nativeSpeedMbSec.toFixed(1)} MB/s).`
          );
          options.onProgress?.({
            percent: 100,
            statusText: `네이티브 C++ DLL 삭제 파일 분석 완료 (${nativeRes.scannedUnits.toLocaleString()}개 엔트리 · ${finalNative.length}건 식별)`,
            processedUnits: nativeRes.scannedUnits,
            totalUnits: nativeRes.scannedUnits,
            foundCount: finalNative.length,
            scannedBytes: estNativeBytes,
            scanSpeedMbSec: nativeSpeedMbSec,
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
  const activeFilesPerFsCap = depth === 'standard' ? 1200 : depth === 'deep' ? 2500 : 6000;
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
          const ext4ActiveInodes = new Map<number, Ext4DeletedInodeRec>();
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

          const ext4InodeTableMap: Array<{ grp: number; startBlk: number; blkCount: number }> = [];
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
            ext4InodeTableMap.push({
              grp,
              startBlk: inodeTableBlk,
              blkCount: Math.max(1, Math.ceil((inodesInGrp * inodeSize) / blockSize))
            });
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
                for (const dr of dRuns.slice(0, 16)) {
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
                const fileSize = sizeHi * 4294967296 + sizeLo;
                const activeRuns = await extractExt4InodeRuns(inBuf, off);
                for (const ar of activeRuns) {
                  const bOff = part.startLba * sectorSize + ar.lcnStart * blockSize;
                  activeByteSpansRaw.push({ start: bOff, end: bOff + ar.clusterCount * blockSize });
                }
                if (ino >= 11 && fileSize > 0 && fileSize <= 256 * 1024 * 1024 && activeRuns.length > 0 && ext4ActiveInodes.size < activeFilesPerFsCap) {
                  ext4ActiveInodes.set(ino, {
                    inodeNum: ino,
                    sizeBytes: fileSize,
                    deletedUnix: 0,
                    runs: activeRuns,
                    inJournal: false
                  });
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
            const jBudget = Math.min(4 * 1024 * 1024, journalRuns.reduce((a, r) => a + r.clusterCount * blockSize, 0));
            const jAllBlocks: Uint8Array[] = [];
            for (const jr of journalRuns) {
              if (jScanned >= jBudget) break;
              const take = Math.min(jr.clusterCount * blockSize, jBudget - jScanned);
              const jBuf = await readMediaByteRange(target, part.startLba * sectorSize + jr.lcnStart * blockSize, take);
              jScanned += jBuf.length;
              for (let jOff = 0; jOff + blockSize <= jBuf.length; jOff += blockSize) {
                jAllBlocks.push(jBuf.subarray(jOff, jOff + blockSize));
              }
            }

            // Map JBD2 journal blocks to their real filesystem block numbers via JBD2 Descriptor blocks (btype === 1)
            const journalTargetBlkByIdx = new Map<number, number>();
            const is64BitJbd2 = (incompat & 0x80) !== 0;
            for (let jbIdx = 0; jbIdx < jAllBlocks.length; jbIdx++) {
              const blk = jAllBlocks[jbIdx];
              if (readU32Be(blk, 0) === 0xc03b3998) {
                const btype = readU32Be(blk, 4);
                if (btype === 1) {
                  let tPos = 12;
                  let loggedIdx = jbIdx + 1;
                  const tagSz = is64BitJbd2 ? 12 : 8;
                  while (tPos + tagSz <= blockSize && loggedIdx < jAllBlocks.length) {
                    const fsBlkLo = readU32Be(blk, tPos);
                    const fsBlkHi = is64BitJbd2 ? readU32Be(blk, tPos + 8) : 0;
                    const fsBlk = fsBlkHi * 4294967296 + fsBlkLo;
                    const flags = readU32Be(blk, tPos + 4) & 0xffff;
                    if (fsBlk > 0 && fsBlk < blocksCount) {
                      journalTargetBlkByIdx.set(loggedIdx, fsBlk);
                    }
                    loggedIdx++;
                    tPos += (flags & 0x02) !== 0 ? tagSz : tagSz + 16; // JBD2_FLAG_SAME_UUID (0x02) skips 16-byte UUID
                    if ((flags & 0x08) !== 0) break; // JBD2_FLAG_LAST_TAG
                  }
                }
              }
            }

            const resolveInoFromFsBlock = (fsBlk: number, slotOff: number): number | null => {
              for (const tbl of ext4InodeTableMap) {
                if (fsBlk >= tbl.startBlk && fsBlk < tbl.startBlk + tbl.blkCount) {
                  const blkDelta = fsBlk - tbl.startBlk;
                  const byteInTbl = blkDelta * blockSize + slotOff;
                  return tbl.grp * inodesPerGroup + Math.floor(byteInTbl / inodeSize) + 1;
                }
              }
              return null;
            };

            // Pass 1: extract ext4_dir_entry_2 blocks stored inside JBD2 to enrich ext4DirNames
            for (let jbIdx = 0; jbIdx < jAllBlocks.length; jbIdx++) {
              const blk = jAllBlocks[jbIdx];
              if (readU32Be(blk, 0) === 0xc03b3998) continue;
              // Check if block begins with "." and ".." ext4 directory header
              if (blk.length >= 24 && blk[6] === 1 && blk[7] === 2 && blk[8] === 0x2e) {
                const selfDirIno = readU32Le(blk, 0);
                if (selfDirIno >= 2 && selfDirIno <= inodesCount) {
                  scanExt4DirectoryBlock(blk, selfDirIno);
                }
              } else if (blk.length >= 16) {
                scanExt4DirectoryBlock(blk, 2);
              }
            }

            // Pass 2: correlate/recover deleted inodes inside JBD2 logged inode-table blocks
            for (let jbIdx = 0; jbIdx < jAllBlocks.length; jbIdx++) {
              const blk = jAllBlocks[jbIdx];
              if (readU32Be(blk, 0) === 0xc03b3998) continue;
              const mappedFsBlk = journalTargetBlkByIdx.get(jbIdx);
              for (let slot = 0; slot + inodeSize <= blockSize; slot += inodeSize) {
                const sMode = readU16Le(blk, slot);
                const sDtime = readU32Le(blk, slot + 0x14);
                const sSz = readU32Le(blk, slot + 0x04);
                if ((sMode & 0xf000) === 0x8000 && sSz > 0 && readU16Le(blk, slot + 0x28) === 0xf30a) {
                  const runs = await extractExt4InodeRuns(blk, slot);
                  if (runs.length > 0) {
                    for (const [, existing] of ext4DeletedInodes) {
                      if (existing.runs[0]?.lcnStart === runs[0].lcnStart) {
                        existing.inJournal = true;
                      }
                    }
                  }
                  if (sDtime > 0 && runs.length > 0) {
                    const realIno = mappedFsBlk !== undefined ? resolveInoFromFsBlock(mappedFsBlk, slot) : null;
                    const resolvedIno = realIno ?? 900000 + jbIdx * Math.floor(blockSize / inodeSize) + Math.floor(slot / inodeSize);
                    if (![...ext4DeletedInodes.values()].some(v => v.runs[0]?.lcnStart === runs[0].lcnStart)) {
                      ext4DeletedInodes.set(resolvedIno, {
                        inodeNum: resolvedIno,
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

          for (const rec of ext4DeletedInodes.values()) {
            if (options.signal?.aborted) break;
            const meta = ext4DirNames.get(rec.inodeNum);
            const firstOffset = part.startLba * sectorSize + rec.runs[0].lcnStart * blockSize;
            const probeLen = Math.min(8192, rec.sizeBytes);
            const probeFt = await readFaultTolerantRange(target, firstOffset, probeLen, options.badSectorRanges);
            const magicExt = !meta?.name ? detectContainerExtensionFromMagic(probeFt.bytes) : null;
            const effName = meta?.name || `inode_${rec.inodeNum}.${magicExt || 'bin'}`;
            const ext = effName.includes('.') ? effName.split('.').pop()!.toLowerCase() : (magicExt || '');
            const category = classifyExtensionCategory(ext);
            if (!matchesCategoryFilter(category, filter)) continue;
            if (meta?.name) {
              knownNameHints.push({
                name: meta.name,
                inodeNum: rec.inodeNum,
                offsetBytes: firstOffset,
                sizeBytes: rec.sizeBytes,
                deletedTimestampIso: rec.deletedUnix > 0 ? new Date(rec.deletedUnix * 1000).toISOString() : undefined,
                sourceLabel: rec.inJournal ? 'ext4 JBD2 저널' : 'ext4 디렉토리 엔트리'
              });
            }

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
              entryStatus: 'deleted',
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

          for (const rec of ext4ActiveInodes.values()) {
            if (options.signal?.aborted) break;
            const meta = ext4DirNames.get(rec.inodeNum);
            if (!meta || meta.isSlack) continue;
            const effName = meta.name;
            const ext = effName.includes('.') ? effName.split('.').pop()!.toLowerCase() : '';
            const category = classifyExtensionCategory(ext);
            if (!matchesCategoryFilter(category, filter)) continue;

            const spb = Math.max(1, Math.floor(blockSize / sectorSize));
            const clusterRanges = rec.runs.map(r => {
              const sLba = part.startLba + r.lcnStart * spb;
              return { startLba: sLba, endLba: sLba + r.clusterCount * spb - 1 };
            });
            const firstOffset = part.startLba * sectorSize + rec.runs[0].lcnStart * blockSize;
            const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
            const cState: ArtifactCollisionState = badOverlap.overlaps ? 'bad_sector_overlap' : 'intact';
            const safeSize = Math.min(rec.sizeBytes, 64 * 1024 * 1024);

            const pathParts: string[] = [effName];
            let curParent: number | undefined = meta.parent;
            let hops = 0;
            while (curParent && curParent > 2 && hops < 12) {
              const pm = ext4DirNames.get(curParent);
              if (!pm) break;
              pathParts.unshift(pm.name);
              curParent = pm.parent;
              hops++;
            }

            recovered.push({
              id: `ext4-act-${part.startLba}-${rec.inodeNum}`,
              name: effName,
              extension: ext,
              category,
              sizeBytes: rec.sizeBytes,
              sizeFormatted: formatByteSize(rec.sizeBytes),
              path: `\\${pathParts.join('\\')}`,
              offsetBytes: firstOffset,
              startLba: Math.floor(firstOffset / sectorSize),
              confidencePct: badOverlap.overlaps ? 72 : 100,
              status: badOverlap.overlaps ? formatCollisionLabel('bad_sector_overlap', 0) : 'Existing (Active in Folder)',
              sourceMethod: `ext4 Active Inode #${rec.inodeNum}`,
              entryStatus: 'existing',
              validationState: badOverlap.overlaps ? 'zero_padded' : 'unverified',
              validationNote: badOverlap.overlaps
                ? `배드섹터 중첩 · LBA #${badOverlap.lba?.toLocaleString()}`
                : '현재 폴더에 존재하는 정상 파일 (ext4 Active Inode)',
              zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
              collisionState: cState,
              conflictPct: 0,
              conflictingOwnerHint: badOverlap.overlaps
                ? `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()}`
                : 'Live file currently present in folder (ext4 Active)',
              journalSource: 'ext4 (Active)',
              isOrphanPath: false,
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
      const activeCandidates: DetailedNtfsMftRecord[] = [];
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
              const prevCache = nameCache.get(rec.recordNumber);
              if (!prevCache || isBetterFilename(rec.fileName, prevCache.name)) {
                nameCache.set(rec.recordNumber, {
                  name: rec.fileName,
                  parent: rec.parentRecordNumber,
                  inUse: rec.inUse
                });
              }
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
                if (ie.parentRef === 5 && rec.recordNumber !== 5) {
                  ie.parentRef = rec.recordNumber;
                }
                const prevI30 = i30Hits.get(ie.mftRef);
                if (!prevI30 || isBetterFilename(ie.fileName, prevI30.fileName)) {
                  i30Hits.set(ie.mftRef, ie);
                }
                const prevCache = nameCache.get(ie.mftRef);
                if (!prevCache || isBetterFilename(ie.fileName, prevCache.name)) {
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
              if (rec.fileSizeBytes > 0 && rec.fileName) {
                const rbKind = extractRecycleBinKey(rec.fileName).kind;
                if (rbKind === 'R') {
                  deletedCandidates.push(rec);
                } else if (!rec.fileName.startsWith('$') && activeCandidates.length < activeFilesPerFsCap) {
                  activeCandidates.push(rec);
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
              if (ie.parentRef === 5 && task.dirRec !== 5) {
                ie.parentRef = task.dirRec;
              }
              const prevI30 = i30Hits.get(ie.mftRef);
              if (!prevI30 || isBetterFilename(ie.fileName, prevI30.fileName)) {
                i30Hits.set(ie.mftRef, ie);
              }
              const prevCache = nameCache.get(ie.mftRef);
              if (!prevCache || isBetterFilename(ie.fileName, prevCache.name)) {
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
                    if (!prev || isBetterFilename(fn, prev.name) || (isDelReason && (prev.reason & 0x00009000) === 0)) {
                      usnHits.set(mftRec, { name: fn, parent: pRec, tsIso, reason });
                    }
                    const cached = nameCache.get(mftRec);
                    if (!cached || isBetterFilename(fn, cached.name)) {
                      nameCache.set(mftRec, { name: fn, parent: pRec, inUse: !isDelReason });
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
        let effName = rec.fileName || i30Hit?.fileName || usnHit?.name || `MFT_${rec.recordNumber}.bin`;
        let effParent = rec.fileName
          ? rec.parentRecordNumber
          : i30Hit?.parentRef ?? usnHit?.parent ?? rec.parentRecordNumber;
        let ntfsOrigSource: string | undefined;
        let ntfsOrigFallback: string | undefined;

        // Upgrade DOS 8.3 ~1 short alias or missing MFT filename via $I30 / $UsnJrnl Win32 long filename
        if (!rec.fileName || rec.namespace === 2 || isDosShortAlias(rec.fileName)) {
          const better =
            i30Hit?.fileName && isBetterFilename(i30Hit.fileName, effName)
              ? { name: i30Hit.fileName, parent: i30Hit.parentRef, src: 'NTFS $I30 긴 파일명' }
              : usnHit?.name && isBetterFilename(usnHit.name, effName)
              ? { name: usnHit.name, parent: usnHit.parent, src: 'NTFS $UsnJrnl 저널 원본명' }
              : null;
          if (better) {
            ntfsOrigFallback = effName;
            ntfsOrigSource = better.src;
            effName = better.name;
            if (better.parent > 0) effParent = better.parent;
          }
        }

        const ext = effName.includes('.') ? effName.split('.').pop()!.toLowerCase() : 'bin';
        const category = classifyExtensionCategory(ext);
        if (!matchesCategoryFilter(category, filter)) continue;

        const pathRes = resolvePath(rec.recordNumber, effParent, effName);
        const firstRun = rec.dataRuns[0];
        const firstRunOffset = firstRun ? part.startLba * sectorSize + firstRun.lcnStart * clusterBytes : 0;
        if (effName && !effName.startsWith('MFT_') && !effName.startsWith('$')) {
          knownNameHints.push({
            name: effName,
            parentPath: pathRes.isOrphan ? undefined : pathRes.path.slice(0, Math.max(0, pathRes.path.lastIndexOf('\\'))),
            mftRecordNumber: rec.recordNumber,
            offsetBytes: firstRunOffset,
            sizeBytes: rec.fileSizeBytes,
            deletedTimestampIso: usnHit?.tsIso || i30Hit?.deletedTimestampIso || rec.modifiedTimestampIso,
            sourceLabel: ntfsOrigSource || 'NTFS $MFT'
          });
        }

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
          entryStatus: 'deleted',
          validationState: validation.state,
          validationNote: validation.note,
          zeroPaddedSectors: zeroPadEst,
          collisionState,
          conflictPct,
          conflictingOwnerHint,
          deletedTimestampIso: usnHit?.tsIso || i30Hit?.deletedTimestampIso || rec.modifiedTimestampIso,
          modifiedTimestampIso: rec.modifiedTimestampIso,
          journalSource: journalParts.join('+'),
          originalNameSource: ntfsOrigSource,
          originalNameFallback: ntfsOrigFallback,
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
          entryStatus: 'deleted',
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

      // Emit active/existing folder files alongside deleted candidates so folders show live files vs recovery targets
      for (const rec of activeCandidates) {
        if (options.signal?.aborted) break;
        const effName = rec.fileName;
        if (!effName) continue;
        const ext = effName.includes('.') ? effName.split('.').pop()!.toLowerCase() : 'bin';
        const category = classifyExtensionCategory(ext);
        if (!matchesCategoryFilter(category, filter)) continue;

        const pathRes = resolvePath(rec.recordNumber, rec.parentRecordNumber, effName);
        if (pathRes.isOrphan || pathRes.path.toLowerCase().includes('\\$recycle.bin\\')) continue;

        const firstRun = rec.dataRuns[0];
        const firstRunOffset = rec.isResidentData
          ? mftStartBytes + rec.recordNumber * safeRecSize
          : firstRun
          ? part.startLba * sectorSize + firstRun.lcnStart * clusterBytes
          : 0;

        const clusterRanges: Array<{ startLba: number; endLba: number }> = rec.isResidentData
          ? [{ startLba: Math.floor(mftStartBytes / sectorSize), endLba: Math.floor(mftStartBytes / sectorSize) }]
          : rec.dataRuns.map(r => {
              const sLba = part.startLba + r.lcnStart * spc;
              return { startLba: sLba, endLba: sLba + Math.max(1, r.clusterCount * spc) - 1 };
            });

        const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
        const collisionState: ArtifactCollisionState = badOverlap.overlaps ? 'bad_sector_overlap' : 'intact';
        const safeFileSize = Math.min(rec.fileSizeBytes, 64 * 1024 * 1024);

        recovered.push({
          id: `ntfs-act-${part.startLba}-${rec.recordNumber}`,
          name: effName,
          extension: ext,
          category,
          sizeBytes: rec.fileSizeBytes,
          sizeFormatted: formatByteSize(rec.fileSizeBytes),
          path: pathRes.path,
          offsetBytes: firstRunOffset,
          startLba: Math.floor(firstRunOffset / sectorSize),
          confidencePct: badOverlap.overlaps ? 72 : 100,
          status: badOverlap.overlaps ? formatCollisionLabel('bad_sector_overlap', 0) : 'Existing (Active in Folder)',
          sourceMethod: `NTFS Active File #${rec.recordNumber}`,
          entryStatus: 'existing',
          validationState: rec.isResidentData && rec.residentPayload ? 'valid' : badOverlap.overlaps ? 'zero_padded' : 'unverified',
          validationNote: badOverlap.overlaps
            ? `배드섹터 중첩 · LBA #${badOverlap.lba?.toLocaleString()}`
            : '현재 폴더에 존재하는 정상 파일 ($MFT InUse)',
          zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
          collisionState,
          conflictPct: 0,
          conflictingOwnerHint: badOverlap.overlaps
            ? `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()}`
            : 'Live file currently present in folder ($MFT InUse)',
          modifiedTimestampIso: rec.modifiedTimestampIso,
          journalSource: 'NTFS (Active)',
          isOrphanPath: false,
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
      const pendingActiveFat: PendingFatCandidate[] = [];
      const dirQueue: Array<{ cluster: number; pathPrefix: string; fromDeletedDir: boolean }> = [
        { cluster: rootCluster, pathPrefix: '', fromDeletedDir: false }
      ];
      const visitedDirs = new Set<number>();

      const decodeFatShortSegment = (slice: Uint8Array, replaceFirstDeleted: boolean): string => {
        const bytes = slice.slice();
        if (replaceFirstDeleted && bytes.length > 0) bytes[0] = 0x5f; // '_'
        let trimmedLen = bytes.length;
        while (trimmedLen > 0 && bytes[trimmedLen - 1] === 0x20) trimmedLen--;
        if (trimmedLen === 0) return '';
        const clean = bytes.subarray(0, trimmedLen);
        const hasHighByte = clean.some(b => b >= 0x80);
        if (hasHighByte) {
          try {
            return new TextDecoder('euc-kr', { fatal: false }).decode(clean).replace(/\0/g, '').trim();
          } catch {
            // fallback below
          }
        }
        return String.fromCharCode(...Array.from(clean)).trim();
      };

      const computeFat83Checksum = (raw11: Uint8Array): number => {
        let sum = 0;
        for (let k = 0; k < 11; k++) {
          sum = (((sum & 1) !== 0 ? 0x80 : 0) + (sum >> 1) + raw11[k]) & 0xff;
        }
        return sum;
      };

      while (dirQueue.length > 0 && visitedDirs.size < maxDirQueueCap && !options.signal?.aborted) {
        if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
        const dir = dirQueue.shift()!;
        if (dir.cluster < 2 || visitedDirs.has(dir.cluster)) continue;
        visitedDirs.add(dir.cluster);

        // Follow FAT32 directory cluster chain (up to 16 clusters) so multi-cluster/fragmented folders retain full LFN+entries
        const dirClusters: number[] = [];
        const dirSeen = new Set<number>();
        let curDClus = dir.cluster;
        while (curDClus >= 2 && curDClus < 0x0ffffff8 && !dirSeen.has(curDClus) && dirClusters.length < 16) {
          dirSeen.add(curDClus);
          dirClusters.push(curDClus);
          const nxt = await readFat32Next(curDClus);
          if (nxt < 2 || nxt >= 0x0ffffff8) break;
          curDClus = nxt;
        }
        if (dirClusters.length === 0) dirClusters.push(dir.cluster);

        let dirEndReached = false;
        let lfnParts: string[] = [];
        let lfnChecksum: number | null = null;
        let entryGlobalIdx = 0;

        for (const dClus of dirClusters) {
          if (dirEndReached || options.signal?.aborted) break;
          const dirOff = (part.startLba + fatHeapStartSec + (dClus - 2) * spc) * bps;
          const dirBytes = await readMediaByteRange(target, dirOff, clusterBytes);
          const entryCount = Math.floor(dirBytes.length / 32);

          for (let idx = 0; idx < entryCount; idx++, entryGlobalIdx++) {
            if (options.signal?.aborted) break;
            totalEntriesScanned++;
            const eOff = idx * 32;
            const firstByte = dirBytes[eOff];
            if (firstByte === 0x00) {
              dirEndReached = true;
              break;
            }

            const attr = dirBytes[eOff + 11];
            if (attr === 0x0f) {
              const lfnType = dirBytes[eOff + 12];
              const lfnChk = dirBytes[eOff + 13];
              if (lfnType !== 0) {
                lfnParts = [];
                lfnChecksum = null;
                continue;
              }
              if (lfnChecksum !== null && lfnChecksum !== lfnChk) {
                lfnParts = [];
              }
              lfnChecksum = lfnChk;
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
              lfnChecksum = null;
              continue;
            }

            const clusHi = readU16Le(dirBytes, eOff + 20);
            const clusLo = readU16Le(dirBytes, eOff + 26);
            const firstCluster = ((clusHi << 16) | clusLo) >>> 0;
            const isSubDir = (attr & 0x10) !== 0;

            if (firstByte !== 0xe5) {
              const raw83Checksum = computeFat83Checksum(dirBytes.subarray(eOff, eOff + 11));
              const lfnValid = lfnParts.length > 0 && (lfnChecksum === null || lfnChecksum === raw83Checksum);
              const activeShort8 = decodeFatShortSegment(dirBytes.subarray(eOff, eOff + 8), false);
              const activeExt3 = decodeFatShortSegment(dirBytes.subarray(eOff + 8, eOff + 11), false);
              const activeShort = activeExt3 ? `${activeShort8}.${activeExt3}` : activeShort8;
              const activeFull = lfnValid ? lfnParts.join('') : activeShort;
              lfnParts = [];
              lfnChecksum = null;
              if (isSubDir && firstCluster >= 2 && activeShort8 !== '.' && activeShort8 !== '..') {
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
                if (fSize > 0 && activeFull && activeShort8 !== '.' && activeShort8 !== '..' && pendingActiveFat.length < activeFilesPerFsCap) {
                  const actExt = (activeFull.includes('.') ? activeFull.split('.').pop() : activeExt3)?.toLowerCase() || 'bin';
                  const actCat = classifyExtensionCategory(actExt);
                  if (matchesCategoryFilter(actCat, filter)) {
                    const dataOffset = (part.startLba + fatHeapStartSec + (firstCluster - 2) * spc) * bps;
                    pendingActiveFat.push({
                      id: `fat32-act-${part.startLba}-${dClus}-${entryGlobalIdx}`,
                      name: activeFull,
                      ext: actExt,
                      category: actCat,
                      fileSize: fSize,
                      path: `${dir.pathPrefix}\\${activeFull}`,
                      dataOffset,
                      firstCluster,
                      idx: entryGlobalIdx,
                      fromDeletedDir: dir.fromDeletedDir
                    });
                  }
                }
              }
              continue;
            }

            const shortName = decodeFatShortSegment(dirBytes.subarray(eOff, eOff + 8), true);
            const shortExt = decodeFatShortSegment(dirBytes.subarray(eOff + 8, eOff + 11), false);
            const hasLfnMatch = lfnParts.length > 0;
            const reconstructedName = hasLfnMatch
              ? lfnParts.join('')
              : shortExt
              ? `${shortName}.${shortExt}`
              : `${shortName}`;
            lfnParts = [];
            lfnChecksum = null;

            if (isSubDir) {
              if (firstCluster >= 2 && shortName !== '.' && shortName !== '..' && !visitedDirs.has(firstCluster)) {
                const subOff = (part.startLba + fatHeapStartSec + (firstCluster - 2) * spc) * bps;
                const subProbe = await readMediaByteRange(target, subOff, bps);
                if (looksLikeFat32DirCluster(subProbe)) {
                  dirQueue.push({
                    cluster: firstCluster,
                    pathPrefix: `${dir.pathPrefix}\\${hasLfnMatch ? reconstructedName : `__Deleted_${reconstructedName}`}`,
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
            if (hasLfnMatch) {
              knownNameHints.push({
                name: reconstructedName,
                parentPath: dir.pathPrefix || '\\',
                offsetBytes: dataOffset,
                sizeBytes: fileSize,
                sourceLabel: 'FAT32 LFN 긴 파일명'
              });
            }
            pendingFat.push({
              id: `fat32-del-${part.startLba}-${dClus}-${entryGlobalIdx}`,
              name: reconstructedName,
              ext,
              category,
              fileSize,
              path: `${dir.pathPrefix}\\${reconstructedName}`,
              dataOffset,
              firstCluster,
              idx: entryGlobalIdx,
              fromDeletedDir: dir.fromDeletedDir
            });
          }
        }

        options.onProgress?.({
          percent: Math.min(78, 22 + Math.round((visitedDirs.size / Math.max(1, maxDirQueueCap)) * 50)),
          statusText: `FAT32 디렉토리 클러스터 #${dir.cluster} 스캔 중 (${totalEntriesScanned} 엔트리, ${pendingFat.length}건 식별)`,
          processedUnits: totalEntriesScanned,
          totalUnits: Math.max(totalEntriesScanned, entryGlobalIdx),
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
          entryStatus: 'deleted',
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

      for (const pa of pendingActiveFat) {
        const neededClus = Math.min(128, Math.max(1, Math.ceil(pa.fileSize / clusterBytes)));
        const clusterRanges = [
          {
            startLba: Math.floor(pa.dataOffset / sectorSize),
            endLba: Math.floor(pa.dataOffset / sectorSize) + Math.max(1, neededClus * spc) - 1
          }
        ];
        const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
        const cState: ArtifactCollisionState = badOverlap.overlaps ? 'bad_sector_overlap' : 'intact';
        recovered.push({
          id: pa.id,
          name: pa.name,
          extension: pa.ext,
          category: pa.category,
          sizeBytes: pa.fileSize,
          sizeFormatted: formatByteSize(pa.fileSize),
          path: pa.path,
          offsetBytes: pa.dataOffset,
          startLba: Math.floor(pa.dataOffset / sectorSize),
          confidencePct: badOverlap.overlaps ? 72 : 100,
          status: badOverlap.overlaps ? formatCollisionLabel('bad_sector_overlap', 0) : 'Existing (Active in Folder)',
          sourceMethod: `FAT32 Active Entry (#${pa.idx}, Cluster #${pa.firstCluster})`,
          entryStatus: 'existing',
          validationState: badOverlap.overlaps ? 'zero_padded' : 'unverified',
          validationNote: badOverlap.overlaps
            ? `배드섹터 중첩 · LBA #${badOverlap.lba?.toLocaleString()}`
            : '현재 폴더에 존재하는 정상 파일 (FAT32 Active)',
          zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
          collisionState: cState,
          conflictPct: 0,
          conflictingOwnerHint: badOverlap.overlaps
            ? `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()}`
            : 'Live file currently present in folder (FAT32 Active)',
          journalSource: 'FAT32 (Active)',
          isOrphanPath: false,
          clusterRanges,
          extractPayload: async () => extractFat32FilePayload(pa.firstCluster, pa.fileSize),
          streamExtractPayload: async (onChunk, streamOpts) => {
            const neededClusters = Math.max(1, Math.ceil(pa.fileSize / clusterBytes));
            const chain: number[] = [];
            const seen = new Set<number>();
            let cur = pa.firstCluster;
            while (cur >= 2 && cur < 0x0ffffff8 && !seen.has(cur) && chain.length < neededClusters) {
              seen.add(cur);
              chain.push(cur);
              const next = await readFat32Next(cur);
              if (next === 0 || next < 2) {
                for (let k = 1; chain.length < neededClusters; k++) chain.push(pa.firstCluster + k);
                break;
              }
              cur = next;
            }
            if (chain.length === 0) {
              for (let k = 0; k < neededClusters; k++) chain.push(pa.firstCluster + k);
            }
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
              pa.fileSize,
              options.badSectorRanges,
              onChunk,
              streamOpts
            );
          }
        });
      }
      emitProgressWithLiveFiles(82, `FAT32 분석 완료 (복구대상 ${pendingFat.length}건 · 현존 ${pendingActiveFat.length}건)`, totalEntriesScanned, totalEntriesScanned, true);
      options.onLog?.(`[FAT32] Scanned ${totalEntriesScanned} directory entries across ${visitedDirs.size} folder(s), found ${pendingFat.length} deleted + ${pendingActiveFat.length} existing file(s).`);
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
      const pendingActiveEx: PendingExCandidate[] = [];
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
                if (pendingActiveEx.length < activeFilesPerFsCap) {
                  const ext = (nameStr.includes('.') ? nameStr.split('.').pop() : 'bin')?.toLowerCase() || 'bin';
                  const category = classifyExtensionCategory(ext);
                  if (matchesCategoryFilter(category, filter)) {
                    const dataOffset = (part.startLba + clusterHeapSec + (streamFirstCluster - 2) * spc) * bps;
                    pendingActiveEx.push({
                      id: `exfat-act-${part.startLba}-${dir.cluster}-${idx}`,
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
          entryStatus: 'deleted',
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

      for (const pa of pendingActiveEx) {
        const neededClus = Math.min(128, Math.max(1, Math.ceil(pa.streamDataLen / clusterBytes)));
        const clusterRanges = [
          {
            startLba: Math.floor(pa.dataOffset / sectorSize),
            endLba: Math.floor(pa.dataOffset / sectorSize) + Math.max(1, neededClus * spc) - 1
          }
        ];
        const badOverlap = findBadSectorOverlap(clusterRanges, options.badSectorRanges);
        const cState: ArtifactCollisionState = badOverlap.overlaps ? 'bad_sector_overlap' : 'intact';
        recovered.push({
          id: pa.id,
          name: pa.name,
          extension: pa.ext,
          category: pa.category,
          sizeBytes: pa.streamDataLen,
          sizeFormatted: formatByteSize(pa.streamDataLen),
          path: pa.path,
          offsetBytes: pa.dataOffset,
          startLba: Math.floor(pa.dataOffset / sectorSize),
          confidencePct: badOverlap.overlaps ? 72 : 100,
          status: badOverlap.overlaps ? formatCollisionLabel('bad_sector_overlap', 0) : 'Existing (Active in Folder)',
          sourceMethod: `exFAT 0x85 Active Entry (Cluster #${pa.firstCluster})`,
          entryStatus: 'existing',
          validationState: badOverlap.overlaps ? 'zero_padded' : 'unverified',
          validationNote: badOverlap.overlaps
            ? `배드섹터 중첩 · LBA #${badOverlap.lba?.toLocaleString()}`
            : '현재 폴더에 존재하는 정상 파일 (exFAT Active)',
          zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
          collisionState: cState,
          conflictPct: 0,
          conflictingOwnerHint: badOverlap.overlaps
            ? `Overlaps Bad/Critical LBA #${badOverlap.lba?.toLocaleString()}`
            : 'Live file currently present in folder (exFAT Active)',
          journalSource: 'exFAT (Active)',
          isOrphanPath: false,
          clusterRanges,
          extractPayload: async () => extractExfatFilePayload(pa.firstCluster, pa.streamDataLen, pa.noFatChain),
          streamExtractPayload: async (onChunk, streamOpts) => {
            const neededClusters = Math.max(1, Math.ceil(pa.streamDataLen / clusterBytes));
            const spans: Array<{ byteOffset: number; byteLength: number }> = [];
            if (pa.noFatChain) {
              spans.push({
                byteOffset: (part.startLba + clusterHeapSec + (pa.firstCluster - 2) * spc) * bps,
                byteLength: neededClusters * clusterBytes
              });
            } else {
              const chain: number[] = [];
              const seen = new Set<number>();
              let cur = pa.firstCluster;
              while (cur >= 2 && cur < 0xfffffff8 && !seen.has(cur) && chain.length < neededClusters) {
                seen.add(cur);
                chain.push(cur);
                const next = await readExfatNext(cur);
                if (next === 0 || next < 2) {
                  for (let k = 1; chain.length < neededClusters; k++) chain.push(pa.firstCluster + k);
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
              pa.streamDataLen,
              options.badSectorRanges,
              onChunk,
              streamOpts
            );
          }
        });
      }
      emitProgressWithLiveFiles(82, `exFAT 분석 완료 (복구대상 ${pendingEx.length}건 · 현존 ${pendingActiveEx.length}건)`, totalEntriesScanned, totalEntriesScanned, true);
      options.onLog?.(`[exFAT] Scanned ${totalEntriesScanned} directory entries across ${visitedDirs.size} folder(s), found ${pendingEx.length} deleted + ${pendingActiveEx.length} existing file(s).`);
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
    const carveRes = await scanSignatureCarvingReal(target, {
      fileFilterType: filter,
      maxScanBytes: depth === 'full' ? 0 : depth === 'deep' ? 16 * 1024 * 1024 : 8 * 1024 * 1024,
      maxFiles: depth === 'full' ? 250 : 90,
      lbaStart: lbaBoundStart > 0 ? lbaBoundStart : undefined,
      lbaEnd: lbaBoundEnd > 0 ? lbaBoundEnd : undefined,
      badSectorRanges: options.badSectorRanges,
      encryptedVolumeSpans: detectedEncryptedList,
      skipPrecheckEncryptedSpans: true,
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
  // deduplication, and 4-axis A-F Recoverability Grading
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
    }
  });
  const finalRecovered = deduplicateRecoveredArtifacts(nameEnriched, options.onLog);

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
    detectedFilesystem: detectedFs,
    encryptedVolumes: detectedEncryptedList.length > 0 ? detectedEncryptedList : undefined
  };
}
