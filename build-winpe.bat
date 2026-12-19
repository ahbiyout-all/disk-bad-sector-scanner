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
if not errorlevel 1 goto CARGO_READY
if exist "%USERPROFILE%\.cargo\bin\cargo.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
:CARGO_READY
where cargo >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Rust toolchain ^(cargo^) is required.
    exit /b 1
)

for /f "delims=" %%v in ('node -p "require('./package.json').version"') do set "APP_VERSION=%%v"
if "%APP_VERSION%"=="" set "APP_VERSION=4.7.1"

echo [STEP 1/5] Verifying TypeScript ^& Building Vite UI (v%APP_VERSION%)...
call npm run lint
if errorlevel 1 exit /b 1
call npm run build
if errorlevel 1 exit /b 1

echo [STEP 2/5] Compiling 6 Native C++ DLLs with Static CRT for WinPE (/MT / -static)...
call build-dll.bat --winpe --no-pause
if errorlevel 1 exit /b 1

echo [STEP 3/5] Preparing Fixed Version WebView2 Runtime for WinPE...
call node scripts/package-winpe.mjs --prepare-webview2
if errorlevel 1 exit /b 1

echo [STEP 4/5] Building Tauri v2 WinPE Standalone Executable...
call npm run tauri:build:winpe
if errorlevel 1 exit /b 1

echo [STEP 5/5] Staging Self-Contained WinPE Recovery Package...
call node scripts/package-winpe.mjs "%APP_VERSION%"
if errorlevel 1 exit /b 1

echo.
echo ===================================================================
echo   WINPE STANDALONE & ALL-IN-ONE FULL BUILDS READY:
echo     dist-packages\DiskBadSectorScanner-WinPE-v%APP_VERSION%\
echo     dist-packages\DiskBadSectorScanner-WinPE-Full-AllInOne-v%APP_VERSION%\
echo   Run Start_DiskSentinel_WinPE_Full.cmd for Full Desktop Features in WinPE.
echo ===================================================================
if /i not "%~1"=="--no-pause" pause
exit /b 0
