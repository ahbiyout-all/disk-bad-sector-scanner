import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DiskDrive, SavedScanRecord, SmartHistorySnapshot } from '../src/types';
import {
  DEFAULT_FORECAST_RISK_THRESHOLDS,
  FORECAST_THRESHOLD_PRESETS,
  buildForecastSummaryFromScanRecord,
  buildSmartFailureForecast,
  matchForecastThresholdPreset,
  normalizeForecastRiskThresholds,
  validateForecastRiskThresholds
} from '../src/utils/smartFailureForecast';
import { buildHtmlReportDocument } from '../src/utils/reportGenerator';
import { ForecastRiskThresholdCard } from '../src/components/settings/ForecastRiskThresholdCard';
import { SmartFailureForecastChart } from '../src/components/SmartFailureForecastChart';
import { FleetOverviewDashboard } from '../src/components/FleetOverviewDashboard';
import { ReportModal } from '../src/components/ReportModal';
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
const DAY_MS = 86_400_000;
const BASE_NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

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

function makeSnapshot(
  idx: number,
  daysAgo: number,
  reallocated: number,
  pending: number,
  healthScore: number
): SmartHistorySnapshot {
  return {
    id: `snap-v478-${idx}`,
    driveId: 'drive-v478-test-1',
    driveModel: 'WDC WD40EFPX-68C6CN0',
    driveSerial: 'WD-WX478TEST01',
    timestamp: BASE_NOW - daysAgo * DAY_MS,
    source: 'auto-poll',
    healthScore,
    temperatureC: 41,
    powerOnHours: 12_000 - daysAgo * 8,
    smartAttributes: [
      { id: 5, name: 'Reallocated Sector Count', current: Math.max(60, 100 - reallocated), worst: 98, threshold: 140, raw: String(reallocated), status: reallocated > 0 ? 'warning' : 'good', description: 'Reallocated sectors' },
      { id: 197, name: 'Current Pending Sector Count', current: Math.max(60, 100 - pending), worst: 98, threshold: 0, raw: String(pending), status: pending > 0 ? 'warning' : 'good', description: 'Pending sectors' }
    ]
  };
}

function makeScanRecord(overrides: Partial<SavedScanRecord> = {}): SavedScanRecord {
  return {
    id: 'scan-v478-1',
    driveId: 'drive-v478-test-1',
    driveModel: 'WDC WD40EFPX-68C6CN0',
    driveSerial: 'WD-WX478TEST01',
    driveCapacityGb: 4000,
    date: '2026-12-21',
    timestamp: BASE_NOW,
    scanMode: 'full',
    totalBlocks: 1000,
    goodCount: 985,
    normalCount: 10,
    slowCount: 3,
    criticalCount: 1,
    badCount: 1,
    badLbaList: [2048],
    healthScore: 84,
    durationSeconds: 260,
    avgLatencyMs: 7.4,
    maxLatencyMs: 310,
    smartSnapshot: [
      { id: 5, name: 'Reallocated Sector Count', current: 98, worst: 98, threshold: 140, raw: '4', status: 'warning', description: 'Reallocated sectors' },
      { id: 197, name: 'Current Pending Sector Count', current: 99, worst: 99, threshold: 0, raw: '2', status: 'warning', description: 'Pending sectors' }
    ],
    recommendation: 'Continue monitoring drive health.',
    ...overrides
  };
}

test('normalizeForecastRiskThresholds, validateForecastRiskThresholds, and preset matching enforce strict monotonic rules', () => {
  const normalized = normalizeForecastRiskThresholds({
    watchPct: 30,
    warningPct: 20, // inverted
    criticalPct: 15, // inverted
    warningEtaDays: 25,
    criticalEtaDays: 60 // inverted
  });
  assert.ok(normalized.watchPct < normalized.warningPct);
  assert.ok(normalized.warningPct < normalized.criticalPct);
  assert.ok(normalized.criticalEtaDays <= normalized.warningEtaDays);

  assert.equal(validateForecastRiskThresholds(DEFAULT_FORECAST_RISK_THRESHOLDS), null);
  assert.ok(
    validateForecastRiskThresholds({
      ...DEFAULT_FORECAST_RISK_THRESHOLDS,
      warningPct: 55,
      criticalPct: 50
    }) !== null
  );
  assert.ok(
    validateForecastRiskThresholds({
      ...DEFAULT_FORECAST_RISK_THRESHOLDS,
      warningEtaDays: 20,
      criticalEtaDays: 45
    }) !== null
  );

  assert.equal(matchForecastThresholdPreset(FORECAST_THRESHOLD_PRESETS.strict.thresholds), 'strict');
  assert.equal(matchForecastThresholdPreset(FORECAST_THRESHOLD_PRESETS.balanced.thresholds), 'balanced');
  assert.equal(matchForecastThresholdPreset(FORECAST_THRESHOLD_PRESETS.relaxed.thresholds), 'relaxed');
  assert.equal(
    matchForecastThresholdPreset({ ...DEFAULT_FORECAST_RISK_THRESHOLDS, warningPct: 24 }),
    'custom'
  );
});

test('custom riskThresholds dynamically alter forecast riskLevel and HTML report labels', () => {
  const drive = makeDrive();
  const snaps = [
    makeSnapshot(1, 20, 0, 0, 96),
    makeSnapshot(2, 10, 2, 1, 90),
    makeSnapshot(3, 2, 4, 2, 85)
  ];

  const strict = buildSmartFailureForecast({
    drive,
    smartSnapshots: snaps,
    scanRecords: [],
    horizonDays: 90,
    nowMs: BASE_NOW,
    riskThresholds: {
      watchPct: 3,
      warningPct: 10,
      criticalPct: 20,
      slopeWatchPctPerDay: 0.02,
      warningEtaDays: 120,
      criticalEtaDays: 60
    }
  });

  const relaxed = buildSmartFailureForecast({
    drive,
    smartSnapshots: snaps,
    scanRecords: [],
    horizonDays: 90,
    nowMs: BASE_NOW,
    riskThresholds: {
      watchPct: 35,
      warningPct: 60,
      criticalPct: 85,
      slopeWatchPctPerDay: 3.0,
      warningEtaDays: 10,
      criticalEtaDays: 5
    }
  });

  assert.equal(strict.thresholds.warningPct, 10);
  assert.equal(strict.thresholds.criticalPct, 20);
  assert.equal(relaxed.thresholds.warningPct, 60);
  assert.equal(relaxed.thresholds.criticalPct, 85);

  const severityRank: Record<string, number> = {
    unavailable: 0,
    nominal: 1,
    watch: 2,
    elevated: 3,
    critical: 4
  };
  assert.ok(
    severityRank[strict.riskLevel] >= severityRank[relaxed.riskLevel],
    `Strict thresholds (${strict.riskLevel}) should rate >= relaxed thresholds (${relaxed.riskLevel})`
  );

  const rec = makeScanRecord();
  const summary = buildForecastSummaryFromScanRecord(rec, snaps, [rec], strict.thresholds);
  assert.ok(summary !== null);
  assert.equal(summary.thresholds.warningPct, 10);
  assert.equal(summary.thresholds.criticalPct, 20);

  const html = buildHtmlReportDocument(rec, [], {
    smartSnapshots: snaps,
    scanRecords: [rec],
    riskThresholds: strict.thresholds
  });
  assert.match(html, /임계치 도달 \(10% \/ 20%\)/);
});

test('ForecastRiskThresholdCard, SmartFailureForecastChart, FleetOverviewDashboard, and ReportModal render custom thresholds via React SSR', () => {
  const customThresholds = {
    watchPct: 6,
    warningPct: 14,
    criticalPct: 38,
    slopeWatchPctPerDay: 0.04,
    warningEtaDays: 75,
    criticalEtaDays: 35
  };

  const cardHtml = renderToStaticMarkup(
    React.createElement(ForecastRiskThresholdCard, {
      thresholds: customThresholds,
      onChange: () => {}
    })
  );
  assert.match(cardHtml, /예측 고장 확률 자동 위험 임계치/);
  assert.match(cardHtml, /사용자 맞춤/);
  assert.match(cardHtml, /기본값 복원/);

  const drive = makeDrive();
  const snaps = [
    makeSnapshot(1, 20, 0, 0, 96),
    makeSnapshot(2, 10, 2, 1, 90),
    makeSnapshot(3, 2, 4, 2, 85)
  ];

  const chartHtml = renderToStaticMarkup(
    React.createElement(SmartFailureForecastChart, {
      drive,
      smartSnapshots: snaps,
      scanRecords: [makeScanRecord()],
      riskThresholds: customThresholds
    })
  );
  assert.match(chartHtml, /주의 14%/);
  assert.match(chartHtml, /위험 38%/);

  const fleetHtml = renderToStaticMarkup(
    React.createElement(FleetOverviewDashboard, {
      drives: [drive],
      selectedDriveId: drive.id,
      locale: 'ko',
      smartSnapshots: snaps,
      scanRecords: [makeScanRecord()],
      forecastRiskThresholds: customThresholds,
      onRescanDrives: async () => {},
      onSelectDriveForScan: () => {},
      onOpenHardwareDetails: () => {},
      onOpenUsbMatrix: () => {},
      onBatchQuickAudit: () => {}
    })
  );
  assert.match(fleetHtml, /90일 예측 위험/);

  const reportHtml = renderToStaticMarkup(
    React.createElement(ReportModal, {
      record: makeScanRecord(),
      badBlocks: [],
      smartSnapshots: snaps,
      scanRecords: [makeScanRecord()],
      forecastRiskThresholds: customThresholds,
      onClose: () => {}
    })
  );
  assert.match(reportHtml, /임계치 도달 \(14% \/ 38%\)/);
});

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
