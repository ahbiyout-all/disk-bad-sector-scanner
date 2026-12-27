import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SavedScanRecord, VbrBootInfo } from '../src/types';
import { BAD_SECTOR_DEMO_DRIVE_ID } from '../src/utils/demoScanScenario';
import {
  resolveScanDepthProfile,
  type RawMediaTarget,
  type RecoveredFileArtifact,
  type ScanCoverageReport
} from '../src/utils/recovery/recoveryMediaIo';
import { scanExt4PartitionDeletedFiles } from '../src/utils/recovery/deletedFiles/ext4Scanner';
import { scanNtfsPartitionDeletedFiles } from '../src/utils/recovery/deletedFiles/ntfsScanner';
import { scanFat32PartitionDeletedFiles } from '../src/utils/recovery/deletedFiles/fat32Scanner';
import { scanExfatPartitionDeletedFiles } from '../src/utils/recovery/deletedFiles/exfatScanner';
import type { FilesystemPartitionScanContext, VbrFilesystemScanContext } from '../src/utils/recovery/deletedFiles/scannerTypes';
import { ModalNoticeBanner } from '../src/components/shared/ModalNoticeBanner';
import { ModalEmptyState } from '../src/components/shared/ModalEmptyState';
import { ReportModal } from '../src/components/ReportModal';
import { PartitionRecoveryWorkbench } from '../src/components/PartitionRecoveryWorkbench';

function makeBaseContext(bytes: Uint8Array): {
  ctx: FilesystemPartitionScanContext;
  state: { detectedFs: string; entriesScanned: number; logs: string[]; recovered: RecoveredFileArtifact[] };
} {
  const state = {
    detectedFs: 'Raw',
    entriesScanned: 0,
    logs: [] as string[],
    recovered: [] as RecoveredFileArtifact[]
  };
  const target: RawMediaTarget = { kind: 'hex_buffer', bytes, label: 'synthetic-fixture.img' };
  const depthProfile = resolveScanDepthProfile('standard');
  const buildCoverageReport = (): ScanCoverageReport => ({
    appliedDepth: 'standard',
    isCustomProfile: false,
    isTruncated: false,
    truncationReasons: [],
    stages: [],
    overallCoveragePct: 100
  });
  const ctx: FilesystemPartitionScanContext = {
    target,
    part: { startLba: 0, endLba: Math.max(0, Math.floor(bytes.length / 512) - 1), name: 'Synthetic' },
    sectorSize: 512,
    totalBytes: bytes.length,
    depth: 'standard',
    depthProfile,
    includeJournal: false,
    includeCarve: false,
    filter: 'all',
    options: {
      onLog: msg => state.logs.push(msg)
    },
    priorArtifacts: [],
    recovered: state.recovered,
    recycleBinIMap: new Map(),
    knownNameHints: [],
    discoveredOffsets: new Set(),
    activeByteSpansRaw: [],
    partitionCursors: [],
    maxMftRecordsCap: 64,
    maxDirQueueCap: 16,
    activeFilesPerFsCap: 32,
    getTotalEntriesScanned: () => state.entriesScanned,
    addEntriesScanned: delta => { state.entriesScanned += delta; },
    setDetectedFs: fsName => { state.detectedFs = fsName; },
    upsertStageCoverage: () => {},
    buildCoverageReport,
    emitProgressWithLiveFiles: () => {}
  };
  return { ctx, state };
}

function makeVbrContext(
  bytes: Uint8Array,
  vbr: Uint8Array,
  vbrInfo: VbrBootInfo
): { ctx: VbrFilesystemScanContext; state: ReturnType<typeof makeBaseContext>['state'] } {
  const { ctx, state } = makeBaseContext(bytes);
  return {
    ctx: {
      ...ctx,
      vbr,
      vbrInfo,
      bps: 512,
      spc: 1,
      clusterBytes: 512
    },
    state
  };
}

function writeU16Le(buf: Uint8Array, off: number, val: number) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
}

function writeU32Le(buf: Uint8Array, off: number, val: number) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

test('deletedFiles/ext4Scanner detects synthetic ext4 superblock magic 0xEF53', async () => {
  const buf = new Uint8Array(64 * 1024);
  // ext4 superblock starts at byte offset 1024
  writeU32Le(buf, 1024 + 0x00, 32); // inodes_count
  writeU32Le(buf, 1024 + 0x04, 64); // blocks_count
  writeU32Le(buf, 1024 + 0x14, 1); // first_data_block
  writeU32Le(buf, 1024 + 0x18, 0); // block_size = 1024
  writeU32Le(buf, 1024 + 0x20, 8192); // blocks_per_group
  writeU32Le(buf, 1024 + 0x28, 32); // inodes_per_group
  writeU16Le(buf, 1024 + 0x38, 0xef53); // ext4 magic
  writeU16Le(buf, 1024 + 0x58, 256); // inode_size
  const { ctx, state } = makeBaseContext(buf);
  await scanExt4PartitionDeletedFiles(ctx);
  assert.equal(state.detectedFs, 'ext4');
});

test('deletedFiles/ntfsScanner parses synthetic NTFS VBR safely on minimal image', async () => {
  const buf = new Uint8Array(32 * 1024);
  const vbr = buf.subarray(0, 512);
  vbr.set([0xeb, 0x52, 0x90]);
  vbr.set(new TextEncoder().encode('NTFS    '), 3);
  writeU16Le(vbr, 11, 512);
  vbr[13] = 1; // spc
  writeU32Le(vbr, 0x30, 4); // MFT start LCN
  writeU32Le(vbr, 0x38, 8); // MFTMirr start LCN
  vbr[0x40] = 0xf6; // -10 => 1024B MFT record
  vbr[510] = 0x55;
  vbr[511] = 0xaa;
  const { ctx, state } = makeVbrContext(buf, vbr, {
    filesystem: 'NTFS',
    oemId: 'NTFS',
    bytesPerSector: 512,
    sectorsPerCluster: 1,
    clusterSizeBytes: 512,
    signatureValid: true
  });
  await scanNtfsPartitionDeletedFiles(ctx);
  assert.ok(state.logs.some(l => l.includes('[NTFS $MFT]')));
});

test('deletedFiles/fat32Scanner scans synthetic FAT32 volume and root directory cluster', async () => {
  const buf = new Uint8Array(32 * 1024);
  const vbr = buf.subarray(0, 512);
  writeU16Le(vbr, 11, 512);
  vbr[13] = 1;
  writeU16Le(vbr, 14, 2); // reservedSectors
  vbr[16] = 1; // numFats
  writeU32Le(vbr, 36, 2); // fatSizeSectors
  writeU32Le(vbr, 44, 2); // rootCluster
  // Data heap starts at sector (2 + 2 = 4) => byte 2048. Place a deleted 8.3 entry in root cluster 2.
  const dirOff = 4 * 512;
  const nameBytes = new TextEncoder().encode('?OTES   TXT');
  buf.set(nameBytes, dirOff);
  buf[dirOff] = 0xe5; // deleted marker
  buf[dirOff + 11] = 0x20; // archive attribute
  writeU16Le(buf, dirOff + 26, 3); // first cluster lo = 3
  writeU32Le(buf, dirOff + 28, 12); // file size = 12 bytes
  // File content at cluster 3 (sector 5 = byte 2560)
  buf.set(new TextEncoder().encode('hello world!'), 5 * 512);

  const { ctx, state } = makeVbrContext(buf, vbr, {
    filesystem: 'FAT32',
    oemId: 'MSDOS5.0',
    bytesPerSector: 512,
    sectorsPerCluster: 1,
    clusterSizeBytes: 512,
    signatureValid: true
  });
  await scanFat32PartitionDeletedFiles(ctx);
  assert.ok(state.logs.some(l => l.includes('[FAT32]')));
  assert.equal(state.recovered.length, 1);
  assert.match(state.recovered[0].name, /OTES\.TXT$/i);
});

test('deletedFiles/exfatScanner runs cleanly on synthetic exFAT VBR and directory cluster', async () => {
  const buf = new Uint8Array(32 * 1024);
  const vbr = buf.subarray(0, 512);
  vbr.set(new TextEncoder().encode('EXFAT   '), 3);
  writeU32Le(vbr, 80, 2); // fatOffsetSec
  writeU32Le(vbr, 84, 2); // fatLengthSec
  writeU32Le(vbr, 88, 4); // clusterHeapSec
  writeU32Le(vbr, 96, 2); // rootCluster
  const { ctx, state } = makeVbrContext(buf, vbr, {
    filesystem: 'exFAT',
    oemId: 'EXFAT',
    bytesPerSector: 512,
    sectorsPerCluster: 1,
    clusterSizeBytes: 512,
    signatureValid: true
  });
  await scanExfatPartitionDeletedFiles(ctx);
  assert.ok(state.logs.some(l => l.includes('[exFAT]')));
});

test('deletedFilesScanner.ts stays modular under 1,000 lines with all 4 FS modules present', () => {
  const countLines = (p: string) => fs.readFileSync(path.resolve(p), 'utf8').split(/\r?\n/).length;
  assert.ok(countLines('src/utils/recovery/deletedFilesScanner.ts') < 1000);
  for (const mod of ['ext4Scanner.ts', 'ntfsScanner.ts', 'fat32Scanner.ts', 'exfatScanner.ts', 'scannerTypes.ts']) {
    assert.ok(fs.existsSync(path.resolve('src/utils/recovery/deletedFiles', mod)), `Missing ${mod}`);
  }
});

test('shared ModalNoticeBanner (all 5 tones) and updated modals render via React SSR', () => {
  for (const tone of ['info', 'warning', 'danger', 'demo', 'success'] as const) {
    const html = renderToStaticMarkup(
      React.createElement(ModalNoticeBanner, {
        tone,
        title: `Notice ${tone}`,
        description: `Body ${tone}`
      })
    );
    assert.match(html, new RegExp(`data-notice-tone="${tone}"`));
    assert.match(html, new RegExp(`Notice ${tone}`));
  }

  const emptyHtml = renderToStaticMarkup(
    React.createElement(ModalEmptyState, {
      title: 'Empty State Title',
      description: 'Empty State Description'
    })
  );
  assert.match(emptyHtml, /Empty State Title/);

  const demoRecord: SavedScanRecord = {
    id: 'scan-demo-1',
    driveId: BAD_SECTOR_DEMO_DRIVE_ID,
    driveModel: 'DiskSentinel Demo 8MB',
    driveSerial: 'DEMO-001',
    driveCapacityGb: 0.01,
    date: '2026-12-21',
    timestamp: Date.now(),
    scanMode: 'full',
    totalBlocks: 64,
    goodCount: 58,
    normalCount: 2,
    slowCount: 2,
    criticalCount: 1,
    badCount: 1,
    badLbaList: [4096],
    healthScore: 72,
    durationSeconds: 3,
    avgLatencyMs: 12.5,
    maxLatencyMs: 420,
    smartSnapshot: [],
    recommendation: 'Simulated demo recommendation.'
  };
  const reportHtml = renderToStaticMarkup(
    React.createElement(ReportModal, { record: demoRecord, badBlocks: [], onClose: () => {} })
  );
  assert.match(reportHtml, /data-notice-tone="demo"/);

  const workbenchHtml = renderToStaticMarkup(
    React.createElement(PartitionRecoveryWorkbench, {
      en: false,
      uiMode: 'easy',
      result: {
        partitions: [],
        encryptedVolumes: [{ startLba: 2048, endLba: 4096, kind: 'BitLocker', note: 'FVE' }],
        totalSectorsScanned: 100,
        detectedScheme: 'GPT',
        diskTotalSectors: 10000,
        sectorSize: 512,
        optimalNonOverlappingIds: [],
        recommendedTargetScheme: 'GPT'
      } as any,
      canPatchImage: false,
      selectedPartitionIds: new Set<string>(),
      onTogglePartitionId: () => {},
      onSelectOptimalNonOverlapping: () => {},
      onSelectAllPartitions: () => {},
      patchTargetScheme: 'GPT',
      onChangePatchTargetScheme: () => {},
      patchPlan: null,
      backupConfirmed: false,
      diffAckChecked: false,
      onToggleDiffAck: () => {},
      onDownloadBackupSnapshot: () => {},
      onApplyVerifiedPatch: async () => {},
      onRollbackPatchedImage: async () => {},
      hasSessionRollback: false,
      isApplyingPatch: false,
      onBrowsePartitionFiles: () => {}
    })
  );
  assert.match(workbenchHtml, /data-notice-tone="warning"/);
  assert.match(workbenchHtml, /조건에 맞는 드라이브가 없습니다/);

  for (const modalFile of [
    'LbaFileTracerModal.tsx',
    'LbaImageClonerModal.tsx',
    'PartitionRecoveryWorkbench.tsx',
    'DiskHardwareDetailsModal.tsx',
    'ReportModal.tsx',
    'SectorHexPartitionModal.tsx'
  ]) {
    const src = fs.readFileSync(path.resolve('src/components', modalFile), 'utf8');
    assert.match(src, /ModalNoticeBanner/, `${modalFile} should use ModalNoticeBanner`);
  }
});
