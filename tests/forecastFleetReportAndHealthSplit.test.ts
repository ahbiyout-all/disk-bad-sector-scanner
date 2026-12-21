import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  DiskDrive,
  SavedScanRecord,
  ScanTelemetry,
  SmartHistorySnapshot
} from '../src/types';
import { buildForecastSummaryFromScanRecord } from '../src/utils/smartFailureForecast';
import { buildHtmlReportDocument } from '../src/utils/reportGenerator';
import { FleetOverviewDashboard } from '../src/components/FleetOverviewDashboard';
import { ReportModal } from '../src/components/ReportModal';
import { HealthSummaryDashboard } from '../src/components/HealthSummaryDashboard';

const rootDir = path.resolve(import.meta.dirname, '..');
const DAY_MS = 86_400_000;
const BASE_NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drive-v477-test-1',
    name: 'Test HDD',
    model: 'WDC WD40EFPX-68C6CN0',
    serialNumber: 'WD-WX477TEST01',
    firmware: '82.00A82',
    capacityGb: 4000,
    type: 'HDD',
    interface: 'SATA 6Gb/s',
    totalSectors: 7_814_037_168,
    healthScore: 76,
    temperatureC: 44,
    powerOnHours: 18_400,
    smartAttributes: [
      { id: 5, name: 'Reallocated Sector Count', current: 96, worst: 96, threshold: 140, raw: '12', status: 'warning', description: 'Reallocated sectors' },
      { id: 9, name: 'Power-On Hours', current: 82, worst: 82, threshold: 0, raw: '18400', status: 'good', description: 'Power on hours' },
      { id: 194, name: 'Temperature', current: 106, worst: 99, threshold: 0, raw: '44', status: 'good', description: 'Drive temperature' },
      { id: 197, name: 'Current Pending Sector Count', current: 98, worst: 98, threshold: 0, raw: '4', status: 'warning', description: 'Pending sectors' },
      { id: 198, name: 'Uncorrectable Sector Count', current: 100, worst: 100, threshold: 0, raw: '1', status: 'warning', description: 'Uncorrectable sectors' }
    ],
    ...overrides
  };
}

function makeSnapshot(
  idx: number,
  daysAgo: number,
  reallocated: number,
  pending: number,
  healthScore: number,
  tempC = 42
): SmartHistorySnapshot {
  return {
    id: `snap-v477-${idx}`,
    driveId: 'drive-v477-test-1',
    driveModel: 'WDC WD40EFPX-68C6CN0',
    driveSerial: 'WD-WX477TEST01',
    timestamp: BASE_NOW - daysAgo * DAY_MS,
    source: 'auto-poll',
    healthScore,
    temperatureC: tempC,
    powerOnHours: 18_400 - daysAgo * 8,
    smartAttributes: [
      { id: 5, name: 'Reallocated Sector Count', current: Math.max(50, 100 - reallocated), worst: 95, threshold: 140, raw: String(reallocated), status: reallocated > 0 ? 'warning' : 'good', description: 'Reallocated sectors' },
      { id: 197, name: 'Current Pending Sector Count', current: Math.max(50, 100 - pending), worst: 95, threshold: 0, raw: String(pending), status: pending > 0 ? 'warning' : 'good', description: 'Pending sectors' },
      { id: 198, name: 'Uncorrectable Sector Count', current: 100, worst: 100, threshold: 0, raw: '0', status: 'good', description: 'Uncorrectable sectors' }
    ]
  };
}

function makeScanRecord(overrides: Partial<SavedScanRecord> = {}): SavedScanRecord {
  return {
    id: 'scan-v477-latest',
    driveId: 'drive-v477-test-1',
    driveModel: 'WDC WD40EFPX-68C6CN0',
    driveSerial: 'WD-WX477TEST01',
    driveCapacityGb: 4000,
    date: '2026-12-21',
    timestamp: BASE_NOW,
    scanMode: 'full',
    totalBlocks: 1000,
    goodCount: 980,
    normalCount: 12,
    slowCount: 4,
    criticalCount: 2,
    badCount: 2,
    badLbaList: [2048, 4096],
    healthScore: 76,
    durationSeconds: 320,
    avgLatencyMs: 9.2,
    maxLatencyMs: 410,
    smartSnapshot: [
      { id: 5, name: 'Reallocated Sector Count', current: 96, worst: 96, threshold: 140, raw: '12', status: 'warning', description: 'Reallocated sectors' },
      { id: 9, name: 'Power-On Hours', current: 82, worst: 82, threshold: 0, raw: '18400', status: 'good', description: 'Power on hours' },
      { id: 194, name: 'Temperature', current: 106, worst: 99, threshold: 0, raw: '44', status: 'good', description: 'Drive temperature' },
      { id: 197, name: 'Current Pending Sector Count', current: 98, worst: 98, threshold: 0, raw: '4', status: 'warning', description: 'Pending sectors' }
    ],
    recommendation: 'Back up immediately and schedule drive replacement.',
    ...overrides
  };
}

function makeTelemetry(): ScanTelemetry {
  return {
    currentBlockIndex: 1000,
    totalBlocks: 1000,
    currentLba: 7_814_037_168,
    scannedPercentage: 100,
    elapsedSeconds: 320,
    remainingSeconds: 0,
    scanSpeedBlocksPerSec: 3.1,
    scanSpeedMbPerSec: 142.5,
    goodCount: 980,
    normalCount: 12,
    slowCount: 4,
    criticalCount: 2,
    badCount: 2,
    status: 'completed'
  };
}

test('buildForecastSummaryFromScanRecord returns null without telemetry, weibull_baseline on single record, and hybrid_regression with history', () => {
  const emptyRecord = makeScanRecord({
    id: 'scan-empty',
    healthScore: null,
    badCount: 0,
    smartSnapshot: []
  });
  assert.equal(buildForecastSummaryFromScanRecord(emptyRecord, [], []), null);

  const singleRecord = makeScanRecord({
    id: 'scan-single',
    badCount: 1,
    smartSnapshot: [
      { id: 5, name: 'Reallocated Sector Count', current: 98, worst: 98, threshold: 140, raw: '3', status: 'warning', description: 'Reallocated sectors' },
      { id: 197, name: 'Current Pending Sector Count', current: 99, worst: 99, threshold: 0, raw: '1', status: 'warning', description: 'Pending sectors' }
    ]
  });
  const baseline = buildForecastSummaryFromScanRecord(singleRecord, [], [singleRecord]);
  assert.ok(baseline !== null);
  assert.equal(baseline.modelMode, 'weibull_baseline');
  assert.equal(baseline.historyCount, 1);

  const snaps = [
    makeSnapshot(1, 30, 0, 0, 98, 38),
    makeSnapshot(2, 20, 2, 1, 91, 41),
    makeSnapshot(3, 10, 6, 2, 84, 43),
    makeSnapshot(4, 3, 10, 3, 79, 45)
  ];
  const latestRecord = makeScanRecord();
  const hybrid = buildForecastSummaryFromScanRecord(latestRecord, snaps, [latestRecord]);
  assert.ok(hybrid !== null);
  assert.equal(hybrid.modelMode, 'hybrid_regression');
  assert.ok(hybrid.historyCount >= 5);
  assert.ok(hybrid.slopePctPerDay !== null && hybrid.slopePctPerDay > 0);
  assert.ok(hybrid.forecast90dPct !== null);
});

test('buildHtmlReportDocument includes predictive forecast summary and escapes XSS payloads', () => {
  const snaps = [
    makeSnapshot(1, 24, 0, 0, 97, 38),
    makeSnapshot(2, 12, 4, 2, 86, 42),
    makeSnapshot(3, 2, 10, 4, 78, 45)
  ];
  const xssRecord = makeScanRecord({
    driveModel: 'WD<script>alert("xss")</script>',
    recommendation: 'Replace "soon" & verify <img src=x onerror=alert(1)>'
  });

  const html = buildHtmlReportDocument(
    xssRecord,
    [
      {
        id: 10,
        lba: 2048,
        endLba: 4095,
        status: 'bad',
        responseTimeMs: 920,
        errorCode: 'UNC"<script>'
      }
    ],
    { smartSnapshots: snaps, scanRecords: [xssRecord] }
  );

  assert.match(html, /예측 고장 확률 및 회귀 추세 요약/);
  assert.match(html, /OLS 회귀 \+ Weibull 혼합/);
  assert.doesNotMatch(html, /<script>alert\("xss"\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /UNC&quot;&lt;script&gt;/);
});

test('FleetOverviewDashboard renders 90d forecast risk KPI and sortable forecast column via React SSR', () => {
  const drive = makeDrive();
  const snaps = [
    makeSnapshot(1, 24, 0, 0, 97, 38),
    makeSnapshot(2, 12, 4, 2, 86, 42),
    makeSnapshot(3, 2, 10, 4, 78, 45)
  ];
  const html = renderToStaticMarkup(
    React.createElement(FleetOverviewDashboard, {
      drives: [drive],
      selectedDriveId: drive.id,
      locale: 'ko',
      smartSnapshots: snaps,
      scanRecords: [makeScanRecord()],
      onRescanDrives: async () => {},
      onSelectDriveForScan: () => {},
      onOpenHardwareDetails: () => {},
      onOpenUsbMatrix: () => {},
      onBatchQuickAudit: () => {}
    })
  );

  assert.match(html, /90일 고장 고위험/);
  assert.match(html, /90일 예측 위험/);
  assert.match(html, /회귀/);
});

test('ReportModal renders predictive failure forecast card and HTML export action via React SSR', () => {
  const record = makeScanRecord();
  const snaps = [
    makeSnapshot(1, 24, 0, 0, 97, 38),
    makeSnapshot(2, 12, 4, 2, 86, 42),
    makeSnapshot(3, 2, 10, 4, 78, 45)
  ];
  const html = renderToStaticMarkup(
    React.createElement(ReportModal, {
      record,
      badBlocks: [],
      smartSnapshots: snaps,
      scanRecords: [record],
      onClose: () => {}
    })
  );

  assert.match(html, /예측 고장 확률 요약/);
  assert.match(html, /HTML/);
  assert.match(html, /OLS 회귀 \+ Weibull/);
});

test('HealthSummaryDashboard composes split health panels cleanly via React SSR', () => {
  const drive = makeDrive();
  const snaps = [
    makeSnapshot(1, 24, 0, 0, 97, 38),
    makeSnapshot(2, 12, 4, 2, 86, 42),
    makeSnapshot(3, 2, 10, 4, 78, 45)
  ];
  const html = renderToStaticMarkup(
    React.createElement(HealthSummaryDashboard, {
      drive,
      telemetry: makeTelemetry(),
      calculatedHealth: 76,
      scanRecords: [makeScanRecord()],
      smartSnapshots: snaps
    })
  );

  assert.match(html, /S\.M\.A\.R\.T\. 고장 확률 예측 차트/);
  assert.match(html, /Reallocated Sectors Count/);
});

test('HealthSummaryDashboard is cleanly split into focused panels under src/components/health/', () => {
  const dashboardPath = path.join(rootDir, 'src', 'components', 'HealthSummaryDashboard.tsx');
  const dashboardLines = fs.readFileSync(dashboardPath, 'utf8').split(/\r?\n/).length;
  assert.ok(
    dashboardLines < 600,
    `Expected HealthSummaryDashboard.tsx < 600 lines after split, got ${dashboardLines}`
  );

  const expectedPanels = [
    'HealthOverviewCards.tsx',
    'PredictivePrognosticsPanel.tsx',
    'SmartAttributesTablePanel.tsx'
  ];
  for (const file of expectedPanels) {
    const full = path.join(rootDir, 'src', 'components', 'health', file);
    assert.ok(fs.existsSync(full), `Missing extracted panel: src/components/health/${file}`);
  }
});
