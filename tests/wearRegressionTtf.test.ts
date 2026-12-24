import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DiskDrive, SmartHistorySnapshot } from '../src/types';
import {
  buildWearRegressionTtf,
  extractWearPercentFromAttributes,
  fitOrdinaryLeastSquares,
  formatTtfDuration,
} from '../src/utils/wearRegressionEngine';
import { WearRegressionTtfChart } from '../src/components/health/WearRegressionTtfChart';

const DAY_MS = 86_400_000;
const BASE_TS = Date.UTC(2026, 0, 1);

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drv-nvme-1',
    name: 'Samsung SSD 990 PRO 2TB',
    model: 'Samsung SSD 990 PRO 2TB',
    serialNumber: 'S6Z2NJ0T000099B',
    firmware: '4B2QJXD7',
    type: 'NVMe',
    capacityGb: 2000,
    totalSectors: 3907029168,
    interface: 'PCIe 4.0 x4 NVMe',
    healthScore: 60,
    temperatureC: 44,
    powerOnHours: 4800,
    smartAttributes: [
      {
        id: 231,
        name: 'Percentage Used',
        current: 60,
        worst: 60,
        threshold: 10,
        raw: '40',
        status: 'warning',
        description: 'NVMe percentage used wear counter',
      },
    ],
    ...overrides,
  };
}

function makeSnapshots(drive: DiskDrive, points: Array<{ day: number; wear: number }>): SmartHistorySnapshot[] {
  return points.map((p, idx) => ({
    id: `snap-${idx}`,
    driveId: drive.id,
    driveModel: drive.model,
    driveSerial: drive.serialNumber,
    timestamp: BASE_TS + p.day * DAY_MS,
    source: 'manual',
    healthScore: Math.max(0, 100 - p.wear),
    temperatureC: 42,
    powerOnHours: 2400 + p.day * 24,
    smartAttributes: [
      {
        id: 231,
        name: 'Percentage Used',
        current: Math.max(0, 100 - p.wear),
        worst: Math.max(0, 100 - p.wear),
        threshold: 10,
        raw: String(p.wear),
        status: p.wear >= 80 ? 'critical' : 'warning',
        description: '',
      },
    ],
  }));
}

test('extractWearPercentFromAttributes prioritizes NVMe/ATA wear sensors over health fallback', () => {
  const nvme = extractWearPercentFromAttributes(
    [
      {
        id: 202,
        name: 'Percentage Used',
        current: 70,
        worst: 70,
        threshold: 0,
        raw: '35',
        status: 'warning',
        description: '',
      },
    ],
    90
  );
  assert.equal(nvme.source, 'nvme_percentage_used');
  assert.equal(nvme.wearPct, 35);

  const lifeLeft = extractWearPercentFromAttributes(
    [
      {
        id: 231,
        name: 'SSD Life Left',
        current: 72,
        worst: 72,
        threshold: 10,
        raw: '72',
        status: 'good',
        description: '',
      },
    ],
    90
  );
  assert.equal(lifeLeft.source, 'smart_ssd_life_left');
  assert.equal(lifeLeft.wearPct, 28);

  const fallback = extractWearPercentFromAttributes([], 82);
  assert.equal(fallback.source, 'health_depletion_index');
  assert.equal(fallback.wearPct, 18);

  const none = extractWearPercentFromAttributes([], null);
  assert.equal(none.source, 'unavailable');
  assert.equal(none.wearPct, null);
});

test('fitOrdinaryLeastSquares computes exact slope, intercept, and R-squared', () => {
  // Perfect line y = 0.5x + 10
  const fit = fitOrdinaryLeastSquares([0, 10, 20, 30], [10, 15, 20, 25]);
  assert.ok(fit);
  assert.ok(Math.abs(fit.slope - 0.5) < 1e-6);
  assert.ok(Math.abs(fit.intercept - 10) < 1e-6);
  assert.equal(fit.rSquared, 1);
  assert.equal(fit.residualStdErr, 0);

  // Degenerate constant X returns null
  assert.equal(fitOrdinaryLeastSquares([5, 5], [10, 20]), null);
  assert.equal(fitOrdinaryLeastSquares([1], [10]), null);
});

test('buildWearRegressionTtf projects accurate TTF from multi-snapshot history', () => {
  const drive = makeDrive({ healthScore: 50 });
  // 1% wear increase every 2 days: day 0 -> 10%, day 20 -> 20%, day 40 -> 30%, day 60 -> 40%, day 80 -> 50%
  const snapshots = makeSnapshots(drive, [
    { day: 0, wear: 10 },
    { day: 20, wear: 20 },
    { day: 40, wear: 30 },
    { day: 60, wear: 40 },
    { day: 80, wear: 50 },
  ]);
  drive.smartAttributes[0].raw = '50';

  const result = buildWearRegressionTtf({
    drive,
    smartSnapshots: snapshots,
    thresholdPct: 100,
    nowMs: BASE_TS + 80 * DAY_MS,
  });

  assert.equal(result.supported, true);
  assert.equal(result.regression?.isBaselineAnchorOnly, false);
  assert.ok(result.regression && result.regression.rSquared >= 0.99);
  assert.ok(result.projectedTtfDays !== null && Math.abs(result.projectedTtfDays - 100) <= 1);
  assert.equal(result.riskTier, 'warning');
  assert.ok(result.projectedFailureDateIso);
  assert.ok(result.projectionCurve.some((p) => p.isThresholdCrossing));

  // Earlier 80% replacement threshold halves remaining days to ~60d (critical tier)
  const early = buildWearRegressionTtf({
    drive,
    smartSnapshots: snapshots,
    thresholdPct: 80,
    nowMs: BASE_TS + 80 * DAY_MS,
  });
  assert.ok(early.projectedTtfDays !== null && Math.abs(early.projectedTtfDays - 60) <= 1);
  assert.equal(early.riskTier, 'critical');
});

test('buildWearRegressionTtf falls back to baseline anchor when single live reading exists', () => {
  const drive = makeDrive({ powerOnHours: 2400 }); // 100 days at 40% wear => ~150d remaining
  const result = buildWearRegressionTtf({
    drive,
    smartSnapshots: [],
    thresholdPct: 100,
    nowMs: BASE_TS + 100 * DAY_MS,
  });

  assert.equal(result.supported, true);
  assert.equal(result.regression?.isBaselineAnchorOnly, true);
  assert.equal(result.regression?.confidenceLevel, 'baseline');
  assert.ok(result.projectedTtfDays !== null && Math.abs(result.projectedTtfDays - 150) <= 2);
});

test('buildWearRegressionTtf handles missing telemetry cleanly and formats durations', () => {
  const emptyDrive = makeDrive({
    healthScore: null,
    powerOnHours: null,
    smartAttributes: [],
  });
  const res = buildWearRegressionTtf({ drive: emptyDrive });
  assert.equal(res.supported, false);
  assert.equal(res.riskTier, 'unknown');

  assert.equal(formatTtfDuration(null, 'en'), 'Stable / N/A');
  assert.equal(formatTtfDuration(0, 'en'), 'Threshold reached');
  assert.equal(formatTtfDuration(120, 'en'), '120 days');
  assert.equal(formatTtfDuration(730, 'en'), '2.0 yr (730d)');
  assert.equal(formatTtfDuration(5000, 'en'), '> 10 yr');
});

test('SSR smoke test renders WearRegressionTtfChart in populated and empty states', () => {
  const drive = makeDrive();
  const snapshots = makeSnapshots(drive, [
    { day: 0, wear: 10 },
    { day: 30, wear: 25 },
    { day: 60, wear: 40 },
  ]);

  const html = renderToStaticMarkup(
    React.createElement(WearRegressionTtfChart, {
      drive,
      smartSnapshots: snapshots,
      locale: 'en',
      onRecordSmartSnapshot: () => {},
    })
  );
  assert.match(html, /Wear-Level Time-to-Failure Regression/);
  assert.match(html, /Projected TTF/);
  assert.match(html, /Threshold 100%/);
  assert.match(html, /<svg/);

  const emptyDrive = makeDrive({
    healthScore: null,
    powerOnHours: null,
    smartAttributes: [],
  });
  const emptyHtml = renderToStaticMarkup(
    React.createElement(WearRegressionTtfChart, {
      drive: emptyDrive,
      smartSnapshots: [],
      locale: 'ko',
    })
  );
  assert.match(emptyHtml, /회귀 예측을 위한 마모 이력이 부족합니다/);
});
