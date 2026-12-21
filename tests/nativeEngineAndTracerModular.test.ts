import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DiskDrive, LbaAffectedFileRecord } from '../src/types';

import {
  KNOWN_USB_STORAGE_VENDORS,
  BYTES_PER_DECIMAL_MB,
  DEFAULT_SURFACE_PRECISION_OPTIONS,
  buildScanBlockSequence,
  classifyLatencyWithThresholds,
  classifyResponseBucket,
  computeBatchWeightedThroughputMbSec,
  computeThroughputMbSec,
  createEmptyResponseBuckets,
  decodeAtaIdentifyBytes,
  decodeNvmeIdentifyBytes,
  estimateSurfaceCoverageMetrics,
  pickSafeWinpeOutputVolume,
  resolveEffectiveLatencyThresholds,
  resolveMediaScanChunkSectors,
  resolveTypicalSpeedBandLabel,
  summarizeWinpeEnvironment
} from '../src/utils/nativeDriveEngine';
import { computeBufferCrc32Hex } from '../src/utils/nativeEngine/scanBucketsAndMath';
import {
  findBadSectorOverlap,
  formatCollisionLabel,
  looksLikeExfatDirCluster,
  looksLikeFat32DirCluster,
  mapNativeCollisionCode,
  mapNativeJournalSource,
  mergeNumericSpans,
  pointInMergedSpans
} from '../src/utils/recovery/deletedFiles/scannerHelpers';
import {
  buildDirectoryHierarchy,
  collectExpandableNodeIds,
  countDirSubtreeFiles,
  getFileNodeKey,
  getSeverityCellClasses,
  getSeverityTextLabel,
  getSeverityTextTone
} from '../src/components/lbaTracer/tracerTreeHelpers';
import { ModalNoticeBanner } from '../src/components/shared/ModalNoticeBanner';
import { ModalEmptyState } from '../src/components/shared/ModalEmptyState';
import { GuidedGoalCards } from '../src/components/GuidedGoalCards';

const makeDrive = (overrides: Partial<DiskDrive> = {}): DiskDrive => ({
  id: 'drive-tauri-physical-1',
  name: 'Test NVMe',
  model: 'Test NVMe Drive',
  serialNumber: 'SN123456',
  firmware: '1.0',
  type: 'NVMe',
  capacityGb: 1000,
  totalSectors: 1_000_000,
  interface: 'NVMe PCIe 4.0 x4',
  healthScore: 98,
  temperatureC: 38,
  powerOnHours: 120,
  mountPoint: 'D:',
  smartAttributes: [],
  hardwareSpecs: {
    logicalSectorSize: 512,
    physicalSectorSize: 4096
  } as DiskDrive['hardwareSpecs'],
  ...overrides
});

const writeAtaAscii = (buf: number[], startWord: number, wordCount: number, text: string) => {
  const padded = text.padEnd(wordCount * 2, ' ');
  for (let w = 0; w < wordCount; w++) {
    const off = (startWord + w) * 2;
    const c1 = padded.charCodeAt(w * 2);
    const c2 = padded.charCodeAt(w * 2 + 1);
    // ATA swaps byte pairs within each 16-bit word
    buf[off] = c2;
    buf[off + 1] = c1;
  }
};

const writeLeU16 = (buf: number[], wordIndex: number, value: number) => {
  buf[wordIndex * 2] = value & 0xff;
  buf[wordIndex * 2 + 1] = (value >>> 8) & 0xff;
};

const writeLeU32AtByte = (buf: number[], offset: number, value: number) => {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
};

test('nativeEngine/usbVendors and re-exports expose core vendor mappings', () => {
  assert.ok(KNOWN_USB_STORAGE_VENDORS[0x04e8]?.name.includes('Samsung'));
  assert.ok(KNOWN_USB_STORAGE_VENDORS[0x174c]?.name.includes('ASMedia'));
  assert.ok(Object.keys(KNOWN_USB_STORAGE_VENDORS).length >= 20);
  assert.equal(BYTES_PER_DECIMAL_MB, 1_000_000);
});

test('nativeEngine/scanBucketsAndMath classifies buckets, sequences, throughput, and CRC32', () => {
  const buckets = createEmptyResponseBuckets();
  assert.deepEqual(buckets, {
    lt5ms: 0,
    lt20ms: 0,
    lt50ms: 0,
    lt150ms: 0,
    lt500ms: 0,
    gt500ms: 0,
    bad: 0
  });
  assert.equal(classifyResponseBucket('good', 2), 'lt5ms');
  assert.equal(classifyResponseBucket('normal', 19), 'lt20ms');
  assert.equal(classifyResponseBucket('normal', 45), 'lt50ms');
  assert.equal(classifyResponseBucket('slow', 120), 'lt150ms');
  assert.equal(classifyResponseBucket('slow', 400), 'lt500ms');
  assert.equal(classifyResponseBucket('critical', 600), 'gt500ms');
  assert.equal(classifyResponseBucket('bad', 10), 'bad');
  assert.equal(classifyResponseBucket('good', -1), 'bad');

  const quick = buildScanBlockSequence(30, 0, 29, 'quick', 'read');
  assert.deepEqual(quick.map(q => q.blockIndex), [0, 10, 20]);
  assert.ok(quick.every(q => q.passSide === 'sequential'));

  const butterfly = buildScanBlockSequence(5, 0, 4, 'full', 'butterfly');
  assert.deepEqual(butterfly, [
    { blockIndex: 0, passSide: 'outer' },
    { blockIndex: 4, passSide: 'inner' },
    { blockIndex: 1, passSide: 'outer' },
    { blockIndex: 3, passSide: 'inner' },
    { blockIndex: 2, passSide: 'outer' }
  ]);

  assert.equal(computeThroughputMbSec(1_000_000, 1000), 1);
  assert.equal(computeThroughputMbSec(0, 100), 0);
  assert.equal(computeThroughputMbSec(500_000, -1), 0);
  assert.equal(
    computeBatchWeightedThroughputMbSec([
      { bytesTransferred: 2_000_000, elapsedMs: 1000 },
      { bytesTransferred: 3_000_000, elapsedMs: 1500 }
    ]),
    2
  );
  // Harmonic average prevents outlier inflation
  const harmonic = computeBatchWeightedThroughputMbSec([
    { throughputMbSec: 100, weight: 1 },
    { throughputMbSec: 100, weight: 1 }
  ]);
  assert.equal(harmonic, 100);

  const nvme = makeDrive({ type: 'NVMe' });
  const hdd = makeDrive({ type: 'HDD', interface: 'SATA III' });
  assert.match(resolveTypicalSpeedBandLabel(nvme), /NVMe/);
  assert.match(resolveTypicalSpeedBandLabel(hdd), /HDD/);
  assert.equal(resolveMediaScanChunkSectors(nvme), 4096);
  assert.equal(resolveMediaScanChunkSectors(hdd), 1024);

  const thresholds = resolveEffectiveLatencyThresholds(
    nvme,
    'nvme_multiqueue_direct',
    undefined,
    { ...DEFAULT_SURFACE_PRECISION_OPTIONS, slowThresholdOverrideMs: 80, criticalThresholdOverrideMs: 250 }
  );
  assert.deepEqual(thresholds, { goodMs: 20, slowMs: 80, criticalMs: 250 });
  assert.equal(classifyLatencyWithThresholds(5, thresholds), 'good');
  assert.equal(classifyLatencyWithThresholds(40, thresholds), 'normal');
  assert.equal(classifyLatencyWithThresholds(120, thresholds), 'slow');
  assert.equal(classifyLatencyWithThresholds(300, thresholds), 'critical');

  // Known IEEE CRC32 test vector: "123456789" => 0xCBF43926
  const vector = new TextEncoder().encode('123456789');
  assert.equal(computeBufferCrc32Hex(vector), 'CBF43926');

  const fullCov = estimateSurfaceCoverageMetrics(nvme, 100, {
    ...DEFAULT_SURFACE_PRECISION_OPTIONS,
    precisionLevel: 'full_surface'
  });
  assert.equal(fullCov.isFullSurface, true);
  assert.equal(fullCov.coveragePercent, 100);
  assert.equal(fullCov.estimatedReadSectors, 1_000_000);
});

test('nativeEngine/identifyAndFeatures decodes synthetic 512B ATA and NVMe Identify buffers', () => {
  // Synthetic ATA IDENTIFY buffer (512 bytes)
  const ata = new Array<number>(512).fill(0);
  writeLeU16(ata, 0, 0x0040); // fixed ATA device
  writeAtaAscii(ata, 10, 10, 'ATA-SN-001');
  writeAtaAscii(ata, 23, 4, 'FW1234');
  writeAtaAscii(ata, 27, 20, 'DiskSentinel Test SSD');
  writeLeU16(ata, 76, (1 << 3) | (1 << 8)); // SATA Gen3 + NCQ
  writeLeU16(ata, 75, 31); // QD 32
  writeLeU16(ata, 80, 1 << 11); // ACS-4
  writeLeU16(ata, 100, 0x0000);
  writeLeU16(ata, 101, 0x0010); // LBA48 = 0x100000 sectors
  writeLeU16(ata, 217, 0x0001); // non-rotating SSD
  const ataFields = decodeAtaIdentifyBytes(ata);
  assert.equal(ataFields.find(f => f.name.includes('Model'))?.decodedValue, 'DiskSentinel Test SSD');
  assert.equal(ataFields.find(f => f.name.includes('Serial'))?.decodedValue, 'ATA-SN-001');
  assert.equal(ataFields.find(f => f.name.includes('Firmware'))?.decodedValue, 'FW1234');
  assert.match(ataFields.find(f => f.name.includes('Rotation'))?.decodedValue ?? '', /Non-Rotating/);
  assert.match(ataFields.find(f => f.name.includes('SATA'))?.decodedValue ?? '', /QD 32/);

  // Synthetic NVMe IDENTIFY buffer (512 bytes)
  const nvme = new Array<number>(512).fill(0);
  nvme[0] = 0x4d;
  nvme[1] = 0x14; // Samsung VID 0x144D
  nvme[2] = 0x4d;
  nvme[3] = 0x14;
  for (let i = 0; i < 6; i++) nvme[4 + i] = 'SN9900'.charCodeAt(i);
  for (let i = 0; i < 12; i++) nvme[24 + i] = 'NVMeProModel'.charCodeAt(i);
  for (let i = 0; i < 4; i++) nvme[64 + i] = 'EXB7'.charCodeAt(i);
  nvme[77] = 5; // MDTS = 2^5 pages = 128 KiB
  writeLeU32AtByte(nvme, 80, (1 << 16) | (4 << 8) | 0); // NVMe 1.4.0
  nvme[263] = 4; // 5 power states
  nvme[265] = 1; // APST supported
  const nvmeFields = decodeNvmeIdentifyBytes(nvme);
  assert.match(nvmeFields.find(f => f.name.includes('Vendor'))?.rawHex ?? '', /0x144D/);
  assert.equal(nvmeFields.find(f => f.name.includes('Model'))?.decodedValue, 'NVMeProModel');
  assert.equal(nvmeFields.find(f => f.name.includes('Spec Version'))?.decodedValue, 'NVMe 1.4.0');
  assert.match(nvmeFields.find(f => f.name.includes('MDTS'))?.decodedValue ?? '', /128 KiB/);

  // Short buffers safely return empty arrays
  assert.deepEqual(decodeAtaIdentifyBytes([1, 2, 3]), []);
  assert.deepEqual(decodeNvmeIdentifyBytes([1, 2, 3]), []);
});

test('nativeEngine/winpeRuntime picks safest non-boot writable output volume', () => {
  const env = {
    isWinPE: true,
    edition: 'winpe-standalone' as const,
    systemDrive: 'X:',
    exeDir: 'X:\\Tools',
    webviewFixedRuntimePath: null,
    webviewUserDataFolder: null,
    hasExplorerShell: false,
    xDriveTotalBytes: 256 * 1024 * 1024,
    xDriveFreeBytes: 32 * 1024 * 1024,
    availRamBytes: 2048 * 1024 * 1024,
    totalRamBytes: 4096 * 1024 * 1024,
    memoryLoadPct: 50,
    firmwareMode: 'UEFI',
    offlineWindowsLetters: ['C:'],
    volumes: [
      { letter: 'X:', label: 'Boot', filesystem: 'NTFS', driveType: 3, driveIndex: null, freeBytes: 32e6, totalBytes: 256e6, isWinpeBoot: true, isOfflineWindows: false, isWritableCandidate: false },
      { letter: 'C:', label: 'OS', filesystem: 'NTFS', driveType: 3, driveIndex: 0, freeBytes: 500e9, totalBytes: 1e12, isWinpeBoot: false, isOfflineWindows: true, isWritableCandidate: true },
      { letter: 'E:', label: 'USB-Rescue', filesystem: 'exFAT', driveType: 2, driveIndex: 2, freeBytes: 64e9, totalBytes: 128e9, isWinpeBoot: false, isOfflineWindows: false, isWritableCandidate: true }
    ]
  };
  assert.equal(pickSafeWinpeOutputVolume(env, 0)?.letter, 'E:');
  assert.equal(pickSafeWinpeOutputVolume(env, 2)?.letter, 'C:');
  const summary = summarizeWinpeEnvironment(env, 0);
  assert.equal(summary.lowScratchSpace, true);
  assert.equal(summary.recommendedOutputRoot, 'E:\\DiskSentinel_Recovery');
});

test('deletedFiles/scannerHelpers handles spans immutably, bad-sector overlaps, and synthetic dir clusters', () => {
  const input = [
    { start: 10, end: 20 },
    { start: 15, end: 30 },
    { start: 40, end: 50 },
    { start: 50, end: 60 }
  ];
  const merged = mergeNumericSpans(input);
  assert.deepEqual(merged, [
    { start: 10, end: 30 },
    { start: 40, end: 60 }
  ]);
  // Verify original span object was NOT mutated
  assert.deepEqual(input[0], { start: 10, end: 20 });
  assert.equal(pointInMergedSpans(merged, 10), true);
  assert.equal(pointInMergedSpans(merged, 29), true);
  assert.equal(pointInMergedSpans(merged, 30), false);
  assert.equal(pointInMergedSpans(merged, 55), true);

  assert.deepEqual(
    findBadSectorOverlap([{ startLba: 100, endLba: 200 }], [{ startLba: 180, endLba: 220 }]),
    { overlaps: true, lba: 180 }
  );
  assert.deepEqual(
    findBadSectorOverlap([{ startLba: 100, endLba: 150 }], [{ startLba: 180, endLba: 220 }]),
    { overlaps: false }
  );

  // Synthetic FAT32 dir cluster fixture (". " dot entry)
  const fat32Buf = new Uint8Array(64);
  fat32Buf[0] = 0x2e;
  fat32Buf[1] = 0x20;
  assert.equal(looksLikeFat32DirCluster(fat32Buf), true);
  assert.equal(looksLikeFat32DirCluster(new Uint8Array(32)), false);

  // Synthetic exFAT dir cluster fixture (0x85 File entry marker)
  const exfatBuf = new Uint8Array(96);
  exfatBuf[32] = 0x85;
  assert.equal(looksLikeExfatDirCluster(exfatBuf), true);
  assert.equal(looksLikeExfatDirCluster(new Uint8Array(96)), false);

  assert.equal(mapNativeCollisionCode(0), 'intact');
  assert.equal(mapNativeCollisionCode(1), 'partial_collision');
  assert.equal(mapNativeCollisionCode(2), 'overwritten');
  assert.equal(mapNativeCollisionCode(3), 'bad_sector_overlap');
  assert.equal(mapNativeCollisionCode(4), 'carved_unallocated');

  assert.equal(mapNativeJournalSource(0x01 | 0x02 | 0x80, 1), '$MFT+$UsnJrnl+$I30');
  assert.equal(mapNativeJournalSource(0x40, 4), 'Carved');
  assert.equal(mapNativeJournalSource(0, 5), 'ext4');

  assert.equal(formatCollisionLabel('intact'), 'Recoverable (Intact)');
  assert.equal(formatCollisionLabel('partial_collision', 35), 'Partial Collision (35%)');
  assert.equal(formatCollisionLabel('bad_sector_overlap'), 'Bad Sector Overlap');
});

test('lbaTracer/tracerTreeHelpers builds nested directory tree and maps heatmap severities', () => {
  const files: LbaAffectedFileRecord[] = [
    {
      fileName: 'report.pdf',
      fullPath: '\\Users\\Docs\\report.pdf',
      filesystem: 'NTFS',
      mftRecordNumber: 42,
      fileSizeBytes: 1024,
      isDirectory: false,
      isSystemMetafile: false,
      matchConfidence: 'exact_extent',
      extents: []
    },
    {
      fileName: 'photo.jpg',
      fullPath: '\\Users\\Photos\\photo.jpg',
      filesystem: 'NTFS',
      mftRecordNumber: 55,
      fileSizeBytes: 2048,
      isDirectory: false,
      isSystemMetafile: false,
      matchConfidence: 'exact_extent',
      extents: []
    }
  ];

  const tree = buildDirectoryHierarchy(files);
  assert.equal(countDirSubtreeFiles(tree), 2);
  assert.ok(tree.children.has('Users'));
  assert.equal(countDirSubtreeFiles(tree.children.get('Users')!), 2);
  const expandable = collectExpandableNodeIds(tree, files);
  assert.ok(expandable.includes('node-disk'));
  assert.ok(expandable.includes('dir-\\Users\\Docs'));
  assert.ok(expandable.includes(getFileNodeKey(files[0], 0)));

  assert.match(getSeverityCellClasses('critical'), /rose/);
  assert.equal(getSeverityTextLabel('healthy'), '정상 (0%)');
  assert.match(getSeverityTextTone('high'), /red/);
});

test('shared UX components and GuidedGoalCards render cleanly via React SSR', () => {
  const bannerHtml = renderToStaticMarkup(
    React.createElement(ModalNoticeBanner, {
      tone: 'warning',
      title: '네이티브 환경 안내',
      description: 'Tauri IPC 연결이 필요합니다.'
    })
  );
  assert.match(bannerHtml, /data-notice-tone="warning"/);
  assert.match(bannerHtml, /네이티브 환경 안내/);

  const emptyHtml = renderToStaticMarkup(
    React.createElement(ModalEmptyState, {
      title: '결과 없음',
      description: '검색 조건을 조정해 보세요.'
    })
  );
  assert.match(emptyHtml, /결과 없음/);

  const goalsHtml = renderToStaticMarkup(
    React.createElement(GuidedGoalCards, {
      locale: 'ko',
      isScanning: false,
      onSelectGoal: () => {}
    })
  );
  assert.match(goalsHtml, /빠른 건강 점검/);
  assert.match(goalsHtml, /복구 마법사 열기/);
});

test('package.json hygiene removes unused runtime deps and core files stay modular', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.equal('dotenv' in (pkg.dependencies || {}), false);
  assert.equal('motion' in (pkg.dependencies || {}), false);
  assert.equal('vite' in (pkg.dependencies || {}), false);
  assert.ok('vite' in (pkg.devDependencies || {}));

  const countLines = (p: string) => fs.readFileSync(path.resolve(p), 'utf8').split(/\r?\n/).length;
  assert.ok(countLines('src/utils/nativeDriveEngine.ts') < 4200, 'nativeDriveEngine.ts should be slimmed below 4,200 lines');
  assert.ok(countLines('src/components/LbaFileTracerModal.tsx') < 2300, 'LbaFileTracerModal.tsx should be slimmed below 2,300 lines');
});
