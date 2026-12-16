import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildWinpeDismlScript,
  buildWinpeLauncherCmd,
  stageAllWinpePackages,
  stageWinpeLiteDllPackage,
  stageWinpeLiteSinglePackage,
  stageWinpePackage
} from '../scripts/package-winpe.mjs';
import {
  isSystemOrBootDrive,
  pickSafeWinpeOutputVolume,
  probeTauriRuntimeEnvironment,
  summarizeWinpeEnvironment
} from '../src/utils/nativeDriveEngine';
import {
  evaluateWinpePathSafety,
  suggestSafeRecoveryOutputDir
} from '../src/utils/recoveryOverwriteGuard';
import { validateCloneOutputPath } from '../src/utils/lbaImageCloner';
import { isFakeCapacityTier2ProtectedOsDrive } from '../src/utils/usbScanMatrix';
import { DiskDrive } from '../src/types';

const rootDir = path.resolve(import.meta.dirname, '..');

function makePhysicalDrive(index: number, mountLetters: string[]): DiskDrive {
  return {
    id: `drive-tauri-physical-${index}`,
    name: `Drive ${index}`,
    model: `Test NVMe ${index}`,
    serialNumber: `SN${index}`,
    firmware: '1.0',
    type: 'NVMe',
    capacityGb: 512,
    totalSectors: 1_000_000_000,
    interface: 'NVMe PCIe 4.0',
    healthScore: 99,
    temperatureC: 35,
    powerOnHours: 100,
    mountPoint: mountLetters[0],
    smartAttributes: [],
    hardwareSpecs: {
      logicalSectorSize: 512,
      physicalSectorSize: 4096,
      partitions: mountLetters.map((letter, idx) => ({
        letterOrMount: letter,
        label: `Volume ${idx + 1}`,
        fileSystem: 'NTFS',
        totalGb: 256,
        usedGb: 136,
        freeGb: 120,
        usedPercentage: 53
      }))
    } as DiskDrive['hardwareSpecs']
  };
}

describe('WinPE Standalone & Ultra-Lightweight Lite Edition Configuration & Guards', () => {
  it('syncs tauri.winpe.conf.json & winpe-lite Cargo.toml versions and enforces size/WebView2 profiles', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const winpeConf = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'src-tauri', 'tauri.winpe.conf.json'), 'utf8')
    );
    const liteCargo = fs.readFileSync(
      path.join(rootDir, 'src', 'native', 'winpe-lite', 'Cargo.toml'),
      'utf8'
    );

    assert.equal(winpeConf.version, pkg.version);
    assert.equal(winpeConf.bundle.windows.webviewInstallMode.type, 'fixedRuntime');
    assert.match(winpeConf.app.windows[0].additionalBrowserArgs, /--no-sandbox/);
    assert.match(winpeConf.app.windows[0].additionalBrowserArgs, /--disable-gpu-sandbox/);

    assert.ok(liteCargo.includes(`version = "${pkg.version}"`));
    assert.match(liteCargo, /name = "DiskBadSectorScanner_WinPE_Lite"/);
    assert.match(liteCargo, /opt-level = "z"/);
    assert.match(liteCargo, /lto = "fat"/);
    assert.match(liteCargo, /panic = "abort"/);
    assert.match(liteCargo, /strip = true/);
  });

  it('supports zero-dependency static CRT linkage flags in build-dll.bat --winpe and safe CMD syntax in build-winpe*.bat', () => {
    const buildDll = fs.readFileSync(path.join(rootDir, 'build-dll.bat'), 'utf8');
    assert.match(buildDll, /--winpe/);
    assert.match(buildDll, /SET MSVC_CRT=\/MT/);
    assert.match(buildDll, /-static -static-libgcc -static-libstdc\+\+/);

    const buildWinpe = fs.readFileSync(path.join(rootDir, 'build-winpe.bat'), 'utf8');
    assert.match(buildWinpe, /\^& Building Vite UI/);
    assert.match(buildWinpe, /package-winpe\.mjs --prepare-webview2/);
    assert.doesNotMatch(buildWinpe, /\$\{env:ProgramFiles\(x86\)\}/);
    assert.doesNotMatch(buildWinpe, /!\(Test-Path/);

    const buildWinpeLite = fs.readFileSync(path.join(rootDir, 'build-winpe-lite.bat'), 'utf8');
    assert.match(buildWinpeLite, /cargo build --release --manifest-path src\/native\/winpe-lite\/Cargo\.toml/);
    assert.match(buildWinpeLite, /call build-dll\.bat --winpe --no-pause/);
    assert.match(buildWinpeLite, /package-winpe\.mjs --edition=%EDITION_MODE%/);
    assert.doesNotMatch(buildWinpeLite, /^echo .*[^^>&]&/m);
  });

  it('generates WinPE launcher cmd (--lite/--full/--cli), DISM boot.wim injector (-Edition), and Mode 1/2/3 packages', () => {
    const cmd = buildWinpeLauncherCmd(
      'DiskBadSectorScanner_WinPE.exe',
      'DiskBadSectorScanner_WinPE_Lite.exe'
    );
    assert.match(cmd, /WEBVIEW2_BROWSER_EXECUTABLE_FOLDER/);
    assert.match(cmd, /WEBVIEW2_USER_DATA_FOLDER/);
    assert.match(cmd, /--no-sandbox/);
    assert.match(cmd, /--lite/);
    assert.match(cmd, /--full/);
    assert.match(cmd, /--cli/);
    assert.match(cmd, /--check/);
    assert.match(cmd, /start \/wait "" "%APP_DIR%\\DiskBadSectorScanner_WinPE\.exe"/);
    assert.match(cmd, /FULL_EXIT/);
    assert.match(cmd, /DiskBadSectorScanner_WinPE_Lite\.exe/);
    assert.match(cmd, /--batch %\*|--batch --action quick-verify/);

    const ps1 = buildWinpeDismlScript('DiskBadSectorScanner-WinPE-v4.7.1');
    assert.match(ps1, /dism \/Mount-Image/);
    assert.match(ps1, /ValidateSet\("Full","LiteSingle","LiteDll","Both"\)/);
    assert.match(ps1, /\$ScratchSpaceMB/);
    assert.match(ps1, /\/Set-ScratchSpace:\$ScratchSpaceMB/);
    assert.match(ps1, /startnet\.cmd/);
    assert.match(ps1, /LASTEXITCODE -ge 8/);

    try {
      const mode1 = stageWinpeLiteSinglePackage({ dryRun: true });
      assert.ok(fs.existsSync(path.join(mode1.outRoot, 'Inject_WinPE_BootWim.ps1')));
      assert.ok(fs.existsSync(path.join(mode1.outRoot, 'WINPE_LITE_README.txt')));

      const mode2 = stageWinpeLiteDllPackage({ dryRun: true });
      assert.ok(fs.existsSync(path.join(mode2.outRoot, 'Start_DiskSentinel_WinPE.cmd')));
      assert.ok(fs.existsSync(path.join(mode2.outRoot, 'Inject_WinPE_BootWim.ps1')));
      assert.ok(fs.existsSync(path.join(mode2.outRoot, 'WINPE_LITE_README.txt')));

      const mode3 = stageWinpePackage({ dryRun: true });
      assert.ok(fs.existsSync(path.join(mode3.outRoot, 'Start_DiskSentinel_WinPE.cmd')));
      assert.ok(fs.existsSync(path.join(mode3.outRoot, 'Inject_WinPE_BootWim.ps1')));
      assert.ok(fs.existsSync(path.join(mode3.outRoot, 'WINPE_README.txt')));
      assert.ok(fs.existsSync(path.join(mode3.outRoot, 'WebView2Data')));

      const all = stageAllWinpePackages({ dryRun: true, edition: 'all' });
      assert.ok(all.liteSingle?.outRoot);
      assert.ok(all.liteDll?.outRoot);
      assert.ok(all.full?.outRoot);
    } finally {
      // Clean up test staging folder so workspace stays spotless
      fs.rmSync(path.join(rootDir, 'dist-packages'), { recursive: true, force: true });
    }
  });

  it('protects only the WinPE system drive (X:) while unlocking offline PhysicalDrive0 / C: in WinPE mode', async () => {
    const prevWin = (globalThis as any).window;
    const prevRuntimeEnv = (globalThis as any).__DS_RUNTIME_ENV__;
    (globalThis as any).window = {
      __TAURI__: {
        core: {
          invoke: async (cmd: string) => {
            if (cmd === 'get_runtime_environment') {
              return {
                isWinPE: true,
                edition: 'winpe-standalone',
                systemDrive: 'X:',
                exeDir: 'X:\\Program Files\\DiskBadSectorScanner_WinPE',
                webviewFixedRuntimePath: 'X:\\Program Files\\DiskBadSectorScanner_WinPE\\WebView2Runtime',
                webviewUserDataFolder: 'X:\\Temp\\WebView2Data',
                hasExplorerShell: false
              };
            }
            return null;
          }
        }
      }
    };

    try {
      const env = await probeTauriRuntimeEnvironment(true);
      assert.ok(env?.isWinPE);
      assert.equal(env?.systemDrive, 'X:');

      const offlineOsDrive = makePhysicalDrive(0, ['C:']);
      const unmountedRawDrive = makePhysicalDrive(0, []);
      const winpeUsbDrive = makePhysicalDrive(2, ['X:']);

      assert.equal(isSystemOrBootDrive(offlineOsDrive), false);
      assert.equal(isSystemOrBootDrive(unmountedRawDrive), false);
      assert.equal(isSystemOrBootDrive(winpeUsbDrive), true);

      // Verify Tier-2 Fake Capacity Guard also respects global WinPE runtime state
      assert.equal(isFakeCapacityTier2ProtectedOsDrive(offlineOsDrive).protected, false);
      assert.equal(isFakeCapacityTier2ProtectedOsDrive(unmountedRawDrive).protected, false);
      assert.equal(isFakeCapacityTier2ProtectedOsDrive(winpeUsbDrive).protected, true);
    } finally {
      if (prevWin === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWin;
      }
      if (prevRuntimeEnv === undefined) {
        delete (globalThis as any).__DS_RUNTIME_ENV__;
      } else {
        (globalThis as any).__DS_RUNTIME_ENV__ = prevRuntimeEnv;
      }
    }
  });

  it('parses rich WinPE telemetry, picks safe non-source recovery volumes, and wires WinPE Lite/Full operational features', async () => {
    const prevWin = (globalThis as any).window;
    const prevRuntimeEnv = (globalThis as any).__DS_RUNTIME_ENV__;
    (globalThis as any).window = {
      __TAURI__: {
        core: {
          invoke: async (cmd: string) => {
            if (cmd === 'get_runtime_environment') {
              return {
                isWinPE: true,
                edition: 'winpe-standalone',
                systemDrive: 'X:',
                exeDir: 'X:\\Program Files\\DiskBadSectorScanner_WinPE',
                webviewFixedRuntimePath: 'X:\\Program Files\\DiskBadSectorScanner_WinPE\\WebView2Runtime',
                webviewUserDataFolder: 'E:\\WebView2Data',
                hasExplorerShell: false,
                firmwareMode: 'UEFI',
                totalRamBytes: 8 * 1024 * 1024 * 1024,
                availRamBytes: 6 * 1024 * 1024 * 1024,
                memoryLoadPct: 25,
                xDriveTotalBytes: 512 * 1024 * 1024,
                xDriveFreeBytes: 42 * 1024 * 1024,
                recommendedOutputRoot: 'E:\\DiskSentinel_Recovery',
                offlineWindowsLetters: ['C:'],
                volumes: [
                  {
                    letter: 'X:',
                    label: 'Boot',
                    filesystem: 'NTFS',
                    driveType: 3,
                    driveIndex: null,
                    freeBytes: 42 * 1024 * 1024,
                    totalBytes: 512 * 1024 * 1024,
                    isWinpeBoot: true,
                    isOfflineWindows: false,
                    isWritableCandidate: false
                  },
                  {
                    letter: 'C:',
                    label: 'OS',
                    filesystem: 'NTFS',
                    driveType: 3,
                    driveIndex: 0,
                    freeBytes: 200 * 1024 * 1024 * 1024,
                    totalBytes: 500 * 1024 * 1024 * 1024,
                    isWinpeBoot: false,
                    isOfflineWindows: true,
                    isWritableCandidate: true
                  },
                  {
                    letter: 'E:',
                    label: 'RESCUE_USB',
                    filesystem: 'exFAT',
                    driveType: 2,
                    driveIndex: 1,
                    freeBytes: 32 * 1024 * 1024 * 1024,
                    totalBytes: 64 * 1024 * 1024 * 1024,
                    isWinpeBoot: false,
                    isOfflineWindows: false,
                    isWritableCandidate: true
                  }
                ]
              };
            }
            return null;
          }
        }
      }
    };

    try {
      const env = await probeTauriRuntimeEnvironment(true);
      assert.ok(env?.isWinPE);
      assert.equal(env?.firmwareMode, 'UEFI');
      assert.deepEqual(env?.offlineWindowsLetters, ['C:']);
      assert.equal(env?.volumes?.length, 3);

      // Prefers removable USB E: over offline Windows C:
      const pickedForDisk0 = pickSafeWinpeOutputVolume(env, 0);
      assert.equal(pickedForDisk0?.letter, 'E:');

      // If inspecting PhysicalDrive1 (USB E:), safely excludes E: and selects C: instead of self-overwrite
      const pickedForDisk1 = pickSafeWinpeOutputVolume(env, 1);
      assert.equal(pickedForDisk1?.letter, 'C:');

      const summary = summarizeWinpeEnvironment(env, 0);
      assert.equal(summary.lowScratchSpace, true);
      assert.equal(summary.recommendedOutputRoot, 'E:\\DiskSentinel_Recovery');
      assert.equal(summary.ramTotalMb, 8192);
    } finally {
      if (prevWin === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWin;
      }
      if (prevRuntimeEnv === undefined) {
        delete (globalThis as any).__DS_RUNTIME_ENV__;
      } else {
        (globalThis as any).__DS_RUNTIME_ENV__ = prevRuntimeEnv;
      }
    }

    const recoveryCore = fs.readFileSync(
      path.join(rootDir, 'src', 'native', 'rust', 'src', 'recovery_core.rs'),
      'utf8'
    );
    assert.match(recoveryCore, /pub fn collect_winpe_system_telemetry/);
    assert.match(recoveryCore, /pub fn check_winpe_ramdisk_write_risk/);
    assert.match(recoveryCore, /pub fn launch_winpe_system_tool/);
    assert.match(recoveryCore, /pub fn execute_winpe_power_action/);
    assert.match(recoveryCore, /pub fn build_bad_lba_csv/);

    const winpeUi = fs.readFileSync(
      path.join(rootDir, 'src', 'native', 'winpe-lite', 'src', 'ui.rs'),
      'utf8'
    );
    assert.match(winpeUi, /image_sector_size/);
    assert.match(winpeUi, /첫 불량 이동/);
    assert.match(winpeUi, /CSV 내보내기/);
    assert.match(winpeUi, /WinPE 도구/);

    const winpeMain = fs.readFileSync(
      path.join(rootDir, 'src', 'native', 'winpe-lite', 'src', 'main.rs'),
      'utf8'
    );
    assert.match(winpeMain, /"--out"/);

    const tauriMain = fs.readFileSync(
      path.join(rootDir, 'src-tauri', 'src', 'main.rs'),
      'utf8'
    );
    assert.match(tauriMain, /fn launch_winpe_utility/);
    assert.match(tauriMain, /fn execute_winpe_power/);
    assert.match(tauriMain, /check_winpe_ramdisk_write_risk/);

    const appTsx = fs.readFileSync(path.join(rootDir, 'src', 'App.tsx'), 'utf8');
    assert.match(appTsx, /WinPE Operational Strip/);
    assert.match(appTsx, /invokeTauriLaunchWinpeUtility/);
    assert.match(appTsx, /invokeTauriExecuteWinpePower/);
  });

  it('enforces WinPE X: RAM-disk guards across overwrite, cloner, DeepRecover IPC, recovery modals, and WinPE Lite hotplug/F5', () => {
    const winpeEnv = {
      isWinPE: true,
      systemDrive: 'X:',
      xDriveFreeBytes: 40 * 1024 * 1024, // 40 MB (< 64 MB threshold)
      xDriveTotalBytes: 512 * 1024 * 1024,
      recommendedOutputRoot: 'E:\\DiskSentinel_Recovery',
      volumes: [
        {
          letter: 'X:',
          driveType: 3,
          driveIndex: null,
          freeBytes: 40 * 1024 * 1024,
          isWinpeBoot: true,
          isOfflineWindows: false,
          isWritableCandidate: false
        },
        {
          letter: 'C:',
          driveType: 3,
          driveIndex: 0,
          freeBytes: 120 * 1024 * 1024 * 1024,
          isWinpeBoot: false,
          isOfflineWindows: true,
          isWritableCandidate: true
        },
        {
          letter: 'E:',
          driveType: 2,
          driveIndex: 1,
          freeBytes: 32 * 1024 * 1024 * 1024,
          isWinpeBoot: false,
          isOfflineWindows: false,
          isWritableCandidate: true
        }
      ]
    };

    const offlineDisk0 = makePhysicalDrive(0, ['C:']);
    const usbDisk1 = makePhysicalDrive(1, ['E:']);

    // Suggests non-OS rescue USB E: when inspecting Disk 0 in WinPE (never X:)
    assert.equal(
      suggestSafeRecoveryOutputDir([offlineDisk0], [offlineDisk0, usbDisk1], winpeEnv),
      'E:\\DiskSentinel_Recovery'
    );
    // Excludes E: if Disk 1 itself is protected, and never falls back to X:
    assert.equal(
      suggestSafeRecoveryOutputDir([usbDisk1], [offlineDisk0, usbDisk1], winpeEnv),
      'C:\\DiskSentinel_Recovery'
    );
    assert.notEqual(
      suggestSafeRecoveryOutputDir([offlineDisk0, usbDisk1], [offlineDisk0, usbDisk1], {
        ...winpeEnv,
        recommendedOutputRoot: null,
        volumes: []
      }).slice(0, 2).toUpperCase(),
      'X:'
    );

    // evaluateWinpePathSafety blocks low-scratch X: writes and warns on roomy X: writes
    const lowX = evaluateWinpePathSafety('X:\\Recovered\\file.jpg', {
      runtimeEnv: winpeEnv
    });
    assert.equal(lowX.isRamDisk, true);
    assert.equal(lowX.blocked, true);
    assert.equal(lowX.recommendedOutputRoot, 'E:\\DiskSentinel_Recovery');

    const roomyX = evaluateWinpePathSafety('X:\\Recovered\\small.txt', {
      estimatedBytes: 1024,
      runtimeEnv: { ...winpeEnv, xDriveFreeBytes: 256 * 1024 * 1024 }
    });
    assert.equal(roomyX.isRamDisk, true);
    assert.equal(roomyX.blocked, false);
    assert.match(roomyX.reason ?? '', /주의|Warning/);

    // validateCloneOutputPath always blocks raw .img cloning onto X: even with roomy RAM scratch
    const cloneOnX = validateCloneOutputPath(offlineDisk0, 'X:\\disk0_rescue.img', [], [], {
      estimatedBytes: 4096,
      runtimeEnv: { ...winpeEnv, xDriveFreeBytes: 256 * 1024 * 1024 }
    });
    assert.equal(cloneOnX.valid, false);
    assert.match(cloneOnX.reason ?? '', /X:|RAM/);

    const cloneOnUsb = validateCloneOutputPath(offlineDisk0, 'E:\\DiskSentinel_Recovery\\disk0.img', [], [], {
      estimatedBytes: 4096,
      runtimeEnv: winpeEnv
    });
    assert.equal(cloneOnUsb.valid, true);

    // Verify backend DeepRecover guard, modal ramDiskWarning consumption, and WinPE Lite F5/notepad wiring
    const tauriMain = fs.readFileSync(path.join(rootDir, 'src-tauri', 'src', 'main.rs'), 'utf8');
    const deepExtractIdx = tauriMain.indexOf('async fn deep_recover_extract_artifact_to_path');
    assert.ok(deepExtractIdx > 0);
    const deepExtractSlice = tauriMain.slice(deepExtractIdx, deepExtractIdx + 1800);
    assert.match(deepExtractSlice, /evaluate_same_drive_overwrite_safety/);
    assert.match(deepExtractSlice, /check_winpe_ramdisk_write_risk/);

    for (const comp of [
      'src/components/RecoveryWorkbench.tsx',
      'src/components/UserRecoveryWizardModal.tsx',
      'src/components/BitCarvingRecoveryModal.tsx',
      'src/components/SectorHexPartitionModal.tsx'
    ]) {
      const src = fs.readFileSync(path.join(rootDir, comp), 'utf8');
      assert.match(src, /ramDiskWarning/, `${comp} should consume ramDiskWarning`);
    }

    const win32Host = fs.readFileSync(path.join(rootDir, 'src/native/winpe-lite/src/win32_host.rs'), 'utf8');
    assert.match(win32Host, /Key::F5/);

    const winpeUi = fs.readFileSync(path.join(rootDir, 'src/native/winpe-lite/src/ui.rs'), 'utf8');
    assert.match(winpeUi, /fn trigger_drive_refresh/);
    assert.match(winpeUi, /key_pressed\(egui::Key::F5\)/);
    assert.match(winpeUi, /launch_winpe_system_tool\("notepad"\)/);
  });
});
