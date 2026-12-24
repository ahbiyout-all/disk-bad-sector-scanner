import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DiskDrive } from '../src/types';
import { evaluateDriveActionVerdict } from '../src/utils/driveVerdict';
import type { DriveLifespanPrediction } from '../src/utils/predictiveAnalyticsBridge';

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drive-test-0',
    name: 'Samsung SSD 990 PRO 1TB',
    model: 'Samsung SSD 990 PRO 1TB',
    serialNumber: 'S7TEST0001',
    firmware: '4B2QJXD7',
    type: 'NVMe',
    capacityGb: 1000,
    totalSectors: 1953525168,
    interface: 'NVMe PCIe 4.0',
    mountPoint: 'C:',
    healthScore: 98,
    temperatureC: 37,
    powerOnHours: 1400,
    smartAttributes: [],
    hardwareSpecs: {
      vendorName: 'Samsung',
      modelNumber: 'Samsung SSD 990 PRO 1TB',
      serialNumber: 'S7TEST0001',
      firmwareRevision: '4B2QJXD7',
      busType: 'NVMe',
      busInterfaceSpeed: 'PCIe 4.0 x4',
      formFactor: 'M.2 2280',
      totalCapacityBytes: 1000204886016,
      totalCapacityGb: 1000,
      totalLbaSectors: 1953525168,
      logicalSectorSize: 512,
      physicalSectorSize: 4096,
      isAdvancedFormat: true,
      partitionStyle: 'GPT (GUID Partition Table)',
      alignmentStatus: 'Aligned (4K sector boundary)',
      mediaType: 'SSD (Non-Volatile NAND Flash)',
      rotationalSpeedRpm: null,
      trimSupported: true,
      trimActive: true,
      smartSupported: true,
      smartActive: true,
      ncqSupported: null,
      queueDepth: 64,
      volatileWriteCache: true,
      writeCacheFlushSupported: true,
      readLookAheadSupported: null,
      apmAamSupported: false,
      hostReadsTb: 14,
      hostWritesTb: 18,
      percentageUsed: 4,
      availableSparePercent: 100,
      powerOnHours: 1400,
      powerCycles: 42,
      unsafeShutdowns: 0,
      mediaErrors: 0,
      currentTempC: 37,
      maxTempRecordedC: 54,
      warningTempThresholdC: 82,
      measuredKernelLatencyUs: 120,
      measuredSequentialReadMbSec: 7100,
      measuredSequentialWriteMbSec: 6500,
      measuredRandom4kReadIops: 950000,
      probeTimestamp: 1700000000000,
      probeMethod: 'Native Direct Win32 IOCTL'
    },
    ...overrides
  };
}

const baseIdleTelemetry = {
  status: 'idle' as const,
  badCount: 0,
  criticalCount: 0,
  slowCount: 0,
  scannedPercentage: 0,
  crcMismatchCount: 0
};

test('Drive Action Verdict: returns standby guidance when no drive is selected', () => {
  const koVerdict = evaluateDriveActionVerdict({
    drive: null,
    telemetry: baseIdleTelemetry,
    calculatedHealth: null,
    temperatureC: null,
    locale: 'ko'
  });
  assert.equal(koVerdict.severity, 'ready');
  assert.equal(koVerdict.lifespanLabel, 'N/A');
  assert.equal(koVerdict.primaryAction, null);
  assert.ok(koVerdict.nextSteps.length >= 2);

  const enVerdict = evaluateDriveActionVerdict({
    drive: undefined,
    telemetry: baseIdleTelemetry,
    calculatedHealth: null,
    temperatureC: null,
    locale: 'en'
  });
  assert.equal(enVerdict.statusTag, 'STANDBY');
});

test('Drive Action Verdict: recommends 1-minute quick scan with predicted lifespan on clean ready drive', () => {
  const drive = makeDrive();
  const verdict = evaluateDriveActionVerdict({
    drive,
    telemetry: baseIdleTelemetry,
    calculatedHealth: 98,
    temperatureC: 37,
    locale: 'ko'
  });

  assert.equal(verdict.severity, 'ready');
  assert.equal(verdict.primaryAction?.id, 'start_quick_scan');
  assert.equal(verdict.secondaryAction?.id, 'open_recovery_wizard');
  assert.notEqual(verdict.lifespanLabel, 'N/A');
});

test('Drive Action Verdict: escalates to urgent backup and recovery wizard when bad sectors or CRC mismatches occur', () => {
  const drive = makeDrive({ healthScore: 76 });
  const verdict = evaluateDriveActionVerdict({
    drive,
    telemetry: {
      status: 'completed',
      badCount: 3,
      criticalCount: 2,
      slowCount: 5,
      scannedPercentage: 100,
      crcMismatchCount: 1
    },
    calculatedHealth: 40,
    temperatureC: 42,
    locale: 'en'
  });

  assert.equal(verdict.severity, 'critical');
  assert.equal(verdict.statusTag, 'ACTION REQUIRED');
  assert.equal(verdict.primaryAction?.id, 'open_recovery_wizard');
  assert.equal(verdict.secondaryAction?.id, 'open_remap');
  assert.ok(verdict.reasons.some(r => r.includes('3 unreadable bad sector')));
  assert.ok(verdict.reasons.some(r => r.includes('inconsistent data')));
  assert.equal(verdict.nextSteps.length, 3);
});

test('Drive Action Verdict: flags thermal, short Weibull RUL, and high flash wear as backup warnings', () => {
  const drive = makeDrive({ temperatureC: 63, healthScore: 84 });
  const shortRul: DriveLifespanPrediction = {
    hasTelemetry: true,
    estimatedRulDays: 120,
    failureProb30dPct: 8.5,
    failureProb90dPct: 24.0,
    reliabilityIndexPct: 68.0,
    riskGradeCode: 3,
    primaryRiskFactor: 'Flash wear + elevated temperature',
    percentageUsed: 91,
    tbwRemainingYears: 0.4,
    arrheniusAccelFactor: 2.8
  };

  const verdict = evaluateDriveActionVerdict({
    drive,
    telemetry: baseIdleTelemetry,
    calculatedHealth: 84,
    temperatureC: 63,
    lifespanSummary: shortRul,
    locale: 'ko'
  });

  assert.equal(verdict.severity, 'warning');
  assert.ok(verdict.reasons.some(r => r.includes('60°C')));
  assert.ok(verdict.reasons.some(r => r.includes('91%')));
  assert.equal(verdict.primaryAction?.id, 'start_full_scan');
});

test('Drive Action Verdict: confirms healthy completion with report and deleted file recovery shortcuts', () => {
  const drive = makeDrive();
  const verdict = evaluateDriveActionVerdict({
    drive,
    telemetry: {
      status: 'completed',
      badCount: 0,
      criticalCount: 0,
      slowCount: 0,
      scannedPercentage: 100,
      crcMismatchCount: 0
    },
    calculatedHealth: 98,
    temperatureC: 38,
    locale: 'ko'
  });

  assert.equal(verdict.severity, 'healthy');
  assert.equal(verdict.primaryAction?.id, 'open_report');
  assert.equal(verdict.secondaryAction?.id, 'open_recovery_wizard');
});

test('Drive Action Verdict: adapts cleanly during live scan and mid-scan bad sector discovery', () => {
  const drive = makeDrive();
  const runningClean = evaluateDriveActionVerdict({
    drive,
    telemetry: {
      status: 'scanning',
      badCount: 0,
      criticalCount: 0,
      slowCount: 0,
      scannedPercentage: 42.3,
      crcMismatchCount: 0
    },
    calculatedHealth: 98,
    temperatureC: 41,
    locale: 'en'
  });
  assert.equal(runningClean.severity, 'scanning');
  assert.equal(runningClean.primaryAction?.id, 'pause_scan');

  const pausedWithBad = evaluateDriveActionVerdict({
    drive,
    telemetry: {
      status: 'paused',
      badCount: 2,
      criticalCount: 0,
      slowCount: 1,
      scannedPercentage: 65.0,
      crcMismatchCount: 0
    },
    calculatedHealth: 74,
    temperatureC: 43,
    locale: 'ko'
  });
  assert.equal(pausedWithBad.severity, 'critical');
  assert.equal(pausedWithBad.primaryAction?.id, 'resume_scan');
  assert.equal(pausedWithBad.secondaryAction?.id, 'open_recovery_wizard');
});

test('Performance & Decluttering Architecture: memoization and progressive disclosure guards stay wired', () => {
  const root = process.cwd();
  const telemetryPanelSrc = fs.readFileSync(path.join(root, 'src/components/TelemetryPanel.tsx'), 'utf8');
  const workspaceSrc = fs.readFileSync(path.join(root, 'src/components/SurfaceScanWorkspace.tsx'), 'utf8');
  const verdictCardSrc = fs.readFileSync(path.join(root, 'src/components/DriveActionVerdictCard.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const safetyEffectsSrc = fs.readFileSync(path.join(root, 'src/hooks/useHardwareSafetyEffects.ts'), 'utf8');

  assert.match(telemetryPanelSrc, /React\.memo/);
  assert.match(telemetryPanelSrc, /showTechMetrics/);
  assert.match(workspaceSrc, /DriveActionVerdictCard/);
  assert.match(workspaceSrc, /React\.memo/);
  assert.match(verdictCardSrc, /React\.memo/);
  const ctrlSrc = fs.readFileSync(path.join(root, 'src/hooks/useDiskScannerController.ts'), 'utf8');
  assert.match(appSrc, /SurfaceScanWorkspace/);
  assert.match(appSrc, /WinpeOperationalStrip/);
  assert.match(appSrc, /EmptyDriveOnboardingCard/);
  assert.match(ctrlSrc, /useHardwareSafetyEffects/);
  assert.match(safetyEffectsSrc, /lastTraySyncRef/);
});
