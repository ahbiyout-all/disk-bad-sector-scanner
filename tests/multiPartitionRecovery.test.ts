/**
 * @file multiPartitionRecovery.test.ts
 * @brief Unit & integration tests for multi-partition handling in deleted-file recovery,
 *        $Recycle.Bin isolation, monotonic progress scaling, deduplication safety,
 *        partition filtering, multi-partition export isolation, and scan-document round-trip.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  RawMediaTarget,
  RecoveredFileArtifact,
  scanDeletedFilesReal
} from '../src/utils/realRecoveryEngine';
import {
  deduplicateRecoveredArtifacts,
  identifyDuplicateArtifactIds
} from '../src/utils/recoveryEnhancements';
import { resolveUniqueExportPath } from '../src/utils/wizardExportHelpers';
import {
  buildArtifactCsv,
  buildRecoveryManifestItem,
  filterAndSortRecoveryArtifacts
} from '../src/utils/wizardStep4Export';
import {
  hydrateArtifactsFromScanDocument,
  hydrateResultSummaryFromScanDocument,
  parseScanDocumentJson,
  serializeScanDocument
} from '../src/utils/scanResultDocument';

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

function buildRecycleBinIV2(origPath: string, origSize: number): Uint8Array {
  const buf = new Uint8Array(28 + (origPath.length + 1) * 2);
  writeU64Le(buf, 0, 2); // version 2
  writeU64Le(buf, 8, origSize);
  writeU64Le(buf, 16, 133800000000000000);
  writeU32Le(buf, 24, origPath.length + 1);
  writeUtf16Le(buf, 28, origPath);
  return buf;
}

function lfnChecksum(short11: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    sum = (((sum & 1) ? 0x80 : 0) + (sum >> 1) + short11[i]) & 0xff;
  }
  return sum;
}

function writeFat32LfnEntry(
  buf: Uint8Array,
  off: number,
  seq: number,
  isDeleted: boolean,
  chksum: number,
  utf16Units: number[]
): void {
  const padded = new Array<number>(13).fill(0xffff);
  for (let i = 0; i < Math.min(13, utf16Units.length); i++) {
    padded[i] = utf16Units[i];
  }
  if (utf16Units.length < 13) {
    padded[utf16Units.length] = 0x0000;
  }
  buf[off] = isDeleted ? 0xe5 : seq;
  buf[off + 11] = 0x0f;
  buf[off + 12] = 0x00;
  buf[off + 13] = chksum;
  writeU16Le(buf, off + 26, 0);
  for (let i = 0; i < 5; i++) writeU16Le(buf, off + 1 + i * 2, padded[i]);
  for (let i = 0; i < 6; i++) writeU16Le(buf, off + 14 + i * 2, padded[5 + i]);
  for (let i = 0; i < 2; i++) writeU16Le(buf, off + 28 + i * 2, padded[11 + i]);
}

function writeFat32NamedEntry(
  dir: Uint8Array,
  cursor: number,
  shortName11: string,
  longName: string,
  attr: number,
  cluster: number,
  sizeBytes: number,
  isDeleted: boolean
): number {
  const shortBuf = new Uint8Array(11).fill(0x20);
  for (let i = 0; i < Math.min(11, shortName11.length); i++) {
    shortBuf[i] = shortName11.charCodeAt(i) & 0x7f;
  }
  const chksum = lfnChecksum(shortBuf);
  const units = Array.from(longName, ch => ch.charCodeAt(0));
  const seqCount = Math.ceil(units.length / 13);
  let pos = cursor;
  for (let s = seqCount; s >= 1; s--) {
    const start = (s - 1) * 13;
    const slice = units.slice(start, start + 13);
    const seqByte = s === seqCount ? (s | 0x40) : s;
    writeFat32LfnEntry(dir, pos, seqByte, isDeleted, chksum, slice);
    pos += 32;
  }
  dir.set(shortBuf, pos);
  if (isDeleted) dir[pos] = 0xe5;
  dir[pos + 11] = attr;
  writeU16Le(dir, pos + 20, (cluster >>> 16) & 0xffff);
  writeU16Le(dir, pos + 26, cluster & 0xffff);
  writeU32Le(dir, pos + 28, sizeBytes);
  return pos + 32;
}

/**
 * Stamps a minimal valid FAT32 volume inside `img` starting at `partStartLba`.
 * Layout (1 sector = 1 cluster = 512 bytes):
 *   reserved = 2, numFats = 2, fatSize = 2 -> data starts at relLba 6 (cluster 2).
 *   cluster 2: root directory
 *   cluster 3: $Recycle.Bin directory
 *   cluster 4: optional $I file payload
 *   cluster 5: $R file payload
 */
function populateFat32Partition(
  img: Uint8Array,
  partStartLba: number,
  options: {
    volumeLabel: string;
    includeIFile: boolean;
    iOrigPath?: string;
    rShortName11: string;
    rLongName: string;
    rPayloadText: string;
    extraFile?: { shortName11: string; longName: string; text: string };
  }
): void {
  const bps = 512;
  const baseOff = partStartLba * bps;
  const reserved = 2;
  const numFats = 2;
  const fatSize = 2;
  const dataStartLba = partStartLba + reserved + numFats * fatSize;
  const clusterOff = (clus: number) => (dataStartLba + (clus - 2)) * bps;

  // VBR
  img[baseOff] = 0xeb;
  img[baseOff + 1] = 0x58;
  img[baseOff + 2] = 0x90;
  writeAscii(img, baseOff + 3, 'MSDOS5.0');
  writeU16Le(img, baseOff + 11, bps);
  img[baseOff + 13] = 1; // sectorsPerCluster
  writeU16Le(img, baseOff + 14, reserved);
  img[baseOff + 16] = numFats;
  writeU16Le(img, baseOff + 17, 0);
  img[baseOff + 21] = 0xf8;
  writeU32Le(img, baseOff + 32, 256);
  writeU32Le(img, baseOff + 36, fatSize);
  writeU32Le(img, baseOff + 44, 2); // rootCluster
  writeAscii(img, baseOff + 71, options.volumeLabel.padEnd(11, ' ').slice(0, 11));
  writeAscii(img, baseOff + 82, 'FAT32   ');
  img[baseOff + 510] = 0x55;
  img[baseOff + 511] = 0xaa;

  // FAT1 & FAT2 entries (cluster 2 & 3 EOC, 4 & 5 & 6 EOC)
  for (let f = 0; f < numFats; f++) {
    const fOff = baseOff + (reserved + f * fatSize) * bps;
    writeU32Le(img, fOff + 0, 0x0ffffff8);
    writeU32Le(img, fOff + 4, 0x0fffffff);
    writeU32Le(img, fOff + 8, 0x0fffffff); // clus 2 (root)
    writeU32Le(img, fOff + 12, 0x0fffffff); // clus 3 ($Recycle.Bin)
    writeU32Le(img, fOff + 16, 0x0fffffff); // clus 4 ($I)
    writeU32Le(img, fOff + 20, 0x0fffffff); // clus 5 ($R)
    writeU32Le(img, fOff + 24, 0x0fffffff); // clus 6 (extra)
  }

  // Root dir (cluster 2)
  const rootOff = clusterOff(2);
  let rCur = rootOff;
  rCur = writeFat32NamedEntry(img, rCur, '$RECYCL~1  ', '$Recycle.Bin', 0x10, 3, 0, false);
  if (options.extraFile) {
    const payload = new TextEncoder().encode(options.extraFile.text);
    img.set(payload, clusterOff(6));
    writeFat32NamedEntry(
      img,
      rCur,
      options.extraFile.shortName11,
      options.extraFile.longName,
      0x20,
      6,
      payload.length,
      true
    );
  }

  // $Recycle.Bin dir (cluster 3)
  const rbOff = clusterOff(3);
  let rbCur = rbOff;
  const rPayload = new TextEncoder().encode(options.rPayloadText);
  img.set(rPayload, clusterOff(5));
  if (options.includeIFile && options.iOrigPath) {
    const iBytes = buildRecycleBinIV2(options.iOrigPath, rPayload.length);
    img.set(iBytes, clusterOff(4));
    rbCur = writeFat32NamedEntry(
      img,
      rbCur,
      '$I1234A TXT',
      '$I1234AB.txt',
      0x20,
      4,
      iBytes.length,
      false
    );
  }
  writeFat32NamedEntry(
    img,
    rbCur,
    options.rShortName11,
    options.rLongName,
    0x20,
    5,
    rPayload.length,
    false
  );
}

function writeMbrEntry(
  img: Uint8Array,
  slot: number,
  typeCode: number,
  startLba: number,
  sectorCount: number
): void {
  const off = 446 + slot * 16;
  img[off + 4] = typeCode;
  writeU32Le(img, off + 8, startLba);
  writeU32Le(img, off + 12, sectorCount);
  img[510] = 0x55;
  img[511] = 0xaa;
}

function makeArtifact(overrides: Partial<RecoveredFileArtifact> & { id: string; name: string }): RecoveredFileArtifact {
  return {
    extension: overrides.name.split('.').pop()?.toLowerCase() || 'bin',
    category: 'docs',
    sizeBytes: 1024,
    sizeFormatted: '1.0 KB',
    path: `\\Docs\\${overrides.name}`,
    offsetBytes: 100 * 512,
    startLba: 100,
    confidencePct: 95,
    status: 'Intact (Deleted Entry)',
    sourceMethod: 'FAT32 0xE5',
    entryStatus: 'deleted',
    extractPayload: async () => new TextEncoder().encode(`payload:${overrides.id}`),
    ...overrides
  };
}

describe('Multi-Partition Deleted File Recovery & Isolation', () => {
  it('isolates $Recycle.Bin $I/$R correlation, combines detectedFilesystem, tags provenance, and keeps progress monotonic', async () => {
    const sectorSize = 512;
    const totalSectors = 1024;
    const img = new Uint8Array(totalSectors * sectorSize);

    // Partition 1: FAT32 at LBA 64..319 WITH $I1234AB.txt -> C:\Secret\p1_private.txt
    writeMbrEntry(img, 0, 0x0c, 64, 256);
    populateFat32Partition(img, 64, {
      volumeLabel: 'PART_ONE',
      includeIFile: true,
      iOrigPath: 'C:\\Secret\\p1_private.txt',
      rShortName11: '$R1234A TXT',
      rLongName: '$R1234AB.txt',
      rPayloadText: 'partition-one-confidential-content',
      extraFile: { shortName11: 'REPORT  TXT', longName: 'report.txt', text: 'p1-report-body' }
    });

    // Partition 2: FAT32 at LBA 384..639 WITHOUT $I file, same $R1234AB.txt name
    writeMbrEntry(img, 1, 0x0c, 384, 256);
    populateFat32Partition(img, 384, {
      volumeLabel: 'PART_TWO',
      includeIFile: false,
      rShortName11: '$R1234A TXT',
      rLongName: '$R1234AB.txt',
      rPayloadText: 'partition-two-distinct-content-bytes-extra',
      extraFile: { shortName11: 'REPORT  TXT', longName: 'report.txt', text: 'p2-report-body' }
    });

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'dual_fat32.img' };
    const progressPctLog: number[] = [];
    const progressTextLog: string[] = [];

    const res = await scanDeletedFilesReal(target, {
      includeUnallocatedCarving: false,
      scanDepth: 'standard',
      onProgress: info => {
        progressPctLog.push(info.percent);
        progressTextLog.push(info.statusText);
      }
    });

    // Detected partitions summary preserved
    assert.ok(res.detectedPartitions, 'detectedPartitions should be populated');
    assert.equal(res.detectedPartitions!.length, 2);
    assert.equal(res.detectedPartitions![0].startLba, 64);
    assert.equal(res.detectedPartitions![1].startLba, 384);
    assert.match(res.detectedFilesystem, /FAT32/);
    assert.match(res.detectedFilesystem, /2개 파티션/);

    // Progress must NEVER jump backward across partitions
    for (let i = 1; i < progressPctLog.length; i++) {
      assert.ok(
        progressPctLog[i] >= progressPctLog[i - 1],
        `Progress jumped backward: ${progressPctLog[i - 1]} -> ${progressPctLog[i]} (${progressTextLog[i]})`
      );
    }
    assert.ok(
      progressTextLog.some(t => t.includes('[파티션 1/2')) &&
        progressTextLog.some(t => t.includes('[파티션 2/2')),
      'Multi-partition status text should prefix [파티션 i/N]'
    );

    // Partition 1's $R file IS restored to p1_private.txt
    const p1Files = res.files.filter(f => f.partitionStartLba === 64);
    const p2Files = res.files.filter(f => f.partitionStartLba === 384);
    assert.ok(p1Files.length >= 2, 'Expected artifacts from Partition 1');
    assert.ok(p2Files.length >= 2, 'Expected artifacts from Partition 2');

    assert.equal(res.detectedPartitions![0].fileCount, p1Files.length);
    assert.equal(res.detectedPartitions![1].fileCount, p2Files.length);

    assert.ok(
      p1Files.some(f => f.name === 'p1_private.txt' && f.recycleBinRecovered),
      'Partition 1 $R file should be restored via Partition 1 $I metadata'
    );

    // CRITICAL: Partition 2's $R1234AB.txt MUST NOT be renamed by Partition 1's $I file
    assert.ok(
      !p2Files.some(f => f.name === 'p1_private.txt' || f.recycleBinRecovered),
      'Partition 2 $R file must NOT inherit Partition 1 $Recycle.Bin $I metadata'
    );
    assert.ok(
      p2Files.some(f => f.name === '$R1234AB.txt'),
      'Partition 2 orphan $R1234AB.txt should retain its own name'
    );

    // Provenance tags attached cleanly
    assert.ok(p1Files.every(f => f.partitionIndex === 1 && f.partitionLabel?.startsWith('P1 ')));
    assert.ok(p2Files.every(f => f.partitionIndex === 2 && f.partitionLabel?.startsWith('P2 ')));
  });

  it('keeps Partition 1 recoverable when Partition 2 is BitLocker encrypted and combines FS summary', async () => {
    const sectorSize = 512;
    const totalSectors = 1024;
    const img = new Uint8Array(totalSectors * sectorSize);

    writeMbrEntry(img, 0, 0x0c, 64, 256);
    populateFat32Partition(img, 64, {
      volumeLabel: 'OPEN_FAT',
      includeIFile: false,
      rShortName11: '$R9999A TXT',
      rLongName: '$R9999AB.txt',
      rPayloadText: 'readable-from-p1',
      extraFile: { shortName11: 'NOTES   TXT', longName: 'notes.txt', text: 'alive-notes' }
    });

    // Partition 2: BitLocker signature (-FVE-FS-) at LBA 384
    writeMbrEntry(img, 1, 0x07, 384, 256);
    const blOff = 384 * sectorSize;
    img[blOff] = 0xeb;
    img[blOff + 1] = 0x58;
    img[blOff + 2] = 0x90;
    writeAscii(img, blOff + 3, '-FVE-FS-');
    writeU16Le(img, blOff + 11, 512);
    img[blOff + 13] = 8;
    img[blOff + 510] = 0x55;
    img[blOff + 511] = 0xaa;

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'mixed_fat_bl.img' };
    const res = await scanDeletedFilesReal(target, {
      includeUnallocatedCarving: false,
      scanDepth: 'standard'
    });

    assert.equal(res.detectedPartitions?.length, 2);
    assert.equal(res.detectedPartitions?.[0].filesystem, 'FAT32');
    assert.equal(res.detectedPartitions?.[1].encryptedKind, 'BitLocker');
    assert.match(res.detectedFilesystem, /FAT32/);
    assert.match(res.detectedFilesystem, /BitLocker/);
    assert.ok(res.encryptedVolumes && res.encryptedVolumes.length === 1);
    assert.ok(res.files.some(f => f.name === 'notes.txt' && f.partitionStartLba === 64));
  });

  it('prevents cross-partition duplicate collapse and separates multi-partition exports safely', () => {
    const p1Report = makeArtifact({
      id: 'p1-rep',
      name: 'report.pdf',
      sizeBytes: 4096,
      startLba: 120,
      offsetBytes: 120 * 512,
      partitionIndex: 1,
      partitionLabel: 'P1 NTFS',
      partitionStartLba: 64,
      partitionScheme: 'MBR'
    });
    const p2Report = makeArtifact({
      id: 'p2-rep',
      name: 'report.pdf',
      sizeBytes: 4096,
      startLba: 420,
      offsetBytes: 420 * 512,
      partitionIndex: 2,
      partitionLabel: 'P2 FAT32',
      partitionStartLba: 384,
      partitionScheme: 'MBR'
    });
    const carvedOnly = makeArtifact({
      id: 'carved-1',
      name: 'carved_0001.jpg',
      category: 'photos',
      extension: 'jpg',
      sizeBytes: 2048,
      startLba: 900,
      offsetBytes: 900 * 512,
      path: '\\__Unallocated_Carved\\carved_0001.jpg',
      entryStatus: 'carved',
      collisionState: 'carved_unallocated'
    });

    // Same name+size across different partitions are NOT marked duplicate
    const dupIds = identifyDuplicateArtifactIds([p1Report, p2Report]);
    assert.equal(dupIds.size, 0);

    // Same startLba but different explicit offsetBytes are NOT merged by deduplicator
    const sameLbaDiffOffset = [
      makeArtifact({ id: 'a1', name: 'x.bin', startLba: 120, offsetBytes: 120 * 512 }),
      makeArtifact({ id: 'a2', name: 'x.bin', startLba: 120, offsetBytes: 500 * 512 })
    ];
    assert.equal(deduplicateRecoveredArtifacts(sameLbaDiffOffset).length, 2);

    // Export path isolation when separatePartitions=true
    const usedMulti = new Set<string>();
    const out1 = resolveUniqueExportPath(p1Report, true, usedMulti, { separatePartitions: true });
    const out2 = resolveUniqueExportPath(p2Report, true, usedMulti, { separatePartitions: true });
    assert.equal(out1.exportRelPath, 'P1_NTFS_LBA64/Docs/report.pdf');
    assert.equal(out2.exportRelPath, 'P2_FAT32_LBA384/Docs/report.pdf');

    // Single-partition export remains unchanged
    const usedSingle = new Set<string>();
    const outSingle = resolveUniqueExportPath(p1Report, true, usedSingle, { separatePartitions: false });
    assert.equal(outSingle.exportRelPath, 'Docs/report.pdf');

    // Partition filtering works for specific startLba and unassigned carved
    const baseFilter = {
      triagePreset: 'all' as const,
      entryStatusFilter: 'all' as const,
      gradeFilter: 'all' as const,
      hideNoiseArtifacts: false,
      sourceFilter: 'all' as const,
      sizeFilter: 'all' as const,
      customMinKb: '',
      customMaxKb: '',
      timeFilter: 'all' as const,
      selectedFolderPath: '__ALL__',
      artifactCategoryFilter: 'all',
      artifactExtFilter: 'all',
      artifactCollisionFilter: 'all',
      artifactValidationFilter: 'all',
      sortField: 'name' as const,
      sortDir: 'asc' as const
    };
    const all = [p1Report, p2Report, carvedOnly];
    assert.equal(filterAndSortRecoveryArtifacts(all, { ...baseFilter, partitionFilter: 64 }, null).length, 1);
    assert.equal(filterAndSortRecoveryArtifacts(all, { ...baseFilter, partitionFilter: 384 }, null).length, 1);
    assert.equal(filterAndSortRecoveryArtifacts(all, { ...baseFilter, partitionFilter: 'carved' }, null).length, 1);
    assert.equal(filterAndSortRecoveryArtifacts(all, { ...baseFilter, partitionFilter: 'all' }, null).length, 3);

    // CSV & Manifest include Partition provenance
    const csv = buildArtifactCsv(all);
    assert.match(csv, /^﻿Partition,Name,Path,/);
    assert.match(csv, /P1 NTFS,report\.pdf/);
    assert.match(csv, /P2 FAT32,report\.pdf/);

    const manifestItem = buildRecoveryManifestItem(p1Report, out1.exportRelPath, 4096, 0x12345678);
    assert.equal(manifestItem.partitionIndex, 1);
    assert.equal(manifestItem.partitionLabel, 'P1 NTFS');
    assert.equal(manifestItem.partitionStartLba, 64);
  });

  it('round-trips detectedPartitions and artifact partition provenance in scan document JSON', async () => {
    const p1Art = makeArtifact({
      id: 'doc-p1',
      name: 'alpha.txt',
      sizeBytes: 12,
      partitionIndex: 1,
      partitionLabel: 'P1 NTFS',
      partitionStartLba: 64,
      partitionScheme: 'GPT'
    });
    const p2Art = makeArtifact({
      id: 'doc-p2',
      name: 'beta.txt',
      sizeBytes: 12,
      partitionIndex: 2,
      partitionLabel: 'P2 exFAT',
      partitionStartLba: 2048,
      partitionScheme: 'GPT'
    });

    const doc = await serializeScanDocument({
      appEngineVersion: '4.9.3',
      activeScenario: 'deleted_files',
      targetSnapshot: { targetMode: 'file', targetLabel: 'multi.img' },
      scanOptions: {
        fileFilterType: 'all',
        scanDepth: 'deep',
        scanScopeMode: 'full_media',
        customStartLba: 0,
        customEndLba: 0,
        includeJournalAndCarving: true,
        preserveFolderStructure: true,
        maxScanMb: 32,
        cloneStartLba: 0,
        cloneSectorSpan: 2048,
        carveTargetLba: 0,
        carveInputHex: '',
        mftTargetLba: 2048,
        wipeMode: 3,
        wipeSeedStr: '0x0',
        wipeTargetLba: 0,
        sanitizeApplyPatch: false
      },
      completionSummaryData: {
        scenarioTitle: 'DELETED FILES',
        driveModel: 'multi.img',
        totalFilesScanCount: 100,
        recoveredFilesCount: 2,
        successRatePct: 95,
        totalBytesFormatted: '24 B',
        durationSeconds: 1,
        recoveredItemList: []
      },
      executionLog: [],
      resultSummary: {
        type: 'deleted_files',
        files: [p1Art, p2Art],
        detectedFilesystem: 'NTFS + exFAT (2개 파티션)',
        detectedPartitions: [
          { index: 1, startLba: 64, endLba: 2047, filesystem: 'NTFS', label: 'P1 NTFS', scheme: 'GPT', fileCount: 1 },
          { index: 2, startLba: 2048, endLba: 4095, filesystem: 'exFAT', label: 'P2 exFAT', scheme: 'GPT', fileCount: 1 }
        ],
        scannedCount: 100
      },
      artifacts: [p1Art, p2Art]
    });

    const parsed = parseScanDocumentJson(JSON.stringify(doc));
    const hydratedArts = hydrateArtifactsFromScanDocument(parsed);
    const hydratedSummary = hydrateResultSummaryFromScanDocument(parsed, hydratedArts);

    assert.equal(hydratedArts[0].partitionLabel, 'P1 NTFS');
    assert.equal(hydratedArts[1].partitionStartLba, 2048);
    assert.ok(hydratedSummary && hydratedSummary.type === 'deleted_files');
    assert.equal(hydratedSummary.detectedPartitions?.length, 2);
    assert.equal(hydratedSummary.detectedPartitions?.[1].filesystem, 'exFAT');
  });
});
