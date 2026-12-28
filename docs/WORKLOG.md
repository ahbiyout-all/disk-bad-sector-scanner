# Disk Bad Sector Scanner - Developer Work Log (작업 로그)

### 2026-12-28 (v4.9.0 일상 UX 명확화 · 검사 후 권장 단계 · 수복 전 복제 가이드 · 중복/잡파일 스마트 필터링 · 전 앱 친화적 디스크명)
- **전 앱 친화적 디스크명 확대**: `DriveActionVerdictCard`, `ScanCompletionSummaryModal`, `LbaImageClonerModal`, `LbaFileTracerModal`, `BadSectorRepairPanel`, `FleetOverviewDashboard`, `HistoryAndComparison`, `ReportModal`에 `formatFriendlyDiskLabel`과 기술 경로 툴팁(`detail`)을 통일 적용.
- **검사 후 원클릭 다음 단계 & 수복 전 복제 가이드**: `src/utils/postScanGuidance.ts` (`buildPostScanNextSteps`, `describeStorageReallocCaveat`, `evaluateCloneBeforeRepairReadiness`) 및 `src/components/shared/CloneBeforeRepairGate.tsx`를 신설해 `ScanCompletionSummaryModal`(`AppModals`/`App.tsx` 복제기 연동 포함)과 `BadSectorRepairPanel`에 통합.
- **복구 결과 중복·잡파일 스마트 필터링**: `identifyDuplicateArtifactIds`(Union-Find 중복 클러스터링 + 최고 품질 원본 보존) 및 `isLowValueSystemNoise` 확장, `wizardStep4Export.ts` `duplicateCount`/`hideDuplicateArtifacts`, 간편 모드 원클릭 `중복·잡파일 숨김` 및 전문가 모드 `중복 파일 숨김` 체크박스 구현.
- **`v4.9.0` 전 계층 버전 동기화**: 47개 코드/매니페스트/DLL/Rust/스크립트/CI/테스트/명세서 + `README.md`/`PATCHNOTES.md`/`MODULES.md`/`SECURITY_REPORT.md`를 `v4.9.0`(`2026-12-28`)으로 동기화. (Windows 전용 Rust/C++ 바이너리는 Linux 샌드박스 환경 제약으로 미컴파일 명시)

### 2026-12-28 (v4.8.1 GitHub Releases 산출물 경량화 · 저가치/중복 기능 정리 · 현실 반영 문구 정비 · Inno Setup 실제 Tauri EXE 패치)
- **저가치/중복 기능 제거**: 인앱 중복 백서/카탈로그(`DllDocsModal.tsx`, `SupportedProductsCatalogModal.tsx`, `supportedProductsData.ts`), 단발성 가짜 OTel/Prometheus `.prom` 내보내기(`exportOtelMetricsReport`), 폐기된 레거시 **AAM 음향 제어 UI**(`DriveFeaturesModal.tsx`)를 제거하고 관련 메뉴/단축키/문서를 정리. (`identifyAndFeatures.ts` 및 `DriveFeatureStatus`의 `aam*` 스키마 필드는 Rust JSON 호환성을 위해 유지)
- **현실 물리/예측 모델 문구 정비**: `128KB Erase Block 정렬`·`FTL 우회` 과장 문구(`scanProfiles.ts`, `ScanMethodSelector.tsx`, `AboutModal.tsx`), `음향 탐색/공진` 표현(`LatencyHistogramDashboard.tsx`, `README.md`, `docs/MODULES.md`, `docs/DiskSentinel_Predictive_DLL_Specification.md`, `docs/DiskSentinel_Recovery_DLL_Specification.md`), Weibull/Arrhenius 고정 상수 예측(`PredictivePrognosticsPanel.tsx`, `SmartFailureForecastChart.tsx`, `FleetOverviewDashboard.tsx` 참고용 휴리스틱 안내) 및 `RecoveryWorkbench.tsx` 재할당 요청 문구를 사실 기반으로 정비. (C ABI 함수·필드명 및 테스트 고정 문자열 호환 유지, `src/` 미참조 파일 0건 확인)
- **수복 도구 한계 명시 & Inno Setup 실제 Tauri 실행 파일 패치**: `SmartRemapModal.tsx`·`BadSectorRepairPanel.tsx`에 SMR/SSD/NVMe/USB 브릿지 물리 재할당 미보장 안내 및 용도 구분을 추가하고, `.github/workflows/tauri-desktop.yml`에서 Inno Setup이 레거시 C# 런처 스텁(`DiskSentinelLauncher.cs`) 대신 실제 Tauri v2 실행 파일(`src-tauri/target/release/DiskBadSectorScanner.exe`)을 패키징하도록 수정. (`DiskSentinelLauncher.cs/.cpp` 원본 파일은 `ci.yml` 버전 정합성 검사를 위해 유지)
- **`.github/workflows/tauri-desktop.yml` 중복 산출물 제거**: `--no-bundle` 적용으로 중복 NSIS/MSI 빌드를 생략하고, 중복 `package-winpe.mjs --edition=all` 호출 및 개별 EXE/Lite-Single/중복 Dual 544MB WinPE ZIP 업로드를 제거하여 **필수 4종**(`DiskBadSectorScanner_Setup_v*.exe`, `Desktop-Portable-*-x64.zip`, `WinPE-Full-AllInOne-*-x64.zip`, `WinPE-Lite-v*-x64.zip`)만 업로드하도록 축소. `README.md`·`docs/MODULES.md`·`docs/Native_EXE_Packaging_Guide.md`(`v4.8.1` 동기화 포함) 릴리스 정책 동기화.
- **보고서·브리지·명세서 일관성 마감**: `reportGenerator.ts`(CSV/PDF/HTML 내보내기 참고용 Weibull 휴리스틱 표기), `predictiveAnalyticsBridge.ts`(지연 변동성 진단 문구), `docs/DiskSentinel_Integrity_DLL_Specification.md`(`Hexa-DLL(6-DLL)` 현행화 및 `DiskSentinelDeepRecover.dll` 반영) 동기화 완료.
- **삭제파일 복구 결과 친화적 디스크명 & 심층 감사 (`2026-12-28` 후속)**: `formatFriendlyDiskLabel`로 간편 모드(`SimpleExplorerFileView`)·전문가 모드(`WizardStep4Toolbar`/`FolderTree`/`ArtifactTable`/`PreviewPane`)·완료 요약(`RecoveryCompletionSummaryModal` 툴팁 포함)·CSV 내보내기(`SourceDisk` 열, `useWizardExportAndDocuments.sourceDiskName` 단일 원천)에 읽기 쉬운 디스크명을 일괄 표시. 감사에서 발견된 중복 드라이브 문자·용량 표기·원시 `PhysicalDriveN` 폴백·CSV 수식 주입 방어(`escapeCsvCell`) 미구현·`UserRecoveryWizardModal` 하드코딩 `fallbackVersion`(`PROJECT_INFO.versionNumber` 단일화)·`projectInfo.ts` `buildDate`(`2026-12-28`)·`ROADMAP.md` 삭제 파일 주석·`SECURITY_REPORT.md` 4종 릴리스 정책을 모두 교정하고 `tests/recoveryFriendlyDiskLabel.test.ts`를 확장. (Windows 전용 Rust/C++ 바이너리는 Linux 샌드박스 환경 제약으로 미컴파일 명시)

### 2026-12-27 (v4.8.1 USB 쓰기 금지 진단/복구 · 자아성찰 심층 감사 오류 수정 · 문서 현행화 & 전 계층 버전 동기화)
- **USB 쓰기 금지 5계층 진단/복구 (`usbWriteLockManager.ts`, `UsbWriteLockPanel.tsx`)**: 샌드박스/디스크 RO/레지스트리 `WriteProtect`/볼륨 dirty/하드웨어 EOL 분류기, OS 드라이브 보호 가드, `ExternalDeviceModal` 패널 통합 및 `tests/usbWriteLockManager.test.ts` 구축.
- **심층 감사 오류 수정 (Passes 11–13 & 타이머 정리)**: `useSurfaceScanEngine`(수복 후 버킷/선택 동기화, 배치 `catch` 자동 일시정지, 재검사 stale 가드), `LbaImageClonerModal`(브라우저/Tauri 예외·체크포인트 복원, OPFS 영속화), `ReportModal`(내보내기 오류 배너), `useWizardExportAndDocuments`(네이티브 쓰기 실패 집계), `useWizardScanRunner`(파티션 탐색 stale 가드), `HistoryAndComparison`(`.catch()`), `DiskHardwareDetailsModal`/`identifyAndFeatures`(오류 배너·예외 구조화), `useSectorGridInteractions`(클릭 억제 타이머 정리), `VendorDiagnosticsModal`(오탈자 교정).
- **문서·버전 철저 동기화 (`v4.8.1`, `2026-12-27`)**: `docs/MODULES.md` 잔존 과거 버전 표기(`4.7.1`/`4.7.2`) 교정 및 전 매니페스트·Rust/C++/런처·TS 브리지·스크립트·CI·테스트·`README.md`·활성 `docs/*` **`v4.8.1`** 동기화 완료. (Windows 전용 Rust/C++ 바이너리는 Linux 샌드박스 환경 제약으로 미컴파일 명시)

### 2026-12-24 (v4.8.0 SectorGrid 훅 분리 · 보고서 Wear TTF/펌웨어 오류 요약 통합 · App 컨트롤러 훅 추출 · 심층 감사 수정)
- **`SectorGrid.tsx` 캔버스·상호작용 훅 분리**: `SectorGrid.tsx`(1,977→1,513줄)에서 HiDPI 렌더링·레이아웃·히트테스트(`src/hooks/useSectorGridCanvas.ts`)와 포인터 LBA 휠 줌·2D 드래그 팬·미니맵 스크럽(`src/hooks/useSectorGridInteractions.ts`)을 분리.
- **보고서 Wear TTF & 펌웨어 오류 요약 통합**: `src/utils/reportDiagnosticsSummary.ts` 신설 및 `ReportModal.tsx`·`reportGenerator.ts`(PDF Section 7/HTML/CSV) 연동, HTML `escapeHtml` 적용.
- **`App.tsx` 오케스트레이션 분리 & 심층 감사 수정**: `src/hooks/useDiskScannerController.ts` 추출로 `App.tsx`(1,098→603줄)를 순수 선언 셸로 슬림화하고 `package-lock.json`(`4.8.0`), `projectInfo.ts` 날짜(`2026-12-24`), `BadSectorRepairPanel`/`LbaFileTracerModal`/`nativeDriveEngine` 미사용 임포트(`TS6133`) 및 문서 내 버전 기록 불일치를 수정. `tests/sectorGridHooksAndReportSummary.test.ts` 및 `tests/diskScannerController.test.ts` 신설.

### 2026-12-22 (v4.7.9 펌웨어 로그 크로스링크 · LbaFileTracerModal 3개 서브패널 분리 & 버전 동기화)
- **펌웨어 진단 로그 인스펙터 크로스링크**: `FirmwareDiagnosticLogStream`에 `Grid`/`Hex`/`Trace`/`Repair` 4종 점프 버튼과 `findBlockContainingLba`/`buildRepairRangeForLba` 유틸을 추가해 `SurfaceScanWorkspace` 및 `RecoveryWorkbench`와 직접 연동.
- **`LbaFileTracerModal.tsx` 서브패널 분리**: `LbaFileTracerModal.tsx`(2,276→1,800줄)에서 `lbaTracer/{LbaFileHeatmapPanel,LbaTraceBulkRepairBanner,LbaTraceExtentTable}.tsx` 추출 및 `tests/firmwareCrossLinksAndLbaTracerSplit.test.ts` 신설.

### 2026-12-21 (v4.7.8 nativeDriveEngine 3분할 · 예측 위험 임계치 · 수복/가이드/줌·팬/펌웨어 로그/Wear TTF & 버전 동기화)
- **`nativeDriveEngine.ts` 모듈 3분할**: `nativeDriveEngine.ts`(4,091→1,240줄, -69.7%)를 `tauriIoBridges.ts`(893줄), `sectorProbeAndRepair.ts`(481줄), `precisionScanEngine.ts`(1,677줄)로 분리하고 100% 재수출(re-export) 유지.
- **예측 위험 임계치 · 수복/안전 가이드 · 줌/팬 · 펌웨어 로그 · Wear TTF**: `ForecastRiskThresholdCard` 예측 임계치 설정, `BadSectorRepairPanel` LBA 제로필 수복 도구, `WizardSafetyGuidePanel` 단계별 가이드, `SectorGridViewportBar` 로그 스케일 줌/팬 및 서브블록 스트립, `FirmwareDiagnosticLogStream` 뷰어, `WearRegressionTtfChart` OLS 회귀 수명 예측 차트 구축.

### 2026-12-21 (v4.7.7 예측 고장 확률 플릿·보고서 확장 · HealthSummaryDashboard 3분할 · HTML 보고서 XSS 방어 & 전 계층 버전 동기화)
- **예측 고장 확률 전면 연동**: `buildForecastSummaryFromScanRecord` 공용 헬퍼 신설, `FleetOverviewDashboard` `90일 고장 고위험` KPI/정렬 컬럼 추가, `ReportModal` 예측 요약 카드 & 독립 HTML 내보내기 추가, `reportGenerator.ts` PDF(Section 6)/CSV/HTML 예측 섹션 통합.
- **`HealthSummaryDashboard` 분할**: `HealthSummaryDashboard.tsx`(1,831→376줄)를 `health/HealthOverviewCards.tsx`, `health/PredictivePrognosticsPanel.tsx`, `health/SmartAttributesTablePanel.tsx`로 분리.
- **테스트 & 전 계층 `v4.7.7` 동기화**: `tests/forecastFleetReportAndHealthSplit.test.ts` 신설, `tests/desktopAuditFixes.test.ts` NVMe Conveyance 경로 갱신 및 매니페스트/네이티브/DLL/브리지/스크립트/CI/`README.md`/활성 `docs/*` **`v4.7.7`** 완전 동기화.

### 2026-12-21 (v4.7.6 deletedFilesScanner 4종 FS 분할 · 공용 배너/빈 상태 6개 모달 확대 적용 · 합성 FS/SSR 테스트 & 전 계층 버전 동기화)
- **파일시스템별 스캐너 분할**: `deletedFilesScanner.ts`(3,447→887줄, -74.3%)를 `scannerTypes.ts`, `ext4Scanner.ts`, `ntfsScanner.ts`, `fat32Scanner.ts`, `exfatScanner.ts`로 분리 완료.
- **공용 모달 UX 확대 적용**: `ModalNoticeBanner`에 `success` 톤을 추가하고 `PartitionRecoveryWorkbench`, `DiskHardwareDetailsModal`, `ReportModal`, `SectorHexPartitionModal`에 적용(총 6개 모달/워크벤치 통일).
- **테스트 & 전 계층 `v4.7.6` 동기화**: `tests/deletedFilesFsModulesAndModalUx.test.ts`(합성 `hex_buffer` 4종 FS + React SSR 스모크) 추가 및 매니페스트/네이티브/DLL/브리지/스크립트/CI/`README.md`/활성 `docs/*` **`v4.7.6`** 완전 동기화.

### 2026-12-21 (v4.7.5 핵심 엔진/트레이서 모듈화 · 공용 UX 배너/빈 상태 · 미사용 의존성 정리 · 테스트/문서 아카이브 & 전 계층 버전 동기화)
- **핵심 TS/TSX 모듈화**: `nativeDriveEngine.ts`(5,286→4,090줄)에서 `nativeEngine/{usbVendors,scanBucketsAndMath,identifyAndFeatures,winpeRuntime}.ts` 분리(100% 재수출), `deletedFilesScanner.ts`(3,536→3,446줄)에서 `deletedFiles/scannerHelpers.ts` 분리(입력 비변이 보장), `LbaFileTracerModal.tsx`(2,387→2,275줄)에서 `lbaTracer/tracerTreeHelpers.ts` 분리 완료.
- **공용 UX 컴포넌트 도입**: `src/components/shared/{ModalNoticeBanner,ModalEmptyState}.tsx` 신설 및 `LbaFileTracerModal`, `LbaImageClonerModal` 적용으로 안내 배너·빈 상태 디자인 일관성 통일.
- **의존성 정리 & 테스트 확장**: `package.json` `dependencies`에서 미사용 `dotenv`, `motion` 및 중복 `vite` 제거. `tests/nativeEngineAndTracerModular.test.ts` 신설(합성 ATA/NVMe 512B 디코더, FAT32/exFAT 클러스터 픽스처, React SSR 스모크 테스트, 위생 검사).
- **문서 아카이브 & 전 계층 `v4.7.5` 동기화**: `docs/PATCHNOTES.md`·`docs/WORKLOG.md`의 `v4.6.9` 이하 이력을 `docs/archive/`로 원문 그대로 분리 보관하고 `docs/RUST_MIGRATION_GUIDE.md`에 Rust 대형 파일 분할 청사진 추가. 전체 매니페스트/네이티브/DLL/브리지/스크립트/워크플로/명세서/`README.md` **`v4.7.5`** 동기화 완료.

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

---

> `v4.6.9` 이하 과거 작업 일지는 [archive/WORKLOG_v4.6_and_earlier.md](archive/WORKLOG_v4.6_and_earlier.md)에 원문 그대로 보관되어 있습니다.
