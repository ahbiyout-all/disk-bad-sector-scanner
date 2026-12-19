/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Disk Bad Sector Scanner - WinPE Standalone & Ultra-Lightweight Lite Packager
 * Supports all 4 WinPE distribution modes:
 *   Mode 1 (--edition=lite-single)   : Single static DiskBadSectorScanner_WinPE_Lite.exe (~4-8 MB)
 *   Mode 2 (--edition=lite-dll)      : DiskBadSectorScanner_WinPE_Lite.exe + 6 static-CRT Native DLLs
 *   Mode 3 (--edition=dual)          : Dual Lite-First + Full WebView2 Coexist + DISM injector
 *   Mode 4 (--edition=full-allinone) : Full-Featured All-in-One WinPE (Full WebView2-First + Fixed Runtime + 6-DLL + MSVC CRT + Lite Fallback)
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
  liteExeName = 'DiskBadSectorScanner_WinPE_Lite.exe',
  { defaultMode = 'auto' } = {}
) {
  const isFullFirst = String(defaultMode).toLowerCase() === 'full-first';
  const lines = [
    '@echo off',
    'setlocal enabledelayedexpansion',
    isFullFirst
      ? 'title Disk Bad Sector Scanner - WinPE Full All-in-One Edition'
      : 'title Disk Bad Sector Scanner - WinPE Standalone Recovery Edition',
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
    'set "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--no-sandbox --disable-gpu-sandbox --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --disable-dev-shm-usage --disable-background-networking --no-first-run --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"',
    'set "DISK_SENTINEL_FORCE_WINPE=1"',
    '',
    'if /i "%1"=="--check" (',
    '    echo [WinPE Runtime Check]',
    `    echo   EDITION_MODE=${isFullFirst ? 'FULL_ALL_IN_ONE' : 'STANDARD_DUAL'}`,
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
    ''
  ];

  if (isFullFirst) {
    lines.push(
      'rem All-in-One Full-Featured mode: always launch Full WebView2 UI first (auto-falls back to Lite if runtime fails)',
      `if exist "%APP_DIR%\\${exeName}" if defined WEBVIEW2_BROWSER_EXECUTABLE_FOLDER (`,
      '    echo [INFO] Launching Full All-in-One WinPE Edition (WebView2 + 6 Native DLLs)...',
      '    goto RUN_FULL',
      ')',
      `if exist "%APP_DIR%\\${liteExeName}" (`,
      '    echo [WARN] Bundled WebView2Runtime not found - falling back to WinPE Lite GUI...',
      '    goto RUN_LITE',
      ')'
    );
  } else {
    lines.push(
      'rem Lite-First progressive boot in WinPE X: RAM-disk (Full WebView2 remains on-demand via --full or WinPE menu)',
      `if /i "%SystemDrive%"=="X:" if exist "%APP_DIR%\\${liteExeName}" (`,
      '    echo [INFO] WinPE Lite-First mode - launching zero-dependency WinPE Lite GUI (pass --full for WebView2 UI)...',
      '    goto RUN_LITE',
      ')',
      `if not exist "%APP_DIR%\\${exeName}" if exist "%APP_DIR%\\${liteExeName}" goto RUN_LITE`,
      `if not defined WEBVIEW2_BROWSER_EXECUTABLE_FOLDER if exist "%APP_DIR%\\${liteExeName}" (`,
      '    echo [INFO] WebView2Runtime not present - launching Ultra-Lightweight WinPE Lite GUI...',
      '    goto RUN_LITE',
      ')'
    );
  }

  lines.push(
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
  );

  return lines.join('\r\n');
}

export function buildWinpeDismlScript(folderName) {
  return [
    '<#',
    '.SYNOPSIS',
    `  Mounts a Windows PE boot.wim image via DISM, injects ${folderName}, bridges required host WebView2 system DLLs (for Full/FullAllInOne), and optionally integrates storage drivers (.inf).`,
    '.PARAMETER Edition',
    '  Full | LiteSingle | LiteDll | Both | FullAllInOne (default: Both)',
    '.PARAMETER ScratchSpaceMB',
    '  Optional WinPE X: RAM-disk scratch space size in MB (0 = auto [512 for FullAllInOne], or 32/64/128/256/512).',
    '.PARAMETER DriverPath',
    '  Optional folder containing Intel RST VMD / NVMe / RAID .inf drivers to inject offline via DISM /Add-Driver /Recurse.',
    '.PARAMETER SkipOsDllBridge',
    '  Skip copying host Media Foundation / DirectX WebView2 support DLLs into mounted boot.wim Windows\\System32.',
    '.EXAMPLE',
    '  .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -Edition FullAllInOne -ScratchSpaceMB 512 -DriverPath "C:\\Drivers\\RST_VMD" -AutoStart',
    '#>',
    'param(',
    '  [Parameter(Mandatory=$true)][string]$BootWimPath,',
    '  [int]$ImageIndex = 1,',
    '  [ValidateSet("Full","LiteSingle","LiteDll","Both","FullAllInOne")][string]$Edition = "Both",',
    '  [ValidateSet(0,32,64,128,256,512)][int]$ScratchSpaceMB = 0,',
    '  [string]$DriverPath = "",',
    '  [string]$MountDir = "$env:TEMP\\WinPE_Mount_DiskSentinel",',
    '  [switch]$SkipOsDllBridge,',
    '  [switch]$AutoStart',
    ')',
    '$ErrorActionPreference = "Stop"',
    '$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path',
    'if (!(Test-Path $BootWimPath)) { throw "boot.wim not found: $BootWimPath" }',
    'if ($Edition -eq "FullAllInOne" -and $ScratchSpaceMB -eq 0) { $ScratchSpaceMB = 512 }',
    'New-Item -ItemType Directory -Force -Path $MountDir | Out-Null',
    'Write-Host "[1/5] Mounting $BootWimPath (Index $ImageIndex, Edition $Edition)..." -ForegroundColor Cyan',
    'dism /Mount-Image /ImageFile:"$BootWimPath" /Index:$ImageIndex /MountDir:"$MountDir"',
    'try {',
    '  $TargetDir = Join-Path $MountDir "Program Files\\DiskBadSectorScanner_WinPE"',
    '  Write-Host "[2/5] Copying WinPE edition ($Edition) to $TargetDir..." -ForegroundColor Cyan',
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
    '    Write-Host "[3/5] Configuring WinPE scratch space (${ScratchSpaceMB}MB)..." -ForegroundColor Cyan',
    '    try { dism /Image:"$MountDir" /Set-ScratchSpace:$ScratchSpaceMB | Out-Null } catch { Write-Warning "Scratch space configuration skipped: $_" }',
    '  }',
    '  if ((-not $SkipOsDllBridge) -and ($Edition -in @("Full","Both","FullAllInOne"))) {',
    '    $HostSys32 = Join-Path $env:SystemRoot "System32"',
    '    $WinpeSys32 = Join-Path $MountDir "Windows\\System32"',
    '    $BridgeDlls = @("mf.dll","mfplat.dll","mfreadwrite.dll","dxva2.dll","avrt.dll","d3dcompiler_47.dll","d3d11.dll","dxgi.dll","cryptui.dll","uiautomationcore.dll","winmm.dll")',
    '    $BridgedCount = 0',
    '    foreach ($bDll in $BridgeDlls) {',
    '      $srcDll = Join-Path $HostSys32 $bDll',
    '      $dstDll = Join-Path $WinpeSys32 $bDll',
    '      if ((Test-Path $srcDll) -and (-not (Test-Path $dstDll))) {',
    '        Copy-Item $srcDll -Destination $dstDll -Force -ErrorAction SilentlyContinue',
    '        if (Test-Path $dstDll) { $BridgedCount++ }',
    '      }',
    '    }',
    '    Write-Host "[3.5/5] Bridged $BridgedCount host WebView2 system DLLs into boot.wim System32." -ForegroundColor Cyan',
    '  }',
    '  if (![string]::IsNullOrWhiteSpace($DriverPath)) {',
    '    if (!(Test-Path $DriverPath)) { throw "DriverPath not found: $DriverPath" }',
    '    Write-Host "[4/5] Injecting offline storage/VMD/NVMe drivers from $DriverPath..." -ForegroundColor Cyan',
    '    dism /Image:"$MountDir" /Add-Driver /Driver:"$DriverPath" /Recurse',
    '  }',
    '  if ($AutoStart) {',
    '    $StartNet = Join-Path $MountDir "Windows\\System32\\startnet.cmd"',
    '    if (Test-Path $StartNet) {',
    '      $Line = if ($Edition -eq "LiteSingle") {',
    '        "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\DiskBadSectorScanner_WinPE_Lite.exe`""',
    '      } elseif ($Edition -eq "LiteDll") {',
    '        "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\Start_DiskSentinel_WinPE.cmd`" --lite"',
    '      } elseif ($Edition -eq "FullAllInOne") {',
    '        if (Test-Path (Join-Path $SourceDir "Start_DiskSentinel_WinPE_Full.cmd")) { "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\Start_DiskSentinel_WinPE_Full.cmd`"" } else { "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\Start_DiskSentinel_WinPE.cmd`" --full" }',
    '      } else {',
    '        "start `"`" `"%ProgramFiles%\\DiskBadSectorScanner_WinPE\\Start_DiskSentinel_WinPE.cmd`""',
    '      }',
    '      Add-Content -Path $StartNet -Value "`r`n$Line"',
    '      Write-Host "[4.5/5] Registered auto-launch in startnet.cmd ($Edition)" -ForegroundColor Green',
    '    }',
    '  }',
    '  Write-Host "[5/5] Committing boot.wim changes..." -ForegroundColor Cyan',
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

export function stageWinpeFullAllInOnePackage({ dryRun = false } = {}) {
  const distDir = path.join(rootDir, 'dist');
  if (!dryRun && (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'index.html')))) {
    execSync('npm run build', { cwd: rootDir, stdio: 'inherit' });
  }

  const allInOneDirName = `DiskBadSectorScanner-WinPE-Full-AllInOne-${versionTag}`;
  const outRoot = path.join(rootDir, 'dist-packages', allInOneDirName);

  if (fs.existsSync(outRoot)) {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(outRoot, { recursive: true });
  fs.mkdirSync(path.join(outRoot, 'WebView2Data'), { recursive: true });
  fs.mkdirSync(path.join(outRoot, 'Temp'), { recursive: true });

  // 1. Stage primary Full WinPE executable + emergency Lite fallback executable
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

  // 2. Stage all 6 static-CRT native C++ DLLs
  const stagedDlls = stageNativeCoreDlls(outRoot);

  // 3. Stage full Fixed Version WebView2 Runtime (complete Chromium + SwiftShader)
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

  // 4. Copy WebView2Loader.dll if emitted separately, plus frontend dist assets
  const loaderCandidates = [
    path.join(rootDir, 'src-tauri', 'target', 'release', 'WebView2Loader.dll'),
    path.join(rootDir, 'bin', 'winpe', 'WebView2Runtime', 'WebView2Loader.dll')
  ];
  for (const ldr of loaderCandidates) {
    if (fs.existsSync(ldr)) {
      fs.copyFileSync(ldr, path.join(outRoot, 'WebView2Loader.dll'));
      break;
    }
  }
  if (fs.existsSync(distDir)) {
    copyDirRecursive(distDir, path.join(outRoot, 'dist'));
  }

  // 5. Copy full MSVC C++ runtime redistributables for clean WinPE PE images
  const stagedVcDlls = [];
  if (!dryRun && process.platform === 'win32') {
    const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    for (const vcDll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'concrt140.dll']) {
      const srcVc = path.join(sys32, vcDll);
      const dstVc = path.join(outRoot, vcDll);
      if (fs.existsSync(srcVc)) {
        fs.copyFileSync(srcVc, dstVc);
        stagedVcDlls.push(vcDll);
      }
    }
  }

  // 6. Write Full-First launchers, boot.wim injector with OS-DLL bridge, and README
  const fullFirstCmd = buildWinpeLauncherCmd(
    'DiskBadSectorScanner_WinPE.exe',
    'DiskBadSectorScanner_WinPE_Lite.exe',
    { defaultMode: 'full-first' }
  );
  fs.writeFileSync(path.join(outRoot, 'Start_DiskSentinel_WinPE_Full.cmd'), fullFirstCmd, 'utf8');
  fs.writeFileSync(path.join(outRoot, 'Start_DiskSentinel_WinPE.cmd'), fullFirstCmd, 'utf8');
  fs.writeFileSync(
    path.join(outRoot, 'Inject_WinPE_BootWim.ps1'),
    buildWinpeDismlScript(allInOneDirName),
    'utf8'
  );
  fs.writeFileSync(
    path.join(outRoot, 'WINPE_FULL_ALLINONE_README.txt'),
    [
      `Disk Bad Sector Scanner ${versionTag} - WinPE Full All-in-One Edition (Complete Desktop Feature Parity)`,
      '========================================================================================================',
      'Designed for technicians who prioritize 100% Desktop Feature Parity over compact size:',
      '  - Launches the Full Tauri v2 + React + D3 + WebView2 Workstation UI directly in WinPE (Full-First)',
      '  - Includes complete Microsoft Edge WebView2 Fixed Runtime + SwiftShader VGA software WebGL/compositing',
      '  - Includes all 6 static-CRT (/MT) Pure-Creative C++ Native DLLs + MSVC C++ redistributables',
      '  - Includes DiskBadSectorScanner_WinPE_Lite.exe as automatic zero-dependency fallback',
      '',
      '1. Quick Launch on Live WinPE USB / Windows Recovery (WinRE) / Windows OS:',
      '   Double-click Start_DiskSentinel_WinPE_Full.cmd   (Starts Full WebView2 Edition directly)',
      '   Start_DiskSentinel_WinPE_Full.cmd --lite         (Force Ultra-Lightweight 4-8 MB Pure-Rust GUI)',
      '   Start_DiskSentinel_WinPE_Full.cmd --cli          (Headless batch JSON diagnostic audit)',
      '',
      '2. Integrate into custom WinPE boot.wim via DISM (Admin PowerShell on Windows 10/11):',
      '   .\\Inject_WinPE_BootWim.ps1 -BootWimPath "C:\\WinPE\\media\\sources\\boot.wim" -Edition FullAllInOne -ScratchSpaceMB 512 -AutoStart',
      '   (Automatically increases X: scratch space to 512MB and bridges mf.dll/mfplat.dll/dxva2.dll/d3d11.dll from your host Windows System32)',
      '',
      'Runtime Status at Staging Time:',
      `  - Full WinPE EXE   : ${stagedExe ? 'Included (DiskBadSectorScanner_WinPE.exe)' : 'Pending Windows build (run build-winpe.bat)'}`,
      `  - Lite Fallback    : ${stagedLiteExe ? 'Included (DiskBadSectorScanner_WinPE_Lite.exe)' : 'Pending Windows build (run build-winpe-lite.bat)'}`,
      `  - Native 6-DLLs    : ${stagedDlls.length}/${CORE_DLLS.length} staged`,
      `  - MSVC Runtime     : ${stagedVcDlls.length} DLLs staged`,
      `  - WebView2 Runtime : ${webviewFileCount > 0 ? `Bundled (${webviewFileCount} files)` : 'Not bundled (copy WebView2Runtime folder next to EXE)'}`,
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
    stagedVcDlls,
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
  if (mode === 'full' || mode === 'dual' || mode === 'all') {
    out.full = stageWinpePackage({ dryRun });
  }
  if (mode === 'full' || mode === 'full-allinone' || mode === 'allinone' || mode === 'all') {
    out.fullAllInOne = stageWinpeFullAllInOnePackage({ dryRun });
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
      console.log(`\n✅ Mode 3 (Dual Lite-First + Full) staged: ${path.relative(rootDir, res.full.outRoot)}`);
      console.log(`   - Full EXE staged   : ${res.full.stagedExe}`);
      console.log(`   - Lite EXE staged   : ${res.full.stagedLiteExe}`);
      console.log(`   - Native DLLs staged: ${res.full.stagedDlls.length}/${CORE_DLLS.length}`);
      console.log(`   - WebView2 files    : ${res.full.webviewFileCount}`);
    }
    if (res.fullAllInOne) {
      console.log(`\n✅ Mode 4 (Full All-in-One WinPE Edition) staged: ${path.relative(rootDir, res.fullAllInOne.outRoot)}`);
      console.log(`   - Full EXE staged   : ${res.fullAllInOne.stagedExe}`);
      console.log(`   - Lite Fallback     : ${res.fullAllInOne.stagedLiteExe}`);
      console.log(`   - Native DLLs staged: ${res.fullAllInOne.stagedDlls.length}/${CORE_DLLS.length}`);
      console.log(`   - WebView2 files    : ${res.fullAllInOne.webviewFileCount}`);
    }
  }
}
