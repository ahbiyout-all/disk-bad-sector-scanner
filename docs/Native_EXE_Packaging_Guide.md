# 🛡️ Disk Bad Sector Scanner - 네이티브 .exe & 인스톨러 패키징 가이드
**(Windows Native Executable & Unpacked Installer Packaging Architecture)**

본 문서는 **Disk Bad Sector Scanner (디스크 배드섹터 검사기)**를 순수 네이티브 윈도우 실행 파일(`.exe`) 및 폴더 풀림(Unpacked Multi-File) Windows 공식 인스톨러로 패키징하는 아키텍처와 절차를 안내합니다.

---

## 📌 개요 (Overview)

**Disk Bad Sector Scanner**는 웹 브라우저 샌드박스의 한계를 넘어 **물리 디스크 블록 장치(`\\.\PhysicalDriveX`) 직접 제어, OS 캐시 우회(Direct I/O), S.M.A.R.T. 하드웨어 텔레메트리 조회, 백그라운드 트레이 가디언**을 수행할 수 있도록 네이티브 윈도우 프로세스로 실행됩니다.

```
                  [ Disk Bad Sector Scanner Architecture ]
                                      │
        ┌─────────────────────────────┼─────────────────────────────┐
        │                             │                             │
[경로 1: Rust Host Binary]   [경로 2: Tauri v2 Native]    [경로 3: Inno Setup Installer]
 (src/native/rust/main.rs)       (src-tauri/)             (setup.iss + build.bat)
        │                             │                             │
   Cargo Build                 Tauri WebView2 Bundler        Inno Setup Compiler (ISCC)
        │                             │                             │
 DiskBadSectorScanner.exe   DiskBadSectorScanner.exe   DiskBadSectorScanner_Setup_v4.9.0.exe
        │                             │                             │
 6종 순수 창작 C ABI DLL 링크   Rust Direct FFI Bridge        Unpacked 설치 + 방화벽 자동구성
```

---

## 🚀 경로 1. Rust Cargo 기반 네이티브 바이너리 빌드 (`DiskBadSectorScanner.exe`)

Rust 툴체인이 설치된 환경에서 단 한 번의 명령어로 DLL과 단독 실행 바이너리를 동시에 빌드합니다.

```cmd
build-rust.bat
```

- 산출물: `bin\native\DiskBadSectorScanner.exe` 및 6종 순수 창작 DLL(`DiskSentinelNativeCore.dll`, `DiskSentinelForensics.dll`, `DiskSentinelPredictive.dll`, `DiskSentinelRecovery.dll`, `DiskSentinelDeepRecover.dll`, `DiskSentinelIntegrity.dll`)

---

## ⚡ 경로 2. Tauri v2 기반 WebView2 네이티브 데스크톱 패키징

```cmd
# 개발 모드 실시간 테스트
npm run tauri:dev

# 최종 릴리즈 네이티브 .exe 및 .msi 패키징
npm run tauri:build
```

---

## 📦 경로 3. Inno Setup 6 폴더 풀림(Unpacked Multi-File) 공식 인스톨러 (`build.bat`)

엔드유저 배포를 위한 Windows 공식 설치 프로그램(`Output\DiskBadSectorScanner_Setup_v4.9.0.exe`)을 생성합니다. *(포터블 ZIP 및 불필요한 문서는 인스톨러에 포함하지 않으며, GitHub Actions CI에서는 레거시 C# 스텁이 아닌 실제 Tauri v2 실행 파일 `src-tauri/target/release/DiskBadSectorScanner.exe`를 `bin\native\`에 스테이징해 패키징합니다.)*

```cmd
build.bat
```

### 인스톨러 주요 특징 및 실행 순서
1. **고유 AppId 및 설치 경로**: `{8E4C7A21-5B94-4F18-9D32-6A1E9C4F0B7D}` / `{autopf}\Disk Bad Sector Scanner`
2. **기존 앱 실행 중 강제 종료**: `taskkill /F /IM DiskBadSectorScanner.exe /T` (+ 레거시 바이너리)
3. **기존 설치 감지 분기**:
   - `[예]` 기존 버전 제거 후 깨끗한 재설치
   - `[아니오]` 기존 폴더에 덮어쓰기 설치
   - `[취소]` 설치 중단
4. **라이선스 선언**: Apache License 2.0 (`docs\LICENSE_KR.md`)
5. **Unpacked Multi-File 설치**: 런타임 필수 파일(`index.html`, `DiskBadSectorScanner.exe`, 6종 네이티브 DLL 바이너리)만 설치하고 문서/포터블/`.gitignore`/`aistudio` 제외
6. **바탕화면 바로가기(기본 체크) 및 설치 후 앱 실행**
7. **무인 설치(`/SILENT`, `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART`)** 및 Windows 프로그램 추가/제거 정식 등록
8. **방화벽 규칙 조용한 자동 등록**:
   - `Disk Bad Sector Scanner` (기본 앱 이름)
   - `Disk Bad Sector Scanner v{#AppVersion}` (버전 표기 앱 이름)

---

## 🛠️ 경로 4. C++ MSVC / MinGW 빌드 (`build-dll.bat`) 및 내장 `csc.exe` 폴백

```cmd
build-dll.bat
```
컴파일러 미설치 Windows 환경에서도 `build.bat`이 Windows 내장 `.NET csc.exe`를 이용해 `bin\native\DiskBadSectorScanner.exe`를 자동 생성합니다.

---

## 🧩 경로 5. WinPE 전용 스탠드얼론 · Full All-in-One & 초경량 Lite 에디션 (`build-winpe-lite.bat`, `build-winpe.bat`, `package-winpe.mjs`)

시스템 Edge WebView2나 MSVC 재배포 패키지가 없는 Windows PE(`X:\`) 복구 환경에서도 즉시 실행할 수 있는 **4가지 WinPE 배포 패키지(Mode 1 ~ Mode 4)**를 생성합니다.

```cmd
:: 초경량 Pure-Rust Native GUI (Mode 1 단일 EXE / Mode 2 Lite+6DLL)
build-winpe-lite.bat

:: Dual (Mode 3) + Full All-in-One (Mode 4) 패키지 및 전체(Mode 1~4) 동시 스테이징
build-winpe.bat
node scripts/package-winpe.mjs --edition=all
```

- **Mode 1 (`DiskBadSectorScanner_WinPE_Lite.exe`, 목표 4~8 MB)**: WebView2·외부 DLL 없이 Pure-Rust `egui` CPU 소프트웨어 래스터라이저 + Win32 `StretchDIBits`로 기본 VGA(`800×600` 등) 화면에서도 단독 구동됩니다. 다중 드라이브 CJK 폰트 탐색, `WM_DEVICECHANGE` 실시간 USB 핫플러그, `drvload <.inf>`·`_logs` USB 저장·커널 `Offline`/`Read-Only` 속성 제어를 내장합니다.
- **Mode 2 (`Lite EXE + 6-DLL`)**: `DiskBadSectorScanner_WinPE_Lite.exe`와 `/MT`(MSVC)·`-static`(MinGW) 정적 CRT 6종 네이티브 DLL을 함께 배치해 가속하며, DLL 제거 시 순수 Rust 코어로 자동 폴백합니다.
- **Mode 3 (`Dual Lite-First + Full 에디션`)**: `src-tauri/tauri.winpe.conf.json` (`--no-sandbox`, `minWidth: 760 / minHeight: 540`) + 동봉 `WebView2Runtime` + 쓰기 전용 `WebView2Data` + `DiskBadSectorScanner_WinPE_Lite.exe` + `Start_DiskSentinel_WinPE.cmd`(비-`X:` `TEMP`/`TMP` USB 리다이렉션, `X:` 부팅 시 **`Lite-First` 기본 실행** 후 `--full` 또는 앱 내 버튼으로 WebView2 전환, `--lite`/`--cli`/`--check` 진단 및 Full 비정상 종료 시 자동 Lite 폴백)를 생성합니다.
- **Mode 4 (`Full All-in-One WinPE 에디션 — 용량 제약 없이 전체 데스크톱 기능 탑재`)**: **`DiskBadSectorScanner-WinPE-Full-AllInOne-v4.9.0/`** (`npm run package:winpe-full`) 패키지는 `DiskBadSectorScanner_WinPE.exe` **Full WebView2-First 기본 실행**(`Start_DiskSentinel_WinPE_Full.cmd` + `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`), Microsoft Edge WebView2 Fixed Runtime 전체 번들, MSVC C++ 런타임(`vcruntime140*`/`msvcp140`/`concrt140`), 6종 정적 CRT 네이티브 DLL 및 비상용 `DiskBadSectorScanner_WinPE_Lite.exe` 자동 폴백을 모두 포함하여 WinPE에서도 데스크톱의 모든 진단·복구 기능을 그대로 구동합니다.
- **`boot.wim` 자동 통합**: 동봉된 `Inject_WinPE_BootWim.ps1 -Edition FullAllInOne|Full|LiteSingle|LiteDll|Both -ScratchSpaceMB 512 -DriverPath C:\WinPE_Drivers -AutoStart` (DISM 마운트·`FullAllInOne` 512MB 스크래치 자동 확장·호스트 Windows `System32` WebView2 지원 DLL `mfplat.dll`/`d3d11.dll` 브릿지·스토리지/RAID/NVMe `.inf` 드라이버 일괄 주입·`startnet.cmd` 등록·언마운트 커밋)로 부팅 이미지에 원클릭 탑재할 수 있습니다.
- **GitHub Actions 통합 배포 (`.github/workflows/tauri-desktop.yml`)**: CI 파이프라인은 `--no-bundle`로 중복 NSIS/MSI 생성을 생략하고, 실제 Tauri v2 실행 파일 + `/MD` 6-DLL(Desktop) 및 WebView2 Runtime 포함 WinPE를 스테이징하여 **필수 4종 패키지**(`DiskBadSectorScanner_Setup_v4.9.0.exe`, `DiskBadSectorScanner-Desktop-Portable-v4.9.0-x64.zip`, `DiskBadSectorScanner-WinPE-Full-AllInOne-v4.9.0-x64.zip`, `DiskBadSectorScanner-WinPE-Lite-v4.9.0-x64.zip`)만 릴리스합니다.


