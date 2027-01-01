/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Linux XFS Superblock, AG Inode & Extent Deleted/Active File Recovery Scanner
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

function decodeXfsBmxRec(
  buf: Uint8Array,
  off: number,
  agBlocks: number,
  agBlkLog: number
): { startBlock: number; blockCount: number } | null {
  if (off + 16 > buf.length) return null;
  const hi = (BigInt(readU32Be(buf, off)) << 32n) | BigInt(readU32Be(buf, off + 4));
  const lo = (BigInt(readU32Be(buf, off + 8)) << 32n) | BigInt(readU32Be(buf, off + 12));
  const blockCount = Number(lo & ((1n << 21n) - 1n));
  const fsBlock = ((hi & 0x1ffn) << 43n) | (lo >> 21n);
  if (blockCount === 0) return null;
  const agNo = Number(fsBlock >> BigInt(agBlkLog));
  const agRel = Number(fsBlock & ((1n << BigInt(agBlkLog)) - 1n));
  const linearBlock = agNo * agBlocks + agRel;
  return { startBlock: linearBlock, blockCount };
}

function decodeUtf8(buf: Uint8Array, off: number, len: number): string {
  try {
    return new TextDecoder().decode(buf.subarray(off, Math.min(buf.length, off + len)));
  } catch {
    return String.fromCharCode(...Array.from(buf.subarray(off, Math.min(buf.length, off + len))));
  }
}

export async function scanXfsPartitionDeletedFiles(ctx: FilesystemPartitionScanContext): Promise<void> {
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
  if (partBase + 512 > totalBytes) return;
  const sb = await readMediaByteRange(target, partBase, 512);
  if (sb.length < 256 || readU32Be(sb, 0) !== 0x58465342) return; // "XFSB"

  ctx.setDetectedFs('XFS');
  const blockSize = readU32Be(sb, 4) || 4096;
  const dblocks = readU64Be(sb, 8);
  const rootIno = readU64Be(sb, 56);
  const agBlocks = readU32Be(sb, 84) || 1;
  const agCount = readU32Be(sb, 88) || 1;
  const inodeSize = readU16Be(sb, 104) || 512;
  const inopblog = sb[121] || 3;
  const agblklog = sb[122] || 16;

  options.onLog?.(
    `[Linux XFS] Superblock XFSB at LBA #${part.startLba.toLocaleString()} (blockSize=${blockSize}B, inodeSize=${inodeSize}B, AGs=${agCount}, rootIno=${rootIno})...`
  );

  const inoToByteOffset = (ino: number): number => {
    const agShift = agblklog + inopblog;
    const agNo = Math.floor(ino / Math.pow(2, agShift));
    const rem = ino - agNo * Math.pow(2, agShift);
    const agBlk = Math.floor(rem / Math.pow(2, inopblog));
    const inoIdx = rem & ((1 << inopblog) - 1);
    const linearBlk = agNo * agBlocks + agBlk;
    return partBase + linearBlk * blockSize + inoIdx * inodeSize;
  };

  const nameByInode = new Map<number, { name: string; parentIno: number }>();

  const parseShortformDir = (fork: Uint8Array, dirIno: number) => {
    if (fork.length < 6) return;
    const count = fork[0];
    const i8count = fork[1];
    const inoBytes = i8count > 0 ? 8 : 4;
    let pos = 2 + inoBytes;
    for (let i = 0; i < count && pos + 3 < fork.length; i++) {
      const nameLen = fork[pos];
      pos += 3; // namelen + 2-byte offset
      if (pos + nameLen >= fork.length) break;
      const entryName = decodeUtf8(fork, pos, nameLen);
      pos += nameLen;
      // Check if ftype byte is present (XFS v5 typically adds 1 ftype byte before inumber)
      if (pos + 1 + inoBytes <= fork.length && fork[pos] >= 1 && fork[pos] <= 7) {
        pos += 1;
      }
      if (pos + inoBytes > fork.length) break;
      const childIno = inoBytes === 8 ? readU64Be(fork, pos) : readU32Be(fork, pos);
      pos += inoBytes;
      if (entryName && entryName !== '.' && entryName !== '..') {
        nameByInode.set(childIno, { name: entryName, parentIno: dirIno });
      }
    }
  };

  // Probe root inode first to map root shortform directory entries
  if (rootIno > 0) {
    const rOff = inoToByteOffset(rootIno);
    if (rOff + inodeSize <= totalBytes) {
      const rBuf = await readMediaByteRange(target, rOff, inodeSize);
      if (rBuf.length >= 176 && readU16Be(rBuf, 0) === 0x494e) {
        const ver = rBuf[4];
        const fmt = rBuf[5];
        const forkOff = ver >= 3 ? 176 : 100;
        if (fmt === 1) {
          parseShortformDir(rBuf.subarray(forkOff), rootIno);
        }
      }
    }
  }

  // Scan inode chunks sequentially across AG 0..min(agCount, 4)
  const scanBlksBudget = Math.min(dblocks, 4096);
  let scannedInodes = 0;
  let identifiedCount = 0;

  for (let blk = 0; blk < scanBlksBudget && !options.signal?.aborted && identifiedCount < activeFilesPerFsCap; blk += 16) {
    const readBlks = Math.min(16, scanBlksBudget - blk);
    const chunkOff = partBase + blk * blockSize;
    if (chunkOff + blockSize > totalBytes) break;
    const chunk = await readMediaByteRange(target, chunkOff, Math.min(readBlks * blockSize, totalBytes - chunkOff));

    for (let off = 0; off + inodeSize <= chunk.length; off += inodeSize) {
      if (readU16Be(chunk, off) !== 0x494e) continue; // "IN"
      scannedInodes++;
      ctx.addEntriesScanned(1);

      const relInoInBlk = Math.floor((off % blockSize) / inodeSize);
      const absBlk = blk + Math.floor(off / blockSize);
      const agNo = Math.floor(absBlk / agBlocks);
      const agBlk = absBlk % agBlocks;
      const inoNum = agNo * Math.pow(2, agblklog + inopblog) + agBlk * Math.pow(2, inopblog) + relInoInBlk;

      const mode = readU16Be(chunk, off + 2);
      const ver = chunk[off + 4];
      const fmt = chunk[off + 5];
      const nlink = ver >= 2 ? readU32Be(chunk, off + 16) : readU16Be(chunk, off + 6);
      const mtimeSec = readU32Be(chunk, off + 40);
      const sizeBytes = readU64Be(chunk, off + 56);
      const nextents = readU32Be(chunk, off + 76);
      const forkOff = ver >= 3 ? 176 : 100;

      const isDir = (mode & 0xf000) === 0x4000;
      const isReg = (mode & 0xf000) === 0x8000;
      const isDeleted = mode === 0 || nlink === 0;

      if (isDir && fmt === 1) {
        parseShortformDir(chunk.subarray(off + forkOff, off + inodeSize), inoNum);
        continue;
      }

      if ((isReg || isDeleted) && sizeBytes > 0 && fmt === 2 && nextents > 0) {
        const extents: Array<{ startBlock: number; blockCount: number }> = [];
        for (let e = 0; e < Math.min(nextents, 16); e++) {
          const rec = decodeXfsBmxRec(chunk, off + forkOff + e * 16, agBlocks, agblklog);
          if (rec && rec.startBlock < dblocks) extents.push(rec);
        }
        if (extents.length === 0) continue;

        const nameHint = nameByInode.get(inoNum);
        const fileName = nameHint?.name || `xfs_inode_${inoNum}.${isDeleted ? 'del' : 'bin'}`;
        const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : 'bin';
        const category = classifyExtensionCategory(ext);
        if (!matchesCategoryFilter(category, filter)) continue;

        const firstByteOff = partBase + extents[0].startBlock * blockSize;
        if (discoveredOffsets.has(firstByteOff)) continue;
        discoveredOffsets.add(firstByteOff);

        const lbaRanges = extents.map(e => {
          const startByte = partBase + e.startBlock * blockSize;
          const startLba = Math.floor(startByte / sectorSize);
          return { startLba, endLba: Math.max(startLba, Math.ceil((startByte + Math.max(1, e.blockCount * blockSize)) / sectorSize) - 1) };
        });
        const badOverlap = findBadSectorOverlap(lbaRanges, options.badSectorRanges);
        const spans = extents.map(e => ({
          byteOffset: partBase + e.startBlock * blockSize,
          byteLength: e.blockCount * blockSize
        }));

        identifiedCount++;
        recovered.push({
          id: `xfs-${inoNum}-${firstByteOff}`,
          name: fileName,
          extension: ext,
          category,
          sizeBytes,
          sizeFormatted: formatByteSize(sizeBytes),
          path: nameHint ? `/${fileName}` : `/__XFS_Inodes/${fileName}`,
          offsetBytes: firstByteOff,
          startLba: lbaRanges[0].startLba,
          confidencePct: isDeleted ? 88 : badOverlap.overlaps ? 78 : 98,
          status: isDeleted
            ? 'Deleted (XFS Unlinked Inode)'
            : badOverlap.overlaps
            ? `Partial (Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0})`
            : 'Intact (XFS Extent)',
          entryStatus: isDeleted ? 'deleted' : 'existing',
          sourceMethod: isDeleted ? 'XFS Unlinked Inode BMBT' : 'XFS Inode Extent Table',
          modifiedTimestampIso: mtimeSec > 0 ? new Date(mtimeSec * 1000).toISOString() : undefined,
          collisionState: badOverlap.overlaps ? 'bad_sector_overlap' : 'intact',
          conflictingOwnerHint: badOverlap.overlaps
            ? `Overlaps Bad LBA #${badOverlap.lba?.toLocaleString() ?? 0}`
            : formatCollisionLabel('intact', 0),
          zeroPaddedSectors: badOverlap.overlaps ? 1 : 0,
          extractPayload: async () => {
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
            let p = 0;
            for (const c of parts) {
              out.set(c, p);
              p += c.length;
            }
            return out;
          },
          streamExtractPayload: (onChunk, streamOpts) =>
            streamByteSpansFaultTolerant(target, spans, sizeBytes, options.badSectorRanges, onChunk, streamOpts)
        });
      }
    }

    if (blk % 128 === 0) await yieldToUi();
  }

  upsertStageCoverage({
    stage: 'dir_tree',
    labelKo: 'Linux XFS 아이노드·익스텐트 스캔',
    labelEn: 'Linux XFS Inode & BMBT Scan',
    scanned: scannedInodes,
    totalEstimated: Math.max(scannedInodes, 1),
    coveragePct: dblocks > scanBlksBudget ? Math.round((scanBlksBudget / dblocks) * 100) : 100,
    truncated: dblocks > scanBlksBudget,
    skippedCount: Math.max(0, dblocks - scanBlksBudget),
    capLimit: scanBlksBudget
  });

  emitProgressWithLiveFiles(
    80,
    `Linux XFS 아이노드 분석 완료 (${identifiedCount}개 파일 식별)`,
    scannedInodes,
    Math.max(scannedInodes, 1),
    true,
    { coverageReport: buildCoverageReport() }
  );
}
