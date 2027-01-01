/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Apple APFS Container (NXSB), OMAP, Volume (APSB) & FS B-Tree Scanner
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

function readU64LeBig(buf: Uint8Array, off: number): bigint {
  if (off + 7 >= buf.length) return 0n;
  return (BigInt(readU32Le(buf, off + 4)) << 32n) | BigInt(readU32Le(buf, off));
}

function decodeUtf8Clean(buf: Uint8Array, off: number, len: number): string {
  const slice = buf.subarray(off, Math.min(buf.length, off + len));
  const zero = slice.indexOf(0);
  const trimmed = zero >= 0 ? slice.subarray(0, zero) : slice;
  try {
    return new TextDecoder().decode(trimmed);
  } catch {
    return String.fromCharCode(...Array.from(trimmed));
  }
}

export async function scanApfsPartitionDeletedFiles(ctx: FilesystemPartitionScanContext): Promise<void> {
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
  if (partBase + 4096 > totalBytes) return;

  const nxsb = await readMediaByteRange(target, partBase, 4096);
  if (
    nxsb.length < 256 ||
    nxsb[32] !== 0x4e ||
    nxsb[33] !== 0x58 ||
    nxsb[34] !== 0x53 ||
    nxsb[35] !== 0x42
  ) {
    return;
  }

  ctx.setDetectedFs('APFS');
  const blockSize = readU32Le(nxsb, 36) || 4096;
  const blockCount = readU64Le(nxsb, 40);
  const containerOmapOid = readU64Le(nxsb, 160);
  const firstFsOid = readU64Le(nxsb, 184);

  options.onLog?.(
    `[Apple APFS] Container NXSB at LBA #${part.startLba.toLocaleString()} (blockSize=${blockSize}B, blocks=${blockCount.toLocaleString()}, omapOid=${containerOmapOid})...`
  );

  const readBlock = async (paddr: number): Promise<Uint8Array | null> => {
    if (paddr <= 0 || paddr >= blockCount) return null;
    const off = partBase + paddr * blockSize;
    if (off + blockSize > totalBytes) return null;
    return readMediaByteRange(target, off, blockSize);
  };

  // Parse B-tree node (returns array of { key, val })
  const parseBtreeNodeEntries = (node: Uint8Array): Array<{ key: Uint8Array; val: Uint8Array }> => {
    if (node.length < 56) return [];
    const flags = readU16Le(node, 32);
    const nkeys = readU32Le(node, 36);
    const tableOff = readU16Le(node, 40);
    const tableLen = readU16Le(node, 42);
    const isRoot = (flags & 0x01) !== 0;
    const isFixed = (flags & 0x04) !== 0;
    const tocBase = 56 + tableOff;
    const keyBase = 56 + tableOff + tableLen;
    const valEnd = node.length - (isRoot ? 40 : 0);
    const out: Array<{ key: Uint8Array; val: Uint8Array }> = [];

    for (let i = 0; i < nkeys && i < 4096; i++) {
      if (isFixed) {
        const tOff = tocBase + i * 4;
        if (tOff + 4 > node.length) break;
        const kOff = keyBase + readU16Le(node, tOff);
        const vOff = valEnd - readU16Le(node, tOff + 2);
        if (kOff < node.length && vOff >= 0 && vOff <= valEnd) {
          out.push({
            key: node.subarray(kOff, Math.min(node.length, kOff + 16)),
            val: node.subarray(vOff, Math.min(valEnd, vOff + 16))
          });
        }
      } else {
        const tOff = tocBase + i * 8;
        if (tOff + 8 > node.length) break;
        const kOff = keyBase + readU16Le(node, tOff);
        const kLen = readU16Le(node, tOff + 2);
        const vOff = valEnd - readU16Le(node, tOff + 4);
        const vLen = readU16Le(node, tOff + 6);
        if (kOff + kLen <= node.length && vOff >= 0 && vOff + vLen <= valEnd) {
          out.push({
            key: node.subarray(kOff, kOff + kLen),
            val: node.subarray(vOff, vOff + vLen)
          });
        }
      }
    }
    return out;
  };

  // Resolve virtual OID -> physical block via an OMAP B-tree
  const loadOmapLookup = async (omapPhysBlock: number): Promise<Map<number, number>> => {
    const map = new Map<number, number>();
    const omapHdr = await readBlock(omapPhysBlock);
    if (!omapHdr || omapHdr.length < 56) return map;
    const treeOid = readU64Le(omapHdr, 48);
    const rootNode = await readBlock(treeOid);
    if (!rootNode) return map;

    const queue: Uint8Array[] = [rootNode];
    const visited = new Set<number>([treeOid]);
    while (queue.length > 0 && visited.size < 256) {
      const node = queue.shift()!;
      const flags = readU16Le(node, 32);
      const isLeaf = (flags & 0x02) !== 0;
      const entries = parseBtreeNodeEntries(node);
      for (const { key, val } of entries) {
        if (key.length < 8 || val.length < 8) continue;
        if (isLeaf) {
          const oid = readU64Le(key, 0);
          const paddr = val.length >= 16 ? readU64Le(val, 8) : readU64Le(val, 0);
          if (oid > 0 && paddr > 0) map.set(oid, paddr);
        } else {
          const childBlk = readU64Le(val, 0);
          if (childBlk > 0 && !visited.has(childBlk)) {
            visited.add(childBlk);
            const child = await readBlock(childBlk);
            if (child) queue.push(child);
          }
        }
      }
    }
    return map;
  };

  const containerOmap = await loadOmapLookup(containerOmapOid);
  const apsbPaddr = containerOmap.get(firstFsOid);
  if (!apsbPaddr) return;

  const apsb = await readBlock(apsbPaddr);
  if (
    !apsb ||
    apsb.length < 256 ||
    apsb[32] !== 0x41 ||
    apsb[33] !== 0x50 ||
    apsb[34] !== 0x53 ||
    apsb[35] !== 0x42
  ) {
    return;
  }

  const fsFlags = readU32Le(apsb, 44);
  const isUnencrypted = (fsFlags & 0x01) !== 0;
  if (!isUnencrypted) {
    options.onLog?.(
      `[APFS Encrypted Volume · LBA #${part.startLba.toLocaleString()}] FileVault / APFS 암호화 볼륨이 감지되었습니다 (암호 키 잠금 해제 필요).`
    );
    upsertStageCoverage({
      stage: 'dir_tree',
      labelKo: 'Apple APFS 암호화 볼륨 감지',
      labelEn: 'Apple APFS Encrypted Volume Detected',
      scanned: 1,
      totalEstimated: 1,
      coveragePct: 100,
      truncated: false,
      skippedCount: 0
    });
    return;
  }

  const volOmapPhys = readU64Le(apsb, 128);
  const rootTreeOid = readU64Le(apsb, 136);
  const volOmap = await loadOmapLookup(volOmapPhys);
  const rootTreePaddr = volOmap.get(rootTreeOid) || rootTreeOid;
  const fsRootNode = await readBlock(rootTreePaddr);
  if (!fsRootNode) return;

  const dirs = new Map<number, { parentId: number; name: string }>();
  const files = new Map<number, { parentId: number; name: string; sizeBytes: number; mtimeIso?: string }>();
  const extentsByFileId = new Map<number, Array<{ logicalAddr: number; physBlock: number; byteLen: number }>>();

  const queue: Uint8Array[] = [fsRootNode];
  const visitedFs = new Set<number>([rootTreePaddr]);
  let scannedNodes = 0;

  while (queue.length > 0 && scannedNodes < 512 && !options.signal?.aborted) {
    const node = queue.shift()!;
    scannedNodes++;
    ctx.addEntriesScanned(1);
    const flags = readU16Le(node, 32);
    const isLeaf = (flags & 0x02) !== 0;
    const entries = parseBtreeNodeEntries(node);

    for (const { key, val } of entries) {
      if (key.length < 8) continue;
      if (!isLeaf) {
        if (val.length >= 8) {
          const childOid = readU64Le(val, 0);
          const childPaddr = volOmap.get(childOid) || childOid;
          if (childPaddr > 0 && !visitedFs.has(childPaddr)) {
            visitedFs.add(childPaddr);
            const child = await readBlock(childPaddr);
            if (child) queue.push(child);
          }
        }
        continue;
      }

      const idAndType = readU64LeBig(key, 0);
      const objId = Number(idAndType & 0x0fffffffffffffffn);
      const recType = Number(idAndType >> 60n);

      if (recType === 3 && val.length >= 48) {
        // APFS_TYPE_INODE
        const parentId = readU64Le(val, 0);
        const modNs = readU64LeBig(val, 32);
        const mode = val.length >= 74 ? readU16Le(val, 72) : 0;
        const isDir = (mode & 0xf000) === 0x4000;
        const modMs = modNs > 0n ? Number(modNs / 1000000n) : 0;
        const mtimeIso =
          modMs > 0 && modMs <= 4102444800000 && Number.isFinite(new Date(modMs).getTime())
            ? new Date(modMs).toISOString()
            : undefined;
        if (isDir) {
          const prev = dirs.get(objId);
          dirs.set(objId, { parentId, name: prev?.name || `dir_${objId}` });
        } else {
          const prev = files.get(objId);
          const size = val.length >= 96 ? readU64Le(val, 80) : prev?.sizeBytes || 0;
          files.set(objId, {
            parentId,
            name: prev?.name || `apfs_${objId}.bin`,
            sizeBytes: size,
            mtimeIso
          });
        }
      } else if (recType === 9 && key.length >= 13 && val.length >= 8) {
        // APFS_TYPE_DIR_REC
        const nameLen = readU32Le(key, 8) & 0x3ff;
        const fileName = decodeUtf8Clean(key, 12, nameLen);
        const targetId = readU64Le(val, 0);
        if (fileName) {
          const existingFile = files.get(targetId);
          if (existingFile) {
            existingFile.name = fileName;
            existingFile.parentId = objId;
          } else {
            files.set(targetId, { parentId: objId, name: fileName, sizeBytes: 0 });
          }
        }
      } else if (recType === 8 && key.length >= 16 && val.length >= 16) {
        // APFS_TYPE_FILE_EXTENT
        const logicalAddr = readU64Le(key, 8);
        const lenAndFlags = readU64LeBig(val, 0);
        const byteLen = Number(lenAndFlags & 0x00ffffffffffffffn);
        const physBlock = readU64Le(val, 8);
        if (byteLen > 0 && physBlock > 0 && physBlock < blockCount) {
          const list = extentsByFileId.get(objId) || [];
          list.push({ logicalAddr, physBlock, byteLen });
          extentsByFileId.set(objId, list);
        }
      }
    }
    if (scannedNodes % 24 === 0) await yieldToUi();
  }

  const resolveApfsPath = (parentId: number, name: string): { path: string; inTrash: boolean } => {
    const segs: string[] = [name];
    let cur = parentId;
    const seen = new Set<number>();
    let inTrash = false;
    while (cur > 2 && !seen.has(cur) && segs.length < 16) {
      seen.add(cur);
      const d = dirs.get(cur);
      if (!d) break;
      if (d.name === '.Trash' || d.name === '.Trashes') inTrash = true;
      segs.unshift(d.name);
      cur = d.parentId;
    }
    return { path: `/${segs.join('/')}`, inTrash };
  };

  let identified = 0;
  for (const [fileId, f] of files.entries()) {
    if (identified >= activeFilesPerFsCap) break;
    const exts = (extentsByFileId.get(fileId) || []).sort((a, b) => a.logicalAddr - b.logicalAddr);
    if (exts.length === 0) continue;
    const totalSize = f.sizeBytes > 0 ? f.sizeBytes : exts.reduce((s, e) => s + e.byteLen, 0);
    if (totalSize <= 0) continue;

    const ext = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : 'bin';
    const category = classifyExtensionCategory(ext);
    if (!matchesCategoryFilter(category, filter)) continue;

    const firstByteOff = partBase + exts[0].physBlock * blockSize;
    if (discoveredOffsets.has(firstByteOff)) continue;
    discoveredOffsets.add(firstByteOff);

    const { path: fullPath, inTrash } = resolveApfsPath(f.parentId, f.name);
    const lbaRanges = exts.map(e => {
      const startByte = partBase + e.physBlock * blockSize;
      const startLba = Math.floor(startByte / sectorSize);
      return { startLba, endLba: Math.max(startLba, Math.ceil((startByte + Math.max(1, e.byteLen)) / sectorSize) - 1) };
    });
    const badOverlap = findBadSectorOverlap(lbaRanges, options.badSectorRanges);
    const spans = exts.map(e => ({
      byteOffset: partBase + e.physBlock * blockSize,
      byteLength: e.byteLen
    }));

    identified++;
    recovered.push({
      id: `apfs-${fileId}-${firstByteOff}`,
      name: f.name,
      extension: ext,
      category,
      sizeBytes: totalSize,
      sizeFormatted: formatByteSize(totalSize),
      path: fullPath,
      offsetBytes: firstByteOff,
      startLba: lbaRanges[0].startLba,
      confidencePct: badOverlap.overlaps ? 78 : inTrash ? 95 : 98,
      status: inTrash
        ? 'Deleted (.Trash Recovered)'
        : badOverlap.overlaps
        ? `Partial (Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0})`
        : 'Intact (APFS B-Tree)',
      entryStatus: inTrash ? 'deleted' : 'existing',
      sourceMethod: inTrash ? 'APFS FS B-Tree (.Trash)' : 'APFS FS B-Tree',
      modifiedTimestampIso: f.mtimeIso,
      collisionState: badOverlap.overlaps ? 'bad_sector_overlap' : 'intact',
      conflictingOwnerHint: badOverlap.overlaps
        ? `Overlaps Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0}`
        : formatCollisionLabel('intact', 0),
      zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
      extractPayload: async () => {
        let rem = Math.min(totalSize, 64 * 1024 * 1024);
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
        streamByteSpansFaultTolerant(target, spans, totalSize, options.badSectorRanges, onChunk, streamOpts)
    });
  }

  upsertStageCoverage({
    stage: 'dir_tree',
    labelKo: 'Apple APFS B-Tree 스캔',
    labelEn: 'Apple APFS B-Tree Scan',
    scanned: scannedNodes,
    totalEstimated: Math.max(scannedNodes, 1),
    coveragePct: 100,
    truncated: false,
    skippedCount: 0
  });

  emitProgressWithLiveFiles(
    80,
    `Apple APFS 컨테이너 분석 완료 (${identified}개 파일 식별)`,
    scannedNodes,
    Math.max(scannedNodes, 1),
    true,
    { coverageReport: buildCoverageReport() }
  );
}
