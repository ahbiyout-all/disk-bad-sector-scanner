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
  invokeTauriLaunchWinpeLiteUi,
  invokeTauriLoadWinpeInfDriver,
  invokeTauriSaveWinpeSessionLogs,
  invokeTauriSetWinpeDiskAttributes,
  isSystemOrBootDrive,
  pickSafeWinpeOutputVolume,
  probeTauriRuntimeEnvironment,
  summarizeWinpeEnvironment
} from '../src/utils/nativeDriveEngine';
import {
  FAT32_MAX_SINGLE_FILE_BYTES,
  evaluateWinpePathSafety,
  suggestSafeRecoveryOutputDir
} from '../src/utils/recoveryOverwriteGuard';
import { checkRecoveryDestSafetyNative } from '../src/utils/deepRecoverDllBridge';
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
    assert.match(cmd, /--use-angle=swiftshader/);
    assert.match(cmd, /start \/wait "" "%APP_DIR%\\DiskBadSectorScanner_WinPE\.exe"/);
    assert.match(cmd, /FULL_EXIT/);
    assert.match(cmd, /DiskBadSectorScanner_WinPE_Lite\.exe/);
    assert.match(cmd, /--batch %\*|--batch --action quick-verify/);

    const fullCmd = buildWinpeLauncherCmd(
      'DiskBadSectorScanner_WinPE.exe',
      'DiskBadSectorScanner_WinPE_Lite.exe',
      { defaultMode: 'full-first' }
    );
    assert.match(fullCmd, /EDITION_MODE=FULL_ALL_IN_ONE/);
    assert.match(fullCmd, /goto RUN_FULL/);

    const ps1 = buildWinpeDismlScript('DiskBadSectorScanner-WinPE-v4.7.2');
    assert.match(ps1, /dism \/Mount-Image/);
    assert.match(ps1, /ValidateSet\("Full","LiteSingle","LiteDll","Both","FullAllInOne"\)/);
    assert.match(ps1, /\$ScratchSpaceMB/);
    assert.match(ps1, /\/Set-ScratchSpace:\$ScratchSpaceMB/);
    assert.match(ps1, /mfplat\.dll/);
    assert.match(ps1, /startnet\.cmd/);
    assert.match(ps1, /LASTEXITCODE -ge 8/);

    const tauriWorkflow = fs.readFileSync(
      path.join(rootDir, '.github', 'workflows', 'tauri-desktop.yml'),
      'utf8'
    );
    assert.match(tauriWorkflow, /Provision Full WebView2 Runtime for WinPE All-in-One/);
    assert.match(tauriWorkflow, /DiskBadSectorScanner-WinPE-Full-AllInOne-/);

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
      assert.ok(all.fullAllInOne?.outRoot);
      assert.ok(fs.existsSync(path.join(all.fullAllInOne.outRoot, 'Start_DiskSentinel_WinPE_Full.cmd')));
      assert.ok(fs.existsSync(path.join(all.fullAllInOne.outRoot, 'WINPE_FULL_ALLINONE_README.txt')));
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
    const winpeHookTsx = fs.readFileSync(path.join(rootDir, 'src', 'hooks', 'useWinpeSession.ts'), 'utf8');
    const winpeStripTsx = fs.readFileSync(
      path.join(rootDir, 'src', 'components', 'WinpeOperationalStrip.tsx'),
      'utf8'
    );
    const combinedWinpeUi = `${appTsx}\n${winpeHookTsx}\n${winpeStripTsx}`;
    assert.match(combinedWinpeUi, /WinPE Operational Strip/);
    assert.match(combinedWinpeUi, /invokeTauriLaunchWinpeUtility/);
    assert.match(combinedWinpeUi, /invokeTauriExecuteWinpePower/);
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

  it('Scenario A: enforces Lite-First boot on X:, TEMP/TMP USB redirection, and DISM -DriverPath injection', () => {
    const cmd = buildWinpeLauncherCmd(
      'DiskBadSectorScanner_WinPE.exe',
      'DiskBadSectorScanner_WinPE_Lite.exe'
    );
    // Redirects TEMP/TMP off X: onto USB/portable folder when launched from non-X: media
    assert.match(cmd, /if \/i not "%APP_DRIVE%"=="X:"/);
    assert.match(cmd, /set "TEMP=%APP_DIR%\\Temp"/);
    assert.match(cmd, /set "TMP=%APP_DIR%\\Temp"/);

    // Defaults to Ultra-Light WinPE Lite inside RAM-disk X: unless --full is passed
    assert.match(cmd, /--full/);
    assert.match(cmd, /if \/i "%SystemDrive%"=="X:" if exist "%APP_DIR%\\DiskBadSectorScanner_WinPE_Lite\.exe"/);
    assert.match(cmd, /WinPE Lite-First mode/);
    assert.match(cmd, /start "" "%APP_DIR%\\DiskBadSectorScanner_WinPE_Lite\.exe" %\*/);

    const ps1 = buildWinpeDismlScript('DiskBadSectorScanner-WinPE-v4.7.2');
    assert.match(ps1, /\[string\]\$DriverPath\s*=\s*""/);
    assert.match(ps1, /dism \/Image:"\$MountDir" \/Add-Driver \/Driver:"\$DriverPath" \/Recurse/);
    assert.match(ps1, /LASTEXITCODE -ge 8/);
  });

  it('Scenario B: enforces FAT32 4 GiB - 1 single-file safety guard across TypeScript evaluators, DeepRecover IPC, and Rust backends', async () => {
    assert.equal(FAT32_MAX_SINGLE_FILE_BYTES, 4_294_967_295);

    const fat32RescueEnv = {
      isWinPE: true,
      systemDrive: 'X:',
      xDriveFreeBytes: 64 * 1024 * 1024,
      recommendedOutputRoot: 'F:\\DiskSentinel_Recovery',
      volumes: [
        {
          letter: 'E:',
          filesystem: 'FAT32',
          driveType: 2,
          driveIndex: 1,
          freeBytes: 24 * 1024 * 1024 * 1024,
          isWinpeBoot: false,
          isOfflineWindows: false,
          isWritableCandidate: true
        },
        {
          letter: 'D:',
          filesystem: 'FAT',
          driveType: 2,
          driveIndex: 2,
          freeBytes: 16 * 1024 * 1024 * 1024,
          isWinpeBoot: false,
          isOfflineWindows: false,
          isWritableCandidate: true
        },
        {
          letter: 'F:',
          filesystem: 'exFAT',
          driveType: 2,
          driveIndex: 3,
          freeBytes: 64 * 1024 * 1024 * 1024,
          isWinpeBoot: false,
          isOfflineWindows: false,
          isWritableCandidate: true
        },
        {
          letter: 'C:',
          filesystem: 'NTFS',
          driveType: 3,
          driveIndex: 0,
          freeBytes: 120 * 1024 * 1024 * 1024,
          isWinpeBoot: false,
          isOfflineWindows: true,
          isWritableCandidate: true
        }
      ]
    };

    // Exact boundary: 4,294,967,295 bytes succeeds on FAT32; +1 byte (4,294,967,296) is blocked
    const atLimit = evaluateWinpePathSafety('E:\\Recovery\\exact_max.bin', {
      estimatedBytes: FAT32_MAX_SINGLE_FILE_BYTES,
      runtimeEnv: fat32RescueEnv
    });
    assert.equal(atLimit.blocked, false);
    assert.equal(atLimit.isFat32LimitBlocked, false);
    assert.equal(atLimit.destFilesystem, 'FAT32');

    const overByOneByte = evaluateWinpePathSafety('E:\\Recovery\\over_4gb.img', {
      estimatedBytes: FAT32_MAX_SINGLE_FILE_BYTES + 1,
      locale: 'ko',
      runtimeEnv: fat32RescueEnv
    });
    assert.equal(overByOneByte.blocked, true);
    assert.equal(overByOneByte.isFat32LimitBlocked, true);
    assert.equal(overByOneByte.destFilesystem, 'FAT32');
    assert.match(overByOneByte.reason ?? '', /FAT32 4 GiB/);
    assert.equal(overByOneByte.recommendedOutputRoot, 'F:\\DiskSentinel_Recovery');

    const overFatEn = evaluateWinpePathSafety('D:\\Recovery\\archive.tar', {
      estimatedBytes: 5 * 1024 * 1024 * 1024,
      locale: 'en',
      runtimeEnv: { ...fat32RescueEnv, isWinPE: false } // Active on Desktop too when volume FS is known
    });
    assert.equal(overFatEn.blocked, true);
    assert.equal(overFatEn.isFat32LimitBlocked, true);
    assert.match(overFatEn.reason ?? '', /4 GiB.*exFAT\/NTFS/);

    // exFAT and NTFS freely store >= 4 GiB single images
    const exfatLarge = evaluateWinpePathSafety('F:\\Recovery\\disk0_full.img', {
      estimatedBytes: 16 * 1024 * 1024 * 1024,
      runtimeEnv: fat32RescueEnv
    });
    assert.equal(exfatLarge.blocked, false);
    assert.equal(exfatLarge.isFat32LimitBlocked, false);

    // Clone path validator rejects >= 4 GiB raw clone on FAT32 USB while permitting on exFAT USB
    const sourceDisk0 = makePhysicalDrive(0, ['C:']);
    const cloneFat32 = validateCloneOutputPath(sourceDisk0, 'E:\\disk0_clone.img', [], [], {
      estimatedBytes: 8 * 1024 * 1024 * 1024,
      runtimeEnv: fat32RescueEnv
    });
    assert.equal(cloneFat32.valid, false);
    assert.match(cloneFat32.reason ?? '', /FAT32|4 GiB/);

    const cloneExfat = validateCloneOutputPath(sourceDisk0, 'F:\\disk0_clone.img', [], [], {
      estimatedBytes: 8 * 1024 * 1024 * 1024,
      runtimeEnv: fat32RescueEnv
    });
    assert.equal(cloneExfat.valid, true);

    // DeepRecover IPC bridge forwards estimatedBytes and preserves FAT32 telemetry fields
    const prevWin = (globalThis as any).window;
    let capturedArgs: Record<string, unknown> | null = null;
    (globalThis as any).window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: Record<string, unknown>) => {
          if (cmd === 'check_recovery_dest_safety') {
            capturedArgs = args;
            return {
              blocked: true,
              isWinPE: true,
              isRamDiskWrite: false,
              ramDiskWarning: null,
              destFilesystem: 'FAT32',
              isFat324GbRisk: true,
              fat32Warning: 'FAT32 4 GiB 한계 차단',
              recommendedOutputRoot: 'F:\\DiskSentinel_Recovery',
              sourceDiskNumber: 0,
              destDiskNumber: 1,
              destVolume: 'E:',
              reason: 'FAT32 4 GiB 한계 차단'
            };
          }
          return null;
        }
      }
    };
    try {
      const ipcRes = await checkRecoveryDestSafetyNative(
        '\\\\.\\PhysicalDrive0',
        'E:\\Recovered',
        6 * 1024 * 1024 * 1024
      );
      assert.equal(capturedArgs?.['estimatedBytes'], 6 * 1024 * 1024 * 1024);
      assert.equal(ipcRes?.isFat324GbRisk, true);
      assert.equal(ipcRes?.destFilesystem, 'FAT32');
      assert.match(ipcRes?.fat32Warning ?? '', /FAT32 4 GiB/);
    } finally {
      if (prevWin === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWin;
    }

    // Backend Rust & WinPE Lite pre-flight wiring
    const recoveryCore = fs.readFileSync(
      path.join(rootDir, 'src/native/rust/src/recovery_core.rs'),
      'utf8'
    );
    assert.match(recoveryCore, /pub const FAT32_MAX_SINGLE_FILE_BYTES: u64 = 4_294_967_295;/);
    assert.match(recoveryCore, /pub fn check_fat32_4gb_file_limit/);

    const tauriMain = fs.readFileSync(path.join(rootDir, 'src-tauri/src/main.rs'), 'utf8');
    assert.match(tauriMain, /fn check_recovery_dest_safety/);
    assert.match(tauriMain, /copy_lba_range_to_file[\s\S]*?check_fat32_4gb_file_limit/);
    assert.match(tauriMain, /start_ddrescue_backup[\s\S]*?check_fat32_4gb_file_limit/);
    assert.match(tauriMain, /deep_recover_extract_artifact_to_path[\s\S]*?check_fat32_4gb_file_limit/);
  });

  it('Scenario C: verifies multi-volume CJK font probing, VGA SPI_GETWORKAREA clamping/auto-maximize, and WM_DEVICECHANGE hotplug', () => {
    const winpeConf = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'src-tauri/tauri.winpe.conf.json'), 'utf8')
    );
    assert.ok(winpeConf.app.windows[0].minWidth <= 760);
    assert.ok(winpeConf.app.windows[0].minHeight <= 540);

    const tauriMain = fs.readFileSync(path.join(rootDir, 'src-tauri/src/main.rs'), 'utf8');
    assert.match(tauriMain, /lw <= 1040\.0 \|\| lh <= 760\.0/);
    assert.match(tauriMain, /main_win\.maximize\(\)/);

    const win32Host = fs.readFileSync(
      path.join(rootDir, 'src/native/winpe-lite/src/win32_host.rs'),
      'utf8'
    );
    assert.match(win32Host, /DEVICE_CHANGE_EPOCH/);
    assert.match(win32Host, /CJK_FONT_LOADED/);
    assert.match(win32Host, /exe_dir\.join\("Fonts"\)/);
    assert.match(win32Host, /b'D'\.\.=b'Z'/);
    assert.match(win32Host, /NanumGothic\.ttf/);
    assert.match(win32Host, /NotoSansKR-Regular\.ttf/);
    assert.match(win32Host, /0x0219 =>/); // WM_DEVICECHANGE
    assert.match(win32Host, /0x0030/); // SPI_GETWORKAREA
    assert.match(win32Host, /if work_w <= 1040 \|\| work_h <= 760 \{ 3 \} else \{ SW_SHOW \}/);
    assert.match(win32Host, /ShowWindow\(hwnd,\s*show_cmd\)/);

    const winpeUi = fs.readFileSync(path.join(rootDir, 'src/native/winpe-lite/src/ui.rs'), 'utf8');
    assert.match(winpeUi, /host\.device_change_epoch\(\)/);
    assert.match(winpeUi, /elapsed\(\)\.as_millis\(\) >= 800/);
    assert.match(winpeUi, /!host\.has_cjk_font\(\)/);
    assert.match(winpeUi, /ctx\.screen_rect\(\)\.width\(\) < 980\.0[\s\S]{0,40}174\.0/);
  });

  it('Scenario D: validates Tauri WinPE invoke bridges (drvload, Lite switch, USB logs, kernel disk attributes) and UI/Rust parity', async () => {
    const prevWin = (globalThis as any).window;
    const calls: Array<{ cmd: string; args: unknown }> = [];

    // 1. Outside Tauri desktop runtime, WinPE operational commands fail loudly with informative Korean errors
    delete (globalThis as any).window;
    await assert.rejects(() => invokeTauriLoadWinpeInfDriver('E:\\Drivers\\iaStorV.inf'), /Tauri 네이티브/);
    await assert.rejects(() => invokeTauriLaunchWinpeLiteUi(), /Tauri 네이티브/);
    await assert.rejects(
      () => invokeTauriSaveWinpeSessionLogs({ summaryText: 'log' }),
      /Tauri 네이티브/
    );
    await assert.rejects(
      () => invokeTauriSetWinpeDiskAttributes({ driveIndex: 0, setOnline: true }),
      /Tauri 네이티브/
    );

    // 2. Inside mocked Tauri runtime, verify exact IPC command names and serialized arguments
    (globalThis as any).window = {
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args?: unknown) => {
            calls.push({ cmd, args });
            return `OK:${cmd}`;
          }
        }
      }
    };

    try {
      const drvRes = await invokeTauriLoadWinpeInfDriver('E:\\Drivers\\vmd.inf');
      assert.equal(drvRes, 'OK:load_winpe_inf_driver');

      const drvPromptRes = await invokeTauriLoadWinpeInfDriver();
      assert.equal(drvPromptRes, 'OK:load_winpe_inf_driver');

      const liteRes = await invokeTauriLaunchWinpeLiteUi();
      assert.equal(liteRes, 'OK:launch_winpe_lite_ui');

      const logRes = await invokeTauriSaveWinpeSessionLogs({
        destDir: 'E:\\DiskSentinel_Recovery',
        summaryText: 'WinPE Report Line 1',
        badLbasCsv: 'lba,byte_offset\r\n100,51200\r\n'
      });
      assert.equal(logRes, 'OK:save_winpe_session_logs');

      const attrRes = await invokeTauriSetWinpeDiskAttributes({
        driveIndex: 0,
        setOnline: true,
        setReadonly: false
      });
      assert.equal(attrRes, 'OK:set_winpe_disk_attributes');

      assert.deepEqual(calls, [
        { cmd: 'load_winpe_inf_driver', args: { infPath: 'E:\\Drivers\\vmd.inf' } },
        { cmd: 'load_winpe_inf_driver', args: { infPath: null } },
        { cmd: 'launch_winpe_lite_ui', args: undefined },
        {
          cmd: 'save_winpe_session_logs',
          args: {
            destDir: 'E:\\DiskSentinel_Recovery',
            summaryText: 'WinPE Report Line 1',
            badLbasCsv: 'lba,byte_offset\r\n100,51200\r\n'
          }
        },
        {
          cmd: 'set_winpe_disk_attributes',
          args: { driveIndex: 0, setOnline: true, setReadonly: false }
        }
      ]);
    } finally {
      if (prevWin === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWin;
    }

    // 3. Verify Rust core & Tauri & React UI wiring
    const recoveryCore = fs.readFileSync(
      path.join(rootDir, 'src/native/rust/src/recovery_core.rs'),
      'utf8'
    );
    assert.match(recoveryCore, /pub fn install_winpe_inf_driver/);
    assert.match(recoveryCore, /pub fn launch_companion_winpe_executable/);
    assert.match(recoveryCore, /pub fn query_physical_disk_attributes/);
    assert.match(recoveryCore, /pub fn set_physical_disk_attributes/);
    assert.match(recoveryCore, /pub fn save_winpe_diagnostic_bundle/);
    // Ensures set_physical_disk_attributes properly unpacks (bool, String) tuple before blocking
    assert.match(recoveryCore, /let \(is_protected, protect_reason\) =\s*is_protected_boot_or_source_drive/);

    const tauriMain = fs.readFileSync(path.join(rootDir, 'src-tauri/src/main.rs'), 'utf8');
    for (const cmdName of [
      'load_winpe_inf_driver',
      'launch_winpe_lite_ui',
      'save_winpe_session_logs',
      'set_winpe_disk_attributes'
    ]) {
      assert.match(tauriMain, new RegExp(cmdName));
    }

    const winpeUi = fs.readFileSync(path.join(rootDir, 'src/native/winpe-lite/src/ui.rs'), 'utf8');
    assert.match(winpeUi, /스토리지 드라이버 로드 \(\.inf \/ drvload\)/);
    assert.match(winpeUi, /진단\/배드섹터 로그 USB 저장/);
    assert.match(winpeUi, /Full WebView2 UI 열기/);
    assert.match(winpeUi, /디스크 온라인 전환/);
    assert.match(winpeUi, /HW 읽기전용 잠금/);

    const appTsx = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
    const winpeHookTsx = fs.readFileSync(path.join(rootDir, 'src/hooks/useWinpeSession.ts'), 'utf8');
    const combinedWinpe = `${appTsx}\n${winpeHookTsx}`;
    assert.match(combinedWinpe, /invokeTauriLoadWinpeInfDriver/);
    assert.match(combinedWinpe, /invokeTauriSaveWinpeSessionLogs/);
    assert.match(combinedWinpe, /invokeTauriLaunchWinpeLiteUi/);
    assert.match(combinedWinpe, /WinPE volume hot-plug watcher/);
  });
});
