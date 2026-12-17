import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatPredictedLifespanSummary,
  summarizeDriveLifespanPrediction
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

describe('Per-Device Predicted Lifespan (Fleet Overview & Predictive Parity)', () => {
  it('computes realistic per-device Weibull RUL, wear %, and TBW remaining years across NVMe, degrading HDD, and sensor-less USB', () => {
    const healthyNvme = makeDrive({
      id: 'nvme-0',
      model: 'Samsung 990 PRO 2TB',
      type: 'NVMe',
      interface: 'NVMe PCIe 4.0 x4',
      healthScore: 99,
      temperatureC: 39,
      powerOnHours: 1200,
      hardwareSpecs: {
        logicalSectorSize: 512,
        physicalSectorSize: 512,
        nvmeLogAvailable: true,
        percentageUsed: 10,
        availableSparePercent: 100,
        hostWritesTb: 120,
        currentTempC: 39,
        maxTempRecordedC: 48
      } as DiskDrive['hardwareSpecs']
    });

    const failingHdd = makeDrive({
      id: 'hdd-1',
      model: 'WDC WD40EZAZ-00SF3B0',
      type: 'HDD',
      interface: 'SATA 6Gb/s',
      healthScore: 42,
      temperatureC: 54,
      powerOnHours: 24_000,
      smartAttributes: [
        { id: 0x05, name: 'Reallocated Sectors Count', current: 70, worst: 70, threshold: 10, raw: '42', status: 'critical', description: 'Reallocated sectors' },
        { id: 0xc5, name: 'Current Pending Sector Count', current: 85, worst: 85, threshold: 0, raw: '8', status: 'warning', description: 'Pending sectors' },
        { id: 0xc6, name: 'Offline Uncorrectable Sector Count', current: 88, worst: 88, threshold: 0, raw: '3', status: 'warning', description: 'Uncorrectable sectors' }
      ]
    });

    const sensorlessUsb = makeDrive({
      id: 'usb-2',
      model: 'Generic USB Flash Disk',
      type: 'USB',
      isExternal: true,
      interface: 'USB 3.0',
      healthScore: null,
      temperatureC: null,
      powerOnHours: null,
      smartAttributes: []
    });

    const nvmePred = summarizeDriveLifespanPrediction(healthyNvme);
    assert.equal(nvmePred.hasTelemetry, true);
    assert.ok(nvmePred.estimatedRulDays !== null && nvmePred.estimatedRulDays >= 1800);
    assert.equal(nvmePred.percentageUsed, 10);
    assert.ok(nvmePred.tbwRemainingYears !== null && nvmePred.tbwRemainingYears > 0);
    assert.ok(nvmePred.riskGradeCode !== null && nvmePred.riskGradeCode <= 1);
    assert.match(formatPredictedLifespanSummary(nvmePred.estimatedRulDays, 'ko'), /^약 \d+\.\d년/);
    assert.match(formatPredictedLifespanSummary(nvmePred.estimatedRulDays, 'en'), /^~\d+\.\dy/);

    const hddPred = summarizeDriveLifespanPrediction(failingHdd);
    assert.equal(hddPred.hasTelemetry, true);
    assert.ok(hddPred.estimatedRulDays !== null && nvmePred.estimatedRulDays !== null);
    assert.ok(hddPred.estimatedRulDays! < nvmePred.estimatedRulDays!);
    assert.ok((hddPred.riskGradeCode ?? 0) >= 3);
    assert.ok((hddPred.failureProb90dPct ?? 0) > (nvmePred.failureProb90dPct ?? 0));
    assert.match(hddPred.primaryRiskFactor ?? '', /Pending|Reallocated|Uncorrectable/);

    const usbPred = summarizeDriveLifespanPrediction(sensorlessUsb);
    assert.equal(usbPred.hasTelemetry, false);
    assert.equal(usbPred.estimatedRulDays, null);
    assert.equal(usbPred.tbwRemainingYears, null);
    assert.equal(formatPredictedLifespanSummary(usbPred.estimatedRulDays, 'ko'), 'N/A');
  });

  it('includes per-device lifespan metrics in Fleet CSV/JSON exports and FleetOverview / WinPE Lite UI', () => {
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
    assert.match(csv, /,8,/); // WearPctUsed = 8
    assert.match(csv, /"Basic Bridge USB".*,N\/A,N\/A,N\/A,N\/A,"N\/A"/);

    const jsonPayload = buildFleetJsonPayload(drives);
    assert.equal(jsonPayload.totalDrives, 2);
    assert.equal(jsonPayload.drives[0].lifespanPrediction.hasTelemetry, true);
    assert.ok((jsonPayload.drives[0].lifespanPrediction.estimatedRulDays ?? 0) > 1000);
    assert.equal(jsonPayload.drives[1].lifespanPrediction.hasTelemetry, false);
    assert.equal(jsonPayload.drives[1].lifespanPrediction.estimatedRulDays, null);

    const fleetTsx = fs.readFileSync(path.join(rootDir, 'src/components/FleetOverviewDashboard.tsx'), 'utf8');
    assert.match(fleetTsx, /summarizeDriveLifespanPrediction/);
    assert.match(fleetTsx, /toggleSort\('rul'\)/);
    assert.match(fleetTsx, /Est\. Lifespan/);

    const winpeUi = fs.readFileSync(path.join(rootDir, 'src/native/winpe-lite/src/ui.rs'), 'utf8');
    assert.match(winpeUi, /예상 수명:/);
  });
});
