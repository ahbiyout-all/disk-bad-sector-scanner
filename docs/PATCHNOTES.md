# Disk Bad Sector Scanner (디스크 배드섹터 검사기) - Patch Notes & Versions

All notable changes to this project will be documented in this file. This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (MAJOR.MINOR.PATCH).

---

## [v4.7.4] - 2026-12-19
### Added & Enhanced
- **`UserRecoveryWizardModal` 실행·내보내기 훅 & Step 4 결과 배너 분리 (`src/hooks/useWizardScanRunner.ts`, `src/hooks/useWizardExportAndDocuments.ts`, `src/components/recoveryWizard/WizardStep4ScenarioBanners.tsx`)**:
  - `src/components/UserRecoveryWizardModal.tsx`를 **4,453줄 → 2,128줄(-2,325줄, 누적 7,714줄 대비 -72.4%)** 로 추가 슬림화.
  - **`useWizardScanRunner.ts`**: 스캔 실행(`handleRunWizard`), 깊이 상향(`handleEscalateScanDepth`), 범위 파티션 탐색(`handleProbeScopePartitions`), 파티션 내부 탐색·복귀(`handleBrowsePartitionFiles`, `handleReturnToPartitionWorkbench`), 일시정지/중단·로그 버퍼링 및 순수 헬퍼 5종(`resolveWizardLbaScope`, `mergeExpandedFoldersForArtifacts`, `reconcileSelectedArtifactIdsOnCompletion`, `buildWizardCompletionSummary`, `formatWizardElapsedTime`)을 분리.
  - **`useWizardExportAndDocuments.ts`**: 스트리밍 폴더/ZIP/CSV/JSON 내보내기, WinPE `X:` 램디스크·동일 드라이브 덮어쓰기 안전 가드(`checkRecoveryDestSafetyNative`, `ramDiskWarning`, `checkSameDriveOverwriteRisk`), `.dsscan.json` 저장/불러오기 및 순수 헬퍼 4종(`resolveExportTargetArtifacts`, `resolveWizardEngineLabel`, `buildScanDocumentTargetSnapshot`, `buildCsvExportNotice`)을 분리.
  - **`WizardStep4ScenarioBanners.tsx`**: `WizardStep4ScenarioBanners`(상태/깊이 상향/내보내기 진행/파티션 복구 워크벤치·`ddrescue`·비트 카빙·MFT·소거 결과 패널·BitLocker/LUKS 잠금 해제 안내) 및 `WizardStep4ExecutionLog` 추출.
- **CSV 아티팩트 목록 내보내기 노출 & Step 4 필터 초기화 UX (`src/utils/wizardStep4Export.ts`, `src/components/recoveryWizard/WizardStep4Toolbar.tsx`, `src/components/recoveryWizard/WizardStep4ArtifactTable.tsx`, `src/components/SimpleExplorerFileView.tsx`)**:
  - `buildArtifactCsv` 및 신규 `buildArtifactCsvFilename`을 전문가 Step 4 툴바(`CSV (count)`)와 간편 탐색기(`Export CSV` / `CSV 목록`) 내보내기 액션에 정식 연결해 선택/표시된 아티팩트를 UTF-8 BOM RFC-4180 CSV로 즉시 다운로드.
  - `WizardStep4Toolbar` 활성 필터 상태 및 `WizardStep4ArtifactTable` 빈 결과 상태에 원클릭 **`필터 초기화` / `Reset Filters`** 버튼을 추가해 다중 필터 탐색 복귀 동선 개선.
- **단위 테스트 확장 & 전 계층 버전(`v4.7.4`) 동기화 (`tests/wizardExecutionAndExportHooks.test.ts`, `tests/*.test.ts`)**:
  - `tests/wizardExecutionAndExportHooks.test.ts`(6개 테스트 케이스)를 신설하고 기존 테스트(`winpeEdition`, `wizardModularizationAndDemo`, `wizardStep4AndDemoFlow`, `desktopAuditFixes`)를 분리 구조에 맞춰 정합화해 전체 **102개 테스트(0 fail)** 통과.
  - 매니페스트, Rust 크레이트, C++ DLL, Win32/C# 런처, TS 브리지, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, 워크플로(`tauri-desktop.yml`), `README.md` 및 전체 활성 `docs/*`를 **`v4.7.4`**(`2026-12-19`)로 완전 동기화.

---

## [v4.7.3] - 2026-12-19
### Added & Enhanced
- **`UserRecoveryWizardModal` Step 4 모듈화 완료 (`src/components/recoveryWizard/WizardStep4{ProgressBanner,Toolbar,FolderTree,ArtifactTable}.tsx`, `src/utils/wizardStep4Export.ts`, `tests/wizardStep4AndDemoFlow.test.ts`)**:
  - `src/components/UserRecoveryWizardModal.tsx`를 **5,753줄 → 4,453줄(-1,300줄, 누적 7,714줄 대비 -42.3%)** 로 추가 슬림화하고 Step 4의 미사용 아이콘/유틸리티 임포트 18건을 정리.
  - **UI 모듈 4종 추출**: `WizardStep4ProgressBanner.tsx`(`WizardStep4InitialProgress` 초기 실행 HUD + `WizardStep4UnifiedBanner` 고정 2단 실시간/완료 배너), `WizardStep4Toolbar.tsx`(등급 트리아지 프리셋·폴더 구조/직접 복구/ZIP 저장·정규식/Glob 검색·다중 패싯 필터·구분 범례), `WizardStep4FolderTree.tsx`(접기형 디렉토리 트리 사이드바), `WizardStep4ArtifactTable.tsx`(정렬 가능 아티팩트 테이블·체크박스 선택·상태 배지·200건 페이지네이션).
  - **순수 내보내기/필터 유틸리티 분리 (`src/utils/wizardStep4Export.ts`)**: `computeGradeSummaryCounts`, `computeAvailableExtensions`, `filterAndSortRecoveryArtifacts`, `buildRecoveryManifestItem`, `buildRecoveryManifestJson`, `buildArtifactCsv`(UTF-8 BOM + RFC 4180 이스케이프), `buildRecoveredZipFilename`, `buildScanDocumentFilename`, `buildRecoveryReportFilename`.
- **배드섹터 체험 데모 → LBA 파일 역추적 & 진단 보고서 미리보기 연동 (`src/utils/demoScanScenario.ts`, `src/components/{BrowserSimulatorStrip,LbaFileTracerModal,ScanCompletionSummaryModal,ReportModal,RecoveryWorkbench,AppModals}.tsx`, `src/App.tsx`)**:
  - `demoScanScenario.ts`에 전용 데모 볼륨(`drive-browser-image-demo-bad-sectors-8mb`) 전용 순수 헬퍼 `getPrimaryDemoBadLba()`, `describeDemoFaultForLba()`, `getDemoFaultSummary()`를 추가(실제 물리 드라이브·정상 8MB 샘플·사용자 마운트 이미지에는 항상 `null`).
  - `BrowserSimulatorStrip`에 **`불량 LBA 역추적` (`Trace LBA #10,752`)** 및 **`보고서 미리보기` (`Preview Report`)** 단일 행 액션을 추가하고, `LbaFileTracerModal`에는 활성 결함 구역 안내·4개 시뮬레이션 구역 퀵 점프 버튼·보고서 미리보기 연동을, `ScanCompletionSummaryModal`과 `ReportModal`에는 시뮬레이션 면책 고지·4개 결함 구역 표·`불량 LBA 역추적` 바로가기를 통합.
- **단위 테스트 확장 & 전 계층 버전(`v4.7.3`) 동기화**:
  - `tests/wizardStep4AndDemoFlow.test.ts`(6개 테스트 케이스)를 신설해 전체 **96개 테스트(0 fail)** 통과.
  - 13종 CI 매니페스트/네이티브 진입점, 5종 C++ DLL, TS 브리지, `UserRecoveryWizardModal.tsx`, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, 워크플로(`tauri-desktop.yml`), 테스트, `README.md` 및 전체 활성 `docs/*`를 **`v4.7.3`**(`2026-12-19`)로 완전 동기화.

---

## [v4.7.2] - 2026-12-19
### Added & Enhanced
- **`App.tsx` 훅 기반 슬림화 & 가이드형 메인 화면/시뮬레이터 정비 (`src/App.tsx`, `src/hooks/*`, `src/components/{GuidedGoalCards,BrowserSimulatorStrip,EmptyDriveOnboardingCard,AppModals,AppFooter,ErrorLogsView,BackgroundTelemetryRefresher,WinpePowerConfirmModal}.tsx`, `tests/appCleanupAndSimulator.test.ts`)**:
  - `src/App.tsx`를 **4,380줄 → 1,082줄**로 대폭 축소하고 하드웨어·WinPE·표면검사·Watchdog/기록·환경설정·마법사·커맨드 팔레트·안전 가드 상태를 8개 전용 훅(`useHardwareDrives`, `useWinpeSession`, `useSurfaceScanEngine`, `useWatchdogAndHistory`, `useAppPreferences`, `useRecoveryWizardController`, `useCommandPaletteAndShortcuts`, `useHardwareSafetyEffects`)으로 분리.
  - 첫 화면에 일상 작업용 **`GuidedGoalCards`** 를 전면 배치하고 고급 기술자 탭/사이드바 메뉴는 토글 뒤로 정돈했으며, 웹 미리보기 모드에서는 **`BrowserSimulatorStrip`** 과 로컬 이미지(`.img/.dd/.bin`) 마운트 CTA로 깔끔하게 안내.
- **`UserRecoveryWizardModal` 모듈화 분할 및 원클릭 배드섹터 체험 스캔 시나리오 (`src/hooks/useWizardWindowLayout.ts`, `src/components/recoveryWizard/*`, `src/utils/demoScanScenario.ts`, `src/utils/browserImageMount.ts`, `src/utils/nativeDriveEngine.ts`, `src/hooks/useHardwareDrives.ts`, `src/components/{BrowserSimulatorStrip,EmptyDriveOnboardingCard}.tsx`, `src/App.tsx`, `tests/wizardModularizationAndDemo.test.ts`)**:
  - `src/components/UserRecoveryWizardModal.tsx`를 **7,714줄 → 5,752줄(-1,962줄, -25.4%)** 로 슬림화하고 창 크기 조절·복원 훅(`useWizardWindowLayout`) 및 6개 전용 컴포넌트(`WizardStepIndicator`, `WizardStep1Scenario`, `WizardStep2Target`, `WizardStep3Config`, `WizardStep4PreviewPane`, `WizardFooterNav`)로 분리.
  - 웹 비주얼 시뮬레이터에 **원클릭 배드섹터 체험 스캔(`Demo Bad Sectors` / `배드섹터 체험 스캔`)** 을 신설하여 전용 가상 볼륨(`drive-browser-image-demo-bad-sectors-8mb`)에서만 4개 결함 구간(`slow`·`critical`·`bad`×2)을 결정론적으로 재현(`standard`/`multi_point`/`exhaustive_drill`/`full_surface` 전 모드 지원, 실제 물리 드라이브 및 일반 로컬 이미지 무간섭).
  - 신규 단위 테스트(`tests/appCleanupAndSimulator.test.ts`, `tests/wizardModularizationAndDemo.test.ts`)를 포함한 전체 **90개 테스트** 검증 완료.
- **전 계층 버전(`v4.7.2`) 동기화 & `docs/` 전수 갱신**:
  - `package.json`, `package-lock.json`, `projectInfo.ts`(`2026-12-19`), `tauri.conf.json`, `tauri.winpe.conf.json`, Cargo/매니페스트(`src-tauri`, `rust`, `winpe-lite`, `app.manifest`), 런처(`C++/C#/Rust`), 6종 C++ DLL, Tauri Rust 패리티, TS 브리지, `UserRecoveryWizardModal.tsx`, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, 워크플로(`tauri-desktop.yml`), 테스트, `README.md` 및 전체 `docs/*`를 **`v4.7.2`** 로 완전 동기화.

---

## [v4.7.1] - 2026-12-18
### Added & Enhanced
- **WinPE Full All-in-One 에디션 신설 및 GitHub Releases 자동 배포 (`scripts/package-winpe.mjs`, `.github/workflows/tauri-desktop.yml`, `build-winpe.bat`, `src-tauri/tauri.winpe.conf.json`, `package.json`)**:
  - 용량 제한 없이 WinPE 환경에서 **전체 데스크톱 UI와 모든 진단·복구 기능을 그대로 구동하는 Mode 4(`DiskBadSectorScanner-WinPE-Full-AllInOne-v4.7.1-x64.zip`)** 를 GitHub Actions 릴리스 자산에 추가.
  - CI 워크플로우에 `Provision Full WebView2 Runtime` 단계를 신설해 Microsoft Edge WebView2 Fixed Runtime(`msedgewebview2.exe`) 동봉을 강제 검증하고, `Start_DiskSentinel_WinPE_Full.cmd`(Full WebView2 우선 부팅 + `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader` VGA 소프트웨어 렌더링 + 비정상 종료 시 Lite 자동 폴백), 6종 정적 CRT Native DLL, MSVC C++ 런타임(`vcruntime140*`/`msvcp140`/`concrt140`), `Inject_WinPE_BootWim.ps1 -Edition FullAllInOne`(512MB 스크래치 자동 설정 및 호스트 PC `mfplat.dll`/`d3d11.dll` 등 System32 WebView2 의존 DLL 브릿지)을 통합.
- **데스크톱 실기능·하드웨어 패스스루 & 트레이/알림 고도화 (`src/native/rust/src/lib.rs`, `src-tauri/src/main.rs`, `src/utils/recovery/deletedFilesScanner.ts`)**:
  - **NVMe Self-Test & ATA Security Erase 실구현 (`lib.rs`)**: `DS_StartSmartSelfTest` / `DS_GetSmartSelfTestStatus`에 NVMe Admin Device Self-test(`0x14`) 및 Log Page `0x06` 파서를 구현하고, `DS_ExecuteSanitizeAction`에 ATA `IDENTIFY(Word 128)` 검사 → `0xF1` → `0xF3` → `0xF4` 및 실패 시 `0xF6(TEMP_ERASE_PW)` 자동 롤백을 구현.
  - **순수 Rust `DeepRecover` IPC 폴백 (`main.rs`, `deletedFilesScanner.ts`)**: `DiskSentinelDeepRecover.dll` 미배치 환경에서도 `deep_recover_scan_media` / `deep_recover_read_artifact_bytes` / `deep_recover_read_artifact_with_report` / `deep_recover_extract_artifact_to_path`가 순수 Rust 코어(`rust-ipc-fallback`)로 완결 동작.
  - **Win32 UX 완결성 (`main.rs`)**: 파일/폴더/저장 대화상자 `hwnd_owner` 활성 창 소유권 부여, WinRT `ToastNotificationManager` 우선 발송(+ 6초 `NotifyIcon` 폴백), `Tray Guardian` 백그라운드 주기 모니터링 스레드(`spawn_background_tray_guardian_monitor` + `GUARDIAN_BG_SHUTDOWN`) 구축.
- **LBA 섹터 지도 호버 스케일 확대 & 통합 플로팅 툴팁 (`src/components/SectorGrid.tsx`)**:
  - 일반 DOM 그리드 타일(`hover:scale-[1.18]`, `cubic-bezier`, 향상된 그림자)과 50,000셀 HiDPI `<canvas>`(`scale(1.42)` 오버레이 하이라이트) 모두에서 부드러운 호버 확대 효과를 적용(`prefers-reduced-motion` 존중).
  - DOM/Canvas 통합 플로팅 툴팁(`#ID`, 상태, 지연시간/오류코드, 수복큐 여부, `LBA #start ~ #end`, `MB/s`)과 상/하 자동 반전 플립 및 뷰포트 가로/세로(`viewportWidth`, `viewportHeight`) 경계 클램핑을 구현.
- **삭제된 파일 복구 일상 언어 프리셋 & 비할당 카빙/포맷 차이 해설 (`src/utils/wizardDeletedPresets.ts`, `src/components/UserRecoveryWizardModal.tsx`, `tests/wizardDeletedPresets.test.ts`)**:
  - `DELETED_FILE_PRESETS` 6종 일상 언어 프리셋(`방금 지운 파일 빠르게 찾기`, `최근 삭제된 모든 파일 균형 스캔`, `지운 사진·이미지 모음`, `지운 문서·업무 파일`, `지운 동영상·녹음 파일`, `오래전에 지운 파일 끝까지 정밀 수색`)을 추가하고, 기존 `scanDepth`·파일 필터·저널/카빙·폴더 구조 옵션과 양방향 자동 동기화.
  - '포맷·초기화 드라이브 복구'와 '삭제된 파일 되살리기'의 스캔 방식 차이 및 '비할당 시그니처 카빙'의 원리를 일반 사용자 언어로 보완.
- **S.M.A.R.T. 임계치 기준 안내 · 민감도 프리셋 & 비차단 경보 명확화 (`src/utils/smartThresholds.ts`, `src/components/OptionsModal.tsx`, `src/components/HealthSummaryDashboard.tsx`, `src/components/HelpGuideModal.tsx`, `tests/smartAttributeCatalog.test.ts`)**:
  - 옵션 모달(`S.M.A.R.T. 임계치`)에 접기/펼치기 가능한 **3열 기준 해설(`원시값 ≥`, `점수 ≤`, `'위험'이 떠도 디스크를 못 쓰나요?`)**, **3단계 민감도 프리셋(`엄격 감시`, `표준 권장`, `완화 감시`)**, 속성 설명(`catalogInfo.note`), 현재 연결 드라이브의 실시간 Raw/점수 및 판정 상태 프리뷰를 추가.
  - `HealthSummaryDashboard`와 `evaluateSmartAttributeThreshold`가 하드웨어 사용 불가가 아님을 명확히 전달(`조기 백업 권고 (사용 가능)`, `주의 관찰`, `제조사 한계 초과`)하도록 문구를 개선하고, `HelpGuideModal` 용어 사전에 2종의 S.M.A.R.T. 가이드 항목을 추가.
- **WinPE 오프라인 복구 환경 전 계층 고도화 (`recovery_core.rs`, `winpe-lite`, `src-tauri/src/main.rs`, `nativeDriveEngine.ts`, `recoveryOverwriteGuard.ts`, `lbaImageCloner.ts`, `App.tsx`, `scripts/package-winpe.mjs`)**:
  - **공유 시스템 텔레메트리 & `X:` 램디스크 쓰기 가드(`recovery_core.rs`, `recoveryOverwriteGuard.ts`, `lbaImageCloner.ts`)**: `DISK_SENTINEL_FORCE_WINPE`/`WINPE_SIMULATE` 통합 감지, 펌웨어 모드(`UEFI`/`BIOS`), 가용 RAM 및 `X:` 스크래치 잔여량, 마운트 볼륨/오프라인 Windows OS 문자(`C:`/`D:`) 열거, 비부트 외장 USB 우선 안전 복구 경로 추천(`suggest_safe_winpe_output_root`, `suggestSafeRecoveryOutputDir`), 휘발성·저용량 `X:` 램디스크 덮어쓰기·오버플로·원시 `.img` 클로닝 차단(`check_winpe_ramdisk_write_risk`, `evaluateWinpePathSafety`, `validateCloneOutputPath`), `4Kn` 이미지 `4096B` GPT 자동 감지(`set_sector_size`), 불량 LBA CSV 내보내기, WinPE 전용 유틸리티(`cmd`/`diskpart`/`notepad`) 및 전원(`wpeutil reboot`/`shutdown`) 실행 헬퍼 구현.
  - **WinPE Lite 워크벤치 고도화 (`winpe-lite/src/ui.rs`, `win32_host.rs`, `main.rs`)**: `512B`/`4096B` 이미지 섹터 크기 전환·자동 감지, 대시보드 오프라인 진단 리포트 `.txt` 내보내기/클립보드 복사 및 볼륨별 원클릭 안전 복구 경로 지정, 표면 검사 지도 `첫 불량 이동`·`CSV 내보내기`·지연시간 범례, `WinPE 도구`(동적 `drvload <.inf>`·`_logs` USB 진단/CSV 번들 저장·Full WebView2 UI 전환·CMD/DiskPart/메모장/시스템 재부팅·종료 확인 모달), 다중 볼륨(`X:`/`C:`/`D:`~`Z:`/`<exe_dir>\Fonts`) CJK 폰트 탐지 및 미존재 시 배너 경고, `SPI_GETWORKAREA` 저해상도(`<= 1040×760` VGA) 자동 클램핑/최대화 및 `< 980px` 내비게이션 레일 축소, `WM_DEVICECHANGE(0x0219)` 실시간 USB 핫플러그(800ms 디바운스) 자동 새로고침, 커널 `Offline`/`Read-Only` 속성 조회 및 `온라인 전환`/`HW 읽기전용 잠금` 토글(`IOCTL_DISK_GET/SET_DISK_ATTRIBUTES`), 헤드리스 `--batch --out <report.json>` 저장 지원.
  - **Full WinPE WebView2, FAT32 4 GiB 가드 & 패키저 개선 (`src-tauri/src/main.rs`, `RecoveryWorkbench.tsx`, `UserRecoveryWizardModal.tsx`, `BitCarvingRecoveryModal.tsx`, `SectorHexPartitionModal.tsx`, `LbaImageClonerModal.tsx`, `App.tsx`, `scripts/package-winpe.mjs`, `tests/winpeEdition.test.ts`)**: `get_runtime_environment` 확장 및 `launch_winpe_utility`/`execute_winpe_power`/`load_winpe_inf_driver`/`launch_winpe_lite_ui`/`save_winpe_session_logs`/`set_winpe_disk_attributes` Tauri 커맨드 연동, `800×600` VGA 대응(`minWidth: 760, minHeight: 540` + 소형 모니터 자동 최대화), 전 계층 **FAT32 단일 파일 4 GiB(`4,294,967,295` bytes) 한계 사전 차단**(`check_fat32_4gb_file_limit`, `evaluateWinpePathSafety`, `validateCloneOutputPath`, `checkRecoveryDestSafetyNative`), `deep_recover_extract_artifact_to_path` 동일 드라이브 덮어쓰기 및 `X:`/FAT32 가드, 상단 **WinPE 운영 상태 바**(`DRV (.inf)`·`로그 저장`·`Lite UI` + 유휴 6초 볼륨 변경 감시), `Start_DiskSentinel_WinPE.cmd` 비-`X:` `TEMP`/`TMP` USB 리다이렉션 및 `X:` `Lite-First` 기본 부팅(`--full` 온디맨드 전환), `Inject_WinPE_BootWim.ps1` `-ScratchSpaceMB`·`-DriverPath`(`dism /Add-Driver /Recurse`) 지원 및 4대 WinPE 테스트 시나리오(`Scenario A~D`) 단위 테스트 검증 완료.
- **전체 장치 통합 현황 장치별 예측 수명 비교 & 내보내기 확장 (`predictiveAnalyticsBridge.ts`, `FleetOverviewDashboard.tsx`, `scanDiff.ts`, `winpe-lite/src/ui.rs`, `tests/fleetLifespan.test.ts`)**:
  - `summarizeDriveLifespanPrediction`으로 NVMe·SATA SSD·HDD·USB 매체별 Weibull 잔여 수명(RUL)·90일 고장 확률·마모율(`% Used`)·TBW 잔여 연수를 동기 요약하고, `FleetOverviewDashboard` 테이블에 정렬 가능한 **`예상 수명(Est. Lifespan)`** 컬럼·위험 경고 연계·CSV/JSON 내보내기 필드 및 WinPE Lite 좌측 패널 수명 요약을 추가.

### Fixed (Self-Reflection Deep Audit)
- **순수 Rust `DeepRecover` NTFS 상주(`Resident`) 파일 VBR 오독 및 `>2 TiB`/비정렬 `DiskSpans` 경계 교정 (`src-tauri/src/main.rs`)**:
  - `rust_deep_recover_scan_fallback`이 `RecoveryDataExtent::Resident(bytes)` 페이로드를 유실해 읽기/추출 시 볼륨 부트 섹터(`offset 0`)를 읽던 결함을 `RUST_DEEP_RECOVER_RESIDENT_CACHE` 인메모리 캐시(`(target, mft_record_number, size_bytes)`)로 해결해 상주 파일 미리보기·추출 무결성 복구.
  - `DiskSpans` 변환 시 복수 익스텐트이면서 모든 오프셋이 섹터 정렬 및 32비트 LBA 범위(`<= u32::MAX`) 내인 경우에만 `runs`를 생성하고, 단일 스팬·비정렬·`>2 TiB` 파일은 정확한 64비트 `offsetBytes` 경로를 유지하도록 보정.
- **Sanitize 오류코드 구분 & NVMe/복구 모달 UI 정합화 (`src-tauri/src/main.rs`, `HealthSummaryDashboard.tsx`, `BitCarvingRecoveryModal.tsx`, `SmartRemapModal.tsx`, `tests/desktopAuditFixes.test.ts`)**:
  - `execute_sanitize_or_trim_sync`에서 `win32_err == 19`(보안 동결)와 `win32_err == 50`(컨트롤러/드라이브 미지원) 메시지를 분리하고, `HealthSummaryDashboard` NVMe 드라이브에서 ATA 전용 `Conveyance` Self-Test 버튼 비활성화 및 부제(`0xD4`/`0x14`) 정합화.
  - `BitCarvingRecoveryModal`의 조건부 ECC 비트 표기 및 `SmartRemapModal`의 실제 Win32 I/O 동작과 일치하는 레이블 정렬 적용.
- **S.M.A.R.T. 판정 기준(`원시값 ≥` ↔ `점수 ≤`) 전환 시 비정상 임계치 쌍 잔존 & 복구 깊이 프리셋 잔존 오버라이드 수정 (`src/utils/smartThresholds.ts`, `src/components/OptionsModal.tsx`, `src/components/UserRecoveryWizardModal.tsx`)**:
  - `reconcileThresholdPairForModeSwitch` 순수 헬퍼를 신설해 모드 전환으로 `critical < warning` 또는 `> 255` 역전/범위 초과가 발생해도 즉시 유효한 쌍(카탈로그 기본값, 점수 스왑, 또는 모드 안전 기본값)으로 정규화하고 행 입력 초안(`rowDrafts`)·오류(`rowErrors`)와 새 규칙 추가 폼을 일관되게 동기화.
  - `UserRecoveryWizardModal`에서 `videos_audio` 등 부분 오버라이드를 포함한 프리셋을 적용한 뒤 기본 스캔 깊이 드롭다운(`scanDepth`)을 변경할 때 `scanDepthOverrides`가 남아 `full`(100%) / `standard`(4MB) 범위를 왜곡하던 문제를 초기화 동기화로 교정.
- **S.M.A.R.T. 대시보드 문구 일원화 & `SectorGrid` 뷰포트/줌/스크러버 라이프사이클 정리 (`src/components/HealthSummaryDashboard.tsx`, `src/components/SectorGrid.tsx`)**:
  - 게이지 호버 툴팁과 속성 인라인 배지·툴팁이 펌웨어 한계 초과(`제조사 한계 초과`)와 사용자 임계치(`조기 백업 권고`, `주의 관찰`)를 일관되게 구분하도록 교정.
  - `SectorGrid`에서 패닝·미니맵 스크러빙·줌(`zoomLevel`)·윈도우 이동(`windowStartIdx`)·렌더 모드 전환(`useDirectCanvas`)·블록 초기화 시 잔존 호버/툴팁 상태를 즉시 해제하고, 플로팅 툴팁에 `viewportHeight` 클램핑 및 좁은 화면 `max-w-[calc(100%-16px)]`/`truncate` 가드를 추가.
- **손상 GPT `SizeOfPartitionEntry` OOM/오버플로 방어 & WinPE LBA 포화 산술 보강 (`src/native/rust/src/recovery_core.rs`, `src/native/winpe-lite/src/ui.rs`, `src/utils/partitionParser.ts`)**:
  - 손상된 GPT 헤더의 비정상 `SizeOfPartitionEntry` 값(`u32::MAX` 또는 `< 128`)으로 인한 다중 GB 할당(OOM)·정수 오버플로 패닉·경계 외 슬라이스 접근을 차단하기 위해 Rust와 TS 양쪽 모두 `[128, 4096]` 클램핑 + `eOff + 128` 경계 검증 + 회귀 테스트(`corrupted_gpt_entry_size_does_not_overflow_or_oom`)를 추가하고, LBA→바이트 곱셈에 `.saturating_mul()` 적용.
- **전 계층 버전(`v4.7.1`) 동기화 & `docs/` 전수 갱신**:
  - `package.json`, `package-lock.json`, `projectInfo.ts`(`2026-12-18`), `tauri.conf.json`, `tauri.winpe.conf.json`, Cargo/매니페스트(`src-tauri`, `rust`, `winpe-lite`, `app.manifest`), 런처(`C++/C#/Rust`), 6종 C++ DLL, Tauri Rust 패리티, TS 브리지, `UserRecoveryWizardModal.tsx`, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, 워크플로(`tauri-desktop.yml`), 테스트 및 전체 `docs/*`(`MODULES.md`, `Native_EXE_Packaging_Guide.md`, `USB_Surface_Scan_Matrix_Specification.md`, `DiskSentinel_Native_DLL_Specification.md`, `RUST_MIGRATION_GUIDE.md` 포함)를 **`v4.7.1`**로 완벽 동기화.

---

## [v4.7.0] - 2026-12-11
### Added & Enhanced
- **S.M.A.R.T. 표준·제조사별 모델 정규식 DB 확장 & 48비트 Raw 디코더 (`smartDriveDatabase.ts`, `smartAttributeCatalog.ts`, `HealthSummaryDashboard.tsx`, `DiskHardwareDetailsModal.tsx`, `docs/SMART_Vendor_Database_Specification.md`)**:
  - **`smartmontools/drivedb.h` · `check_smartdb.json` 패턴 통합**: 13개 제조사/컨트롤러 제품군(Samsung DC/Consumer/SpinPoint, SandForce SF-2281, Kingston Phison S10~S12, Silicon Motion SM2258/SM2259, Crucial MX/Micron Enterprise, Intel/Solidigm, Toshiba/Kioxia HK4R `32MiB`, SK hynix, Seagate HDD/SSD, WD/SanDisk) ReDoS-Safe 모델 정규식 매칭 및 `VALUE` vs `RAW_VALUE` 평가 기준 적용.
  - **48비트 Hex 바이트 분해·단위 환산 & UI 강화**: `temp_minmax`, `seagate_48bit`(`u16Hi/u32Lo`), `hours_and_ms`, `lba_512b`, `gib_units`, `units_32mib`, `u16_words`, `bitfield_hex`, `percent_left` 디코더와 한국어 상세 설명, 미확인 속성 전용 필터, 사용자 지정 속성명·메모 편집(임계치 감시 연동) 및 시리얼 마스킹 기반 진단 JSON 기여 복사 탑재.
- **전 워크플로우 SI 십진법 속도 표기 & 적응형 다중요소 ETA 엔진 통합 (`src/utils/scanSpeedAndEta.ts`, `recoveryMediaIo.ts`, `deletedFilesScanner.ts`, `partitionScanner.ts`, `signatureCarver.ts`, `lbaTraceAndClone.ts`, `lbaFileTracer.ts`, `UserRecoveryWizardModal.tsx`, `ParallelDriveScanModal.tsx`, `LbaImageClonerModal.tsx`, `LbaFileTracerModal.tsx`, `TelemetryPanel.tsx`, `App.tsx`)**:
  - 표면 검사 기준과 동일한 **SI 십진법 메가바이트 속도(`1 MB/s = 1,000,000 B/s`)**(`computeSiThroughputMbSec`, `computeWeightedThroughputMbSec`)로 모든 검색·카빙·파티션 스캔·LBA 추적·ddrescue 클론 속도 표기 통일.
  - 일시정지 및 사용자 대기 시간(`pauseGapThresholdMs`)을 자동 배제하는 `AdaptiveScanProgressTracker`로 단기 EWMA + 중기 슬라이딩 윈도우 및 단계별·바이트 선형 보정을 결합해 정확한 실시간 **ETA(예상 남은 시간)** 산출 (`tests/scanSpeedAndEta.test.ts` 5개 단위 테스트 검증).
- **WinPE 전용 스탠드얼론 & 초경량 Pure-Rust 네이티브 GUI 에디션 (`src-tauri/src/main.rs`, `src-tauri/tauri.winpe.conf.json`, `src/native/rust/src/recovery_core.rs`, `src/native/rust/src/volume_crypto.rs`, `src/native/winpe-lite/`, `build-dll.bat`, `build-winpe.bat`, `build-winpe-lite.bat`, `scripts/package-winpe.mjs`, `.github/workflows/tauri-desktop.yml`, `tests/winpeEdition.test.ts`)**:
  - `HKLM\SYSTEM\CurrentControlSet\Control\MiniNT` 레지스트리 + `X:\` 부팅 경로 기반 `is_winpe_environment()` 자동 감지, 로컬 `./WebView2Runtime` Fixed Runtime·쓰기 가능 `WebView2Data` 자동 바인딩, Explorer 미실행 WinPE 환경 트레이/토스트 안전 바이패스 및 `get_runtime_environment` IPC 커맨드 제공.
  - **초경량 WinPE Lite 네이티브 GUI (`DiskBadSectorScanner_WinPE_Lite.exe`, 목표 4~8 MB)**: WebView2와 GPU 드라이버(OpenGL/DX11) 의존성을 완전히 제거하고 `egui 0.29` CPU 소프트웨어 래스터라이저(`sw_rasterizer.rs`) + Win32 GDI `StretchDIBits` 호스트(`win32_host.rs`) + `opt-level = "z"`/`lto = "fat"` 크기 최적화 프로필로 WinPE 기본 VGA 화면에서도 즉시 렌더링.
  - **순수 Rust 진단·전면 복구·포렌식·암호 복호화 코어 (`recovery_core.rs`, `volume_crypto.rs`, `smart_db.rs`, `speed_eta.rs`) & WinPE Lite 3-서브탭 UI (`src/native/winpe-lite/src/ui.rs`)**:
    - `ScanDepthMode(Quick/Deep/Full)`·`RecoveryScanMode(SmartAuto/DeletedOnly/CarvingOnly/DeletedAndCarving)`·`활성 파일 포함` 옵션을 지원하고, NTFS(`$MFTMirr`, `$Bitmap`, `$LogFile`, `$UsnJrnl`, `$I30` 슬랙, `$Recycle.Bin` `$I+$R`), 깊이 연동 FAT32/exFAT/ext4(JBD2·디렉토리 슬랙·익스텐트 트리·비트맵 충돌 검증), **28-시그니처 카빙**(OOXML/RIFF/MP4/PE/PDF/PNG/JPG 구조적 EOF 및 암호화 볼륨 카빙 차단 가드)을 구현.
    - **LBA 파일 역추적(`trace_lba_owners`)**, **Hex/섹터 전문가 비트 카빙(`parse_hex_stream` + `inspect_carve_buffer_bytes`)**, 다중 포맷 인스펙터 미리보기(`read_recovered_item_preview`), 폴더 계층 유지 토글 및 배드섹터 `0x00` 패딩 + CRC32 일괄 추출(`extract_recovered_item_to_file_advanced`)까지 데스크톱 복구 기능 전면 패리티 달성.
    - `ui.rs`에 3종 복구 서브탭(`삭제/카빙 복구` · `LBA 파일 역추적` · `전문가 비트 카빙`), 취소 가능한 `ProgressBar`, 검색·분류·충돌·확장자 필터, 9-컬럼 결과 테이블, 2열 미리보기 서랍, BitLocker/LUKS 헤더/오버레이 상태 배지 및 표면검사 지도 `"🧬 LBA 파일 역추적"` 바로가기 탑재.
  - **Tauri v2 2단계 물리 디스크 탐색, 트레이 복원 상태 보존 & Inno/포터블 CI 통합 (`src-tauri/src/main.rs`, `nativeDriveEngine.ts`, `App.tsx`, `.github/workflows/tauri-desktop.yml`)**:
    - `collect_physical_drives_sync(force_refresh)` 2단계 탐색(`ds_get_drive_basic_details` + 공유 `Arc` PCI DevNode 맵 + 논리 볼륨 백필/합성 폴백), `getTauriInvokeFn()`(`window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke`), 8000ms 타임아웃, 초기 콜드스타트 1회 자동 재시도(`startupAutoRetryDoneRef`) 및 수동 `"장치 재확인"` 강제 리프레시(`forceRefresh = true`)로 Tauri 앱 디스크 미인식 해소.
    - 시스템 트레이 최소화/복원 시 `topDrivesRef` + `visibilitychange` 복원 핸들러를 통해 선택된 디스크와 UI 작업 상태를 손실 없이 보존.
    - `.github/workflows/tauri-desktop.yml`에서 WinPE 빌드가 `target/release`를 덮어쓰기 전에 데스크톱 `DiskBadSectorScanner.exe` + `/MD` 6-DLL을 사전 스테이징하여 **Tauri Desktop 포터블 ZIP(`DiskBadSectorScanner-Desktop-Portable-v4.7.0-x64.zip`)** 과 **공식 Inno Setup 인스톨러(`DiskBadSectorScanner_Setup_v4.7.0.exe`)** 를 NSIS/MSI/WinPE 3종 ZIP과 함께 GitHub Releases에 일괄 첨부(WinPE 빌드 후 Desktop EXE 복원 포함).
  - **3가지 WinPE 배포 형태 일괄 지원 (`Mode 1 / Mode 2 / Mode 3`)**: Mode 1 단일 무의존 EXE(`DiskBadSectorScanner-WinPE-Lite-Single`), Mode 2 Lite + 정적 CRT(`/MT`, `-static`) 6-DLL(`DiskBadSectorScanner-WinPE-Lite`), Mode 3 Full WebView2 + Lite 공존 패키지(`DiskBadSectorScanner-WinPE`), `--lite`/`--full`/`--cli` 자동 폴백 `Start_DiskSentinel_WinPE.cmd` 및 `-Edition Full|LiteSingle|LiteDll|Both` DISM `boot.wim` 자동 주입 스크립트(`Inject_WinPE_BootWim.ps1`) 구현.
  - WinPE 부팅 시 현재 램디스크/부팅 미디어(`X:`)만 보호하고 오프라인 대상 시스템 디스크(`PhysicalDrive0` / `C:`)의 정밀 진단·복구·위조 용량 검사를 정상 해제(`is_os_system_drive`, `isSystemOrBootDrive`).

### Fixed (Self-Reflection Deep Audit)
- **WinPE 오프라인 `PhysicalDrive0` / `C:` 차단 잔여 경로 전수 시정 (`src-tauri/src/main.rs`, `src/utils/nativeDriveEngine.ts`, `src/utils/usbScanMatrix.ts`, `src/App.tsx`)**:
  - `probe_fake_capacity_checkpoints_sync`가 WinPE 모드에서도 `drive_index == 0 || is_c_drive`를 무조건 차단하던 문제를 `is_os_system_drive(drive_index)` 위임으로 교정하고, `isSafeEraseTarget()` 역시 `isSystemOrBootDrive(drive)`로 일원화.
  - `usbScanMatrix.ts`의 `isFakeCapacityTier2ProtectedOsDrive()`가 `globalThis.__DS_RUNTIME_ENV__`를 참조하도록 연동하고, `sysLetter` 정규식 추출을 `A-Z` 단일 문자로 제한하며 `checkNativeEngineConnection()`이 드라이브 스캔 전에 `probeTauriRuntimeEnvironment()`를 먼저 완료하도록 초기화 순서 보강.
- **Win32 COM 수명·미디어 I/O EWMA 누적·WinPE 빌드 호환성 수정 (`src-tauri/src/main.rs`, `src/utils/recovery/recoveryMediaIo.ts`, `build-winpe.bat`, `scripts/package-winpe.mjs`)**:
  - `pick_integrity_paths_sync`에서 `CoInitializeEx` 성공(`S_OK`/`S_FALSE`) 후 누락되어 있던 `CoUninitialize()` 정리 호출을 추가해 반복 폴더 선택 시 COM 아파트먼트 누수 차단.
  - `snapshotMediaIoStats`가 정지/일시정지 구간을 포함한 단발성 EWMA를 덮어쓰지 않고 순수 슬라이딩 윈도우 `rawWindowMbSec`를 반환하도록 보정.
  - `build-winpe.bat`에서 `webview2-com-sys` 정적/동적 CRT 불일치(`LNK2038`)를 유발할 수 있던 `RUSTFLAGS=+crt-static` 폴백을 제거하고(`vcruntime140*.dll`/`msvcp140.dll` 동봉 + 6-DLL `/MT` 유지), `Start_DiskSentinel_WinPE.cmd` 추가 인자 전달(`shift` + `--batch %*`) 및 `Inject_WinPE_BootWim.ps1` `robocopy` 종료 코드(`>= 8`) 검증 추가.
  - **WinPE Lite `windows-sys 0.52` · `egui 0.29` 및 WinPE COM 다이얼로그 정합성 수정 (`recovery_core.rs`, `win32_host.rs`, `ui.rs`)**: `windows-sys` `HMODULE(isize)` 비교 및 `kernel32` `FreeLibrary` 직결 선언 통일, 코어 WinPE Explorer 셸 부재 시 `SHBrowseForFolderW` `BIF_NEWDIALOGSTYLE(0x0040)` 제외 안전 폴백, `VolatileDecryptedOverlay` `Drop` 제로 소거 + `Arc` 기반 다중 볼륨 해독 섹터 읽기 및 `egui 0.29` API 시그니처(`id_salt`, `Frame::none`, `rect_stroke`, `ImageData::Color`) 정렬.
- **`ext4` 아이노드 경계 · Windows 드라이브 접두어 무해화 · 암호 구간 카빙 경계 · CI `/MD` DLL 복원 & WinPE Lite UI 수정 (`recovery_core.rs`, `src-tauri/src/main.rs`, `winpe-lite/src/ui.rs`, `tauri-desktop.yml`, `ci.yml`)**:
  - `scan_ext4_recovery`에서 `inode_size`가 256B 이상일 때 `off + 128 > tbl.len()` 검사만 수행해 슬라이스 패닉이 발생할 수 있던 경계를 `off + inode_size > tbl.len()`으로 교정.
  - `sanitize_rel_path_win`이 앞세그먼트 길이가 2이고 콜론이 있는 경우를 비ASCII 드라이브 문자까지 건너뛰지 않도록 `is_ascii_alphabetic()` 명시 검증 추가, `main.rs` 헤드리스 `collect_physical_drives_sync(true)` 호출 시그니처 불일치 수정.
  - `scan_signature_carving_advanced`가 청크 경계에 걸친 BitLocker/LUKS 암호 범위를 부분 스킵할 때 인접 미할당 섹터를 과도하게 건너뛰거나 암호문 경계 청크를 읽을 수 있던 문제를 청크 완전 포함 검사 + 섹터 단위 `abs_off` 이중 가드로 교정하고, `trace_lba_owners`의 종료 LBA를 포함 범위(`(off + len - 1) / ss`)로 정렬.
  - `winpe-lite/src/ui.rs`의 `PartitionCandidate.filesystem`·`egui::Button::new().fill(...)` 컴파일 호환, `4Kn` 파티션 콤보 용량(`c.size_bytes`), 신규 스캔 시 잔존 미리보기 초기화 및 테이블 `"출처"` 오탈자 교정.
  - `tauri-desktop.yml`에서 WinPE 빌드(`build-winpe.bat`) 후 `DiskBadSectorScanner.exe`뿐만 아니라 스테이징된 데스크톱 `/MD` 6-DLL까지 함께 `src-tauri/target/release/`로 복원하도록 보강.
- **전 계층 버전(`v4.7.0`) 동기화 & 보안 검증**:
  - `package.json`, `package-lock.json`, `projectInfo.ts`, `tauri.conf.json`, `tauri.winpe.conf.json`, `src-tauri/Cargo.toml`, `src/native/rust/Cargo.toml`, `src/native/winpe-lite/Cargo.toml`, `src-tauri/app.manifest`, 런처(`C++/C#/Rust`), 5종 C++ DLL(`Predictive`/`Forensics`/`Recovery`/`Integrity`/`DeepRecover`), Rust 패리티 엔진 5종(`main.rs`), TS 브리지 3종(`deepRecoverDllBridge`/`forensicsDllBridge`/`recoveryDllBridge`), `UserRecoveryWizardModal.tsx`, `setup.iss`, `build*.bat`, 패키징 스크립트, CI/CD 워크플로(`ci.yml` 매니페스트 9종 + 네이티브 진입점 5종 교차 검증 포함) 및 `docs/*`를 모두 **`v4.7.0`**으로 일관 정렬.

---

## [v4.6.9] - 2026-12-06
### Added & Enhanced
- **전문가 복구 마법사 독립 창 실행 (`src-tauri/src/main.rs`, `src/App.tsx`, `UserRecoveryWizardModal.tsx`)**:
  - Tauri 데스크톱 환경에서 통합 복구 마법사를 메인 대시보드와 분리된 독립 `WebviewWindow`(`recovery-wizard`)로 실행하여 다중 창 동시 진단·복구 작업 지원.
  - `storage` 이벤트 실시간 동기화를 통해 메인 창에서 드라이브를 변경해 다시 열어도 열린 독립 창에 선택 드라이브와 결함 LBA 범위가 즉시 반영되도록 개선.
- **복구 파일 원본 파일명 우선 복원 파이프라인 (`recoveryEnhancements.ts`, `realRecoveryEngine.ts`, `DiskSentinelDeepRecover.cpp`, `UserRecoveryWizardModal.tsx`)**:
  - **파일시스템·저널 복원 강화**: NTFS `$MFT`/`$I30`/`$UsnJrnl` 간 Win32 롱네임 우선(`isBetterFilename`, DOS `~1` 단축명 덮어쓰기 차단), FAT32/exFAT 클러스터 체인 추적·LFN 체크섬 검증·`0xE5` 삭제 엔트리 EUC-KR 폴백, Linux `ext4` 확장 디렉토리 런 및 JBD2 디스크립터 실제 아이노드 번호 매핑 구현.
  - **휴지통 & 컨테이너 내부 메타데이터 복원**: `$Recycle.Bin` `$I`/`$R`(FAT32 `_I`/`_R` 포함) 상관 매칭·삭제 폴더 경로 접두사 복원·유일 크기+확장자 매칭에 더해, GZIP `FNAME`, PE `OriginalFilename`, PDF `/Title`·XMP `<dc:title>`, OOXML `core.xml`, ZIP 루트 엔트리, ID3v2 `TOFN`/`TIT2`, EXIF `DocumentName`/`ImageDescription`, PNG `tEXt`, RIFF `INAM`, MP4 `©nam`, HTML `<title>` 추출 및 C++ 네이티브 카버(`extract_embedded_name_cpp`) 패리티 적용.
  - 테이블 서브라인, 툴팁, 미리보기 푸터 및 검색 매처에 원본 파일명 식별 출처(`originalNameSource`)와 이전 식별명(`originalNameFallback`) 연동.
- **현존 파일 vs 복구 대상 구분 · 표면검사 서브탭 & 복구/하드웨어 워크스페이스 분리 (`UserRecoveryWizardModal.tsx`, `App.tsx`, `RecoveryWorkbench.tsx`, `HardwareToolsWorkbench.tsx`, `recoveryUiMode.ts`)**:
  - 삭제 파일 복구 목록에서 현재 폴더에 존재하는 활성 파일(`[현존]`, 에메랄드 산세리프)과 삭제·카빙 복구 대상(`[복구·삭제]`/`[복구·카빙]`, 로즈/앰버 고정폭 이탤릭)을 색상·서체·전용 필터로 명확히 분리.
  - 복구 탭과 마법사 시작 화면에 **간편 모드(삭제·포맷·파티션)** / **전문가 모드(Hex & GPT·ddrescue 클로닝·비트 카빙·파일 추적 4종)** 전환 스위치를 도입하고, 파괴적·상시 관리 도구(`보관 폴더 손상 점검`, `SMART 리맵`, `Sanitize & TRIM`)를 **하드웨어 & 워치독(`HardwareToolsWorkbench`)** 영역으로 분리해 마법사/워크벤치 중복 화면을 제거.
  - 전역 **포렌식 읽기 전용 잠금(`Read-Only Lock`, 기본 ON)** 및 **BitLocker / LUKS 암호화 볼륨 감지**와 암호문 스킵 가드 탑재.
- **ddrescue 다중 패스 클로닝 자동 체크포인트 & 원클릭 이어받기 (`cloneCheckpoint.ts`, `LbaImageClonerModal.tsx`, `src-tauri/src/main.rs`)**:
  - 복제 진행 중 도메인 구간 상태와 메타데이터를 `safeStorage` 및 격리된 OPFS 체크포인트 폴더(`disksentinel_clone_checkpoints/`)에 주기적으로 자동 저장하고, Tauri 백엔드 `.map.json`을 임시 파일+원자적 교체(temp+rename) 및 패스 전환 즉시 저장으로 강화.
  - 모달 재진입·앱 재시작·탭 전환 후에도 저장된 체크포인트 및 디스크 `.map.json`을 자동 감지해 **체크포인트에서 이어서 복제 / 세션만 불러오기 / 체크포인트 삭제** 배너를 제공하며, Tauri 재개 시 Pass 1~3 누적 통계와 `bytesWritten`을 즉시 복원.
- **대형 복구 엔진 모듈 분리 & 무-목(Mock-Free) 바이너리 복구 테스트 구축 (`src/utils/recovery/*`, `wizardExportHelpers.ts`, `tests/*.test.ts`, `.github/workflows/ci.yml`)**:
  - 6,543줄 단일 파일이던 `realRecoveryEngine.ts`를 **6개 단일 책임 모듈**(`recoveryMediaIo.ts`, `ntfsMftBinary.ts`, `partitionScanner.ts`, `signatureCarver.ts`, `deletedFilesScanner.ts`, `lbaTraceAndClone.ts`) + 배럴 재내보내기 구조로 분리하고, `UserRecoveryWizardModal.tsx`의 내보내기 경로·폴더 트리·등급 배지 순수 유틸을 `wizardExportHelpers.ts`로 추출.
  - Node 22 내장 테스트 러너(`npm test` / `tsx`) 기반 **6개 바이너리 통합 테스트 스위트**(FAT32 `0xE5`·LFN·클러스터 추적, NTFS `$MFT` USA 픽스업·`$I30` `INDX`·음수 델타 단편화 Data Runs, Primary 손상 시 Backup GPT CRC32 복구·BitLocker/LUKS 암호화 스킵 가드, `ddrescue` 패스 상태 머신·체크포인트 프로토타입 오염 방어·컨테이너 EOF 트림, 원본명 추출·중복 병합·ReDoS 방어·`.dsscan.json` 왕복 직렬화, **FIPS 197 AES·XTS-AES·AES-CCM·BitLocker/LUKS 실물 암호화 이미지 복호화**) **26개 케이스**를 구축해 CI 파이프라인(`ci.yml`)에 상시 검증 연동.
  - 이진 테스트 중 발견한 `detectTrimmedPayloadEnd` JPEG 내장 EXIF 썸네일(`APP1`) 조기 `0xFF 0xD9` 절단 결함을 `estimateJpegEnd` 세그먼트 파서 위임으로 교정.
- **BitLocker (`-FVE-FS-`) · Linux LUKS v1/v2 휘발성 RAM 복호화 엔진 (`volumeCryptoDecryptor.ts`, `VolumeUnlockModal.tsx`, `recoveryMediaIo.ts`, `UserRecoveryWizardModal.tsx`)**:
  - FIPS 197 AES(128/192/256)·IEEE 1619 XTS-AES·AES-CBC(ESSIV/Plain64/Offset-IV)·RFC 3610 AES-CCM·BitLocker 1,048,576라운드 SHA-256 키 스트레칭·LUKS PBKDF2/`AF_merge`를 순수 TypeScript + WebCrypto로 구현.
  - BitLocker 48자리 복구 암호(실시간 Mod-11 검증)·암호(Passphrase)·`.BEK` 키 파일 및 LUKS1/LUKS2 PBKDF2 키슬롯 잠금 해제를 지원하며(Argon2 전용 슬롯 명확 진단), 해독된 섹터를 `decrypted_overlay` 가상 매체 계층으로 투명 연결해 파티션·삭제 파일·비트 카빙·LBA 추적·미리보기·스트리밍 추출을 원본 복호화 디스크처럼 즉시 수행.
  - 모든 복구 키·마스터 키·FVEK는 오직 휘발성 메모리에만 유지되고(디스크/체크포인트/`.dsscan.json` 저장 전면 금지) 재잠금·대상 변경·모달 종료 시 `wipeBytes()`/`wipeKeys()`로 즉시 제로 소거.

### Fixed (Self-Reflection Deep Audit)
- **React 훅 순서 크래시 & Tauri WebView2 창 생성 데드락 해결 (`UserRecoveryWizardModal.tsx`, `src-tauri/src/main.rs`)**:
  - 조기 `return null` 이전으로 모든 React 훅을 상단 정렬해 조건부 훅 호출 예외(`Rendered more hooks than during the previous render`)를 제거하고, `open_recovery_wizard_window`를 `async fn`으로 전환해 Windows WebView2 UI 스레드 교착 상태를 방지.
- **확장자 없는 정상 파일 오개명 · 중복 병합 시 원본명 유실 · FAT32 제목 절삭·카빙 충돌 수정 (`recoveryEnhancements.ts`, `realRecoveryEngine.ts`)**:
  - Linux `ext4` 등에서 원래 확장자가 없는 정상 파일명(`Makefile`, `README` 등)을 `.bin`으로 태깅하거나 컨테이너 마법 추론으로 개명하지 않도록 교정.
  - `deduplicateRecoveredArtifacts`가 동일 `(startLba, sizeBytes)` 중복 병합 시 더 정확한 원본 파일명(`isBetterFilename`)을 보존하고, `mergeFat32MangledNameWithCandidate`가 다어절 제목을 첫 단어로 자르던 결함과 `scanSignatureCarvingReal` 내 동일 제목 카빙 경로 충돌(`_2`, `_3` 접미사)을 수정.
- **읽기 전용 잠금 초기값·파일 추적기 쓰기 차단·오버레이 창 모드 & BitLocker/LUKS 감사 수정 (`recoveryUiMode.ts`, `App.tsx`, `LbaFileTracerModal.tsx`, `realRecoveryEngine.ts`, `scanResultDocument.ts`, `UserRecoveryWizardModal.tsx`)**:
  - `loadRecoveryReadOnlyLock()`이 미설정/초기 실행 시 `false`로 풀리던 문제를 기본 잠금(`true`)으로 교정하고, `LbaFileTracerModal`의 `Repair Selected` 제로필 섹터 쓰기 경로에 `readOnlyLocked` 차단 가드 및 잠금 해제 동선을 연결.
  - 메인 앱 내 웹 오버레이 `UserRecoveryWizardModal`에 잘못 고정되어 있던 `isStandaloneWindow={true}`를 `false`로 수정해 창 크기 조절·최대화·배경 클릭 닫기 기능을 복구.
  - `verifyStartAndRoot`가 BitLocker/LUKS 암호화 볼륨에 `fsRootVerified: true`를 부여하던 과대 점수를 차단하고, `scanDeletedFilesReal`/`scanSignatureCarvingReal`/`.dsscan.json` 및 마법사 4단계 결과 화면에서 암호문 카빙 스킵 및 BitLocker/LUKS 잠금 해제 안내 배너를 일관되게 표시.
- **표면 검사 읽기 속도(MB/s) 저평가 현상 원인 점검 및 측정 엔진 보정 (`nativeDriveEngine.ts`, `App.tsx`, `src/native/rust/src/lib.rs`, `tests/binarySurfaceSpeed.test.ts`)**:
  - 비-USB(NVMe·SATA SSD·HDD) 경로에 하드코딩되어 있던 64 KiB(`128`섹터) 고정 프로브 청크를 매체 DMA 버퍼에 맞춰 **NVMe 2 MiB(4,096섹터)·SSD 1 MiB(2,048섹터)·HDD 512 KiB(1,024섹터)**(`4Kn` 섹터 크기 비례 보정 포함)로 상향해 시스템콜/IPC 오버헤드 지배 현상을 제거.
  - TS 지연 시간 `Math.max(0.05, ...)` 하한 클램프(64 KiB 기준 최대 `1,250 MB/s` 상한 병목)를 제거하고 `computeThroughputMbSec`(전송 바이트 합산 / 실측 I/O 시간 합산) 및 `multi_point`/`exhaustive_drill` 배치 `scan_lba_batch` IPC 경로, 실시간 배치 평균+EMA 속도 평활화, 루프 주기(`16ms`) 단축을 적용.
  - Rust 네이티브 `DS_ScanLbaBlock`의 `Instant::now()` 측정 시작점을 DMA 뮤텍스 락·버퍼 할당·`SetFilePointerEx` 이후 실제 `ReadFile` 루프 직전으로 이동해 C++ 엔진(`DiskSentinelEngine.cpp`)과 I/O 순수 지연 측정 기준을 일치시킴.
- **버전 무결성 & CI 검증 강화 (`src-tauri/app.manifest`, `.github/workflows/ci.yml`, 전 계층 `4.6.9`)**:
  - 누락되어 있던 `src-tauri/app.manifest` 어셈블리 버전을 동기화(`4.6.9.0`)하고 `ci.yml` 교차 버전 검증 항목에 편입하며 전 매니페스트·런처·인스톨러·문서를 **`v4.6.9`**로 통합.

---

## [v4.6.8] - 2026-12-05
### Added & Enhanced
- **50,000셀 LBA 지도 마우스 휠 확대(Zoom) 및 2D 드래그 이동(Pan) 지원 (`SectorGrid.tsx`)**:
  - 비수동(Non-Passive) 네이티브 `wheel` 리스너를 통해 페이지 스크롤 간섭 없이 **마우스 커서가 가리키는 LBA 셀을 기준으로 다단계 연속 확대/축소**를 수행하며, 400셀 초과 확대 구간도 고밀도 HiDPI `<canvas>`로 60fps 렌더링 후 400셀 이하 진입 시 상세 DOM 타일 카드로 매끄럽게 전환.
  - 확대 상태에서 **캔버스·그리드 2D 드래그 이동(Pan)**(5px 이동 임계치로 클릭·다중 선택과 오작동 분리) 및 상단 LBA 네비게이터 **미니맵 클릭·드래그 스크러빙**, 동적 확대 프리셋(`1x ~ 200x`)·`-/+` 스텝 버튼을 함께 제공.
- **전 계층 버전 동기화 및 CI 검증 강화 (`package.json`, `projectInfo.ts`, `tauri.conf.json`, `Cargo.toml`, `setup.iss`, `build.bat`, `ci.yml`)**:
  - 웹/프론트엔드(`package.json`, `projectInfo.ts`, `reportGenerator.ts`, `DiskHardwareDetailsModal.tsx`), Tauri/Rust(`tauri.conf.json`, `src-tauri/Cargo.toml`, `src/native/rust/*`), Win32 C#/C++ 런처, Inno Setup(`setup.iss`) 및 패키징 스크립트 버전을 `v4.6.8`로 일괄 통합하고 CI(`ci.yml`) 교차 버전 검증 항목을 확대.

### Fixed (Self-Reflection Deep Audit)
- **LBA 지도 줌/드래그 경계·재조정 및 DOM 키 최적화 (`SectorGrid.tsx`)**:
  - 검사 깊이 전환으로 전체 셀 갯수가 줄어들 때 `viewCenterIndex`가 이전 범위를 벗어나지 않도록 클램핑하고, 캔버스→DOM 전환 시 잔여 호버 툴팁(`canvasHoverPointer`) 초기화, 창 포커스 이탈(`blur`) 시 드래그 상태 고착 방지, `SectorTile` 키를 `block.id`로 고정해 드래그 이동 중 불필요한 DOM 언마운트 제거.
- **스토리지 쿼터 초과 시 체크포인트 Eviction 미작동 수정 (`safeStorage.ts`, `scanCheckpoint.ts`)**:
  - `safeStorage.setItem`이 `QuotaExceededError`를 삼켜 `writeAllCheckpoints`의 이전 체크포인트 정리(`catch`) 블록이 실행되지 않던 결함을 boolean 반환값 기반으로 교정하여 50k 다중 드라이브 체크포인트 저장 안정성 확보.
- **정규식 ReDoS · JSON 프로토타입 오염 · Tauri 복구 경로 심볼릭 링크 탈출 방어 (`recoveryEnhancements.ts`, `scanResultDocument.ts`, `dataMigration.ts`, `src-tauri/src/main.rs`)**:
  - `compileArtifactSearchMatcher` 정규식 패턴 길이 상한(160자) 및 중첩 수량자 차단을 추가하고, `.dsscan.json`/마이그레이션 JSON 파싱 시 `__proto__`/`constructor`/`prototype` 키 제거 및 아티팩트 메타데이터 검증 적용.
  - Tauri `write_recovered_file_to_dir` / `write_recovered_file_chunk_to_dir`에 Windows 예약 장치명(`CON`, `NUL`, `COM1..9`, `LPT1..9`) 무해화 및 `canonicalize` 기반 대상 폴더 내부 엄격 격리(`resolve_confined_recovery_dest`) 적용.

---

## [v4.6.7] - 2026-12-04
### Added & Enhanced
- **전문가 복구 마법사 — 삭제 파일 복구 고도화 (`src/utils/recoveryEnhancements.ts`, `UserRecoveryWizardModal.tsx`, `realRecoveryEngine.ts`, `src-tauri/src/main.rs`)**:
  - **협력형 일시정지/재개 & 대용량 스트리밍 직접 추출**: `ScanPauseController`로 스캔 도중 일시정지·재개·부분 결과 즉시 완료를 지원하고, 2MB 이상 대용량 복구 파일을 메모리 적재 없이 `showSaveFilePicker` 또는 Tauri 청크 IPC(`writeRecoveryFileChunkToDirNative`)로 스트리밍 저장.
  - **고급 필터·정규식·중복 제거 & `$Recycle.Bin` 상관 분석**: 파일명 정규식/Glob·크기 범위·삭제 시각 필터링 및 해시/경로 기반 중복 제거(`deduplicateRecoveredArtifacts`), Windows `$Recycle.Bin` `$I`/`$R` 메타데이터 상관 매칭과 고아 파일(`Orphan`)·단편화 Runlist 재조립 강화.
  - **4축 복구 확률 점수(A~F) · 원클릭 안전 프리셋 · 다중 포맷 미리보기 & 결함 패딩 감사**: 파일시스템 메타데이터/클러스터 연속성/배드섹터 중첩도를 반영한 4축 A~F 복구 등급, 안전 프리셋(A~B 안전 파일/문서/미디어), ZIP Central Directory·EXIF·PDF·텍스트/헥스 미리보기, 배드섹터 구간 다중 재시도 후 `0x00` 패딩 및 손상 오프셋 상세 감사 로그 지원.
- **파티션 복구 워크벤치 고도화 (`src/utils/partitionEnhancements.ts`, `PartitionRecoveryWorkbench.tsx`, `partitionParser.ts`)**:
  - **전체 디스크 VBR/백업 GPT 탐색 & CRC32 자동 복원**: 전체 LBA 구간 VBR·백업 GPT(`TotalSectors-1`) 정밀 스캔, 손상된 GPT 헤더 및 파티션 배열의 IEEE 802.3 CRC32 자동 재계산·복원, `NTFS`·`ext4`·`exFAT`·`FAT32`·`XFS` 다중 슈퍼블록 탐지 및 탐지된 파티션 내부 파일 즉시 탐색(`onBrowseRecoveredPartition`) 연동.
  - **최적 DP 충돌 해소 & 백업·Diff·롤백 안전 패치**: 가중 구간 최적 DP(`solveOptimalPartitionLayout`)로 중첩 후보의 최적 비충돌 배치를 자동 계산하고 LBA 시각화 바·A~F 신뢰도 등급을 제공하며, MBR/GPT 패치 전 LBA 원시 백업·바이트 Diff 검증 및 원클릭 롤백 지원.
- **디스크 표면 검사 정밀도 체계 & 전면 100% 순차 검사 (`nativeDriveEngine.ts`, `drivePresets.ts`, `TelemetryPanel.tsx`, `LbaGraphView.tsx`, `SectorGrid.tsx`, `App.tsx`)**:
  - **4단계 정밀 깊이 프로필 + `전면 100% 순차 (full_surface)`**: 기존의 고속 표본 샘플링(`표준 1점`, `정밀 3점 교차`, `초정밀 5점+CRC32`)과 구분되는 **Zero-Skip `전면 100% 순차`** 모드(`sweepFullBlockPrecision`, ~2MB 연속 윈도우로 LBA 0~끝까지 100% 실측) 신설. 1TB HDD 기준 실제 물리 읽기 시간(1시간+)과 일치하는 전수 검증 및 실시간 물리 커버리지(`%`)·예상 소요시간(`estimateSurfaceCoverageMetrics`) 표출.
  - **다중 재검증 · CRC32 Bit-Rot 탐지 · 5단계 이진 드릴다운 & 20k 해상도**: 매체별/사용자 지정 지연 임계치, 이상 섹터 다중 재시도 판별(`confirmed` / `transient_spike` / `crc_mismatch`), Double-Read CRC32 검증, 5단계 이진 분할 LBA 핀포인트(`pinpointedLba`), 블록 온디맨드 정밀 재검사(`reprobeSingleBlockPrecision`), 최대 20,000 블록 그리드/`1x` 매크로 셀 집계, 정밀 LBA 범위 지정 및 MBR/GPT 경계 1클릭 자동 감지 탑재.

### Fixed (Self-Reflection Deep Audit)
- **`full_surface` 일시정지/중단 레이스 컨디션 & 단건 재검사 타겟 보완 (`nativeDriveEngine.ts`)**:
  - 전면 100% 순차 스위프 도중 사용자가 일시정지 후 즉시 재개할 때 절반만 검사된 블록이 완료로 커밋되던 경쟁 상태를 `PrecisionBlockProbeResult.aborted` + `abortedMidBlock` 가드로 차단하고, 멀티포인트 루프 중단 가드 및 `reprobeSingleBlockPrecision` 시 기존 특정 LBA(`blk.pinpointedLba`) 우선 재검증 로직 추가.
- **`%` 부분 범위 커버리지 모수 왜곡 & 단건 재검사 텔레메트리 동기화 (`App.tsx`, `reportGenerator.ts`)**:
  - 부분 구간(`%`) 스캔 시 `precisionAggregate.targetSectors` 및 `createScanRecordFromSession`이 전체 디스크 섹터를 모수로 잡아 `coveragePercent`가 낮게 표시되던 문제를 선택 구간(`startBlock..endBlock`) 기준으로 교정하고, 온디맨드 블록 재검사 후 `sectorsSwept`·누적 텔레메트리 지표 즉시 재계산 및 배치 수복 중 Abort 감지 보완.
- **포렌식/수복 핀포인트 LBA 라우팅 · JSX `0` 렌더링 & 완료/보고서 UI 현행화 (`SectorGrid.tsx`, `ScanCompletionSummaryModal.tsx`, `ReportModal.tsx`, `HelpGuideModal.tsx`)**:
  - `SectorGrid`에서 `throughputMbSec === 0`일 때 화면에 `"0"`이 노출되던 falsy 조건을 교정하고, 비트 카빙/LBA 헥스 뷰어/영향 파일 추적/이미지 백업/S.M.A.R.T. 수복 버튼이 블록 시작점 대신 정밀 특정된 `pinpointedLba`를 우선 전달하도록 수정.
  - `ScanCompletionSummaryModal` 미사용 `HardDrive` 임포트 제거 및 검사 정밀 깊이(`precisionLevel`)·커버리지(`%`)·지터/확정결함/CRC 불일치 통계를 완료 요약·보고서 모달과 도움말에 통합.
- **일반 사용자 눈높이 쉬운 용어 정리 & 인앱 `쉬운 용어 사전` (`i18n.ts`, `HelpGuideModal.tsx`, `TelemetryPanel.tsx`, `SectorGrid.tsx`, `App.tsx`, `UserRecoveryWizardModal.tsx`, `ScanCompletionSummaryModal.tsx`, `ReportModal.tsx`, `SettingsWorkbench.tsx`)**:
  - 사이드바, 텔레메트리 카드(`읽기 속도`, `경과/남은 시간`, `실제 검사 비율`, `속도 흔들림`, `일시 지연 제외`, `데이터 변조`), 표면 검사 설정, 섹터 지도 범례·검사 바, 완료 요약/공식 진단서 및 복구 마법사 시나리오에서 낯선 영문·저수준 용어를 쉬운 한국어로 순화하고, 꼭 필요한 기술 용어(`LBA`, `SMART`, `MBR/GPT`, `CRC32` 등)는 괄호와 툴팁으로 병기.
  - 도움말(`HelpGuideModal.tsx`, `F1` 또는 `쉬운 용어 · 도움말` 바로가기) 첫 화면에 검색·분류 필터(`전체`·`표면 검사`·`디스크 건강`·`복구 · 파티션`)를 지원하는 **16개 항목 `쉬운 용어 사전`** 탭을 신설하여 일반 사용자도 의미와 대처 시점을 즉시 이해할 수 있도록 개선.
- **검사 깊이 연동 LBA 지도 셀 갯수 자동 확장(1,000 ~ 50,000셀) & 1배율 고밀도 캔버스 직접 렌더링 (`SectorGrid.tsx`, `drivePresets.ts`, `scanCheckpoint.ts`, `App.tsx`, `types.ts`)**:
  - 검사 깊이(`빠른 1점` **1,000셀** · `꼼꼼 3점` **5,000셀** · `초정밀 5점+변조` **20,000셀** · `전체 100%` **50,000셀**) 선택 시 `resolveRecommendedBlockCount`로 LBA 지도 셀 갯수가 자동 연동 확장되며, 필요 시 `1k / 2.5k / 5k / 10k / 20k / 50k` 수동 고정 및 `정밀도 자동 연동` 토글 지원.
  - 기존 1배율(`1x`)에서 4,000개 초과 블록을 2,000개 매크로 셀로 묶어 합치던 축약을 제거하고, 1,000셀 초과 시 HiDPI `<canvas>` 기반 **1:1 전수 셀 직접 렌더링**(O(1) 호버/클릭/다중 선택/`Shift` 범위 선택/더블클릭 확대, 미니맵 마커 쓰로틀링, 5,000셀 초과 체크포인트 경량 직렬화 포함) 적용.
- **50,000셀 LBA 지도 마우스 휠 확대(Zoom) 및 2D 드래그 이동(Pan) 지원 (`SectorGrid.tsx`)**:
  - 비수동(Non-Passive) 네이티브 `wheel` 리스너를 통해 페이지 스크롤 간섭 없이 **마우스 커서가 가리키는 LBA 셀을 기준으로 다단계 연속 확대/축소**를 수행하며, 400셀 초과 확대 구간도 고밀도 HiDPI `<canvas>`로 60fps 렌더링 후 400셀 이하 진입 시 상세 DOM 타일 카드로 매끄럽게 전환.
  - 확대 상태에서 **캔버스·그리드 2D 드래그 이동(Pan)**(5px 이동 임계치로 클릭·다중 선택과 오작동 분리) 및 상단 LBA 네비게이터 **미니맵 클릭·드래그 스크러빙**, 동적 확대 프리셋(`1x ~ 200x`)·`-/+` 스텝 버튼을 함께 제공.

---

## [v4.6.6] - 2026-12-03
### Added & Enhanced
- **동일 드라이브 덮어쓰기 보호 장치 (`src/utils/recoveryOverwriteGuard.ts`, `RecoveryWorkbench.tsx`, `src-tauri/src/main.rs`)**:
  - 복구 작업 시작 전 스캔 중인 드라이브 또는 선택된 원본 디스크와 동일한 물리 디스크·파티션(`mountPoint` / 볼륨 문자 / PhysicalDrive 번호 / 이미지 경로)에 복구 파일을 저장하려는 경우 사전 차단하는 **`isOverwriteSafe(driveId, targetPath)`** 및 `evaluateRecoveryOverwriteRisk` 엔진 구축.
  - Tauri 데스크톱 환경에서는 Win32 `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS` 기반 `check_recovery_dest_safety` 및 `write_recovered_file_to_dir` 네이티브 2차 검증을 연동하고, 충돌 감지 시 경고 모달을 즉시 표시해 데이터 영구 덮어쓰기 손상을 원천 차단.
  - `BitCarvingRecoveryModal`, `SectorHexPartitionModal`, `LbaImageClonerModal`, `UserRecoveryWizardModal` 전 복구 모달에 동일 드라이브 저장 차단 가드 통합.
- **리사이즈 가능 통합 복구 마법사 · 포터블 스캔 문서(`.dsscan.json`) · 진행률/경과시간/ETA HUD (`UserRecoveryWizardModal.tsx`, `scanResultDocument.ts`)**:
  - 마법사 창의 상하좌우 4변 및 4모서리 드래그 리사이즈·더블클릭/버튼 최대화(`localStorage` 크기 기억)와 동적 작업대 높이를 지원해 좁은 창으로 인한 결과/로그 가독성 저하 해소.
  - 디스크 스캔 결과를 휴대용 JSON 문서(`.dsscan.json`, 단일 2MB / 총 28MB 내장 페이로드 및 LBA Runlist 폴백 지원)로 저장하고, 추후 디스크 재스캔 없이 문서를 불러와 미리보기·ZIP/폴더 복구를 즉시 실행할 수 있는 `serializeScanDocument` / `hydrateArtifactsFromScanDocument` 구축.
  - 1~4단계 클릭 이동 시 기존 스캔 결과·선택 목록·미리보기·옵션 상태를 유지하도록 단계 간 상태 보존 아키텍처 적용.
  - 스캔 실행 중 실시간 백분율(`%`), 경과 시간(`Elapsed`), 예상 남은 시간(`ETA`), 처리 단위, 실시간 식별 파일 수를 표시하는 진행 HUD 추가.
- **표면 검사 서브탭 구조 개편 & 다중 파일시스템 복구 엔진 고도화 (`App.tsx`, `realRecoveryEngine.ts`)**:
  - 라이브 표면 검사 화면을 `실시간 검사 진행 및 텔레메트리` 탭과 `검사 설정 및 세부 옵션` 탭으로 분리하여 검사 시작 직후 진행률, 레이턴시 버킷, LBA 그래프 및 섹터 맵을 스크롤 없이 즉시 확인 가능하도록 개선.
  - `realRecoveryEngine.ts`에 NTFS `$I30` 인덱스 복구, Linux `ext4`/JBD2 저널 파싱, 24+ 파일 시그니처 카빙, 배드섹터 `0x00` 결함 허용 패딩(`readFaultTolerantRange`), 컨테이너 무결성 검증(`validateRecoveredContainerBytes`) 및 복구 범위(LBA Scope) 세분화 확장.
- **외장 저장장치 인식 프리징(Freezing) 해소 (`src-tauri/src/main.rs`, `src/native/rust/src/lib.rs`, `App.tsx`)**:
  - `tauri::async_runtime::spawn_blocking` 기반 비동기 명령 실행, Singleflight 동시 호출 병합 및 드라이브 열거 스냅샷 TTL 캐시 적용으로 UI 스레드 블로킹 제거.
  - USB/SD/MMC 외장·플래시 버스(`is_external_or_flash`)에서 불필요한 SAT/NVMe 패스스루 타임아웃 지연을 고속 스킵하고 온도 폴링 경량 커맨드를 분리해 외장 장치 연결·재검색 시 응답 정지 현상 해소.
- **상단 헤더 UI 정리 (`Navbar.tsx`, `App.tsx`)**:
  - 상단 헤더에서 '명령 팔레트 검색' 트리거 버튼을 제거(`Ctrl+K` 단축키 진입 유지)하고, 단일 Primary CTA(`장치 재검색`) 계층 및 보조 아웃라인 버튼(`이미지 마운트`, `보고서`, `내보내기`)·KO/EN 툴팁 일원화.

### Fixed (Self-Reflection Deep Audit)
- **복구 마법사 경과 시간/ETA 타이머 초기화 결함 및 다국어 누락 수정 (`UserRecoveryWizardModal.tsx`)**:
  - `useEffect` 의존성 배열에 `progressPct`가 포함되어 진행률 갱신마다 `startTime = Date.now()`가 초기화되던 버그를 `scanStartTimeRef`·`progressPctRef` 기반 `[isExecuting]` 단일 효과로 교정하고, 영문(`en`) 로케일 시 `0s`/`m s`/`~` ETA 표기 지원.
- **Tauri 네이티브 폴더 복구 Null 역참조 차단 · 중복 파일명 덮어쓰기 방지 & 4Kn/배경 닫힘 보완 (`UserRecoveryWizardModal.tsx`, `BitCarvingRecoveryModal.tsx`, `SectorHexPartitionModal.tsx`)**:
  - `checkRecoveryDestSafetyNative`가 `null` 반환 시 `!safetyCheck.safe`에서 발생하던 런타임 예외를 null 가드 및 클라이언트 `checkSameDriveOverwriteRisk` 폴백으로 제거.
  - Tauri 네이티브 폴더 저장 루프에 `usedRelPaths` 기반 `stem_N.ext` 중복 파일명 회피 로직을 적용(브라우저 `showDirectoryPicker` 경로 stem 계산 보정 포함)하고, `BitCarvingRecoveryModal`/`SectorHexPartitionModal`의 `writeRecoveredFileToDirNative` IPC 호출을 `try/catch`로 감싸 미처리 거부 제거.
  - 비트 카빙 오프셋 계산의 `512` 하드코딩을 동적 섹터 크기(`getMediaSectorSize`)로 교체하고, 스캔 실행 중 또는 창 리사이즈 드래그 중 배경 클릭으로 모달이 예기치 않게 닫히지 않도록 차단.
- **헤더 Props 정합성 및 표면 검사 서브탭 UI 정돈 (`Navbar.tsx`, `App.tsx`)**:
  - `Navbar.tsx`에서 제거된 미사용 `onOpenCommandPalette` 구조 분해 인자를 정리하고, 표면 검사 서브탭의 중복 이모지 및 `animate-ping` 효과를 제거해 계측 콘솔 시각 위계 정돈.

---

## [v4.6.5] - 2026-11-24
### Added & Enhanced
- **인터랙티브 단계별 가이드 및 구조화된 JSON 시나리오 데이터 (`RecoveryWorkbench.tsx`)**:
  - 파티션 분석(Hex & GPT), 파일 비트 카빙, 손상 LBA 파일 추적(File Tracer), SMART 리맵, ddrescue 멀티패스 클론, 보안 소거(Sanitize & TRIM) 6대 복구 도구별 4단계 상세 가이드와 힌트를 정형화된 JSON 데이터셋(`RECOVERY_SCENARIO_GUIDES_JSON`)으로 정의.
  - 컴포넌트 상단에 진행 상황을 시각적으로 안내하는 진척도 연결선과 완료/현재 단계 뱃지가 포함된 세련된 Stepper UI 배너 탑재.
- **첫 번째 단계 자동 수행 '자동 마법사 실행' 버튼**:
  - 사용자가 시나리오를 선택한 후 상단 가이드 배너의 `[자동 마법사 실행]` 버튼을 누르면 1단계 작업(버퍼 로드 및 초기 스캔)이 자동으로 수행되고 실시간 상태 메시지와 함께 2단계로 자동 전환되는 빠른 시작(Quick Start) 워크플로우 구현.
- **복구 완료 결과 요약 모달 및 시스템 네이티브 알림 (`RecoveryCompletionSummaryModal.tsx`)**:
  - 데이터 복구 작업 최종 완료 시 복구 성공률(%), 복구된 총 파일 수, 총 데이터 용량, 소요 시간을 격자형 카드로 요약하고 주요 복구 파일 샘플 목록을 제공하는 전문 요약 모달 추가.
  - 완료 시 오디오 차임벨(`soundManager.playCompletionChime()`) 재생과 함께 브라우저/OS **시스템 네이티브 데스크톱 알림(`window.Notification`)**을 자동 발송.

---

## [v4.6.4] - 2026-11-23
### Changed
- **클래식 고밀도 하드웨어 유틸리티 UX/UI · Slate + Cobalt Blue(`blue-*`/`sky-*`) 테마 전면 일원화**:
  - `SectorGrid`, `LatencyHistogramDashboard`, `SmartAttributeTrendChart`, `SmartRemapModal`, `ScanMethodSelector`, `LbaGraphView`, `TemperatureLineChart`, `SmartExtendedLogsPanel`, `ErrorLogStream`, `SupportedProductsCatalogModal`, `ResponseBucketsBar`, `vendorDiagnostics.ts`, `scanProfiles.ts`를 포함한 전 UI 모듈의 잔여 보라·인디고 계열 크롬을 코발트 블루와 슬레이트 팔레트로 일원화(미디어 카테고리·제조사 브랜드 고유색 및 의미론적 헬스 스펙트럼은 보존).
  - 앱 트레이 툴팁, 테스트 알림 제목, 복구/스캔 주석 및 활성 문서 전반의 명칭을 `Disk Bad Sector Scanner`로 통일.

### Fixed (Self-Reflection Deep Audit & Full-Stack Hardening)
- **Win32 C# 브릿지 Origin 격리·4Kn 섹터 실측 & 64비트 LBA 오버플로 가드 (`src/native/DiskSentinelLauncher.cs`)**:
  - `IsAllowedLocalOrigin` 검증으로 루프백(`localhost`/`127.0.0.1`/`[::1]`) 외 Origin의 로컬 브릿지 API 접근을 `403 forbidden_origin` + `Vary: Origin`으로 차단.
  - `QueryHandleSectorSize`(`IOCTL_DISK_GET_DRIVE_GEOMETRY_EX`)로 실제 섹터 크기(512B/4096B)를 동적 판독하고 64비트 LBA×섹터 바이트 계산에 오버플로 검사를 적용, `/api/native/status`에 `integrityDllLoaded` 플래그 추가.
- **Rust 코어 & Tauri IPC 백엔드 안전성·패리티 보정 (`src/native/rust/src/lib.rs`, `src-tauri/src/main.rs`)**:
  - Rust `DS_GetDriveDetails` 구조체 제로 초기화 및 S.M.A.R.T./NVMe 기반 `health_score`·온도 폴백 연산을 C++ `DiskSentinelEngine.cpp`와 일치시킴.
  - Tauri `fsutil`/`defrag` 서브프로세스에 `CREATE_NO_WINDOW(0x0800_0000)` 플래그를 적용해 백그라운드 실행 시 콘솔 창 노출 제거, `sha256_file_streaming`에서 `symlink_metadata`로 심볼릭 링크/리파스 포인트 배제, C ABI FFI 전달 전 `u32::try_from` 길이 경계 검증 추가.
  - `windows-sys` 버전 간 `FreeLibrary` 임포트 불일치를 해소하기 위해 `kernel32`의 `extern "system" fn FreeLibrary` 직접 선언으로 전환하고, 위조 용량 가드 내 `note` String 타입 할당 누락(`.to_string()`)을 교정.
- **프론트엔드 진단 정합성 & 패키징 문서 오기 시정 (`HistoryAndComparison.tsx`, `FolderLbaIntegrityPanel.tsx`, `App.tsx`, `Native_EXE_Packaging_Guide.md`)**:
  - 검사 이력 1→2건 전환 시 비교 대상 선택이 강제 초기화되던 `useEffect` 자동 잠금 결함 수정, 폴더 LBA 무결성 패널에 `evaluateExtentIntegrityNative` 네이티브 평가 및 한국어 라벨 연동, Watchdog 중복 퀵스캔 방지 가드 및 과거 기록 보고서 배드섹터 LBA 복원(`resolveBadBlocksForRecord`) 추가.
  - `docs/Native_EXE_Packaging_Guide.md`의 구형 `14대 C ABI DLL` 표기를 현행 **5종 순수 창작 Penta-DLL** 구조로 정정.

---

## [v4.6.3] - 2026-11-22
### Added
- **제5 순수 창작 네이티브 DLL `DiskSentinelIntegrity.dll` (Penta-DLL 아키텍처 완성 & 공식 기술 명세서 등록)**:
  - 커널 디바이스 핸들 없이 고속 무결성·LBA 익스텐트 상관·시점 비교 Diff·플릿 Watchdog SLA를 전담하는 독립 C ABI 라이브러리(`src/native/DiskSentinelIntegrity.h/.cpp`) 신규 구현 및 **8대 익스포트 API**(`DSI_GetIntegrityEngineInfo`, `DSI_Sha256Init`, `DSI_Sha256Update`, `DSI_Sha256Final`, `DSI_ComputeIntegrityDigest`, `DSI_EvaluateExtentIntegrity`, `DSI_ComputeScanSmartDiff`, `DSI_EvaluateWatchdogMatrix`) 탑재.
  - 엔진 로드 시 SHA-256(`"abc"`), Slicing-by-8 CRC32(`"123456789"` == `0xCBF43926`), 익스텐트 중첩 이진 탐색, 스캔 Diff 열화 4종 **KAT(Known-Answer Test)** 자가진단 수행.
  - **`docs/DiskSentinel_Integrity_DLL_Specification.md` & `DllDocsModal.tsx` 등록**: C ABI `#pragma pack(push, 8)` 메모리 레이아웃, 수식/알고리즘 동작 원리, Tauri FFI 및 Python `ctypes` 예제까지 통합 문서화(총 5-DLL 51개 익스포트 체계).
- **Tauri · Win32 Launcher · React UI 실시간 연동 (`src-tauri/src/main.rs`, `DiskSentinelLauncher.cs`, `integrityDllBridge.ts`)**:
  - `src-tauri/src/main.rs`가 Windows에서 `LoadLibraryW`로 `DiskSentinelIntegrity.dll`을 동적 로드하고, `sha256_file_streaming` 파일 스트리밍 해시를 C++ DLL(`DSI_Sha256Init/Update/Final`, 64KB 청크)로 가속(미로드 시 순수 Rust 폴백)하며 5대 신규 IPC 커맨드 제공.
  - `FolderLbaIntegrityPanel.tsx`(파일별 LBA 생존성 점수 & `DSI` 엔진 배지), `HistoryAndComparison.tsx`(일일 열화 속도·회귀 등급 스트립), `TrayGuardianModal.tsx`(플릿 종합 건강 지수 & Watchdog 매트릭스 평가) 연동 및 Slate + Cobalt Blue 테마 정리.
  - `build-dll.bat`, `setup.iss`, `src-tauri/tauri.conf.json`, `.github/workflows/tauri-desktop.yml`에 `DiskSentinelIntegrity.dll` 5종 빌드·번들·배포 스테이징 반영.

### Fixed (기존 4종 DLL + Rust/TS 전 계층 심층 감사 수정)
- **`DiskSentinelForensics.dll` GPT 헤더 LBA1 단독(512B 미만 배열) 입력 시 CRC32 검증 누락 수정**:
  - `DSF_InspectBootAndPartitionTable`에서 512B 단일 GPT 헤더(`bufLen >= 92`)만 전달된 경우에도 92B 헤더 IEEE 802.3 CRC32를 즉시 계산·검증하고, `totalBufLen`이 파티션 배열 끝까지 충분할 때만 배열 CRC32를 추가 검증하도록 분기 정비.
- **`DiskSentinelPredictive.dll` / `main.rs` / `predictiveAnalyticsBridge.ts` 초단기(<1시간) OLS 추세 과대 외삽 교정**:
  - 관측 기간이 `1시간(1/24일)` 미만인 스냅샷 쌍에서 `slopePerDay`가 비정상적으로 폭증하던 문제를 C++ DLL, Rust `eval_smart_trend_rust`, TypeScript `projectSmartDegradationTrendSync` 3계층 모두에서 `0.0` 안전 가드로 통일.
- **`DiskSentinelRecovery.dll` / `main.rs` / `recoveryDllBridge.ts` UTF-8 다중바이트 로그 오탐 & `$MFT` `targetLba == 0` 가드 보완**:
  - `DSR_InspectRecoveryCarveBuffer` 및 Rust/TS 폴백에서 2/3/4바이트 유효 UTF-8 시퀀스(한글·일본어 등 비ASCII 텍스트 로그)를 인쇄 가능 문자로 정당 계수해 바이너리 오분류(`signatureType == 6` 누락) 제거.
  - `DSR_ScanMftBufferForCluster` 및 Rust `parse_recovery_mft_batch` 폴백에서 `targetLba == 0` 전달 시 `$MFT` 상주 파일이 무조건 충돌(`hits_resident_record`)로 판정되던 경계 결함에 `targetLba > 0 && targetLba != UINT64_MAX` 조건 추가.

---

## [v4.6.2] - 2026-11-22
### Added & Improved
- **PCIe / SATA / NVMe 링크 실측 확장 & 컨트롤러 다운그레이드 탐지 (`src-tauri/src/main.rs`, `DiskHardwareDetailsModal.tsx`, `TelemetryPanel.tsx`)**:
  - `DEVPKEY_PciDevice_*` DevNode 탐색 및 SATA/NVMe 프로토콜 프로브를 확장해 현재 링크 속도·레인 폭(Current vs Max) 및 대역폭 병목(Link Downgrade) 여부를 실시간 판별.
- **전체 디스크 플릿 비교 대시보드 · 체크포인트 중단/재개 · `Ctrl+K` 커맨드 팔레트 & KO/EN 다국어 (`FleetOverviewDashboard.tsx`, `scanCheckpoint.ts`, `CommandPaletteModal.tsx`, `i18n.ts`)**:
  - 장착된 모든 물리 드라이브의 건강 점수, 온도, 가동 시간, 링크 상태, 스마트 핵심 카운터를 한 화면에서 비교하고 CSV/JSON 일괄 내보내기 지원.
  - 스캔 진행 상태를 자동 체크포인트로 보존해 중단/앱 재실행 후 이어하기를 지원하며, 통합 커맨드 팔레트(`Ctrl+K`)와 한국어/영어 전환 토글 제공.
- **중요 폴더 물리 LBA 매핑 · SHA-256 Bit-Rot 무결성 감시 · OS Watchdog & S.M.A.R.T. Diff (`FolderLbaIntegrityPanel.tsx`, `lbaIntegrityStore.ts`, `watchdogEngine.ts`, `scanDiff.ts`, `HistoryAndComparison.tsx`)**:
  - `FSCTL_GET_RETRIEVAL_POINTERS` IOCTL로 대상 폴더·파일의 물리 LBA 익스텐트 목록을 조회해 배드섹터/고지연 LBA 구간과의 중첩을 교차 검증하고, SHA-256 기준 해시와 비교해 비트 부패(Bit-Rot)를 즉시 감지.
  - S.M.A.R.T.·온도·링크 다운그레이드·Bit-Rot 임계 규칙을 감시하는 백그라운드 Watchdog과 Windows 네이티브 토스트 알림, 검사 이력 시점 간 Diff 비교 뷰어 및 인쇄용 진단서 탑재.

### Fixed (MSVC Compile & Self-Reflection Deep Audit)
- **MSVC C++ 컴파일 오류 `C3861 ('pow', 'fmax')` 수정 (`src/native/DiskSentinelEngine.cpp`)**:
  - `<math.h>` 및 `<cmath>` 헤더를 포함해 Visual Studio MSVC 19.x (`cl.exe`) x64 Release 빌드 시 `build-dll.bat --no-pause`가 경고·오류 없이 통과하도록 교정하고, USB Hub IOCTL 버퍼 내 비정렬 `DWORD`/`uint32_t` 역참조를 `memcpy` 기반 안전 복사로 전환.
- **Win32 PCIe DevNode 속성 ID 매핑 및 부모 트리 탐색 깊이 보완 (`src-tauri/src/main.rs`)**:
  - `DEVPKEY_PciDevice_*` 속성 ID `10`(`CurrentLinkWidth`)과 `11`(`MaxLinkSpeed`)이 뒤바뀌어 읽히던 결함을 교정하고, 다계층 스토리지 미니포트/브리지 환경에서 루트 PCIe 컨트롤러를 놓치지 않도록 부모 DevNode 탐색 깊이를 `4`→`6`단계로 확장.
- **Win32 핸들 누수·IOCTL 버퍼 경계 검사·심볼릭 링크 순환 차단 & OS 알림 명령 보간 제거 (`src-tauri/src/main.rs`)**:
  - `get_file_physical_lba_extents`에서 `ERROR_HANDLE_EOF`(NTFS MFT Resident 파일) 분기 반환 전 `CloseHandle(h_file)` 호출 누락을 수정하고, `RetrievalPointersBuffer.extent_count`를 실제 `rp_buf` 유효 바이트 범위로 클램핑해 과다 읽기 가능성을 차단.
  - `collect_target_files` 디렉터리 순회 시 `symlink_metadata`로 심볼릭 링크·NTFS 정션 포인트를 건너뛰고 정규화된 방문 경로 `HashSet`으로 순환 루프를 원천 차단.
  - `send_native_os_notification`의 PowerShell `-Command` 문자열 보간(`format!`)을 제거하고 환경 변수(`DS_NOTIF_ICON`, `DS_NOTIF_TITLE`, `DS_NOTIF_BODY`) + `CREATE_NO_WINDOW(0x08000000)` 플래그로 분리해 제어문자·따옴표 구문 간섭 및 콘솔 깜빡임을 방지.
- **프론트엔드 상태 정합성 · 경로 접두어 충돌 · CSV 수식 주입 방어 & 미사용 의존성 정리 (`App.tsx`, `FolderLbaIntegrityPanel.tsx`, `scanDiff.ts`, `reportGenerator.ts`, `package.json`)**:
  - `handleResumeFromCheckpoint` 훅 의존성(`scanSpeedMultiplier`) 보완, 라이브 진단서/내보내기 시 `activeTask` 실제 모드(`scanMode`/`methodId`) 반영, `rangeStartPct`/`rangeEndPct` 역전 방지 클램핑, `fleet` 탭 백그라운드 텔레메트리 자동 갱신 추가.
  - `FolderLbaIntegrityPanel`의 감시 루트 매칭 및 제거 시 경로 구분자/후행 역슬래시 정규화 경계 비교를 적용해 유사 경로(`C:\Data` vs `C:\DataBackup`) 오매칭 방지.
  - 플릿/개별 검사 CSV 내보내기(`scanDiff.ts`, `reportGenerator.ts`) 시 선행 수식 문자(`=`, `+`, `-`, `@`, `\t`, `\r`) 중화 처리 및 `package.json`에서 미사용 `express` / `@types/express` 의존성 제거.

---

## [v4.6.1] - 2026-11-14
### Changed & Removed
- **브라우저 기반 디스크 인식 방식 전면 제거 및 Tauri 데스크톱 네이티브 IPC 전용 전환**:
  - OPFS 스토리지 프로브, 폴더/파일(`webkitdirectory`, `showDirectoryPicker`, `.img`/`.iso` `File.slice`) 마운트, WebUSB, Web Serial 기반 디스크 인식 및 비트 카빙/제로필 우회 경로를 모두 제거.
  - 실제 장착된 내·외장 물리 디스크(`\\.\PhysicalDrive0~31`) 탐색과 Verify·Read·Butterfly·Erase 4종 표면검사를 Tauri 데스크톱 네이티브 IPC(`__TAURI__` -> Rust/Win32 IOCTL) 전용으로 일원화.
  - 일반 웹 브라우저 단독 실행 시 가짜·샌드박스 드라이브를 표시하지 않고 연결 상태 진단 스트립과 Tauri 데스크톱 앱 / 로컬 브릿지 실행 안내 및 `[네이티브 엔진 연결 재확인]` 빈 상태 화면을 제공.
### Fixed
- **Tauri Rust IPC 배드섹터 오류 코드 전달·LBA EOF 경계 클램핑 및 UI 정합성 수정**:
  - `scan_lba_block`, `verify_lba_block`이 실제 디스크 결함 시 `Err` 대신 `statusCode`·`win32ErrorCode`를 보존 반환하도록 수정하고 `run_smart_self_test` JSON(`executionCode`) 필드 누락을 보완.
  - `nativeDriveEngine.ts`의 가짜 `1,000,000` 섹터 폴백을 제거하고 벤치마크/Verify/Read/Erase 프로브의 `sectorCount`를 디스크 잔여 LBA 범위로 클램핑해 소용량·경계 LBA 오탐을 방지.
  - `isNativeRuntime` 플래그 분리, 드라이브 미연결 시 메뉴 비활성 가드 적용, 잔여 File API/브라우저 샌드박스 안내 문구 정비.

---

## [v4.6.0] - 2026-11-13
### Added
- **공식 앱 브랜드 통합 (`Disk Bad Sector Scanner`) 및 예측 장애 분석(Z-Score)**:
  - 앱 타이틀, Tauri/네이티브 런처(`DiskBadSectorScanner.exe`), 인스톨러(`DiskBadSectorScanner_Setup_v4.6.0.exe`), GitHub 저장소(`disk-bad-sector-scanner`) 메타데이터 전면 통일.
  - D3 레이턴시 분포의 Z-Score 및 연속 물리 구간 지연 임계 초과를 감지해 사전 열화 경고(`Degradation Warning`)를 로깅하는 예측 장애 분석 엔진 탑재.
- **D3.js 실시간 섹터별 읽기 속도 및 I/O 레이턴시 분포 히스토그램 (`LatencyHistogramDashboard.tsx`)**:
  - 실시간 표면 검사 I/O 레이턴시(ms) 및 읽기 속도(MB/s) 분포를 D3 기반 SVG 히스토그램(로그 티어 / D3 균등 분포, Y축 로그/선형 전환)으로 시각화하여 배드섹터 전조 증상(이중 봉우리·긴 꼬리 왜도)을 즉시 판별.
  - **검사 방식(`Quick` vs `Full`) 연동 통계 정밀도 동적 조정**: `Quick` 모드 선택 시 8-Bin 고속 샘플링 정밀도(0.1ms 단위, 표본 오차한계 `±ms` 산출), `Full` 모드 선택 시 20-Bin 초정밀 전수 분석(0.01ms 단위)을 자동 적용하며 수동 전환 셀렉터 지원.
  - **100ms 이상 `Slow/Critical` 섹터 오렌지/레드 하이라이트 및 차트 상단 실시간 요약 카운터**:
    - 100ms 경계를 D3 빈(Bin) 분할 경계로 고정하여 정상 구간과 지연 구간이 혼재되지 않도록 분리.
    - 지연 `>= 100ms` 구간 막대를 고대비 경고 오렌지-레드 그라데이션(`#EF4444` ↔ `#F97316`), 대각선 해치 오버레이, `#C2410C` 테두리 및 음영 배경으로 별도 강조하고 위험(`>500ms`)/오류 구간은 레드(`#DC2626`)로 구분.
    - 차트 상단 헤더에 실시간 `Slow/Critical (≥100ms)` 총 개수 및 비율 카운터(`총 N개 (X.X%)`) 탑재.
  - **구간별 LBA 드릴다운 인스펙터**: 히스토그램 막대 클릭 시 해당 지연 구간의 상세 LBA 목록과 개별 섹터 블록 선택 연동.
- **Inno Setup 6 폴더 풀림(Unpacked Multi-File) 인스톨러 및 무음 방화벽 고도화 (`setup.iss`, `build.bat`)**:
  - 고유 AppId(`{8E4C7A21-5B94-4F18-9D32-6A1E9C4F0B7D}`), 실행 중인 프로세스 선행 강제 종료(`taskkill`), 기존 설치 삭제/덮어쓰기 선택 프롬프트, Apache 2.0 라이선스 선언(`docs\LICENSE_KR.md`), 바탕화면 바로가기 기본 체크, 무인 설치(`/SILENT`, `/VERYSILENT`), 기본/버전 표기 방화벽 규칙 자동 등록 완비.
  - 인스톨러 내 불필요한 문서·포터블 파일·임시 파일(`.zip`, `*.md`, `*.txt`, `.gitignore`, `aistudio/`) 유입 원천 차단.
- **S.M.A.R.T. 임계치 초과 시각 경고 및 툴팁 (`HealthSummaryDashboard.tsx`)**:
  - 핵심 S.M.A.R.T. 속성이 제조사 한계 임계값(Threshold)을 초과하거나 근접 시 경고 배지, 행 하이라이트, 상세 툴팁으로 즉각 알림.
- **Windows IOCTL/WMI 네이티브 32-드라이브 다중 탐색 및 JSON 데이터 마이그레이션**:
  - `\\.\PhysicalDrive0` ~ `PhysicalDrive31` 전수 조사 및 볼륨 매핑 구현, 사용자 설정·검사 이력 JSON 내보내기/복원 추가.
  - `NVMe/SATA/USB` 외 `SCSI/SAS`, `ATA`, `SD`, `MMC`, `UFS`, `Storage Spaces`, `SCM` 버스 규격과 `VendorId+ProductId` 모델명 정규화를 지원하고, 표면 검사 패널 내 대상 디스크 드롭다운·`재검색`·`볼륨/폴더` 마운트·`외장` 퀵 버튼을 통합해 **Verify / Read / Butterfly / Erase** 4종 검사를 즉시 수행 가능.
- **차세대 제조사·신규 모델 자동 인식 및 표준 프로토콜 분류 엔진 (`vendorDiagnostics.ts`)**:
  - Solidigm, Lexar, Corsair, Sabrent, ADATA, PNY, TeamGroup, Biwin, YMTC, Nextorage, MSI, ASUS 등 19종 제조사 및 최신 USB4/NVMe 인클로저 VID 매핑 지원.
  - 향후 출시되는 미확인 신모델도 SKU 프리픽스 및 PCIe Gen5/NVMe 2.0/USB4/UASP/SATA/SDXC/UFS 표준 프로토콜 규칙으로 자동 분류·진단(`classifyFutureDriveStandards`).

### Changed & Fixed
- **Pure Win32 SSD/TRIM/온도 폴백 오프셋 수정 (`DiskSentinelLauncher.cs`)**:
  - `DEVICE_SEEK_PENALTY_DESCRIPTOR` 오프셋 오류(`4`→`8`)를 바로잡아 DLL 미로드 환경에서도 SSD 판별(`isSsd`)이 왜곡되지 않도록 수정하고, `StorageDeviceTrimProperty(8)` 및 `StorageDeviceTemperatureProperty(14)` Win32 직접 조회를 추가.
- **GitHub Actions Node.js 22 LTS / 24 전환 및 인스톨러 단일 릴리스 전환**:
  - Node.js 20 EOL 대응을 위해 CI/CD 워크플로(`ci.yml`, `release.yml`)를 Node.js 22 LTS / 24 (`FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true`)로 업그레이드.
  - 물리 디스크 직접 진단이 불가능한 모바일(APK/iOS) 및 불필요한 포터블 ZIP 배포를 제거하고 공식 Windows 인스톨러(`.exe`)만 GitHub Releases 에셋으로 업로드하도록 개편.
- **전 계층 더미/모의 코드 완전 제거 및 실측 API 전면 교체 (Zero-Dummy Refactoring)**:
  - C++, Rust, Tauri, TypeScript 전 계층에 잔존하던 하드코딩 폴백과 난수 시뮬레이션을 제거하고 커널 Direct I/O, IOCTL 및 브라우저 실측 API(OPFS / File System Access / StorageManager)로 전면 교체(미지원 하드웨어 센서는 `N/A` 정직 표기).
- **심층 코드 감사(Self-Reflection Audit) 및 결함 수정**:
  - `@types/d3` 엄격 타입 추론(`d3.max<Datum, number>`), TypeScript 리터럴 유니온 내로잉, 비동기 스캔 상태 정합성 보완, `.gitignore` + `git-push-auto.bat` 보안 스캔 정비.
- **실제 물리 디스크(`PhysicalDrive0~31`) 감지 및 Win32 Native Bridge 연동 수정**:
  - Tauri v2 전역 IPC(`"withGlobalTauri": true`) 및 관리자 권한 매니페스트(`app.manifest`) 누락 수정, `run_smart_self_test` / `get_smart_self_test_status` JSON 응답 필드 정합성 보완.
  - 설치형 실행기(`DiskBadSectorScanner.exe` / `DiskSentinelLauncher.cs`)를 정적 번들 서빙 + UAC 승격 + C++ DLL / 순수 Win32 IOCTL 브릿지(`/api/native/*`)로 업그레이드하여 Tauri 외 설치형 EXE 환경에서도 실제 물리 디스크·볼륨·LBA 스캔·생 섹터 읽기 동작 지원.

---

## [v4.5.0] - 2026-10-15
### Added & Refactored
- **기존 앱 설치 감지 및 덮어쓰기/삭제 여부 선택 체크 로직 구현**:
  - `setup.iss` (Inno Setup) 및 `Install.bat` (Unpacked Installer)에 기존 설치 감지 로직 탑재 (64비트/32비트 레지스트리 `HKLM`/`HKCU` 및 기본 설치 디렉터리 동시 검사).
  - 기존 버전 감지 시 대화창을 통해 3가지 분기 제공:
    1. **[예 (Yes)]**: 기존 버전을 완전히 자동 삭제/제거 후 새 버전으로 새로 깨끗하게 설치 (Clean Reinstall).
    2. **[아니오 (No)]**: 기존 버전을 삭제하지 않고 새 버전 파일로 그대로 덮어쓰기 (In-place Overwrite).
    3. **[취소 (Cancel)]**: 설치 중단 및 안전한 종료.
  - 무인 설치(`/SILENT`, `/VERYSILENT`, `/S`) 실행 시 대화창을 건너뛰고 무인 클린 업그레이드를 자동 수행하도록 지원.
- **방화벽 규칙 사전 무음 자동 등록 (Dual Firewall Rules)**:
  - 인스톨러 설치 시 기본 앱 이름(`DiskSentinel Pro`)과 버전 표기 앱 이름(`DiskSentinel Pro v4.5.0`)을 윈도우 방화벽 인바운드 허용 규칙으로 백그라운드에서 조용히 등록하고, 삭제 시 깔끔하게 자동 해제.
- **인스톨러 배포 빌드 스크립트 자동화 (`build.bat`, `package-cross-platform.mjs`)**:
  - 불필요한 임시 문서 및 포터블 전용 아티팩트가 인스톨러에 혼입되지 않도록 격리 필터링 및 폴더 풀림(Unpacked Multi-File) 스테이징 검증.
  - Windows 내장 `.NET csc.exe` 또는 C++ 컴파일러를 통한 네이티브 런처 자동 빌드 및 Inno Setup(`ISCC.exe`) 자동 컴파일 지원.
- **창 크기 800x600 고정 및 탭 기반 메뉴 분산 배치**:
  - `src-tauri/tauri.conf.json`에 데스크톱 앱 창 크기를 800x600으로 고정 및 리사이즈 비활성화 설정.
  - 고정된 800x600 공간에 맞추어 상단 메뉴 및 고급 도구(Rayon 병렬 스캔, 트레이 가디언, 비트 카빙, 외장 관리, 제조사 특성)를 직관적인 풀다운 탭 및 퀵 셀렉트 칩(Quick Select Chips)으로 분산 재배치.
- **Rust 네이티브 코어 및 실시간 텔레메트리 연동**:
  - NVMe 심층 텔레메트리, SIMD AVX2 제로 체크, Rayon 다중 드라이브 동시 병렬 스캔 엔진 탑재.

---

## [v4.4.2] - 2026-10-13
### Fixed
- **로컬 설치 경로(`file:///.../index.html`) 직접 실행 시 브라우저 흰 화면(White Screen) 오류 원천 해결**:
  - Chromium(Edge/Chrome)의 `file://` 프로토콜 오리진 `null` 보안 정책에 따른 ES 모듈 CORS 차단 문제를 해결.
  - `vite-plugin-singlefile` 및 커스텀 빌드 플러그인을 도입하여 JS와 CSS를 `dist/index.html` 단일 파일로 완전 인라인화하고, `<script defer>` 클래식 스크립트로 변환하여 로컬 웹 서버 없이 브라우저에서 `index.html`을 직접 열어도 100% 정상 작동하도록 개편.
  - 윈도우 데스크톱 전용 런처(`DiskSentinelPro.bat`, `DiskSentinelPro.vbs`) 추가 및 Inno Setup 바로가기 연동.

---

## [v4.4.1] - 2026-10-13
### Fixed
- **Windows 배치 빌드 스크립트 특수문자 구문 파싱 오류 수정 (`build-dll.bat`)**:
  - `(Weighted Reliability & Life Index)` 및 `(Fast ECC Parity & CRC32 Generator)`에서 Windows CMD 연산자 `&`로 인해 발생하던 `'Life'`, `'CRC32'은(는) 내부 또는 외부 명령이 아닙니다` 실행 에러 완벽 해결.
- **배치 무인 빌드 파이프라인 정지 방지 (`build.bat`, `build-dll.bat`)**:
  - `build.bat`에서 `build-dll.bat --no-pause`를 인자로 전달하여 자동 빌드 파이프라인 실행 중 불필요한 일시 중지(Pause) 대기를 건너뛰도록 개선.
- **C++ 컴파일러 매크로 중복 정의 경고 제거 (`src/native/DiskSentinelEngine.cpp`)**:
  - `#ifndef DISKSENTINEL_EXPORTS` 전처리기 가드를 추가하여 MinGW 및 MSVC 컴파일러에서 발생하던 `'DISKSENTINEL_EXPORTS' redefined` 경고를 0건으로 완전 해소.

---

## [v4.4.0] - 2026-10-11
### Added
- **GitHub 핵심 빌드 전용 자동 번들링 스크립트 및 전용 스테이징 폴더 구축**:
  - 프로젝트 깃허브(`https://github.com/AhBiYout-all/disk-bad-sector-scanner`) 푸시 및 배포 시 실제 빌드에 꼭 필요한 핵심 파일(`src/`, `public/`, `docs/`, `scripts/`, `.github/`, 빌드 설정)만을 격리 추출하여 스테이징하는 전용 자동화 스크립트(`scripts/bundle-essential-release.mjs`)를 구축.
  - 파일 탐색기나 에디터의 숨김 파일(Dot folder) 필터링 환경에서도 즉시 육안 확인 및 직접 탐색이 가능하도록 일반 디렉터리인 `github-release/`와 표준 숨김 폴더인 `.github-release/` 두 가지를 모두 자동 생성 및 실시간 동기화.
  - `git-push-auto.bat` 파이프라인을 고도화하여 빌드 캐시, `node_modules/`, 불필요한 바이너리를 제외하고 필수 소스 및 설정 파일만을 자동 검증·스테이징·푸시하도록 통제.
  - `package.json`에 `bundle:release` 전용 스크립트 등록 및 `.gitignore` 무결성 검증.
- **배드섹터 복구 예상 처리 완료 시간 실시간 연산 및 안내 엔진 (`SmartRemapModal.tsx`)**:
  - 선택된 복구 방식의 알고리즘 난이도 가중치(표준 제로필 1.0x, 심층 ECC 패리티 2.2x, 저수준 펌웨어 강제 치환 4.0x)와 디스크 매체별 속도 프로필(NVMe PCIe 2,500MB/s, SATA/외장 SSD 500MB/s, 기계식 HDD 120MB/s, USB 40MB/s)을 결합하여 총 예상 처리 시간 및 완료 시각 실시간 계산/표시.
  - 수복 로그 터미널 헤더에 대상 LBA 블록 개수, 적용 알고리즘, 디스크 속도 및 완료 예정 시각 실시간 브리핑.
- **파일 시스템 손상 경고 및 중요 데이터 백업 권장 2단계 워크플로우 팝업**:
  - 수복 작업 시작 전, 현재 배드섹터 상태가 파일 시스템 메타데이터(NTFS MFT, Linux Superblock, FAT/APFS 구조체) 손상 및 데이터 유실 위험을 내포하고 있음을 명시적으로 경고.
  - 중요 데이터 백업 권장 가이드라인을 제공하는 모달 팝업 워크플로우를 통합하여 데이터 보존 확인 후 안전하게 복구가 진행되도록 보장.
- **순수 데스크톱 전용 특화 아키텍처 확립**:
  - 모바일 가상 진단 요소를 제거하고 실제 PC 호스트 드라이브(`createNativeHostDrive`), 로컬 스토리지 파일(`createNativeDriveFromFile`), Web Memory DMA 벤치마크 및 외장 USB/SSD/HDD 데스크톱 환경 진단에 전념하도록 구조 최적화.
- **검사 결과 내보내기 (Export Diagnostic Results: CSV 및 PDF 파일 저장 지원)**:
  - **A4 규격 공식 PDF 인증서 내보내기 (`exportPdfReport`)**: HTML5 고해상도 캔버스 렌더러와 `jsPDF` 엔진을 연동하여 시스템 한글 글꼴이 온전히 보존된 고해상도 하드웨어 진단 인증서 PDF 파일을 원클릭 생성 및 저장.
  - **정밀 CSV 데이터 내보내기 (`exportCsvReport`)**: Microsoft Excel 및 외부 스프레드시트 호환 UTF-8 BOM(`\uFEFF`) 인코딩을 적용하여 하드웨어 기본 사양, S.M.A.R.T. 스냅샷, 전체 검출 결함 LBA 블록 목록, 응답 지연시간(ms), 에러 코드 및 전문 진단 소견이 완벽히 기록된 CSV 파일 생성.
  - **전용 결과 내보내기 모달 (`ExportModal.tsx`)**: 실시간 표면 검사 패널(`TelemetryPanel`), 진단 보고서 모달(`ReportModal`), 과거 검사 기록 카드(`HistoryAndComparison`) 어디에서나 원클릭으로 PDF, CSV, 인쇄(Print to PDF), JSON 원본, OTel/Prometheus 지표를 선택 다운로드할 수 있는 통합 UI 제공.
- **최근 10분간 디스크 온도 변화 실시간 선 그래프 (`TemperatureLineChart.tsx`)**:
  - `HealthSummaryDashboard` 컴포넌트에 최근 10분(600초) 롤링 윈도우 기반 실시간 온도 추이 SVG 인터랙티브 선 그래프 신규 구현.
  - 45°C(주의 경계선) 및 60°C(과열 한계선) 수평 기준선, 실시간 발열 상태에 따른 동적 그라데이션 영역 채움 및 우측 끝 현재 시점 펄스 비콘 효과 적용.
  - 마우스 호버 시 정확한 경과 시각(-X분 X초 전)과 온도(°C), 상태 등급을 표시하는 크로스헤어 툴팁 지원.
  - 현재 온도, 10분간 최저(Min)/최고(Max)/평균(Avg) 온도 및 증감 변화량(Delta) 실시간 통계 배지 제공.
- **SectorGrid 물리 LBA 영역별 줌(1x/2x/4x/8x) 및 배드섹터 클러스터 정밀 확대 네비게이터 (`SectorGrid.tsx`)**:
  - **다단계 줌 레벨 (1x, 2x, 4x, 8x)**: 전체 디스크 개요(1x), 광역 뷰(2x), 상세 타일 뷰(4x), 서브 LBA 및 응답 시간(ms) 표시 초정밀 미세 뷰(8x) 완벽 구현.
  - **배드섹터 결함 클러스터 원클릭 점퍼 (Defective LBA Clusters)**: 물리 주소별 배드섹터 군집을 자동 판별하여 해당 결함 구간으로 4x/8x 즉시 확대 점프하는 전용 퀵 버튼 제공.
  - **전체 디스크 LBA 미니맵 네비게이터 (Interactive Mini-Map)**: 0% ~ 100% LBA 스펙트럼 바 위에 배드섹터 위치를 붉은 마커로 실시간 표시하고, 현재 관측 중인 줌 렌즈 뷰포트를 시각화하며 원클릭 패닝 지원.
  - **실시간 스캔 헤드 추적 모드 (`Follow Scan Head`)**: 줌 확대 상태에서도 현재 I/O가 수행 중인 읽기 헤드를 따라 화면이 자동 추적 이동하도록 토글 기능 제공.

### Fixed
- **불필요한 아이콘 임포트 및 미사용 참조 정리**:
  - `App.tsx` 내 사용되지 않는 `Smartphone` 아이콘 참조 정리 및 정적 타입 무결성 검증.
- **Inno Setup 및 패키징 버전 동기화**:
  - `package.json`, `setup.iss`, `src/config/projectInfo.ts` 버전을 4.4.0으로 전면 동기화.

---

## [v4.3.1] - 2026-10-07
### Added
- **Inno Setup 설치 폴더 경로 직접 지정**:
  - 기본 설치 폴더 경로를 `{autopf}` 대신 OS 루트 드라이브의 `C:\DiskSentinelPro`로 직접 지정 및 매핑하여 폴더 접근성을 대폭 향상하고 권한 충돌 완벽 차단.
  - 인스톨러 내의 디렉토리 선택 창 활성화 (`DisableDirPage=no`)를 보장하여 사용자가 직접 원하는 특정 설치 경로로 명확히 바꿀 수 있도록 조치.
  - 앱 버전 4.3.1 승격에 따라 인스톨러 결과물 명칭 (`DiskSentinel_Setup_v4.3.1.exe`) 및 윈도우 인바운드 방화벽 규칙 정보 자동 갱신 적용.
- **로컬 파일 프로토콜 및 웹뷰 흰 화면 수정**:
  - `vite.config.ts` 빌드 기본 경로(base)를 상대 경로인 `./`로 수정하여 로컬 디렉토리에서 바로 실행하거나 (`file:///C:/DiskSentinelPro/index.html` 더블 클릭) 네이티브 래퍼 엔진에서 구동할 때 CSS/JS 에셋이 깨지지 않고 정상 연동되도록 조치.

### Fixed
- **React 19 런타임 Hook 순서 에러 ("Expected static flag was missing") 해결**:
  - `MobileDiagnosticsModal` 내부의 React Hook(`useState`, `useEffect`) 호출보다 앞서 존재하던 조건부 조기 반환(`if (!isOpen) return null;`) 순서를 수정하여 React Rules of Hooks 준수.
  - `App.tsx`에서 모달 렌더링을 조건부 마운트 방식으로 개편하여 백그라운드 렌더링 리소스 낭비 및 정적 트리 불일치 에러 완전 차단.

---

## [v4.3.0] - 2026-10-07
### Added
- **보고서 내보내기 (Export CSV) 기능 구현**: `ErrorLogStream` 컴포넌트에 감지된 모든 배드섹터 및 지연 섹터 정보를 깔끔한 CSV 파일로 다운로드할 수 있는 '보고서 내보내기' 버튼 추가. 한글 깨짐 방지를 위해 UTF-8 BOM (`\uFEFF`) 인코딩 완벽 적용.
- **Inno Setup 인스톨러 배포 설정 (`setup.iss`)**: 
  - 폴더 풀림(Unpacked Multi-File) 방식의 개별 파일 설치 지원.
  - 기존 구동 중이거나 기존 설치된 동일 앱이 감지될 경우 사용자에게 친근한 대화상자로 삭제/덮어쓰기 여부를 묻는 스마트 인스톨러 시퀀스 탑재.
  - Windows 방화벽에 조용히(Silently) 인바운드 규칙 등록 처리 구현 (기본 이름 및 버전이 결합된 이름 동시 자동 등록).
  - 무인 설치 옵션(`/VERYSILENT /SUPPRESSMSGBOXES`) 완벽 지원.
- **Vite 로컬 자동 빌드 스크립트 (`build.bat`)**: Windows 환경(CRLF) 및 영어 메시지로 설계되었으며, `package.json`에서 버전을 동적으로 파싱하여 `.exe` 혹은 빌드 산출물 폴더명에 자동으로 `vX.Y.Z` 버전명을 붙여 패키징하며 완료 후 결과 폴더 자동 오픈.
- **실시간 자동 업데이트 알림 연동 시스템**: GitHub Releases REST API(`https://api.github.com/repos/AhBiYout-all/disk-bad-sector-scanner/releases/latest`)를 실시간 폴링하여 새 버전이 감지되면 앱 화면 최상단에 고해상도 업데이트 알림 모달 팝업 자동 활성화.
- **GitHub Actions 워크플로 최적화**: Node.js 20 Deprecated 및 지원 종료 대응을 위해 차세대 LTS 런타임인 **Node.js 22 LTS / 24 환경**으로 완벽 전환하여 노란색 빌드 경고 완전 제거.

### Fixed
- **과열 경고(Overheat Warning) 오작동 수정**: 60°C 초과 시 알림 배너가 닫힌 후 다시 한계값 돌파 시 재활성화되도록 Dismiss 상태 초기화 로직 보정.

---

## [v4.2.0] - 2026-10-06
### Added
- **실시간 온도/전력/RPM 하드웨어 모니터링 강화**: 실시간 디스크 하드웨어 상태(온도, 전력 소비량, 회전 속도 - RPM)를 보여주는 실시간 텔레메트리 보드 하단 대시보드 탑재.
- **과열 경고 알림 알람**: 디스크 실시간 온도가 임계값인 60도 초과 시 최상단 경고 알림 배너 및 실시간 경고 효과음 출력 및 로그 기록.
- **Thermal Stress Test 부하 시뮬레이션**: 사용자가 수동으로 가혹 고온 부하 상태를 시뮬레이션하여 과열 경고 알림 동작 유무를 수동 검증할 수 있는 가상 과열 시뮬레이션 토글 스위치 도입.

---

## [v4.1.0] - 2026-10-04
### Added
- **안전 잠금(Safety Lock) 안전 장치 추가**: 사용자가 실수로 S.M.A.R.T. 재할당이나 드라이브 제로필(Zero-Fill) 포맷 기능을 동작시켜 데이터 손실을 입는 현상을 방지하고자 물리적 '안전 잠금' 슬라이드 토글 추가. 잠금 상태일 때 모든 디렉티브 수정/포맷 기능 버튼 비활성화.
- **도시바(Toshiba) 정밀 검사 모듈 추가**: 도시바 특유의 M-Zone 검사 방식 및 버터플라이 탐색 알고리즘 데이터 탑재.
- **정밀진단 지원 제조사 카탈로그화**: 삼성, 웨스턴 디지털, 시게이트, 도시바, 인텔, 마이크론, 샌디스크 등 제조사별 특성에 맞는 복구 가이드라인을 제공하는 '제조사별 상세 자가 진단 및 복구 기술 명세 가이드' 모달 구현.

---

## [v4.0.0] - 2026-10-01
### Added
- **다크 모드 고도화 및 데스크톱 스토리지 진단 기반**: 대시보드 전체 테마 가독성 보정 알고리즘 적용 및 고대비 하드웨어 계측 UI 구축. (모바일 APK/iOS 패키징은 OS 샌드박스 제약으로 후속 데스크톱 전용 개편에서 완전 제외됨)
