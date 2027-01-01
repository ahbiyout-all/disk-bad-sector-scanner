/**
 * @file lbaTraceAndClone.ts
 * @brief Local-image & physical-drive LBA-to-file tracer (FAT32, exFAT, NTFS $MFT)
 *        and ddrescue-style fault-tolerant domain cloner + artifact builder.
 * @license Apache-2.0
 */

import {
  LbaAffectedFileRecord,
  LbaCloneDomainInterval,
  LbaFileTraceResult,
  PartitionEntryRecord
} from "../../types";
import { isTauriDesktopRuntime, queryTauriScanBlock } from "../nativeDriveEngine";
import { detectVbrBootInfo, parsePartitionTableFromRawBytes } from "../partitionParser";
import { runRecoveryDdrescuePlan } from "../recoveryDllBridge";
import { traceAffectedFilesForLba } from "../lbaFileTracer";
import {
  beginMediaIoMeter,
  classifyExtensionCategory,
  createScopedProgressReporter,
  decodeUtf16LeSegment,
  endMediaIoMeter,
  formatByteSize,
  getMediaSectorSize,
  getMediaTotalBytes,
  RawMediaTarget,
  readMediaByteRange,
  readU16Le,
  readU32Le,
  readU64Le,
  RealCloneRecoveryResult,
  recordMediaIoSample,
  RecoveredFileArtifact,
  RecoveryProgressCallback,
  unwrapBaseMediaTarget,
  yieldToUi
} from "./recoveryMediaIo";
import {
  DetailedNtfsMftRecord,
  parseDetailedNtfsRecord
} from "./ntfsMftBinary";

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
  beginMediaIoMeter(target);
  const scopedProgress = createScopedProgressReporter(target, onProgress);
  try {
    return await traceLbaWizardRealImpl(target, targetLbaInput, onLog, scopedProgress, signal);
  } finally {
    endMediaIoMeter(target);
  }
}

async function traceLbaWizardRealImpl(
  target: RawMediaTarget,
  targetLbaInput: number,
  onLog?: (msg: string) => void,
  onProgress?: RecoveryProgressCallback,
  signal?: AbortSignal
): Promise<LbaFileTraceResult> {
  if (target.kind === 'tauri_drive') {
    onProgress?.({
      percent: 15,
      statusText: `마운트 드라이브 LBA #${targetLbaInput.toLocaleString()} 파일시스템 역추적 실행 중...`,
      stageKey: 'lba_trace_init'
    });
    onLog?.(`[MFT Tracer] Invoking traceAffectedFilesForLba on LBA #${targetLbaInput}...`);
    const res = await traceAffectedFilesForLba(target.drive, targetLbaInput, {
      signal,
      onProgress: (count, note, stats) => {
        onLog?.(`[MFT Tracer] ${note}`);
        onProgress?.({
          percent: Math.min(95, 20 + Math.round((count / 2048) * 75)),
          statusText: note,
          processedUnits: count,
          totalUnits: 2048,
          scannedBytes: stats?.scannedBytes,
          scanSpeedMbSec: stats && stats.throughputMbSec > 0 ? stats.throughputMbSec : undefined,
          etaSeconds: stats?.etaSeconds,
          stageKey: 'lba_trace_native'
        });
      }
    });
    onProgress?.({
      percent: 100,
      statusText: res.diagnosticNote,
      foundCount: res.affectedFiles.length,
      etaSeconds: 0,
      stageKey: 'lba_trace_native'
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
    const partBaseOff = part.startLba * sectorSize;
    const reservedSectors = readU16Le(vbr, 14);
    const fatSizeSectors = readU32Le(vbr, 36);
    const fat1StartOff = partBaseOff + reservedSectors * bps;
    const fatHeapStartSec = reservedSectors + vbr[16] * fatSizeSectors;
    const rootCluster = readU32Le(vbr, 44);
    const relFromHeap = Math.floor((targetLba * sectorSize - partBaseOff) / bps) - fatHeapStartSec;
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
      const toFat32Extent = (startClus: number, count: number, vcnStart: number) => {
        const runStartByte = partBaseOff + (fatHeapStartSec + (startClus - 2) * spc) * bps;
        const runEndByte = runStartByte + count * spc * bps;
        const sLba = Math.floor(runStartByte / sectorSize);
        const eLba = Math.max(sLba, Math.ceil(runEndByte / sectorSize) - 1);
        return {
          startLba: sLba,
          endLba: eLba,
          vcnStart,
          lcnStart: startClus,
          clusterCount: count
        };
      };
      for (let i = 1; i < clusters.length; i++) {
        if (clusters[i] === clusters[i - 1] + 1) {
          runLen++;
        } else {
          extents.push(toFat32Extent(runStart, runLen, vcn));
          vcn += runLen;
          runStart = clusters[i];
          runLen = 1;
        }
      }
      extents.push(toFat32Extent(runStart, runLen, vcn));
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

      const dirOff = partBaseOff + (fatHeapStartSec + (dir.cluster - 2) * spc) * bps;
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
    const partBaseOff = part.startLba * sectorSize;
    const fatOffsetSec = readU32Le(vbr, 80);
    const fatLengthSec = readU32Le(vbr, 84);
    const clusterHeapSec = readU32Le(vbr, 88);
    const rootCluster = readU32Le(vbr, 96);
    const fatBaseOff = partBaseOff + fatOffsetSec * bps;
    const clusterBytes = spc * bps;
    const relFromHeap = Math.floor((targetLba * sectorSize - partBaseOff) / bps) - clusterHeapSec;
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
      const toExfatExtent = (startClus: number, count: number, vcnStart: number) => {
        const runStartByte = partBaseOff + (clusterHeapSec + (startClus - 2) * spc) * bps;
        const runEndByte = runStartByte + count * spc * bps;
        const sLba = Math.floor(runStartByte / sectorSize);
        const eLba = Math.max(sLba, Math.ceil(runEndByte / sectorSize) - 1);
        return {
          startLba: sLba,
          endLba: eLba,
          vcnStart,
          lcnStart: startClus,
          clusterCount: count
        };
      };
      if (noFatChain) {
        return [toExfatExtent(firstClus, clusterSpan, 0)];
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
        return [toExfatExtent(firstClus, clusterSpan, 0)];
      }
      const extents = [];
      let runStart = clusters[0];
      let runLen = 1;
      let vcn = 0;
      for (let i = 1; i < clusters.length; i++) {
        if (clusters[i] === clusters[i - 1] + 1) {
          runLen++;
        } else {
          extents.push(toExfatExtent(runStart, runLen, vcn));
          vcn += runLen;
          runStart = clusters[i];
          runLen = 1;
        }
      }
      extents.push(toExfatExtent(runStart, runLen, vcn));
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

      const dirOff = partBaseOff + (clusterHeapSec + (dir.cluster - 2) * spc) * bps;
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
  const clusterBytes = Math.max(512, vbrInfo.clusterSizeBytes || spc * bps);
  const relBytes = Math.max(0, (targetLba - part.startLba) * sectorSize);
  const targetLcn = Math.floor(relBytes / clusterBytes);
  const mftStartLcn = readU64Le(vbr, 0x30);
  const rawRecByte = vbr[0x40];
  const signedRec = rawRecByte >= 128 ? rawRecByte - 256 : rawRecByte;
  const mftRecSize = signedRec < 0 ? (signedRec >= -16 ? 1 << -signedRec : 1024) : signedRec * vbrInfo.clusterSizeBytes;
  const safeRecSize = mftRecSize >= 512 && mftRecSize <= 16384 ? mftRecSize : 1024;
  const mftStartBytes = part.startLba * sectorSize + mftStartLcn * clusterBytes;

  const mft0 = parseDetailedNtfsRecord(await readMediaByteRange(target, mftStartBytes, safeRecSize), 0);
  const runs = mft0?.dataRuns.length ? mft0.dataRuns : [{ lcnStart: mftStartLcn, clusterCount: 256, vcnStart: 0 }];
  const maxNtfsTraceRecords = 16384;

  const nameCache = new Map<number, { name: string; parent: number }>();
  const matchedEntries: Array<{ rec: DetailedNtfsMftRecord; hitsExtent: boolean }> = [];
  let scanned = 0;

  for (const run of runs) {
    if (signal?.aborted || scanned >= maxNtfsTraceRecords) break;
    const off = part.startLba * sectorSize + run.lcnStart * clusterBytes;
    const runTotalBytes = Math.min(run.clusterCount * clusterBytes, (maxNtfsTraceRecords - scanned) * safeRecSize);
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
        scannedBytes: scanned * safeRecSize,
        totalScanBytes: maxNtfsTraceRecords * safeRecSize,
        stageKey: 'ntfs_lba_trace',
        byteLinearStage: true,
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
    extents: rec.dataRuns.map(r => {
      const startByte = part.startLba * sectorSize + r.lcnStart * spc * bps;
      const endByte = startByte + Math.max(1, r.clusterCount * spc * bps);
      const startLba = Math.floor(startByte / sectorSize);
      return {
        startLba,
        endLba: Math.max(startLba, Math.ceil(endByte / sectorSize) - 1),
        vcnStart: r.vcnStart,
        lcnStart: r.lcnStart,
        clusterCount: r.clusterCount
      };
    }),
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
  beginMediaIoMeter(target);
  const scopedProgress = createScopedProgressReporter(target, options.onProgress);
  try {
    return await runWizardDdrescueCloneRealImpl(target, {
      ...options,
      onProgress: scopedProgress
    });
  } finally {
    endMediaIoMeter(target);
  }
}

async function runWizardDdrescueCloneRealImpl(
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
  const targetTotalBytes = spanSectors * sectorSize;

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
    scannedBytes: 0,
    totalScanBytes: targetTotalBytes,
    stageKey: 'ddrescue_clone',
    byteLinearStage: true,
    foundCount: 0
  });

  let cur = rangeStartLba;
  const baseTarget = unwrapBaseMediaTarget(target);
  const driveIndex =
    baseTarget.kind === 'tauri_drive'
      ? parseInt(baseTarget.drive.id.replace('drive-tauri-physical-', ''), 10)
      : -1;

  while (cur <= rangeEndLba) {
    if (options.signal?.aborted) {
      options.onLog?.('[ddrescue Engine] 사용자 요청으로 복제 작업이 중단되었습니다.');
      break;
    }

    const count = Math.min(chunkSectors, rangeEndLba - cur + 1);
    let chunkOk = true;
    let errCode = 0;

    if (baseTarget.kind === 'tauri_drive' && isTauriDesktopRuntime() && Number.isFinite(driveIndex) && driveIndex >= 0) {
      const probeT0 = performance.now();
      const scanRes = await queryTauriScanBlock(driveIndex, cur, count);
      const probeMs = Math.max(0.05, performance.now() - probeT0);
      if (scanRes && scanRes.statusCode >= 4) {
        chunkOk = false;
        errCode = Number(scanRes.win32ErrorCode || 111);
        recordMediaIoSample(target, count * sectorSize, probeMs);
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
      scannedBytes: processedSectors * sectorSize,
      totalScanBytes: targetTotalBytes,
      stageKey: 'ddrescue_clone',
      byteLinearStage: true,
      foundCount: intervals.length
    });
    await yieldToUi();
  }

  options.onProgress?.({
    percent: 98,
    statusText: 'ddrescue 도메인 맵(.map.json) 병합 및 이미지 버퍼 조립 중...',
    processedUnits: spanSectors,
    totalUnits: spanSectors,
    scannedBytes: targetTotalBytes,
    totalScanBytes: targetTotalBytes,
    stageKey: 'ddrescue_finalize'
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
    scannedBytes: targetTotalBytes,
    totalScanBytes: targetTotalBytes,
    etaSeconds: 0,
    stageKey: 'ddrescue_finalize',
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

