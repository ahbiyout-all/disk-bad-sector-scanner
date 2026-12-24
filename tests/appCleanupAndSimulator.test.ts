import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

describe('App Refactor, Guided Goals & Clean Browser Simulator', () => {
  it('reduces App.tsx bloat substantially by composing dedicated hardware, WinPE, scan, and watchdog hooks via useDiskScannerController', () => {
    const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
    const ctrlSrc = fs.readFileSync(path.join(root, 'src/hooks/useDiskScannerController.ts'), 'utf8');
    const lineCount = appSrc.split(/\r?\n/).length;

    assert.ok(lineCount < 650, `Expected slimmed App.tsx under 650 lines, got ${lineCount}`);
    assert.match(appSrc, /useDiskScannerController/);
    assert.match(ctrlSrc, /useHardwareDrives/);
    assert.match(ctrlSrc, /useWinpeSession/);
    assert.match(ctrlSrc, /useSurfaceScanEngine/);
    assert.match(ctrlSrc, /useWatchdogAndHistory/);

    for (const hookFile of [
      'src/hooks/useDiskScannerController.ts',
      'src/hooks/useHardwareDrives.ts',
      'src/hooks/useWinpeSession.ts',
      'src/hooks/useSurfaceScanEngine.ts',
      'src/hooks/useWatchdogAndHistory.ts'
    ]) {
      assert.ok(fs.existsSync(path.join(root, hookFile)), `Missing extracted hook ${hookFile}`);
    }
  });

  it('wires GuidedGoalCards upfront and tucks advanced technician tabs behind an explicit toggle in SurfaceScanWorkspace', () => {
    const workspaceSrc = fs.readFileSync(path.join(root, 'src/components/SurfaceScanWorkspace.tsx'), 'utf8');
    const goalsSrc = fs.readFileSync(path.join(root, 'src/components/GuidedGoalCards.tsx'), 'utf8');
    const sidebarSrc = fs.readFileSync(path.join(root, 'src/components/Sidebar.tsx'), 'utf8');

    assert.match(workspaceSrc, /GuidedGoalCards/);
    assert.match(workspaceSrc, /advancedDrawerOpen/);
    assert.match(workspaceSrc, /showAdvancedTabs/);
    assert.match(goalsSrc, /quick_health/);
    assert.match(goalsSrc, /full_scan/);
    assert.match(goalsSrc, /recover_files/);
    assert.match(goalsSrc, /archive_partition/);
    assert.match(sidebarSrc, /advancedExpanded/);
    assert.match(sidebarSrc, /showAdvanced/);
  });

  it('provides a clean BrowserSimulatorStrip and local image-file mount CTA in web preview mode', () => {
    const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
    const simStripSrc = fs.readFileSync(path.join(root, 'src/components/BrowserSimulatorStrip.tsx'), 'utf8');
    const emptyCardSrc = fs.readFileSync(path.join(root, 'src/components/EmptyDriveOnboardingCard.tsx'), 'utf8');

    assert.match(appSrc, /BrowserSimulatorStrip/);
    assert.match(appSrc, /isBrowserSimulatorMode/);
    assert.match(simStripSrc, /onTriggerLocalImagePicker/);
    assert.match(simStripSrc, /Open Disk Image/);
    assert.match(emptyCardSrc, /onTriggerLocalImagePicker/);
    assert.doesNotMatch(emptyCardSrc, /로컬 Win32 브릿지/);
  });
});
