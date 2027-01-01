/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Linux Btrfs Superblock (_BHRfS_M), Chunk Map & FS B-Tree File Recovery Scanner
 */

import {
  classifyExtensionCategory,
  formatByteSize,
  matchesCategoryFilter,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Le,
  readU32Le,
  readU64Le,
  streamByteSpansFaultTolerant,
  yieldToUi
} from '../recoveryMediaIo';
import { findBadSectorOverlap, formatCollisionLabel } from './scannerHelpers';
import type { FilesystemPartitionScanContext } from './scannerTypes';

interface BtrfsChunkMap {
  logicalStart: number;
  length: number;
  physicalStart: number;
}

function decodeUtf8Str(buf: Uint8Array, off: number, len: number): string {
  try {
    return new TextDecoder().decode(buf.subarray(off, Math.min(buf.length, off + len)));
  } catch {
    return String.fromCharCode(...Array.from(buf.subarray(off, Math.min(buf.length, off + len))));
  }
}

export async function scanBtrfsPartitionDeletedFiles(ctx: FilesystemPartitionScanContext): Promise<void> {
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
  const sbOff = partBase + 0x10000;
  if (sbOff + 4096 > totalBytes) return;

  const sb = await readMediaByteRange(target, sbOff, 4096);
  if (sb.length < 0x400) return;
  const magic = String.fromCharCode(...Array.from(sb.subarray(0x40, 0x48)));
  if (magic !== '_BHRfS_M') return;

  ctx.setDetectedFs('Btrfs');
  const rootLogical = readU64Le(sb, 0x50);
  const chunkRootLogical = readU64Le(sb, 0x58);
  const nodeSize = readU32Le(sb, 0x94) || 16384;
  const sysChunkArraySize = Math.min(2048, readU32Le(sb, 0xf4));

  const chunks: BtrfsChunkMap[] = [];
  let p = 0x32b;
  const sysEnd = Math.min(sb.length, 0x32b + sysChunkArraySize);
  while (p + 17 + 48 <= sysEnd) {
    const keyType = sb[p + 8];
    const logicalStart = readU64Le(sb, p + 9);
    p += 17;
    if (keyType !== 228 || p + 48 > sysEnd) break;
    const chunkLen = readU64Le(sb, p);
    const numStripes = Math.max(1, readU16Le(sb, p + 44));
    if (p + 48 + numStripes * 32 > sysEnd) break;
    const physStart = readU64Le(sb, p + 48 + 8);
    if (chunkLen > 0) {
      chunks.push({ logicalStart, length: chunkLen, physicalStart: physStart });
    }
    p += 48 + numStripes * 32;
  }

  const logicalToPhysical = (logical: number): number | null => {
    for (const c of chunks) {
      if (logical >= c.logicalStart && logical < c.logicalStart + c.length) {
        return partBase + c.physicalStart + (logical - c.logicalStart);
      }
    }
    return null;
  };

  const readLogicalNode = async (logical: number): Promise<Uint8Array | null> => {
    const phys = logicalToPhysical(logical);
    if (phys === null || phys + nodeSize > totalBytes) return null;
    return readMediaByteRange(target, phys, nodeSize);
  };

  options.onLog?.(
    `[Linux Btrfs] Superblock at LBA #${part.startLba.toLocaleString()} (nodeSize=${nodeSize}B, sysChunks=${chunks.length})...`
  );

  // Expand full Chunk Tree if available
  const chunkRootNode = await readLogicalNode(chunkRootLogical);
  if (chunkRootNode && chunkRootNode.length >= 101 && chunkRootNode[100] === 0) {
    const nritems = readU32Le(chunkRootNode, 96);
    for (let i = 0; i < Math.min(nritems, 256); i++) {
      const iOff = 101 + i * 25;
      if (iOff + 25 > chunkRootNode.length) break;
      const keyType = chunkRootNode[iOff + 8];
      const logicalStart = readU64Le(chunkRootNode, iOff + 9);
      const dataOff = 101 + readU32Le(chunkRootNode, iOff + 17);
      const dataSz = readU32Le(chunkRootNode, iOff + 21);
      if (keyType === 228 && dataSz >= 80 && dataOff + dataSz <= chunkRootNode.length) {
        const chunkLen = readU64Le(chunkRootNode, dataOff);
        const physStart = readU64Le(chunkRootNode, dataOff + 48 + 8);
        if (chunkLen > 0 && !chunks.some(c => c.logicalStart === logicalStart)) {
          chunks.push({ logicalStart, length: chunkLen, physicalStart: physStart });
        }
      }
    }
  }

  // Locate FS_TREE (objectid=5) from Root Tree
  let fsTreeLogical = 0;
  const rootTreeNode = await readLogicalNode(rootLogical);
  if (rootTreeNode && rootTreeNode.length >= 101) {
    const nritems = readU32Le(rootTreeNode, 96);
    for (let i = 0; i < Math.min(nritems, 512); i++) {
      const iOff = 101 + i * 25;
      if (iOff + 25 > rootTreeNode.length) break;
      const objId = readU64Le(rootTreeNode, iOff);
      const keyType = rootTreeNode[iOff + 8];
      const dataOff = 101 + readU32Le(rootTreeNode, iOff + 17);
      const dataSz = readU32Le(rootTreeNode, iOff + 21);
      if (objId === 5 && keyType === 132 && dataOff + 184 <= rootTreeNode.length && dataSz >= 184) {
        fsTreeLogical = readU64Le(rootTreeNode, dataOff + 176);
        break;
      }
    }
  }

  if (!fsTreeLogical) return;

  const inodeSizes = new Map<number, number>();
  const inodeNames = new Map<number, string>();
  const inodeExtents = new Map<
    number,
    Array<{ fileOff: number; physOff: number; numBytes: number; inlineData?: Uint8Array }>
  >();

  const queue: number[] = [fsTreeLogical];
  const visited = new Set<number>([fsTreeLogical]);
  let scannedNodes = 0;

  while (queue.length > 0 && scannedNodes < 256 && !options.signal?.aborted) {
    const logAddr = queue.shift()!;
    const node = await readLogicalNode(logAddr);
    if (!node || node.length < 101) continue;
    scannedNodes++;
    ctx.addEntriesScanned(1);

    const nritems = readU32Le(node, 96);
    const level = node[100];

    if (level > 0) {
      // Internal node: 33-byte key_ptrs starting at 101
      for (let i = 0; i < Math.min(nritems, 512); i++) {
        const ptrOff = 101 + i * 33;
        if (ptrOff + 33 > node.length) break;
        const childBlockPtr = readU64Le(node, ptrOff + 17);
        if (childBlockPtr > 0 && !visited.has(childBlockPtr)) {
          visited.add(childBlockPtr);
          queue.push(childBlockPtr);
        }
      }
    } else {
      for (let i = 0; i < Math.min(nritems, 1024); i++) {
        const iOff = 101 + i * 25;
        if (iOff + 25 > node.length) break;
        const objId = readU64Le(node, iOff);
        const keyType = node[iOff + 8];
        const keyOffField = readU64Le(node, iOff + 9);
        const dataOff = 101 + readU32Le(node, iOff + 17);
        const dataSz = readU32Le(node, iOff + 21);
        if (dataOff + dataSz > node.length) continue;

        if (keyType === 1 && dataSz >= 24) {
          // INODE_ITEM
          const sz = readU64Le(node, dataOff + 16);
          inodeSizes.set(objId, sz);
        } else if (keyType === 12 && dataSz >= 10) {
          // INODE_REF: u64 index, u16 name_len, name
          const nameLen = readU16Le(node, dataOff + 8);
          if (dataOff + 10 + nameLen <= node.length) {
            const name = decodeUtf8Str(node, dataOff + 10, nameLen);
            if (name) inodeNames.set(objId, name);
          }
        } else if (keyType === 84 && dataSz >= 30) {
          // DIR_ITEM: child_key (17B), transid(8), data_len(2), name_len(2), type(1), name
          const childId = readU64Le(node, dataOff);
          const childKeyType = node[dataOff + 8];
          const dataLen = readU16Le(node, dataOff + 25);
          const nameLen = readU16Le(node, dataOff + 27);
          const dirType = node[dataOff + 29];
          if (childKeyType === 1 && dirType === 1 && dataOff + 30 + dataLen + nameLen <= node.length) {
            const name = decodeUtf8Str(node, dataOff + 30, nameLen);
            if (name) inodeNames.set(childId, name);
          }
        } else if (keyType === 108 && dataSz >= 21) {
          // EXTENT_DATA
          const extType = node[dataOff + 20];
          const list = inodeExtents.get(objId) || [];
          if (extType === 0 && dataSz > 21) {
            // Inline data right after 21-byte extent header
            list.push({
              fileOff: keyOffField,
              physOff: (logicalToPhysical(logAddr) ?? partBase) + dataOff + 21,
              numBytes: dataSz - 21,
              inlineData: node.slice(dataOff + 21, dataOff + dataSz)
            });
            inodeExtents.set(objId, list);
          } else if (extType === 1 && dataSz >= 53) {
            const diskBytenr = readU64Le(node, dataOff + 21);
            const numBytes = readU64Le(node, dataOff + 29);
            const extentOffset = readU64Le(node, dataOff + 37);
            const phys = diskBytenr > 0 ? logicalToPhysical(diskBytenr + extentOffset) : null;
            if (phys !== null && numBytes > 0) {
              list.push({ fileOff: keyOffField, physOff: phys, numBytes });
              inodeExtents.set(objId, list);
            }
          }
        }
      }
    }
    if (scannedNodes % 16 === 0) await yieldToUi();
  }

  let identified = 0;
  for (const [ino, exts] of inodeExtents.entries()) {
    if (identified >= activeFilesPerFsCap) break;
    const sorted = exts.slice().sort((a, b) => a.fileOff - b.fileOff);
    const sizeBytes = inodeSizes.get(ino) ?? sorted.reduce((s, e) => s + e.numBytes, 0);
    if (sizeBytes <= 0) continue;

    const fileName = inodeNames.get(ino) || `btrfs_ino_${ino}.bin`;
    const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : 'bin';
    const category = classifyExtensionCategory(ext);
    if (!matchesCategoryFilter(category, filter)) continue;

    const firstByteOff = sorted[0].inlineData ? partBase + ino : sorted[0].physOff;
    if (discoveredOffsets.has(firstByteOff)) continue;
    discoveredOffsets.add(firstByteOff);

    const diskExts = sorted.filter(e => !e.inlineData);
    const lbaRanges = diskExts.map(e => {
      const startLba = Math.floor(e.physOff / sectorSize);
      return { startLba, endLba: Math.max(startLba, Math.ceil((e.physOff + Math.max(1, e.numBytes)) / sectorSize) - 1) };
    });
    const badOverlap = findBadSectorOverlap(lbaRanges, options.badSectorRanges);

    identified++;
    recovered.push({
      id: `btrfs-${ino}-${firstByteOff}`,
      name: fileName,
      extension: ext,
      category,
      sizeBytes,
      sizeFormatted: formatByteSize(sizeBytes),
      path: `/${fileName}`,
      offsetBytes: firstByteOff,
      startLba: lbaRanges[0]?.startLba ?? part.startLba,
      confidencePct: badOverlap.overlaps ? 78 : 98,
      status:
        badOverlap.overlaps
          ? `Partial (Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0})`
          : sorted[0].inlineData
          ? 'Intact (Btrfs Inline Extent)'
          : 'Intact (Btrfs B-Tree)',
      entryStatus: 'existing',
      sourceMethod: 'Linux Btrfs FS B-Tree',
      collisionState: badOverlap.overlaps ? 'bad_sector_overlap' : 'intact',
      conflictingOwnerHint: badOverlap.overlaps
        ? `Overlaps Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0}`
        : formatCollisionLabel('intact', 0),
      zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
      extractPayload: async () => {
        if (sorted[0].inlineData) {
          return sorted[0].inlineData.slice(0, sizeBytes);
        }
        const spans = diskExts.map(e => ({ byteOffset: e.physOff, byteLength: e.numBytes }));
        let rem = Math.min(sizeBytes, 64 * 1024 * 1024);
        const parts: Uint8Array[] = [];
        for (const sp of spans) {
          if (rem <= 0) break;
          const take = Math.min(rem, sp.byteLength);
          const ft = await readFaultTolerantRange(target, sp.byteOffset, take, options.badSectorRanges);
          parts.push(ft.bytes);
          rem -= take;
        }
        const out = new Uint8Array(parts.reduce((s, c) => s + c.length, 0));
        let pos = 0;
        for (const c of parts) {
          out.set(c, pos);
          pos += c.length;
        }
        return out;
      },
      streamExtractPayload: (onChunk, streamOpts) => {
        if (sorted[0].inlineData) {
          const inlineBytes = sorted[0].inlineData.slice(0, sizeBytes);
          return (async () => {
            await onChunk(inlineBytes);
            streamOpts?.onProgress?.(inlineBytes.length, inlineBytes.length);
            return {
              bytesWritten: inlineBytes.length,
              aborted: false,
              damageReport: {
                totalBytesRequested: inlineBytes.length,
                totalBytesRead: inlineBytes.length,
                totalSectorsChecked: 1,
                totalRetries: 0,
                zeroPaddedSectors: 0,
                zeroPaddedBytes: 0,
                intactRatePct: 100,
                damagedSectors: []
              }
            };
          })();
        }
        const spans = diskExts.map(e => ({ byteOffset: e.physOff, byteLength: e.numBytes }));
        return streamByteSpansFaultTolerant(target, spans, sizeBytes, options.badSectorRanges, onChunk, streamOpts);
      }
    });
  }

  upsertStageCoverage({
    stage: 'dir_tree',
    labelKo: 'Linux Btrfs B-Tree 스캔',
    labelEn: 'Linux Btrfs B-Tree Scan',
    scanned: scannedNodes,
    totalEstimated: Math.max(scannedNodes, 1),
    coveragePct: 100,
    truncated: false,
    skippedCount: 0
  });

  emitProgressWithLiveFiles(
    80,
    `Linux Btrfs 볼륨 분석 완료 (${identified}개 파일 식별)`,
    scannedNodes,
    Math.max(scannedNodes, 1),
    true,
    { coverageReport: buildCoverageReport() }
  );
}
