@echo off
setlocal enabledelayedexpansion

echo ===================================================================
echo   Disk Bad Sector Scanner - WinPE Lite Edition Builder (x64)
echo   Mode 1: Single Static EXE (4-8 MB, Zero WebView2 / Zero DLL)
echo   Mode 2: WinPE Lite EXE + 6 Static-CRT Native C++ DLLs
echo   Mode 3: Coexistence inside Full WinPE Package
echo ===================================================================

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
if "%APP_VERSION%"=="" set "APP_VERSION=4.7.0"

echo [STEP 1/3] Compiling Pure-Rust Native WinPE Lite GUI ^(v%APP_VERSION%^)...
cargo build --release --manifest-path src/native/winpe-lite/Cargo.toml
if errorlevel 1 exit /b 1

echo [STEP 2/3] Compiling 6 Native C++ DLLs with Static CRT ^(/MT / -static^)...
call build-dll.bat --winpe --no-pause
if errorlevel 1 exit /b 1

set "EDITION_MODE=lite"
if /i "%~1"=="--all" set "EDITION_MODE=all"
if /i "%~2"=="--all" set "EDITION_MODE=all"

echo [STEP 3/3] Staging WinPE Lite Packages ^(--edition=%EDITION_MODE%^)...
call node scripts/package-winpe.mjs --edition=%EDITION_MODE% "%APP_VERSION%"
if errorlevel 1 exit /b 1

echo.
echo ===================================================================
echo   WINPE LITE BUILD READY:
echo     Mode 1 ^(Single EXE^): dist-packages\DiskBadSectorScanner-WinPE-Lite-Single-v%APP_VERSION%\
echo     Mode 2 ^(Lite+6DLL^) : dist-packages\DiskBadSectorScanner-WinPE-Lite-v%APP_VERSION%\
echo ===================================================================
if /i not "%~1"=="--no-pause" if /i not "%~2"=="--no-pause" pause
exit /b 0
