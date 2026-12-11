@echo off
setlocal enabledelayedexpansion

echo ===================================================================
echo   Disk Bad Sector Scanner - WinPE Standalone Edition Builder (x64)
echo ===================================================================

:: 1. Verify Node.js & Cargo
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is required.
    exit /b 1
)
where cargo >nul 2>&1
if errorlevel 1 (
    if exist "%USERPROFILE%\.cargo\bin\cargo.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
)
where cargo >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Rust toolchain ^(cargo^) is required.
    exit /b 1
)

for /f "delims=" %%v in ('node -p "require('./package.json').version"') do set "APP_VERSION=%%v"
if "%APP_VERSION%"=="" set "APP_VERSION=4.6.9"

echo [STEP 1/5] Verifying TypeScript & Building Vite UI (v%APP_VERSION%)...
call npm run lint
if errorlevel 1 exit /b 1
call npm run build
if errorlevel 1 exit /b 1

echo [STEP 2/5] Compiling 6 Native C++ DLLs with Static CRT for WinPE (/MT / -static)...
call build-dll.bat --winpe --no-pause
if errorlevel 1 exit /b 1

echo [STEP 3/5] Preparing Fixed Version WebView2 Runtime for WinPE...
if not exist "bin\winpe\WebView2Runtime\msedgewebview2.exe" (
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$dest = 'bin\winpe\WebView2Runtime'; New-Item -ItemType Directory -Force -Path $dest | Out-Null; " ^
      "$bases = @(\"${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application\", \"$env:ProgramFiles\Microsoft\EdgeWebView\Application\"); " ^
      "$found = $null; foreach ($b in $bases) { if (Test-Path $b) { $found = Get-ChildItem $b -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'msedgewebview2.exe') } | Sort-Object Name -Descending | Select-Object -First 1; if ($found) { break } } }; " ^
      "if ($found) { Write-Host \"Copying WebView2 Fixed Runtime ($($found.Name)) for offline WinPE...\"; robocopy $found.FullName $dest /E /NFL /NDL /NJH /NJS | Out-Null } else { Write-Warning 'Local EdgeWebView2 Runtime not found. Download Microsoft Edge WebView2 Fixed Version Runtime and extract into bin\winpe\WebView2Runtime.' }"
)

echo [STEP 4/5] Building Tauri v2 WinPE Standalone Executable...
set "RUSTFLAGS=-C target-feature=+crt-static"
call npm run tauri:build:winpe
if errorlevel 1 (
    echo [WARN] Static CRT Rust build failed; retrying standard CRT + VC runtime staging...
    set "RUSTFLAGS="
    call npm run tauri:build:winpe
    if errorlevel 1 exit /b 1
)

echo [STEP 5/5] Staging Self-Contained WinPE Recovery Package...
call node scripts/package-winpe.mjs "%APP_VERSION%"
if errorlevel 1 exit /b 1

:: Ensure VC runtime fallback DLLs are copied into WinPE package if dynamically linked
powershell -NoProfile -Command ^
  "$out = \"dist-packages\DiskBadSectorScanner-WinPE-v%APP_VERSION%\"; " ^
  "foreach ($dll in @('vcruntime140.dll','vcruntime140_1.dll','msvcp140.dll')) { " ^
  "  $src = Join-Path $env:SystemRoot \"System32\$dll\"; " ^
  "  if ((Test-Path $src) -and !(Test-Path (Join-Path $out $dll))) { Copy-Item $src (Join-Path $out $dll) -Force } " ^
  "}"

echo.
echo ===================================================================
echo   WINPE STANDALONE BUILD READY:
echo     dist-packages\DiskBadSectorScanner-WinPE-v%APP_VERSION%\
echo   Run Start_DiskSentinel_WinPE.cmd in any Windows PE USB/RAM session!
echo ===================================================================
if /i not "%1"=="--no-pause" pause
exit /b 0
