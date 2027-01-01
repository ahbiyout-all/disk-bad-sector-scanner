/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - FAT32 (0xE5 + LFN + cluster chain) deleted-file recovery scanner
 * Extracted from deletedFilesScanner.ts for focused maintainability and unit testing.
 */

import {
  ArtifactCollisionState,
  classifyExtensionCategory,
  formatByteSize,
  matchesCategoryFilter,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Le,
  readU32Le,
  RecoveredFileArtifact,
  streamByteSpansFaultTolerant,
  validateRecoveredContainerBytes,
  yieldToUi
} from '../recoveryMediaIo';
import {
  findBadSectorOverlap,
  formatCollisionLabel,
  looksLikeFat32DirCluster
} from './scannerHelpers';
import {
  extractRecycleBinKey,
  parseRecycleBinIMetadata
} from '../../recoveryEnhancements';
import type { VbrFilesystemScanContext } from './scannerTypes';

export async function scanFat32PartitionDeletedFiles(ctx: VbrFilesystemScanContext): Promise<void> {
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
  const reservedSectors = readU16Le(vbr, 14);
  const fatSizeSectors = readU32Le(vbr, 36);
  const fat1StartOff = partBase + reservedSectors * bps;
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
    if (chain.length === 0) {
      for (let k = 0; k < neededClusters; k++) chain.push(firstCluster + k);
    }
    const out = new Uint8Array(safeCap);
    let written = 0;
    for (const clus of chain) {
      if (written >= safeCap) break;
      const off = partBase + (fatHeapStartSec + (clus - 2) * spc) * bps;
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
  const fatCursor = continuationFrom?.partitionCursors.find(
    c => c.filesystem === 'FAT32' && c.partitionStartLba === part.startLba
  );
  const dirQueue: Array<{ cluster: number; pathPrefix: string; fromDeletedDir: boolean }> =
    fatCursor?.pendingDirQueue && fatCursor.pendingDirQueue.length > 0
      ? fatCursor.pendingDirQueue.slice()
      : [{ cluster: rootCluster, pathPrefix: '', fromDeletedDir: false }];
  const visitedDirs = new Set<number>(fatCursor?.visitedDirClusters ?? []);

  const decodeFatShortSegment = (slice: Uint8Array, replaceFirstDeleted: boolean, lowerCase = false): string => {
    const bytes = slice.slice();
    if (replaceFirstDeleted && bytes.length > 0) bytes[0] = 0x5f; // '_'
    else if (!replaceFirstDeleted && bytes.length > 0 && bytes[0] === 0x05) bytes[0] = 0xe5; // FAT 0x05 -> literal 0xE5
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
    const rawStr = String.fromCharCode(...Array.from(clean)).trim();
    return lowerCase ? rawStr.toLowerCase() : rawStr;
  };

  const computeFat83Checksum = (raw11: Uint8Array): number => {
    let sum = 0;
    for (let k = 0; k < 11; k++) {
      sum = (((sum & 1) !== 0 ? 0x80 : 0) + (sum >> 1) + raw11[k]) & 0xff;
    }
    return sum;
  };

  const fatDirGoalCount = visitedDirs.size + maxDirQueueCap;
  while (dirQueue.length > 0 && visitedDirs.size < fatDirGoalCount && !options.signal?.aborted) {
    if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
    const dir = dirQueue.shift()!;
    if (dir.cluster < 2 || visitedDirs.has(dir.cluster)) continue;
    visitedDirs.add(dir.cluster);

    // Follow FAT32 directory cluster chain so multi-cluster/fragmented folders retain full LFN+entries
    const dirClusters: number[] = [];
    const dirSeen = new Set<number>();
    let curDClus = dir.cluster;
    while (curDClus >= 2 && curDClus < 0x0ffffff8 && !dirSeen.has(curDClus) && dirClusters.length < depthProfile.fatDirChainCap) {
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
      const dirOff = partBase + (fatHeapStartSec + (dClus - 2) * spc) * bps;
      const dirBytes = await readMediaByteRange(target, dirOff, clusterBytes);
      const entryCount = Math.floor(dirBytes.length / 32);

      for (let idx = 0; idx < entryCount; idx++, entryGlobalIdx++) {
        if (options.signal?.aborted) break;
        ctx.addEntriesScanned(1);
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
          const ntRes = dirBytes[eOff + 12];
          const raw83Checksum = computeFat83Checksum(dirBytes.subarray(eOff, eOff + 11));
          const lfnValid = lfnParts.length > 0 && (lfnChecksum === null || lfnChecksum === raw83Checksum);
          const activeShort8 = decodeFatShortSegment(dirBytes.subarray(eOff, eOff + 8), false, (ntRes & 0x08) !== 0);
          const activeExt3 = decodeFatShortSegment(dirBytes.subarray(eOff + 8, eOff + 11), false, (ntRes & 0x10) !== 0);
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
              const cOff = partBase + (fatHeapStartSec + (curC - 2) * spc) * bps;
              activeByteSpansRaw.push({ start: cOff, end: cOff + clusterBytes });
              const nxt = await readFat32Next(curC);
              if (nxt < 2 || nxt >= 0x0ffffff8) break;
              curC = nxt;
            }
            const rbKey = extractRecycleBinKey(activeFull);
            if (rbKey.kind === 'I' && rbKey.key && !recycleBinIMap.has(rbKey.key) && fSize >= 28 && fSize <= 8192) {
              const iBytes = await extractFat32FilePayload(firstCluster, fSize);
              const parsedI = parseRecycleBinIMetadata(iBytes, activeFull);
              if (parsedI) recycleBinIMap.set(rbKey.key, parsedI);
            }
            if (fSize > 0 && activeFull && activeShort8 !== '.' && activeShort8 !== '..' && pendingActiveFat.length < activeFilesPerFsCap) {
              const actExt = (activeFull.includes('.') ? activeFull.split('.').pop() : activeExt3)?.toLowerCase() || 'bin';
              const actCat = classifyExtensionCategory(actExt);
              if (rbKey.kind === 'R') {
                const dataOffset = partBase + (fatHeapStartSec + (firstCluster - 2) * spc) * bps;
                pendingFat.push({
                  id: `fat32-rb-${part.startLba}-${dClus}-${entryGlobalIdx}`,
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
              } else if (rbKey.kind !== 'I' && matchesCategoryFilter(actCat, filter)) {
                const dataOffset = partBase + (fatHeapStartSec + (firstCluster - 2) * spc) * bps;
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

        const delNtRes = dirBytes[eOff + 12];
        const shortName = decodeFatShortSegment(dirBytes.subarray(eOff, eOff + 8), true, (delNtRes & 0x08) !== 0);
        const shortExt = decodeFatShortSegment(dirBytes.subarray(eOff + 8, eOff + 11), false, (delNtRes & 0x10) !== 0);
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
            const subOff = partBase + (fatHeapStartSec + (firstCluster - 2) * spc) * bps;
            const subProbe = await readMediaByteRange(target, subOff, bps);
            if (looksLikeFat32DirCluster(subProbe)) {
              const isRbFolder = extractRecycleBinKey(reconstructedName).kind === 'R';
              dirQueue.push({
                cluster: firstCluster,
                pathPrefix: `${dir.pathPrefix}\\${hasLfnMatch || isRbFolder ? reconstructedName : `__Deleted_${reconstructedName}`}`,
                fromDeletedDir: true
              });
            }
          }
          continue;
        }

        const fileSize = readU32Le(dirBytes, eOff + 28);
        if (firstCluster < 2 || fileSize === 0) continue;

        const delRbKey = extractRecycleBinKey(reconstructedName);
        if (delRbKey.kind === 'I' && delRbKey.key && !recycleBinIMap.has(delRbKey.key) && fileSize >= 28 && fileSize <= 8192) {
          const iBytes = await extractFat32FilePayload(firstCluster, fileSize);
          const parsedI = parseRecycleBinIMetadata(iBytes, reconstructedName);
          if (parsedI) recycleBinIMap.set(delRbKey.key, parsedI);
          continue;
        }

        const ext = (reconstructedName.includes('.') ? reconstructedName.split('.').pop() : shortExt)?.toLowerCase() || 'bin';
        const category = classifyExtensionCategory(ext);
        if (delRbKey.kind !== 'R' && !matchesCategoryFilter(category, filter)) continue;

        const dataOffset = partBase + (fatHeapStartSec + (firstCluster - 2) * spc) * bps;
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

    const estFatDirsTotal = Math.max(1, visitedDirs.size + dirQueue.length);
    upsertStageCoverage({
      stage: 'dir_tree',
      labelKo: 'FAT32 디렉토리 트리',
      labelEn: 'FAT32 Directory Tree',
      scanned: visitedDirs.size,
      totalEstimated: estFatDirsTotal,
      coveragePct: Math.min(100, Math.round((visitedDirs.size / estFatDirsTotal) * 100)),
      truncated: dirQueue.length > 0 && visitedDirs.size >= fatDirGoalCount,
      skippedCount: dirQueue.length,
      capLimit: fatDirGoalCount
    });
    options.onProgress?.({
      percent: Math.min(78, 22 + Math.round((visitedDirs.size / estFatDirsTotal) * 50)),
      statusText: `FAT32 디렉토리 클러스터 #${dir.cluster} 스캔 중 (${ctx.getTotalEntriesScanned()} 엔트리, ${pendingFat.length}건 식별)`,
      processedUnits: visitedDirs.size,
      totalUnits: estFatDirsTotal,
      stageKey: 'fat32_dirs',
      foundCount: priorArtifacts.length + pendingFat.length,
      coverageReport: buildCoverageReport()
    });
    await yieldToUi();
  }
  if (visitedDirs.size >= fatDirGoalCount && dirQueue.length > 0) {
    partitionCursors.push({
      partitionStartLba: part.startLba,
      partitionEndLba: part.endLba,
      filesystem: 'FAT32',
      pendingDirQueue: dirQueue.slice(),
      visitedDirClusters: Array.from(visitedDirs)
    });
    options.onLog?.(
      `[Scan Depth · ${depth}] FAT32 directory traversal reached depth cap (${visitedDirs.size.toLocaleString()} folders; ${dirQueue.length.toLocaleString()} skipped). Use escalated scan for remaining folders.`
    );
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
      (() => {
        const startLba = Math.floor(pf.dataOffset / sectorSize);
        const endByte = pf.dataOffset + Math.max(1, neededClus * clusterBytes);
        return { startLba, endLba: Math.max(startLba, Math.ceil(endByte / sectorSize) - 1) };
      })()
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
        if (chain.length === 0) {
          for (let k = 0; k < neededClusters; k++) chain.push(pf.firstCluster + k);
        }
        // Merge contiguous FAT32 clusters into byte spans for fast streaming
        const spans: Array<{ byteOffset: number; byteLength: number }> = [];
        for (const c of chain) {
          const off = partBase + (fatHeapStartSec + (c - 2) * spc) * bps;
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
        if (chain.length === 0) {
          for (let k = 0; k < neededClusters; k++) chain.push(pa.firstCluster + k);
        }
        const spans: Array<{ byteOffset: number; byteLength: number }> = [];
        for (const c of chain) {
          const off = partBase + (fatHeapStartSec + (c - 2) * spc) * bps;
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
  emitProgressWithLiveFiles(82, `FAT32 분석 완료 (복구대상 ${pendingFat.length}건 · 현존 ${pendingActiveFat.length}건)`, ctx.getTotalEntriesScanned(), ctx.getTotalEntriesScanned(), true, { stageKey: 'fat32_dirs' });
  options.onLog?.(`[FAT32] Scanned ${ctx.getTotalEntriesScanned()} directory entries across ${visitedDirs.size} folder(s), found ${pendingFat.length} deleted + ${pendingActiveFat.length} existing file(s).`);
}
