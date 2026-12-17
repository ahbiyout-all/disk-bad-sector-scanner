/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Disk Bad Sector Scanner - WinPE Standalone & Ultra-Lightweight Lite Packager
 * Supports all 3 WinPE distribution modes:
 *   Mode 1 (--edition=lite-single): Single static DiskBadSectorScanner_WinPE_Lite.exe (~4-8 MB)
 *   Mode 2 (--edition=lite-dll)   : DiskBadSectorScanner_WinPE_Lite.exe + 6 static-CRT Native DLLs
 *   Mode 3 (--edition=full / all) : Full WebView2 WinPE Edition coexisting with WinPE Lite + DISM injector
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
const cleanVersion = (args.find((a) => !a.startsWith('--')) || pkg.version || '4.7.1')
  .replace(/^v/, '')
  .trim();
const versionTag = `v${cleanVersion}`;

const editionArg = args.find((a) => a.startsWith('--edition='))?.split('=')[1]?.toLowerCase() || 'all';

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

function findCompiledWinpeLiteExe() {
  const candidates = [
    path.join(rootDir, 'src', 'native', 'winpe-lite', 'target', 'release', 'DiskBadSectorScanner_WinPE_Lite.exe'),
    path.join(rootDir, 'bin', 'native', 'DiskBadSectorScanner_WinPE_Lite.exe')
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function stageNativeCoreDlls(outRoot) {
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
  return stagedDlls;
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

export function buildWinpeLauncherCmd(
  exeName = 'DiskBadSectorScanner_WinPE.exe',
  liteExeName = 'DiskBadSectorScanner_WinPE_Lite.exe'
) {
  return [
    '@echo off',
    'setlocal enabledelayedexpansion',
    'title Disk Bad Sector Scanner - WinPE Standalone Recovery Edition',
    'set "APP_DIR=%~dp0"',
    'if "%APP_DIR:~-1%"=="\\" set "APP_DIR=%APP_DIR:~0,-1%"',
    'set "APP_DRIVE=%APP_DIR:~0,2%"',
    '',
    'rem Prefer bundled Fixed Version WebView2 Runtime for Full WinPE UI when staged',
    'if exist "%APP_DIR%\\WebView2Runtime\\msedgewebview2.exe" (',
    '    set "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=%APP_DIR%\\WebView2Runtime"',
    ') else if exist "%APP_DIR%\\WebView2FixedRuntime\\msedgewebview2.exe" (',
    '    set "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=%APP_DIR%\\WebView2FixedRuntime"',
    ')',
    '',
    'rem Redirect TEMP/TMP and WebView2 profile outside tiny X:\\ RAM scratch when launched from writable USB',
    'if /i not "%APP_DRIVE%"=="X:" (',
    '    if not exist "%APP_DIR%\\Temp" mkdir "%APP_DIR%\\Temp" >nul 2>&1',
    '    if exist "%APP_DIR%\\Temp" (',
    '        set "TEMP=%APP_DIR%\\Temp"',
    '        set "TMP=%APP_DIR%\\Temp"',
    '    )',
    ')',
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
    'if /i "%1"=="--check" (',
    '    echo [WinPE Runtime Check]',
    '    echo   APP_DIR=%APP_DIR%',
    '    echo   SystemDrive=%SystemDrive%',
    '    echo   TEMP=%TEMP%',
    '    if defined WEBVIEW2_BROWSER_EXECUTABLE_FOLDER (echo   WebView2Runtime=%WEBVIEW2_BROWSER_EXECUTABLE_FOLDER%) else (echo   WebView2Runtime=NOT_BUNDLED)',
    '    echo   WebView2Data=%WEBVIEW2_USER_DATA_FOLDER%',
    `    if exist "%APP_DIR%\\${exeName}" (echo   FullEXE=FOUND) else (echo   FullEXE=MISSING)`,
    `    if exist "%APP_DIR%\\${liteExeName}" (echo   LiteEXE=FOUND) else (echo   LiteEXE=MISSING)`,
    '    exit /b 0',
    ')',
    'if /i "%1"=="--cli" (',
    '    shift',
    '    goto RUN_CLI',
    ')',
    'if /i "%1"=="--lite" (',
    '    shift',
    '    goto RUN_LITE',
    ')',
    'if /i "%1"=="--full" (',
    '    shift',
    '    goto RUN_FULL',
    ')',
    '',
    'rem Lite-First progressive boot in WinPE X: RAM-disk (Full WebView2 remains on-demand via --full or WinPE menu)',
    `if /i "%SystemDrive%"=="X:" if exist "%APP_DIR%\\${liteExeName}" (`,
    '    echo [INFO] WinPE Lite-First mode - launching zero-dependency WinPE Lite GUI (pass --full for WebView2 UI)...',
    '    goto RUN_LITE',
    ')',
    `if not exist "%APP_DIR%\\${exeName}" if exist "%APP_DIR%\\${liteExeName}" goto RUN_LITE`,
    `if not defined WEBVIEW2_BROWSER_EXECUTABLE_FOLDER if exist "%APP_DIR%\\${liteExeName}" (`,
    '    echo [INFO] WebView2Runtime not present - launching Ultra-Lightweight WinPE Lite GUI...',
    '    goto RUN_LITE',
    ')',
    'if not defined WEBVIEW2_BROWSER_EXECUTABLE_FOLDER (',
    '    if /i "%SystemDrive%"=="X:" (',
    '        echo [WARN] WebView2Runtime folder not found in WinPE.',
    '        echo        Falling back to headless WinPE CLI diagnostic audit...',
    '        goto RUN_CLI_DEFAULT',
    '    )',
    ')',
    '',
    ':RUN_FULL',
    `start /wait "" "%APP_DIR%\\${exeName}" %*`,
    'set "FULL_EXIT=%ERRORLEVEL%"',
    `if not "%FULL_EXIT%"=="0" if exist "%APP_DIR%\\${liteExeName}" (`,
    '    echo [WARN] Full WebView2 UI exited with code %FULL_EXIT% - falling back to WinPE Lite GUI...',
    '    goto RUN_LITE',
    ')',
    'exit /b %FULL_EXIT%',
    '',
    ':RUN_LITE',
    `if exist "%APP_DIR%\\${liteExeName}" (`,
    `    start "" "%APP_DIR%\\${liteExeName}" %*`,
    '    exit /b %ERRORLEVEL%',
    ')',
    `echo [ERROR] ${liteExeName} not found in %APP_DIR%`,
    'exit /b 1',
    '',
    ':RUN_CLI',
    'if "%1"=="" goto RUN_CLI_DEFAULT',
    `if exist "%APP_DIR%\\${liteExeName}" (`,
    `    "%APP_DIR%\\${liteExeName}" --batch %*`,
    '    exit /b %ERRORLEVEL%',
    ')',
    `"%APP_DIR%\\${exeName}" --batch %*`,
    'exit /b %ERRORLEVEL%',
    '',
    ':RUN_CLI_DEFAULT',
    `if exist "%APP_DIR%\\${liteExeName}" (`,
    `    "%APP_DIR%\\${liteExeName}" --batch --action quick-verify --format json`,
    '    exit /b %ERRORLEVEL%',
    ')',
    `"%APP_DIR%\\${exeName}" --batch --action quick-verify --format json`,
    'exit /b %ERRORLEVEL%',
    ''
  ].join('\r\n');
}

export function buildWinpeDismlScript(folderName) {
  return [
    '<#',
    '.SYNOPSIS',
    `  Mounts a Windows PE boot.wim image via DISM, injects ${folderName}, and optionally integrates storage drivers (.inf).`,
    '.PARAMETER Edition',
    '  Full | LiteSingle | LiteDll | Both (default: Both)',
    '.PARAMETER ScratchSpaceMB',
    '  Optional WinPE X: RAM-disk scratch space size in MB (0 = unchanged, or 32/64/128/256/512).',
    '.PARAMETER DriverPath',
    '  Optional folder containing Intel RST VMD / NVMe / RAID .inf drivers to inject offline via DISM /Add-Driver /Recurse.',
    '.EXAMPLE',
    '  .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -Edition Both -ScratchSpaceMB 128 -DriverPath "C:\\Drivers\\RST_VMD" -AutoStart',
    '#>',
    'param(',
    '  [Parameter(Mandatory=$true)][string]$BootWimPath,',
    '  [int]$ImageIndex = 1,',
    '  [ValidateSet("Full","LiteSingle","LiteDll","Both")][string]$Edition = "Both",',
    '  [ValidateSet(0,32,64,128,256,512)][int]$ScratchSpaceMB = 0,',
    '  [string]$DriverPath = "",',
    '  [string]$MountDir = "$env:TEMP\\WinPE_Mount_DiskSentinel",',
    '  [switch]$AutoStart',
    ')',
    '$ErrorActionPreference = "Stop"',
    '$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path',
    'if (!(Test-Path $BootWimPath)) { throw "boot.wim not found: $BootWimPath" }',
    'New-Item -ItemType Directory -Force -Path $MountDir | Out-Null',
    'Write-Host "[1/4] Mounting $BootWimPath (Index $ImageIndex, Edition $Edition)..." -ForegroundColor Cyan',
    'dism /Mount-Image /ImageFile:"$BootWimPath" /Index:$ImageIndex /MountDir:"$MountDir"',
    'try {',
    '  $TargetDir = Join-Path $MountDir "Program Files\\DiskBadSectorScanner_WinPE"',
    '  Write-Host "[2/4] Copying WinPE edition ($Edition) to $TargetDir..." -ForegroundColor Cyan',
    '  New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null',
    '  if ($Edition -eq "LiteSingle") {',
    '    $LiteExe = Join-Path $SourceDir "DiskBadSectorScanner_WinPE_Lite.exe"',
    '    if (!(Test-Path $LiteExe)) { throw "DiskBadSectorScanner_WinPE_Lite.exe not found in $SourceDir" }',
    '    Copy-Item $LiteExe -Destination $TargetDir -Force',
    '  } elseif ($Edition -eq "LiteDll") {',
    '    robocopy "$SourceDir" "$TargetDir" DiskBadSectorScanner_WinPE_Lite.exe *.dll Start_DiskSentinel_WinPE.cmd WINPE_LITE_README.txt /NFL /NDL /NJH /NJS | Out-Null',
    '    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }',
    '  } elseif ($Edition -eq "Full") {',
    '    robocopy "$SourceDir" "$TargetDir" /E /XD "WebView2Data" "Temp" /XF "Inject_WinPE_BootWim.ps1" "DiskBadSectorScanner_WinPE_Lite.exe" /NFL /NDL /NJH /NJS | Out-Null',
    '    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }',
    '  } else {',
    '    robocopy "$SourceDir" "$TargetDir" /E /XD "WebView2Data" "Temp" /XF "Inject_WinPE_BootWim.ps1" /NFL /NDL /NJH /NJS | Out-Null',
    '    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }',
    '  }',
    '  if ($ScratchSpaceMB -gt 0) {',
    '    Write-Host "[2.5/4] Configuring WinPE scratch space (${ScratchSpaceMB}MB)..." -ForegroundColor Cyan',
    '    dism /Image:"$MountDir" /Set-ScratchSpace:$ScratchSpaceMB',
    '  }',
    '  if (![string]::IsNullOrWhiteSpace($DriverPath)) {',
    '    if (!(Test-Path $DriverPath)) { throw "DriverPath not found: $DriverPath" }',
    '    Write-Host "[2.8/4] Injecting offline storage/VMD/NVMe drivers from $DriverPath..." -ForegroundColor Cyan',
    '    dism /Image:"$MountDir" /Add-Driver /Driver:"$DriverPath" /Recurse',
    '  }',
    '  if ($AutoStart) {',
    '    $StartNet = Join-Path $MountDir "Windows\\System32\\startnet.cmd"',
    '    if (Test-Path $StartNet) {',
    '      $Line = if ($Edition -eq "LiteSingle") {',
    '        "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\DiskBadSectorScanner_WinPE_Lite.exe`""',
    '      } elseif ($Edition -eq "LiteDll") {',
    '        "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\Start_DiskSentinel_WinPE.cmd`" --lite"',
    '      } else {',
    '        "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\Start_DiskSentinel_WinPE.cmd`""',
    '      }',
    '      Add-Content -Path $StartNet -Value "`r`n$Line"',
    '      Write-Host "[3/4] Registered auto-launch in startnet.cmd ($Edition)" -ForegroundColor Green',
    '    }',
    '  }',
    '  Write-Host "[4/4] Committing boot.wim changes..." -ForegroundColor Cyan',
    '  dism /Unmount-Image /MountDir:"$MountDir" /Commit',
    '  Write-Host "Done! boot.wim updated cleanly for WinPE recovery ($Edition)." -ForegroundColor Green',
    '} catch {',
    '  Write-Warning "Error during injection; discarding mount changes..."',
    '  dism /Unmount-Image /MountDir:"$MountDir" /Discard',
    '  throw',
    '}',
    ''
  ].join('\r\n');
}

export function stageWinpeLiteSinglePackage({ dryRun = false } = {}) {
  const dirName = `DiskBadSectorScanner-WinPE-Lite-Single-${versionTag}`;
  const outRoot = path.join(rootDir, 'dist-packages', dirName);
  if (fs.existsSync(outRoot)) {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(outRoot, { recursive: true });

  const liteSrc = findCompiledWinpeLiteExe();
  let stagedLiteExe = false;
  if (liteSrc) {
    fs.copyFileSync(liteSrc, path.join(outRoot, 'DiskBadSectorScanner_WinPE_Lite.exe'));
    stagedLiteExe = true;
  }

  fs.writeFileSync(
    path.join(outRoot, 'Inject_WinPE_BootWim.ps1'),
    buildWinpeDismlScript(dirName),
    'utf8'
  );
  fs.writeFileSync(
    path.join(outRoot, 'WINPE_LITE_README.txt'),
    [
      `Disk Bad Sector Scanner ${versionTag} - WinPE Lite (Mode 1: Single Static Executable)`,
      '==================================================================================',
      '1. Zero-Dependency Footprint:',
      '   Only DiskBadSectorScanner_WinPE_Lite.exe is required (no WebView2, no external DLLs).',
      '   Pure-Rust software renderer renders natively on WinPE basic VGA displays.',
      '',
      '2. DISM boot.wim Injection:',
      '   .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -Edition LiteSingle -AutoStart',
      '',
      `Status: ${stagedLiteExe ? 'Ready (DiskBadSectorScanner_WinPE_Lite.exe staged)' : dryRun ? 'Dry-run manifest staged' : 'Pending Windows Cargo build (run build-winpe-lite.bat)'}`,
      ''
    ].join('\r\n'),
    'utf8'
  );

  return { outRoot, versionTag, stagedLiteExe };
}

export function stageWinpeLiteDllPackage({ dryRun = false } = {}) {
  const dirName = `DiskBadSectorScanner-WinPE-Lite-${versionTag}`;
  const outRoot = path.join(rootDir, 'dist-packages', dirName);
  if (fs.existsSync(outRoot)) {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(outRoot, { recursive: true });

  const liteSrc = findCompiledWinpeLiteExe();
  let stagedLiteExe = false;
  if (liteSrc) {
    fs.copyFileSync(liteSrc, path.join(outRoot, 'DiskBadSectorScanner_WinPE_Lite.exe'));
    stagedLiteExe = true;
  }

  const stagedDlls = stageNativeCoreDlls(outRoot);

  fs.writeFileSync(
    path.join(outRoot, 'Start_DiskSentinel_WinPE.cmd'),
    buildWinpeLauncherCmd('DiskBadSectorScanner_WinPE.exe', 'DiskBadSectorScanner_WinPE_Lite.exe'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(outRoot, 'Inject_WinPE_BootWim.ps1'),
    buildWinpeDismlScript(dirName),
    'utf8'
  );
  fs.writeFileSync(
    path.join(outRoot, 'WINPE_LITE_README.txt'),
    [
      `Disk Bad Sector Scanner ${versionTag} - WinPE Lite (Mode 2: Lite EXE + 6 Static-CRT DLLs)`,
      '======================================================================================',
      '1. Quick Launch:',
      '   Run DiskBadSectorScanner_WinPE_Lite.exe directly OR Start_DiskSentinel_WinPE.cmd --lite',
      '',
      '2. Native 6-DLL Accelerator:',
      `   Staged ${stagedDlls.length}/${CORE_DLLS.length} static-CRT (/MT) native DLLs alongside EXE.`,
      '   If any DLL is removed, the pure-Rust engine automatically handles all tasks.',
      '',
      '3. DISM boot.wim Injection:',
      '   .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -Edition LiteDll -AutoStart',
      '',
      `Status: ${stagedLiteExe ? 'Ready' : dryRun ? 'Dry-run manifest staged' : 'Pending Windows Cargo build (run build-winpe-lite.bat)'}`,
      ''
    ].join('\r\n'),
    'utf8'
  );

  return { outRoot, versionTag, stagedLiteExe, stagedDlls };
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

  // 1. Stage primary Full WinPE executable + Mode 3 coexisting WinPE Lite executable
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

  const liteSrc = findCompiledWinpeLiteExe();
  let stagedLiteExe = false;
  if (liteSrc) {
    fs.copyFileSync(liteSrc, path.join(outRoot, 'DiskBadSectorScanner_WinPE_Lite.exe'));
    stagedLiteExe = true;
  }

  // 2. Stage 6 static-CRT native DLLs
  const stagedDlls = stageNativeCoreDlls(outRoot);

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
    buildWinpeLauncherCmd('DiskBadSectorScanner_WinPE.exe', 'DiskBadSectorScanner_WinPE_Lite.exe'),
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
      `Disk Bad Sector Scanner ${versionTag} - WinPE Dual Edition (Full + Ultra-Light Lite)`,
      '=================================================================================',
      '1. Quick Launch (WinPE USB / RAM Boot):',
      '   Start_DiskSentinel_WinPE.cmd         (Auto-selects Full WebView2 or Lite GUI)',
      '   Start_DiskSentinel_WinPE.cmd --lite  (Force Ultra-Lightweight 4-8 MB Pure-Rust GUI)',
      '   Start_DiskSentinel_WinPE.cmd --full  (Force Full React/WebView2 Workstation UI)',
      '',
      '2. Headless Core WinPE Mode:',
      '   Start_DiskSentinel_WinPE.cmd --cli',
      '   or: DiskBadSectorScanner_WinPE_Lite.exe --batch --action quick-verify --format json',
      '',
      '3. Integrate into WinPE boot.wim via DISM (Admin PowerShell):',
      '   .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -Edition Both -AutoStart',
      '',
      `Runtime Status at Staging Time:`,
      `  - Full WinPE EXE   : ${stagedExe ? 'Included (DiskBadSectorScanner_WinPE.exe)' : 'Pending Windows build (run build-winpe.bat)'}`,
      `  - Lite WinPE EXE   : ${stagedLiteExe ? 'Included (DiskBadSectorScanner_WinPE_Lite.exe)' : 'Pending Windows build (run build-winpe-lite.bat)'}`,
      `  - Native DLLs      : ${stagedDlls.length}/${CORE_DLLS.length} staged`,
      `  - WebView2 Runtime : ${webviewFileCount > 0 ? `Bundled (${webviewFileCount} files)` : 'Not bundled (Start_DiskSentinel_WinPE.cmd auto-launches Lite GUI)'}`,
      ''
    ].join('\r\n'),
    'utf8'
  );

  return {
    outRoot,
    versionTag,
    stagedExe,
    stagedLiteExe,
    stagedDlls,
    webviewFileCount
  };
}

export function stageAllWinpePackages({ dryRun = false, edition = 'all' } = {}) {
  const mode = (edition || 'all').toLowerCase();
  const out = {};
  if (mode === 'lite-single' || mode === 'lite' || mode === 'all') {
    out.liteSingle = stageWinpeLiteSinglePackage({ dryRun });
  }
  if (mode === 'lite-dll' || mode === 'lite' || mode === 'all') {
    out.liteDll = stageWinpeLiteDllPackage({ dryRun });
  }
  if (mode === 'full' || mode === 'all') {
    out.full = stageWinpePackage({ dryRun });
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  if (args.includes('--prepare-webview2')) {
    prepareWinpeFixedWebView2();
  } else {
    const dryRun = args.includes('--dry-run');
    const res = stageAllWinpePackages({ dryRun, edition: editionArg });
    if (res.liteSingle) {
      console.log(`\n✅ Mode 1 (Single EXE) staged: ${path.relative(rootDir, res.liteSingle.outRoot)}`);
      console.log(`   - Lite EXE staged   : ${res.liteSingle.stagedLiteExe}`);
    }
    if (res.liteDll) {
      console.log(`\n✅ Mode 2 (Lite + 6-DLL) staged: ${path.relative(rootDir, res.liteDll.outRoot)}`);
      console.log(`   - Lite EXE staged   : ${res.liteDll.stagedLiteExe}`);
      console.log(`   - Native DLLs staged: ${res.liteDll.stagedDlls.length}/${CORE_DLLS.length}`);
    }
    if (res.full) {
      console.log(`\n✅ Mode 3 (Full + Lite Coexist) staged: ${path.relative(rootDir, res.full.outRoot)}`);
      console.log(`   - Full EXE staged   : ${res.full.stagedExe}`);
      console.log(`   - Lite EXE staged   : ${res.full.stagedLiteExe}`);
      console.log(`   - Native DLLs staged: ${res.full.stagedDlls.length}/${CORE_DLLS.length}`);
      console.log(`   - WebView2 files    : ${res.full.webviewFileCount}`);
    }
  }
}
