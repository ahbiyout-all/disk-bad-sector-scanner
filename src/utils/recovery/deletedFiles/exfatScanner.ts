/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - exFAT (0x85/0x05 + FAT chain) deleted-file recovery scanner
 * Extracted from deletedFilesScanner.ts for focused maintainability and unit testing.
 */

import {
  ArtifactCollisionState,
  classifyExtensionCategory,
  decodeUtf16LeSegment,
  formatByteSize,
  matchesCategoryFilter,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Le,
  readU32Le,
  readU64Le,
  RecoveredFileArtifact,
  streamByteSpansFaultTolerant,
  validateRecoveredContainerBytes,
  yieldToUi
} from '../recoveryMediaIo';
import {
  findBadSectorOverlap,
  formatCollisionLabel,
  looksLikeExfatDirCluster
} from './scannerHelpers';
import {
  extractRecycleBinKey,
  parseRecycleBinIMetadata
} from '../../recoveryEnhancements';
import type { VbrFilesystemScanContext } from './scannerTypes';

export async function scanExfatPartitionDeletedFiles(ctx: VbrFilesystemScanContext): Promise<void> {
  const {
    target,
    part,
    sectorSize,
    depth,
    depthProfile,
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
    maxDirQueueCap,
    activeFilesPerFsCap,
    upsertStageCoverage,
    buildCoverageReport,
    emitProgressWithLiveFiles,
    vbr,
    bps,
    spc,
    clusterBytes
  } = ctx;
  const partBase = part.startLba * sectorSize;
  const fatOffsetSec = readU32Le(vbr, 80);
  const fatLengthSec = readU32Le(vbr, 84);
  const clusterHeapSec = readU32Le(vbr, 88);
  const rootCluster = readU32Le(vbr, 96);
  const fatBaseOff = partBase + fatOffsetSec * bps;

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
          for (let k = 1; chain.length < neededClusters; k++) {
            const fallback = cur + k;
            if (!seen.has(fallback)) {
              seen.add(fallback);
              chain.push(fallback);
            }
          }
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
      const off = partBase + (clusterHeapSec + (clus - 2) * spc) * bps;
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
  const exfatCursor = continuationFrom?.partitionCursors.find(
    c => c.filesystem === 'exFAT' && c.partitionStartLba === part.startLba
  );
  const dirQueue: Array<{ cluster: number; pathPrefix: string; fromDeletedDir: boolean; noFatChain?: boolean }> =
    exfatCursor?.pendingDirQueue && exfatCursor.pendingDirQueue.length > 0
      ? exfatCursor.pendingDirQueue.slice()
      : [{ cluster: rootCluster, pathPrefix: '', fromDeletedDir: false, noFatChain: false }];
  const visitedDirs = new Set<number>(exfatCursor?.visitedDirClusters ?? []);
  const exfatDirGoalCount = visitedDirs.size + maxDirQueueCap;

  while (dirQueue.length > 0 && visitedDirs.size < exfatDirGoalCount && !options.signal?.aborted) {
    if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
    const dir = dirQueue.shift()!;
    if (dir.cluster < 2 || visitedDirs.has(dir.cluster)) continue;
    visitedDirs.add(dir.cluster);

    // Follow exFAT FAT chain across fragmented directory clusters when enabled and NoFatChain is clear
    let dirBuffers: Uint8Array[] = [];
    if (depthProfile.enableExfatDirChainFollow && !dir.noFatChain) {
      const dirClusters: number[] = [];
      const dirSeen = new Set<number>();
      let curDClus = dir.cluster;
      while (curDClus >= 2 && curDClus < 0xfffffff8 && !dirSeen.has(curDClus) && dirClusters.length < depthProfile.fatDirChainCap) {
        dirSeen.add(curDClus);
        dirClusters.push(curDClus);
        const nxt = await readExfatNext(curDClus);
        if (nxt < 2 || nxt >= 0xfffffff8) break;
        curDClus = nxt;
      }
      if (dirClusters.length > 1) {
        for (const dc of dirClusters) {
          const dOff = partBase + (clusterHeapSec + (dc - 2) * spc) * bps;
          dirBuffers.push(await readMediaByteRange(target, dOff, clusterBytes));
        }
      }
    }
    if (dirBuffers.length === 0) {
      const dirOff = partBase + (clusterHeapSec + (dir.cluster - 2) * spc) * bps;
      dirBuffers = [
        await readMediaByteRange(target, dirOff, Math.min(depthProfile.exfatDirReadCap, Math.max(64 * bps, clusterBytes * 4)))
      ];
    }

    if (dirBuffers.length > 1) {
      const totalDirBytes = dirBuffers.reduce((acc, b) => acc + b.length, 0);
      const mergedDirBuf = new Uint8Array(totalDirBytes);
      let cursor = 0;
      for (const db of dirBuffers) {
        mergedDirBuf.set(db, cursor);
        cursor += db.length;
      }
      dirBuffers = [mergedDirBuf];
    }

    let dirBytesReadTotal = 0;
    let lastEntryCount = 0;
    for (const dirBytes of dirBuffers) {
      if (options.signal?.aborted) break;
      dirBytesReadTotal += dirBytes.length;
      const entryCount = Math.floor(dirBytes.length / 32);
      lastEntryCount = Math.max(lastEntryCount, entryCount);

      let idx = 0;
      let dirEndReached = false;
      while (idx < entryCount && !options.signal?.aborted) {
        ctx.addEntriesScanned(1);
        const eOff = idx * 32;
        const etype = dirBytes[eOff];
        if (etype === 0x00) {
          dirEndReached = true;
          break;
        }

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
                  fromDeletedDir: dir.fromDeletedDir,
                  noFatChain
                });
              } else {
                const subOff = partBase + (clusterHeapSec + (streamFirstCluster - 2) * spc) * bps;
                const subProbe = await readMediaByteRange(target, subOff, bps);
                if (looksLikeExfatDirCluster(subProbe)) {
                  dirQueue.push({
                    cluster: streamFirstCluster,
                    pathPrefix: `${dir.pathPrefix}\\${nameStr}`,
                    fromDeletedDir: true,
                    noFatChain
                  });
                }
              }
            } else if (!isDeleted && !isSubDir && streamDataLen > 0) {
              const nClus = Math.min(256, Math.max(1, Math.ceil(streamDataLen / clusterBytes)));
              if (noFatChain) {
                for (let k = 0; k < nClus; k++) {
                  activeClusters.add(streamFirstCluster + k);
                  const cOff = partBase + (clusterHeapSec + (streamFirstCluster + k - 2) * spc) * bps;
                  activeByteSpansRaw.push({ start: cOff, end: cOff + clusterBytes });
                }
              } else {
                const seenAct = new Set<number>();
                let curC = streamFirstCluster;
                for (let k = 0; k < nClus && curC >= 2 && curC < 0xfffffff8 && !seenAct.has(curC); k++) {
                  seenAct.add(curC);
                  activeClusters.add(curC);
                  const cOff = partBase + (clusterHeapSec + (curC - 2) * spc) * bps;
                  activeByteSpansRaw.push({ start: cOff, end: cOff + clusterBytes });
                  const nxt = await readExfatNext(curC);
                  if (nxt < 2 || nxt >= 0xfffffff8) break;
                  curC = nxt;
                }
              }
              const rbKey = extractRecycleBinKey(nameStr);
              if (rbKey.kind === 'I' && rbKey.key && !recycleBinIMap.has(rbKey.key) && streamDataLen >= 28 && streamDataLen <= 8192) {
                const iBytes = await extractExfatFilePayload(streamFirstCluster, streamDataLen, noFatChain);
                const parsedI = parseRecycleBinIMetadata(iBytes, nameStr);
                if (parsedI) recycleBinIMap.set(rbKey.key, parsedI);
              }
              const ext = (nameStr.includes('.') ? nameStr.split('.').pop() : 'bin')?.toLowerCase() || 'bin';
              const category = classifyExtensionCategory(ext);
              const dataOffset = partBase + (clusterHeapSec + (streamFirstCluster - 2) * spc) * bps;
              if (rbKey.kind === 'R') {
                pendingEx.push({
                  id: `exfat-rb-${part.startLba}-${dir.cluster}-${dirBytesReadTotal}-${idx}`,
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
              } else if (rbKey.kind !== 'I' && pendingActiveEx.length < activeFilesPerFsCap && matchesCategoryFilter(category, filter)) {
                pendingActiveEx.push({
                  id: `exfat-act-${part.startLba}-${dir.cluster}-${dirBytesReadTotal}-${idx}`,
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
            } else if (isDeleted && !isSubDir && streamDataLen > 0) {
              const delRbKey = extractRecycleBinKey(nameStr);
              if (delRbKey.kind === 'I' && delRbKey.key && !recycleBinIMap.has(delRbKey.key) && streamDataLen >= 28 && streamDataLen <= 8192) {
                const iBytes = await extractExfatFilePayload(streamFirstCluster, streamDataLen, noFatChain);
                const parsedI = parseRecycleBinIMetadata(iBytes, nameStr);
                if (parsedI) recycleBinIMap.set(delRbKey.key, parsedI);
              } else {
                const ext = (nameStr.includes('.') ? nameStr.split('.').pop() : 'bin')?.toLowerCase() || 'bin';
                const category = classifyExtensionCategory(ext);
                const dataOffset = partBase + (clusterHeapSec + (streamFirstCluster - 2) * spc) * bps;
                if (delRbKey.kind !== 'R') {
                  knownNameHints.push({
                    name: nameStr,
                    parentPath: dir.pathPrefix || '\\',
                    offsetBytes: dataOffset,
                    sizeBytes: streamDataLen,
                    sourceLabel: 'exFAT 0x05 UTF-16LE 파일명'
                  });
                }
                if (delRbKey.kind === 'R' || matchesCategoryFilter(category, filter)) {
                  pendingEx.push({
                    id: `exfat-del-${part.startLba}-${dir.cluster}-${dirBytesReadTotal}-${idx}`,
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
          }
          idx += 1 + Math.max(0, secCount);
          continue;
        }
        idx++;
      }
      if (dirEndReached) break;
    }

    const estExDirsTotal = Math.max(1, visitedDirs.size + dirQueue.length);
    upsertStageCoverage({
      stage: 'dir_tree',
      labelKo: 'exFAT 디렉토리 트리',
      labelEn: 'exFAT Directory Tree',
      scanned: visitedDirs.size,
      totalEstimated: estExDirsTotal,
      coveragePct: Math.min(100, Math.round((visitedDirs.size / estExDirsTotal) * 100)),
      truncated: dirQueue.length > 0 && visitedDirs.size >= exfatDirGoalCount,
      skippedCount: dirQueue.length,
      capLimit: exfatDirGoalCount
    });
    options.onProgress?.({
      percent: Math.min(78, 22 + Math.round((visitedDirs.size / estExDirsTotal) * 50)),
      statusText: `exFAT 디렉토리 클러스터 #${dir.cluster} 스캔 중 (${ctx.getTotalEntriesScanned()} 엔트리, ${pendingEx.length}건 식별)`,
      processedUnits: visitedDirs.size,
      totalUnits: estExDirsTotal,
      stageKey: 'exfat_dirs',
      foundCount: priorArtifacts.length + pendingEx.length,
      coverageReport: buildCoverageReport()
    });
    await yieldToUi();
  }
  if (visitedDirs.size >= exfatDirGoalCount && dirQueue.length > 0) {
    partitionCursors.push({
      partitionStartLba: part.startLba,
      partitionEndLba: part.endLba,
      filesystem: 'exFAT',
      pendingDirQueue: dirQueue.slice(),
      visitedDirClusters: Array.from(visitedDirs)
    });
    options.onLog?.(
      `[Scan Depth · ${depth}] exFAT directory traversal reached depth cap (${visitedDirs.size.toLocaleString()} folders; ${dirQueue.length.toLocaleString()} skipped). Use escalated scan for remaining folders.`
    );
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
      (() => {
        const startLba = Math.floor(pe.dataOffset / sectorSize);
        const endByte = pe.dataOffset + Math.max(1, neededClus * clusterBytes);
        return { startLba, endLba: Math.max(startLba, Math.ceil(endByte / sectorSize) - 1) };
      })()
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
            byteOffset: partBase + (clusterHeapSec + (pe.firstCluster - 2) * spc) * bps,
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
              for (let k = 1; chain.length < neededClusters; k++) {
                const fallback = cur + k;
                if (!seen.has(fallback)) {
                  seen.add(fallback);
                  chain.push(fallback);
                }
              }
              break;
            }
            cur = next;
          }
          for (const c of chain) {
            const off = partBase + (clusterHeapSec + (c - 2) * spc) * bps;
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
      (() => {
        const startLba = Math.floor(pa.dataOffset / sectorSize);
        const endByte = pa.dataOffset + Math.max(1, neededClus * clusterBytes);
        return { startLba, endLba: Math.max(startLba, Math.ceil(endByte / sectorSize) - 1) };
      })()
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
            byteOffset: partBase + (clusterHeapSec + (pa.firstCluster - 2) * spc) * bps,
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
              for (let k = 1; chain.length < neededClusters; k++) {
                const fallback = cur + k;
                if (!seen.has(fallback)) {
                  seen.add(fallback);
                  chain.push(fallback);
                }
              }
              break;
            }
            cur = next;
          }
          for (const c of chain) {
            const off = partBase + (clusterHeapSec + (c - 2) * spc) * bps;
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
  emitProgressWithLiveFiles(82, `exFAT 분석 완료 (복구대상 ${pendingEx.length}건 · 현존 ${pendingActiveEx.length}건)`, ctx.getTotalEntriesScanned(), ctx.getTotalEntriesScanned(), true, { stageKey: 'exfat_dirs' });
  options.onLog?.(`[exFAT] Scanned ${ctx.getTotalEntriesScanned()} directory entries across ${visitedDirs.size} folder(s), found ${pendingEx.length} deleted + ${pendingActiveEx.length} existing file(s).`);
}
