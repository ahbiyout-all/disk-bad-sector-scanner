@echo off
REM ===================================================================
REM Disk Bad Sector Scanner - Native Core DLL & Host Compilation Script
REM Builds: DiskSentinelNativeCore.dll, DiskSentinelForensics.dll, DiskSentinelPredictive.dll, DiskSentinelRecovery.dll, DiskSentinelDeepRecover.dll, DiskSentinelIntegrity.dll & DiskBadSectorScanner.exe
REM Target: Windows x64 / ARM64
REM Author: AhBiYout (CISNet)
REM Repository: https://github.com/AhBiYout-all/disk-bad-sector-scanner
REM ===================================================================

echo ===================================================================
echo   Disk Bad Sector Scanner - Native C++ Core DLL Builder
echo ===================================================================

SET OUTPUT_DIR=bin\native
if not exist "%OUTPUT_DIR%" mkdir "%OUTPUT_DIR%"

SET NO_PAUSE=0
SET WINPE_STATIC=0
for %%A in (%*) do (
    if /i "%%~A"=="--no-pause" SET NO_PAUSE=1
    if /i "%%~A"=="--winpe" SET WINPE_STATIC=1
    if /i "%%~A"=="--static-crt" SET WINPE_STATIC=1
)

SET MSVC_CRT=/MD
SET MINGW_STATIC_FLAGS=
if "%WINPE_STATIC%"=="1" (
    SET MSVC_CRT=/MT
    SET MINGW_STATIC_FLAGS=-static -static-libgcc -static-libstdc++
    echo [MODE] WinPE Zero-Dependency Static CRT Linkage enabled ^(MSVC /MT, MinGW -static^)
)

echo [STEP 1] Detecting C++ Compiler Environment (MSVC / MinGW-GCC)...

rem Check for Microsoft Visual C++ Compiler
where cl.exe >nul 2>&1
if %ERRORLEVEL% EQU 0 goto COMPILE_MSVC

rem Attempt automatic MSVC x64 initialization via vswhere if installed
set "VSWHERE_EXE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if exist "%VSWHERE_EXE%" (
    for /f "usebackq delims=" %%i in (`"%VSWHERE_EXE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do (
        if exist "%%i\VC\Auxiliary\Build\vcvars64.bat" (
            call "%%i\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
        )
    )
)
where cl.exe >nul 2>&1
if %ERRORLEVEL% EQU 0 goto COMPILE_MSVC

rem Check for MinGW 64-bit Compiler
where g++.exe >nul 2>&1
if %ERRORLEVEL% EQU 0 goto COMPILE_MINGW

echo [WARNING] Neither MSVC (cl.exe) nor MinGW (g++.exe) was found in current PATH.
echo.
echo Please run this script from:
echo   1. 'x64 Native Tools Command Prompt for VS 2022/2019', OR
echo   2. Ensure MinGW-w64 (g++) is installed and added to PATH.
echo.
if /i "%1"=="--no-pause" exit /b 1
pause
exit /b 1

:COMPILE_MSVC
echo -^> MSVC compiler detected. Compiling DiskSentinelNativeCore.dll (x64 Release)...
cl.exe /O2 /LD %MSVC_CRT% /EHsc /W4 /D_WIN32 /DDISKSENTINEL_EXPORTS ^
    src\native\DiskSentinelEngine.cpp ^
    /Fe"%OUTPUT_DIR%\DiskSentinelNativeCore.dll" ^
    /Fo"%OUTPUT_DIR%\DiskSentinelEngine.obj"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MSVC Core DLL Compilation failed!
    if /i "%1"=="--no-pause" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MSVC compiler: Compiling Pure Creative DiskSentinelForensics.dll (x64 Release)...
cl.exe /O2 /LD %MSVC_CRT% /EHsc /W4 /D_WIN32 /DDSF_EXPORTS ^
    src\native\DiskSentinelForensics.cpp ^
    /Fe"%OUTPUT_DIR%\DiskSentinelForensics.dll" ^
    /Fo"%OUTPUT_DIR%\DiskSentinelForensics.obj"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MSVC Forensics DLL Compilation failed!
    if /i "%1"=="--no-pause" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MSVC compiler: Compiling Pure Creative DiskSentinelPredictive.dll (x64 Release)...
cl.exe /O2 /LD %MSVC_CRT% /EHsc /W4 /D_WIN32 /DDSP_EXPORTS ^
    src\native\DiskSentinelPredictive.cpp ^
    /Fe"%OUTPUT_DIR%\DiskSentinelPredictive.dll" ^
    /Fo"%OUTPUT_DIR%\DiskSentinelPredictive.obj"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MSVC Predictive DLL Compilation failed!
    if /i "%1"=="--no-pause" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MSVC compiler: Compiling Pure Creative DiskSentinelRecovery.dll (x64 Release)...
cl.exe /O2 /LD %MSVC_CRT% /EHsc /W4 /D_WIN32 /DDSR_EXPORTS ^
    src\native\DiskSentinelRecovery.cpp ^
    /Fe"%OUTPUT_DIR%\DiskSentinelRecovery.dll" ^
    /Fo"%OUTPUT_DIR%\DiskSentinelRecovery.obj"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MSVC Recovery DLL Compilation failed!
    if /i "%1"=="--no-pause" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MSVC compiler: Compiling Pure Creative DiskSentinelIntegrity.dll (x64 Release)...
cl.exe /O2 /LD %MSVC_CRT% /EHsc /W4 /D_WIN32 /DDSI_EXPORTS ^
    src\native\DiskSentinelIntegrity.cpp ^
    /Fe"%OUTPUT_DIR%\DiskSentinelIntegrity.dll" ^
    /Fo"%OUTPUT_DIR%\DiskSentinelIntegrity.obj"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MSVC Integrity DLL Compilation failed!
    if /i "%1"=="--no-pause" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MSVC compiler: Compiling Pure Creative DiskSentinelDeepRecover.dll (x64 C++17 Release)...
cl.exe /O2 /LD %MSVC_CRT% /EHsc /W4 /std:c++17 /D_WIN32 /DDSDR_EXPORTS ^
    src\native\DiskSentinelDeepRecover.cpp ^
    /Fe"%OUTPUT_DIR%\DiskSentinelDeepRecover.dll" ^
    /Fo"%OUTPUT_DIR%\DiskSentinelDeepRecover.obj"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MSVC DeepRecover DLL Compilation failed!
    if /i "%1"=="--no-pause" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

if exist "src\native\DiskSentinelLauncher.cpp" (
    echo -^> MSVC: Compiling native desktop host DiskBadSectorScanner.exe...
    cl.exe /O2 %MSVC_CRT% /EHsc /D_WIN32 src\native\DiskSentinelLauncher.cpp ^
        /Fe"%OUTPUT_DIR%\DiskBadSectorScanner.exe" ^
        /Fo"%OUTPUT_DIR%\DiskSentinelLauncher.obj" ^
        user32.lib shell32.lib advapi32.lib >nul 2>&1
)
goto COMPILE_SUCCESS

:COMPILE_MINGW
echo -^> MinGW G++ compiler detected. Compiling DiskSentinelNativeCore.dll (x64 Release)...
g++.exe -O3 -shared -m64 %MINGW_STATIC_FLAGS% -DDISKSENTINEL_EXPORTS -D_WIN32 ^
    src/native/DiskSentinelEngine.cpp ^
    -o "%OUTPUT_DIR%/DiskSentinelNativeCore.dll" ^
    -Wl,--out-implib,"%OUTPUT_DIR%/libDiskSentinelNativeCore.a"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MinGW Core DLL Compilation failed!
    if "%NO_PAUSE%"=="1" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MinGW G++: Compiling Pure Creative DiskSentinelForensics.dll (x64 Release)...
g++.exe -O3 -shared -m64 %MINGW_STATIC_FLAGS% -DDSF_EXPORTS -D_WIN32 ^
    src/native/DiskSentinelForensics.cpp ^
    -o "%OUTPUT_DIR%/DiskSentinelForensics.dll" ^
    -Wl,--out-implib,"%OUTPUT_DIR%/libDiskSentinelForensics.a"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MinGW Forensics DLL Compilation failed!
    if "%NO_PAUSE%"=="1" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MinGW G++: Compiling Pure Creative DiskSentinelPredictive.dll (x64 Release)...
g++.exe -O3 -shared -m64 %MINGW_STATIC_FLAGS% -DDSP_EXPORTS -D_WIN32 ^
    src/native/DiskSentinelPredictive.cpp ^
    -o "%OUTPUT_DIR%/DiskSentinelPredictive.dll" ^
    -Wl,--out-implib,"%OUTPUT_DIR%/libDiskSentinelPredictive.a"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MinGW Predictive DLL Compilation failed!
    if "%NO_PAUSE%"=="1" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MinGW G++: Compiling Pure Creative DiskSentinelRecovery.dll (x64 Release)...
g++.exe -O3 -shared -m64 %MINGW_STATIC_FLAGS% -DDSR_EXPORTS -D_WIN32 ^
    src/native/DiskSentinelRecovery.cpp ^
    -o "%OUTPUT_DIR%/DiskSentinelRecovery.dll" ^
    -Wl,--out-implib,"%OUTPUT_DIR%/libDiskSentinelRecovery.a"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MinGW Recovery DLL Compilation failed!
    if "%NO_PAUSE%"=="1" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MinGW G++: Compiling Pure Creative DiskSentinelIntegrity.dll (x64 Release)...
g++.exe -O3 -shared -m64 %MINGW_STATIC_FLAGS% -DDSI_EXPORTS -D_WIN32 ^
    src/native/DiskSentinelIntegrity.cpp ^
    -o "%OUTPUT_DIR%/DiskSentinelIntegrity.dll" ^
    -Wl,--out-implib,"%OUTPUT_DIR%/libDiskSentinelIntegrity.a"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MinGW Integrity DLL Compilation failed!
    if "%NO_PAUSE%"=="1" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

echo -^> MinGW G++: Compiling Pure Creative DiskSentinelDeepRecover.dll (x64 C++17 Release)...
g++.exe -std=c++17 -O3 -shared -m64 %MINGW_STATIC_FLAGS% -DDSDR_EXPORTS -D_WIN32 ^
    src/native/DiskSentinelDeepRecover.cpp ^
    -o "%OUTPUT_DIR%/DiskSentinelDeepRecover.dll" ^
    -Wl,--out-implib,"%OUTPUT_DIR%/libDiskSentinelDeepRecover.a"

if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] MinGW DeepRecover DLL Compilation failed!
    if "%NO_PAUSE%"=="1" exit /b %ERRORLEVEL%
    pause
    exit /b %ERRORLEVEL%
)

if exist "src\native\DiskSentinelLauncher.cpp" (
    echo -^> MinGW: Compiling native desktop host DiskBadSectorScanner.exe...
    g++.exe -O3 -m64 -mwindows %MINGW_STATIC_FLAGS% src/native/DiskSentinelLauncher.cpp ^
        -o "%OUTPUT_DIR%/DiskBadSectorScanner.exe" -lshell32 -luser32 -ladvapi32 >nul 2>&1
)

:COMPILE_SUCCESS
echo.
echo ===================================================================
echo   BUILD SUCCESSFUL:
echo     - %OUTPUT_DIR%\DiskSentinelNativeCore.dll
echo     - %OUTPUT_DIR%\DiskSentinelForensics.dll
echo     - %OUTPUT_DIR%\DiskSentinelPredictive.dll
echo     - %OUTPUT_DIR%\DiskSentinelRecovery.dll
echo     - %OUTPUT_DIR%\DiskSentinelDeepRecover.dll
echo     - %OUTPUT_DIR%\DiskSentinelIntegrity.dll
echo ===================================================================

if "%NO_PAUSE%"=="1" goto EXIT_NOW
pause

:EXIT_NOW
exit /b 0
