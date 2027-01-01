/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Apple HFS+ / HFSX Catalog B-Tree Deleted & Intact File Scanner
 */

import {
  classifyExtensionCategory,
  formatByteSize,
  matchesCategoryFilter,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Be,
  readU32Be,
  readU64Be,
  streamByteSpansFaultTolerant,
  yieldToUi
} from '../recoveryMediaIo';
import { findBadSectorOverlap, formatCollisionLabel } from './scannerHelpers';
import type { FilesystemPartitionScanContext } from './scannerTypes';

const HFS_EPOCH_OFFSET_SEC = 2082844800; // 1904-01-01 to 1970-01-01

function decodeUtf16Be(buf: Uint8Array, offset: number, charLen: number): string {
  let out = '';
  const maxChars = Math.min(charLen, Math.floor(Math.max(0, buf.length - offset) / 2));
  for (let i = 0; i < maxChars; i++) {
    const code = readU16Be(buf, offset + i * 2);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function macSecToIso(sec: number): string | undefined {
  if (!sec || sec <= HFS_EPOCH_OFFSET_SEC) return undefined;
  const ms = (sec - HFS_EPOCH_OFFSET_SEC) * 1000;
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}

export async function scanHfsPlusPartitionDeletedFiles(ctx: FilesystemPartitionScanContext): Promise<void> {
  const {
    target,
    part,
    sectorSize,
    totalBytes,
    filter,
    options,
    recovered,
    discoveredOffsets,
    activeFilesPerFsCap,
    upsertStageCoverage,
    buildCoverageReport,
    emitProgressWithLiveFiles
  } = ctx;

  const partBase = part.startLba * sectorSize;
  if (partBase + 1536 > totalBytes) return;

  const vh = await readMediaByteRange(target, partBase + 1024, 512);
  if (vh.length < 512) return;
  const sig = readU16Be(vh, 0);
  const ver = readU16Be(vh, 2);
  if (!((sig === 0x482b && ver === 4) || (sig === 0x4858 && ver === 5))) return;

  const fsLabel = sig === 0x4858 ? 'HFS+' : 'HFS+';
  ctx.setDetectedFs(fsLabel);

  const blockSize = readU32Be(vh, 40) || 4096;
  const totalBlocks = readU32Be(vh, 44);
  const catLogicalSize = readU64Be(vh, 272);
  const catExtents: Array<{ startBlock: number; blockCount: number }> = [];
  for (let i = 0; i < 8; i++) {
    const startBlock = readU32Be(vh, 272 + 16 + i * 8);
    const blockCount = readU32Be(vh, 272 + 16 + i * 8 + 4);
    if (blockCount > 0 && startBlock < totalBlocks) {
      catExtents.push({ startBlock, blockCount });
    }
  }
  if (catExtents.length === 0) return;

  options.onLog?.(
    `[Apple ${sig === 0x4858 ? 'HFSX' : 'HFS+'}] Volume Header at LBA #${part.startLba.toLocaleString()} (blockSize=${blockSize}B, catalogSize=${formatByteSize(catLogicalSize)})...`
  );

  // Read Catalog File up to 16MB budget sequentially from extents
  const readCatalogBytes = async (logicalOff: number, length: number): Promise<Uint8Array> => {
    const out = new Uint8Array(length);
    let outPos = 0;
    let remaining = length;
    let targetOff = logicalOff;
    let extBaseLogical = 0;
    for (const ext of catExtents) {
      const extBytes = ext.blockCount * blockSize;
      if (targetOff < extBaseLogical + extBytes) {
        const offInExt = targetOff - extBaseLogical;
        const take = Math.min(remaining, extBytes - offInExt);
        const diskOff = partBase + ext.startBlock * blockSize + offInExt;
        if (diskOff + take <= totalBytes) {
          const chunk = await readMediaByteRange(target, diskOff, take);
          out.set(chunk.subarray(0, take), outPos);
        }
        outPos += take;
        targetOff += take;
        remaining -= take;
        if (remaining <= 0) break;
      }
      extBaseLogical += extBytes;
    }
    return out;
  };

  const hdrNodeHead = await readCatalogBytes(0, 512);
  if (hdrNodeHead.length < 36 || hdrNodeHead[8] !== 1) return;
  const firstLeafNode = readU32Be(hdrNodeHead, 14 + 10);
  const totalNodes = readU32Be(hdrNodeHead, 14 + 22) || Math.floor(catLogicalSize / 4096);
  const nodeSize = readU16Be(hdrNodeHead, 14 + 18) || 4096;
  if (nodeSize < 512 || nodeSize > 32768) return;

  const folders = new Map<number, { name: string; parentId: number }>();
  interface HfsFileRec {
    fileId: number;
    parentId: number;
    name: string;
    sizeBytes: number;
    modifiedIso?: string;
    extents: Array<{ startBlock: number; blockCount: number }>;
  }
  const files: HfsFileRec[] = [];

  let nodeIdx = firstLeafNode;
  const maxNodes = Math.min(totalNodes || 4096, 4096);
  const visitedNodes = new Set<number>();
  let scannedNodes = 0;

  while (nodeIdx !== 0 && !visitedNodes.has(nodeIdx) && scannedNodes < maxNodes && !options.signal?.aborted) {
    visitedNodes.add(nodeIdx);
    const nodeBuf = await readCatalogBytes(nodeIdx * nodeSize, nodeSize);
    if (nodeBuf.length < nodeSize) break;
    scannedNodes++;
    ctx.addEntriesScanned(1);

    const fLink = readU32Be(nodeBuf, 0);
    const kind = nodeBuf[8];
    const numRecords = readU16Be(nodeBuf, 10);

    if (kind === 0xff && numRecords > 0 && numRecords < 1024) {
      for (let r = 0; r < numRecords; r++) {
        const ptrPos = nodeSize - 2 * (r + 1);
        if (ptrPos < 14) break;
        const recOff = readU16Be(nodeBuf, ptrPos);
        if (recOff < 14 || recOff + 10 > ptrPos) continue;

        const keyLen = readU16Be(nodeBuf, recOff);
        if (keyLen < 6 || recOff + 2 + keyLen + 4 > ptrPos) continue;
        const parentId = readU32Be(nodeBuf, recOff + 2);
        const nameCharLen = readU16Be(nodeBuf, recOff + 6);
        const name = decodeUtf16Be(nodeBuf, recOff + 8, nameCharLen);

        let dataOff = recOff + 2 + keyLen;
        if ((dataOff & 1) !== 0) dataOff++;
        if (dataOff + 12 > ptrPos) continue;

        const recType = readU16Be(nodeBuf, dataOff);
        if (recType === 0x0001) {
          const folderId = readU32Be(nodeBuf, dataOff + 8);
          if (name) folders.set(folderId, { name, parentId });
        } else if (recType === 0x0002 && dataOff + 168 <= ptrPos) {
          const fileId = readU32Be(nodeBuf, dataOff + 8);
          const modSec = readU32Be(nodeBuf, dataOff + 16);
          const forkOff = dataOff + 88;
          const logicalSize = readU64Be(nodeBuf, forkOff);
          const fileExtents: Array<{ startBlock: number; blockCount: number }> = [];
          for (let e = 0; e < 8; e++) {
            const sb = readU32Be(nodeBuf, forkOff + 16 + e * 8);
            const bc = readU32Be(nodeBuf, forkOff + 16 + e * 8 + 4);
            if (bc > 0 && sb < totalBlocks) fileExtents.push({ startBlock: sb, blockCount: bc });
          }
          if (name && logicalSize > 0 && fileExtents.length > 0 && files.length < activeFilesPerFsCap) {
            files.push({
              fileId,
              parentId,
              name,
              sizeBytes: logicalSize,
              modifiedIso: macSecToIso(modSec),
              extents: fileExtents
            });
          }
        }
      }
    }

    nodeIdx = fLink;
    if (scannedNodes % 32 === 0) await yieldToUi();
  }

  const resolveHfsPath = (parentId: number, name: string): { path: string; inTrash: boolean } => {
    const segs: string[] = [name];
    let cur = parentId;
    const seen = new Set<number>();
    let inTrash = false;
    while (cur > 2 && !seen.has(cur) && segs.length < 16) {
      seen.add(cur);
      const f = folders.get(cur);
      if (!f) break;
      if (f.name === '.Trashes' || f.name.startsWith('.Trash')) inTrash = true;
      segs.unshift(f.name);
      cur = f.parentId;
    }
    return { path: `/${segs.join('/')}`, inTrash };
  };

  for (const f of files) {
    const ext = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : 'bin';
    const category = classifyExtensionCategory(ext);
    if (!matchesCategoryFilter(category, filter)) continue;

    const firstByteOff = partBase + f.extents[0].startBlock * blockSize;
    if (discoveredOffsets.has(firstByteOff)) continue;
    discoveredOffsets.add(firstByteOff);

    const { path: fullPath, inTrash } = resolveHfsPath(f.parentId, f.name);
    const lbaRanges = f.extents.map(e => {
      const startByte = partBase + e.startBlock * blockSize;
      const startLba = Math.floor(startByte / sectorSize);
      return { startLba, endLba: Math.max(startLba, Math.ceil((startByte + Math.max(1, e.blockCount * blockSize)) / sectorSize) - 1) };
    });
    const badOverlap = findBadSectorOverlap(lbaRanges, options.badSectorRanges);
    const spans = f.extents.map(e => ({
      byteOffset: partBase + e.startBlock * blockSize,
      byteLength: e.blockCount * blockSize
    }));

    recovered.push({
      id: `hfsplus-${f.fileId}-${firstByteOff}`,
      name: f.name,
      extension: ext,
      category,
      sizeBytes: f.sizeBytes,
      sizeFormatted: formatByteSize(f.sizeBytes),
      path: fullPath,
      offsetBytes: firstByteOff,
      startLba: lbaRanges[0].startLba,
      confidencePct: badOverlap.overlaps ? 78 : inTrash ? 95 : 99,
      status: inTrash
        ? 'Deleted (.Trashes Recovered)'
        : badOverlap.overlaps
        ? `Partial (Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0})`
        : 'Intact (HFS+ Catalog)',
      entryStatus: inTrash ? 'deleted' : 'existing',
      sourceMethod: inTrash ? 'HFS+ Catalog B-Tree (.Trashes)' : 'HFS+ Catalog B-Tree',
      modifiedTimestampIso: f.modifiedIso,
      collisionState: badOverlap.overlaps ? 'bad_sector_overlap' : 'intact',
      conflictingOwnerHint: badOverlap.overlaps
        ? `Overlaps Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0}`
        : formatCollisionLabel('intact', 0),
      zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
      extractPayload: async () => {
        let rem = Math.min(f.sizeBytes, 64 * 1024 * 1024);
        const chunks: Uint8Array[] = [];
        for (const sp of spans) {
          if (rem <= 0) break;
          const take = Math.min(rem, sp.byteLength);
          const ft = await readFaultTolerantRange(target, sp.byteOffset, take, options.badSectorRanges);
          chunks.push(ft.bytes);
          rem -= take;
        }
        const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
        let p = 0;
        for (const c of chunks) {
          out.set(c, p);
          p += c.length;
        }
        return out;
      },
      streamExtractPayload: (onChunk, streamOpts) =>
        streamByteSpansFaultTolerant(target, spans, f.sizeBytes, options.badSectorRanges, onChunk, streamOpts)
    });
  }

  upsertStageCoverage({
    stage: 'dir_tree',
    labelKo: 'Apple HFS+ Catalog B-Tree',
    labelEn: 'Apple HFS+ Catalog B-Tree',
    scanned: scannedNodes,
    totalEstimated: Math.max(scannedNodes, totalNodes || scannedNodes),
    coveragePct: totalNodes > 0 ? Math.min(100, Math.round((scannedNodes / totalNodes) * 100)) : 100,
    truncated: totalNodes > maxNodes,
    skippedCount: Math.max(0, (totalNodes || scannedNodes) - scannedNodes),
    capLimit: maxNodes
  });

  emitProgressWithLiveFiles(
    80,
    `Apple HFS+ 카탈로그 분석 완료 (${files.length}개 파일 식별)`,
    scannedNodes,
    Math.max(scannedNodes, totalNodes || scannedNodes),
    true,
    { coverageReport: buildCoverageReport() }
  );
}
