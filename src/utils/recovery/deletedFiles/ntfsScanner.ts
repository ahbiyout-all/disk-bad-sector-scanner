/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - NTFS ($MFT, $I30, $UsnJrnl, $LogFile, $Bitmap) deleted-file recovery scanner
 * Extracted from deletedFilesScanner.ts for focused maintainability and unit testing.
 */

import {
  ArtifactCollisionState,
  ArtifactValidationState,
  classifyExtensionCategory,
  decodeUtf16LeSegment,
  findSequence,
  formatByteSize,
  matchesCategoryFilter,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Le,
  readU32Le,
  readU64Le,
  streamByteSpansFaultTolerant,
  validateRecoveredContainerBytes,
  yieldToUi
} from '../recoveryMediaIo';
import {
  extractRecycleBinKey,
  isBetterFilename,
  isDosShortAlias,
  parseRecycleBinIMetadata
} from '../../recoveryEnhancements';
import {
  applyNtfsIndxUsaFixup,
  DetailedNtfsMftRecord,
  filetimeToIso,
  NtfsI30IndexEntry,
  parseDetailedNtfsRecord,
  parseNtfsI30IndexNode
} from '../ntfsMftBinary';
import {
  NumericSpan,
  findBadSectorOverlap,
  formatCollisionLabel,
  mergeNumericSpans,
  pointInMergedSpans
} from './scannerHelpers';
import type { VbrFilesystemScanContext } from './scannerTypes';

export async function scanNtfsPartitionDeletedFiles(ctx: VbrFilesystemScanContext): Promise<void> {
  const {
    target,
    part,
    sectorSize,
    totalBytes,
    depth,
    depthProfile,
    includeJournal,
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
    upsertStageCoverage,
    buildCoverageReport,
    emitProgressWithLiveFiles,
    vbr,
    vbrInfo,
    clusterBytes
  } = ctx;
  const ntfsCursor = continuationFrom?.partitionCursors.find(
    c => c.filesystem === 'NTFS' && c.partitionStartLba === part.startLba
  );
  const mftStartLcn = readU64Le(vbr, 0x30);
  const mftMirrLcn = readU64Le(vbr, 0x38);
  const rawRecByte = vbr[0x40];
  const signedRec = rawRecByte >= 128 ? rawRecByte - 256 : rawRecByte;
  const mftRecSize =
    signedRec < 0 ? (signedRec >= -16 ? 1 << -signedRec : 1024) : signedRec * vbrInfo.clusterSizeBytes;
  const safeRecSize = mftRecSize >= 512 && mftRecSize <= 16384 ? mftRecSize : 1024;
  const mftStartBytes = part.startLba * sectorSize + mftStartLcn * clusterBytes;

  options.onLog?.(`[NTFS $MFT] Reading MFT at LCN #${mftStartLcn.toLocaleString()} (recordSize=${safeRecSize}B, depth=${depth}${depthProfile.isCustom ? ' [custom]' : ''})...`);
  options.onProgress?.({
    percent: 20,
    statusText: `NTFS $MFT LCN #${mftStartLcn.toLocaleString()} 레코드 및 메타데이터($Bitmap/$UsnJrnl) 판독 중...`,
    stageKey: 'ntfs_mft',
    foundCount: recovered.length
  });
  const mftRec0 = await readMediaByteRange(target, mftStartBytes, safeRecSize);
  let parsed0 = parseDetailedNtfsRecord(mftRec0, 0);
  let mftPrimaryCorrupted = false;
  if ((!parsed0 || parsed0.dataRuns.length === 0) && mftMirrLcn > 0) {
    const mirrBytes = part.startLba * sectorSize + mftMirrLcn * clusterBytes;
    const mirrRec0 = await readMediaByteRange(target, mirrBytes, safeRecSize);
    const parsedMirr = parseDetailedNtfsRecord(mirrRec0, 0);
    if (parsedMirr && parsedMirr.dataRuns.length > 0) {
      parsed0 = parsedMirr;
      mftPrimaryCorrupted = true;
      options.onLog?.(
        `[NTFS $MFTMirr] Primary $MFT #0 damaged — recovered $MFT data runs from $MFTMirr (LCN #${mftMirrLcn.toLocaleString()}).`
      );
    }
  }
  const startRecordIdx = ntfsCursor?.ntfsNextRecordIndex ?? 0;
  const fallbackMftClusters = Math.max(256, Math.ceil(((startRecordIdx + maxMftRecordsCap) * safeRecSize) / clusterBytes));
  const runs =
    parsed0 && parsed0.dataRuns.length > 0
      ? parsed0.dataRuns
      : [{ lcnStart: mftStartLcn, clusterCount: fallbackMftClusters, vcnStart: 0 }];

  const totalMftAvail = runs.reduce((acc, r) => acc + Math.floor((r.clusterCount * clusterBytes) / safeRecSize), 0);
  const endRecordTarget = Math.max(startRecordIdx + 256, Math.min(startRecordIdx + maxMftRecordsCap, totalMftAvail || startRecordIdx + maxMftRecordsCap));
  const deletedCandidates: DetailedNtfsMftRecord[] = [];
  const activeCandidates: DetailedNtfsMftRecord[] = [];
  const nameCache = new Map<number, { name: string; parent: number; inUse: boolean }>(
    ntfsCursor?.ntfsNameCacheSnapshot ?? []
  );
  const activeLcnSpansRaw: NumericSpan[] = [];
  let logFileRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
  let bitmapRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
  let usnJRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
  let ntfsScanned = startRecordIdx;
  const i30DirAllocTasks: Array<{ dirRec: number; runs: { lcnStart: number; clusterCount: number; vcnStart: number }[] }> = [];
  const i30Hits = new Map<number, NtfsI30IndexEntry>();
  let i30DirAllocSkipped = 0;

  let cumulativeRunRecs = 0;
  for (const run of runs) {
    const recsInThisRun = Math.floor((run.clusterCount * clusterBytes) / safeRecSize);
    const runRecEnd = cumulativeRunRecs + recsInThisRun;
    if (options.signal?.aborted || ntfsScanned >= endRecordTarget) break;
    if (runRecEnd <= ntfsScanned) {
      cumulativeRunRecs = runRecEnd;
      continue;
    }
    const skipWithinRun = Math.max(0, ntfsScanned - cumulativeRunRecs);
    const runByteOffset = part.startLba * sectorSize + run.lcnStart * clusterBytes + skipWithinRun * safeRecSize;
    const recsRemainingInRun = recsInThisRun - skipWithinRun;
    const runTotalBytes = Math.min(recsRemainingInRun * safeRecSize, (endRecordTarget - ntfsScanned) * safeRecSize);
    cumulativeRunRecs = runRecEnd;
    if (runByteOffset >= totalBytes || runTotalBytes < safeRecSize) continue;

    let runCursor = 0;
    const batchChunkCap = 256 * 1024;
    while (runCursor < runTotalBytes && ntfsScanned < endRecordTarget && !options.signal?.aborted) {
      if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
      const sliceLen = Math.min(batchChunkCap, runTotalBytes - runCursor);
      const batchBytes = await readMediaByteRange(target, runByteOffset + runCursor, sliceLen);
      if (batchBytes.length < safeRecSize) break;
      const count = Math.floor(batchBytes.length / safeRecSize);
      for (let i = 0; i < count; i++) {
        const recBytes = batchBytes.subarray(i * safeRecSize, (i + 1) * safeRecSize);
        const rec = parseDetailedNtfsRecord(recBytes, ntfsScanned);
        ntfsScanned++;
        ctx.addEntriesScanned(1);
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
        if (rec.i30AllocRuns && rec.i30AllocRuns.length > 0) {
          if (i30DirAllocTasks.length < maxDirQueueCap) {
            i30DirAllocTasks.push({ dirRec: rec.recordNumber, runs: rec.i30AllocRuns });
          } else {
            i30DirAllocSkipped++;
          }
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
      const mftDenom = Math.max(1, endRecordTarget - startRecordIdx);
      const mftRelDone = Math.max(0, ntfsScanned - startRecordIdx);
      options.onProgress?.({
        percent: 20 + Math.round((mftRelDone / mftDenom) * 42),
        statusText: `NTFS $MFT 스캔 중: ${ntfsScanned.toLocaleString()} / ${Math.max(ntfsScanned, totalMftAvail).toLocaleString()} (삭제 후보 ${deletedCandidates.length}건 · $I30 디렉토리 ${i30DirAllocTasks.length}개)`,
        processedUnits: mftRelDone,
        totalUnits: mftDenom,
        scannedBytes: mftRelDone * safeRecSize,
        totalScanBytes: mftDenom * safeRecSize,
        stageKey: 'ntfs_mft',
        byteLinearStage: true,
        foundCount: priorArtifacts.length + deletedCandidates.length,
        coverageReport: buildCoverageReport()
      });
      await yieldToUi();
    }
  }

  // NTFS Orphan 'FILE' Record Carving in unallocated/slack clusters when enabled or primary $MFT was damaged
  const orphanCarvedMftNums = new Set<number>();
  if ((depthProfile.enableNtfsOrphanMftCarving || mftPrimaryCorrupted) && !ntfsCursor?.ntfsOrphanCarveDone && !options.signal?.aborted) {
    const partStartByte = part.startLba * sectorSize;
    const partEndByte = Math.min(totalBytes, (part.endLba + 1) * sectorSize);
    const lastKnownMftEnd = runs.reduce(
      (mx, r) => Math.max(mx, partStartByte + (r.lcnStart + r.clusterCount) * clusterBytes),
      mftStartBytes + ntfsScanned * safeRecSize
    );
    const orphanProbeStart = mftPrimaryCorrupted
      ? Math.min(partEndByte, partStartByte + clusterBytes * 4)
      : Math.min(partEndByte, lastKnownMftEnd);
    const orphanProbeBudget = depth === 'full' ? 32 * 1024 * 1024 : 8 * 1024 * 1024;
    const orphanProbeEnd = Math.min(partEndByte, orphanProbeStart + orphanProbeBudget);
    const existingRecNums = new Set<number>([
      ...deletedCandidates.map(r => r.recordNumber),
      ...activeCandidates.map(r => r.recordNumber)
    ]);
    let orphanHits = 0;
    for (let pOff = orphanProbeStart; pOff + safeRecSize <= orphanProbeEnd && !options.signal?.aborted; pOff += 512 * 1024) {
      const chunk = await readMediaByteRange(target, pOff, Math.min(512 * 1024, orphanProbeEnd - pOff));
      for (let off = 0; off + safeRecSize <= chunk.length; off += safeRecSize) {
        if (chunk[off] === 0x46 && chunk[off + 1] === 0x49 && chunk[off + 2] === 0x4c && chunk[off + 3] === 0x45) {
          const oRec = parseDetailedNtfsRecord(chunk.subarray(off, off + safeRecSize), 500_000 + orphanHits);
          if (
            oRec &&
            !oRec.inUse &&
            !oRec.isDirectory &&
            oRec.fileSizeBytes > 0 &&
            !existingRecNums.has(oRec.recordNumber) &&
            (oRec.fileName || oRec.dataRuns.length > 0 || oRec.isResidentData)
          ) {
            existingRecNums.add(oRec.recordNumber);
            orphanCarvedMftNums.add(oRec.recordNumber);
            deletedCandidates.push(oRec);
            if (oRec.fileName) {
              nameCache.set(oRec.recordNumber, {
                name: oRec.fileName,
                parent: oRec.parentRecordNumber,
                inUse: false
              });
            }
            orphanHits++;
          }
        }
      }
    }
    if (orphanHits > 0) {
      options.onLog?.(`[NTFS Orphan FILE Carve] Recovered ${orphanHits} unlinked MFT FILE record(s) outside active $MFT chain.`);
    }
  }

  const ntfsTruncated = ntfsScanned >= endRecordTarget && totalMftAvail > ntfsScanned;
  upsertStageCoverage({
    stage: 'ntfs_mft',
    labelKo: 'NTFS $MFT 레코드',
    labelEn: 'NTFS $MFT Records',
    scanned: ntfsScanned,
    totalEstimated: Math.max(ntfsScanned, totalMftAvail),
    coveragePct: totalMftAvail > 0 ? Math.min(100, Math.round((ntfsScanned / totalMftAvail) * 100)) : 100,
    truncated: ntfsTruncated,
    skippedCount: Math.max(0, totalMftAvail - ntfsScanned),
    capLimit: endRecordTarget
  });
  if (ntfsTruncated) {
    partitionCursors.push({
      partitionStartLba: part.startLba,
      partitionEndLba: part.endLba,
      filesystem: 'NTFS',
      ntfsNextRecordIndex: ntfsScanned,
      ntfsTotalMftAvail: totalMftAvail,
      ntfsOrphanCarveDone: true,
      ntfsNameCacheSnapshot: Array.from(nameCache.entries()).slice(0, 20_000)
    });
    options.onLog?.(
      `[Scan Depth · ${depth}] NTFS $MFT reached depth limit (${ntfsScanned.toLocaleString()} / ${totalMftAvail.toLocaleString()} records). Use escalated scan to resume remaining records.`
    );
  }

  // Scan NTFS $I30 ($INDEX_ALLOCATION) INDX buffers including B-tree slack space
  for (const task of i30DirAllocTasks) {
    if (options.signal?.aborted) break;
    for (const r of task.runs.slice(0, depthProfile.i30RunsPerDirCap)) {
      const capBytes = Math.min(r.clusterCount * clusterBytes, depthProfile.i30RunBytesCap);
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
  if (i30DirAllocTasks.length > 0 || i30DirAllocSkipped > 0) {
    const totalI30Dirs = i30DirAllocTasks.length + i30DirAllocSkipped;
    upsertStageCoverage({
      stage: 'dir_tree',
      labelKo: 'NTFS $I30 디렉토리 인덱스',
      labelEn: 'NTFS $I30 Directory Index',
      scanned: i30DirAllocTasks.length,
      totalEstimated: totalI30Dirs,
      coveragePct: totalI30Dirs > 0 ? Math.min(100, Math.round((i30DirAllocTasks.length / totalI30Dirs) * 100)) : 100,
      truncated: i30DirAllocSkipped > 0,
      skippedCount: i30DirAllocSkipped,
      capLimit: maxDirQueueCap
    });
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
        stageKey: 'ntfs_journal',
        foundCount: deletedCandidates.length
      });
      const usnBudget = depthProfile.usnBudgetBytes;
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
                const isDelReason = (reason & 0x00001200) !== 0;
                if (!prev || isBetterFilename(fn, prev.name) || (isDelReason && (prev.reason & 0x00001200) === 0)) {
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
          } else if (recLen >= 76 && recLen <= 2048 && recLen % 8 === 0 && majVer === 3 && minVer === 0 && pos + recLen <= buf.length) {
            const nameLen = readU16Le(buf, pos + 72);
            const nameOff = readU16Le(buf, pos + 74);
            if (nameLen >= 2 && nameOff >= 76 && nameOff + nameLen <= recLen) {
              const mftRec = readU32Le(buf, pos + 8);
              const pRec = readU32Le(buf, pos + 24);
              const tsIso = filetimeToIso(readU64Le(buf, pos + 48));
              const reason = readU32Le(buf, pos + 56);
              const fn = decodeUtf16LeSegment(buf, pos + nameOff, nameLen / 2, pos + recLen);
              if (fn && mftRec > 0) {
                const prev = usnHits.get(mftRec);
                const isDelReason = (reason & 0x00001200) !== 0;
                if (!prev || isBetterFilename(fn, prev.name) || (isDelReason && (prev.reason & 0x00001200) === 0)) {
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
      const logTotalBytes = logFileRuns.reduce((acc, r) => acc + r.clusterCount * clusterBytes, 0);
      const logCap = depthProfile.enableNtfsLogFileDeepParse
        ? Math.min(depthProfile.jbd2BudgetBytes, logTotalBytes)
        : Math.min(512 * 1024, logTotalBytes);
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
          if (!depthProfile.enableNtfsLogFileDeepParse) break;
          // Extract embedded $FILE_NAME-like redo/undo records inside RCRD pages (type=0x30 or parentRef+sizes+UTF16LE name)
          const pageEnd = Math.min(logFileBuf.length, off + 4096);
          for (let p = off + 64; p + 74 <= pageEnd; p += 8) {
            const nameLen = logFileBuf[p + 64];
            const ns = logFileBuf[p + 65];
            if (nameLen >= 3 && nameLen <= 96 && ns <= 3 && p + 66 + nameLen * 2 <= pageEnd) {
              const pRefLo = readU32Le(logFileBuf, p);
              const realSz = readU64Le(logFileBuf, p + 48);
              if (pRefLo >= 5 && pRefLo <= Math.max(65536, totalMftAvail) && realSz > 0 && realSz < 1024 * 1024 * 1024 * 1024) {
                const decoded = decodeUtf16LeSegment(logFileBuf, p + 66, nameLen, pageEnd);
                if (
                  decoded &&
                  decoded.length === nameLen &&
                  decoded.length >= 3 &&
                  !/[\x00-\x1f\\/:*?"<>|]/.test(decoded) &&
                  !decoded.startsWith('$')
                ) {
                  let parentDirPath: string | undefined;
                  if (pRefLo === 5) {
                    parentDirPath = '\\';
                  } else {
                    const pParts: string[] = [];
                    const seenP = new Set<number>();
                    let curP: number | undefined = pRefLo;
                    while (curP !== undefined && curP > 5 && !seenP.has(curP) && pParts.length < 16) {
                      seenP.add(curP);
                      const ce = nameCache.get(curP);
                      if (!ce) break;
                      if (ce.name && ce.name !== '.') pParts.unshift(ce.name);
                      curP = ce.parent;
                    }
                    if (curP === 5 && pParts.length > 0) {
                      parentDirPath = `\\${pParts.join('\\')}`;
                    }
                  }
                  knownNameHints.push({
                    name: decoded,
                    parentPath: parentDirPath,
                    sizeBytes: realSz,
                    deletedTimestampIso: filetimeToIso(readU64Le(logFileBuf, p + 24)),
                    sourceLabel: 'NTFS $LogFile RCRD 트랜잭션'
                  });
                }
              }
            }
          }
        }
      }
    }
    const totalUsnBytes = usnJRuns.reduce((acc, r) => acc + r.clusterCount * clusterBytes, 0);
    const totalLogBytes = logFileRuns.reduce((acc, r) => acc + r.clusterCount * clusterBytes, 0);
    const totalJournalAvail = totalUsnBytes + totalLogBytes;
    const scannedJournalBytes = Math.min(depthProfile.usnBudgetBytes, totalUsnBytes) + logFileBuf.length;
    if (totalJournalAvail > 0) {
      upsertStageCoverage({
        stage: 'journal',
        labelKo: 'NTFS 저널 ($UsnJrnl/$LogFile)',
        labelEn: 'NTFS Journal ($UsnJrnl/$LogFile)',
        scanned: scannedJournalBytes,
        totalEstimated: totalJournalAvail,
        coveragePct: Math.min(100, Math.round((scannedJournalBytes / totalJournalAvail) * 100)),
        truncated: totalJournalAvail > depthProfile.usnBudgetBytes + depthProfile.jbd2BudgetBytes,
        skippedCount: Math.max(0, totalJournalAvail - scannedJournalBytes),
        capLimit: depthProfile.usnBudgetBytes
      });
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

    let pathRes = resolvePath(rec.recordNumber, effParent, effName);
    if (pathRes.isOrphan) {
      const altParent = i30Hit?.parentRef ?? usnHit?.parent;
      if (altParent && altParent !== effParent && nameCache.has(altParent)) {
        const altPathRes = resolvePath(altParent, nameCache.get(altParent)!.parent, '');
        if (!altPathRes.isOrphan) {
          pathRes = {
            path: `${altPathRes.path.replace(/\\+$/, '')}\\${effName}`,
            isOrphan: false
          };
        }
      }
    }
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
          const startByte = part.startLba * sectorSize + r.lcnStart * clusterBytes;
          const sLba = Math.floor(startByte / sectorSize);
          return { startLba: sLba, endLba: Math.max(sLba, Math.ceil((startByte + Math.max(1, r.clusterCount * clusterBytes)) / sectorSize) - 1) };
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

    const journalParts = [orphanCarvedMftNums.has(rec.recordNumber) ? 'Orphan FILE Carve' : '$MFT'];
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
      sourceMethod: orphanCarvedMftNums.has(rec.recordNumber)
        ? `NTFS Orphan FILE Record Carve (#${rec.recordNumber})`
        : `NTFS ${journalParts.join('+')} #${rec.recordNumber}`,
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
      deletedCandidates.length,
      false,
      { stageKey: 'ntfs_verify' }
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
          const startByte = part.startLba * sectorSize + r.lcnStart * clusterBytes;
          const sLba = Math.floor(startByte / sectorSize);
          return { startLba: sLba, endLba: Math.max(sLba, Math.ceil((startByte + Math.max(1, r.clusterCount * clusterBytes)) / sectorSize) - 1) };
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
    Math.max(ntfsScanned, totalMftAvail),
    true,
    { stageKey: 'ntfs_verify' }
  );
  options.onLog?.(`[NTFS $MFT] Scanned ${ntfsScanned} records, found ${deletedCandidates.length} deleted entries ($I30=${i30Hits.size}, Bitmap=${bitmapRuns.length > 0}, UsnJrnl=${usnHits.size}).`);
}
