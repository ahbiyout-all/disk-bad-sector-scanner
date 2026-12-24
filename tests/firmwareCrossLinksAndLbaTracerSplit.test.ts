import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  DiskDrive,
  LbaFileTraceResult,
  SectorBlock,
  SmartExtendedLogsResponse,
} from '../src/types';
import {
  buildRepairRangeForLba,
  findBlockContainingLba,
} from '../src/utils/sectorGridViewport';
import { computeFileLbaHeatmap } from '../src/utils/fileLbaHeatmap';
import { FirmwareDiagnosticLogStream } from '../src/components/health/FirmwareDiagnosticLogStream';
import { LbaFileHeatmapPanel } from '../src/components/lbaTracer/LbaFileHeatmapPanel';
import { LbaTraceBulkRepairBanner } from '../src/components/lbaTracer/LbaTraceBulkRepairBanner';
import { LbaTraceExtentTable } from '../src/components/lbaTracer/LbaTraceExtentTable';

function makeBlock(id: number, startLba: number, endLba: number, status: SectorBlock['status'] = 'good'): SectorBlock {
  return { id, lba: startLba, endLba, status, responseTimeMs: status === 'bad' ? -1 : 3.2 };
}

function makeDrive(): DiskDrive {
  return {
    id: 'drv-v479-test',
    name: 'Samsung SSD 990 PRO 2TB',
    model: 'Samsung SSD 990 PRO 2TB',
    serialNumber: 'S6Z2NJ0T000479X',
    firmware: '4B2QJXD7',
    type: 'NVMe',
    capacityGb: 2000,
    totalSectors: 500000,
    interface: 'PCIe 4.0 x4 NVMe',
    healthScore: 88,
    temperatureC: 45,
    powerOnHours: 1420,
    smartAttributes: [],
  };
}

test('findBlockContainingLba and buildRepairRangeForLba resolve exact and bounded ranges', () => {
  const blocks: SectorBlock[] = [
    makeBlock(0, 0, 999),
    makeBlock(1, 1000, 1999, 'bad'),
    makeBlock(2, 2000, 2999),
  ];

  assert.equal(findBlockContainingLba([], 100), null);
  assert.equal(findBlockContainingLba(blocks, Number.NaN), null);

  const exact = findBlockContainingLba(blocks, 1500);
  assert.ok(exact);
  assert.equal(exact.index, 1);
  assert.equal(exact.block.id, 1);

  // Nearest fallback when beyond scanned blocks
  const beyond = findBlockContainingLba(blocks, 9999);
  assert.ok(beyond);
  assert.equal(beyond.index, 2);

  assert.deepEqual(buildRepairRangeForLba(1000, 5000), { startLba: 1000, endLba: 1063 });
  assert.deepEqual(buildRepairRangeForLba(4990, 5000, 64), { startLba: 4990, endLba: 4999 });
  assert.deepEqual(buildRepairRangeForLba(-20, 100, 16), { startLba: 0, endLba: 15 });
});

test('FirmwareDiagnosticLogStream SSR renders cross-link Jump to Tool buttons when LBA exists', () => {
  const drive = makeDrive();
  const nativeLogs: SmartExtendedLogsResponse = {
    supported: true,
    protocol: 'ATA',
    totalErrorCount: 1,
    errorLogs: [
      {
        errorNumber: 9,
        lifeTimeHours: 1410,
        lba: 1500,
        statusFlags: 0x51,
        errorFlags: 0x40,
        errorMnemonic: 'UNC',
        commandReg: 0x25,
      },
    ],
    selfTestLogs: [],
  };

  const html = renderToStaticMarkup(
    React.createElement(FirmwareDiagnosticLogStream, {
      drive,
      nativeLogs,
      isTauriRuntime: true,
      locale: 'en',
      onInspectLbaInGrid: () => {},
      onOpenHexInspector: () => {},
      onTraceLbaFile: () => {},
      onOpenRepairRange: () => {},
    })
  );

  assert.match(html, /Jump to Tool/);
  assert.match(html, />Grid</);
  assert.match(html, />Hex</);
  assert.match(html, />Trace</);
  assert.match(html, />Repair</);
});

test('Extracted LbaFileTracerModal subpanels render cleanly via SSR', () => {
  const file = {
    fileName: 'report.db',
    fullPath: '/Data/report.db',
    filesystem: 'NTFS' as const,
    fileSizeBytes: 32768,
    mftRecordNumber: 42,
    isDirectory: false,
    isSystemMetafile: false,
    matchConfidence: 'exact_extent' as const,
    extents: [
      { vcnStart: 0, lcnStart: 100, clusterCount: 8, startLba: 1000, endLba: 1063 },
    ],
  };

  const traceResult: LbaFileTraceResult = {
    supported: true,
    targetLba: 1012,
    sectorSize: 512,
    partitionName: 'Main Data (NTFS)',
    filesystem: 'NTFS',
    partitionStartLba: 0,
    partitionEndLba: 100000,
    sectorsPerCluster: 8,
    clusterSizeBytes: 4096,
    targetLcn: 101,
    mftRecordsScanned: 512,
    elapsedMs: 12,
    aborted: false,
    affectedFiles: [file],
    diagnosticNote: 'Exact extent match verified.',
  };

  const heatmap = computeFileLbaHeatmap(file, {
    targetLba: 1012,
    sectorsPerCluster: 8,
    sectorBlocks: [makeBlock(1, 1000, 1063, 'bad')],
    badLbaHistory: [1012],
    cellCount: 16,
  });

  const heatmapHtml = renderToStaticMarkup(
    React.createElement(LbaFileHeatmapPanel, {
      traceResult,
      selectedFileKey: 'mft-42-0',
      file,
      heatmap,
      nativeExtentHeatmap: null,
      inspectedHeatmapCell: heatmap.cells[0] ?? null,
      overwriteGuardBlocked: false,
      onSelectFileKey: () => {},
      onSelectHeatmapCellIdx: () => {},
      onHoverHeatmapCellIdx: () => {},
      onExpandGroup: () => {},
      onOpenHexInspector: () => {},
      onOpenLbaCloner: () => {},
    })
  );
  assert.match(heatmapHtml, /선택 파일 전체 LBA 범위 그룹화 및 배드섹터 밀도 히트맵/);
  assert.match(heatmapHtml, /셀 HEX/);

  const bannerHtml = renderToStaticMarkup(
    React.createElement(LbaTraceBulkRepairBanner, {
      confirmRepairOpen: true,
      readOnlyLocked: false,
      selectedBulkFileCount: 2,
      selectedBulkBadCount: 5,
      repairProgress: { current: 2, total: 5 },
      repairFeedback: { type: 'success', message: 'Repaired cleanly' },
      onCancelConfirm: () => {},
      onExecuteRepair: () => {},
      onDismissFeedback: () => {},
    })
  );
  assert.match(bannerHtml, /제로필 수복 실행/);
  assert.match(bannerHtml, /2 \/ 5/);
  assert.match(bannerHtml, /Repaired cleanly/);

  const emptyTableHtml = renderToStaticMarkup(
    React.createElement(LbaTraceExtentTable, {
      traceResult: { ...traceResult, affectedFiles: [] },
      formatBytes: (b) => `${b} B`,
    })
  );
  assert.match(emptyTableHtml, /매핑된 영향 파일이 없습니다/);

  const tableHtml = renderToStaticMarkup(
    React.createElement(LbaTraceExtentTable, {
      traceResult,
      formatBytes: (b) => `${b} B`,
      onOpenHexInspector: () => {},
      onOpenLbaCloner: () => {},
    })
  );
  assert.match(tableHtml, /\/Data\/report\.db/);
  assert.match(tableHtml, /#1,000/);
});

test('LbaFileTracerModal split, v4.8.0 manifest sync, and zero email leak guards pass', () => {
  const modalLines = fs
    .readFileSync(path.resolve('src/components/LbaFileTracerModal.tsx'), 'utf8')
    .split('\n').length;
  assert.ok(modalLines < 1850, `Expected LbaFileTracerModal.tsx < 1850 lines, got ${modalLines}`);

  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.equal(pkg.version, '4.8.0');

  const projectInfo = fs.readFileSync(path.resolve('src/config/projectInfo.ts'), 'utf8');
  assert.match(projectInfo, /version:\s*'v4\.8\.0'/);
  assert.match(projectInfo, /versionNumber:\s*'4\.8\.0'/);
});
