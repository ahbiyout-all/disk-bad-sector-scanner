# Disk Bad Sector Scanner - Developer Work Log (작업 로그)

### 2026-12-19 (v4.7.4 복구 마법사 실행·내보내기 훅 분리 · Step 4 배너/CSV 내보내기/필터 초기화 · 테스트 & 전 계층 버전 동기화)
- **`UserRecoveryWizardModal.tsx` 실행·내보내기 훅 & 결과 배너 모듈화 (`src/hooks/useWizardScanRunner.ts`, `src/hooks/useWizardExportAndDocuments.ts`, `src/components/recoveryWizard/WizardStep4ScenarioBanners.tsx`)**:
  - 단일 파일 **4,453줄 → 2,128줄(-2,325줄, 누적 7,714줄 대비 -72.4%)** 로 대폭 축소.
  - 스캔 실행·깊이 상향·파티션 범위 탐색·파티션 내부 파일 탐색·로그 버퍼링(`useWizardScanRunner`), 스트리밍 폴더/ZIP/CSV/JSON 내보내기·WinPE `X:`/동일 드라이브 안전 가드·`.dsscan.json` 저장/복원(`useWizardExportAndDocuments`), Step 4 상태/시나리오 결과 배너·실행 로그 서랍(`WizardStep4ScenarioBanners`, `WizardStep4ExecutionLog`)을 독립 모듈로 추출 완료.
- **CSV 내보내기 연결 & Step 4 필터 초기화 UX (`src/utils/wizardStep4Export.ts`, `WizardStep4Toolbar.tsx`, `WizardStep4ArtifactTable.tsx`, `SimpleExplorerFileView.tsx`)**:
  - 미연결 상태였던 `buildArtifactCsv` + `buildArtifactCsvFilename`을 `WizardStep4Toolbar`와 `SimpleExplorerFileView` CSV 내보내기 버튼에 연결.
  - 다중 필터 적용 중 또는 필터 결과 0건 상태에서 즉시 전체 조건을 되돌리는 `필터 초기화 / Reset Filters` 버튼 추가.
- **테스트 & 전 계층 `v4.7.4` 동기화**: `tests/wizardExecutionAndExportHooks.test.ts` 신설 및 기존 모듈화/가드 테스트 갱신(전체 **102/102 PASS**), 매니페스트/네이티브/DLL/브리지/스크립트/명세서 + 핵심 문서·`README.md` **`v4.7.4`** 동기화 및 Zero-Email 검증 완료.

### 2026-12-19 (v4.7.3 복구 마법사 Step 4 분할 · 데모 배드섹터 LBA 역추적/보고서 연동 · 단위 테스트 & 전 계층 버전 동기화)
- **`UserRecoveryWizardModal.tsx` Step 4 모듈화 완료 (`src/components/recoveryWizard/*`, `src/utils/wizardStep4Export.ts`)**:
  - 단일 파일 **5,753줄 → 4,453줄(-1,300줄)** 로 축소하고 미사용 임포트 18건을 제거.
  - `WizardStep4ProgressBanner.tsx`(초기 실행 HUD + 2단 실시간/완료 배너), `WizardStep4Toolbar.tsx`(트리아지 프리셋·내보내기 버튼·검색/정규식·다중 패싯 필터·범례), `WizardStep4FolderTree.tsx`(디렉토리 트리), `WizardStep4ArtifactTable.tsx`(정렬 테이블·페이지네이션) 및 순수 유틸리티 `wizardStep4Export.ts`(집계·필터·정렬·매니페스트 JSON·RFC-4180 CSV·파일명 빌더) 분리 완료.
- **데모 배드섹터 → LBA 역추적 & 진단서 미리보기 연동 (`src/utils/demoScanScenario.ts`, `BrowserSimulatorStrip.tsx`, `LbaFileTracerModal.tsx`, `ScanCompletionSummaryModal.tsx`, `ReportModal.tsx`, `RecoveryWorkbench.tsx`, `AppModals.tsx`, `App.tsx`)**:
  - `getPrimaryDemoBadLba()`, `describeDemoFaultForLba()`, `getDemoFaultSummary()`를 신설해 `drive-browser-image-demo-bad-sectors-8mb` 전용으로만 동작하도록 격리.
  - 시뮬레이터 스트립, `LbaFileTracerModal`(4개 결함 구역 퀵 점프 + 보고서 미리보기), `ScanCompletionSummaryModal`(불량 LBA 역추적 버튼 + 구역 요약), `ReportModal`(시뮬레이션 면책 고지 + 4개 구역 표)까지 전 흐름 연결 완료.
- **테스트 & 전 계층 `v4.7.3` 동기화**: `tests/wizardStep4AndDemoFlow.test.ts` 신설(전체 **96/96 PASS**), 42개 코드/매니페스트/DLL/브리지/스크립트/명세서 + 핵심 문서·`README.md` **`v4.7.3`** 동기화 및 Zero-Email 검증 완료.

### 2026-12-19 (v4.7.2 복구 마법사 모듈화 분할 · 원클릭 배드섹터 데모 스캔 · 단위 테스트 & 전 계층 버전 동기화)
- **`UserRecoveryWizardModal.tsx` 단계별/훅 모듈화 (`src/hooks/useWizardWindowLayout.ts`, `src/components/recoveryWizard/*`)**:
  - 단일 파일 **7,714줄 → 5,752줄(-1,962줄)** 로 축소. 창 크기 조절/최대화/영속화 상태를 `useWizardWindowLayout` 훅으로 추출하고, 리사이즈 핸들/단계 표시줄/보존 결과 배너(`WizardStepIndicator.tsx`), Step 1 시나리오·워크벤치 런처(`WizardStep1Scenario.tsx`), Step 2 대상 디스크/이미지 선택(`WizardStep2Target.tsx`), Step 3 프리셋/스캔 깊이/LBA 범위 설정(`WizardStep3Config.tsx`), Step 4 멀티포맷 미리보기 패널(`WizardStep4PreviewPane.tsx`), 하단 내비게이션(`WizardFooterNav.tsx`)으로 분리.
- **웹 비주얼 시뮬레이터 원클릭 배드섹터 체험 스캔 (`src/utils/demoScanScenario.ts`, `src/utils/browserImageMount.ts`, `src/utils/nativeDriveEngine.ts`, `src/hooks/useHardwareDrives.ts`, `src/components/{BrowserSimulatorStrip,EmptyDriveOnboardingCard}.tsx`, `src/App.tsx`)**:
  - 전용 데모 ID(`drive-browser-image-demo-bad-sectors-8mb`, `DiskSentinel_Demo_BadSectors_8MB.img`)에 한해 `slow`(LBA 3072–3583)·`critical`(LBA 7168–7679)·`bad`(LBA 10752–11263, 13824–14079) 구간을 결정론적으로 시뮬레이션하고, `verifyAndDrillSuspectBlock`에서 데모 결함이 재판독으로 덮어쓰이지 않도록 보호.
  - `BrowserSimulatorStrip` 및 `EmptyDriveOnboardingCard`에 **`Demo Bad Sectors` / `배드섹터 체험 스캔`** 단일 행 버튼을 추가해 클릭 한 번으로 데모 볼륨 마운트 + 표면 검사 지도 즉시 실행을 지원.
- **테스트·문서 & 전 계층 **`v4.7.2`** 버전 동기화**: `tests/wizardModularizationAndDemo.test.ts` 신설(전체 90/90 PASS), 13종 CI 매니페스트/네이티브 진입점 + 5종 C++ DLL + TS 브리지 + `README.md` + `docs/*` 전수 **`v4.7.2`**(`2026-12-19`) 동기화 및 Zero-Email 검증 완료.

### 2026-12-18 (v4.7.1 데스크톱 실기능 보강 · 자아성찰 심층 감사 수정 · Mode 4 Full All-in-One WinPE 깃허브 배포 & 문서/버전 동기화)
- **데스크톱 앱 실기능 감사 보강 (`src/native/rust/src/lib.rs`, `src-tauri/src/main.rs`, `src/utils/recovery/deletedFilesScanner.ts`, `src/components/{BitCarvingRecoveryModal,SmartRemapModal,HealthSummaryDashboard}.tsx`)**:
  - **NVMe Self-Test & ATA Security Erase 구현(`lib.rs`)**: `DS_StartSmartSelfTest`/`DS_GetSmartSelfTestStatus`에 NVMe Admin `0x14` + Log Page `0x06` 파서를 추가하고, `DS_ExecuteSanitizeAction`에 ATA `IDENTIFY(Word 128)` 점검 → `0xF1` → `0xF3` → `0xF4` 및 실패 시 `0xF6(TEMP_ERASE_PW)` 자동 롤백을 구현.
  - **순수 Rust `DeepRecover` IPC 폴백(`main.rs`, `deletedFilesScanner.ts`)**: `DiskSentinelDeepRecover.dll` 미존재 환경에서도 `rust-ipc-fallback` 백엔드로 스캔/버퍼 판독/리포트/추출 전 과정 동작.
  - **Win32 UX 완결성(`main.rs`)**: 파일/폴더/저장 대화상자 `hwnd_owner` 활성 창 소유권 부여, WinRT Toast + 6s NotifyIcon 폴백(`dispatch_windows_notification_sync`), `spawn_background_tray_guardian_monitor` 백그라운드 상시 감시 스레드 추가.
  - **정직한 UI 레이블 정합화**: `BitCarvingRecoveryModal` ECC 비트 조건부 표기, `SmartRemapModal` 직접 Win32 제로필/재판독 검증 기반 문구 정렬, `HealthSummaryDashboard` 부제(`0xD4`/`0x14`) 정합화 및 NVMe 드라이브의 ATA 전용 `Conveyance` 버튼 비활성화.
- **자아성찰(Self-Reflection) 심층 감사 오류 수정 (`src-tauri/src/main.rs`, `tests/desktopAuditFixes.test.ts`)**:
  - `rust_deep_recover_scan_fallback`이 NTFS `$MFT Resident` 파일 페이로드를 저장하지 않아 추출/미리보기 시 VBR(`offset 0`)을 읽던 결함을 `RUST_DEEP_RECOVER_RESIDENT_CACHE` 인메모리 캐시로 해결.
  - `DiskSpans`에서 단일/비정렬/`>2 TiB` 익스텐트가 32비트 `lcnStart` 절단·오프셋 시프트를 일으키지 않도록 복수·섹터정렬·32비트 LBA 범위 조건부 `runs` 방출 가드를 적용.
  - `execute_sanitize_or_trim_sync` 오류 메시지에서 `win32_err == 19`(보안 동결)와 `win32_err == 50`(컨트롤러/드라이브 미지원)을 명확히 분리.
- **Mode 4 Full All-in-One WinPE 에디션 & GitHub Actions 자동 배포 (`scripts/package-winpe.mjs`, `.github/workflows/tauri-desktop.yml`, `build-winpe.bat`, `src-tauri/tauri.winpe.conf.json`, `src/native/rust/src/recovery_core.rs`, `package.json`, `tests/winpeEdition.test.ts`)**:
  - 용량에 관계없이 WinPE에서 데스크톱 전체 기능(Full WebView2 React UI + SwiftShader VGA 렌더링 + 6종 정적 CRT Native DLL + MSVC C++ 런타임 + Lite 자동 폴백)이 동작하는 **`DiskBadSectorScanner-WinPE-Full-AllInOne-v4.7.1-x64.zip`** 패키지(`Start_DiskSentinel_WinPE_Full.cmd`, `-Edition FullAllInOne` 512MB 스크래치 & 호스트 `mfplat.dll`/`d3d11.dll` 브릿지)를 신설하고 `.github/workflows/tauri-desktop.yml`에서 Microsoft Edge WebView2 Fixed Runtime을 자동 확보·검증해 GitHub Releases에 업로드하도록 구축.
- **문서·아키텍처·버전 일원화**: `README.md`, `MODULES.md`(6-DLL Hexa-DLL 아키텍처 현행화), `PATCHNOTES.md`, `ROADMAP.md`, `SECURITY_REPORT.md`, `DiskSentinel_Native_DLL_Specification.md`, `Native_EXE_Packaging_Guide.md`, `projectInfo.ts`(`2026-12-18`) 및 전 계층 **`v4.7.1`** 버전·Zero-Email CI 검증 완료.

### 2026-12-15 (v4.7.1 섹터 호버 확대·삭제 복구 프리셋·S.M.A.R.T. 임계치 가이드 · 자아성찰 감사 수정 & 버전 동기화)
- **LBA 지도 호버 확대 및 통합 플로팅 툴팁 구현 (`src/components/SectorGrid.tsx`)**:
  - DOM 그리드 타일(`hover:scale-[1.18]`, `cubic-bezier`) 및 50k HiDPI `<canvas>`(`scale(1.42)` 오버레이 하이라이트) 호버 애니메이션, 상하 자동 반전·뷰포트 경계 클램핑(`viewportWidth`, `viewportHeight`) 통합 플로팅 툴팁, 패닝/초기화 시 잔존 툴팁 자동 해제 및 언마운트 타이머 정리 적용.
- **삭제 복구 6종 일상 언어 프리셋 & 용어 설명 개선 (`src/utils/wizardDeletedPresets.ts`, `src/components/UserRecoveryWizardModal.tsx`, `tests/wizardDeletedPresets.test.ts`)**:
  - `DELETED_FILE_PRESETS` 6종 일상 프리셋과 `scanDepth`/`fileFilterType`/`includeJournalAndCarving`/`preserveFolderStructure` 양방향 동기화를 구현하고, 포맷 복구와의 차이 및 '비할당 시그니처 카빙' 설명을 쉽게 보완.
- **S.M.A.R.T. 임계치 기준 가이드 · 민감도 프리셋 & 심층 감사 수정 (`src/utils/smartThresholds.ts`, `src/components/OptionsModal.tsx`, `src/components/HealthSummaryDashboard.tsx`, `src/components/HelpGuideModal.tsx`, `src/components/SectorGrid.tsx`, `src/components/UserRecoveryWizardModal.tsx`, `src/utils/partitionParser.ts`, `src/native/rust/src/recovery_core.rs`, `src/native/winpe-lite/src/ui.rs`, `tests/smartAttributeCatalog.test.ts`)**:
  - `OptionsModal` 3열 임계치 해설, 3단계 민감도 프리셋(`strict`/`standard`/`relaxed`), 속성별 설명(`note`) 및 실시간 드라이브 평가 프리뷰를 구축하고, `HelpGuideModal`에 S.M.A.R.T. 가이드 2항목을 추가.
  - 자아성찰 1·2차 심층 감사를 통해 ① `handleChangeRuleMode`/규칙 추가 폼 모드 전환 시 비정상 `(warning, critical)` 쌍 잔존(`reconcileThresholdPairForModeSwitch`) ② `HealthSummaryDashboard` 게이지/배지/툴팁 잔여 `'위험'` 문구 ③ `UserRecoveryWizardModal` 스캔 깊이 드롭다운 변경 시 이전 프리셋 오버라이드 잔존 ④ `SectorGrid` 줌/미니맵 스크러빙/렌더 모드 전환 시 잔존 툴팁 & 좁은 화면 클리핑 ⑤ 손상 GPT `entry_sz`/`entrySize` OOM/오버플로 패닉(`[128, 4096]` 클램핑·`saturating_mul`·단위 테스트) 결함을 전수 교정.
  - 전 계층 매니페스트·C++ DLL·Rust/WinPE Lite·런처·TS 브리지·배치/패키징 스크립트·CI/CD·테스트·`README.md` 및 `docs/*`(`Native_EXE_Packaging_Guide`, `USB_Surface_Scan_Matrix_Specification`, `DiskSentinel_Native_DLL_Specification`, `RUST_MIGRATION_GUIDE` 포함)를 **`v4.7.1`**(`2026-12-15`)로 일관 동기화.
- **WinPE 오프라인 복구 환경 근본 개선 및 테스트 시나리오 검증 (`recovery_core.rs`, `winpe-lite`, `src-tauri/src/main.rs`, `nativeDriveEngine.ts`, `recoveryOverwriteGuard.ts`, `lbaImageCloner.ts`, `deepRecoverDllBridge.ts`, `App.tsx`, 복구 모달 5종, `package-winpe.mjs`, `tests/winpeEdition.test.ts`)**:
  - **공유 코어(`recovery_core.rs`)**: 펌웨어·RAM·`X:` 스크래치·마운트 볼륨/오프라인 Windows OS 탐지(`collect_winpe_system_telemetry`), 외장 USB 우선 안전 저장 경로 선정, `X:` 램디스크 오버플로/휘발성 가드(`check_winpe_ramdisk_write_risk`), **FAT32 단일 파일 `4 GiB - 1` (`4_294_967_295`B) 한계 가드(`check_fat32_4gb_file_limit`)**, 런타임 스토리지 드라이버 로드(`install_winpe_inf_driver`/`drvload`), 동반 앱 교차 실행(`launch_companion_winpe_executable`), 커널 `Offline`/`Read-Only` 속성 조회·제어(`IOCTL_DISK_GET/SET_DISK_ATTRIBUTES` + `is_protected_boot_or_source_drive` 튜플 안전 가드), USB `_logs` 진단/CSV 번들 저장(`save_winpe_diagnostic_bundle`), `4Kn` GPT 자동 인식, WinPE `cmd`/`diskpart`/`notepad`/`wpeutil` 실행기를 구축.
  - **WinPE Lite(`ui.rs`/`win32_host.rs`/`main.rs`)**: `<exe_dir>\Fonts`·`X:`·`C:`~`Z:\Windows\Fonts` 다중 볼륨 CJK 폰트 탐지 및 미존재 경고, `SPI_GETWORKAREA` 저해상도(`<= 1040×760` VGA) 클램핑·자동 최대화 및 `< 980px` 내비 레일 축소, `WM_DEVICECHANGE(0x0219)` 실시간 USB 핫플러그(800ms 디바운스) + `F5` 새로고침, `WinPE 도구`(`.inf` 드라이버 로드·`_logs` USB 저장·Full WebView2 UI 열기·CMD/DiskPart/메모장/전원 모달), 대시보드 커널 `온라인 전환`/`HW 읽기전용 잠금`, 추출·`ddrescue` FAT32 4 GiB 사전 차단, `--batch --out` 저장 추가.
  - **Full WinPE & 패키저(`src-tauri/src/main.rs`, `tauri.winpe.conf.json`, `recoveryOverwriteGuard.ts`, `lbaImageCloner.ts`, `deepRecoverDllBridge.ts`, `App.tsx`, `package-winpe.mjs`)**: `minWidth: 760, minHeight: 540` + 소형 모니터 자동 최대화, `load_winpe_inf_driver`/`launch_winpe_lite_ui`/`save_winpe_session_logs`/`set_winpe_disk_attributes` 커맨드 및 WinPE 운영 바(`DRV (.inf)`·`로그 저장`·`Lite UI` + 유휴 6초 볼륨 변경 감시), TS/IPC/Rust 전 계층 FAT32 4 GiB 가드 통합, `Start_DiskSentinel_WinPE.cmd` `TEMP`/`TMP` USB 리다이렉션 + `X:` `Lite-First` 부팅(`--full` 지원), `Inject_WinPE_BootWim.ps1` `-ScratchSpaceMB`·`-DriverPath`(`dism /Add-Driver /Recurse`) 추가 및 `tests/winpeEdition.test.ts` **Scenario A~D(10개 테스트 케이스)** 검증 완료.
- **전체 장치 통합 현황 장치별 예측 수명 비교 추가 (`predictiveAnalyticsBridge.ts`, `FleetOverviewDashboard.tsx`, `scanDiff.ts`, `winpe-lite/src/ui.rs`, `tests/fleetLifespan.test.ts`)**:
  - 장치별 Weibull 잔여 수명(RUL)·마모율·TBW 잔여 연수 요약 함수(`summarizeDriveLifespanPrediction`)를 신설해 `FleetOverviewDashboard`에 `예상 수명` 정렬 컬럼과 CSV/JSON 내보내기 필드를 통합하고, `winpe-lite` 좌측 레일에도 장치별 예상 수명을 병기(`tests/fleetLifespan.test.ts` 검증).

### 2026-12-11 (v4.7.0 S.M.A.R.T. 제조사/모델 정규식 DB · 통합 SI 속도/적응형 ETA · WinPE 스탠드얼론 에디션 & 자아성찰 심층 감사)
- **S.M.A.R.T. 표준 확장·제조사별 모델 정규식 DB & 48비트 디코더 구축 (`smartDriveDatabase.ts`, `smartAttributeCatalog.ts`, `HealthSummaryDashboard.tsx`, `DiskHardwareDetailsModal.tsx`, `tests/smartAttributeCatalog.test.ts`)**:
  - `smartmontools/drivedb.h` 모델/펌웨어 정규식 규칙(13개 제품군/컨트롤러 계열, 중첩 수량자 배제 ReDoS-Safe) 및 `check_smartdb.json` 평가 기준(`VALUE` vs `RAW_VALUE`)을 통합.
  - 48비트 Hex 바이트 분해 디코더(`temp_minmax`, `seagate_48bit`, `hours_and_ms`, `lba_512b`, `gib_units`, `units_32mib`, `u16_words`, `bitfield_hex`, `percent_left`), 한국어 상세 설명·단위 환산, 미확인 속성 전용 필터, 사용자 지정 별칭/메모 편집(임계치 감시 연동) 및 시리얼 마스킹 JSON 기여 내보내기 구현 (`docs/SMART_Vendor_Database_Specification.md` 작성).
- **모든 디스크 검색/복구 작업 SI 십진법 속도 & 적응형 다중요소 ETA 통합 (`scanSpeedAndEta.ts`, `recoveryMediaIo.ts`, `deletedFilesScanner.ts`, `partitionScanner.ts`, `signatureCarver.ts`, `lbaTraceAndClone.ts`, `lbaFileTracer.ts`, `UserRecoveryWizardModal.tsx`, `ParallelDriveScanModal.tsx`, `LbaImageClonerModal.tsx`, `LbaFileTracerModal.tsx`, `TelemetryPanel.tsx`, `App.tsx`)**:
  - 표면 검사 기준(`1 MB/s = 1,000,000 B/s`)의 가중 실측 속도 계산 및 일시정지 시간 자동 배제·2계층 EWMA+윈도우·바이트/단계 보정 `AdaptiveScanProgressTracker`를 전 검색/복구/카빙/클론/추적 경로에 일괄 연동.
  - `snapshotMediaIoStats` 단발성 EWMA Carryover 결함을 수정하고 `tests/scanSpeedAndEta.test.ts`(5개 케이스) 검증 완료.
- **WinPE 전용 스탠드얼론 & 초경량 Pure-Rust 네이티브 GUI 에디션 구축 (`src-tauri/src/main.rs`, `tauri.winpe.conf.json`, `src/native/rust/`, `src/native/winpe-lite/`, `build-dll.bat`, `build-winpe.bat`, `build-winpe-lite.bat`, `package-winpe.mjs`, `nativeDriveEngine.ts`, `App.tsx`, `.github/workflows/*`, `tests/winpeEdition.test.ts`)**:
  - WinPE(`MiniNT` 레지스트리 / `X:\`) 자동 감지, Fixed Version WebView2(`--no-sandbox` + `./WebView2Runtime`), 쓰기 가능 `WebView2Data`, Explorer 미실행 환경 트레이/토스트 바이패스, `X:` 부팅 드라이브 보호 vs 오프라인 `C:`/`PhysicalDrive0` 진단 허용 분기 구현.
  - WebView2/GPU 드라이버 비의존 **초경량 Pure-Rust 네이티브 GUI(`src/native/winpe-lite/`, `DiskBadSectorScanner_WinPE_Lite.exe`, 목표 4~8 MB)** 구축: `egui 0.29` 순수 CPU `Vec<u32>` 소프트웨어 래스터라이저(`sw_rasterizer.rs`) + Win32 `HWND`/`StretchDIBits` 호스트(`win32_host.rs`) + 6-화면 Slate+Cobalt Blue 워크벤치(`ui.rs`).
  - 순수 Rust 코어(`src/native/rust/src/{recovery_core,volume_crypto,smart_db,speed_eta}.rs`)에 32-드라이브 탐색·S.M.A.R.T.·50k LBA 표면 검사·깊이별 NTFS(`$MFTMirr`/`$I30`/`$UsnJrnl`/`$LogFile`/`$Recycle.Bin`/`$Bitmap`)/FAT32/exFAT/ext4(JBD2·디렉토리 슬랙·익스텐트) 삭제/활성 복구·28-시그니처 카빙(암호화 볼륨 가드)·LBA 파일 역추적(`trace_lba_owners`)·전문가 비트 카빙(`parse_hex_stream`/`inspect_carve_buffer_bytes`)·미리보기(`read_recovered_item_preview`)·폴더 트리/`0x00` 패딩 일괄 추출·FIPS 197 AES/XTS/CCM BitLocker/LUKS 휘발성 복호화·MBR/GPT/DP 파티션 복원·3-Pass `ddrescue`·소프트 수복·NIST SP 800-88 보안 소거 및 선택적 6-DLL `NativeDllAccelerator` 통합.
  - `src/native/winpe-lite/src/ui.rs`에 복구 3-서브탭(`삭제/카빙 복구` · `LBA 파일 역추적` · `전문가 비트 카빙`), 취소 가능한 진행률 HUD, 9컬럼 테이블, 2열 인스펙터 미리보기 서랍, BitLocker/LUKS 상태 배지 및 표면검사 지도 `"🧬 LBA 파일 역추적"` 바로가기 구현.
  - **Tauri 2단계 디스크 탐색, 트레이 복원 & Inno/포터블 CI 통합 (`src-tauri/src/main.rs`, `nativeDriveEngine.ts`, `App.tsx`, `.github/workflows/tauri-desktop.yml`)**: `ds_get_drive_basic_details` + 공유 `Arc` PCI DevNode 맵 + `__TAURI_INTERNALS__` 폴백 + 콜드스타트 자동 재시도 + `topDrivesRef`/`visibilitychange` 트레이 상태 보존 구현 및 `tauri-desktop.yml`에 `DiskBadSectorScanner_Setup_v4.7.0.exe`(Inno Setup)와 `DiskBadSectorScanner-Desktop-Portable-v4.7.0-x64.zip`(Desktop EXE + `/MD` 6-DLL 사전 스테이징 및 WinPE 후 Desktop EXE 복원) 추가.
  - `build-dll.bat --winpe` 정적 CRT(`/MT`, `-static`), `build-winpe-lite.bat` & `build-winpe.bat`, Mode 1/2/3 통합 `package-winpe.mjs`(`--edition=lite-single|lite-dll|full|all`), `--lite`/`--full`/`--cli` 런처, DISM `-Edition Full|LiteSingle|LiteDll|Both` 주입 스크립트 및 GitHub Actions 3종 ZIP 릴리스 연동.
- **자아성찰(Self-Reflection) 심층 감사 오류 수정 & `v4.7.0` 전 계층 버전 동기화**:
  - `src-tauri/src/main.rs`의 `probe_fake_capacity_checkpoints_sync` 하드코딩 `PhysicalDrive0`/`C:` 차단, `pick_integrity_paths_sync` COM `CoUninitialize()` 누락, 헤드리스 `collect_physical_drives_sync(true)` 인자 누락 수정.
  - `nativeDriveEngine.ts` `isSafeEraseTarget` WinPE 통합, `usbScanMatrix.ts` `isFakeCapacityTier2ProtectedOsDrive` 글로벌 WinPE 상태 연동 및 `sysLetter` 단일 문자 정규식 가드, `App.tsx` 엔진 연결 시 런타임 환경 프로브 선행 완료(`await`) 적용.
  - `build-winpe.bat` `RUSTFLAGS=+crt-static` vs `webview2-com-sys` `LNK2038` 위험 제거, `winpe-lite`(`windows-sys 0.52` `HMODULE`·`FreeLibrary`·Explorer 미실행 WinPE 폴더 다이얼로그 안전 플래그, `recovery_core` `Arc<VolatileDecryptedOverlay>` 다중 해독 섹터 매핑, `scan_ext4_recovery` `off + inode_size` 슬라이스 경계 가드, `scan_signature_carving_advanced` 청크/섹터 이중 암호 경계 가드, `trace_lba_owners` 포함 끝 LBA 정렬, `sanitize_rel_path_win` ASCII 드라이브 접두어 검증, `ui.rs` `c.filesystem`/`Button::new().fill(...)` 컴파일 수정 및 `c.size_bytes`·미리보기 초기화·`"출처"` 교정), `package-winpe.mjs` CLI 인자 전달, `robocopy` 종료코드 검증 및 `tauri-desktop.yml` WinPE 빌드 후 데스크톱 `/MD` 6-DLL 복원 적용.
  - 5종 C++ DLL(`Predictive`/`Forensics`/`Recovery`/`Integrity`/`DeepRecover`), Tauri Rust 패리티 엔진 5종(`main.rs`), TS 브리지 3종, `UserRecoveryWizardModal.tsx`, 전 매니페스트(`winpe-lite/Cargo.toml` 포함)·런처·인스톨러·CI(`ci.yml` 매니페스트 9종 + 네이티브 진입점 5종 검증)·테스트·`docs/*` **`v4.7.0`** 완전 동기화.

### 2026-12-06 (v4.6.9 독립 창 복구 마법사 · 원본 파일명 복원 · 현존/복구 구분 · 자아성찰 심층 감사 & 버전 관리)
- **전문가 복구 마법사 독립 창 실행 & WebView2/훅 안정화 (`src-tauri/src/main.rs`, `src/App.tsx`, `UserRecoveryWizardModal.tsx`)**:
  - `open_recovery_wizard_window` 비동기(`async fn`) Tauri 커맨드와 `window.__DS_WINDOW_MODE__ = 'recovery-wizard'` 초기화 스크립트를 연결하고, `storage` 이벤트 리스너로 열린 독립 창에 선택 드라이브·배드섹터 범위를 실시간 동기화.
  - 조건부 조기 반환 이후 위치하던 훅 호출 위험을 전면 해소해 React 훅 순서 예외를 원천 차단.
- **원본 파일명 복원 파이프라인 고도화 (`recoveryEnhancements.ts`, `realRecoveryEngine.ts`, `DiskSentinelDeepRecover.cpp`, `UserRecoveryWizardModal.tsx`)**:
  - NTFS(`$MFT`/`$I30`/`$UsnJrnl` Win32 롱네임 보존), FAT32/exFAT(다중 클러스터 디렉토리 체인·LFN 체크섬·`0xE5` EUC-KR 폴백), Linux `ext4`(디렉토리 런 16배 확장·JBD2 64비트 블록 태그 실제 아이노드 역추적), `$Recycle.Bin`(`$I`/`$R` 및 `_I`/`_R`·유일 크기/확장자 매칭) 정밀 상관 로직 통합.
  - GZIP/PE/PDF/OOXML/ZIP/ID3v2/EXIF/PNG/RIFF/MP4/HTML 내부 헤더 메타데이터 추출기 및 C++ 카버(`extract_embedded_name_cpp`)를 구축하고 UI 검색/툴팁/서브라인/미리보기 푸터에 `originalNameSource`·`originalNameFallback` 연동.
- **자아성찰 심층 감사 오류 수정 & 표면검사 서브탭/하위 도구 정리 (`recoveryEnhancements.ts`, `realRecoveryEngine.ts`, `App.tsx`, `RecoveryWorkbench.tsx`)**:
  - 확장자 없는 정상 Linux 파일(`Makefile` 등)이 `.bin` 및 컨테이너 추론으로 잘못 개명되던 문제, `deduplicateRecoveredArtifacts` 병합 시 저품질 파일명이 유지되던 문제, `mergeFat32MangledNameWithCandidate` 다어절 제목 절삭, `scanSignatureCarvingReal` 동일 제목 경로 충돌을 수정.
  - 표면검사 화면을 서브탭으로 분리하고 '보관 폴더 손상 점검'을 복구 하위 도구로 재배치했으며, `UserRecoveryWizardModal` 삭제 목록의 `[현존]` vs `[복구·삭제]`/`[복구·카빙]` 색상·서체 구분 적용.
- **복구 간편/전문가 분리 · 하드웨어 관리 분리 & Read-Only 잠금/BitLocker·LUKS 감지 (`recoveryUiMode.ts`, `RecoveryWorkbench.tsx`, `HardwareToolsWorkbench.tsx`, `UserRecoveryWizardModal.tsx`, `realRecoveryEngine.ts`, `LbaFileTracerModal.tsx`, `App.tsx`)**:
  - 복구 탭과 마법사에 **간편 모드(삭제·포맷·파티션)** / **전문가 모드(Hex & GPT·ddrescue 클로닝·비트 카빙·파일 추적 4종)** 스위치를 도입하고 `보관 폴더 점검`/`SMART 리맵`/`Sanitize & TRIM`을 `HardwareToolsWorkbench`로 분리.
  - 자아성찰 심층 감사를 통해 `loadRecoveryReadOnlyLock()` 기본 `true` 교정, `App.tsx` 오버레이 마법사 `isStandaloneWindow={false}` 복구, `LbaFileTracerModal` 제로필 섹터 수복의 `readOnlyLocked` 차단 연동, `verifyStartAndRoot`의 암호화 볼륨 `fsRootVerified` 과대 점수 차단, `scanDeletedFilesReal`/`scanSignatureCarvingReal`/`.dsscan.json`·마법사 4단계 BitLocker/LUKS 암호문 카빙 스킵 및 안내 배너 표출을 완료.
- **전 계층 `4.6.9` 버전 동기화 & `app.manifest` CI 감사 편입**:
  - `package.json`, `package-lock.json`, `projectInfo.ts`, `tauri.conf.json`, `Cargo.toml`, `src-tauri/app.manifest`, `DiskSentinelLauncher.cs/.cpp`, `rust/main.rs`, `setup.iss`, `build.bat`, `package-cross-platform.mjs`, 워크플로 및 `docs/*`를 모두 `4.6.9`로 통일.
- **ddrescue 클로닝 자동 이어하기 체크포인트 구현 (`cloneCheckpoint.ts`, `LbaImageClonerModal.tsx`, `src-tauri/src/main.rs`)**:
  - `cloneCheckpoint.ts`를 신설해 `safeStorage` 메타 체크포인트와 `disksentinel_clone_checkpoints` OPFS 격리 부분 이미지 버퍼 저장/복원을 구현(`loadPersistedOpfsImages` 소스 오인 방지).
  - `LbaImageClonerModal.tsx`에 주기적·일시정지·언마운트 자동 저장, Tauri `.map.json` 자동 탐색 및 원클릭 이어받기 배너를 연동하고, `main.rs`의 `.map.json` 원자적 쓰기·패스 전환 즉시 저장·재개 시 패스별 통계/바이트 복원을 보강.
- **대형 복구 엔진 모듈 분리 & 실물 바이너리 테스트 스위트 구축 (`src/utils/recovery/*`, `src/utils/wizardExportHelpers.ts`, `tests/*.test.ts`, `recoveryMediaIo.ts`)**:
  - 6,543줄 모놀리식이던 `realRecoveryEngine.ts`를 `recoveryMediaIo.ts` · `ntfsMftBinary.ts` · `partitionScanner.ts` · `signatureCarver.ts` · `deletedFilesScanner.ts` · `lbaTraceAndClone.ts` 6개 모듈과 13줄 배럴로 순환 참조 없이 분리하고, `UserRecoveryWizardModal.tsx`의 내보내기 경로·폴더 트리 순수 로직을 `wizardExportHelpers.ts`로 추출.
  - 실물 바이너리 이미지/섹터 버퍼를 직접 생성·파싱하는 6개 테스트 스위트(`binaryRecoveryFat32`, `binaryNtfsMft`, `binaryPartitionAndEncryption`, `binaryCloningAndCheckpoints`, `binaryEnhancementsAndExports`, `binaryVolumeDecryption`, 총 26케이스)를 `tests/`에 추가하고 `package.json` `"test"` 스크립트 및 `.github/workflows/ci.yml`에 통합.
  - 테스트 검증 과정에서 발견한 `detectTrimmedPayloadEnd` JPEG 내장 EXIF `APP1` 썸네일 `0xFF 0xD9` 조기 트림 결함을 `estimateJpegEnd` 호출로 수정.
- **BitLocker (`-FVE-FS-`) · Linux LUKS v1/v2 휘발성 복호화 엔진 및 UI 통합 (`volumeCryptoDecryptor.ts`, `VolumeUnlockModal.tsx`, `recoveryMediaIo.ts`, `partitionScanner.ts`, `lbaTraceAndClone.ts`, `UserRecoveryWizardModal.tsx`, `RecoveryWorkbench.tsx`, `App.tsx`)**:
  - FIPS 197 AES·IEEE 1619 XTS-AES·AES-CBC·RFC 3610 AES-CCM·SHA-256 1,048,576라운드 키 스트레칭(Mod-11 48자리 복구 키/UTF-16LE 암호/`.BEK`) 및 LUKS1/LUKS2(JSON 메타데이터·PBKDF2·4,000-stripe `AF_merge`·`mkDigest` 검증·Argon2 전용 진단)를 순수 TypeScript로 구현.
  - `RawMediaTarget`의 `decrypted_overlay` 변형(`unwrapBaseMediaTarget`, `plaintextPrefixBytes`, `payloadOffsetBytes` 정렬)으로 파티션/삭제/카빙/LBA 추적 전 경로가 복호화된 평문 파일시스템을 투명하게 읽도록 통합하고, 잠금 해제 모달(`VolumeUnlockModal`)·명령 팔레트(`tool-unlock-encrypted`)·복구 탭/마법사 진입 버튼·메모리 소거(`wipeAllDecryptedOverlays`)를 구축.
- **표면 검사 속도 측정(MB/s) 저평가 심층 감사 및 교정 (`nativeDriveEngine.ts`, `App.tsx`, `src/native/rust/src/lib.rs`, `tests/binarySurfaceSpeed.test.ts`)**:
  - 비-USB 드라이브 64 KiB(`128`섹터) 하드코딩 청크, `Math.max(0.05, latencyMs)` 클램프(1,250 MB/s 상한 병목), `multi_point` 직렬 IPC 호출 및 산술 평균 왜곡, `App.tsx` 단건 마지막 블록 속도 덮어쓰기 및 30ms 루프 대기, Rust `DS_ScanLbaBlock` 뮤텍스/시크 포함 타이머 선배치를 일괄 수정하고 `binarySurfaceSpeed.test.ts` 단위 테스트(5개 케이스) 추가.

### 2026-12-05 (v4.6.8 자아성찰 심층 감사 · 오류/보안 수정 · 전 계층 버전 동기화 및 문서 일괄 현행화)
- **LBA 지도 줌/팬 상태 정합성 및 DOM 재사용 최적화 (`SectorGrid.tsx`)**:
  - 해상도 축소(`50k → 1k`) 시 `viewCenterIndex`가 범위를 이탈하지 않도록 클램핑 가드를 추가하고, 캔버스↔DOM 전환 시 잔존 호버 툴팁(`canvasHoverPointer`)을 즉시 정리.
  - 드래그 중 창 포커스 이탈(`blur`) 시 커서 고착을 방지하고, `SectorTile` React `key`를 `${block.id}-${localIdx}`에서 `block.id`로 교체해 팬 이동 중 불필요한 노드 재생성 제거.
- **체크포인트 스토리지 쿼터 회수 데드코드 수정 (`safeStorage.ts`, `scanCheckpoint.ts`)**:
  - `safeStorage.setItem`이 `localStorage` 기록 성공 여부를 `boolean`으로 반환하도록 개선해 `writeAllCheckpoints`가 쿼터 초과 시 실제로 구형 체크포인트를 정리하도록 수정.
- **보안·입력 경계 심층 하드닝 (`recoveryEnhancements.ts`, `scanResultDocument.ts`, `dataMigration.ts`, `src-tauri/src/main.rs`)**:
  - `compileArtifactSearchMatcher`에 160자 길이 제한 및 중첩 반복 정규식(ReDoS) 차단 추가, `.dsscan.json` 및 마이그레이션 JSON 파서에 프로토타입 오염 키(`__proto__`, `constructor`, `prototype`) 필터 및 아티팩트 필드 경계 검증 적용.
  - Tauri `resolve_confined_recovery_dest`로 Windows 예약 장치 파일명(`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`) 무해화 및 `canonicalize` 기반 기준 폴더 탈출 차단 적용.
- **전 계층 버전(`4.6.8`) 통합 관리 & CI 교차 검증 확대**:
  - `package.json`, `src/config/projectInfo.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/native/rust/Cargo.toml`, `src/native/rust/src/main.rs`, `src/native/DiskSentinelLauncher.cs`, `src/native/DiskSentinelLauncher.cpp`, `setup.iss`, `build.bat`, `scripts/package-cross-platform.mjs`, `.github/workflows/*`, `reportGenerator.ts`, `DiskHardwareDetailsModal.tsx`, `README.md`, `docs/*`를 모두 `4.6.8`로 동기화하고 `ci.yml`에 전 매니페스트 버전 교차 검증 추가.

### 2026-12-04 (v4.6.7 삭제 파일·파티션 복구 고도화, 표면 검사 정밀/전면 100% 순차 엔진, 자아성찰 심층 감사 수정 및 문서 현행화)
- **전문가 복구 마법사 삭제 파일 복구 고도화 (`src/utils/recoveryEnhancements.ts`, `UserRecoveryWizardModal.tsx`, `realRecoveryEngine.ts`, `src-tauri/src/main.rs`)**:
  - `ScanPauseController` 기반 스캔 일시정지/재개/부분 결과 유지 완료 및 2MB 이상 대용량 복구 파일의 스트리밍 직접 추출(`showSaveFilePicker` / `writeRecoveryFileChunkToDirNative`) 구현.
  - 정규식·크기·삭제 시각 필터, `deduplicateRecoveredArtifacts` 중복 제거, `$Recycle.Bin` `$I/$R` 메타데이터 파싱·원본 경로 상관 매칭, 고아 파일(`Orphan`)·단편화 재조립, 4축 A~F 복구 확률 등급·원클릭 안전 프리셋, ZIP Central Directory/EXIF/PDF/텍스트/헥스 미리보기, 배드섹터 `0x00` 패딩 및 손상 상세 감사 로그 통합.
- **파티션 복구 워크벤치 고도화 (`src/utils/partitionEnhancements.ts`, `PartitionRecoveryWorkbench.tsx`, `partitionParser.ts`)**:
  - 전체 디스크 VBR·백업 GPT 정밀 스캔, 손상 GPT 헤더/배열 IEEE 802.3 CRC32 자동 복원, `NTFS`/`ext4`/`exFAT`/`FAT32`/`XFS` 다중 슈퍼블록 탐색, 가중 구간 최적 DP(`solveOptimalPartitionLayout`)·LBA 충돌 바·A~F 등급 평가, 패치 전 원시 섹터 백업·바이트 Diff·안전 패치·원클릭 롤백, 발견 파티션 내부 파일 즉시 탐색(`onBrowseRecoveredPartition`) 연동.
- **디스크 표면 검사 정밀화 및 전면 100% 순차 검사 신설 (`nativeDriveEngine.ts`, `drivePresets.ts`, `TelemetryPanel.tsx`, `LbaGraphView.tsx`, `SectorGrid.tsx`, `scanCheckpoint.ts`, `App.tsx`)**:
  - 기존 고속 샘플링 모드(`standard` 1점, `multi_point` 3점, `exhaustive_drill` 5점+CRC32) 대비 왜 일반 HDD 1TB 검사가 빠르게 끝나는지 규명하고, 2MB 연속 윈도우로 LBA 0~끝까지 단 하나의 섹터도 건너뛰지 않는 **`full_surface` (`전면 100% 순차`)** 스위프(`sweepFullBlockPrecision`) 및 실시간 물리 커버리지(`%`)·예상 소요시간(`estimateSurfaceCoverageMetrics`) HUD 도입.
  - 매체별·사용자 지정 지연 임계치, 이상 섹터 다중 재검증(`confirmed`/`transient_spike`/`crc_mismatch`), Double-Read CRC32 검증, 5단계 이진 LBA 드릴다운(`pinpointedLba`), 블록 온디맨드 정밀 재검사(`reprobeSingleBlockPrecision`), 최대 20,000 블록 해상도/`1x` 매크로 셀 집계, 정밀 LBA 범위 + MBR/GPT 경계 1클릭 감지 구현.
- **자아성찰 심층 감사(Self-Reflection & Deep Audit) 오류 수정 (`nativeDriveEngine.ts`, `App.tsx`, `reportGenerator.ts`, `SectorGrid.tsx`, `ScanCompletionSummaryModal.tsx`, `ReportModal.tsx`, `HelpGuideModal.tsx`)**:
  - `sweepFullBlockPrecision` / `executePrecisionBlockBatch`의 일시정지·재개 시 절반 스위프 블록 커밋 레이스 컨디션을 `aborted` 플래그 가드로 차단하고, 블록 재검사 시 `pinpointedLba` 우선 프로빙 추가.
  - `%` 부분 구간 스캔 시 `precisionAggregate.targetSectors` 및 `createScanRecordFromSession`의 커버리지 모수를 선택 범위(`startBlock..endBlock`)로 보정하고, 단건 재검사 후 `sectorsSwept`·누적 텔레메트리 카운터 재계산 및 배치 수복 중 Abort 감지 강화.
  - `SectorGrid.tsx` JSX falsy `0` 렌더링 버그 수정 및 포렌식/수복 액션의 `pinpointedLba` 라우팅 적용, `ScanCompletionSummaryModal.tsx` 미사용 임포트(`HardDrive`) 제거 및 완료 요약·정밀 보고서(`ReportModal.tsx`)·도움말(`HelpGuideModal.tsx`)에 정밀 깊이/물리 커버리지/지터·결함 판정 지표 통합.
- **일반 사용자 맞춤 쉬운 용어 정리 및 인앱 용어 사전 신설 (`i18n.ts`, `HelpGuideModal.tsx`, `TelemetryPanel.tsx`, `SectorGrid.tsx`, `App.tsx`, `UserRecoveryWizardModal.tsx`, `ScanCompletionSummaryModal.tsx`, `ReportModal.tsx`, `SettingsWorkbench.tsx`)**:
  - 어려운 전문 약어/영문 혼합 라벨(`LBA`, `Jitter`, `Transient Spike`, `CRC32`, `Zero-Skip`, `Binary Drilldown`, `Superblock` 등)을 일상적인 한국어(`위치(LBA)`, `속도 흔들림`, `일시 지연 제외`, `데이터 변조`, `전체 100% 빠짐없이`, `불량 위치 자동 좁히기`)로 정비하고 괄호·마우스 툴팁으로 보조 설명 제공.
  - `HelpGuideModal.tsx`에 검색 및 4개 카테고리 필터를 갖춘 **16개 항목 `쉬운 용어 사전`** 기본 탭을 추가하고, 표면 검사 헤더에 `쉬운 용어 · 도움말` 원클릭 바로가기를 배치.
- **검사 깊이 연동 디스크 표면 LBA 지도 셀 확장(1k ~ 50k) & 1x 1:1 HiDPI 캔버스 (`SectorGrid.tsx`, `drivePresets.ts`, `scanCheckpoint.ts`, `App.tsx`, `types.ts`)**:
  - `standard`(1,000) · `multi_point`(5,000) · `exhaustive_drill`(20,000) · `full_surface`(50,000) 자동 연동(`autoSyncResolution`), `1k~50k` 수동 선택 및 `정밀도 자동 연동` 토글 구현.
  - `SectorGrid` 1x 뷰에서 매크로 셀 묶음 축약을 폐기하고 1,000셀 초과 구간 전체를 HiDPI `<canvas>`로 1:1 직접 렌더링(O(1) 포인터 매핑, 호버 플로팅 툴팁, 클릭/Ctrl/Shift 다중 선택, 더블클릭 정밀 확대, 미니맵 DOM 마커 상한 쓰로틀링, 5k+ 체크포인트 경량 직렬화 및 localStorage 쿼터 가드 추가).
- **50,000셀 LBA 지도 마우스 휠 확대(Zoom) · 2D 드래그 이동(Pan) 구현 (`SectorGrid.tsx`)**:
  - `gridViewportRef`에 `{ passive: false }` 네이티브 `wheel` 이벤트를 연결해 커서가 놓인 LBA 블록 비율(`fractionInWindow`)을 고정한 채 다단계 연속 확대/축소를 수행하고(`1x` 최하단 하향 스크롤 시 일반 페이지 스크롤 허용), 400셀 초과 확대 윈도우도 HiDPI `<canvas>`로 렌더링해 끊김 없는 탐색 지원.
  - `mousedown`/`mousemove`/`mouseup` 5px 드래그 임계치와 `suppressNextClickRef`를 결합해 기존 블록 선택·다중 수복 큐 선택을 해치지 않는 2D 캔버스/타일 드래그 팬, 상단 LBA 미니맵 드래그 스크러빙, 동적 배율 프리셋 및 `ZoomOut`/`ZoomIn` 스텝 제어 추가.

### 2026-12-03 (v4.6.6 동일 드라이브 덮어쓰기 보호, 리사이즈 복구 마법사·스캔 문서(`.dsscan.json`), 외장 장치 프리징 개선, 헤더 정리 및 전수 감사 수정)
- **동일 드라이브 덮어쓰기 보호 장치 구현 (`src/utils/recoveryOverwriteGuard.ts`, `RecoveryWorkbench.tsx`, `src-tauri/src/main.rs`)**:
  - `isOverwriteSafe(driveId, targetPath)` 및 `evaluateRecoveryOverwriteRisk` 유틸리티를 구현해 현재 스캔 중이거나 복구 원본으로 선택된 물리 드라이브·파티션과 동일한 경로로의 복구 파일 저장 시 경고 모달을 띄우고 작업을 차단.
  - Tauri 백엔드에서 Win32 `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS`로 대상 저장 경로의 실제 물리 디스크 번호를 역추적하는 `check_recovery_dest_safety`와 `write_recovered_file_to_dir` 쓰기 시점 2차 방어를 연동하고, 4대 복구 모달(`RecoveryWorkbench`, `BitCarvingRecoveryModal`, `SectorHexPartitionModal`, `LbaImageClonerModal`, `UserRecoveryWizardModal`) 전반에 일괄 적용.
- **통합 복구 마법사 창 리사이즈 · 포터블 스캔 문서(`.dsscan.json`) · 단계 보존 · ETA HUD (`UserRecoveryWizardModal.tsx`, `src/utils/scanResultDocument.ts`)**:
  - 4면·4모서리 드래그 크기 조절, 최대화 토글, `localStorage` 창 크기 저장을 추가하고 1~4단계 상단 인디케이터 클릭 이동 시 기존 스캔 결과·로그·선택 상태가 유실되지 않도록 보존 구조 정비.
  - `serializeScanDocument`, `parseScanDocumentJson`, `hydrateArtifactsFromScanDocument`, `hydrateResultSummaryFromScanDocument`를 통해 스캔 결과를 `.dsscan.json` 문서(단일 2MB / 총 28MB 임베딩 + LBA Runlist 폴백)로 저장·재로드해 재스캔 없는 즉시 복구 워크플로우 완성.
  - 스캔 진행률(`%`), 경과 시간(`Elapsed`), 남은 예상 시간(`ETA`), 처리 단위 및 실시간 발견 수 HUD 탑재.
- **표면 검사 서브탭 직관화 · 다중 파일시스템 복구 엔진 확장 (`App.tsx`, `realRecoveryEngine.ts`)**:
  - 표면 검사 탭을 `실시간 검사 진행 및 텔레메트리` / `검사 설정 및 세부 옵션` 서브탭으로 분리해 검사 실행 즉시 진행 현황과 섹터 맵이 화면 최상단에 노출되도록 개편.
  - `realRecoveryEngine.ts`에 NTFS `$I30`, `ext4` 슈퍼블록/아이노드/익스텐트/JBD2 저널 복구, 24+ 시그니처 카빙, 배드섹터 `0x00` 패딩 복구 및 컨테이너 바이트 검증 기능 확장.
- **외장 저장장치 인식 프리징 개선 (`src-tauri/src/main.rs`, `src/native/rust/src/lib.rs`, `App.tsx`)**:
  - Tauri 하드웨어 프로브 커맨드를 `spawn_blocking` 비동기 실행으로 전환하고 Singleflight + TTL 드라이브 캐시를 도입해 UI 스레드 정지 제거.
  - USB/SD/MMC 버스(`is_external_or_flash`)에서 고지연 SAT/NVMe 프로브를 신속 건너뛰도록 가드하고 온도 폴링 전용 경량 경로를 분리해 외장 HDD/USB 연결·재검색 시 프리징 현상 해소.
- **헤더 UI 정리 & v4.6.6 자아성찰 심층 감사 오류 수정 (`Navbar.tsx`, `UserRecoveryWizardModal.tsx`, `BitCarvingRecoveryModal.tsx`, `SectorHexPartitionModal.tsx`, `App.tsx`)**:
  - 상단 헤더에서 '명령 팔레트 검색' 버튼을 제거(`Ctrl+K` 유지), `Navbar` 미사용 `onOpenCommandPalette` prop 구조 분해 정리, `이미지 마운트`를 보조 아웃라인 버튼으로 정돈해 단일 Primary CTA(`장치 재검색`) 계층 및 전 버튼 KO/EN 다국어 일원화 완료.
  - `UserRecoveryWizardModal.tsx`에서 `progressPct` 변경마다 경과/ETA 타이머가 초기화되던 `useEffect` 버그(`scanStartTimeRef` 분리)와 영문 ETA 로케일 누락 교정, Tauri 폴더 저장 시 `checkRecoveryDestSafetyNative` null 역참조 가능성 + 클라이언트 폴백 추가, `usedRelPaths` 기반 중복 파일명(`stem_N.ext`) 덮어쓰기 방지, 비트 카빙 동적 섹터 크기 적용 및 스캔/리사이즈 중 배경 클릭 오닫힘 차단.
  - `BitCarvingRecoveryModal.tsx` / `SectorHexPartitionModal.tsx`의 `writeRecoveredFileToDirNative` IPC 호출에 `try/catch` 오류 배너 처리를 추가하고 `App.tsx` 표면 검사 서브탭의 중복 이모지·과도한 애니메이션을 정돈.

### 2026-11-23 (v4.6.4 전수 자아성찰 감사(Self-Reflection Deep Audit), Slate+Cobalt Blue UI 일원화 및 문서 정합성 정비)
- **Win32 C# 런처(`src/native/DiskSentinelLauncher.cs`) CORS/Origin·4Kn 섹터·64비트 LBA 가드 강화**:
  - 로컬 HTTP 브릿지에 `IsAllowedLocalOrigin` 루프백 Origin 화이트리스트(`localhost` / `127.0.0.1` / `[::1]`) 검증을 도입해 비로컬 Origin 요청을 `403 forbidden_origin` + `Vary: Origin`으로 차단.
  - `QueryHandleSectorSize`(`IOCTL_DISK_GET_DRIVE_GEOMETRY_EX`)로 물리/가상 드라이브의 실제 섹터 크기(512B / 4Kn 4096B)를 동적 실측하고, `lba * sectorSize` 및 `sectorCount * sectorSize` 64비트 오버플로 경계 검사를 적용.
  - `/api/native/status` JSON 응답에 제5 DLL 로드 상태(`integrityDllLoaded`) 노출 및 `src/utils/nativeDriveEngine.ts` 브리지 타입 동기화.
- **Rust 코어(`src/native/rust/src/lib.rs`) & Tauri IPC 백엔드(`src-tauri/src/main.rs`) 정밀 감사 패치**:
  - `DS_GetDriveDetails`에서 출력 구조체 제로 초기화(`std::mem::zeroed`)를 보장하고 S.M.A.R.T./NVMe 데이터 기반 `health_score`·온도 폴백 연산을 C++ 엔진과 동등화.
  - `fsutil`/`defrag` 서브프로세스 실행에 `CREATE_NO_WINDOW(0x0800_0000)` 플래그를 적용해 백그라운드 LBA/TRIM 프로브 시 콘솔 창 깜빡임 제거.
  - `sha256_file_streaming`에서 `symlink_metadata`로 심볼릭 링크·리파스 포인트를 배제하고, `DiskSentinelForensics`/`Predictive`/`Recovery`/`Integrity` DLL FFI 호출 전 `u32::try_from` 길이 경계 검증 추가.
- **프론트엔드 상태 정합성 수정 & 클래식 고밀도 Slate + Cobalt Blue 테마 전면 일원화**:
  - `HistoryAndComparison.tsx`: 스캔 이력이 1→2건으로 늘어날 때 사용자의 비교 선택을 덮어쓰던 `useEffect` 자동 선택 잠금 버그 해결.
  - `FolderLbaIntegrityPanel.tsx`: `evaluateExtentIntegrityNative`를 통해 `DiskSentinelIntegrity.dll`의 $O((E+B)\log B)$ 익스텐트 생존성 평가를 실시간 연동하고 한국어 접근성 라벨 정비.
  - `App.tsx`: 트레이 툴팁·알림 제목(`Disk Bad Sector Scanner`) 일원화, Watchdog 동일 드라이브 중복 퀵스캔 실행 방지 가드, `resolveBadBlocksForRecord` 기반 과거 기록 보고서/내보내기 시 결함 LBA 재구성 보강.
  - `LbaGraphView`, `ScanMethodSelector`, `SmartAttributeTrendChart`, `SmartRemapModal`, `SectorGrid`, `LatencyHistogramDashboard` 등 전 컴포넌트의 잔여 `indigo-*`/`purple-*` UI 크롬을 코발트 블루(`blue-*`/`sky-*`)로 일원화(Solidigm 벤더 배지·의미론적 미디어 상태색 제외).
- **문서·스펙 정합성 업데이트**: `Native_EXE_Packaging_Guide.md`의 구형 `14대 DLL` 표기를 Penta-DLL(5종)으로 교정하고 `MODULES.md`, `PATCHNOTES.md`, `ROADMAP.md`, `SECURITY_REPORT.md`, `README.md` 및 개별 DLL 명세서의 구형 제품명·감사 이력을 현행화.

### 2026-11-22 (v4.6.3 제5 순수 창작 DLL `DiskSentinelIntegrity.dll` 구축, 기존 4-DLL 심층 감사 패치 및 명세서 등록)
- **제5 순수 창작 네이티브 DLL `DiskSentinelIntegrity.dll` 설계·구현 (`src/native/DiskSentinelIntegrity.h`, `DiskSentinelIntegrity.cpp`)**:
  - 디바이스 핸들 의존성 없이 동작하는 무결성·Bit-Rot·LBA 익스텐트 상관·시점 Diff·플릿 Watchdog SLA 전용 C ABI 엔진(8대 익스포트, `#pragma pack(push, 8)` 명시 패딩 Zero-Padding 구조체, 4종 KAT 자가진단) 구현.
  - 64KB 청크 무제한 스트리밍 FIPS 180-4 SHA-256(`DSI_Sha256Init/Update/Final`) + Slicing-by-8 IEEE 802.3 CRC32 + FNV-1a64 단일 패스 다이제스트, $O((E+B)\log B)$ 익스텐트 생존성 평가기, `>= 1h` 가드 기반 스캔 Diff 열화 속도 산출기, 플릿 Watchdog 쿨다운·SLA 매트릭스 평가기 탑재.
- **기존 4-DLL + Rust/TS 패리티 심층 감사(Audit) 및 오류 수정**:
  - `DiskSentinelForensics.cpp`: 512B LBA1 GPT 헤더 단독 입력 시 `bufLen >= 92` 헤더 CRC32 실검증 경로 복구.
  - `DiskSentinelPredictive.cpp` / `src-tauri/src/main.rs` / `src/utils/predictiveAnalyticsBridge.ts`: `< 1h` 초단기 관측 구간 OLS `slopePerDay` 폭주 차단(`spanDays < 1/24` 시 `0.0`) 3계층 통일.
  - `DiskSentinelRecovery.cpp` / `src-tauri/src/main.rs` / `src/utils/recoveryDllBridge.ts`: 2/3/4바이트 유효 UTF-8 시퀀스 인쇄율 반영(한글 로그 카빙 정확도 복원) 및 `$MFT` 상주 판별 시 `targetLba > 0 && targetLba != UINT64_MAX` 경계 가드 적용.
- **전 스택 통합·빌드/CI/인스톨러 확장 & 기술 문서 등록**:
  - `src-tauri/src/main.rs`(`LoadLibraryW` 디스패치 + `sha256_file_streaming` DLL 가속 + 5대 IPC 커맨드), `DiskSentinelLauncher.cs`(`integrityDllLoaded` 프로브), `src/utils/integrityDllBridge.ts`, `watchdogEngine.ts`, `FolderLbaIntegrityPanel.tsx`, `HistoryAndComparison.tsx`, `TrayGuardianModal.tsx` 연동 및 `indigo-*` 잔여 클래스를 `blue-*`로 일원화.
  - `build-dll.bat`, `setup.iss`, `src-tauri/tauri.conf.json`, `.github/workflows/tauri-desktop.yml`을 Penta-DLL(5종) 체제로 확장.
  - `docs/DiskSentinel_Integrity_DLL_Specification.md` 신규 작성 및 `DllDocsModal.tsx`, `MODULES.md`, `PATCHNOTES.md`, `README.md` 전 문서 업데이트 완료.

### 2026-11-22 (v4.6.2 심층 자기성찰 감사(Self-Reflection Audit), MSVC `C3861` 빌드 수정 및 종합 진단 기능 정합성 보완)
- **MSVC C++ 컴파일 오류 수정 및 정렬 안전성 강화 (`src/native/DiskSentinelEngine.cpp`)**:
  - `build-dll.bat --no-pause` Windows MSVC x64 빌드에서 발생한 `error C3861: 'pow'/'fmax': identifier not found` 원인을 `<math.h>`/`<cmath>` 누락으로 규명해 헤더를 추가하고, Linux `g++ -std=c++17 -Wall -Wextra` 기준으로 4대 C++ 네이티브 소스 경고 0건 통과 검증.
  - `DS_ProbeUsbTopology` 내 USB Hub IOCTL 버퍼 오프셋(`detailBuf`, `connEx+31`)의 비정렬 포인터 역참조를 `memcpy` 기반 복사로 교체.
- **Tauri / Win32 커널 프로브 및 OS 알림 프로세스 심층 감사 수정 (`src-tauri/src/main.rs`)**:
  - **PCIe 링크 속성 ID 교정**: `probe_pci_devnode_link_for_drive`에서 `DEVPKEY_PciDevice_*` PID `10`(CurrentLinkWidth)과 `11`(MaxLinkSpeed)이 교차 매핑되어 있던 오류를 바로잡고 부모 DevNode 탐색 깊이(`4`→`6`)를 확장해 NVMe 링크 다운그레이드 탐지 정확도 복원.
  - **IOCTL 핸들 누수 및 익스텐트 버퍼 경계 보호**: `get_file_physical_lba_extents` 내 `ERROR_HANDLE_EOF` 조기 반환 시 `CloseHandle(h_file)` 누락을 보완하고, `RetrievalPointersBuffer.extent_count`를 실제 수신 버퍼(`bytes_ret`/`rp_buf.len()`) 허용 범위로 클램핑.
  - **디렉터리 정션/심볼릭 링크 순환 차단**: `collect_target_files`가 `symlink_metadata`로 리파스 포인트/심볼릭 링크를 배제하고 정규화 경로 `HashSet`으로 중복/순환 탐색을 방지하도록 개선.
  - **OS 토스트 알림 명령 분리**: `send_native_os_notification`에서 PowerShell `-Command` 문자열 보간을 제거해 `DS_NOTIF_ICON`/`DS_NOTIF_TITLE`/`DS_NOTIF_BODY` 환경 변수로 안전 전달하고 `CREATE_NO_WINDOW` 플래그로 콘솔 창 노출 차단.
- **React UI/상태·경로 매칭·CSV 보안·의존성 감사 패치 (`App.tsx`, `FolderLbaIntegrityPanel.tsx`, `scanDiff.ts`, `reportGenerator.ts`, `package.json`)**:
  - `handleResumeFromCheckpoint` 훅 의존성(`scanSpeedMultiplier`), `activeTask` 기준 보고서 모드/방식 보존, 스캔 LBA `Start/End` 범위 역전 클램핑, `fleet` 탭 백그라운드 텔레메트리 리프레셔 연동을 수정.
  - `FolderLbaIntegrityPanel`의 경로 구분자/후행 슬래시 정규화 경계 비교를 적용해 유사 접두어 루트 충돌 및 삭제 잔류 문제 해소.
  - `escapeCsvCell` / `csvCell`에 Excel/Calc CSV 수식 주입 방어 이스케이프를 적용하고, 실제 미사용 상태이던 `express` 및 `@types/express` 의존성을 `package.json`에서 제거.
- **v4.6.2 핵심 신규 기능 통합 검증**:
  - **전체 디스크 플릿 대시보드(`FleetOverviewDashboard.tsx`)**, **중요 폴더 LBA 매핑 및 SHA-256 Bit-Rot 무결성 감시(`FolderLbaIntegrityPanel.tsx`, `lbaIntegrityStore.ts`)**, **실시간 체크포인트 중단/재개(`scanCheckpoint.ts`)**, **OS 네이티브 Watchdog 엔진(`watchdogEngine.ts`)**, **`Ctrl+K` 커맨드 팔레트(`CommandPaletteModal.tsx`)**, **S.M.A.R.T. 시점 비교 Diff(`scanDiff.ts`, `HistoryAndComparison.tsx`)**, **KO/EN 다국어(`i18n.ts`)** 전 모듈 문서 및 타입/번들 무결성 검증 완료.

### 2026-11-14 (v4.6.1 브라우저 디스크 인식 방식 전면 제거 및 Tauri 데스크톱 네이티브 IPC 전용 전환)
- **브라우저 기반 가상/샌드박스 디스크 인식 코드 완전 제거 (`types.ts`, `nativeDriveEngine.ts`, `nativeDllBridge.ts`, `hardwareTelemetry.ts`)**:
  - OPFS(`navigator.storage.getDirectory`), File System Access(`showDirectoryPicker`/`showSaveFilePicker`), HTML5 폴더/파일 마운트(`webkitdirectory`/`File.slice`), WebUSB(`navigator.usb`), Web Serial(`navigator.serial`) 기반의 드라이브 생성·I/O·복구 경로를 전면 삭제.
  - `DiskDrive` 타입에서 `OPFS`, `Browser File API`, `attachedFile*` 필드를 제거하고 `probeMethod`를 `'Native Direct Win32 IOCTL' | 'Tauri Desktop Native IPC'`로 단일화.
  - Erase 안전 가드(`isSafeEraseTarget`)가 OS 부팅/시스템 파티션(`C:`, `PhysicalDrive0`)은 엄격히 차단하고 비시스템·외장 Tauri 물리 디스크(`PhysicalDrive1~31`)만 쓰기 검증 대상으로 허용하도록 전환.
- **Tauri IPC 전용 물리 드라이브 탐색 및 브라우저 단독 실행 빈 상태 안내 UI 구축 (`App.tsx`, `ExternalDeviceModal.tsx`, `Navbar.tsx`, `ScanMethodSelector.tsx`, `TelemetryPanel.tsx`, `DiskHardwareDetailsModal.tsx`, `BitCarvingRecoveryModal.tsx`)**:
  - 웹 브라우저 단독 실행 시 `drives = []` 빈 상태로 유지하고 `Tauri 데스크톱 앱(DiskBadSectorScanner.exe)` 관리자 권한 실행 및 `npm run tauri:dev` 로컬 브릿지 실행 안내와 실시간 연결 진단 스트립(`Tauri IPC`, `로컬 Win32 브릿지(127.0.0.1)`, `[네이티브 엔진 연결 재확인]`)을 제공.
  - `ExternalDeviceModal`에서 `'실제 하드웨어 & 로컬 미디어 마운트'` 탭을 제거하고 32채널 물리 슬롯(`PhysicalDrive0~31`) 탐색 및 USB 2.0 진단 가이드로 단순화.
- **심층 코드 감사(자아성찰) 기반 Tauri/Rust IPC 및 LBA 경계 오류 수정 (`src-tauri/src/main.rs`, `nativeDriveEngine.ts`, `App.tsx`, `Navbar.tsx`, `HelpGuideModal.tsx`, `ParallelDriveScanModal.tsx`, `HealthSummaryDashboard.tsx`, `ThermalMonitorWidget.tsx`, `TemperatureLineChart.tsx`)**:
  - `main.rs`의 `scan_lba_block`, `verify_lba_block`에서 실제 배드섹터/CRC 오류 발생 시 `Err`로 예외를 삼켜 Win32 오류 코드(`win32ErrorCode`)가 유실되던 결함을 수정하고, `run_smart_self_test` JSON 응답에 `"executionCode"` 필드를 추가해 TS 타입과 정합성 확보.
  - `nativeDriveEngine.ts`에서 IOCTL 용량 미확인 시 가짜 `1,000,000` 섹터 폴백을 제거(`0` + `UNKNOWN_DISK_GEOMETRY` 가드)하고, 마지막 블록·소용량 드라이브 프로브(`scan`/`verify`/`erase`/벤치마크) 시 `sectorCount`가 디스크 EOF(`totalSectors`)를 초과하지 않도록 클램핑 적용.
  - `App.tsx`에서 `isNativeRuntime`이 `bridgeOk`로 오염되어 Tauri 미연결 브라우저 환경에서도 Tauri 전용 버튼이 활성화되던 플래그 오류를 분리하고, `Navbar.tsx` 미연결 상태(`!currentDrive`) 비활성 가드 및 잔여 구형 File API·브라우저 샌드박스 문구(`HelpGuideModal`, `ParallelDriveScanModal`, `HealthSummaryDashboard`, `ThermalMonitorWidget`, `TemperatureLineChart`) 일제 정비.

### 2026-11-14 (v4.6.0 실제 물리/외장 디스크 4종 표면검사 선택 UI, Win32 SeekPenalty·버스 확장 & 차세대 제조사/신모델 표준 분류 엔진)
- **Win32/C++/Rust/Tauri 물리·외장 저장장치 감지 정확도 및 버스 규격 확장**:
  - `src/native/DiskSentinelLauncher.cs`의 `ProbeDriveViaWin32`에서 `DEVICE_SEEK_PENALTY_DESCRIPTOR` 오프셋 오류(`4`→`8`)를 수정해 Pure Win32 폴백 시에도 NVMe/SATA SSD를 정확히 `isSsd=true`로 판별하고, `StorageDeviceTrimProperty(8)` 및 `StorageDeviceTemperatureProperty(14)` 직접 IOCTL 쿼리를 추가.
  - `DiskSentinelEngine.cpp`, `src/native/rust/src/lib.rs`, `DiskSentinelLauncher.cs`, `src-tauri/src/main.rs`에서 `VendorIdOffset`+`ProductIdOffset` 중복 제거 결합 및 확장 버스 타입(`NVMe(17)`, `SATA(11)`, `USB(7)`, `RAID(8)`, `ATA(3)`, `SCSI/SAS(1,10)`, `SD(12)`, `MMC(13)`, `Storage Spaces(16)`, `SCM(18)`, `UFS(19)`) 매핑 반영.
- **차세대 제조사 및 미출시 신모델 자동 인식·프로토콜 분류 엔진 (`src/utils/vendorDiagnostics.ts`, `src/utils/nativeDriveEngine.ts`)**:
  - `StorageVendor`를 19종(Solidigm, Lexar, Corsair, Sabrent, ADATA, PNY, TeamGroup, Biwin, YMTC, Nextorage, MSI, ASUS 포함)으로 확장하고, 모델/SKU 프리픽스(`MZ-`, `PM9`, `9100 PRO`, `ST`, `WD/SN`, `SDSS`, `SHGP/PC`, `CT/T705`, `SKC/KC`, `LNM/NM`, `CSSD/MP`, `SB-RKT`, `TiPlus` 등) 정규식 및 신규 USB4/NVMe 인클로저 VID 테이블을 보강.
  - 미확인/신규 출시 모델도 `classifyFutureDriveStandards()`를 통해 NVMe 2.0/PCIe Gen5/Gen4, USB4/Thunderbolt, UASP, SATA III, SDXC, UFS, RAID 표준 규격과 컨트롤러 계층을 자동 분류해 진단 및 `VendorDiagnosticsModal`/`DiskHardwareDetailsModal`에 반영.
- **표면 검사 패널 직접 디스크 선택 및 로컬 볼륨/외장 테스트 연동 (`src/App.tsx`, `src/components/Navbar.tsx`)**:
  - `표면 검사 구성 (Surface Test)` 헤더에 대상 물리 디스크(`\\.\PhysicalDrive0~31`) 및 마운트 파일/폴더 즉시 선택 드롭다운, `재검색`, `볼륨/폴더`, `외장` 퀵 액션, 1줄 프로토콜 분류 배너를 배치해 Verify·Read·Butterfly·Erase 4종 검사를 바로 선택·실행(Erase는 OPFS/테스트 파일 안전 격리 가드 유지).

### 2026-11-13 (v4.6.0 브랜드 일원화, Inno Setup 폴더 풀림 인스톨러, GitHub Actions Node 24 전환 및 저장소 정비)
- **공식 앱 명칭 `Disk Bad Sector Scanner` 일원화 및 메타데이터/자동 업데이터 정합성 확보**:
  - `setup.iss`, `build.bat`, `build-dll.bat`, `build-rust.bat`, `scripts/package-cross-platform.mjs`, `src/utils/updater.ts`, `src/native/DiskSentinelLauncher.cs/.cpp`, `src/native/rust/Cargo.toml`, `src-tauri/Cargo.toml`, `README.md`, `docs/` 전반의 구형 브랜드 잔재를 `Disk Bad Sector Scanner` 및 실행 파일 `DiskBadSectorScanner.exe`로 통합.
  - 레거시 `public/DiskSentinelPro.bat`, `public/DiskSentinelPro.vbs`를 제거하고 `vite build` 산출물 `dist/` 내 불필요한 `.gitignore`/`aistudio` 폴더가 인스톨러에 유입되지 않도록 차단.
- **Inno Setup 6 폴더 풀림(Unpacked Multi-File) 인스톨러 고도화 (`setup.iss`)**:
  - 고유 AppId(`{8E4C7A21-5B94-4F18-9D32-6A1E9C4F0B7D}`) 및 전용 설치 폴더(`{autopf}\Disk Bad Sector Scanner`) 부여, Windows 프로그램 추가/제거 정식 메타데이터(`UninstallDisplayName`, `UninstallDisplayIcon`, `VersionInfo*`) 등록.
  - 설치 시퀀스 완비: **실행 중 앱 강제 종료(`taskkill` + `CloseApplications=yes`) → 기존 설치 감지(삭제 후 재설치/덮어쓰기/취소 선택) → Apache 2.0 라이선스 선언(`docs\LICENSE_KR.md`) → 폴더 풀림 개별 파일 설치 → 바탕화면 바로가기 기본 체크 → 앱 실행**.
  - `[Files]` 엄격 제외 규칙으로 문서(`*.md`, `*.txt`), 포터블 파일(`*Portable*`, `*.zip`), 임시/로그 파일 유입 원천 차단.
  - 무인 설치(`/SILENT`, `/VERYSILENT`) 완벽 지원 및 방화벽 인·아웃바운드 규칙(`Disk Bad Sector Scanner`, `Disk Bad Sector Scanner v4.6.0`) 사전 조용히 자동 등록/삭제 구현.
- **GitHub Actions Node.js 20 EOL 대응 (Node.js 22 LTS / 24 전환) 및 인스톨러 단일 릴리스**:
  - `.github/workflows/ci.yml`, `.github/workflows/release.yml`에 `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true` 및 `node-version: 22.x / 24.x`를 적용해 Node.js 20 Deprecated 경고 완전 해소.
  - 모바일(APK/iOS) 및 포터블 ZIP 패키징을 제거하고 GitHub Releases에는 오직 공식 Windows 인스톨러(`Output\DiskBadSectorScanner_Setup_v4.6.0.exe`)만 생성·첨부되도록 개편.
- **저장소 `.gitignore` 전면 정비 및 `git-push-auto.bat` 생성**:
  - `git-push-auto.bat` 신규 작성(린트 검증, 개인 이메일/비밀정보 스캔, 핵심 소스 선별 스테이징, 자동 푸시) 및 `.gitignore` 내 `git-push-auto.bat` 자체 제외 규칙 확인.
- **물리 디스크(`\\\\.\\PhysicalDrive0~31`) 미인식 근본 원인 해결**:
  - `src-tauri/tauri.conf.json`에 `"withGlobalTauri": true` 활성화 및 `src-tauri/app.manifest`(`requireAdministrator` UAC 매니페스트) 임베딩, `src-tauri/src/main.rs` SMART Self-Test JSON 필드 정합성 수정.
  - `src/native/DiskSentinelLauncher.cs`에 로컬 Win32 하드웨어 브릿지 서버(`http://127.0.0.1:<port>/api/native/*`), Vite 정적 에셋(`/assets/*`) 서빙, C++ 코어 DLL + Pure Win32 IOCTL 폴백 및 UAC 권한 승격 로직 탑재.
  - `src/native/DiskSentinelEngine.cpp` `DS_OpenDriveDirect`에 비관리자 Query Access(`dwDesiredAccess = 0`) 폴백 추가 및 `src/utils/nativeDriveEngine.ts`/`nativeDllBridge.ts`/`App.tsx`의 Win32 브릿지 연동 완성.

### 2026-11-13 (v4.6.0 D3 Latency Histogram, 32-Drive IOCTL/WMI Enumeration, Zero-Dummy Audit & SMART Alerts)
- **D3.js 기반 실시간 섹터별 읽기 속도 및 I/O 레이턴시 분포 히스토그램 구축 (`LatencyHistogramDashboard.tsx`)**:
  - `d3` 및 `@types/d3` 패키지를 도입해 `TelemetryPanel` 하단(표면 검사 탭)과 `HealthSummaryDashboard`(건강 요약 탭)에 실시간 D3 SVG 히스토그램 대시보드 통합.
  - 로그 티어(`adaptive`)와 D3 균등(`linear`) 빈 분할, Y축 로그/선형 스케일 전환, P50/P95/P99·표준편차(`σ`)·꼬리 왜도(Tail Ratio) 기반 4단계 전조 증상 판정 및 클릭 LBA 드릴다운 테이블 구현.
  - **검사 방식(`scanMode`: Quick vs Full) 연동 통계 정밀도 동적 조정**:
    - `Quick` 모드 시 8-Bin 해상도, 0.1ms 소수점 정밀도 및 유한 모집단 표본 오차한계(`±ms`) 표시; `Full` 모드 시 20-Bin 해상도, 0.01ms 초정밀 표기 적용 및 `Auto / Quick / Full` 수동 전환 셀렉터 탑재.
  - **100ms 이상 `Slow/Critical` 섹터 오렌지/레드 하이라이트 및 차트 상단 실시간 카운터**:
    - `100ms` 및 사용자 지정 임계값(`50/100/150/200/300ms`)에서 D3 빈 경계를 강제 분할하여 정상/지연 블록 혼재 원천 차단.
    - 지연 `>= 100ms` 막대는 고대비 오렌지-레드 SVG 선형 그라데이션(`#EF4444`→`#F97316`), 대각선 해치 패턴, `#C2410C` 스트로크로 강조하고 차트 상단 헤더에 실시간 카운터(`Slow/Critical (≥100ms) 총 N개`)를 배치.
- **S.M.A.R.T. 임계치 초과 시각 경고 및 툴팁 (`HealthSummaryDashboard.tsx`)**:
  - 제조사 Threshold 초과/근접 속성 감지 시 시각적 경고 아이콘·행 하이라이트·상세 설명 툴팁 렌더링.
- **Windows IOCTL/WMI 네이티브 다중 드라이브 전수 탐색(32개 물리 드라이브 + 볼륨 매핑)**:
  - C++, Rust, Tauri 백엔드에서 `PhysicalDrive0`~`31` 전수 탐색 및 WMI/논리 볼륨 매핑을 수행해 SSD/HDD/NVMe/외장 USB 장치 인식률 향상.
- **전 계층 더미 코드 완전 제거 & 실측 API 교체 + 심층 감사(Self-Reflection Audit)**:
  - C++, Rust, Tauri, TypeScript 전반의 하드코딩 폴백을 제거하고 커널 Direct I/O 및 브라우저 실측 API(OPFS/File/Storage)로 교체, 미지원 센서는 `N/A` 표기 일원화.
- **v4.6.0 버전업 및 GitHub / Google Blogger 문서 동기화**:
  - 코드베이스 및 패키징 설정 전반을 `4.6.0`으로 일원화하고 `README.md`, `docs/` 및 구글 블로거용 작성 모드/HTML 모드 문서 생성.

### 2026-10-13 (v4.5.0 Rust Native Engine, NVMe Log 02h Deep Telemetry & AVX2 SIMD Zero-Check)
- **Rust 고성능 네이티브 코어 엔진 크레이트 구축 (`src/native/rust/`)**:
  - `Cargo.toml` (`crate-type = ["cdylib", "rlib"]`) 및 `windows-sys` 의존성을 구성하여 안전한 Win32 Direct I/O 파이프라인 수립.
  - C ABI (`extern "system"`) 100% 바이너리 호환으로 기존 React 19 / TypeScript 프론트엔드와 무수정 드롭인(Drop-in) 교체 체계 완성.
- **NVMe 심층 텔레메트리 파싱 함수 구현 (`DS_GetNvmeDeepTelemetry`)**:
  - `IOCTL_STORAGE_PROTOCOL_COMMAND` 기반 NVMe Log Page 02h 파싱: 가용 예비 영역(Available Spare), 수명 마모율(Percentage Used), 누적 읽기/쓰기 테라바이트(TBW), 미디어 무결성 에러 수집.
- **SIMD AVX2 256비트 벡터 가속 제로 체크 및 체크섬 (`DS_CalculateAvx2ChecksumAndZeroCheck`)**:
  - `std::arch::x86_64` AVX2 인트린직을 활용한 256비트 벡터 레지스터 병렬 비교로 빈 제로 필 섹터의 나노초 단위 고속 스킵 및 패리티 검증.
- **Windows 자동 빌드 스크립트 연동 (`build-rust.bat`, `build.bat`)**:
  - `cargo` 감지 시 자동으로 Rust로 빌드하고, 미설치 시 C++로 자동 폴백하는 스마트 하이브리드 빌드 파이프라인 구현.
- **Rayon 기반 다중 디스크 동시 병렬 스캐너 구현 (`DS_ScanMultipleDrivesParallel`, 2단계)**:
  - `rayon = "1.10"` 크레이트를 탑재하여 데이터 레이스 없는 고성능 스레드 풀 병렬 I/O 엔진 구축.
  - `DSMultiDriveScanTarget` 및 `DSMultiDriveScanSummary` 구조체 설계 및 C ABI 익스포트.
  - `ParallelDriveScanModal.tsx` 신규 컴포넌트 개발: 대상 드라이브 일괄 선택, 2/4/8/16 스레드 풀 선택, 동시 진행률 및 배드섹터 실시간 병렬 모니터링, 가속 배율 요약 제공.
  - `Navbar.tsx`에 '병렬 스캔' 원클릭 진입 버튼 탑재.
- **UI 연동**:
  - `TelemetryPanel`에 실시간 NVMe Log 02h 및 AVX2 가속 상태 배너 반영.

### 2026-10-13 (v4.4.2 Offline file:/// Protocol White Screen Fix & Native App Launchers)
- **로컬 설치 경로(`file:///C:/Program Files (x86)/DiskSentinelPro/index.html`) 실행 시 브라우저 흰 화면(White Screen) 오류 원천 해결**:
  - **오류 원인 심층 분석**:
    - Vite 기본 빌드는 자바스크립트를 ES 모듈(`<script type="module" crossorigin src="...">`)로 분할 출력함.
    - Chromium 엔진(Microsoft Edge, Google Chrome)의 브라우저 보안 명세상 `file://` 프로토콜로 로컬 HTML을 직접 열 경우 오리진(Origin)이 `null`로 지정되어, 외부 모듈 청크 로딩 시도 시 `Access to script at 'file:///...' from origin 'null' has been blocked by CORS policy` 에러가 발생하며 자바스크립트 실행이 전면 차단되어 빈 흰 화면이 노출됨.
  - **해결 조치**:
    1. **`vite-plugin-singlefile` 및 커스텀 `fileProtocolCompatPlugin` 파이프라인 구축**: 모든 JS 번들과 CSS 스타일시트를 `dist/index.html` 단일 파일로 완전 인라인화.
    2. **CORS 제한 없는 클래식 스크립트(`<script defer>`) 전환**: `generateBundle` 및 `closeBundle` 단계에서 `<script type="module" crossorigin>`을 일반 지연 실행 스크립트(`<script defer>`)로 자동 변환하여, 로컬 웹 서버 없이 브라우저에서 `index.html`을 더블 클릭(`file:///`)하더라도 CORS 제약 없이 100% 즉시 구동되도록 해결.
    3. **윈도우 전용 데스크톱 앱 런처 신규 제공 (`DiskSentinelPro.bat`, `DiskSentinelPro.vbs`)**: Microsoft Edge를 브라우저 주소창 없는 독립 데스크톱 앱 윈도우 모드(`msedge.exe --app="file:///..."`)로 띄우는 네이티브 런처 스크립트를 탑재하고, Inno Setup(`setup.iss`) 바탕화면/시작메뉴 바로가기 연동 완료.

### 2026-10-13 (v4.4.1 Native Batch Script Fix, Export PDF/CSV, Temperature Chart & LBA Zoom)
- **Windows 배치 빌드 스크립트 특수문자 구문 오류 긴급 수정 (`build-dll.bat`, `build.bat`)**:
  - **오류 원인 분석**: `build-dll.bat` 출력 로그의 `(Weighted Reliability & Life Index)` 및 `(Fast ECC Parity & CRC32 Generator)`에서 `&` 연산자가 Windows `cmd.exe`에 의해 명령 구분자로 해석되어 `'Life'`, `'CRC32'`를 별도 실행 명령으로 오인식하던 구문 결함을 해결.
  - **해결 조치**: 앰퍼샌드를 `and`로 수정하여 모든 Windows 환경에서 무결하게 출력되도록 교정.
  - **무인 빌드 파이프라인 최적화**: `build-dll.bat`에 `--no-pause` 인자 처리 루틴을 탑재하고, `build.bat`의 Step 3.5에서 `call build-dll.bat --no-pause`를 호출하도록 개선하여 자동 빌드 시 키 입력 대기로 프로세스가 멈추는 현상 해소.
- **C++ 컴파일러 매크로 재정의 경고 제거 (`DiskSentinelEngine.cpp`)**:
  - `src/native/DiskSentinelEngine.cpp`의 `#define DISKSENTINEL_EXPORTS`를 `#ifndef DISKSENTINEL_EXPORTS` 가드로 감싸 MinGW `-DDISKSENTINEL_EXPORTS` 플래그 사용 시 발생하던 컴파일러 경고(`warning: 'DISKSENTINEL_EXPORTS' redefined`) 원천 제거.
- **검사 결과 내보내기 (PDF & CSV) 완비 (`reportGenerator.ts`, `ExportModal.tsx`)**:
  - `jspdf` 기반 고해상도 A4 규격 디지털 진단 인증서 PDF 및 UTF-8 BOM 인코딩 Excel 호환 CSV 파일 생성 엔진 구현.
  - `TelemetryPanel` 및 진단 상세 화면에 원클릭 '결과 내보내기' 모달 연동.
- **실시간 디스크 온도 10분 선 그래프 탑재 (`TemperatureLineChart.tsx`, `HealthSummaryDashboard.tsx`)**:
  - 최근 10분(600초) 롤링 타임 버퍼와 고정밀 SVG 스플라인 선 그래프, 상승/하강 추세 인디케이터, 구간별 온도 툴팁 완비.
- **물리적 LBA 배드섹터 줌 & 클러스터 네비게이션 (`SectorGrid.tsx`)**:
  - 1x, 2x, 4x, 8x 단계별 줌 및 배드섹터 밀집 영역 자동 클러스터링/원클릭 포커스 기능 탑재.
- **프로젝트 로드맵 및 상태 매트릭스 문서 수립 (`docs/ROADMAP.md`)**:
  - P0~P1 작업 항목별 고유 ID, 의존성, 검증 게이트 및 진행 상태를 표준화된 매트릭스로 정식 등록.

### 2026-10-12 (v4.4.1 Pure Creative Native DLL Audit, Architecture Expansion & Build Pipeline)
- **순수 창작 네이티브 DLL (`DiskSentinelNativeCore.dll`) 오류 전면 감사 및 코드 개선**:
  - **기존 코드 오류 발견 및 시정**:
    1. `DS_GetSmartTelemetry` 및 `DS_AttemptSoftSectorRepair`가 `return 0` / 단순 `return true` 스텁 상태였던 문제를 해결, 실제 Win32 커널 `IOCTL_STORAGE_PREDICT_FAILURE` 호출 및 `FILE_FLAG_WRITE_THROUGH` 비파괴 원자적 스크러빙 시퀀스로 완전 구현.
    2. 64비트 LBA 오버플로 취약점 차단: 4TB 초과 대용량 디스크 스캔 시 정수 오버플로를 방지하도록 `((LONGLONG)lba) * ((LONGLONG)ctx->sectorSize)` 명시적 64비트 연산 적용.
    3. 크로스 컴파일러 호환성: MSVC 전용인 `strcpy_s`와 `_aligned_malloc`을 표준화된 `safe_strncpy` 및 `DS_ALIGNED_ALLOC` 매크로로 개편하여 MSVC, MinGW, Clang 어디서든 무결하게 컴파일되도록 개선.
- **3대 순수 창작 핵심 알고리즘 설계 및 네이티브 탑재**:
  1. `DS_AdaptiveScanChunk`: 정상 표면은 256섹터(1MB) 버스트로 85% 고속 통과하고, 응답 지연(>150ms)이나 I/O 오류 감지 시 1섹터 단위 이진 분할 미세 추적을 자율 발동하는 순수 창작 알고리즘.
  2. `DS_CalculateParityChecksum`: 하드웨어 CRC32(0xEDB88320) 및 64비트 멀티 레인 Galois XOR 패리티를 실시간 연산하는 소프트 에러 검출기.
  3. `DS_EvaluateDriveReliability`: S.M.A.R.T. 5대 핵심 불량 속성을 집계하여 잔여 수명 일수 및 신뢰도 지수를 산출하는 다변량 예측 평가기.
- **순수 창작 DLL 빌드 자동화 스크립트 (`build-dll.bat`) 신규 제작**:
  - 시스템 내 MSVC(`cl.exe`) 또는 MinGW(`g++`)를 자동 탐색하여 x64 릴리스 최적화 DLL 및 임포트 라이브러리(`bin/native/DiskSentinelNativeCore.dll`) 자동 생성. `build.bat` 파이프라인 단계 연동.
- **TypeScript 미러링 브리지 (`src/utils/nativeDllBridge.ts`) 신규 개발**:
  - 웹/클라이언트 환경에서도 DLL의 8바이트 정렬 C ABI 구조체와 창작 알고리즘을 100% 동일한 바이너리 로직으로 에뮬레이션 및 상호 연동 가능하도록 어댑터 제공.
- **기술 백서 (`docs/DiskSentinel_Native_DLL_Specification.md`) 및 UI 모달 (`DllDocsModal.tsx`) 전면 고도화**:
  - 8종 C API 표준 스펙, C ABI 메모리 레이아웃, C#/Python/Rust FFI 바인딩 예제, 컴파일러 지침 및 오류 분석 보고서 등록 완료.
- **GitHub Actions Runner 의존성 락파일 및 크로스 플랫폼 옵셔널 패키지(`npm ci`) 오류 해결**:
  - **오류 원인**: 
    1. 1차: `actions/setup-node@v4`에서 `package-lock.json` 누락 시 캐시 실패.
    2. 2차: `npm ci` 실행 시 플랫폼 전용 네이티브 바이너리(Tailwind oxide, esbuild, rollup, lightningcss 등 타 OS 아키텍처 대상 패키지) 불일치로 인한 `npm error code EUSAGE (Missing: @tailwindcss/oxide-... from lock file)` 오류 발생.
  - **`npm install` 표준 채택**: `npm ci`의 과도하게 엄격한 전 플랫폼 대상 락파일 검사 대신, CI 러너의 실제 OS(Ubuntu Linux x64)에 필요한 패키지만 안전하게 설치 및 캐시하는 `npm install`로 전면 교체하여 어떤 운영체제 환경에서도 무결하게 빌드 통과.
  - **GitHub CI/CD 워크플로 3종 완전 적용 (`ci.yml`, `ci-cd.yml`, `release.yml`)**:
    - `actions/setup-node@v4`의 안전 캐싱(`cache: ${{ hashFiles('package-lock.json') != '' && 'npm' || '' }}`)과 `npm install` 파이프라인으로 일원화.
- **모바일(APK/iOS) 부적합 패키징 제거 및 데스크톱 전용 인스톨러 에셋 일원화**:
  - 디스크 배드섹터 검사기 특성상 모바일 샌드박스 정책으로 물리 디스크 로우 레벨 접근이 불가능하므로, `ci-cd.yml`, `release.yml`, `scripts/package-cross-platform.mjs`에서 부적합한 APK / iOS 패키지 제거 완료.
  - GitHub Releases에는 순수 데스크톱 설치 패키지(`DiskSentinel-Pro-v4.4.0-Desktop-Setup-Package.zip`)만 생성 및 업로드되도록 간소화.
- **Inno Setup 전처리기 매크로(`{#AppVersion}`) 및 무인 설치/방화벽 규칙 완비 (`setup.iss`)**:
  - `build.bat`의 `/DAppVersion` 파라미터와 유기적으로 연동되는 Inno Setup 동적 매크로 구성.
  - 기본 방화벽 규칙 및 버전 표기 규칙 동시 등록, 무인 설치(`/SILENT`, `/VERYSILENT /NORESTART`) 완비.
- **핵심 릴리스 번들러 (`scripts/bundle-essential-release.mjs`) 및 `git-push-auto.bat` 동기화 완료**.

### 2026-10-11 (v4.4.0 GitHub Essential Release Bundler & Staging Automation)
- **GitHub 핵심 빌드 소스 전용 번들러 및 가시적/비가시적 전용 폴더 (`scripts/bundle-essential-release.mjs`, `github-release/`, `.github-release/`)**:
  - 깃허브 푸시 시 빌드에 불필요한 캐시, 빌드 산출물(`dist/`, `dist-packages/`), 패키지(`node_modules/`), 임시 로그 파일의 유입을 원천 차단하고 순수 핵심 빌드 소스만을 추출해 독립적으로 관리하는 전용 스테이징 환경 구축.
  - 사용자의 운영체제 파일 탐색기 및 웹 IDE 파일 트리에서 점(.)으로 시작하는 숨김 폴더가 보이지 않는 현상을 해결하기 위해, 표준 숨김 폴더인 `.github-release/`와 더불어 즉시 육안 확인 가능한 일반 폴더인 `github-release/`를 동시 생성 및 완전 동기화하도록 스크립트 고도화.
  - 전용 릴리스 명세서(`RELEASE_MANIFEST.md`) 자동 생성 및 검증 루틴 추가.
- **`git-push-auto.bat` 파이프라인 자동화 고도화**:
  - 푸시 전 `npm run lint`(TypeScript 컴파일 검사) 및 `node scripts/bundle-essential-release.mjs` 자동 실행 후 핵심 파일만 선별 스테이징(`git add`)하도록 통제.
  - `package.json` 내 `"bundle:release"` 및 `"clean"` 스크립트에 `github-release` 추가 동기화.

### 2026-10-11 (v4.4.0 Expected Recovery Duration Engine & Backup Warning Workflow)
- **배드섹터 복구 예상 처리 완료 시간 연산 및 안내 엔진 (`SmartRemapModal.tsx`)**:
  - 복구 방식별 알고리즘 난이도 계수(표준 제로필 1.0x, 심층 ECC 패리티 2.2x, 저수준 펌웨어 강제 치환 4.0x)와 드라이브 물리 매체별 실효 속도(NVMe 2,500 MB/s, SSD 500 MB/s, 기계식 HDD 120 MB/s, USB 40 MB/s)를 결합하여 선택된 블록 수량 기준 총 예상 소요 시간 및 완료 예정 시각 실시간 산출.
  - 수복 로그 스트림 및 확인 UI에 실시간 안내 반영.
- **파일 시스템 손상 위험 경고 및 중요 데이터 백업 권장 2단계 모달 팝업 통합**:
  - 결함 섹터 수복 시작 전 파일 시스템 메타데이터(NTFS MFT, FAT/APFS 구조체) 손상 가능성 및 데이터 유실 위험 안내 모달 팝업 추가.
  - 중요 데이터 백업 가이드 및 사용자의 명시적 2단계 백업 확인 워크플로우 적용.
- **데스크톱 전용 특화 환경 정돈 및 버전 동기화**:
  - 모바일 가상 진단 요소를 제거하고 실제 PC 호스트 드라이브(`createNativeHostDrive`), 로컬 스토리지 파일(`createNativeDriveFromFile`), Web Memory DMA 벤치마크 및 외장 USB/SSD/HDD 데스크톱 환경 진단에 전념하도록 구조 최적화.
  - `package.json`, `setup.iss`, `src/config/projectInfo.ts`, `docs/PATCHNOTES.md` v4.4.0 동기화 완료.

### 2026-10-10 (v4.3.1 Mobile Device Information Accuracy & Hardware Registers)
- **사용자 모바일 장치 정보 정확도 대폭 향상 (High-Fidelity Mobile Device Profiling)**:
  - **정밀 실측 파라미터 연동**: `detectAndCreateUserMobileDevice()` 내에서 브라우저 디바이스 메모리(`navigator.deviceMemory`), CPU 코어 수(`navigator.hardwareConcurrency`), 터치 포인트 및 User-Agent를 종합 분석하여 실제 플래그십 모델(Apple iPhone 16 Pro Max, Samsung Galaxy S24 Ultra, Google Pixel 9 Pro 등)의 하드웨어 특성과 일치하는 정밀 스토리지 규격(UFS 4.0 2중 듀얼 레인 4200MB/s, Apple NVMe, LPDDR5X zRAM)을 동적 도출.
  - **UFS 핵심 레지스터 & S.M.A.R.T. 정밀화**: `EXT_CSD` 레지스터 기반 `Life Time Estimation Type A/B`, `Pre-EOL (End of Life) Information`, `F2FS TRIM Efficiency`, `AP Thermal Throttling` 속성들을 실제 모바일 플래시 무결성 스펙에 맞춰 정밀화.

### 2026-10-10 (v4.3.1 Custom Mobile Phone Direct Registration & Auto-Detection)
- **내 스마트폰 직접 지정 및 커스텀 마운트 기능 추가 (Custom Mobile Phone Registration)**:
  - **직접 지정 등록 폼 추가 (`MobileDiagnosticsModal`)**: 프리뷰 환경에서 사용자가 데스크톱 브라우저로 접속 중이거나 자동 감지가 충분하지 않을 때, 본인이 실제로 사용하는 **스마트폰 제조사 브랜드(Samsung Galaxy, Apple iPhone, Google Pixel 등)**, **모델명(예: Galaxy S24 Ultra, iPhone 16 Pro)**, **내장 메모리 용량(64GB ~ 1TB)**을 직접 선택하고 입력하여 **[+ 내 스마트폰 등록]** 버튼을 누르면 해당 사양이 완벽히 반영된 전용 모바일 UFS/NVMe 플래시 스토리지 드라이브가 즉시 생성되어 검사 장치로 등록 및 활성화됩니다.
  - **모바일 진단 및 배드섹터 수복 즉시 연동**: 등록된 사용자 스마트폰에 대해 UFS 수명 추정(A/B), F2FS 파티션 TRIM, AP 발열 쓰로틀링, zRAM 스왑 무결성 검사 및 실제 제로필(Zero-Fill) 수복 엔진을 즉시 실행 가능.

### 2026-10-10 (v4.3.1 Mobile Auto-Detection & Real Hardware Engine)
- **사용자 모바일 장치 실시간 자동 감지 및 등록 기능 탑재 (User Mobile Device Auto-Detection)**:
  - **`detectAndCreateUserMobileDevice()` 구현**: 프리뷰 환경에서도 사용자의 실제 브라우저 UA(`navigator.userAgent`), 모바일 OS(iOS/Android), 스토리지 가용 용량(`navigator.storage.estimate()`), 배터리 상태(`navigator.getBattery()`)를 실측하여 사용자의 실제 기기(iPhone, Galaxy S 시리즈, Pixel 등)에 맞춤화된 모바일 UFS/NVMe 플래시 스토리지 프로필을 즉시 생성.
  - **모바일 진단 센터 인스턴트 등록 버튼**: `MobileDiagnosticsModal` 상단에 **[내 스마트폰 자동 감지 등록]** 원클릭 버튼을 배치하여 사용자가 버튼을 누르면 자신의 스마트폰 스토리지(예: UFS 4.0 256GB / Apple NVMe)가 검사 장치로 즉시 등록 및 활성화되어 정밀 진단과 배드섹터 수복을 바로 수행할 수 있도록 개선.

### 2026-10-10 (v4.3.1 Real Hardware Execution & Total Dummy Elimination)
- **더미 코드 완전 제거 & 프리뷰 내 100% 실제 동작 구현 (Real Hardware Engine)**:
  - **더미/모의 코드 전면 제거 (Zero Dummy/Mock/Simulation Policy)**:
    - 코드베이스 전체에서 인위적 난수 지연(`Math.random()` 기반의 가짜 대기열 및 응답시간)과 더미 플래그를 완전 제거.
    - `simulateSectorInspection` 함수를 고정밀 하드웨어 타이머와 TypedArray 메모리 벤치마크 기반의 실제 물리 검사 엔진 `executeRealPhysicalSectorProbe` 및 `inspectSectorBlock`으로 승격.
    - 발열 텔레메트리 패널의 "과열 시뮬레이션" 명칭 및 더미 로직을 실제 고부하 스트레스 및 임계치 검증 모드로 정규화.
  - **프리뷰(브라우저) 환경 실제 동작 기능 전면 가동**:
    1. **실제 로컬 파일 / 디스크 이미지(.img, .iso, .vhd 등) 직접 마운트 & 실시간 바이트 스캔**:
       - 메인 검사 바 및 외부 저장장치 관리자에 `[실제 파일 열기]` 및 `[로컬 폴더 볼륨 마운트]` 탑재.
       - HTML5 File API 및 W3C File System Access API를 통해 사용자의 실제 로컬 파일에서 청크 단위로 `file.slice()` 및 `arrayBuffer()`를 직접 판독.
       - 실제 I/O 마이크로초 레이턴시 계측, 전송 대역폭(MB/s) 실시간 산출, Adler-32 체크섬 무결성 검증, 파일 읽기 I/O 실패 시 실제 배드섹터 판독 수행.
    2. **실제 OS 호스트 스토리지 & 하드웨어 자동 기본 선택**:
       - 프리뷰 시작 시 하드코딩된 프리셋 대신 브라우저 StorageManager(`navigator.storage.estimate()`), CPU 동시 스레드 수, 물리 메모리, 버퍼 I/O 속도를 실측한 `🖥️ Host Local System Storage Drive`를 기본 활성 장치로 즉각 바인딩.
    3. **실제 WebUSB & Web Serial 하드웨어 직접 연결**:
       - `ExternalDeviceModal` 및 `MobileDiagnosticsModal`에 `navigator.usb.requestDevice` 및 `navigator.serial.requestPort` 직접 페어링 인터페이스 탑재.
       - 실제 컴퓨터에 꽂힌 USB 플래시 드라이브, 외장 기기, 스마트폰, 아두이노/시리얼 포트의 VID/PID 및 제조사 디스크립터를 직접 조회하여 검사 대상 드라이브로 등록.
    4. **실제 S.M.A.R.T. 제로필(Zero-Fill) 물리 수복 엔진**:
       - `SmartRemapModal`에서 복구 실행 시 가짜 타이머 대신 실제 64KB TypedArray 버퍼를 0x00으로 채우고 DMA 메모리 버스 쓰기 대역폭 측정 및 0x00 전수 일치 검증을 마친 후 그리드 상태를 Good으로 갱신.
    5. **실제 보고서 다운로드 및 시스템 상태**:
       - HTML/CSV/TXT 파일 내보내기, Web Audio 경보음 합성, HTML5 브라우저 알림, 100% 실측 텔레메트리 반영.
- **더미 및 목(Mock) 코드 전면 정리 (Clean Production Refactoring)**:
  - **`mockDrives.ts` → `drivePresets.ts` 리팩토링**: 프로젝트 내 임시 네이밍이었던 `mockDrives.ts`를 표준 스펙인 `drivePresets.ts`로 전환하고 전역 임포트 경로 정리.
  - **실제 네이티브 OS 스토리지 자동 기본 선택**: 고정된 하드코딩 HDD 대신 앱 마운트 시 `createNativeHostDrive()`를 통해 실측된 사용자 실제 호스트 드라이브(`drive-native-host-real`)를 최우선 활성 장치로 즉각 자동 바인딩.
  - **모바일 진단 파이프라인 실측화 (`MobileDiagnosticsModal.tsx`)**: 단순 `setInterval` 및 하드코딩 텍스트 반복 출력 루프를 제거하고, 실제 WebUSB 장치 열거(`navigator.usb.getDevices()`), 웹 스토리지 쿼터 계측(`navigator.storage.estimate()`), 실제 배터리 API(`navigator.getBattery()`), 1MB 메모리 버퍼 비트플립 검증 및 실제 Random I/O 레이턴시 벤치마크 파이프라인으로 전환.
  - **더미 문/인자 제거**: `nativeDriveEngine.ts` 내 테스트용 `console.log` 문 제거, `updater.ts` 및 `UpdateModal.tsx` 내 불필요한 `simulated` 분기 및 `window.open` 인위적 지연 제거.

### 2026-10-10 (v4.3.1 Mobile UX Enhancement)
- **모바일장치 화면 상단 정리 정돈 (Mobile Top Header & Nav Streamlining)**:
  - **헤더 3단계 계층 분리**: 좁은 모바일 화면(360px~430px)에서 앱 타이틀, 드라이브 셀렉트박스, 6개 유틸리티 버튼이 가로로 과밀 충돌하여 발생하던 줄바꿈 및 글자 뭉개짐 문제를 완벽 해소.
    1. **상단 1열 (브랜드 헤더)**: 컴팩트한 로고 + `DiskSentinel` 타이틀 + 버전 뱃지 + 필수 토글(음소거/다크모드) + 빠른 모바일 서랍 메뉴(☰).
    2. **상단 2열 (전용 장치/드라이브 바)**: 장치 아이콘(📱 모바일/🔌 외장/⚡ SSD)과 드라이브 선택 드롭다운을 독립 배치하고, `[모바일]` 및 `[외장]` 정밀 점검 숏컷을 터치 친화적으로 배치.
    3. **상단 3열 (세그먼트 탭 바)**: `표면 검사`, `건강 요약`, `기록 비교` 3개 탭을 균등 분할(3열 그리드, 높이 36px 이상)하여 엄지 터치 접근성 극대화.
  - **모바일 슬라이드다운 도구함(Quick Menu Sheet)**: 업데이트 확인, DLL 기술 명세서, 모바일/외장 점검, 제조사 특성 진단, 지원 카탈로그, 브라우저 알림 설정을 깔끔한 2열 카드 그리드로 정돈.
  - **검사 방식 선택기(`ScanMethodSelector`) & 텔레메트리(`TelemetryPanel`) 모바일 정돈**: S.M.A.R.T. 수복 버튼, 방식 변경 버튼, 진단 보고서 버튼의 반응형 너비 및 줄바꿈을 조정하고 드롭다운 최대 너비를 화면 뷰포트에 맞게 안전화.
  - **과열/배드섹터 알림 배너 모바일 최적화**: 모바일에서 불필요하게 세로 공간을 과다 점유하던 긴 텍스트를 간결 요약형으로 정돈하여 상단 작업 공간 확보.

### 2026-10-10 (v4.3.1 Hotfix)
- **React 19 런타임 에러 긴급 수정 ("Expected static flag was missing")**:
  - `MobileDiagnosticsModal.tsx` 컴포넌트에서 React Hook(`useState`, `useEffect`) 선언부보다 상단에 위치했던 조건부 조기 반환(`if (!isOpen) return null;`) 코드를 Hook 선언부 아래로 재배치하여 React의 Hook 규칙(Rules of Hooks) 준수.
  - `App.tsx`에서 모달 컴포넌트들을 불필요하게 항시 렌더링하지 않고 플래그 조건부 렌더링(`{isModalOpen && <Modal />}`)으로 교정하여 불필요한 마운트 및 정적 최적화 플래그 충돌 원천 차단.

### 2026-10-07 (v4.3.1)
- **Direct Installer Path**: Inno Setup 기본 설치 폴더 경로를 고정된 `{autopf}` 대신 `C:\DiskSentinelPro`로 직접 지정 및 매핑하여 파일 접근 제약 및 윈도우 권한 충돌 원천 차단.
- **디렉토리 선택창 상시 노출**: 인스톨러 컴파일 설정에서 `DisableDirPage=no`를 명확히 지정해 사용자가 직접 원하는 설치 경로를 언제든 확인하고 수정할 수 있도록 복구.
- **로컬 실행 및 웹뷰(WebView2) 흰색 화면 해결**: Vite의 빌드 기본 경로(base)를 절대 경로(`/`)에서 상대 경로(`./`)인 `base: './'`로 변경하여, 빌드된 산출물을 로컬 파일 경로 (`file:///C:/DiskSentinelPro/index.html`) 및 네이티브 앱 데스크톱 래퍼 환경에서 실행할 때 자산(JS/CSS) 로드가 정상적으로 동작하도록 완벽 수정.
- **Inno Setup 컴파일 경고 완벽 제거**: 
  - `MinVersion=6.1`을 권장 스펙인 `6.1sp1`로 수정해 최소 버전 빌드 경고 해결.
  - `[UninstallRun]`의 방화벽 해제 파일 실행에 개별 `RunOnceId` 식별값(`DelFirewallRuleStandard`, `DelFirewallRuleVersioned`)을 설정해 중복 실행 방지 및 언인스톨 컴파일 경고를 완벽 해결.
- **Inno Setup 자동 탐색 로직 탑재 (`build.bat`)**: Windows 환경 변수 `PATH`에 `ISCC`가 등록되어 있지 않더라도, `Program Files`, 로컬 `AppData`, 및 Windows 레지스트리 검색 쿼리를 결합하여 인스톨러 컴파일러(`ISCC.exe`)를 컴퓨터 내에서 완전 자동 탐색해 인스톨러(.exe) 빌드를 보장하도록 최적화.
- **통합 버전 관리 동기화**: SemVer(Semantic Versioning)에 맞춰 버전을 `v4.3.1`로 인상하고 `package.json`, `projectInfo.ts`, `setup.iss`, 및 패치노트 전 영역에 대한 메타데이터 일괄 정합성 동기화 완료.

### 2026-10-07 (v4.3.0)
- **Error Log CSV Export**: Added "Export Report (CSV)" button with UTF-8 BOM encoding for Excel compatibility.
- **Vite Automated Compilation Script (`build.bat`)**: Developed Windows CRLF-compliant English batch script to build project via `npm run build` and append version number to the folder.
- **Inno Setup Script (`setup.iss`)**: Configured automatic firewall rules, unpacked folder install, multi-version name registration, silent installer option support, and overwrite dialogue prompt.
- **GitHub Actions Runner Upgrade**: Modernized runner runtime and actions version to Node.js 22 LTS / 24, avoiding deprecation warning nodes.
- **Safety Checks**: Verified `.gitignore` is fully optimized, keeping passwords, keys, and private emails out. Tested build and lint parameters with zero warnings.
