import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { DiskDrive, SavedScanRecord, SectorBlock } from '../src/types';
import {
  buildCurrentSessionRecord,
  resolveActiveSessionScanMeta,
  resolveBadBlocksForScanRecord
} from '../src/hooks/useDiskScannerController';

function makeDrive(): DiskDrive {
  return {
    id: 'drv-ctrl-1',
    name: 'Test NVMe Drive',
    model: 'Test NVMe 1TB',
    serialNumber: 'SN-CTRL-001',
    firmware: '1.0',
    type: 'NVMe',
    capacityGb: 1000,
    totalSectors: 2000000,
    interface: 'PCIe 4.0 x4 NVMe',
    healthScore: 92,
    temperatureC: 39,
    powerOnHours: 1200,
    smartAttributes: []
  };
}

function makeRecord(overrides: Partial<SavedScanRecord> = {}): SavedScanRecord {
  return {
    id: 'rec-ctrl-1',
    driveId: 'drv-ctrl-1',
    driveModel: 'Test NVMe 1TB',
    driveSerial: 'SN-CTRL-001',
    driveCapacityGb: 1000,
    date: '2026-12-24 02:55:00',
    timestamp: Date.UTC(2026, 11, 24, 2, 55, 0),
    scanMode: 'full',
    totalBlocks: 4,
    goodCount: 3,
    normalCount: 0,
    slowCount: 0,
    criticalCount: 0,
    badCount: 1,
    badLbaList: [4096],
    healthScore: 75,
    durationSeconds: 42,
    avgLatencyMs: 3.1,
    maxLatencyMs: 650,
    smartSnapshot: [],
    recommendation: 'Monitor bad sector trend.',
    ...overrides
  };
}

test('resolveActiveSessionScanMeta prefers active task bounds and falls back to defaults', () => {
  const withTask = resolveActiveSessionScanMeta({
    activeTask: {
      scanMode: 'quick',
      methodId: 'nvme_multiqueue_direct',
      precisionOptions: { precisionLevel: 'multi_point' },
      startBlock: 10,
      endBlock: 99
    },
    scanMode: 'full',
    selectedMethodId: 'hdd_sequential_zone',
    precisionLevel: 'standard'
  });

  assert.equal(withTask.scanMode, 'quick');
  assert.equal(withTask.methodId, 'nvme_multiqueue_direct');
  assert.equal(withTask.precisionLevel, 'multi_point');
  assert.deepEqual(withTask.targetBlockRange, { startBlock: 10, endBlock: 99 });

  const fallback = resolveActiveSessionScanMeta({
    activeTask: null,
    scanMode: 'full',
    selectedMethodId: 'hdd_sequential_zone',
    precisionLevel: 'exhaustive_drill'
  });

  assert.equal(fallback.scanMode, 'full');
  assert.equal(fallback.methodId, 'hdd_sequential_zone');
  assert.equal(fallback.precisionLevel, 'exhaustive_drill');
  assert.equal(fallback.targetBlockRange, undefined);
});

test('resolveBadBlocksForScanRecord uses live matching blocks and falls back to recorded LBAs', () => {
  const liveBlocks: SectorBlock[] = [
    { id: 0, lba: 0, endLba: 1023, status: 'good', responseTimeMs: 1.5 },
    { id: 1, lba: 4096, endLba: 5119, status: 'bad', responseTimeMs: -1, errorCode: 'UNC-LIVE' }
  ];

  // Active drive matches & fault counts match -> returns live block
  const matched = resolveBadBlocksForScanRecord(makeRecord(), liveBlocks, 'drv-ctrl-1');
  assert.equal(matched.length, 1);
  assert.equal(matched[0].errorCode, 'UNC-LIVE');

  // Healthy active record returns empty array
  const clean = resolveBadBlocksForScanRecord(
    makeRecord({ badCount: 0, badLbaList: [] }),
    liveBlocks,
    'drv-ctrl-1'
  );
  assert.deepEqual(clean, []);

  // Different drive -> synthesizes recorded UNC blocks
  const synthetic = resolveBadBlocksForScanRecord(
    makeRecord({ badCount: 2, badLbaList: [1000, 2000] }),
    liveBlocks,
    'other-drive'
  );
  assert.equal(synthetic.length, 2);
  assert.equal(synthetic[0].lba, 1000);
  assert.equal(synthetic[1].lba, 2000);
  assert.equal(synthetic[0].errorCode, 'UNC (Recorded Bad LBA)');
});

test('buildCurrentSessionRecord snapshots active drive metrics accurately', () => {
  const blocks: SectorBlock[] = [
    { id: 0, lba: 0, endLba: 127, status: 'good', responseTimeMs: 2.0 },
    { id: 1, lba: 128, endLba: 255, status: 'bad', responseTimeMs: -1, errorCode: 'UNC' }
  ];
  const record = buildCurrentSessionRecord(
    makeDrive(),
    {
      scanMode: 'full',
      methodId: 'nvme_multiqueue_direct',
      precisionLevel: 'standard'
    },
    blocks,
    30
  );
  assert.equal(record.driveId, 'drv-ctrl-1');
  assert.equal(record.goodCount, 1);
  assert.equal(record.badCount, 1);
  assert.deepEqual(record.badLbaList, [128]);
  assert.equal(record.durationSeconds, 30);
});

test('App.tsx stays decoupled from core state orchestration via useDiskScannerController', () => {
  const root = process.cwd();
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const ctrlSrc = fs.readFileSync(path.join(root, 'src/hooks/useDiskScannerController.ts'), 'utf8');

  assert.ok(!appSrc.includes('useState('), 'App.tsx should not hold direct useState calls');
  assert.ok(!appSrc.includes('useEffect('), 'App.tsx should not hold direct useEffect calls');
  assert.ok(!appSrc.includes('useRef('), 'App.tsx should not hold direct useRef calls');
  assert.ok(appSrc.includes('useDiskScannerController'));
  assert.ok(ctrlSrc.includes('useAppPreferences'));
  assert.ok(ctrlSrc.includes('useHardwareDrives'));
  assert.ok(ctrlSrc.includes('useSurfaceScanEngine'));
  assert.ok(ctrlSrc.includes('useWinpeSession'));
  assert.ok(ctrlSrc.includes('useWatchdogAndHistory'));
  assert.ok(ctrlSrc.includes('useRecoveryWizardController'));
  assert.ok(ctrlSrc.includes('useHardwareSafetyEffects'));
  assert.ok(ctrlSrc.includes('useCommandPaletteAndShortcuts'));
});
