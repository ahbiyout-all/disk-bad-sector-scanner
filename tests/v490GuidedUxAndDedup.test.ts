import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildPostScanNextSteps,
  describeStorageReallocCaveat,
  evaluateCloneBeforeRepairReadiness
} from '../src/utils/postScanGuidance';
import {
  identifyDuplicateArtifactIds,
  isLowValueSystemNoise
} from '../src/utils/recoveryEnhancements';
import {
  computeGradeSummaryCounts,
  filterAndSortRecoveryArtifacts
} from '../src/utils/wizardStep4Export';
import type { RecoveredFileArtifact } from '../src/utils/realRecoveryEngine';
import { REPAIR_CONFIRMATION_PHRASE } from '../src/utils/badSectorRepairEngine';
import { CloneBeforeRepairGate } from '../src/components/shared/CloneBeforeRepairGate';
import { ScanCompletionSummaryModal } from '../src/components/ScanCompletionSummaryModal';
import { BAD_SECTOR_DEMO_DRIVE_ID } from '../src/utils/demoScanScenario';
import type { DiskDrive, SavedScanRecord } from '../src/types';

function makeArt(overrides: Partial<RecoveredFileArtifact> & { id: string }): RecoveredFileArtifact {
  return {
    name: 'photo.jpg',
    extension: 'jpg',
    category: 'photos',
    sizeBytes: 204800,
    sizeFormatted: '200 KB',
    path: '\\Users\\Owner\\Pictures\\photo.jpg',
    offsetBytes: 1024 * 512,
    startLba: 1024,
    confidencePct: 92,
    status: 'Good',
    sourceMethod: 'NTFS MFT',
    entryStatus: 'deleted',
    recoverabilityGrade: 'A',
    collisionState: 'intact',
    extractPayload: async () => new Uint8Array(0),
    ...overrides
  };
}

const sampleDrive: DiskDrive = {
  id: 'drv-1',
  name: 'PhysicalDrive1',
  model: 'Samsung SSD 980 PRO',
  serialNumber: 'SN1234',
  capacityGb: 931,
  interface: 'NVMe PCIe 4.0',
  type: 'NVMe',
  isExternal: false,
  mountPoint: 'D:\\',
  fileSystem: 'NTFS',
  totalSectors: 1953525168,
  temperatureC: 36,
  healthScore: 88,
  powerOnHours: 1200,
  smartAttributes: []
} as DiskDrive;

const sampleRecord: SavedScanRecord = {
  id: 'rec-1',
  driveId: 'drv-1',
  driveModel: 'Samsung SSD 980 PRO',
  driveSerial: 'SN1234',
  driveCapacityGb: 931,
  date: '2026-12-28',
  timestamp: Date.now(),
  scanMode: 'full',
  totalBlocks: 1000,
  goodCount: 990,
  normalCount: 5,
  slowCount: 2,
  criticalCount: 1,
  badCount: 2,
  badLbaList: [4096, 8192],
  healthScore: 72,
  durationSeconds: 185,
  avgLatencyMs: 12,
  maxLatencyMs: 240,
  smartSnapshot: [],
  recommendation: ''
};

describe('v4.9.0 Guided UX, Clone-Before-Repair Gate & Smart Duplicate Filtering', () => {
  it('prioritizes safe cloning first when bad sectors are found and adapts for caution/healthy scans', () => {
    const crit = buildPostScanNextSteps({
      record: sampleRecord,
      drive: sampleDrive,
      locale: 'ko',
      hasTraceableLba: true
    });
    assert.equal(crit.urgency, 'critical');
    assert.equal(crit.actions[0].id, 'clone');
    assert.equal(crit.actions[0].primary, true);
    assert.ok(crit.actions.some(a => a.id === 'trace'));
    assert.equal(crit.diskInfo?.displayName, 'D: · Samsung SSD 980 PRO (931GB)');

    const caution = buildPostScanNextSteps({
      record: { ...sampleRecord, badCount: 0, slowCount: 3, criticalCount: 1 },
      drive: sampleDrive,
      locale: 'en'
    });
    assert.equal(caution.urgency, 'caution');
    assert.equal(caution.actions[0].id, 'report');

    const healthy = buildPostScanNextSteps({
      record: { ...sampleRecord, badCount: 0, slowCount: 0, criticalCount: 0 },
      drive: sampleDrive,
      locale: 'en'
    });
    assert.equal(healthy.urgency, 'healthy');
    assert.equal(healthy.actions[0].id, 'report');
    assert.equal(healthy.actions[1].id, 'done');
  });

  it('tailors storage reallocation caveats and evaluates 3-step clone-before-repair readiness', () => {
    assert.equal(describeStorageReallocCaveat(sampleDrive, 'en').kind, 'ssd_nvme');
    assert.equal(
      describeStorageReallocCaveat({ ...sampleDrive, isExternal: true, type: 'HDD' }, 'ko').kind,
      'usb_bridge'
    );
    assert.equal(
      describeStorageReallocCaveat({ ...sampleDrive, isExternal: false, type: 'HDD' }, 'ko').kind,
      'cmr_hdd'
    );

    const notReady = evaluateCloneBeforeRepairReadiness({
      drive: sampleDrive,
      mode: 'zero_fill',
      hasClonedFirst: false,
      backupConfirmed: false,
      confirmPhrase: '',
      readOnlyLocked: true,
      safetyAllowed: false,
      locale: 'ko'
    });
    assert.equal(notReady.isDestructive, true);
    assert.equal(notReady.readyToExecute, false);
    assert.equal(notReady.steps.length, 3);
    assert.equal(notReady.steps[0].status, 'pending');
    assert.equal(notReady.steps[1].status, 'warning');
    assert.equal(notReady.steps[2].status, 'blocked');

    const openedOnly = evaluateCloneBeforeRepairReadiness({
      drive: sampleDrive,
      mode: 'zero_fill',
      hasClonedFirst: true,
      backupConfirmed: false,
      confirmPhrase: REPAIR_CONFIRMATION_PHRASE,
      readOnlyLocked: false,
      safetyAllowed: true,
      locale: 'en'
    });
    assert.equal(openedOnly.readyToExecute, false);
    assert.equal(openedOnly.steps[0].status, 'warning');
    assert.equal(openedOnly.steps[2].status, 'done');

    const ready = evaluateCloneBeforeRepairReadiness({
      drive: sampleDrive,
      mode: 'zero_fill',
      hasClonedFirst: true,
      backupConfirmed: true,
      confirmPhrase: REPAIR_CONFIRMATION_PHRASE,
      readOnlyLocked: false,
      safetyAllowed: true,
      locale: 'en'
    });
    assert.equal(ready.readyToExecute, true);
    assert.equal(ready.steps[0].status, 'done');
    assert.equal(ready.steps[2].status, 'done');
  });

  it('collapses duplicate artifacts keeping highest quality copy and expands noise detection', () => {
    const mftGood = makeArt({
      id: 'mft-a',
      name: 'vacation.jpg',
      sizeBytes: 500000,
      startLba: 9000,
      crc32Hex: 'DEADBEEF',
      recoverabilityGrade: 'A',
      confidencePct: 98,
      entryStatus: 'deleted'
    });
    const carvedDup = makeArt({
      id: 'carved-dup',
      name: 'carved_001.jpg',
      sizeBytes: 500000,
      startLba: 9000,
      crc32Hex: 'DEADBEEF',
      recoverabilityGrade: 'C',
      confidencePct: 60,
      entryStatus: 'carved',
      collisionState: 'carved_unallocated'
    });
    const nameDup = makeArt({
      id: 'name-dup',
      name: 'VACATION.JPG',
      sizeBytes: 500000,
      startLba: 22000,
      recoverabilityGrade: 'B',
      confidencePct: 80
    });
    const distinctCarved1 = makeArt({
      id: 'c1',
      name: 'carved_002.jpg',
      sizeBytes: 123456,
      startLba: 30000,
      entryStatus: 'carved'
    });
    const distinctCarved2 = makeArt({
      id: 'c2',
      name: 'carved_003.jpg',
      sizeBytes: 123456,
      startLba: 40000,
      entryStatus: 'carved'
    });
    const junkFile = makeArt({
      id: 'junk',
      name: '._vacation.jpg',
      sizeBytes: 4096,
      startLba: 55000
    });

    assert.equal(isLowValueSystemNoise(junkFile), true);
    assert.equal(isLowValueSystemNoise(makeArt({ id: 'pf', name: 'pagefile.sys' })), true);
    assert.equal(isLowValueSystemNoise(makeArt({ id: 'tmp', name: 'draft.tmp' })), true);
    assert.equal(isLowValueSystemNoise(mftGood), false);

    const sameNameDiffCrc1 = makeArt({
      id: 'diff-crc-1',
      name: 'report.bin',
      sizeBytes: 4096,
      startLba: 70000,
      crc32Hex: '11111111'
    });
    const sameNameDiffCrc2 = makeArt({
      id: 'diff-crc-2',
      name: 'report.bin',
      sizeBytes: 4096,
      startLba: 71000,
      crc32Hex: '22222222'
    });
    const thumbs1 = makeArt({
      id: 'thumbs-1',
      name: 'thumbs.db',
      sizeBytes: 8192,
      startLba: 80000
    });
    const thumbs2 = makeArt({
      id: 'thumbs-2',
      name: 'thumbs.db',
      sizeBytes: 8192,
      startLba: 81000
    });

    const all = [
      mftGood,
      carvedDup,
      nameDup,
      distinctCarved1,
      distinctCarved2,
      junkFile,
      sameNameDiffCrc1,
      sameNameDiffCrc2,
      thumbs1,
      thumbs2
    ];
    const dupIds = identifyDuplicateArtifactIds(all);
    assert.equal(dupIds.has('mft-a'), false);
    assert.equal(dupIds.has('carved-dup'), true);
    assert.equal(dupIds.has('name-dup'), true);
    assert.equal(dupIds.has('c1'), false);
    assert.equal(dupIds.has('c2'), false);
    assert.equal(dupIds.has('diff-crc-1'), false);
    assert.equal(dupIds.has('diff-crc-2'), false);

    const counts = computeGradeSummaryCounts(all);
    assert.equal(counts.duplicateCount, 3);
    assert.equal(counts.noiseCount, 3);
    assert.equal(counts.cleanHiddenCount, 5); // junkFile + 2 thumbs + carvedDup + nameDup (no double-count)

    const filtered = filterAndSortRecoveryArtifacts(
      all,
      {
        triagePreset: 'all',
        entryStatusFilter: 'all',
        gradeFilter: 'all',
        hideNoiseArtifacts: true,
        hideDuplicateArtifacts: true,
        sourceFilter: 'all',
        sizeFilter: 'all',
        customMinKb: '',
        customMaxKb: '',
        timeFilter: 'all',
        selectedFolderPath: '__ALL__',
        artifactCategoryFilter: 'all',
        artifactExtFilter: 'all',
        artifactCollisionFilter: 'all',
        artifactValidationFilter: 'all',
        sortField: 'grade',
        sortDir: 'desc'
      },
      null
    );
    assert.deepEqual(
      filtered.map(f => f.id).sort(),
      ['c1', 'c2', 'diff-crc-1', 'diff-crc-2', 'mft-a']
    );
  });

  it('SSR-renders CloneBeforeRepairGate and ScanCompletionSummaryModal with guided actions', () => {
    const readiness = evaluateCloneBeforeRepairReadiness({
      drive: sampleDrive,
      mode: 'zero_fill',
      hasClonedFirst: false,
      backupConfirmed: false,
      confirmPhrase: '',
      readOnlyLocked: true,
      safetyAllowed: false,
      locale: 'ko'
    });
    const gateHtml = renderToStaticMarkup(
      React.createElement(CloneBeforeRepairGate, {
        en: false,
        readiness,
        diskDisplayName: 'D:',
        onLaunchCloner: () => {}
      })
    );
    assert.ok(gateHtml.includes('수복 전 안전 확인 3단계 가이드'));
    assert.ok(gateHtml.includes('백업 복제기 열기'));

    const summaryHtml = renderToStaticMarkup(
      React.createElement(ScanCompletionSummaryModal, {
        isOpen: true,
        record: sampleRecord,
        drive: sampleDrive,
        locale: 'ko',
        onClose: () => {},
        onOpenFullReport: () => {},
        onOpenCloner: () => {},
        onOpenRepair: () => {},
        onTraceBadLba: () => {}
      })
    );
    assert.ok(summaryHtml.includes('D: · Samsung SSD 980 PRO (931GB)'));
    assert.ok(summaryHtml.includes('1. 안전 복제·백업 먼저 하기'));
    assert.ok(summaryHtml.includes('2. 손상 구간 파일 확인'));
    assert.ok(summaryHtml.includes('백업 후 수복 도구 열기'));

    const demoEnHtml = renderToStaticMarkup(
      React.createElement(ScanCompletionSummaryModal, {
        isOpen: true,
        record: { ...sampleRecord, driveId: BAD_SECTOR_DEMO_DRIVE_ID },
        drive: null,
        locale: 'en',
        onClose: () => {},
        onOpenFullReport: () => {},
        onOpenCloner: () => {},
        onOpenRepair: () => {},
        onTraceBadLba: () => {}
      })
    );
    assert.ok(demoEnHtml.includes('deterministic simulated faults'));
    assert.equal(demoEnHtml.includes('체험용 데모 볼륨에 주입된 시뮬레이션 데이터'), false);
  });

  it('guards setup.iss post-install launch against Win32 Error 740 on requireAdministrator exe', () => {
    const iss = fs.readFileSync(path.resolve('setup.iss'), 'utf8');
    const manifest = fs.readFileSync(path.resolve('src-tauri/app.manifest'), 'utf8');
    if (manifest.includes('requireAdministrator')) {
      const postInstallLine = iss
        .split(/\r?\n/)
        .find(line => line.includes('postinstall') && line.includes('DiskBadSectorScanner.exe'));
      assert.ok(postInstallLine, 'Expected postinstall launch entry for DiskBadSectorScanner.exe');
      assert.ok(postInstallLine.includes('WorkingDir: "{app}"'));
      assert.ok(postInstallLine.includes('shellexec'));
      assert.ok(postInstallLine.includes('runascurrentuser'));
      assert.equal(postInstallLine.includes('runasoriginaluser'), false);
    }
  });
});
