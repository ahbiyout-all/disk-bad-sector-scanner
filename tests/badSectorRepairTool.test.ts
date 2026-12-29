import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DiskDrive, ErrorLogItem, SavedScanRecord, SectorBlock } from '../src/types';
import {
  buildRepairReportCsv,
  buildRepairReportJson,
  collectUnreadableRangesFromSources,
  computeOptimalSafeRepairProfile,
  estimateRepairWorkload,
  evaluateRepairWriteSafety,
  executeBadSectorRangeRepair,
  formatBytesHuman,
  mergeAdjacentLbaRanges,
  parseLbaRangeInput,
  RepairSessionReport,
  splitRangeIntoChunks
} from '../src/utils/badSectorRepairEngine';
import {
  createAndMountBadSectorDemoDrive,
  unmountBrowserImageDrive
} from '../src/utils/browserImageMount';
import { BAD_SECTOR_DEMO_DRIVE_ID, resetDemoRepairedRanges } from '../src/utils/demoScanScenario';
import { EXPERT_WORKBENCH_CORE_TOOLS } from '../src/utils/recoveryUiMode';
import { BadSectorRepairPanel } from '../src/components/BadSectorRepairPanel';
import { RecoveryWorkbench } from '../src/components/RecoveryWorkbench';

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drive-tauri-physical-1',
    name: 'Disk 1',
    model: 'Test NVMe Secondary 512GB',
    serialNumber: 'SN-TEST-001',
    firmware: 'FW1.0',
    interface: 'NVMe PCIe 4.0',
    type: 'NVMe',
    capacityGb: 512,
    totalSectors: 1_000_000,
    temperatureC: 38,
    healthScore: 86,
    powerOnHours: 1200,
    mountPoint: 'E:',
    smartAttributes: [],
    hardwareSpecs: {
      busType: 'NVMe',
      logicalSectorSize: 512,
      physicalSectorSize: 4096,
      devicePhysicalPath: '\\\\.\\PhysicalDrive1',
      measuredSequentialWriteMbSec: 400
    } as DiskDrive['hardwareSpecs'],
    ...overrides
  };
}

function makeBlock(id: number, lba: number, endLba: number, status: SectorBlock['status']): SectorBlock {
  return {
    id,
    lba,
    endLba,
    status,
    responseTimeMs: status === 'bad' ? -1 : status === 'critical' ? 320 : 2.1
  };
}

describe('Bad Sector Repair & Zero-Fill Engine', () => {
  it('parses valid LBA ranges and rejects invalid, inverted, or out-of-bounds inputs', () => {
    const single = parseLbaRangeInput('1,024', '', 10_000, 'en');
    assert.equal(single.ok, true);
    if (single.ok) {
      assert.equal(single.startLba, 1024);
      assert.equal(single.endLba, 1024);
      assert.equal(single.sectorCount, 1);
    }

    const range = parseLbaRangeInput('2048', '2175', 10_000, 'en');
    assert.equal(range.ok, true);
    if (range.ok) {
      assert.equal(range.sectorCount, 128);
    }

    assert.equal(parseLbaRangeInput('-5', '10', 10_000, 'en').ok, false);
    assert.equal(parseLbaRangeInput('500', '100', 10_000, 'en').ok, false);
    assert.equal(parseLbaRangeInput('100', '20000', 10_000, 'en').ok, false);
    assert.equal(parseLbaRangeInput('abc', '200', 10_000, 'ko').ok, false);
  });

  it('merges overlapping and adjacent ranges with optional gap tolerance and maxLba clamping', () => {
    const merged = mergeAdjacentLbaRanges(
      [
        { id: 'a', startLba: 200, endLba: 250, sectorCount: 51, source: 'manual', status: 'pending' },
        { id: 'b', startLba: 100, endLba: 150, sectorCount: 51, source: 'scan_bad', status: 'pending' },
        { id: 'c', startLba: 151, endLba: 199, sectorCount: 49, source: 'error_log', status: 'pending' },
        { id: 'd', startLba: 900, endLba: 1200, sectorCount: 301, source: 'history', status: 'pending' }
      ],
      0,
      1000
    );

    assert.equal(merged.length, 2);
    assert.equal(merged[0].startLba, 100);
    assert.equal(merged[0].endLba, 250);
    assert.equal(merged[0].sectorCount, 151);
    assert.equal(merged[0].source, 'scan_bad');
    assert.equal(merged[1].startLba, 900);
    assert.equal(merged[1].endLba, 1000);
    assert.equal(merged[1].sectorCount, 101);

    const gapped = mergeAdjacentLbaRanges(
      [
        { id: 'x', startLba: 10, endLba: 20, sectorCount: 11, source: 'manual', status: 'pending' },
        { id: 'y', startLba: 25, endLba: 30, sectorCount: 6, source: 'manual', status: 'pending' }
      ],
      4
    );
    assert.equal(gapped.length, 1);
    assert.equal(gapped[0].endLba, 30);
  });

  it('splits large ranges into bounded chunks with accurate sector counts', () => {
    const chunks = splitRangeIntoChunks(100, 359, 128);
    assert.equal(chunks.length, 3);
    assert.deepEqual(chunks[0], { startLba: 100, endLba: 227, sectorCount: 128 });
    assert.deepEqual(chunks[1], { startLba: 228, endLba: 355, sectorCount: 128 });
    assert.deepEqual(chunks[2], { startLba: 356, endLba: 359, sectorCount: 4 });
  });

  it('collects unreadable ranges accurately and isolates demo faults strictly to demo drive', () => {
    const realDrive = makeDrive();
    const demoDrive = makeDrive({ id: BAD_SECTOR_DEMO_DRIVE_ID, model: 'Demo 8MB', totalSectors: 16384 });
    const blocks: SectorBlock[] = [
      makeBlock(1, 0, 127, 'good'),
      makeBlock(2, 128, 255, 'bad'),
      makeBlock(3, 512, 639, 'critical')
    ];
    const logs: ErrorLogItem[] = [
      {
        id: 'e1',
        timestamp: '12:00:00',
        blockIndex: 2,
        lba: 256,
        status: 'bad',
        latencyMs: -1,
        errorCode: 'UNC',
        description: 'Read error, "quoted"'
      }
    ];
    const history: SavedScanRecord[] = [
      {
        id: 'h1',
        driveId: realDrive.id,
        driveModel: realDrive.model,
        driveSerial: realDrive.serialNumber,
        driveCapacityGb: realDrive.capacityGb ?? 512,
        date: '2026-12-24',
        timestamp: Date.now(),
        scanMode: 'full',
        totalBlocks: 100,
        goodCount: 98,
        normalCount: 0,
        slowCount: 0,
        criticalCount: 1,
        badCount: 1,
        badLbaList: [2048],
        healthScore: 80,
        durationSeconds: 12,
        avgLatencyMs: 2.1,
        maxLatencyMs: 320,
        smartSnapshot: [],
        recommendation: 'Monitor bad sectors'
      }
    ];

    const realOnlyBad = collectUnreadableRangesFromSources({
      drive: realDrive,
      blocks,
      errorLogs: logs,
      scanRecords: history,
      includeCritical: false
    });
    assert.equal(realOnlyBad.some(r => r.source === 'demo'), false);
    assert.equal(realOnlyBad.length, 2);
    assert.equal(realOnlyBad[0].startLba, 128);
    assert.equal(realOnlyBad[0].endLba, 256);
    assert.equal(realOnlyBad[1].startLba, 2048);

    const withCritical = collectUnreadableRangesFromSources({
      drive: realDrive,
      blocks,
      errorLogs: logs,
      scanRecords: history,
      includeCritical: true
    });
    assert.equal(withCritical.length, 3);
    assert.equal(withCritical[1].source, 'scan_critical');

    const demoCollected = collectUnreadableRangesFromSources({
      drive: demoDrive,
      blocks: [],
      errorLogs: [],
      scanRecords: [],
      includeCritical: false
    });
    assert.ok(demoCollected.length >= 2);
    assert.ok(demoCollected.every(r => r.source === 'demo'));
  });

  it('estimates workload passes and enforces safety guards for read-only, active scan, and non-native drives', () => {
    const drive = makeDrive();
    const ranges = [{ id: 'r1', startLba: 0, endLba: 2047, sectorCount: 2048, source: 'scan_bad' as const, status: 'pending' as const }];

    const verifyWork = estimateRepairWorkload(ranges, 512, 'verify_only', 'zero_00', 100);
    assert.equal(verifyWork.writePasses, 0);
    assert.equal(verifyWork.totalWriteBytes, 0);
    assert.equal(verifyWork.logicalBytes, 1024 * 1024);

    const zeroWork = estimateRepairWorkload(ranges, 512, 'zero_fill', 'zero_00', 100);
    assert.equal(zeroWork.writePasses, 1);
    assert.equal(zeroWork.totalWriteBytes, 1024 * 1024);

    const dualWork = estimateRepairWorkload(ranges, 512, 'zero_fill', 'refresh_ff_00', 100);
    assert.equal(dualWork.writePasses, 2);
    assert.equal(dualWork.totalWriteBytes, 2 * 1024 * 1024);

    // Non-destructive verify_only is allowed even when Read-Only Lock is ON
    const verifySafety = evaluateRepairWriteSafety({ drive, readOnlyLocked: true, mode: 'verify_only', locale: 'en' });
    assert.equal(verifySafety.allowed, true);
    assert.equal(verifySafety.requiresConfirmation, false);

    // Destructive write blocked when Read-Only Lock is ON
    const roSafety = evaluateRepairWriteSafety({ drive, readOnlyLocked: true, mode: 'zero_fill', locale: 'en' });
    assert.equal(roSafety.allowed, false);
    assert.equal(roSafety.blockedByReadOnly, true);

    // Destructive write blocked during active scan
    const scanSafety = evaluateRepairWriteSafety({ drive, readOnlyLocked: false, mode: 'zero_fill', isScanning: true, locale: 'en' });
    assert.equal(scanSafety.allowed, false);
    assert.equal(scanSafety.blockedByActiveScan, true);

    // Non-Tauri browser runtime blocks unmounted physical drive writes
    const guardSafety = evaluateRepairWriteSafety({ drive, readOnlyLocked: false, mode: 'zero_fill', isScanning: false, locale: 'en' });
    assert.equal(guardSafety.allowed, false);
    assert.equal(guardSafety.blockedByDeviceGuard, true);

    assert.equal(formatBytesHuman(1024), '1.0 KiB');
    assert.equal(formatBytesHuman(1024 * 1024), '1.0 MiB');
  });

  it('returns clean unsupported report without faking success when no native or browser media is mounted', async () => {
    const drive = makeDrive();
    const report = await executeBadSectorRangeRepair(
      drive,
      [{ id: 'r1', startLba: 100, endLba: 115, sectorCount: 16, source: 'scan_bad', status: 'pending' }],
      [],
      {
        mode: 'zero_fill',
        pattern: 'zero_00',
        chunkSectors: 8,
        maxRetries: 1,
        verifyAfterWrite: true,
        stopOnError: false,
        locale: 'en'
      }
    );

    assert.ok(report.unsupportedReason);
    assert.equal(report.sectorsRepaired, 0);
    assert.equal(report.bytesWritten, 0);
    assert.equal(report.results[0].status, 'skipped');
  });

  it('exports RFC-4180 CSV with UTF-8 BOM and valid JSON audit reports', () => {
    const report: RepairSessionReport = {
      driveId: 'drive-1',
      driveModel: 'Model, "Pro"',
      executedAt: '2026-12-24T00:00:00.000Z',
      mode: 'zero_fill',
      pattern: 'zero_00',
      chunkSectors: 128,
      sectorSize: 512,
      rangesProcessed: 1,
      sectorsTargeted: 128,
      sectorsRepaired: 128,
      sectorsVerified: 128,
      sectorsFailed: 0,
      bytesWritten: 65536,
      aborted: false,
      results: [
        {
          id: 'r1',
          startLba: 1024,
          endLba: 1151,
          sectorCount: 128,
          source: 'scan_bad',
          status: 'repaired',
          sectorsAttempted: 128,
          sectorsVerified: 128,
          sectorsFailed: 0,
          bytesWritten: 65536,
          latencyMs: 3.45,
          detail: 'Pattern 0x00 written, verified'
        }
      ],
      logs: [],
      repairedBlockIds: [10],
      latencyByBlockId: { 10: 3.45 }
    };

    const csv = buildRepairReportCsv(report);
    assert.ok(csv.startsWith('\uFEFFDriveModel,'));
    assert.ok(csv.includes('"Model, ""Pro"""'));
    assert.ok(csv.includes('"Pattern 0x00 written, verified"'));

    const json = buildRepairReportJson(report);
    const parsed = JSON.parse(json) as RepairSessionReport;
    assert.equal(parsed.sectorsRepaired, 128);
    assert.equal(parsed.results[0].startLba, 1024);
  });

  it('registers repair as the 5th expert tool and SSR-renders BadSectorRepairPanel and RecoveryWorkbench cleanly', () => {
    assert.equal(EXPERT_WORKBENCH_CORE_TOOLS.includes('repair'), true);
    assert.equal(EXPERT_WORKBENCH_CORE_TOOLS.length, 5);

    const drive = makeDrive();
    const blocks = [makeBlock(1, 500, 627, 'bad')];

    const populatedHtml = renderToStaticMarkup(
      React.createElement(BadSectorRepairPanel, {
        drive,
        blocks,
        errorLogs: [],
        scanRecords: [],
        locale: 'en',
        readOnlyLocked: true,
        onRepairSectors: () => {},
        onOpenHexInspector: () => {},
        onOpenLbaCloner: () => {}
      })
    );
    assert.match(populatedHtml, /Repair &amp; Zero-Fill Pipeline/);
    assert.match(populatedHtml, /500/);
    assert.match(populatedHtml, /627/);
    assert.match(populatedHtml, /Non-Destructive Read-Verify Mode Ready/);

    const emptyHtml = renderToStaticMarkup(
      React.createElement(BadSectorRepairPanel, {
        drive,
        blocks: [],
        errorLogs: [],
        scanRecords: [],
        locale: 'ko',
        readOnlyLocked: true,
        onRepairSectors: () => {},
        onOpenHexInspector: () => {},
        onOpenLbaCloner: () => {}
      })
    );
    assert.match(emptyHtml, /대기 중인 읽기 불가 LBA 구간이 없습니다/);

    const workbenchHtml = renderToStaticMarkup(
      React.createElement(RecoveryWorkbench, {
        activeTool: 'repair',
        onSelectTool: () => {},
        uiMode: 'expert',
        readOnlyLocked: true,
        activeDrive: drive,
        drives: [drive],
        blocks,
        errorLogs: [],
        scanRecords: [],
        locale: 'en',
        hexInspectorTargetLba: 0,
        bitCarvingTargetLba: 0,
        fileTracerTargetLba: 0,
        lbaClonerRange: null,
        onRepairSectors: () => {},
        onOpenHexInspector: () => {},
        onOpenLbaCloner: () => {},
        onRescanDrives: async () => {}
      })
    );
    assert.match(workbenchHtml, /Sector Repair/);
    assert.match(workbenchHtml, /Bad Sector Repair &amp; Zero-Fill/);
    assert.match(workbenchHtml, /Unreadable LBA Range Queue/);
  });

  it('selects controller-aware optimal safe repair profiles for HDD, SSD/NVMe, and USB media', () => {
    const hddProfile = computeOptimalSafeRepairProfile(
      makeDrive({ type: 'HDD', isExternal: false, hardwareSpecs: { busType: 'SATA', physicalSectorSize: 512 } as DiskDrive['hardwareSpecs'] })
    );
    assert.equal(hddProfile.mode, 'deep_realloc');
    assert.equal(hddProfile.pattern, 'refresh_ff_00');
    assert.equal(hddProfile.preserveReadableSectors, true);
    assert.equal(hddProfile.bisectOnFailure, true);
    assert.equal(hddProfile.maxRetries, 3);
    assert.ok(hddProfile.backoffRetryMs >= 50);

    const nvme4kProfile = computeOptimalSafeRepairProfile(
      makeDrive({ type: 'NVMe', isExternal: false, hardwareSpecs: { busType: 'NVMe', physicalSectorSize: 4096 } as DiskDrive['hardwareSpecs'] })
    );
    assert.equal(nvme4kProfile.chunkSectors, 128);
    assert.equal(nvme4kProfile.maxRetries, 2);
    assert.ok(nvme4kProfile.backoffRetryMs < hddProfile.backoffRetryMs);

    const usb512Profile = computeOptimalSafeRepairProfile(
      makeDrive({ type: 'SSD', isExternal: true, hardwareSpecs: { busType: 'USB', physicalSectorSize: 512 } as DiskDrive['hardwareSpecs'] })
    );
    assert.equal(usb512Profile.chunkSectors, 32);

    const usb4kProfile = computeOptimalSafeRepairProfile(
      makeDrive({ type: 'HDD', isExternal: true, hardwareSpecs: { busType: 'USB', physicalSectorSize: 4096 } as DiskDrive['hardwareSpecs'] })
    );
    assert.equal(usb4kProfile.chunkSectors, 64);
  });

  it('preserves healthy sibling sectors, bisects mixed spans, and isolates exact bad LBAs on mounted demo image', async () => {
    resetDemoRepairedRanges();
    const demoDrive = await createAndMountBadSectorDemoDrive();
    try {
      // 1) Non-destructive verify_only with bisection over mixed range 10750..10753 (2 healthy + 2 bad)
      const verifyReport = await executeBadSectorRangeRepair(
        demoDrive,
        [{ id: 'mix-verify', startLba: 10750, endLba: 10753, sectorCount: 4, source: 'demo', status: 'pending' }],
        [],
        {
          mode: 'verify_only',
          pattern: 'zero_00',
          chunkSectors: 4,
          maxRetries: 0,
          verifyAfterWrite: true,
          bisectOnFailure: true,
          stopOnError: false,
          locale: 'en'
        }
      );
      assert.ok((verifyReport.bisectionSplits ?? 0) > 0);
      assert.equal(verifyReport.sectorsVerified, 2);
      assert.equal(verifyReport.sectorsFailed, 2);
      assert.equal(verifyReport.bytesWritten, 0);
      assert.deepEqual(verifyReport.isolatedBadLbas, [10752, 10753]);

      // 2) Adaptive One-Click deep_realloc over 10744..10759 (8 healthy + 8 bad)
      const repairReport = await executeBadSectorRangeRepair(
        demoDrive,
        [{ id: 'mix-repair', startLba: 10744, endLba: 10759, sectorCount: 16, source: 'demo', status: 'pending' }],
        [],
        {
          mode: 'deep_realloc',
          pattern: 'refresh_ff_00',
          chunkSectors: 16,
          maxRetries: 1,
          backoffRetryMs: 0,
          verifyAfterWrite: true,
          preserveReadableSectors: true,
          bisectOnFailure: true,
          smartReallocUsed: true,
          stopOnError: false,
          locale: 'ko'
        }
      );
      assert.equal(repairReport.smartReallocUsed, true);
      assert.ok((repairReport.bisectionSplits ?? 0) >= 1);
      assert.equal(repairReport.preservedSectors, 8);
      assert.equal(repairReport.sectorsRepaired, 8);
      assert.equal(repairReport.sectorsVerified, 16);
      assert.equal(repairReport.sectorsFailed, 0);
      // Only the 8 bad sectors should be overwritten (2 passes * 8 * 512 = 8192 bytes)
      assert.equal(repairReport.bytesWritten, 8 * 512 * 2);
    } finally {
      await unmountBrowserImageDrive(demoDrive.id);
      resetDemoRepairedRanges();
    }
  });

  it('SSR-renders One-Click Adaptive Safe Recovery controls and enforces inline safety gate', async () => {
    const demoDrive = await createAndMountBadSectorDemoDrive();
    try {
      const writableDemoHtml = renderToStaticMarkup(
        React.createElement(BadSectorRepairPanel, {
          drive: demoDrive,
          blocks: [makeBlock(1, 10752, 11263, 'bad')],
          errorLogs: [],
          scanRecords: [],
          locale: 'ko',
          readOnlyLocked: false,
          onRepairSectors: () => {},
          onOpenHexInspector: () => {},
          onOpenLbaCloner: () => {}
        })
      );
      assert.match(writableDemoHtml, /원클릭 안전 복구 \(자동 최적화\)/);
      assert.match(writableDemoHtml, /원클릭 안전 복구 실행/);
      assert.match(writableDemoHtml, /사전 읽기 보존 \+ 이진 분할/);
      assert.match(writableDemoHtml, /실패 구간 이진 분할 정밀 추적/);
      assert.match(writableDemoHtml, /repair-oneclick-confirm-phrase/);
      assert.match(writableDemoHtml, /ZERO-FILL/);

      const lockedEnHtml = renderToStaticMarkup(
        React.createElement(BadSectorRepairPanel, {
          drive: makeDrive(),
          blocks: [makeBlock(1, 500, 627, 'bad')],
          errorLogs: [],
          scanRecords: [],
          locale: 'en',
          readOnlyLocked: true,
          onRepairSectors: () => {},
          onOpenHexInspector: () => {},
          onOpenLbaCloner: () => {}
        })
      );
      assert.match(lockedEnHtml, /One-Click Adaptive Safe Recovery/);
      assert.match(lockedEnHtml, /Binary bisect failing chunks/);
      assert.match(lockedEnHtml, /Forensic Read-Only Lock is active/);
      assert.doesNotMatch(lockedEnHtml, /repair-oneclick-confirm-phrase/);
    } finally {
      await unmountBrowserImageDrive(demoDrive.id);
      resetDemoRepairedRanges();
    }
  });
});
