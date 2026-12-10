/**
 * @file binaryScanDepthAdvanced.test.ts
 * @brief Binary tests for adaptive scan depth advisor, progressive incremental escalation,
 *        NTFS $MFTMirr fallback & orphan FILE carving, exFAT FAT-chained directories,
 *        and Linux ext4 i_block[12] single-indirect block recovery.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  RawMediaTarget,
  recommendScanDepthAndEta,
  resolveScanDepthProfile,
  scanDeletedFilesReal
} from '../src/utils/realRecoveryEngine';

function writeU16Le(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
}

function writeU32Le(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

function writeU64Le(buf: Uint8Array, off: number, val: number): void {
  writeU32Le(buf, off, val >>> 0);
  writeU32Le(buf, off + 4, Math.floor(val / 4294967296) >>> 0);
}

function writeAscii(buf: Uint8Array, off: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    buf[off + i] = text.charCodeAt(i) & 0x7f;
  }
}

function writeUtf16Le(buf: Uint8Array, off: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    writeU16Le(buf, off + i * 2, text.charCodeAt(i));
  }
}

function encodeUnsignedRun(clusterCount: number, lcnStart: number): Uint8Array {
  // Use 2-byte len + 2-byte positive offset for simplicity
  return new Uint8Array([
    0x22,
    clusterCount & 0xff,
    (clusterCount >>> 8) & 0xff,
    lcnStart & 0xff,
    (lcnStart >>> 8) & 0xff
  ]);
}

function buildFileNameAttr(parentRec: number, fileSize: number, namespace: number, name: string): Uint8Array {
  const contentLen = 66 + name.length * 2;
  const totalLen = (24 + contentLen + 7) & ~7;
  const attr = new Uint8Array(totalLen);
  writeU32Le(attr, 0, 0x30);
  writeU32Le(attr, 4, totalLen);
  attr[8] = 0;
  writeU32Le(attr, 16, contentLen);
  writeU16Le(attr, 20, 24);
  const c = 24;
  writeU64Le(attr, c + 0, parentRec);
  writeU64Le(attr, c + 8, 133500000000000000);
  writeU64Le(attr, c + 16, 133500000000000000);
  writeU64Le(attr, c + 24, 133500000000000000);
  writeU64Le(attr, c + 32, 133500000000000000);
  writeU64Le(attr, c + 40, fileSize);
  writeU64Le(attr, c + 48, fileSize);
  attr[c + 64] = name.length;
  attr[c + 65] = namespace;
  writeUtf16Le(attr, c + 66, name);
  return attr;
}

function buildResidentDataAttr(payload: Uint8Array): Uint8Array {
  const totalLen = (24 + payload.length + 7) & ~7;
  const attr = new Uint8Array(totalLen);
  writeU32Le(attr, 0, 0x80);
  writeU32Le(attr, 4, totalLen);
  attr[8] = 0;
  writeU32Le(attr, 16, payload.length);
  writeU16Le(attr, 20, 24);
  attr.set(payload, 24);
  return attr;
}

function buildNonResidentDataAttr(realSize: number, encodedRuns: Uint8Array): Uint8Array {
  const runOff = 64;
  const totalLen = (runOff + encodedRuns.length + 1 + 7) & ~7;
  const attr = new Uint8Array(totalLen);
  writeU32Le(attr, 0, 0x80);
  writeU32Le(attr, 4, totalLen);
  attr[8] = 1;
  writeU16Le(attr, 32, runOff);
  writeU64Le(attr, 40, realSize);
  writeU64Le(attr, 48, realSize);
  attr.set(encodedRuns, runOff);
  attr[runOff + encodedRuns.length] = 0x00;
  return attr;
}

function buildMftRecord(recordNumber: number, flags: number, attrs: Uint8Array[]): Uint8Array {
  const rec = new Uint8Array(1024);
  writeAscii(rec, 0, 'FILE');
  const usaOff = 48;
  writeU16Le(rec, 4, usaOff);
  writeU16Le(rec, 6, 3);
  const firstAttrOff = 56;
  writeU16Le(rec, 20, firstAttrOff);
  writeU16Le(rec, 22, flags);
  writeU32Le(rec, 44, recordNumber);

  let cursor = firstAttrOff;
  for (const attr of attrs) {
    rec.set(attr, cursor);
    cursor += attr.length;
  }
  writeU32Le(rec, cursor, 0xffffffff);
  writeU32Le(rec, 24, cursor + 4);
  writeU32Le(rec, 28, 1024);

  const usn = 0x4242;
  writeU16Le(rec, usaOff, usn);
  rec[usaOff + 2] = rec[510];
  rec[usaOff + 3] = rec[511];
  rec[usaOff + 4] = rec[1022];
  rec[usaOff + 5] = rec[1023];
  writeU16Le(rec, 510, usn);
  writeU16Le(rec, 1022, usn);
  return rec;
}

function writeMbrPartition(img: Uint8Array, pType: number, startLba: number, sectorCount: number): void {
  const p0 = 446;
  img[p0] = 0x80;
  img[p0 + 4] = pType;
  writeU32Le(img, p0 + 8, startLba);
  writeU32Le(img, p0 + 12, sectorCount);
  img[510] = 0x55;
  img[511] = 0xaa;
}

function buildNtfsImageWithMftClusters(
  partStartLba: number,
  mftStartLcn: number,
  mftMirrLcn: number,
  mftClusterCount: number,
  totalImageMb = 8
): { img: Uint8Array; clusterSize: number; partStartLba: number } {
  const sectorSize = 512;
  const spc = 8; // 4096 bytes/cluster
  const clusterSize = sectorSize * spc;
  const totalSectors = Math.floor((totalImageMb * 1024 * 1024) / sectorSize);
  const img = new Uint8Array(totalSectors * sectorSize);

  writeMbrPartition(img, 0x07, partStartLba, totalSectors - partStartLba);

  const vbrOff = partStartLba * sectorSize;
  writeAscii(img, vbrOff + 3, 'NTFS    ');
  writeU16Le(img, vbrOff + 11, sectorSize);
  img[vbrOff + 13] = spc;
  writeU64Le(img, vbrOff + 40, totalSectors - partStartLba - 1);
  writeU64Le(img, vbrOff + 0x30, mftStartLcn);
  writeU64Le(img, vbrOff + 0x38, mftMirrLcn);
  img[vbrOff + 0x40] = 0xf6; // -10 => 1024B records
  img[vbrOff + 510] = 0x55;
  img[vbrOff + 511] = 0xaa;

  // $MFT #0 describing mftClusterCount contiguous clusters
  const mftRec0 = buildMftRecord(0, 0x01, [
    buildFileNameAttr(5, mftClusterCount * clusterSize, 3, '$MFT'),
    buildNonResidentDataAttr(mftClusterCount * clusterSize, encodeUnsignedRun(mftClusterCount, mftStartLcn))
  ]);
  img.set(mftRec0, vbrOff + mftStartLcn * clusterSize);

  // Root dir record #5
  const rec5 = buildMftRecord(5, 0x03, [buildFileNameAttr(5, 0, 3, '.')]);
  img.set(rec5, vbrOff + mftStartLcn * clusterSize + 5 * 1024);

  return { img, clusterSize, partStartLba };
}

describe('Adaptive Scan Depth, Incremental Continuation & Deep FS Recovery', () => {
  it('resolves custom depth profiles with clamping and capacity/ETA recommendations', () => {
    const baseDeep = resolveScanDepthProfile('deep');
    assert.equal(baseDeep.isCustom, false);
    assert.equal(baseDeep.maxMftRecordsCap, 131_072);

    const custom = resolveScanDepthProfile('standard', {
      maxMftRecordsCap: 500_000,
      ext4MaxGroups: 2, // should clamp up to min 8
      carveMaxBytes: 0,
      enableExfatDirChainFollow: true
    });
    assert.equal(custom.isCustom, true);
    assert.equal(custom.maxMftRecordsCap, 500_000);
    assert.equal(custom.ext4MaxGroups, 8);
    assert.equal(custom.carveMaxBytes, 0);
    assert.equal(custom.enableExfatDirChainFollow, true);

    const smallUsb = recommendScanDepthAndEta({
      targetBytes: 2 * 1024 * 1024 * 1024,
      interfaceType: 'USB 3.0',
      isLocalFile: false
    });
    assert.equal(smallUsb.recommendedDepth, 'full');
    assert.equal(smallUsb.interfaceLabel, 'USB / Flash');

    const nvmeLarge = recommendScanDepthAndEta({
      targetBytes: 2000 * 1024 * 1024 * 1024,
      interfaceType: 'NVMe PCIe Gen4',
      isLocalFile: false
    });
    assert.equal(nvmeLarge.recommendedDepth, 'standard');
    assert.ok(nvmeLarge.estimates.full.estimatedSecondsMin > nvmeLarge.estimates.standard.estimatedSecondsMin);
  });

  it('truncates NTFS MFT at depth cap and seamlessly resumes remaining records without duplicates', async () => {
    // 512 clusters * 4 recs/cluster = 2048 MFT records (2 MiB $MFT) inside an 8 MiB image
    const { img, clusterSize, partStartLba } = buildNtfsImageWithMftClusters(64, 4, 600, 512, 8);
    const sectorSize = 512;
    const vbrOff = partStartLba * sectorSize;
    const mftBaseOff = vbrOff + 4 * clusterSize;

    // Deleted file #1 at MFT #40 (inside first 1024 window)
    const earlyPayload = new TextEncoder().encode('{"window":"early","ok":true}');
    const recEarly = buildMftRecord(40, 0x00, [
      buildFileNameAttr(5, earlyPayload.length, 1, 'early_notes.json'),
      buildResidentDataAttr(earlyPayload)
    ]);
    img.set(recEarly, mftBaseOff + 40 * 1024);

    // Deleted file #2 at MFT #1500 (beyond initial 1024 cap!)
    const latePayload = new TextEncoder().encode('LATE_MFT_RECORD_RECOVERY_OK');
    const recLate = buildMftRecord(1500, 0x00, [
      buildFileNameAttr(5, latePayload.length, 1, 'deep_ledger.txt'),
      buildResidentDataAttr(latePayload)
    ]);
    img.set(recLate, mftBaseOff + 1500 * 1024);

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'NTFS Escalation Image' };

    // Pass 1: hit 1024-record cap
    const pass1 = await scanDeletedFilesReal(target, {
      scanDepth: 'standard',
      scanDepthOverrides: { maxMftRecordsCap: 1024 },
      includeUnallocatedCarving: false,
      includeJournalAnalysis: false
    });

    assert.equal(pass1.detectedFilesystem, 'NTFS');
    assert.ok(pass1.coverageReport, 'Expected coverageReport on Pass 1');
    assert.equal(pass1.coverageReport.isTruncated, true);
    assert.ok(pass1.continuationState, 'Expected continuationState cursor when truncated');
    assert.ok(pass1.files.some(f => f.name === 'early_notes.json'));
    assert.equal(pass1.files.some(f => f.name === 'deep_ledger.txt'), false);

    // Pass 2: resume remaining MFT records from continuationState
    const pass2 = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      scanDepthOverrides: { maxMftRecordsCap: 4096 },
      includeUnallocatedCarving: false,
      includeJournalAnalysis: false,
      continuationFrom: pass1.continuationState,
      priorArtifacts: pass1.files
    });

    assert.ok(pass2.coverageReport);
    assert.equal(pass2.coverageReport.isTruncated, false);
    const earlyMatches = pass2.files.filter(f => f.name === 'early_notes.json');
    const lateMatches = pass2.files.filter(f => f.name === 'deep_ledger.txt');
    assert.equal(earlyMatches.length, 1, 'Prior artifact must be preserved without duplication');
    assert.equal(lateMatches.length, 1, 'Resumed scan must discover late MFT record #1500');
    assert.equal(new TextDecoder().decode(await lateMatches[0].extractPayload()), 'LATE_MFT_RECORD_RECOVERY_OK');
  });

  it('recovers NTFS via $MFTMirr fallback when primary $MFT #0 is damaged and carves orphan FILE records', async () => {
    const { img, clusterSize, partStartLba } = buildNtfsImageWithMftClusters(64, 4, 600, 32, 6);
    const sectorSize = 512;
    const vbrOff = partStartLba * sectorSize;
    const mftBaseOff = vbrOff + 4 * clusterSize;

    // Back up $MFT #0 into $MFTMirr (LCN 600), then wipe primary $MFT #0
    const primaryRec0 = img.slice(mftBaseOff, mftBaseOff + 1024);
    img.set(primaryRec0, vbrOff + 600 * clusterSize);
    img.fill(0, mftBaseOff, mftBaseOff + 1024);

    // Put a deleted file in primary $MFT #30 (found via $MFTMirr cluster run)
    const mirrTargetBytes = new TextEncoder().encode('MIRR_RECOVERED_CONTENT');
    img.set(
      buildMftRecord(30, 0x00, [
        buildFileNameAttr(5, mirrTargetBytes.length, 1, 'via_mirror.txt'),
        buildResidentDataAttr(mirrTargetBytes)
      ]),
      mftBaseOff + 30 * 1024
    );

    // Place an unlinked orphan FILE record outside the 32-cluster $MFT chain (e.g. LCN 400)
    const orphanBytes = new TextEncoder().encode('ORPHAN_SLACK_FILE_RECORD');
    img.set(
      buildMftRecord(777, 0x00, [
        buildFileNameAttr(5, orphanBytes.length, 1, 'orphan_carved.txt'),
        buildResidentDataAttr(orphanBytes)
      ]),
      vbrOff + 400 * clusterSize
    );

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'NTFS $MFTMirr+Orphan Image' };
    const res = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      includeUnallocatedCarving: false,
      includeJournalAnalysis: false
    });

    const mirrArt = res.files.find(f => f.name === 'via_mirror.txt');
    const orphanArt = res.files.find(f => f.name === 'orphan_carved.txt');
    assert.ok(mirrArt, 'Expected deleted file discovered after $MFTMirr fallback');
    assert.ok(orphanArt, 'Expected orphan FILE record carved outside $MFT');
    assert.ok(orphanArt.sourceMethod.includes('Orphan'));
    assert.equal(new TextDecoder().decode(await orphanArt.extractPayload()), 'ORPHAN_SLACK_FILE_RECORD');
  });

  it('follows fragmented exFAT FAT-chained directory clusters (NoFatChain=0) to recover deleted entries', async () => {
    const sectorSize = 512;
    const spc = 2; // 1024 bytes / cluster
    const clusterBytes = sectorSize * spc;
    const partStartLba = 64;
    const fatOffSec = 32;
    const heapOffSec = 64;
    const totalSectors = 4096;
    const img = new Uint8Array(totalSectors * sectorSize);

    writeMbrPartition(img, 0x07, partStartLba, totalSectors - partStartLba);

    // exFAT VBR
    const vbrOff = partStartLba * sectorSize;
    writeAscii(img, vbrOff + 3, 'EXFAT   ');
    img[vbrOff + 108] = 9; // bps shift = 512
    img[vbrOff + 109] = 1; // spc shift = 2 => 1024B/cluster
    img[vbrOff + 110] = 1; // 1 FAT
    writeU32Le(img, vbrOff + 80, fatOffSec);
    writeU32Le(img, vbrOff + 84, 32);
    writeU32Le(img, vbrOff + 88, heapOffSec);
    writeU32Le(img, vbrOff + 92, 512);
    writeU32Le(img, vbrOff + 96, 4); // Root directory starts at cluster 4
    img[vbrOff + 510] = 0x55;
    img[vbrOff + 511] = 0xaa;

    // Chain root directory: cluster 4 -> cluster 8 -> EOC (0xFFFFFFFF) in exFAT FAT
    const fatBase = (partStartLba + fatOffSec) * sectorSize;
    writeU32Le(img, fatBase + 4 * 4, 8);
    writeU32Le(img, fatBase + 8 * 4, 0xffffffff);

    // Fill all 32 slots of cluster 4 (no 0x00 terminator) so directory genuinely spills into FAT-chained cluster 8
    const clusOff = (clus: number) => (partStartLba + heapOffSec + (clus - 2) * spc) * sectorSize;
    const c4Off = clusOff(4);
    img[c4Off] = 0x81; // Allocation bitmap entry
    img[c4Off + 32] = 0x82; // Up-case table entry
    img[c4Off + 64] = 0x83; // Volume label entry
    for (let slot = 3; slot < clusterBytes / 32; slot++) {
      img[c4Off + slot * 32] = 0xa0; // Non-zero benign directory entry slot
    }

    // Place a deleted file entry set (0x05 + 0x40 + 2x 0x41) inside fragmented root directory cluster 8!
    const payload = new TextEncoder().encode('EXFAT_FRAG_DIR_OK');
    const c8Off = clusOff(8);
    // 0x05 Deleted File Entry
    img[c8Off] = 0x05;
    img[c8Off + 1] = 3; // secondary count = 3 (1 stream + 2 filename entries for 16 chars)
    writeU16Le(img, c8Off + 4, 0x0020);
    // 0x40 Deleted Stream Extension (NoFatChain=0x02 at +1)
    img[c8Off + 32] = 0x40;
    img[c8Off + 33] = 0x02;
    const fName = 'chained_note.txt';
    img[c8Off + 35] = fName.length;
    writeU64Le(img, c8Off + 40, payload.length);
    writeU32Le(img, c8Off + 52, 12); // firstCluster = 12
    writeU64Le(img, c8Off + 56, payload.length);
    // 0x41 Deleted File Name #1 (first 15 chars)
    img[c8Off + 64] = 0x41;
    writeUtf16Le(img, c8Off + 66, fName.slice(0, 15));
    // 0x41 Deleted File Name #2 (remaining char(s))
    img[c8Off + 96] = 0x41;
    writeUtf16Le(img, c8Off + 98, fName.slice(15));

    img.set(payload, clusOff(12));

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'exFAT Fragmented Dir Image' };
    const res = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      includeUnallocatedCarving: false
    });

    assert.equal(res.detectedFilesystem, 'exFAT');
    const hit = res.files.find(f => f.name === 'chained_note.txt');
    assert.ok(hit, 'Expected deleted exFAT file inside FAT-chained cluster #8 of root directory');
    assert.equal(new TextDecoder().decode(await hit.extractPayload()), 'EXFAT_FRAG_DIR_OK');
  });

  it('recovers Linux ext4 deleted files using i_block[12] single-indirect pointers', async () => {
    const sectorSize = 512;
    const blockSize = 1024; // 1 KiB blocks so GDT is block #2, Superblock at +1024
    const spb = blockSize / sectorSize;
    const partStartLba = 64;
    const blocksCount = 2048;
    const img = new Uint8Array((partStartLba + blocksCount * spb) * sectorSize);

    writeMbrPartition(img, 0x83, partStartLba, blocksCount * spb);

    const pBase = partStartLba * sectorSize;
    // Superblock at pBase + 1024
    const sbOff = pBase + 1024;
    writeU32Le(img, sbOff + 0x00, 64); // s_inodes_count
    writeU32Le(img, sbOff + 0x04, blocksCount); // s_blocks_count_lo
    writeU32Le(img, sbOff + 0x14, 1); // s_first_data_block
    writeU32Le(img, sbOff + 0x18, 0); // s_log_block_size = 0 => 1024B blocks
    writeU32Le(img, sbOff + 0x20, 8192);
    writeU32Le(img, sbOff + 0x28, 64); // s_inodes_per_group
    writeU16Le(img, sbOff + 0x38, 0xef53); // ext4 magic
    writeU16Le(img, sbOff + 0x58, 128); // inode size

    // Block Group Descriptor 0 at block 2 (offset pBase + 2048)
    const gdtOff = pBase + 2 * blockSize;
    writeU32Le(img, gdtOff + 0x00, 4); // block bitmap at block 4
    writeU32Le(img, gdtOff + 0x08, 6); // inode table at block 6

    // Inode 2 (root directory) at slot index 1 of inode table (block 6 + 128)
    const ino2Off = pBase + 6 * blockSize + 1 * 128;
    writeU16Le(img, ino2Off + 0x00, 0x41ed); // directory
    writeU32Le(img, ino2Off + 0x28, 30); // i_block[0] = block 30

    // Root dir slack entry pointing to inode 12 -> 'indirect_big.bin'
    const dirOff = pBase + 30 * blockSize;
    writeU32Le(img, dirOff + 0, 2); // '.'
    writeU16Le(img, dirOff + 4, 12);
    img[dirOff + 6] = 1;
    img[dirOff + 7] = 2;
    img[dirOff + 8] = 0x2e;
    // entry 2 covers rest of block with deleted slack name inside rec_len!
    writeU32Le(img, dirOff + 12, 2); // '..'
    writeU16Le(img, dirOff + 16, blockSize - 12);
    img[dirOff + 20] = 2;
    img[dirOff + 21] = 2;
    writeAscii(img, dirOff + 22, '..');
    // Slack entry at dirOff + 24
    const sOff = dirOff + 24;
    const fName = 'indirect_big.bin';
    writeU32Le(img, sOff + 0, 12);
    writeU16Le(img, sOff + 4, 32);
    img[sOff + 6] = fName.length;
    img[sOff + 7] = 1;
    writeAscii(img, sOff + 8, fName);

    // Deleted regular file Inode 12 (slot 11): 14 blocks (14,336 bytes) across i_block[0..11] + i_block[12] indirect
    const totalPayloadSize = 14 * blockSize;
    const expectedPayload = new Uint8Array(totalPayloadSize);
    for (let b = 0; b < 14; b++) {
      expectedPayload.fill(0x41 + b, b * blockSize, (b + 1) * blockSize);
    }

    const ino12Off = pBase + 6 * blockSize + 11 * 128;
    writeU16Le(img, ino12Off + 0x00, 0x81a4); // regular file
    writeU32Le(img, ino12Off + 0x04, totalPayloadSize);
    writeU32Le(img, ino12Off + 0x14, 1700000000); // dtime > 0 (deleted)
    writeU16Le(img, ino12Off + 0x1a, 0); // i_links_count = 0

    // Direct blocks 0..11 -> disk blocks 100..111
    for (let k = 0; k < 12; k++) {
      const blk = 100 + k;
      writeU32Le(img, ino12Off + 0x28 + k * 4, blk);
      img.set(expectedPayload.subarray(k * blockSize, (k + 1) * blockSize), pBase + blk * blockSize);
    }
    // Single-indirect block pointer i_block[12] -> block 150, containing blocks 200 and 201
    writeU32Le(img, ino12Off + 0x28 + 12 * 4, 150);
    const indTblOff = pBase + 150 * blockSize;
    writeU32Le(img, indTblOff + 0, 200);
    writeU32Le(img, indTblOff + 4, 201);
    img.set(expectedPayload.subarray(12 * blockSize, 13 * blockSize), pBase + 200 * blockSize);
    img.set(expectedPayload.subarray(13 * blockSize, 14 * blockSize), pBase + 201 * blockSize);

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'ext4 Indirect Block Image' };
    const res = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      includeUnallocatedCarving: false,
      includeJournalAnalysis: false
    });

    assert.equal(res.detectedFilesystem, 'ext4');
    const hit = res.files.find(f => f.name === 'indirect_big.bin');
    assert.ok(hit, 'Expected deleted ext4 inode 12 recovered via indirect block table');
    assert.equal(hit.sizeBytes, totalPayloadSize);
    const extracted = await hit.extractPayload();
    assert.equal(extracted.length, totalPayloadSize);
    assert.equal(extracted[12 * blockSize], 0x41 + 12, 'Indirect block #12 content must match');
    assert.equal(extracted[13 * blockSize], 0x41 + 13, 'Indirect block #13 content must match');
  });
});
