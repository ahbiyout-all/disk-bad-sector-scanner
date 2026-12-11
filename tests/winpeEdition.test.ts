import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildWinpeDismlScript,
  buildWinpeLauncherCmd,
  stageWinpePackage
} from '../scripts/package-winpe.mjs';
import {
  isSystemOrBootDrive,
  probeTauriRuntimeEnvironment
} from '../src/utils/nativeDriveEngine';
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

describe('WinPE Standalone Recovery Edition Configuration & Guards', () => {
  it('syncs tauri.winpe.conf.json version and enforces fixedRuntime + no-sandbox WebView2 args', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const winpeConf = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'src-tauri', 'tauri.winpe.conf.json'), 'utf8')
    );

    assert.equal(winpeConf.version, pkg.version);
    assert.equal(winpeConf.bundle.windows.webviewInstallMode.type, 'fixedRuntime');
    assert.match(winpeConf.app.windows[0].additionalBrowserArgs, /--no-sandbox/);
    assert.match(winpeConf.app.windows[0].additionalBrowserArgs, /--disable-gpu-sandbox/);
  });

  it('supports zero-dependency static CRT linkage flags in build-dll.bat --winpe and safe CMD syntax in build-winpe.bat', () => {
    const buildDll = fs.readFileSync(path.join(rootDir, 'build-dll.bat'), 'utf8');
    assert.match(buildDll, /--winpe/);
    assert.match(buildDll, /SET MSVC_CRT=\/MT/);
    assert.match(buildDll, /-static -static-libgcc -static-libstdc\+\+/);

    const buildWinpe = fs.readFileSync(path.join(rootDir, 'build-winpe.bat'), 'utf8');
    assert.match(buildWinpe, /\^& Building Vite UI/);
    assert.match(buildWinpe, /package-winpe\.mjs --prepare-webview2/);
    assert.doesNotMatch(buildWinpe, /\$\{env:ProgramFiles\(x86\)\}/);
    assert.doesNotMatch(buildWinpe, /!\(Test-Path/);
  });

  it('generates WinPE launcher cmd, DISM boot.wim injector, and standalone staging folder', () => {
    const cmd = buildWinpeLauncherCmd('DiskBadSectorScanner_WinPE.exe');
    assert.match(cmd, /WEBVIEW2_BROWSER_EXECUTABLE_FOLDER/);
    assert.match(cmd, /WEBVIEW2_USER_DATA_FOLDER/);
    assert.match(cmd, /--no-sandbox/);
    assert.match(cmd, /--batch %\*|--batch --action quick-verify/);

    const ps1 = buildWinpeDismlScript('DiskBadSectorScanner-WinPE-v4.7.0');
    assert.match(ps1, /dism \/Mount-Image/);
    assert.match(ps1, /startnet\.cmd/);
    assert.match(ps1, /LASTEXITCODE -ge 8/);

    const staged = stageWinpePackage({ dryRun: true });
    assert.ok(fs.existsSync(path.join(staged.outRoot, 'Start_DiskSentinel_WinPE.cmd')));
    assert.ok(fs.existsSync(path.join(staged.outRoot, 'Inject_WinPE_BootWim.ps1')));
    assert.ok(fs.existsSync(path.join(staged.outRoot, 'WINPE_README.txt')));
    assert.ok(fs.existsSync(path.join(staged.outRoot, 'WebView2Data')));

    // Clean up test staging folder so workspace stays spotless
    fs.rmSync(path.join(rootDir, 'dist-packages'), { recursive: true, force: true });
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
});
