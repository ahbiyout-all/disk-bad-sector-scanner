import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BAD_SECTOR_DEMO_DRIVE_ID,
  BAD_SECTOR_DEMO_FAULT_ZONES,
  BAD_SECTOR_DEMO_FILE_NAME,
  evaluateDemoSectorFault,
  isBadSectorDemoDriveId,
  markDemoSectorRangeRepaired,
  resetDemoRepairedRanges
} from '../src/utils/demoScanScenario';

const root = process.cwd();

describe('UserRecoveryWizardModal Modularization', () => {
  it('extracts window layout hook and focused step/preview/footer subcomponents out of UserRecoveryWizardModal', () => {
    const wizardSrc = fs.readFileSync(
      path.join(root, 'src/components/UserRecoveryWizardModal.tsx'),
      'utf8'
    );
    const lineCount = wizardSrc.split(/\r?\n/).length;

    assert.ok(
      lineCount < 5900,
      `Expected slimmed UserRecoveryWizardModal.tsx under 5900 lines (down from 7714), got ${lineCount}`
    );

    const extractedModules = [
      'src/hooks/useWizardWindowLayout.ts',
      'src/components/recoveryWizard/WizardStepIndicator.tsx',
      'src/components/recoveryWizard/WizardStep1Scenario.tsx',
      'src/components/recoveryWizard/WizardStep2Target.tsx',
      'src/components/recoveryWizard/WizardStep3Config.tsx',
      'src/components/recoveryWizard/WizardStep4PreviewPane.tsx',
      'src/components/recoveryWizard/WizardFooterNav.tsx'
    ];

    for (const relPath of extractedModules) {
      assert.ok(fs.existsSync(path.join(root, relPath)), `Missing extracted module ${relPath}`);
    }

    const workbenchSrc = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep4Workbench.tsx'),
      'utf8'
    );
    assert.match(wizardSrc, /useWizardWindowLayout/);
    assert.match(wizardSrc, /WizardResizeHandles/);
    assert.match(wizardSrc, /WizardStepIndicator/);
    assert.match(wizardSrc, /WizardPreservedResultsBanner/);
    assert.match(wizardSrc, /WizardStep1Scenario/);
    assert.match(wizardSrc, /WizardStep2Target/);
    assert.match(wizardSrc, /WizardStep3Config/);
    assert.match(`${wizardSrc}\n${workbenchSrc}`, /WizardStep4PreviewPane/);
    assert.match(wizardSrc, /WizardFooterNav/);
  });

  it('preserves X: RAM-disk write guards in extracted modules and wizard shell', () => {
    const wizardSrc = fs.readFileSync(
      path.join(root, 'src/components/UserRecoveryWizardModal.tsx'),
      'utf8'
    );
    const exportHookSrc = fs.readFileSync(
      path.join(root, 'src/hooks/useWizardExportAndDocuments.ts'),
      'utf8'
    );
    const step2Src = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep2Target.tsx'),
      'utf8'
    );
    const step3Src = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep3Config.tsx'),
      'utf8'
    );

    assert.match(`${wizardSrc}\n${exportHookSrc}`, /checkRecoveryDestSafetyNative/);
    assert.match(step2Src, /onOpenUnlockModal/);
    assert.match(step3Src, /DELETED_FILE_PRESETS/);
  });
});

describe('One-Click Bad-Sector Demo Scan Scenario', () => {
  it('identifies only the dedicated demo drive ID and never matches real or healthy sample drives', () => {
    assert.equal(isBadSectorDemoDriveId(BAD_SECTOR_DEMO_DRIVE_ID), true);
    assert.equal(isBadSectorDemoDriveId('drive-browser-image-opfs-diagnostic-8mb'), false);
    assert.equal(isBadSectorDemoDriveId('drive-tauri-physical-0'), false);
    assert.equal(isBadSectorDemoDriveId('drive-browser-image-user-backup.img'), false);
    assert.equal(isBadSectorDemoDriveId(null), false);
    assert.equal(isBadSectorDemoDriveId(undefined), false);
    assert.ok(BAD_SECTOR_DEMO_FILE_NAME.endsWith('.img'));
  });

  it('returns deterministic slow, critical, and bad faults strictly inside configured demo zones', () => {
    assert.ok(BAD_SECTOR_DEMO_FAULT_ZONES.length >= 4);

    // Healthy range outside all zones
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 0, 1024), null);
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 4000, 6000), null);

    // Inside slow zone
    const slow = evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 3100, 3200);
    assert.equal(slow?.status, 'slow');
    assert.ok((slow?.simulatedLatencyMs ?? 0) >= 50);

    // Inside critical zone
    const critical = evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 7200, 7300);
    assert.equal(critical?.status, 'critical');
    assert.ok((critical?.simulatedLatencyMs ?? 0) >= 200);

    // Inside bad zone
    const bad = evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10800, 10900);
    assert.equal(bad?.status, 'bad');
    assert.equal(bad?.simulatedLatencyMs, -1);
    assert.match(bad?.errorCode ?? '', /DEMO_SIMULATED_BAD_SECTOR/);

    // Overlapping span picks the highest severity ('bad' beats 'critical' and 'slow')
    const overlap = evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 3000, 11000);
    assert.equal(overlap?.status, 'bad');

    // Never mutates real physical drives or the healthy 8MB OPFS diagnostic image
    assert.equal(evaluateDemoSectorFault('drive-browser-image-opfs-diagnostic-8mb', 10800, 10900), null);
    assert.equal(evaluateDemoSectorFault('drive-tauri-physical-0', 10800, 10900), null);
  });

  it('wires the demo scan scenario across browserImageMount, nativeDriveEngine, useHardwareDrives, simulator CTAs, and App.tsx', () => {
    const mountSrc = fs.readFileSync(path.join(root, 'src/utils/browserImageMount.ts'), 'utf8');
    const engineSrc = [
      fs.readFileSync(path.join(root, 'src/utils/nativeDriveEngine.ts'), 'utf8'),
      fs.readFileSync(path.join(root, 'src/utils/nativeEngine/sectorProbeAndRepair.ts'), 'utf8'),
      fs.readFileSync(path.join(root, 'src/utils/nativeEngine/precisionScanEngine.ts'), 'utf8')
    ].join('\n');
    const hardwareSrc = fs.readFileSync(path.join(root, 'src/hooks/useHardwareDrives.ts'), 'utf8');
    const stripSrc = fs.readFileSync(path.join(root, 'src/components/BrowserSimulatorStrip.tsx'), 'utf8');
    const emptySrc = fs.readFileSync(path.join(root, 'src/components/EmptyDriveOnboardingCard.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');

    assert.match(mountSrc, /createAndMountBadSectorDemoDrive/);
    assert.match(engineSrc, /evaluateDemoSectorFault/);
    assert.match(engineSrc, /isBadSectorDemoDriveId/);
    assert.match(hardwareSrc, /handleMountBadSectorDemoDrive/);
    assert.match(stripSrc, /onRunBadSectorDemo/);
    assert.match(stripSrc, /Demo Bad Sectors/);
    assert.match(emptySrc, /onRunBadSectorDemo/);
    assert.match(appSrc, /handleLaunchBadSectorDemoScan/);
  });

  it('tracks repaired demo LBA ranges so subsequent verify/rescan skips repaired sub-ranges and resets cleanly', () => {
    resetDemoRepairedRanges();
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10800, 10900)?.status, 'bad');

    // Non-demo drives are ignored
    markDemoSectorRangeRepaired('drive-tauri-physical-0', 10752, 11263);
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10800, 10900)?.status, 'bad');

    // Repair a sub-range inside bad zone #1 (10752..11263)
    markDemoSectorRangeRepaired(BAD_SECTOR_DEMO_DRIVE_ID, 10800, 10900);
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10800, 10900), null);
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10901, 10950)?.status, 'bad');
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10752, 11263)?.status, 'bad');

    // Repair the entire cluster
    markDemoSectorRangeRepaired(BAD_SECTOR_DEMO_DRIVE_ID, 10752, 11263);
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10752, 11263), null);

    // Reset restores deterministic demo fault zone
    resetDemoRepairedRanges();
    assert.equal(evaluateDemoSectorFault(BAD_SECTOR_DEMO_DRIVE_ID, 10800, 10900)?.status, 'bad');
  });
});
