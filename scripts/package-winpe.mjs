/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Disk Bad Sector Scanner - Dedicated WinPE Standalone Edition Packager
 * Stages a self-contained WinPE folder (DiskBadSectorScanner_WinPE.exe,
 * static-CRT hexa-DLL suite, WebView2 Fixed Runtime, writable WebView2Data,
 * Start_DiskSentinel_WinPE.cmd launcher, and DISM boot.wim injector script).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const cleanVersion = (args.find((a) => !a.startsWith('--')) || pkg.version || '4.7.0')
  .replace(/^v/, '')
  .trim();
const versionTag = `v${cleanVersion}`;

const CORE_DLLS = [
  'DiskSentinelNativeCore.dll',
  'DiskSentinelForensics.dll',
  'DiskSentinelPredictive.dll',
  'DiskSentinelRecovery.dll',
  'DiskSentinelDeepRecover.dll',
  'DiskSentinelIntegrity.dll'
];

function copyDirRecursive(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return 0;
  fs.mkdirSync(destDir, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      count += copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

export function prepareWinpeFixedWebView2() {
  const dest = path.join(rootDir, 'bin', 'winpe', 'WebView2Runtime');
  if (fs.existsSync(path.join(dest, 'msedgewebview2.exe'))) {
    console.log(`-> WebView2 Fixed Runtime already present at ${path.relative(rootDir, dest)}`);
    return true;
  }

  fs.mkdirSync(dest, { recursive: true });
  if (process.platform !== 'win32') {
    console.log('-> Skipping Windows EdgeWebView2 discovery on non-Windows host.');
    return false;
  }

  const candidateBases = [
    process.env['ProgramFiles(x86)']
      ? path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'EdgeWebView', 'Application')
      : null,
    process.env.ProgramFiles
      ? path.join(process.env.ProgramFiles, 'Microsoft', 'EdgeWebView', 'Application')
      : null
  ].filter(Boolean);

  for (const baseDir of candidateBases) {
    if (!fs.existsSync(baseDir)) continue;
    const subdirs = fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter(
        (d) =>
          d.isDirectory() &&
          fs.existsSync(path.join(baseDir, d.name, 'msedgewebview2.exe'))
      )
      .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));

    if (subdirs.length > 0) {
      const chosen = subdirs[0];
      const srcDir = path.join(baseDir, chosen.name);
      console.log(`-> Copying WebView2 Fixed Runtime (${chosen.name}) for offline WinPE...`);
      const copied = copyDirRecursive(srcDir, dest);
      console.log(`   Copied ${copied} files to ${path.relative(rootDir, dest)}`);
      return true;
    }
  }

  console.warn(
    '[WARN] Local EdgeWebView2 Runtime not found. Download Microsoft Edge WebView2 Fixed Version Runtime and extract into bin\\winpe\\WebView2Runtime.'
  );
  return false;
}

export function buildWinpeLauncherCmd(exeName = 'DiskBadSectorScanner_WinPE.exe') {
  return [
    '@echo off',
    'setlocal enabledelayedexpansion',
    'title Disk Bad Sector Scanner - WinPE Standalone Recovery Edition',
    'set "APP_DIR=%~dp0"',
    'if "%APP_DIR:~-1%"=="\\" set "APP_DIR=%APP_DIR:~0,-1%"',
    '',
    'rem Prefer bundled Fixed Version WebView2 Runtime for pure WinPE offline execution',
    'if exist "%APP_DIR%\\WebView2Runtime\\msedgewebview2.exe" (',
    '    set "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=%APP_DIR%\\WebView2Runtime"',
    ') else if exist "%APP_DIR%\\WebView2FixedRuntime\\msedgewebview2.exe" (',
    '    set "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=%APP_DIR%\\WebView2FixedRuntime"',
    ')',
    '',
    'rem Store WebView2 profile outside tiny X:\\ RAM scratch when running from USB',
    'if not exist "%APP_DIR%\\WebView2Data" mkdir "%APP_DIR%\\WebView2Data" >nul 2>&1',
    'if exist "%APP_DIR%\\WebView2Data" (',
    '    set "WEBVIEW2_USER_DATA_FOLDER=%APP_DIR%\\WebView2Data"',
    ') else (',
    '    if not exist "%TEMP%\\DiskBadSectorScanner_WebView2" mkdir "%TEMP%\\DiskBadSectorScanner_WebView2" >nul 2>&1',
    '    set "WEBVIEW2_USER_DATA_FOLDER=%TEMP%\\DiskBadSectorScanner_WebView2"',
    ')',
    '',
    'set "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--no-sandbox --disable-gpu-sandbox --disable-dev-shm-usage --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"',
    'set "DISK_SENTINEL_FORCE_WINPE=1"',
    '',
    'if /i "%1"=="--cli" (',
    '    shift',
    '    goto RUN_CLI',
    ')',
    'if not defined WEBVIEW2_BROWSER_EXECUTABLE_FOLDER (',
    '    if /i "%SystemDrive%"=="X:" (',
    '        echo [WARN] WebView2Runtime folder not found in WinPE.',
    '        echo        Falling back to headless WinPE CLI diagnostic audit...',
    '        goto RUN_CLI_DEFAULT',
    '    )',
    ')',
    '',
    `start "" "%APP_DIR%\\${exeName}" %*`,
    'exit /b %ERRORLEVEL%',
    '',
    ':RUN_CLI',
    'if "%1"=="" goto RUN_CLI_DEFAULT',
    `"%APP_DIR%\\${exeName}" --batch %*`,
    'exit /b %ERRORLEVEL%',
    '',
    ':RUN_CLI_DEFAULT',
    `"%APP_DIR%\\${exeName}" --batch --action quick-verify --format json`,
    'exit /b %ERRORLEVEL%',
    ''
  ].join('\r\n');
}

export function buildWinpeDismlScript(folderName) {
  return [
    '<#',
    '.SYNOPSIS',
    `  Mounts a Windows PE boot.wim image via DISM and injects ${folderName}.`,
    '.EXAMPLE',
    '  .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -AutoStart',
    '#>',
    'param(',
    '  [Parameter(Mandatory=$true)][string]$BootWimPath,',
    '  [int]$ImageIndex = 1,',
    '  [string]$MountDir = "$env:TEMP\\WinPE_Mount_DiskSentinel",',
    '  [switch]$AutoStart',
    ')',
    '$ErrorActionPreference = "Stop"',
    '$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path',
    'if (!(Test-Path $BootWimPath)) { throw "boot.wim not found: $BootWimPath" }',
    'New-Item -ItemType Directory -Force -Path $MountDir | Out-Null',
    'Write-Host "[1/4] Mounting $BootWimPath (Index $ImageIndex)..." -ForegroundColor Cyan',
    'dism /Mount-Image /ImageFile:"$BootWimPath" /Index:$ImageIndex /MountDir:"$MountDir"',
    'try {',
    '  $TargetDir = Join-Path $MountDir "Program Files\\DiskBadSectorScanner_WinPE"',
    '  Write-Host "[2/4] Copying WinPE standalone runtime to $TargetDir..." -ForegroundColor Cyan',
    '  New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null',
    '  robocopy "$SourceDir" "$TargetDir" /E /XD "WebView2Data" /XF "Inject_WinPE_BootWim.ps1" /NFL /NDL /NJH /NJS | Out-Null',
    '  if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }',
    '  if ($AutoStart) {',
    '    $StartNet = Join-Path $MountDir "Windows\\System32\\startnet.cmd"',
    '    if (Test-Path $StartNet) {',
    '      $Line = "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\Start_DiskSentinel_WinPE.cmd`""',
    '      Add-Content -Path $StartNet -Value "`r`n$Line"',
    '      Write-Host "[3/4] Registered auto-launch in startnet.cmd" -ForegroundColor Green',
    '    }',
    '  }',
    '  Write-Host "[4/4] Committing boot.wim changes..." -ForegroundColor Cyan',
    '  dism /Unmount-Image /MountDir:"$MountDir" /Commit',
    '  Write-Host "Done! boot.wim updated cleanly for WinPE recovery." -ForegroundColor Green',
    '} catch {',
    '  Write-Warning "Error during injection; discarding mount changes..."',
    '  dism /Unmount-Image /MountDir:"$MountDir" /Discard',
    '  throw',
    '}',
    ''
  ].join('\r\n');
}

export function stageWinpePackage({ dryRun = false } = {}) {
  const distDir = path.join(rootDir, 'dist');
  if (!dryRun && (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'index.html')))) {
    execSync('npm run build', { cwd: rootDir, stdio: 'inherit' });
  }

  const winpeDirName = `DiskBadSectorScanner-WinPE-${versionTag}`;
  const outRoot = path.join(rootDir, 'dist-packages', winpeDirName);

  if (fs.existsSync(outRoot)) {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(outRoot, { recursive: true });
  fs.mkdirSync(path.join(outRoot, 'WebView2Data'), { recursive: true });

  // 1. Stage primary WinPE executable (prefer compiled Tauri executable)
  const exeCandidates = [
    path.join(rootDir, 'src-tauri', 'target', 'release', 'DiskBadSectorScanner.exe'),
    path.join(rootDir, 'bin', 'native', 'DiskBadSectorScanner.exe')
  ];
  let stagedExe = false;
  for (const exePath of exeCandidates) {
    if (fs.existsSync(exePath)) {
      fs.copyFileSync(exePath, path.join(outRoot, 'DiskBadSectorScanner_WinPE.exe'));
      stagedExe = true;
      break;
    }
  }

  // 2. Stage 6 static-CRT native DLLs
  const dllSearchDirs = [
    path.join(rootDir, 'bin', 'native'),
    path.join(rootDir, 'src-tauri', 'target', 'release')
  ];
  const stagedDlls = [];
  for (const dllName of CORE_DLLS) {
    for (const dir of dllSearchDirs) {
      const candidate = path.join(dir, dllName);
      if (fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, path.join(outRoot, dllName));
        stagedDlls.push(dllName);
        break;
      }
    }
  }

  // 3. Stage Fixed Version WebView2 Runtime if available
  const webviewCandidates = [
    path.join(rootDir, 'bin', 'winpe', 'WebView2Runtime'),
    path.join(rootDir, 'bin', 'winpe', 'WebView2FixedRuntime')
  ];
  let webviewFileCount = 0;
  for (const wvDir of webviewCandidates) {
    if (fs.existsSync(path.join(wvDir, 'msedgewebview2.exe'))) {
      webviewFileCount = copyDirRecursive(wvDir, path.join(outRoot, 'WebView2Runtime'));
      break;
    }
  }

  // 4. Copy frontend dist assets as fallback alongside exe
  if (fs.existsSync(distDir)) {
    copyDirRecursive(distDir, path.join(outRoot, 'dist'));
  }

  // 4b. Copy MSVC runtime redistributable DLLs alongside WinPE host if needed on target PE image
  if (!dryRun && process.platform === 'win32') {
    const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    for (const vcDll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
      const srcVc = path.join(sys32, vcDll);
      const dstVc = path.join(outRoot, vcDll);
      if (fs.existsSync(srcVc) && !fs.existsSync(dstVc)) {
        fs.copyFileSync(srcVc, dstVc);
      }
    }
  }

  // 5. Write WinPE Launcher CMD, DISM boot.wim Injector PS1, and README
  fs.writeFileSync(
    path.join(outRoot, 'Start_DiskSentinel_WinPE.cmd'),
    buildWinpeLauncherCmd('DiskBadSectorScanner_WinPE.exe'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(outRoot, 'Inject_WinPE_BootWim.ps1'),
    buildWinpeDismlScript(winpeDirName),
    'utf8'
  );
  fs.writeFileSync(
    path.join(outRoot, 'WINPE_README.txt'),
    [
      `Disk Bad Sector Scanner ${versionTag} - WinPE Standalone Recovery Edition`,
      '=========================================================================',
      '1. Quick Launch (WinPE USB / RAM Boot):',
      '   Run Start_DiskSentinel_WinPE.cmd from any drive letter (e.g. D:\\ or X:\\).',
      '',
      '2. Headless Core WinPE Mode (without WebView2 GUI):',
      '   Start_DiskSentinel_WinPE.cmd --cli',
      '   or: DiskBadSectorScanner_WinPE.exe --batch --action quick-verify --format json',
      '',
      '3. Integrate into WinPE boot.wim via DISM (Admin PowerShell):',
      '   .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -AutoStart',
      '',
      `Runtime Status at Staging Time:`,
      `  - WinPE Executable : ${stagedExe ? 'Included (DiskBadSectorScanner_WinPE.exe)' : 'Pending Windows build (run build-winpe.bat on Windows)'}`,
      `  - Native DLLs      : ${stagedDlls.length}/${CORE_DLLS.length} staged`,
      `  - WebView2 Runtime : ${webviewFileCount > 0 ? `Bundled (${webviewFileCount} files)` : 'Not bundled (copy EdgeWebView2 Fixed Runtime into WebView2Runtime\\ on Windows)'}`,
      ''
    ].join('\r\n'),
    'utf8'
  );

  return {
    outRoot,
    versionTag,
    stagedExe,
    stagedDlls,
    webviewFileCount
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  if (args.includes('--prepare-webview2')) {
    prepareWinpeFixedWebView2();
  } else {
    const res = stageWinpePackage({ dryRun: args.includes('--dry-run') });
    console.log(`\n✅ WinPE Standalone Edition staged at: ${path.relative(rootDir, res.outRoot)}`);
    console.log(`   - Executable staged : ${res.stagedExe}`);
    console.log(`   - Native DLLs staged: ${res.stagedDlls.length}/${CORE_DLLS.length}`);
    console.log(`   - WebView2 files    : ${res.webviewFileCount}`);
  }
}
