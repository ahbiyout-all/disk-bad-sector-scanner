import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  DriveSmartAttribute,
  SavedScanRecord,
  SectorBlock,
  SmartHistorySnapshot,
} from '../src/types';
import { buildReportDiagnosticsSummary } from '../src/utils/reportDiagnosticsSummary';
import { buildHtmlReportDocument } from '../src/utils/reportGenerator';
import { ReportModal } from '../src/components/ReportModal';
import { SectorGrid } from '../src/components/SectorGrid';

const BASE_MS = Date.UTC(2026, 11, 24, 0, 0, 0);
const DAY_MS = 86_400_000;

function makeWearAttrs(wearPct: number, reallocated = 0, pending = 0, temp = 38, poh = 2400): DriveSmartAttribute[] {
  return [
    {
      id: 5,
      name: 'Reallocated Sectors Count',
      current: reallocated > 0 ? 94 : 100,
      worst: 94,
      threshold: 10,
      raw: String(reallocated),
      status: reallocated > 0 ? 'warning' : 'good',
      description: 'Remapped bad sectors',
    },
    {
      id: 9,
      name: 'Power-On Hours',
      current: 99,
      worst: 99,
      threshold: 0,
      raw: String(poh),
      status: 'good',
      description: 'Cumulative hours powered on',
    },
    {
      id: 194,
      name: 'Temperature Celsius',
      current: 100 - temp,
      worst: 55,
      threshold: 0,
      raw: `${temp} C`,
      status: temp >= 55 ? 'warning' : 'good',
      description: 'Device temperature',
    },
    {
      id: 197,
      name: 'Current Pending Sector Count',
      current: pending > 0 ? 92 : 100,
      worst: 92,
      threshold: 0,
      raw: String(pending),
      status: pending > 0 ? 'critical' : 'good',
      description: 'Unstable sectors awaiting remap',
    },
    {
      id: 231,
      name: 'SSD Life Left',
      current: Math.max(0, 100 - wearPct),
      worst: Math.max(0, 100 - wearPct),
      threshold: 10,
      raw: `${Math.max(0, 100 - wearPct)}`,
      status: wearPct >= 80 ? 'critical' : wearPct >= 60 ? 'warning' : 'good',
      description: 'Remaining rated flash life percentage',
    },
  ];
}

function makeRecord(overrides: Partial<SavedScanRecord> = {}): SavedScanRecord {
  return {
    id: 'REC-V480-001',
    driveId: 'drv-v480-ssd',
    driveModel: 'NVMe Pro 2TB SSD',
    driveSerial: 'SN-V480-TEST-01',
    driveCapacityGb: 2000,
    date: '2026-12-24 00:00:00',
    timestamp: BASE_MS,
    scanMode: 'full',
    scanMethodName: 'NVMe Precision Scan',
    totalBlocks: 100,
    goodCount: 95,
    normalCount: 2,
    slowCount: 1,
    criticalCount: 1,
    badCount: 1,
    badLbaList: [42000],
    healthScore: 68,
    durationSeconds: 185,
    avgLatencyMs: 6.4,
    maxLatencyMs: 740,
    smartSnapshot: makeWearAttrs(45, 4, 2, 44, 4800),
    recommendation: 'Back up important data and monitor wear trend.',
    ...overrides,
  };
}

function makeSnapshots(): SmartHistorySnapshot[] {
  return [
    {
      id: 'snap-1',
      driveId: 'drv-v480-ssd',
      driveModel: 'NVMe Pro 2TB SSD',
      driveSerial: 'SN-V480-TEST-01',
      timestamp: BASE_MS - 60 * DAY_MS,
      source: 'manual',
      healthScore: 84,
      temperatureC: 37,
      powerOnHours: 3360,
      smartAttributes: makeWearAttrs(30, 1, 0, 37, 3360),
    },
    {
      id: 'snap-2',
      driveId: 'drv-v480-ssd',
      driveModel: 'NVMe Pro 2TB SSD',
      driveSerial: 'SN-V480-TEST-01',
      timestamp: BASE_MS - 30 * DAY_MS,
      source: 'manual',
      healthScore: 76,
      temperatureC: 41,
      powerOnHours: 4080,
      smartAttributes: makeWearAttrs(38, 2, 1, 41, 4080),
    },
    {
      id: 'snap-3',
      driveId: 'drv-v480-ssd',
      driveModel: 'NVMe Pro 2TB SSD',
      driveSerial: 'SN-V480-TEST-01',
      timestamp: BASE_MS,
      source: 'scan',
      healthScore: 68,
      temperatureC: 44,
      powerOnHours: 4800,
      smartAttributes: makeWearAttrs(45, 4, 2, 44, 4800),
    },
  ];
}

test('buildReportDiagnosticsSummary computes firmware error breakdown from real history', () => {
  const record = makeRecord();
  const badBlocks: SectorBlock[] = [
    { id: 42, lba: 42000, endLba: 42999, status: 'bad', responseTimeMs: -1, errorCode: 'UNC' },
    { id: 43, lba: 43000, endLba: 43999, status: 'critical', responseTimeMs: 620, errorCode: 'IDNF' },
  ];

  const summary = buildReportDiagnosticsSummary(record, badBlocks, makeSnapshots());
  assert.equal('wear' in summary, false);
  assert.ok(summary.firmware.counts.total > 0);
  assert.ok(summary.firmware.counts.critical + summary.firmware.counts.error + summary.firmware.counts.warning > 0);
  assert.ok(summary.firmware.surfaceErrorCodes.some(c => c.code === 'UNC' && c.count === 1));
  assert.equal(summary.firmware.totalSurfaceFaults, 2);
});

test('buildReportDiagnosticsSummary handles clean record without smart snapshots gracefully', () => {
  const cleanRecord = makeRecord({
    id: 'REC-CLEAN-01',
    badCount: 0,
    badLbaList: [],
    criticalCount: 0,
    slowCount: 0,
    goodCount: 100,
    healthScore: 100,
    smartSnapshot: [],
  });
  const summary = buildReportDiagnosticsSummary(cleanRecord, [], []);
  assert.equal('wear' in summary, false);
  assert.equal(summary.firmware.counts.critical, 0);
  assert.equal(summary.firmware.counts.error, 0);
  assert.equal(summary.firmware.topIssues.length, 0);
  assert.equal(summary.firmware.totalSurfaceFaults, 0);
});

test('buildHtmlReportDocument renders firmware error summary without Wear TTF and escapes untrusted fields', () => {
  const record = makeRecord({
    driveModel: 'Unsafe <script>alert(1)</script> SSD',
  });
  const badBlocks: SectorBlock[] = [
    { id: 1, lba: 1024, endLba: 2047, status: 'bad', responseTimeMs: -1, errorCode: '<img src=x onerror=alert(1)>' },
  ];

  const html = buildHtmlReportDocument(record, badBlocks, { smartSnapshots: makeSnapshots() });
  assert.ok(!html.includes('Wear TTF'));
  assert.ok(html.includes('펌웨어 오류 요약'));
  assert.ok(html.includes('5.1.0'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('ReportModal and SectorGrid render cleanly under React SSR', () => {
  const record = makeRecord();
  const badBlocks: SectorBlock[] = [
    { id: 42, lba: 42000, endLba: 42999, status: 'bad', responseTimeMs: -1, errorCode: 'UNC' },
  ];

  const reportHtml = renderToStaticMarkup(
    React.createElement(ReportModal, {
      record,
      badBlocks,
      smartSnapshots: makeSnapshots(),
      onClose: () => {},
    })
  );
  assert.ok(!reportHtml.includes('Wear TTF'));
  assert.ok(reportHtml.includes('펌웨어 오류 요약'));
  assert.ok(reportHtml.includes('REC-V480-001'));

  const gridBlocks: SectorBlock[] = Array.from({ length: 32 }, (_, idx) => ({
    id: idx,
    lba: idx * 1000,
    endLba: idx * 1000 + 999,
    status: idx === 12 ? 'bad' : 'good',
    responseTimeMs: idx === 12 ? -1 : 2.1,
  }));

  const gridHtml = renderToStaticMarkup(
    React.createElement(SectorGrid, {
      blocks: gridBlocks,
      activeBlockIndex: 12,
      locale: 'en',
    })
  );
  assert.ok(gridHtml.length > 100);
});

test('SectorGrid hook extraction, v5.1.0 manifest parity, benchmark honesty, and zero email leak guards pass', () => {
  const root = process.cwd();
  const sectorGridSource = fs.readFileSync(path.join(root, 'src/components/SectorGrid.tsx'), 'utf8');
  const canvasHookPath = path.join(root, 'src/hooks/useSectorGridCanvas.ts');
  const interactionsHookPath = path.join(root, 'src/hooks/useSectorGridInteractions.ts');
  const reportSummaryPath = path.join(root, 'src/utils/reportDiagnosticsSummary.ts');
  const nativeEngineSource = fs.readFileSync(path.join(root, 'src/utils/nativeDriveEngine.ts'), 'utf8');
  const hwDetailsModalSource = fs.readFileSync(path.join(root, 'src/components/DiskHardwareDetailsModal.tsx'), 'utf8');

  assert.ok(fs.existsSync(canvasHookPath));
  assert.ok(fs.existsSync(interactionsHookPath));
  assert.ok(fs.existsSync(reportSummaryPath));
  assert.ok(sectorGridSource.split('\n').length < 1600, 'SectorGrid.tsx should stay under 1600 lines');
  assert.ok(sectorGridSource.includes('useSectorGridCanvas'));
  assert.ok(sectorGridSource.includes('useSectorGridInteractions'));
  assert.ok(!nativeEngineSource.includes('readMbSec * 0.85'), 'Read-only browser benchmark must not fabricate 0.85x write throughput');
  assert.ok(!hwDetailsModalSource.includes('4KB 랜덤 블록 레이턴시'), 'Benchmark UI must not mislabel LBA burst reads as 4KB random latency');

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  const pkgLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
    version: string;
    packages?: Record<string, { version?: string }>;
  };
  const projectInfo = fs.readFileSync(path.join(root, 'src/config/projectInfo.ts'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

  assert.equal(pkg.version, '5.1.0');
  assert.equal(pkgLock.version, '5.1.0');
  assert.equal(pkgLock.packages?.['']?.version, '5.1.0');
  assert.ok(projectInfo.includes("versionNumber: '5.1.0'"));
  assert.ok(projectInfo.includes("buildDate: '2026-12-31'"));
  assert.ok(!projectInfo.includes('4.7.9'));
  assert.ok(!readme.includes('4.7.9'));

  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
  for (const rel of ['README.md', 'package.json', 'src/config/projectInfo.ts', 'src/utils/reportDiagnosticsSummary.ts']) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!emailRegex.test(content), `Unexpected email literal in ${rel}`);
  }
});
