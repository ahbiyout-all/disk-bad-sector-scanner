import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DiskDrive, SavedScanRecord, SmartHistorySnapshot } from '../src/types';
import {
  buildSmartFailureForecast,
  FAILURE_CRITICAL_THRESHOLD_PCT,
  FAILURE_WARNING_THRESHOLD_PCT
} from '../src/utils/smartFailureForecast';
import { SmartFailureForecastChart } from '../src/components/SmartFailureForecastChart';

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drive-forecast-test-1',
    name: 'Test HDD',
    model: 'WDC WD40EFPX-68C6CN0',
    serialNumber: 'WD-WX1234567890',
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
      { id: 197, name: 'Current Pending Sector Count', current: 98, worst: 98, threshold: 0, raw: '4', status: 'warning', description: 'Pending sectors' },
      { id: 198, name: 'Uncorrectable Sector Count', current: 100, worst: 100, threshold: 0, raw: '1', status: 'warning', description: 'Uncorrectable sectors' }
    ],
    ...overrides
  };
}

const DAY_MS = 86_400_000;
const BASE_NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

function makeSnapshot(
  idx: number,
  daysAgo: number,
  reallocated: number,
  pending: number,
  healthScore: number,
  tempC = 42
): SmartHistorySnapshot {
  return {
    id: `snap-${idx}`,
    driveId: 'drive-forecast-test-1',
    driveModel: 'WDC WD40EFPX-68C6CN0',
    driveSerial: 'WD-WX1234567890',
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

function makeScanRecord(
  idx: number,
  daysAgo: number,
  badCount: number,
  healthScore: number
): SavedScanRecord {
  return {
    id: `scan-${idx}`,
    driveId: 'drive-forecast-test-1',
    driveModel: 'WDC WD40EFPX-68C6CN0',
    driveSerial: 'WD-WX1234567890',
    driveCapacityGb: 4000,
    date: '2026-12-01',
    timestamp: BASE_NOW - daysAgo * DAY_MS,
    scanMode: 'full',
    totalBlocks: 1000,
    goodCount: 990 - badCount,
    normalCount: 10,
    slowCount: 0,
    criticalCount: 0,
    badCount,
    badLbaList: badCount > 0 ? [1024] : [],
    healthScore,
    durationSeconds: 300,
    avgLatencyMs: 8.5,
    maxLatencyMs: 250,
    smartSnapshot: [
      { id: 5, name: 'Reallocated Sector Count', current: 97, worst: 97, threshold: 140, raw: '6', status: 'warning', description: 'Reallocated sectors' },
      { id: 197, name: 'Current Pending Sector Count', current: 99, worst: 99, threshold: 0, raw: '2', status: 'warning', description: 'Pending sectors' }
    ],
    recommendation: 'Monitor pending sectors'
  };
}

test('buildSmartFailureForecast returns insufficient_data with zero fabrication when no telemetry exists', () => {
  const emptyDrive = makeDrive({
    healthScore: null,
    temperatureC: null,
    powerOnHours: null,
    smartAttributes: []
  });
  const res = buildSmartFailureForecast({
    drive: emptyDrive,
    smartSnapshots: [],
    scanRecords: [],
    nowMs: BASE_NOW
  });
  assert.equal(res.modelMode, 'insufficient_data');
  assert.equal(res.riskLevel, 'unavailable');
  assert.equal(res.historyPoints.length, 0);
  assert.equal(res.regressionPoints.length, 0);
  assert.equal(res.currentProbPct, null);
});

test('buildSmartFailureForecast falls back to weibull_baseline when only a single live reading exists', () => {
  const drive = makeDrive();
  const res = buildSmartFailureForecast({
    drive,
    smartSnapshots: [],
    scanRecords: [],
    horizonDays: 90,
    nowMs: BASE_NOW
  });
  assert.equal(res.modelMode, 'weibull_baseline');
  assert.equal(res.hasSufficientTrendData, false);
  assert.equal(res.hasConfidenceBand, false);
  assert.equal(res.historyPoints.length, 1);
  assert.ok(res.weibullBaselineCurve.length > 5);
  assert.ok(res.forecast90dPct !== null && res.forecast90dPct >= 0 && res.forecast90dPct <= 99.9);
  assert.ok(res.primaryDrivers.some(d => d.id === 'pending'));
  assert.ok(res.primaryDrivers.some(d => d.id === 'reallocated'));
});

test('buildSmartFailureForecast computes hybrid OLS regression, positive degrading slope, and 95% confidence band', () => {
  const drive = makeDrive();
  const snaps = [
    makeSnapshot(1, 30, 0, 0, 98, 38),
    makeSnapshot(2, 20, 2, 1, 91, 41),
    makeSnapshot(3, 10, 6, 2, 84, 43),
    makeSnapshot(4, 3, 10, 3, 79, 45)
  ];
  const scans = [makeScanRecord(1, 2, 2, 78)];

  const res = buildSmartFailureForecast({
    drive,
    smartSnapshots: snaps,
    scanRecords: scans,
    horizonDays: 180,
    nowMs: BASE_NOW
  });

  assert.equal(res.modelMode, 'hybrid_regression');
  assert.equal(res.hasSufficientTrendData, true);
  assert.equal(res.hasConfidenceBand, true);
  assert.equal(res.historyPoints.length, 6); // 4 snapshots + 1 scan + 1 live
  assert.ok(res.slopePctPerDay !== null && res.slopePctPerDay > 0, 'Degrading drive should yield positive failure slope');
  assert.ok(res.rSquared !== null && res.rSquared > 0.65, `Synthetic worsening trend should achieve strong R^2 (got ${res.rSquared})`);
  assert.ok(res.regressionPoints.some(p => p.lower95Pct !== undefined && p.upper95Pct !== undefined));
  assert.ok(
    res.regressionPoints.every(
      p =>
        p.probabilityPct >= 0 &&
        p.probabilityPct <= 99.9 &&
        (p.lower95Pct === undefined || p.lower95Pct <= p.probabilityPct) &&
        (p.upper95Pct === undefined || p.upper95Pct >= p.probabilityPct)
    )
  );
  assert.ok(
    (res.forecast180dPct ?? 0) >= (res.forecast30dPct ?? 0),
    '180-day forecast risk should be >= 30-day forecast risk for degrading history'
  );
  assert.ok(res.riskLevel === 'elevated' || res.riskLevel === 'critical');
  assert.ok(FAILURE_WARNING_THRESHOLD_PCT < FAILURE_CRITICAL_THRESHOLD_PCT);
});

test('buildSmartFailureForecast ignores snapshots belonging to a different serial number', () => {
  const drive = makeDrive();
  const foreignSnap: SmartHistorySnapshot = {
    ...makeSnapshot(99, 10, 50, 50, 20, 62),
    driveId: 'other-drive',
    driveSerial: 'OTHER-SERIAL-999'
  };
  const res = buildSmartFailureForecast({
    drive,
    smartSnapshots: [foreignSnap],
    scanRecords: [],
    nowMs: BASE_NOW
  });
  assert.equal(res.modelMode, 'weibull_baseline');
  assert.equal(res.historyPoints.length, 1);
  assert.equal(res.historyPoints[0].sourceKind, 'live');
});

test('SmartFailureForecastChart renders hybrid regression chart, baseline banner, and empty state via React SSR', () => {
  const drive = makeDrive();
  const snaps = [
    makeSnapshot(1, 24, 0, 0, 97, 38),
    makeSnapshot(2, 12, 4, 2, 86, 42),
    makeSnapshot(3, 2, 10, 4, 78, 45)
  ];

  const hybridHtml = renderToStaticMarkup(
    React.createElement(SmartFailureForecastChart, {
      drive,
      smartSnapshots: snaps,
      scanRecords: [makeScanRecord(1, 18, 1, 90)],
      onRecordSmartSnapshot: () => {},
      onStartScan: () => {}
    })
  );
  assert.match(hybridHtml, /S\.M\.A\.R\.T\. 고장 확률 예측 차트/);
  assert.match(hybridHtml, /<svg/);
  assert.match(hybridHtml, /주의 20%/);
  assert.match(hybridHtml, /위험 50%/);
  assert.match(hybridHtml, /스냅샷 저장/);
  assert.match(hybridHtml, /보류 섹터 \(0xC5\)/);

  const baselineHtml = renderToStaticMarkup(
    React.createElement(SmartFailureForecastChart, {
      drive,
      smartSnapshots: [],
      scanRecords: []
    })
  );
  assert.match(baselineHtml, /data-notice-tone="info"/);
  assert.match(baselineHtml, /Weibull 기준선/);

  const emptyDrive = makeDrive({
    healthScore: null,
    temperatureC: null,
    powerOnHours: null,
    smartAttributes: []
  });
  const emptyHtml = renderToStaticMarkup(
    React.createElement(SmartFailureForecastChart, {
      drive: emptyDrive,
      smartSnapshots: [],
      scanRecords: [],
      onStartScan: () => {}
    })
  );
  assert.match(emptyHtml, /예측 고장 확률 모델에 필요한 텔레메트리가 부족합니다/);
});
