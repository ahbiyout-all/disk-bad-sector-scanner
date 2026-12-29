import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { DiskDrive } from '../src/types';
import {
  decodeBase64ToUint8Array,
  executeHddScanBlockBatch,
  executePrecisionBlockBatch,
  executeRealPhysicalSectorProbe,
  getDriveIndexFromId,
  isSafeEraseTarget,
  isSystemOrBootDrive,
  queryTauriRawSectorBytes,
  reprobeSingleBlockPrecision
} from '../src/utils/nativeDriveEngine';
import {
  getDriveIndexFromId as directGetDriveIndex,
  isSystemOrBootDrive as directIsSystemOrBootDrive
} from '../src/utils/nativeEngine/tauriIoBridges';
import { isSafeEraseTarget as directIsSafeEraseTarget } from '../src/utils/nativeEngine/sectorProbeAndRepair';
import { executePrecisionBlockBatch as directExecutePrecisionBlockBatch } from '../src/utils/nativeEngine/precisionScanEngine';

const rootDir = path.resolve(import.meta.dirname, '..');

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drive-v478-test-1',
    name: 'Test HDD',
    model: 'WDC WD40EFPX-68C6CN0',
    serialNumber: 'WD-WX478TEST01',
    firmware: '82.00A82',
    capacityGb: 4000,
    type: 'HDD',
    interface: 'SATA 6Gb/s',
    totalSectors: 7_814_037_168,
    healthScore: 84,
    temperatureC: 41,
    powerOnHours: 12_000,
    smartAttributes: [
      { id: 5, name: 'Reallocated Sector Count', current: 98, worst: 98, threshold: 140, raw: '4', status: 'warning', description: 'Reallocated sectors' },
      { id: 197, name: 'Current Pending Sector Count', current: 99, worst: 99, threshold: 0, raw: '2', status: 'warning', description: 'Pending sectors' }
    ],
    ...overrides
  };
}

test('nativeDriveEngine cleanly splits probe, scan, and Tauri IO modules with 100% identity re-exports', () => {
  const enginePath = path.join(rootDir, 'src/utils/nativeDriveEngine.ts');
  const engineLines = fs.readFileSync(enginePath, 'utf8').split(/\r?\n/).length;
  assert.ok(
    engineLines < 1600,
    `Expected nativeDriveEngine.ts < 1,600 lines after v4.7.8 split, got ${engineLines}`
  );

  for (const mod of [
    'tauriIoBridges.ts',
    'sectorProbeAndRepair.ts',
    'precisionScanEngine.ts'
  ]) {
    assert.ok(
      fs.existsSync(path.join(rootDir, 'src/utils/nativeEngine', mod)),
      `Missing extracted module: src/utils/nativeEngine/${mod}`
    );
  }

  // Re-export identity checks
  assert.equal(getDriveIndexFromId, directGetDriveIndex);
  assert.equal(isSystemOrBootDrive, directIsSystemOrBootDrive);
  assert.equal(isSafeEraseTarget, directIsSafeEraseTarget);
  assert.equal(executePrecisionBlockBatch, directExecutePrecisionBlockBatch);

  // Sanity-check pure exported utilities work identically
  assert.equal(typeof executeRealPhysicalSectorProbe, 'function');
  assert.equal(typeof executeHddScanBlockBatch, 'function');
  assert.equal(typeof reprobeSingleBlockPrecision, 'function');
  assert.equal(typeof queryTauriRawSectorBytes, 'function');
  assert.equal(getDriveIndexFromId(makeDrive({ id: 'drive-tauri-physical-3' })), 3);
  assert.equal(getDriveIndexFromId(makeDrive({ id: 'drive-browser-image-opfs-diagnostic-8mb' })), null);
  assert.deepEqual(Array.from(decodeBase64ToUint8Array('AQID')), [1, 2, 3]);
});
