import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  projectSmartDegradationTrend,
  runSmartTrendProjection
} from '../src/utils/predictiveAnalyticsBridge';
import { buildFleetCsvContent, buildFleetJsonPayload } from '../src/utils/scanDiff';
import { DiskDrive } from '../src/types';

const rootDir = path.resolve(import.meta.dirname, '..');

function makeDrive(overrides: Partial<DiskDrive> & { id: string; model: string }): DiskDrive {
  return {
    name: overrides.model,
    serialNumber: 'SN-TEST-01',
    firmware: '1.0',
    type: 'SSD',
    capacityGb: 1000,
    totalSectors: 1_953_525_168,
    interface: 'SATA 6Gb/s',
    healthScore: 98,
    temperatureC: 36,
    powerOnHours: 1000,
    smartAttributes: [],
    ...overrides
  };
}

describe('Fleet Real Telemetry Export & S.M.A.R.T. OLS Trend Tests', () => {
  it('exports real firmware WearPctUsed in Fleet CSV/JSON and wires FleetOverviewDashboard without Weibull RUL', () => {
    const drives = [
      makeDrive({
        id: 'nvme-0',
        model: 'SK hynix P41 1TB',
        type: 'NVMe',
        interface: 'NVMe PCIe 4.0 x4',
        powerOnHours: 800,
        temperatureC: 37,
        hardwareSpecs: {
          logicalSectorSize: 512,
          physicalSectorSize: 512,
          nvmeLogAvailable: true,
          percentageUsed: 8,
          hostWritesTb: 48
        } as DiskDrive['hardwareSpecs']
      }),
      makeDrive({
        id: 'usb-1',
        model: 'Basic Bridge USB',
        type: 'USB',
        isExternal: true,
        powerOnHours: null,
        temperatureC: null,
        healthScore: null,
        smartAttributes: []
      })
    ];

    const csv = buildFleetCsvContent(drives);
    assert.match(csv, /WearPctUsed/);
    assert.doesNotMatch(csv, /EstimatedRulDays|FailureProb90dPct|EstimatedTbwYears|PrimaryRiskFactor/);
    assert.match(csv, /"SK hynix P41 1TB"/);
    assert.match(csv, /,8,"N\/A","N\/A",""/);
    assert.match(csv, /"Basic Bridge USB".*,N\/A,"N\/A","N\/A",""/);

    const jsonPayload = buildFleetJsonPayload(drives);
    assert.equal(jsonPayload.totalDrives, 2);
    assert.equal(jsonPayload.drives[0].percentageUsed, 8);
    assert.equal(jsonPayload.drives[1].percentageUsed, null);

    const fleetTsx = fs.readFileSync(path.join(rootDir, 'src/components/FleetOverviewDashboard.tsx'), 'utf8');
    assert.doesNotMatch(fleetTsx, /summarizeDriveLifespanPrediction/);
    assert.match(fleetTsx, /toggleSort\('wear'\)/);
    assert.match(fleetTsx, /SSD 사용률/);
  });

  it('projects S.M.A.R.T. OLS degradation timelines for both lowerIsWorse and higherIsWorse attributes', () => {
    const day = 86_400;

    // Case A: SSD Health / Wear Indicator dropping 100 -> 90 -> 80 over 20 days (-1.0/day)
    const lowerBetterPts = [
      { timestampSec: 1_700_000_000, value: 100 },
      { timestampSec: 1_700_000_000 + 10 * day, value: 90 },
      { timestampSec: 1_700_000_000 + 20 * day, value: 80 }
    ];
    const wearProj = projectSmartDegradationTrend(lowerBetterPts, 50, 20, true);
    assert.equal(wearProj.trendDirection, 1);
    assert.equal(wearProj.isStatisticallySignificant, true);
    assert.ok(Math.abs(wearProj.slopePerDay + 1.0) < 1e-6);
    assert.ok(Math.abs(wearProj.rSquared - 1.0) < 1e-6);
    assert.ok(Math.abs(wearProj.projectedDaysToWarning - 30) < 1e-4);
    assert.ok(Math.abs(wearProj.projectedDaysToCritical - 60) < 1e-4);

    // Case B: Reallocated sectors rising 0 -> 10 -> 20 over 20 days (+1.0/day)
    const higherWorsePts = [
      { timestampSec: 1_700_000_000, value: 0 },
      { timestampSec: 1_700_000_000 + 10 * day, value: 10 },
      { timestampSec: 1_700_000_000 + 20 * day, value: 20 }
    ];
    const reallocProj = projectSmartDegradationTrend(higherWorsePts, 15, 50, false);
    assert.equal(reallocProj.trendDirection, 1);
    assert.equal(reallocProj.projectedDaysToWarning, 0);
    assert.ok(Math.abs(reallocProj.projectedDaysToCritical - 30) < 1e-4);

    // Case C: Sub-1-hour span prevents wildly extrapolated slopes
    const subHour = projectSmartDegradationTrend(
      [
        { timestampSec: 1_700_000_000, value: 100 },
        { timestampSec: 1_700_000_000 + 60, value: 98 }
      ],
      50,
      20,
      true
    );
    assert.equal(subHour.slopePerDay, 0);
    assert.equal(subHour.projectedDaysToWarning, -1);
    assert.equal(subHour.projectedDaysToCritical, -1);
  });

  it('verifies OLS trend Tauri IPC fallback and Fleet CSV formula-injection sanitization', async () => {
    const prevWin = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;

    try {
      const trendRes = await runSmartTrendProjection(
        [
          { timestampSec: 1_700_000_000, value: 95 },
          { timestampSec: 1_700_000_000 + 86400 * 5, value: 90 },
          { timestampSec: 1_700_000_000 + 86400 * 10, value: 85 }
        ],
        60,
        30,
        true
      );
      assert.equal(trendRes.engineSource, 'ts-parity');
      assert.equal(trendRes.trendDirection, 1);
    } finally {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWin;
    }

    // CSV Formula Injection sanitization on Fleet Export
    const maliciousDrive = makeDrive({
      id: 'inj-1',
      model: '=CMD("calc")',
      serialNumber: '+1+2',
      mountPoint: '@EVIL'
    });
    const sanitizedCsv = buildFleetCsvContent([maliciousDrive]);
    assert.match(sanitizedCsv, /"'=CMD\(""calc""\)"/);
    assert.match(sanitizedCsv, /"'\+1\+2"/);
    assert.match(sanitizedCsv, /"'@EVIL"/);
  });
});
