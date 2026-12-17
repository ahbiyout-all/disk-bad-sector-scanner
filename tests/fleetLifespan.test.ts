import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeAcousticSeekProfile,
  computeWeibullRul,
  evaluateThermalWearStress,
  formatPredictedLifespanSummary,
  projectSmartDegradationTrend,
  resolveDriveMediaTypeCode,
  runAcousticSeekAnalysis,
  runPredictiveWeibullRul,
  runSmartTrendProjection,
  runThermalWearEvaluation,
  summarizeDriveLifespanPrediction
} from '../src/utils/predictiveAnalyticsBridge';
import { buildFleetCsvContent, buildFleetJsonPayload } from '../src/utils/scanDiff';
import { DiskDrive, SectorBlock } from '../src/types';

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

describe('Per-Device Predicted Lifespan Test Scenarios', () => {
  it('Scenario 1: evaluates media-specific Weibull RUL baselines across NVMe, SATA SSD, HDD, USB, and sensor-less bridges', () => {
    const nvme = makeDrive({
      id: 'nvme-0',
      model: 'Samsung 990 PRO 2TB',
      type: 'NVMe',
      interface: 'NVMe PCIe 4.0 x4',
      powerOnHours: 1000,
      temperatureC: 38,
      hardwareSpecs: {
        logicalSectorSize: 512,
        physicalSectorSize: 512,
        nvmeLogAvailable: true,
        percentageUsed: 5,
        availableSparePercent: 100,
        hostWritesTb: 40
      } as DiskDrive['hardwareSpecs']
    });
    const sataSsd = makeDrive({
      id: 'ssd-1',
      model: 'Crucial MX500 1TB',
      type: 'SSD',
      interface: 'SATA 6Gb/s',
      powerOnHours: 1000,
      temperatureC: 38
    });
    const hdd = makeDrive({
      id: 'hdd-2',
      model: 'Seagate IronWolf 4TB',
      type: 'HDD',
      interface: 'SATA 6Gb/s',
      powerOnHours: 1000,
      temperatureC: 38
    });
    const usb = makeDrive({
      id: 'usb-3',
      model: 'SanDisk Extreme Pro USB',
      type: 'USB',
      isExternal: true,
      interface: 'USB 3.2 Gen 1',
      powerOnHours: 1000,
      temperatureC: 38
    });
    const sensorless = makeDrive({
      id: 'usb-4',
      model: 'JMicron Optical Bridge (No SMART)',
      type: 'USB',
      isExternal: true,
      interface: 'USB 3.0',
      healthScore: null,
      temperatureC: null,
      powerOnHours: null,
      smartAttributes: []
    });

    assert.equal(resolveDriveMediaTypeCode(nvme), 2);
    assert.equal(resolveDriveMediaTypeCode(sataSsd), 1);
    assert.equal(resolveDriveMediaTypeCode(hdd), 0);
    assert.equal(resolveDriveMediaTypeCode(usb), 3);

    const pNvme = summarizeDriveLifespanPrediction(nvme);
    const pSsd = summarizeDriveLifespanPrediction(sataSsd);
    const pHdd = summarizeDriveLifespanPrediction(hdd);
    const pUsb = summarizeDriveLifespanPrediction(usb);
    const pNone = summarizeDriveLifespanPrediction(sensorless);

    assert.ok(pNvme.estimatedRulDays! >= pSsd.estimatedRulDays!);
    assert.ok(pSsd.estimatedRulDays! >= pHdd.estimatedRulDays!);
    assert.ok(pHdd.estimatedRulDays! >= pUsb.estimatedRulDays!);
    assert.equal(pNone.hasTelemetry, false);
    assert.equal(pNone.estimatedRulDays, null);
    assert.equal(formatPredictedLifespanSummary(null, 'ko'), 'N/A');
  });

  it('Scenario 2: models Flash wear depletion (% Used, Spare %), Arrhenius thermal acceleration, and TBW remaining years', () => {
    const wornHotNvme = makeDrive({
      id: 'nvme-worn',
      model: 'NVMe High-Wear Server Drive',
      type: 'NVMe',
      interface: 'NVMe PCIe 4.0 x4',
      powerOnHours: 18_000,
      temperatureC: 66,
      healthScore: 45,
      hardwareSpecs: {
        logicalSectorSize: 512,
        physicalSectorSize: 512,
        nvmeLogAvailable: true,
        percentageUsed: 88,
        availableSparePercent: 18,
        hostWritesTb: 950,
        currentTempC: 66,
        maxTempRecordedC: 74
      } as DiskDrive['hardwareSpecs']
    });

    const pred = summarizeDriveLifespanPrediction(wornHotNvme);
    assert.equal(pred.hasTelemetry, true);
    assert.equal(pred.percentageUsed, 88);
    assert.ok(pred.tbwRemainingYears !== null && pred.tbwRemainingYears > 0 && pred.tbwRemainingYears < 1.5);
    assert.ok(pred.arrheniusAccelFactor !== null && pred.arrheniusAccelFactor > 2.5);
    assert.ok((pred.riskGradeCode ?? 0) >= 2);

    // Direct thermal evaluation verifies Arrhenius 35C reference baseline (~1.0x) vs 65C high acceleration
    const coolThermal = evaluateThermalWearStress({
      mediaType: 2,
      currentTempCelsius: 35,
      peakTempCelsius: 38,
      warningTempTimeMin: 0,
      criticalTempTimeMin: 0,
      powerOnHours: 5000,
      totalTbWritten: 50,
      ratedTbwLimitTb: 600
    });
    const hotThermal = evaluateThermalWearStress({
      mediaType: 2,
      currentTempCelsius: 65,
      peakTempCelsius: 72,
      warningTempTimeMin: 200,
      criticalTempTimeMin: 30,
      powerOnHours: 5000,
      totalTbWritten: 580,
      ratedTbwLimitTb: 600
    });
    assert.ok(Math.abs(coolThermal.arrheniusAccelerationFactor - 1.0) < 0.05);
    assert.ok(hotThermal.arrheniusAccelerationFactor > coolThermal.arrheniusAccelerationFactor * 3);
    assert.equal(hotThermal.thermalGradeCode, 4);

    // Weibull with critical pending/reallocated sectors drops RUL sharply and classifies risk Grade >= 3
    const badHddWeibull = computeWeibullRul({
      mediaType: 0,
      powerOnHours: 24_000,
      temperatureCelsius: 54,
      percentageUsed: 0,
      availableSparePct: 100,
      reallocatedSectors: 42,
      pendingSectors: 10,
      uncorrectableErrors: 4,
      unsafeShutdowns: 12,
      avgDailyPowerOnHours: 8
    });
    assert.ok(badHddWeibull.riskGradeCode >= 3);
    assert.ok(badHddWeibull.estimatedRulDays <= 365);
    assert.match(badHddWeibull.primaryRiskFactor, /Pending|Reallocated|Uncorrectable/);
  });

  it('Scenario 3: exports lifespan columns in Fleet CSV/JSON and wires FleetOverviewDashboard & WinPE Lite UI', () => {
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
    assert.match(csv, /EstimatedRulDays,FailureProb90dPct,WearPctUsed,EstimatedTbwYears,PrimaryRiskFactor/);
    assert.match(csv, /"SK hynix P41 1TB"/);
    assert.match(csv, /,8,/);
    assert.match(csv, /"Basic Bridge USB".*,N\/A,N\/A,N\/A,N\/A,"N\/A"/);

    const jsonPayload = buildFleetJsonPayload(drives);
    assert.equal(jsonPayload.totalDrives, 2);
    assert.equal(jsonPayload.drives[0].lifespanPrediction.hasTelemetry, true);
    assert.equal(jsonPayload.drives[1].lifespanPrediction.hasTelemetry, false);

    const fleetTsx = fs.readFileSync(path.join(rootDir, 'src/components/FleetOverviewDashboard.tsx'), 'utf8');
    assert.match(fleetTsx, /summarizeDriveLifespanPrediction/);
    assert.match(fleetTsx, /toggleSort\('rul'\)/);
    assert.match(fleetTsx, /Est\. Lifespan/);

    const winpeUi = fs.readFileSync(path.join(rootDir, 'src/native/winpe-lite/src/ui.rs'), 'utf8');
    assert.match(winpeUi, /예상 수명:/);
  });

  it('Scenario 4: validates formatting boundaries, exhausted >100% TBW clamping, and outlier sensor sanitization', () => {
    assert.equal(formatPredictedLifespanSummary(-10, 'ko'), 'N/A');
    assert.equal(formatPredictedLifespanSummary(Number.NaN, 'en'), 'N/A');
    assert.equal(formatPredictedLifespanSummary(Number.POSITIVE_INFINITY, 'ko'), 'N/A');
    assert.equal(formatPredictedLifespanSummary(0, 'ko'), '0일');
    assert.equal(formatPredictedLifespanSummary(0, 'en'), '0d');
    assert.equal(formatPredictedLifespanSummary(364, 'ko'), '364일');
    assert.equal(formatPredictedLifespanSummary(365, 'ko'), '약 1.0년 (365일)');
    assert.equal(formatPredictedLifespanSummary(365, 'en'), '~1.0y (365d)');

    // Saturated >100% used NVMe with implausible temp (250C) sanitizes temp cleanly and clamps TBW remaining years to 0
    const saturatedNvme = makeDrive({
      id: 'nvme-sat',
      model: 'Overused Enterprise NVMe',
      type: 'NVMe',
      interface: 'NVMe PCIe 4.0',
      powerOnHours: 35_000,
      temperatureC: 250,
      hardwareSpecs: {
        logicalSectorSize: 512,
        physicalSectorSize: 512,
        nvmeLogAvailable: true,
        percentageUsed: 120,
        availableSparePercent: 8,
        hostWritesTb: 1440,
        currentTempC: 250
      } as DiskDrive['hardwareSpecs']
    });
    const pred = summarizeDriveLifespanPrediction(saturatedNvme);
    assert.equal(pred.hasTelemetry, true);
    assert.equal(pred.percentageUsed, 120);
    // 250C rejected as invalid sensor reading so thermal fallback uses null / baseline instead of extreme bogus AF
    assert.equal(pred.arrheniusAccelFactor, null);
    assert.ok((pred.riskGradeCode ?? 0) >= 3);

    const depletedThermal = evaluateThermalWearStress({
      mediaType: 2,
      currentTempCelsius: 42,
      peakTempCelsius: 55,
      warningTempTimeMin: 0,
      criticalTempTimeMin: 0,
      powerOnHours: 20_000,
      totalTbWritten: 750,
      ratedTbwLimitTb: 600
    });
    assert.equal(depletedThermal.estimatedTbwRemainingYears, 0);
  });

  it('Scenario 5: projects S.M.A.R.T. OLS degradation timelines for both lowerIsWorse and higherIsWorse attributes', () => {
    const day = 86_400;

    // Case A: SSD Health / Wear Indicator dropping 100 -> 90 -> 80 over 20 days (-0.5/day)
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
    assert.equal(reallocProj.projectedDaysToWarning, 0); // already >= 15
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

  it('Scenario 6: classifies acoustic seek instability, micro-stall bursts, and bad-block I/O failure profiles', () => {
    const cleanNvme = Array.from({ length: 16 }, (_, i) => ({
      lba: i * 2048,
      latencyMs: 0.4 + (i % 2) * 0.05,
      statusCode: 0
    }));
    const cleanReport = analyzeAcousticSeekProfile(cleanNvme, 2);
    assert.equal(cleanReport.acousticGradeCode, 0);
    assert.ok(cleanReport.acousticInstabilityScore < 18);

    const unstableHdd = [
      { lba: 1000, latencyMs: 6.0, statusCode: 1 },
      { lba: 3000, latencyMs: 7.0, statusCode: 1 },
      { lba: 5000, latencyMs: 85.0, statusCode: 2 },
      { lba: 7000, latencyMs: 92.0, statusCode: 3 },
      { lba: 9000, latencyMs: 6.5, statusCode: 1 },
      { lba: 11000, latencyMs: 7.5, statusCode: 1 },
      { lba: 13000, latencyMs: 8.0, statusCode: 1 },
      { lba: 15000, latencyMs: 110.0, statusCode: 3 },
      { lba: 17000, latencyMs: 135.0, statusCode: 3 },
      { lba: 19000, latencyMs: 7.0, statusCode: 1 }
    ];
    const hddReport = analyzeAcousticSeekProfile(unstableHdd, 0);
    assert.ok(hddReport.microStallBurstCount >= 2);
    assert.ok(hddReport.acousticGradeCode >= 2);
    assert.ok(hddReport.acousticInstabilityScore >= 42);

    const allBad = analyzeAcousticSeekProfile(
      [
        { lba: 0, latencyMs: 0, statusCode: 4 },
        { lba: 2048, latencyMs: 0, statusCode: 4 }
      ],
      0
    );
    assert.equal(allBad.acousticGradeCode, 3);
    assert.equal(allBad.acousticInstabilityScore, 95);
  });

  it('Scenario 7: verifies Tauri IPC vs TS parity fallback and Fleet CSV formula-injection sanitization', async () => {
    const prevWin = (globalThis as any).window;
    delete (globalThis as any).window;

    // 1. Offline / web fallback uses deterministic TS parity cleanly
    const weibullRes = await runPredictiveWeibullRul({
      mediaType: 1,
      powerOnHours: 3000,
      temperatureCelsius: 40,
      percentageUsed: 15,
      availableSparePct: 95,
      reallocatedSectors: 0,
      pendingSectors: 0,
      uncorrectableErrors: 0,
      unsafeShutdowns: 5,
      avgDailyPowerOnHours: 8
    });
    assert.equal(weibullRes.engineSource, 'ts-parity');
    assert.ok(weibullRes.estimatedRulDays > 1000);

    const thermalRes = await runThermalWearEvaluation({
      mediaType: 1,
      currentTempCelsius: 40,
      peakTempCelsius: 46,
      warningTempTimeMin: 0,
      criticalTempTimeMin: 0,
      powerOnHours: 3000, // 125 days -> 45 TB => 360 GB/day -> rem 255 TB => ~1.94 years
      totalTbWritten: 45,
      ratedTbwLimitTb: 300
    });
    assert.equal(thermalRes.engineSource, 'ts-parity');
    assert.ok(thermalRes.estimatedTbwRemainingYears > 1.5 && thermalRes.estimatedTbwRemainingYears < 2.5);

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

    const sampleBlocks: SectorBlock[] = [
      { id: 0, lba: 0, endLba: 2047, status: 'good', responseTimeMs: 0.4 },
      { id: 1, lba: 2048, endLba: 4095, status: 'normal', responseTimeMs: 0.6 }
    ];
    const nvmeDrive = makeDrive({ id: 'd0', model: 'Test NVMe', type: 'NVMe', interface: 'NVMe' });
    const acousticRes = await runAcousticSeekAnalysis(sampleBlocks, nvmeDrive);
    assert.ok(acousticRes !== null);
    assert.equal(acousticRes!.engineSource, 'ts-parity');
    assert.equal(acousticRes!.validSampleCount, 2);

    // 2. Inside mocked Tauri runtime, verify native DLL/Rust command invocation takes precedence
    const invoked: string[] = [];
    (globalThis as any).window = {
      __TAURI__: {
        core: {
          invoke: async (cmd: string) => {
            invoked.push(cmd);
            if (cmd === 'compute_predictive_weibull_rul') {
              return { ...weibullRes, engineSource: 'native-cpp-dll' };
            }
            return { ...thermalRes, engineSource: 'native-cpp-dll' };
          }
        }
      }
    };
    try {
      const nativeW = await runPredictiveWeibullRul({
        mediaType: 1,
        powerOnHours: 3000,
        temperatureCelsius: 40,
        percentageUsed: 15,
        availableSparePct: 95,
        reallocatedSectors: 0,
        pendingSectors: 0,
        uncorrectableErrors: 0,
        unsafeShutdowns: 5,
        avgDailyPowerOnHours: 8
      });
      assert.equal(nativeW.engineSource, 'native-cpp-dll');
      assert.deepEqual(invoked, ['compute_predictive_weibull_rul']);
    } finally {
      if (prevWin === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWin;
    }

    // 3. CSV Formula Injection sanitization on Fleet Export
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
