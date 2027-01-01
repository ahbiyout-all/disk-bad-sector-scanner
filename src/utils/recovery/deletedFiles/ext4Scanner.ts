/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - Linux ext4 (+ JBD2 journal) deleted-file recovery scanner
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
  readU32Be,
  readU32Le,
  streamByteSpansFaultTolerant,
  validateRecoveredContainerBytes,
  yieldToUi
} from '../recoveryMediaIo';
import {
  detectContainerExtensionFromMagic,
  isBetterFilename
} from '../../recoveryEnhancements';
import {
  findBadSectorOverlap,
  formatCollisionLabel
} from './scannerHelpers';
import type { FilesystemPartitionScanContext } from './scannerTypes';

export async function scanExt4PartitionDeletedFiles(ctx: FilesystemPartitionScanContext): Promise<void> {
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
    recovered,
    knownNameHints,
    discoveredOffsets,
    activeByteSpansRaw,
    partitionCursors,
    activeFilesPerFsCap,
    upsertStageCoverage,
    emitProgressWithLiveFiles
  } = ctx;
  const sbOff = part.startLba * sectorSize + 1024;
  if (sbOff + 1024 <= totalBytes) {
    const sb = await readMediaByteRange(target, sbOff, 1024);
    if (sb.length >= 256 && readU16Le(sb, 0x38) === 0xef53) {
      ctx.setDetectedFs('ext4');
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
      const ext4Cursor = continuationFrom?.partitionCursors.find(
        c => c.filesystem === 'ext4' && c.partitionStartLba === part.startLba
      );
      const totalFsGroups = Math.max(1, Math.ceil(inodesCount / Math.max(1, inodesPerGroup)));
      const startGroup = Math.min(totalFsGroups, ext4Cursor?.ext4NextGroupIndex ?? 0);
      const endGroup = Math.min(totalFsGroups, startGroup + depthProfile.ext4MaxGroups);

      options.onLog?.(
        `[Linux ext4] Superblock 0xEF53 at LBA #${part.startLba.toLocaleString()} (blockSize=${blockSize}B, inodeSize=${inodeSize}B, groups=${startGroup}..${endGroup}/${totalFsGroups})...`
      );

      const bgdBlock = blockSize === 1024 ? 2 : 1;
      const bgdBytes = await readMediaByteRange(
        target,
        part.startLba * sectorSize + bgdBlock * blockSize,
        endGroup * descSize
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

      const extractExt4InodeRuns = async (
        inBuf: Uint8Array,
        inOff: number,
        maxBlocksHint = 65536
      ): Promise<Array<{ lcnStart: number; clusterCount: number }>> => {
        const runs: Array<{ lcnStart: number; clusterCount: number }> = [];
        const pushCoalescedBlk = (blk: number) => {
          if (blk <= 0 || blk >= blocksCount) return;
          const prev = runs[runs.length - 1];
          if (prev && prev.lcnStart + prev.clusterCount === blk) {
            prev.clusterCount += 1;
          } else {
            runs.push({ lcnStart: blk, clusterCount: 1 });
          }
        };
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
          // Direct blocks i_block[0..11] + Indirect (i_block[12]) + Double-Indirect (i_block[13])
          let collectedBlocks = 0;
          for (let k = 0; k < 12 && collectedBlocks < maxBlocksHint; k++) {
            const blk = readU32Le(inBuf, ehOff + k * 4);
            if (blk > 0 && blk < blocksCount) {
              pushCoalescedBlk(blk);
              collectedBlocks++;
            }
          }
          if (depthProfile.enableExt4IndirectBlocks && collectedBlocks < maxBlocksHint) {
            const ptrsPerBlk = Math.floor(blockSize / 4);
            const ind1Blk = readU32Le(inBuf, ehOff + 12 * 4);
            if (ind1Blk > 0 && ind1Blk < blocksCount) {
              const ind1Buf = await readMediaByteRange(target, part.startLba * sectorSize + ind1Blk * blockSize, blockSize);
              for (let pi = 0; pi < ptrsPerBlk && pi * 4 + 4 <= ind1Buf.length && collectedBlocks < maxBlocksHint; pi++) {
                const pBlk = readU32Le(ind1Buf, pi * 4);
                if (pBlk > 0 && pBlk < blocksCount) {
                  pushCoalescedBlk(pBlk);
                  collectedBlocks++;
                }
              }
            }
            const ind2Blk = readU32Le(inBuf, ehOff + 13 * 4);
            if (ind2Blk > 0 && ind2Blk < blocksCount && collectedBlocks < maxBlocksHint) {
              const ind2Buf = await readMediaByteRange(target, part.startLba * sectorSize + ind2Blk * blockSize, blockSize);
              const outerCap = Math.min(ptrsPerBlk, 64);
              for (let oi = 0; oi < outerCap && oi * 4 + 4 <= ind2Buf.length && collectedBlocks < maxBlocksHint; oi++) {
                const innerTblBlk = readU32Le(ind2Buf, oi * 4);
                if (innerTblBlk <= 0 || innerTblBlk >= blocksCount) continue;
                const innerBuf = await readMediaByteRange(target, part.startLba * sectorSize + innerTblBlk * blockSize, blockSize);
                for (let ii = 0; ii < ptrsPerBlk && ii * 4 + 4 <= innerBuf.length && collectedBlocks < maxBlocksHint; ii++) {
                  const dBlk = readU32Le(innerBuf, ii * 4);
                  if (dBlk > 0 && dBlk < blocksCount) {
                    pushCoalescedBlk(dBlk);
                    collectedBlocks++;
                  }
                }
              }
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
            if (nm && nm !== '.' && nm !== '..') {
              const prev = ext4DirNames.get(deInode);
              if (!prev || prev.isSlack || (prev.parent === 2 && parentInode > 2) || isBetterFilename(nm, prev.name)) {
                ext4DirNames.set(deInode, {
                  name: nm,
                  parent: parentInode > 2 || !prev ? parentInode : prev.parent,
                  isSlack: false
                });
              }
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
                  const prev = ext4DirNames.get(sInode);
                  if (!prev || (prev.isSlack && isBetterFilename(nm, prev.name))) {
                    ext4DirNames.set(sInode, { name: nm, parent: parentInode, isSlack: true });
                  }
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
      const maxInodesScan = Math.min(inodesCount, endGroup * inodesPerGroup);
      let lastExt4GrpDone = startGroup;
      if (startGroup >= totalFsGroups) {
        upsertStageCoverage({
          stage: 'ext4_groups',
          labelKo: 'Linux ext4 블록 그룹·아이노드',
          labelEn: 'Linux ext4 Block Groups & Inodes',
          scanned: totalFsGroups,
          totalEstimated: totalFsGroups,
          coveragePct: 100,
          truncated: false,
          skippedCount: 0,
          capLimit: depthProfile.ext4MaxGroups
        });
      }
      for (let grp = startGroup; grp < endGroup && !options.signal?.aborted; grp++) {
        if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) break;
        const dOff = grp * descSize;
        if (dOff + descSize > bgdBytes.length) break;
        const itLo = readU32Le(bgdBytes, dOff + 0x08);
        const itHi = descSize >= 64 ? readU32Le(bgdBytes, dOff + 0x28) : 0;
        const inodeTableBlk = itHi * 4294967296 + itLo;
        if (inodeTableBlk === 0 || inodeTableBlk >= blocksCount) {
          lastExt4GrpDone = grp + 1;
          continue;
        }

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
          ctx.addEntriesScanned(1);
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
            let dirBlksScanned = 0;
            for (const dr of dRuns.slice(0, 16)) {
              const runBlks = Math.min(dr.clusterCount, 32, 64 - dirBlksScanned);
              if (runBlks <= 0) break;
              const runBytes = await readMediaByteRange(target, part.startLba * sectorSize + dr.lcnStart * blockSize, runBlks * blockSize);
              for (let bi = 0; (bi + 1) * blockSize <= runBytes.length; bi++) {
                scanExt4DirectoryBlock(runBytes.subarray(bi * blockSize, (bi + 1) * blockSize), ino);
                dirBlksScanned++;
              }
            }
          } else if (isReg && (links === 0 || dtime > 0) && ino >= 11) {
            const fileSize = sizeHi * 4294967296 + sizeLo;
            if (fileSize > 0 && fileSize <= 256 * 1024 * 1024) {
              const maxBlks = Math.max(1, Math.ceil(fileSize / blockSize));
              const runs = await extractExt4InodeRuns(inBuf, off, maxBlks);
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
            const maxBlks = Math.max(1, Math.ceil(fileSize / blockSize));
            const activeRuns = await extractExt4InodeRuns(inBuf, off, maxBlks);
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
        lastExt4GrpDone = grp + 1;
        const grpSpan = Math.max(1, endGroup - startGroup);
        upsertStageCoverage({
          stage: 'ext4_groups',
          labelKo: 'Linux ext4 블록 그룹·아이노드',
          labelEn: 'Linux ext4 Block Groups & Inodes',
          scanned: lastExt4GrpDone,
          totalEstimated: totalFsGroups,
          coveragePct: Math.min(100, Math.round((lastExt4GrpDone / totalFsGroups) * 100)),
          truncated: lastExt4GrpDone < totalFsGroups,
          skippedCount: Math.max(0, totalFsGroups - lastExt4GrpDone),
          capLimit: depthProfile.ext4MaxGroups
        });
        emitProgressWithLiveFiles(
          20 + Math.round(((grp - startGroup + 1) / grpSpan) * 45),
          `Linux ext4 그룹 #${grp + 1}/${totalFsGroups} 아이노드/디렉토리 슬랙 스캔 중 (${ext4DeletedInodes.size}건 삭제 후보)`,
          ctx.getTotalEntriesScanned(),
          maxInodesScan,
          false,
          { stageKey: 'ext4_groups' }
        );
        await yieldToUi();
      }
      if (lastExt4GrpDone < totalFsGroups) {
        partitionCursors.push({
          partitionStartLba: part.startLba,
          partitionEndLba: part.endLba,
          filesystem: 'ext4',
          ext4NextGroupIndex: lastExt4GrpDone,
          ext4TotalGroups: totalFsGroups
        });
        options.onLog?.(
          `[Scan Depth · ${depth}] ext4 group cap reached (${lastExt4GrpDone}/${totalFsGroups} groups; ${(totalFsGroups - lastExt4GrpDone).toLocaleString()} groups skipped). Use escalated depth to continue.`
        );
      }

      // JBD2 Journal correlation (magic 0xC03B3998 big-endian)
      if (includeJournal && journalRuns.length > 0 && !options.signal?.aborted) {
        let jScanned = 0;
        const totalJournalBytes = journalRuns.reduce((a, r) => a + r.clusterCount * blockSize, 0);
        const jBudget = Math.min(depthProfile.jbd2BudgetBytes, totalJournalBytes);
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
        upsertStageCoverage({
          stage: 'journal',
          labelKo: 'ext4 JBD2 저널 트랜잭션',
          labelEn: 'ext4 JBD2 Journal Transactions',
          scanned: jScanned,
          totalEstimated: Math.max(jScanned, totalJournalBytes),
          coveragePct: totalJournalBytes > 0 ? Math.min(100, Math.round((jScanned / totalJournalBytes) * 100)) : 100,
          truncated: jScanned < totalJournalBytes,
          skippedCount: Math.max(0, totalJournalBytes - jScanned),
          capLimit: depthProfile.jbd2BudgetBytes
        });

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

        // Pass 2: correlate/recover deleted file & directory inodes inside JBD2 logged inode-table blocks
        for (let jbIdx = 0; jbIdx < jAllBlocks.length; jbIdx++) {
          const blk = jAllBlocks[jbIdx];
          if (readU32Be(blk, 0) === 0xc03b3998) continue;
          const mappedFsBlk = journalTargetBlkByIdx.get(jbIdx);
          for (let slot = 0; slot + inodeSize <= blockSize; slot += inodeSize) {
            const sMode = readU16Le(blk, slot);
            const sDtime = readU32Le(blk, slot + 0x14);
            const sSzLo = readU32Le(blk, slot + 0x04);
            const sSzHi = readU32Le(blk, slot + 0x6c);
            const sSz = sSzHi * 4294967296 + sSzLo;
            const isJReg = (sMode & 0xf000) === 0x8000;
            const isJDir = (sMode & 0xf000) === 0x4000;
            if (isJDir && mappedFsBlk !== undefined) {
              const dirIno = resolveInoFromFsBlock(mappedFsBlk, slot);
              if (dirIno && dirIno >= 2) {
                const dRuns = await extractExt4InodeRuns(blk, slot, 16);
                for (const dr of dRuns.slice(0, 4)) {
                  const runBlks = Math.min(dr.clusterCount, 8);
                  const dBytes = await readMediaByteRange(target, part.startLba * sectorSize + dr.lcnStart * blockSize, runBlks * blockSize);
                  for (let bi = 0; (bi + 1) * blockSize <= dBytes.length; bi++) {
                    scanExt4DirectoryBlock(dBytes.subarray(bi * blockSize, (bi + 1) * blockSize), dirIno);
                  }
                }
              }
            } else if (isJReg && sSz > 0 && sSz <= 256 * 1024 * 1024) {
              const runs = await extractExt4InodeRuns(blk, slot, Math.max(1, Math.ceil(sSz / blockSize)));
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

        const clusterRanges = rec.runs.map(r => {
          const startByte = part.startLba * sectorSize + r.lcnStart * blockSize;
          const sLba = Math.floor(startByte / sectorSize);
          return { startLba: sLba, endLba: Math.max(sLba, Math.ceil((startByte + r.clusterCount * blockSize) / sectorSize) - 1) };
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

        const clusterRanges = rec.runs.map(r => {
          const startByte = part.startLba * sectorSize + r.lcnStart * blockSize;
          const sLba = Math.floor(startByte / sectorSize);
          return { startLba: sLba, endLba: Math.max(sLba, Math.ceil((startByte + r.clusterCount * blockSize) / sectorSize) - 1) };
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
        ctx.getTotalEntriesScanned(),
        maxInodesScan,
        true,
        { stageKey: 'ext4_groups' }
      );
      options.onLog?.(
        `[Linux ext4] Scanned ${ctx.getTotalEntriesScanned()} inodes, recovered ${ext4DeletedInodes.size} deleted inode record(s).`
      );
    }
  }
}
