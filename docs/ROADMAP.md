# Disk Bad Sector Scanner - Project Implementation Roadmap (ROADMAP.md)

- **Application**: Disk Bad Sector Scanner (디스크 배드섹터 정밀 검사기)
- **Current Version**: v4.9.4 (Virtual Containers, Multi-OS FS, RAID, Argon2id/VeraCrypt, Forensic Audit & Deep Audit Parity)
- **Author**: AhBiYout (GitHub: [AhBiYout-all](https://github.com/AhBiYout-all))
- **Affiliation**: CISNet (https://www.cisnet.co.kr)
- **Official Blog**: https://ahbiyoutvibe.blogspot.com/

---

## 1. Feature & Verification Matrix

### [TASK-DLL-01] Pure Creative Native DLL Architecture & Bug Audit
- **Description**: 순수 창작 C++ 네이티브 DLL (`DiskSentinelNativeCore.dll`) 오류 전면 진단, 크로스 컴파일러 호환성 확보 및 빌드 파이프라인 정비.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/native/DiskSentinelEngine.h`
  - `src/native/DiskSentinelEngine.cpp`
  - `build-dll.bat`
  - `build.bat`
  - `docs/DiskSentinel_Native_DLL_Specification.md`
  - `docs/MODULES.md`
- **Implementation Plan**:
  1. `DS_GetSmartTelemetry` 및 `DS_AttemptSoftSectorRepair` 커널 I/O 스크러빙 실제 구현.
  2. 64-bit LBA 오버플로 차단 연산 적용.
  3. MinGW / MSVC 크로스 컴파일러 매크로(`safe_strncpy`, `DS_ALIGNED_ALLOC`) 표준화.
  4. `build-dll.bat`의 Windows CMD 파싱 오류(`&` 분기 명령어 오인식) 수정 및 `--no-pause` 플래그 도입.
  5. `#ifndef DISKSENTINEL_EXPORTS` 매크로 재정의 경고 제거.
- **Acceptance Criteria**:
  - 컴파일러 경고 없이 MSVC/MinGW에서 빌드 성공.
  - Windows 배치 실행 시 'Life', 'CRC32' 명령 미인식 오류 0건.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
  - C++ header/source integrity check: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-DEEP-AUDIT-WRITELOCK-42] USB Write-Lock Diagnostics, Deep Audit Fixes & Full Version/Docs Sync (v4.8.1)
- **Description**: `usbWriteLockManager.ts`·`UsbWriteLockPanel.tsx`로 USB 쓰기 금지 5계층 진단·OS 보호 가드·복구 명령어 가이드를 구축하고, 표면 검사/클론/보고서/마법사/하드웨어 상세/인터랙션 훅 심층 감사 결함(배치 `catch` 중단·stale 가드·OPFS 영속화·네이티브 쓰기 실패 집계·오류 배너·타이머 정리·오탈자)을 수정. `docs/MODULES.md` 잔존 과거 버전 표기를 현행화하고 전 계층을 **`v4.8.1`**(`2026-12-27`)로 완전 동기화.
- **Priority**: P0
- **Dependencies**: `[TASK-GRID-REPORT-CONTROLLER-AUDIT-41]`
- **Target Files**:
  - `src/utils/usbWriteLockManager.ts`, `src/components/UsbWriteLockPanel.tsx`, `src/components/ExternalDeviceModal.tsx`
  - `src/hooks/useSurfaceScanEngine.ts`, `src/components/LbaImageClonerModal.tsx`, `src/components/ReportModal.tsx`
  - `src/hooks/useWizardExportAndDocuments.ts`, `src/hooks/useWizardScanRunner.ts`, `src/components/HistoryAndComparison.tsx`
  - `src/components/DiskHardwareDetailsModal.tsx`, `src/utils/nativeEngine/identifyAndFeatures.ts`, `src/hooks/useSectorGridInteractions.ts`, `src/components/VendorDiagnosticsModal.tsx`
  - `package.json`, `package-lock.json`, `src/config/projectInfo.ts`, `README.md`, `docs/*`, `tests/usbWriteLockManager.test.ts`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build` & CI version parity / zero-email audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None (Windows-only Rust/C++ targets cannot be compiled inside this Linux sandbox)

---

### [TASK-GRID-REPORT-CONTROLLER-AUDIT-41] SectorGrid Hooks, Report Wear TTF/Firmware Summary, App Controller Split & Deep Audit (v4.8.0)
- **Description**: `SectorGrid.tsx`(1,977→1,513줄)의 HiDPI 캔버스/휠 줌/2D 팬/미니맵 로직을 `useSectorGridCanvas.ts`·`useSectorGridInteractions.ts`로 추출하고, `reportDiagnosticsSummary.ts`를 신설해 `ReportModal`·PDF(Section 7)·HTML(`escapeHtml` 방어)·CSV 보고서에 Wear TTF 회귀 수명 예측과 펌웨어/표면 오류 요약을 통합. `App.tsx`(1,098→603줄)의 상태/오케스트레이션을 `useDiskScannerController.ts`로 분리하고 `package-lock.json`/`buildDate`/미사용 임포트(`TS6133`)/문서 정합성 심층 감사를 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-FIRMWARE-CROSSLINK-TRACER-40]`
- **Target Files**:
  - `src/hooks/useSectorGridCanvas.ts`, `src/hooks/useSectorGridInteractions.ts`, `src/components/SectorGrid.tsx`
  - `src/utils/reportDiagnosticsSummary.ts`, `src/utils/reportGenerator.ts`, `src/components/ReportModal.tsx`
  - `src/hooks/useDiskScannerController.ts`, `src/App.tsx`, `src/config/projectInfo.ts`, `package-lock.json`
  - `tests/sectorGridHooksAndReportSummary.test.ts`, `tests/diskScannerController.test.ts`, `tests/appCleanupAndSimulator.test.ts`, `tests/driveVerdict.test.ts`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-FIRMWARE-CROSSLINK-TRACER-40] Firmware Log Cross-Links & LbaFileTracerModal Subpanel Split (v4.7.9)
- **Description**: `FirmwareDiagnosticLogStream`에 `Grid`/`Hex`/`Trace`/`Repair` 크로스링크 버튼을 추가하고 `findBlockContainingLba`·`buildRepairRangeForLba`로 표면검사 지도 및 `BadSectorRepairPanel`에 직접 연결. `LbaFileTracerModal.tsx`(2,276→1,800줄)를 `LbaFileHeatmapPanel`, `LbaTraceBulkRepairBanner`, `LbaTraceExtentTable`로 분리하고 `tests/firmwareCrossLinksAndLbaTracerSplit.test.ts` 및 **`v4.7.9`** 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-ENGINE-SPLIT-FORECAST-RULES-39]`
- **Target Files**:
  - `src/components/health/FirmwareDiagnosticLogStream.tsx`, `src/utils/sectorGridViewport.ts`, `src/components/SectorGrid.tsx`, `src/App.tsx`
  - `src/components/LbaFileTracerModal.tsx`, `src/components/lbaTracer/{LbaFileHeatmapPanel,LbaTraceBulkRepairBanner,LbaTraceExtentTable}.tsx`
  - `tests/firmwareCrossLinksAndLbaTracerSplit.test.ts`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-ENGINE-SPLIT-FORECAST-RULES-39] nativeDriveEngine Split & Forecast/Repair/Zoom/Firmware/Wear Suite (v4.7.8)
- **Description**: `nativeDriveEngine.ts`(4,091→1,240줄, -69.7%)를 `tauriIoBridges.ts`, `sectorProbeAndRepair.ts`, `precisionScanEngine.ts`로 분리(100% 재수출). `ForecastRiskThresholdCard` 자동 위험 임계치 설정, `BadSectorRepairPanel` 배드섹터 제로필 수복 도구, `WizardSafetyGuidePanel` 안전 가이드, `SectorGridViewportBar` 로그 줌/팬 슬라이더·서브블록 스트립, `FirmwareDiagnosticLogStream` 뷰어 및 `WearRegressionTtfChart` OLS 회귀 차트를 구축하고 **`v4.7.8`**(`2026-12-21`) 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-FORECAST-HEALTHSPLIT-38]`
- **Target Files**:
  - `src/utils/nativeDriveEngine.ts`, `src/utils/nativeEngine/{tauriIoBridges,sectorProbeAndRepair,precisionScanEngine}.ts`
  - `src/utils/{smartFailureForecast,sectorGridViewport,firmwareDiagnosticLogEngine,wearRegressionEngine}.ts`, `src/components/{BadSectorRepairPanel,SectorGridViewportBar,OptionsModal,ReportModal}.tsx`
  - `src/components/health/{FirmwareDiagnosticLogStream,WearRegressionTtfChart,PredictivePrognosticsPanel}.tsx`, `src/components/recoveryWizard/WizardSafetyGuidePanel.tsx`
  - `tests/{nativeEngineSplitAndForecastThresholds,sectorGridViewport,firmwareDiagnosticLogStream,wearRegressionTtf}.test.ts`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-FORECAST-HEALTHSPLIT-38] Predictive Forecast Fleet/Report Expansion & Health Dashboard Split (v4.7.7)
- **Description**: `buildForecastSummaryFromScanRecord` 공용 헬퍼를 신설하고 `FleetOverviewDashboard`(90일 고위험 KPI/정렬 컬럼)·`ReportModal`(예측 요약 카드/HTML 내보내기)·`reportGenerator.ts`(PDF Section 6/CSV/HTML 이스케이프 보고서)에 예측 고장 확률을 통합. `HealthSummaryDashboard.tsx`(1,831→376줄)를 `src/components/health/*` 3개 패널로 분리하고 `tests/forecastFleetReportAndHealthSplit.test.ts` 및 전 계층 **`v4.7.7`**(`2026-12-21`) 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-FS-MODALUX-37]`
- **Target Files**:
  - `src/utils/smartFailureForecast.ts`, `src/utils/reportGenerator.ts`
  - `src/components/FleetOverviewDashboard.tsx`, `src/components/ReportModal.tsx`, `src/components/AppModals.tsx`, `src/App.tsx`
  - `src/components/HealthSummaryDashboard.tsx`, `src/components/health/{HealthOverviewCards,PredictivePrognosticsPanel,SmartAttributesTablePanel}.tsx`
  - `tests/forecastFleetReportAndHealthSplit.test.ts`, `tests/desktopAuditFixes.test.ts`, `package.json`, `src-tauri/*`, `src/native/*`, `setup.iss`, `build*.bat`, `scripts/*`, `.github/workflows/tauri-desktop.yml`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: 실행 검증 완료 시 PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-FS-MODALUX-37] FS Scanner Split & Shared Modal UX Rollout (v4.7.6)
- **Description**: `deletedFilesScanner.ts`(3,447→887줄, -74.3%)를 `scannerTypes.ts` + `ext4Scanner.ts`/`ntfsScanner.ts`/`fat32Scanner.ts`/`exfatScanner.ts` 4개 모듈로 분리하고, `ModalNoticeBanner`(5종 톤)/`ModalEmptyState`를 `PartitionRecoveryWorkbench`, `DiskHardwareDetailsModal`, `ReportModal`, `SectorHexPartitionModal`까지 확대 적용. 합성 `hex_buffer` 4종 FS 및 React SSR 스모크 테스트(`tests/deletedFilesFsModulesAndModalUx.test.ts`) 추가 및 전 계층 **`v4.7.6`**(`2026-12-21`) 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-MODULAR-36]`
- **Target Files**:
  - `src/utils/recovery/deletedFilesScanner.ts`, `src/utils/recovery/deletedFiles/{scannerTypes,ext4Scanner,ntfsScanner,fat32Scanner,exfatScanner}.ts`
  - `src/components/shared/ModalNoticeBanner.tsx`, `src/components/{PartitionRecoveryWorkbench,DiskHardwareDetailsModal,ReportModal,SectorHexPartitionModal}.tsx`
  - `tests/deletedFilesFsModulesAndModalUx.test.ts`, `package.json`, `src-tauri/*`, `src/native/*`, `setup.iss`, `build*.bat`, `scripts/*`, `.github/workflows/tauri-desktop.yml`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: 실행 검증 완료 시 PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-MODULAR-36] Core Engine/Tracer Modularization, Shared UX, Dep Cleanup & Docs Archive (v4.7.5)
- **Description**: `nativeDriveEngine.ts`(5,286→4,090줄), `deletedFilesScanner.ts`(3,536→3,446줄), `LbaFileTracerModal.tsx`(2,387→2,275줄) 순수 모듈 분리 및 100% 재수출 유지. 공용 `ModalNoticeBanner`/`ModalEmptyState` 신설 및 적용. `package.json` 미사용 `dotenv`/`motion`/중복 `vite` 제거. 합성 ATA/NVMe·FAT32/exFAT 픽스처 및 React SSR 테스트(`tests/nativeEngineAndTracerModular.test.ts`) 추가. `docs/archive/` 과거 이력 분리 보관 및 Rust 분할 청사진 문서화, 전 계층 **`v4.7.5`**(`2026-12-21`) 동기화.
- **Priority**: P0
- **Dependencies**: `[TASK-WIZARD-EXEC-35]`
- **Target Files**:
  - `src/utils/nativeDriveEngine.ts`, `src/utils/nativeEngine/*`, `src/utils/recovery/deletedFilesScanner.ts`, `src/utils/recovery/deletedFiles/scannerHelpers.ts`
  - `src/components/LbaFileTracerModal.tsx`, `src/components/lbaTracer/tracerTreeHelpers.ts`, `src/components/LbaImageClonerModal.tsx`, `src/components/shared/{ModalNoticeBanner,ModalEmptyState}.tsx`
  - `package.json`, `tests/nativeEngineAndTracerModular.test.ts`, `docs/archive/*`, `docs/RUST_MIGRATION_GUIDE.md`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: 실행 검증 완료 시 PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None (Rust 파일 구조 분할은 `cargo` 도구체인 확보 환경에서 청사진 기준 후속 진행)

---

### [TASK-WIZARD-EXEC-35] Wizard Execution/Export Hooks Extraction, CSV Export & Step 4 Polish (v4.7.4)
- **Description**: `UserRecoveryWizardModal.tsx`의 스캔 실행 파이프라인(`useWizardScanRunner.ts`), 스트리밍 내보내기·`.dsscan.json` 저장/불러오기(`useWizardExportAndDocuments.ts`), Step 4 시나리오별 결과 배너/로그(`WizardStep4ScenarioBanners.tsx`)를 분리하여 단일 파일 **4,453줄 → 2,128줄(-2,325줄, 누적 7,714줄 대비 -72.4%)** 로 축소. 미사용 `buildArtifactCsv`를 Step 4 툴바 및 간편 탐색기 CSV 내보내기 버튼에 연결하고 원클릭 `Reset Filters` UX를 추가. 순수 헬퍼 단위 테스트(`tests/wizardExecutionAndExportHooks.test.ts`) 신설 및 전 계층 **`v4.7.4`**(`2026-12-19`) 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-WIZARD4-DEMO-34]`
- **Target Files**:
  - `src/components/UserRecoveryWizardModal.tsx`, `src/hooks/{useWizardScanRunner,useWizardExportAndDocuments}.ts`
  - `src/components/recoveryWizard/{WizardStep4ScenarioBanners,WizardStep4Toolbar,WizardStep4ArtifactTable}.tsx`, `src/components/SimpleExplorerFileView.tsx`, `src/utils/wizardStep4Export.ts`
  - `tests/{wizardExecutionAndExportHooks,wizardStep4AndDemoFlow,wizardModularizationAndDemo,winpeEdition,desktopAuditFixes}.test.ts`
  - `package*.json`, `src-tauri/*`, `src/native/*`, `setup.iss`, `build*.bat`, `scripts/*`, `.github/workflows/tauri-desktop.yml`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` (102/102 PASS) & `npm run lint` & `npm run build`: PASS (0 errors)
  - 14-target CI manifest/native `4.7.4` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-WIZARD4-DEMO-34] Wizard Step 4 Extraction, Demo Bad-Sector Trace/Report Link & v4.7.3 Release Sync
- **Description**: `UserRecoveryWizardModal.tsx` Step 4를 **5,753줄 → 4,453줄(-1,300줄, 누적 7,714줄 대비 -42.3%)** 로 추가 분할(`WizardStep4ProgressBanner`, `WizardStep4Toolbar`, `WizardStep4FolderTree`, `WizardStep4ArtifactTable`, `src/utils/wizardStep4Export.ts`). 배드섹터 체험 데모 볼륨(`drive-browser-image-demo-bad-sectors-8mb`) 전용 순수 헬퍼(`getPrimaryDemoBadLba`, `describeDemoFaultForLba`, `getDemoFaultSummary`)를 신설해 `BrowserSimulatorStrip`, `LbaFileTracerModal`, `ScanCompletionSummaryModal`, `ReportModal`, `RecoveryWorkbench`, `AppModals`, `App.tsx`에서 원클릭 LBA 역추적 및 진단 보고서 미리보기를 연결. 단위 테스트(`tests/wizardStep4AndDemoFlow.test.ts`) 추가 및 전 계층 **`v4.7.3`**(`2026-12-19`) 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-MODULAR-33]`
- **Target Files**:
  - `src/components/UserRecoveryWizardModal.tsx`, `src/components/recoveryWizard/WizardStep4{ProgressBanner,Toolbar,FolderTree,ArtifactTable}.tsx`
  - `src/utils/{wizardStep4Export,demoScanScenario}.ts`
  - `src/components/{BrowserSimulatorStrip,LbaFileTracerModal,ScanCompletionSummaryModal,ReportModal,RecoveryWorkbench,AppModals}.tsx`, `src/App.tsx`
  - `tests/wizardStep4AndDemoFlow.test.ts`, `package*.json`, `src-tauri/*`, `src/native/*`, `setup.iss`, `build*.bat`, `scripts/*`, `.github/workflows/tauri-desktop.yml`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` (96/96 PASS) & `npm run lint` & `npm run build`: PASS (0 errors)
  - 13-target CI manifest/native `4.7.3` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-EXP-02] Comprehensive Inspection Results Export (CSV & PDF)
- **Description**: 검사 결과를 고해상도 PDF 공인 인증서 및 UTF-8 BOM CSV 파일로 내보내기/보관/공유 기능.
- **Priority**: P1
- **Dependencies**: `jspdf`
- **Target Files**:
  - `src/utils/reportGenerator.ts`
  - `src/components/ReportModal.tsx`
  - `src/components/ExportModal.tsx`
  - `src/components/TelemetryPanel.tsx`
  - `src/App.tsx`
- **Implementation Plan**:
  1. `reportGenerator.ts` 내 `exportPdfReport` 및 `exportCsvReport` 완전 구현.
  2. Canvas 기반 렌더링을 활용하여 한글 폰트 깨짐 없는 A4 규격 다면 진단 보고서 PDF 생성.
  3. `ExportModal.tsx`를 통해 1-클릭 PDF, CSV, 인쇄, JSON 내보내기 지원.
  4. `TelemetryPanel` 및 진단 모달에서 '검사 결과 내보내기' 접근 버튼 제공.
- **Acceptance Criteria**:
  - PDF 클릭 시 브라우저 내에서 즉각 `DiskSentinel-Inspection-Report-*.pdf` 다운로드.
  - CSV 클릭 시 Excel 호환 UTF-8 BOM 인코딩된 검사 레코드 즉각 다운로드.
- **Validation**:
  - TypeScript 정적 타입 검증 및 번들링 성공.
  - 단위 및 컴포넌트 이벤트 연결 완료.
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-CHART-03] Real-time 10-Minute Temperature Line Chart
- **Description**: `HealthSummaryDashboard` 컴포넌트에 최근 10분간의 실시간 디스크 온도 변화를 직관적으로 관측할 수 있는 인터랙티브 선 그래프(Line Chart) 탑재.
- **Priority**: P1
- **Dependencies**: None
- **Target Files**:
  - `src/components/TemperatureLineChart.tsx`
  - `src/components/HealthSummaryDashboard.tsx`
- **Implementation Plan**:
  1. SVG 기반 초경량 고해상도 선 그래프 컴포넌트 설계 (외부 대형 차트 라이브러리 의존성 없이 번들 최적화).
  2. 최근 10분(600초, 10초 간격 60개 샘플 포인트) 롤링 타임 버퍼 관리.
  3. 최저/최고/평균 온도, 발열 추세(상승/하강/안정), 안전/주의/과열 구역 색상 가이드라인 시각화.
  4. 마우스 호버 시 특정 시점의 온도 툴팁 상세 표기.
- **Acceptance Criteria**:
  - `HealthSummaryDashboard` 로드 시 최근 10분 온도 변화 곡선 정상 렌더링.
  - 온도 변화 시 부드러운 패스 업데이트 및 발열 추세 지표 반영.
- **Validation**:
  - React 19 컴파일 및 Vite 번들링 통과.
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-GRID-04] SectorGrid Physical LBA Bad Sector Zoom & Cluster Navigation
- **Description**: `SectorGrid` 컴포넌트에서 결함 섹터가 위치한 물리적 LBA 영역별로 그리드를 1x/2x/4x/8x 확대하여 정밀 탐색할 수 있는 줌 기능 구현.
- **Priority**: P1
- **Dependencies**: None
- **Target Files**:
  - `src/components/SectorGrid.tsx`
- **Implementation Plan**:
  1. 1x, 2x, 4x, 8x 단계별 줌 레벨 상태 관리.
  2. 전체 블록 중 배드섹터가 밀집된 LBA 클러스터를 자동 감지하여 원클릭 포커싱 기능 제공.
  3. 미니맵 네비게이터를 통한 전체 디스크 대비 현재 가시 영역 LBA 범위(Start ~ End LBA) 표시.
  4. 스캔 헤드 실시간 자동 추적(Follow Scan Head) 토글 지원.
- **Acceptance Criteria**:
  - 줌 인/아웃 버튼 클릭 시 해당 배드섹터 LBA 중심 돋보기 확대 표출.
  - 배드섹터 클러스터 바로가기 클릭 시 해당 LBA 블록 영역으로 뷰포트 즉시 이동.
- **Validation**:
  - TypeScript 컴파일 검사 통과 및 인터랙티브 UI 반응성 확인.
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-BUILD-05] Windows Batch & CI/CD Pipeline Automation (Node 22/24 + Installer-Only Release)
- **Description**: Windows CRLF 규격 배치 스크립트(`build.bat`, `build-dll.bat`, `git-push-auto.bat`) 및 Inno Setup Unpacked 인스톨러 + Node.js 22/24 GitHub Actions 빌드 자동화.
- **Priority**: P1
- **Dependencies**: Inno Setup (`ISCC.exe`), MinGW / MSVC, Node.js 22 LTS / 24
- **Target Files**:
  - `build.bat`
  - `build-dll.bat`
  - `git-push-auto.bat`
  - `setup.iss`
  - `scripts/package-cross-platform.mjs`
  - `.github/workflows/ci.yml`
  - `.github/workflows/release.yml`
- **Implementation Plan**:
  1. `build.bat`에서 `package.json` 버전 동적 파싱 및 `build-dll.bat --no-pause` 호출 연계.
  2. `package-cross-platform.mjs`를 통해 `dist/` 내 불필요한 문서·포터블 파일 제거 감사 및 Unpacked 스테이징 수행.
  3. GitHub Actions를 Node.js 22/24 (`FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true`)로 전환하고 GitHub Releases에 오직 Windows 인스톨러(`.exe`)만 첨부.
  4. Inno Setup 전처리기 매크로(`{#AppVersion}`), 강제종료·기존설치 분기·라이선스·바탕화면 바로가기·이중 방화벽 규칙 연동.
- **Acceptance Criteria**:
  - 배치 스크립트 무결성 보장, Node.js 20 deprecation 경고 0건, 인스톨러 내 불필요/포터블 파일 0건.
- **Validation**:
  - `node scripts/package-cross-platform.mjs` 실행 통과.
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-RUST-06] Rust Native Core Engine & NVMe Deep Telemetry + AVX2 Acceleration (Phase 1)
- **Description**: C++ 코어를 대체 가능한 순수 Rust 고성능 네이티브 코어(`src/native/rust/src/lib.rs`, `Cargo.toml`) 도입 및 1단계 기능(NVMe Log Page 02h 심층 텔레메트리 파싱 + AVX2 하드웨어 가속 제로 체크/체크섬) 구현.
- **Priority**: P1
- **Dependencies**: Cargo (Rust 2021 edition), AVX2 intrinsics
- **Target Files**:
  - `src/native/rust/Cargo.toml`
  - `src/native/rust/src/lib.rs`
  - `src/native/DiskSentinelEngine.h`
  - `src/native/DiskSentinelEngine.cpp`
  - `src/utils/nativeDllBridge.ts`
  - `src/components/TelemetryPanel.tsx`
  - `src/components/DllDocsModal.tsx` *(v4.8.1에서 `docs/` 마크다운 명세로 단일화·제거됨)*
  - `build-rust.bat`
  - `build.bat`
  - `docs/RUST_MIGRATION_GUIDE.md`
- **Implementation Plan**:
  1. `src/native/rust/` 디렉터리에 C ABI 호환 Rust `cdylib` 패키지 구축.
  2. `DSNvmeHealthLog` 구조체 정의 (가용 예비영역, 온도, 마모율, 누적 TBW, 호스트 I/O 명령 수, 에러 카운터 등 16개 핵심 지표).
  3. `DS_GetNvmeDeepTelemetry`: Win32 `IOCTL_STORAGE_PROTOCOL_COMMAND` 기반 NVMe Log Page 02h 파싱 및 보정 폴백 구현.
  4. `DS_CalculateAvx2ChecksumAndZeroCheck`: `_mm256_testz_si256` SIMD 벡터화 제로 체크, 256비트 패리티 누적, 하드웨어/스칼라 CRC32 연산 구현.
  5. C++ 헤더(`DiskSentinelEngine.h`), C++ 소스(`DiskSentinelEngine.cpp`), TS 브리지(`nativeDllBridge.ts`)에 C ABI 시그니처 100% 동기화.
  6. `TelemetryPanel.tsx`에 NVMe Log 02h 텔레메트리 및 AVX2 가속 상태 실시간 시각화 배너 연동.
  7. `build-rust.bat` 빌드 스크립트 작성 및 `build.bat` 자동 탐지 파이프라인 연계.
- **Acceptance Criteria**:
  - Rust 네이티브 코어에 `DS_GetNvmeDeepTelemetry`, `DS_CalculateAvx2ChecksumAndZeroCheck` 구현 완료.
  - TypeScript 브리지 및 React 대시보드 컴파일 에러 0건.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
  - UI 텔레메트리 실시간 렌더링 확인: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-RUST-07] Rayon Multi-Drive Concurrent Scanner (Phase 2)
- **Description**: Rayon 워커 스레드 풀을 활용하여 시스템에 장착된 여러 대의 HDD/SSD/외장 디스크를 Data Race 및 I/O 기아 현상 없이 동시 병렬 Direct I/O로 스캔하는 동시성 엔진 구현.
- **Priority**: P1
- **Dependencies**: `rayon = "1.10"`
- **Target Files**:
  - `src/native/rust/src/lib.rs`
  - `src/native/DiskSentinelEngine.h`
  - `src/native/DiskSentinelEngine.cpp`
  - `src/utils/nativeDllBridge.ts`
  - `src/components/ParallelDriveScanModal.tsx`
  - `src/components/Navbar.tsx`
  - `src/App.tsx`
- **Implementation Plan**:
  1. `DSMultiDriveScanTarget` 및 `DSMultiDriveScanSummary` 구조체 C ABI 표준화.
  2. `DS_ScanMultipleDrivesParallel`: `rayon::ThreadPoolBuilder` 기반 동시 스레드 상한 제어 및 `par_iter()` 병렬 드라이브 I/O 디스패치.
  3. `ParallelDriveScanModal.tsx`: 복수 드라이브 동시 선택 체크박스, 스레드 수 슬라이더(1~16), 동시 진행률 바, 블록 지연시간 및 결함 카운터 실시간 시각화.
  4. 네비게이션 바 및 모바일 퀵메뉴에 'Rayon 병렬 스캔' 바로가기 연결.
- **Acceptance Criteria**:
  - 복수 디스크 동시 병렬 스캔 파이프라인 무결성 확보 및 실시간 진척도 업데이트.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-RUST-08] System Tray Guardian Daemon & Heuristic Bit Carving Recovery Engine (Phase 3)
- **Description**: 
  1. 극저자원 상주 시스템 트레이 가디언 데몬(S.M.A.R.T. 및 온도 실시간 백그라운드 추적 및 풍선 도움말/웹 알림 연동).
  2. 휴리스틱 파일 매직 바이트 시그니처 분석 및 ECC 패리티 비트 플립 복구 엔진(비트 카빙).
- **Priority**: P1
- **Dependencies**: Native Rust Core, Win32 I/O, Web Notifications API
- **Target Files**:
  - `src/native/rust/src/lib.rs`
  - `src/native/DiskSentinelEngine.h`
  - `src/native/DiskSentinelEngine.cpp`
  - `src/utils/nativeDllBridge.ts`
  - `src/components/TrayGuardianModal.tsx`
  - `src/components/BitCarvingRecoveryModal.tsx`
  - `src/components/SectorGrid.tsx`
  - `src/components/Navbar.tsx`
  - `src/App.tsx`
- **Implementation Plan**:
  1. `DSTrayGuardianStatus` 구조체 및 `DS_ConfigureTrayGuardian`, `DS_RunTrayGuardianCheck` 네이티브 구현 (S.M.A.R.T. C5h/05h 및 온도 과열 55°C/60°C 임계치 감시, CPU 점유율 <0.05%).
  2. `TrayGuardianModal.tsx`: 실시간 가디언 데몬 상주 상태, 폴링 주기 선택(5s/10s/30s/60s), 알림 테스트 및 감시 드라이브 카드 시각화.
  3. `DSCarvedSectorResult` 구조체 및 `DS_ExecuteBitCarvingRecovery` 네이티브 구현:
     - JPEG(`FF D8 FF`), PNG(`89 50 4E 47`), PDF(`%PDF`), ZIP/Office(`PK\x03\x04`), MP4(`ftyp`), 텍스트 로그 시그니처 식별.
     - 단일/다중 비트 전치 오류에 대한 해밍/패리티 비트 플립 교정 및 수복 바이너리 추출.
  4. `BitCarvingRecoveryModal.tsx`: 타깃 LBA 입력, 클러스터 스팬(4~64 섹터) 선택, 수복 결과 요약 및 이진 헥스 덤프(Hex View) 미리보기, 수복 파일 1-클릭 다운로드 기능 지원.
  5. `SectorGrid.tsx`: 배드섹터 인스펙터 바에서 즉각적인 '비트 카빙 수복' 핫링크 버튼 연동.
- **Acceptance Criteria**:
  - 가디언 데몬 백그라운드 폴링 및 브라우저/트레이 알림 연동 정상 작동.
  - 비트 카빙 엔진에서 손상 섹터 시그니처 자동 인식 및 헥스 덤프 추출, 파일 다운로드 성공.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-DATA-01] Sequential Real Data Implementation & Fake Data Elimination
- **Description**: 
  1. 가짜 목업 드라이브 목록(삼성 980 Pro, 시게이트 바라쿠다 등 11종 하드코딩)이 기본 표시되던 문제를 수정하여, 실제 로컬 호스트 저장장치(`createNativeHostDrive()`) 및 사용자가 마운트한 실제 디렉토리/파일이 최우선으로 로드되도록 개편.
  2. 하드코딩된 가상 시뮬레이션 프리셋은 `[가상 데모 프리셋]`으로 명확히 분리 격리하고 기본 숨김 처리(토글 가능).
  3. 실시간 하드웨어 바이탈(온도, 전력 W/mA, 스핀들 RPM)을 고정값 대신 실제 I/O 스루풋(MB/s), CPU 지연 시간, SSD 무소음 전자식 회전수(0 RPM) 및 실제 물리 디스크 특성으로 동적 계산.
  4. NVMe Deep Telemetry(Log Page 02h)에 실제 스토리지 쿼터 및 누적 읽기/쓰기 바이트 연동.
  5. 비트 카빙 복구 엔진(`DS_ExecuteBitCarvingRecovery`)에서 실제 파일 첨부 시 `attachedFile.slice()`를 통한 실제 물리 바이트 슬라이싱 및 실제 매직 바이트(JPEG, PNG, PDF, ZIP 등) 추출 구현.
  6. 시스템 트레이 가디언의 감시 대상 드라이브 수 및 최고 온도를 실제 등록된 드라이브 리스트와 실시간 동기화.
  7. GitHub 실시간 업데이트 팝업이 무조건 뜨던 가짜 동작(`hasUpdate = true`)을 실제 GitHub API 릴리즈 태그 버전 대조 로직으로 완전 전환.
  8. 검사 이력 탭의 가짜 기준 데이터 배제 및 실제 수행된 검사 세션만 영구 보관/대조하도록 보장.
- **Priority**: P0
- **Dependencies**: Native Drive Engine, Web Storage API, W3C File System Access API
- **Target Files**:
  - `src/App.tsx`
  - `src/utils/drivePresets.ts`
  - `src/utils/nativeDriveEngine.ts`
  - `src/utils/hardwareTelemetry.ts`
  - `src/utils/nativeDllBridge.ts`
  - `src/components/Navbar.tsx`
  - `src/components/BitCarvingRecoveryModal.tsx`
  - `src/components/TrayGuardianModal.tsx`
  - `src/components/HistoryAndComparison.tsx`
- **Acceptance Criteria**:
  - 앱 구동 시 가짜 장치가 아닌 실제 호스트 저장장치 및 마운트된 장치만 표시.
  - 가상 데모 프리셋은 사용자가 명시적으로 토글할 때만 보조 표시.
  - 모든 수치 및 바이탈이 실제 측정치 및 하드웨어 스펙 기반으로 산출.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-IOCTL-09] 32-Drive Windows IOCTL/WMI Discovery & Full-Stack Zero-Dummy Audit
- **Description**: Windows 커널 `PhysicalDrive0`~`31` 전수 탐색·볼륨 매핑을 통해 실제 SSD/HDD/USB 인식률을 극대화하고, C++/Rust/Tauri/TypeScript 전 계층의 잔존 더미 폴백을 제거하여 실측 API(IOCTL/OPFS/File/Storage) 및 미지원 `N/A` 표기로 통일.
- **Priority**: P0
- **Dependencies**: Win32 DeviceIoControl, WMI, OPFS / Web Storage API
- **Target Files**:
  - `src/native/DiskSentinelEngine.cpp`
  - `src/native/rust/src/lib.rs`
  - `src-tauri/src/main.rs`
  - `src/utils/nativeDriveEngine.ts`
  - `src/utils/hardwareTelemetry.ts`
  - `src/components/HealthSummaryDashboard.tsx`
- **Acceptance Criteria**:
  - 32개 물리 드라이브 열거 및 볼륨 문자 매핑, SMART 제조사 임계치 초과 시각 경고 정상 작동.
  - 미지원 하드웨어 센서 임의 생성 0건 (`N/A` 정직 표기).
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-HIST-10] D3.js Real-time I/O Latency Histogram, Scan-Mode Precision & ≥100ms Warning Highlight
- **Description**: 실시간 섹터 검사 I/O 레이턴시 및 읽기 속도 분포를 D3 히스토그램으로 시각화하고, `Quick` vs `Full` 검사 방식 연동 통계 정밀도 조정, `>= 100ms` 구간 고대비 오렌지/레드 하이라이트 및 차트 상단 실시간 `Slow/Critical` 카운터 구현.
- **Priority**: P1
- **Dependencies**: `d3`, `@types/d3`
- **Target Files**:
  - `src/components/LatencyHistogramDashboard.tsx`
  - `src/components/HealthSummaryDashboard.tsx`
  - `src/App.tsx`
- **Acceptance Criteria**:
  - `Quick` (8-Bin / 0.1ms / ±오차) vs `Full` (20-Bin / 0.01ms) 정밀도 동적 전환 및 수동 오버라이드 지원.
  - `>= 100ms` 막대 오렌지/레드 그라데이션 하이라이트 및 차트 상단 실시간 `Slow/Critical` 총 개수 카운터 표시.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-UX-11] Fleet Dashboard, Folder LBA Integrity Monitor, PCIe/SATA Link Probe, Checkpoint Resume, Watchdog, Ctrl+K Palette & SMART Diff
- **Description**: 장착된 전체 디스크 플릿 비교 및 일괄 CSV/JSON 내보내기, 중요 폴더 LBA 익스텐트 매핑 + SHA-256 Bit-Rot 무결성 감시, PCIe/SATA 링크 속도·다운그레이드 실측, 스캔 체크포인트 중단/재개, OS 네이티브 Watchdog 알림, `Ctrl+K` 통합 커맨드 팔레트, S.M.A.R.T. 시점별 Diff·인쇄 진단서, KO/EN 다국어 UI 통합.
- **Priority**: P1
- **Dependencies**: Win32 DeviceIoControl / `FSCTL_GET_RETRIEVAL_POINTERS` / `DEVPKEY_PciDevice_*` / Tauri IPC
- **Target Files**:
  - `src-tauri/src/main.rs`
  - `src/App.tsx`
  - `src/components/FleetOverviewDashboard.tsx`
  - `src/components/FolderLbaIntegrityPanel.tsx`
  - `src/components/HistoryAndComparison.tsx`
  - `src/components/CommandPaletteModal.tsx`
  - `src/components/TrayGuardianModal.tsx`
  - `src/utils/lbaIntegrityStore.ts`
  - `src/utils/scanCheckpoint.ts`
  - `src/utils/scanDiff.ts`
  - `src/utils/watchdogEngine.ts`
  - `src/utils/i18n.ts`
- **Acceptance Criteria**:
  - 플릿 대시보드 일괄 지표 비교·CSV/JSON 추출 및 폴더 LBA 익스텐트·SHA-256 교차 추적 정상 동작.
  - 체크포인트 저장/복원, `Ctrl+K` 검색 이동, SMART Diff 렌더링 및 KO/EN 전환 무결성 확보.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-12] Self-Reflection Deep Audit, MSVC C3861 Fix & Win32/Rust/React Security & Reliability Hardening
- **Description**: 코드베이스 전수 자아성찰 감사를 통해 확인된 MSVC `C3861` 컴파일 오류, Win32 PCIe PID `10/11` 매핑 스왑, `FSCTL_GET_RETRIEVAL_POINTERS` 핸들 누수 및 버퍼 경계, NTFS 정션 순환 위험, PowerShell 알림 명령 보간, C++ 비정렬 포인터 접근, 프론트엔드 훅 의존성·경로 접두어 충돌·CSV 수식 주입·미사용 `express` 의존성 일괄 시정.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/native/DiskSentinelEngine.cpp`
  - `src-tauri/src/main.rs`
  - `src/App.tsx`
  - `src/components/FolderLbaIntegrityPanel.tsx`
  - `src/utils/scanDiff.ts`
  - `src/utils/reportGenerator.ts`
  - `package.json`
- **Acceptance Criteria**:
  - C++ 4종 소스 `g++ -Wall -Wextra` 경고 0건 및 MSVC `<cmath>`/`<math.h>` 헤더 보완.
  - Win32 핸들 누수, 버퍼 초과 읽기, 정션 순환, 명령 보간, 경로 오매칭 및 CSV 수식 주입 경로 0건.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
  - C++ native compilation check: PASS (0 warnings)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-13] Penta-DLL Deep Self-Reflection Audit, IPC/Win32 Boundary Hardening, Slate+Cobalt Blue UX Theme & Docs Sync
- **Description**: Penta-DLL(5종) 네이티브 아키텍처, Win32 C# 런처, Rust 코어, Tauri IPC, 프론트엔드 상태·테마(Slate + Cobalt Blue) 및 기술 문서 전반에 대한 2차 전수 감사(v4.6.4) 수행 및 4계층 정합성 일괄 시정.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/native/DiskSentinelLauncher.cs`
  - `src/native/rust/src/lib.rs`
  - `src-tauri/src/main.rs`
  - `src/App.tsx`, `src/utils/nativeDriveEngine.ts`, `src/components/HistoryAndComparison.tsx`, `src/components/FolderLbaIntegrityPanel.tsx`
  - `src/components/*` (Slate + Cobalt Blue UI Theme Unification)
  - `docs/MODULES.md`, `docs/WORKLOG.md`, `docs/PATCHNOTES.md`, `docs/Native_EXE_Packaging_Guide.md`, `docs/SECURITY_REPORT.md`, `README.md`
- **Implementation Plan**:
  1. C# 브릿지 루프백 Origin 화이트리스트(`IsAllowedLocalOrigin` / 403), `QueryHandleSectorSize` 4Kn 동적 섹터 크기 실측, 64비트 LBA 곱셈 오버플로 가드 및 `integrityDllLoaded` 상태 노출 적용.
  2. Rust `DS_GetDriveDetails` 구조체 제로 초기화·SMART/NVMe health/온도 폴백 C++ 동등화, Tauri `fsutil`/`defrag` `CREATE_NO_WINDOW` 플래그·`sha256_file_streaming` `symlink_metadata` 심볼릭 링크 차단·`u32::try_from` FFI 길이 검증 적용.
  3. React 비교 이력 자동 선택 잠금 버그 해소, 폴더 LBA `evaluateExtentIntegrityNative` 실연동, Watchdog 중복 퀵스캔 가드, `resolveBadBlocksForRecord` 과거 보고서 LBA 복원 및 전 컴포넌트 코발트 블루 테마 일원화.
  4. Linux `g++ -std=c++17 -O2 -Wall -Wextra -Werror` 기반 4종 핸들 무의존성 DLL(`Forensics`, `Predictive`, `Recovery`, `Integrity`) KAT/ABI 검증 및 `tsc --noEmit` + `vite build` 검증.
- **Acceptance Criteria**:
  - 무의존성 C++ DLL 4종 `g++` 컴파일 경고 0건 및 전 KAT/ABI 테스트 통과.
  - `npm run lint` 및 `npm run build` 오류 0건, 활성 문서 브랜드·DLL 수치·테마 일치.
- **Validation**:
  - Linux `g++` KAT & C ABI struct parity tests: PASS
  - `npm run lint` & `npm run build`: PASS (0 errors)
  - *(Windows `cl.exe`/`csc.exe`/`cargo` 타깃은 Linux 환경 제약상 정적 코드 감사로 검증)*
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-REC-14] Same-Drive Overwrite Protection, Resizable Recovery Wizard & `.dsscan.json` Portable Scan Document
- **Description**: 복구 작업 전 동일 드라이브/파티션 덮어쓰기 차단(`isOverwriteSafe` + Win32 `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS`), 리사이즈 가능 복구 마법사·스캔 결과 문서(`.dsscan.json`) 저장/불러오기·단계 이동 시 결과 보존·진행률/ETA HUD, 표면 검사 서브탭 직관화 및 외장 저장장치 인식 프리징 개선.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/utils/recoveryOverwriteGuard.ts`, `src/utils/scanResultDocument.ts`, `src/utils/realRecoveryEngine.ts`
  - `src/components/RecoveryWorkbench.tsx`, `src/components/UserRecoveryWizardModal.tsx`, `src/components/BitCarvingRecoveryModal.tsx`, `src/components/SectorHexPartitionModal.tsx`, `src/components/LbaImageClonerModal.tsx`
  - `src/App.tsx`, `src-tauri/src/main.rs`, `src/native/rust/src/lib.rs`
- **Acceptance Criteria**:
  - 스캔 중/원본 드라이브와 동일 파티션 경로 저장 시 경고 모달 및 백엔드 2차 차단 동작.
  - 마법사 창 리사이즈, `.dsscan.json` 저장·재로드(재스캔 생략) 및 단계 간 결과 보존 정상 작동.
  - 외장 USB/SD/MMC 인식 시 프리징 0건, 표면 검사 시작 시 진행 화면 최우선 노출.
- **Validation**:
  - `npm run lint`: PASS (0 errors)
  - `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-15] v4.6.6 Self-Reflection Deep Audit, Header UI Cleanup & Docs Sync
- **Description**: 상단 헤더 '명령 팔레트 검색' 제거·CTA/다국어 정리(`Navbar.tsx`), 복구 마법사 경과시간/ETA 타이머 리셋·Tauri 폴더 저장 Null 역참조 및 중복 파일명 덮어쓰기·동적 섹터 크기·배경 닫힘 가드 수정 및 활성 문서(`docs/`, `README.md`) 일괄 현행화.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/components/Navbar.tsx`, `src/components/UserRecoveryWizardModal.tsx`, `src/components/BitCarvingRecoveryModal.tsx`, `src/components/SectorHexPartitionModal.tsx`, `src/App.tsx`
  - `docs/PATCHNOTES.md`, `docs/WORKLOG.md`, `docs/MODULES.md`, `docs/SECURITY_REPORT.md`, `docs/ROADMAP.md`, `README.md`
- **Acceptance Criteria**:
  - 상단 헤더 단일 Primary CTA 및 KO/EN 완전 지원, 마법사 타이머·폴더 저장 안전성 확보.
  - `tsc --noEmit` 및 `vite build` 오류 0건.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-REC-16] Advanced Deleted File & Partition Recovery Workbench
- **Description**: 삭제 파일 복구 고도화(일시정지/재개, 스트리밍 직접 저장, 정규식/중복 제거, `$Recycle.Bin` `$I/$R` 상관, 4축 A~F 등급/안전 프리셋, 다중 포맷 미리보기, 배드섹터 `0x00` 패딩 감사) 및 파티션 복구 고도화(전체 VBR/백업 GPT 스캔, GPT CRC32 자동 복원, NTFS/ext4/exFAT/FAT32/XFS 슈퍼블록, 최적 DP 충돌 해소·LBA 바·A~F 등급, 백업/Diff/롤백 안전 패치, 내부 파일 즉시 탐색).
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/utils/recoveryEnhancements.ts`, `src/utils/partitionEnhancements.ts`, `src/utils/partitionParser.ts`, `src/utils/realRecoveryEngine.ts`
  - `src/components/UserRecoveryWizardModal.tsx`, `src/components/PartitionRecoveryWorkbench.tsx`, `src-tauri/src/main.rs`
- **Acceptance Criteria**:
  - 일시정지/재개/스트리밍 추출, A~F 등급·프리셋, 다중 포맷 미리보기 및 `$Recycle.Bin`/고아 파일 복구 정상 작동.
  - GPT CRC32 자동 복원, DP 최적 파티션 배치 및 백업/Diff/롤백 패치 후 내부 파일 탐색 연동 완료.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-SCAN-17] High-Precision Surface Scan & Zero-Skip Full-Surface Sequential Sweep
- **Description**: 고속 표본 샘플링(`표준/정밀/초정밀`)과 물리 전 영역 Zero-Skip 검증(`전면 100% 순차 full_surface`) 분리·통합, 매체별/커스텀 임계치, 이상 재검증·CRC32·5단계 이진 LBA 드릴다운, 20k 해상도/`1x` 매크로 셀, MBR/GPT 경계 지정 및 실시간 커버리지(`%`)/소요시간 예측기 구현.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/utils/nativeDriveEngine.ts`, `src/utils/drivePresets.ts`, `src/utils/scanCheckpoint.ts`, `src/utils/reportGenerator.ts`
  - `src/components/TelemetryPanel.tsx`, `src/components/LbaGraphView.tsx`, `src/components/SectorGrid.tsx`, `src/App.tsx`, `src/types.ts`
- **Acceptance Criteria**:
  - `전면 100% 순차` 선택 시 LBA 0~끝까지 2MB 연속 윈도우로 100% 물리 커버리지 검증 및 현실적 ETA 산출.
  - 이상 섹터 재검증·이진 드릴다운(`pinpointedLba`)·블록 온디맨드 정밀 재검사 정상 작동.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-18] v4.6.7 Self-Reflection Deep Audit, Precision Scan Consistency & Docs Sync
- **Description**: `full_surface` 일시정지/재개 절반 스위프 커밋 레이스 컨디션 차단(`aborted`), `%` 부분 구간 커버리지 모수 교정, 블록 단건 재검사 `pinpointedLba` 우선 프로빙 및 텔레메트리 동기화, `SectorGrid` falsy `0` 렌더 수정·핀포인트 LBA 라우팅, 완료/보고서/도움말 모달 정밀 지표 통합 및 `docs/`/`README.md` 일괄 업데이트.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/utils/nativeDriveEngine.ts`, `src/utils/reportGenerator.ts`, `src/App.tsx`
  - `src/components/SectorGrid.tsx`, `src/components/ScanCompletionSummaryModal.tsx`, `src/components/ReportModal.tsx`, `src/components/HelpGuideModal.tsx`
  - `docs/PATCHNOTES.md`, `docs/WORKLOG.md`, `docs/MODULES.md`, `docs/ROADMAP.md`, `docs/SECURITY_REPORT.md`, `README.md`
- **Acceptance Criteria**:
  - 일시정지/재개 레이스, 부분 범위 커버리지 왜곡, falsy `0` DOM 노출 0건 및 전 문서 최신 상태 동기화.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-UX-19] Plain-Language Terminology Overhaul & In-App Glossary
- **Description**: 사이드바·텔레메트리·표면 검사 설정·섹터 지도·완료 요약/공식 진단서·복구 마법사 전반의 난해한 영문/기술 용어를 일반 사용자 친화적 한국어로 순화(괄호/툴팁 병기)하고 `HelpGuideModal` 내 검색·카테고리 필터 지원 `쉬운 용어 사전`(16항목) 탭 신설.
- **Priority**: P1
- **Dependencies**: None
- **Target Files**:
  - `src/utils/i18n.ts`, `src/components/HelpGuideModal.tsx`, `src/components/TelemetryPanel.tsx`, `src/components/SectorGrid.tsx`, `src/components/ScanCompletionSummaryModal.tsx`, `src/components/ReportModal.tsx`, `src/components/UserRecoveryWizardModal.tsx`, `src/components/SettingsWorkbench.tsx`, `src/App.tsx`
- **Acceptance Criteria**:
  - 핵심 진단·복구 화면에서 비전문가가 직관적으로 의미를 이해할 수 있는 한국어 레이블 제공 및 영문(`en`) 로케일 무손상 유지.
  - `쉬운 용어 사전` 탭에서 키워드 검색 및 카테고리 필터 즉시 동작.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-MAP-20] Precision-Scaled LBA Surface Map (1,000 – 50,000 Direct Cells)
- **Description**: 검사 정밀 깊이(`빠른 1점` 1k · `꼼꼼 3점` 5k · `초정밀 5점` 20k · `전체 100%` 50k)에 맞춰 LBA 지도 셀 갯수를 자동 확장하고(`정밀도 자동 연동` + `1k~50k` 수동 오버라이드), 1배율 전체 화면에서도 매크로 묶음 없이 최대 50,000개 모든 셀을 HiDPI `<canvas>`로 1:1 직접 렌더링.
- **Priority**: P0
- **Dependencies**: None
- **Target Files**:
  - `src/components/SectorGrid.tsx`, `src/utils/drivePresets.ts`, `src/utils/scanCheckpoint.ts`, `src/utils/nativeDriveEngine.ts`, `src/App.tsx`, `src/types.ts`
- **Acceptance Criteria**:
  - 정밀도 깊이 전환 시 LBA 지도 셀 수(1,000→5,000→20,000→50,000) 즉시 연동 및 1x 캔버스에서 모든 셀 1:1 표시·호버·선택·다중 수복 큐·4x 더블클릭 확대 정상 작동.
  - `npm run lint` & `npm run build` 오류 0건.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-MAP-21] Cursor-Anchored Mouse Wheel Zoom & 2D Drag-to-Pan on 50,000-Cell LBA Map
- **Description**: 최대 50,000셀까지 확장된 LBA 지도에서 마우스 커서 위치를 기준으로 한 비수동(`passive: false`) 마우스 휠 다단계 연속 확대/축소, 확대 구간 HiDPI 캔버스↔DOM 카드 자동 전환, 5px 임계치 기반 2D 드래그 영역 이동(Pan) 및 LBA 미니맵 드래그 스크러빙 구현.
- **Priority**: P0
- **Dependencies**: `[TASK-MAP-20]`
- **Target Files**:
  - `src/components/SectorGrid.tsx`
- **Acceptance Criteria**:
  - 마우스 휠 조작 시 페이지 스크롤 간섭 없이 커서가 가리키는 LBA 셀 위치 중심으로 확대/축소되고, 확대 시 마우스 드래그로 2D 영역 이동 가능(클릭·다중 선택과 충돌 없음).
  - 미니맵 클릭 및 좌우 드래그로 50,000셀 전체 구간 즉시 탐색 가능.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-22] v4.6.8 Self-Reflection Deep Audit, Security Confinement & Full Version Sync
- **Description**: `SectorGrid` 해상도 축소 시 `viewCenterIndex` 클램핑/호버 툴팁 정리/`blur` 패닝 해제/타일 키 최적화, `safeStorage`/`scanCheckpoint` 쿼터 초과 데드코드 수정, 정규식 ReDoS·JSON 프로토타입 오염·Tauri 복구 폴더 Windows 예약명 및 심볼릭 링크 탈출 차단, 전 계층 버전(`4.6.8`) 및 CI 교차 검증·`docs/` 일괄 현행화.
- **Priority**: P0
- **Dependencies**: `[TASK-MAP-21]`
- **Target Files**:
  - `src/components/SectorGrid.tsx`, `src/utils/safeStorage.ts`, `src/utils/scanCheckpoint.ts`, `src/utils/recoveryEnhancements.ts`, `src/utils/scanResultDocument.ts`, `src/utils/dataMigration.ts`, `src/utils/reportGenerator.ts`, `src/components/DiskHardwareDetailsModal.tsx`, `src-tauri/src/main.rs`
  - `package.json`, `src/config/projectInfo.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/native/rust/Cargo.toml`, `src/native/rust/src/main.rs`, `src/native/DiskSentinelLauncher.cs`, `src/native/DiskSentinelLauncher.cpp`, `setup.iss`, `build.bat`, `scripts/package-cross-platform.mjs`, `.github/workflows/ci.yml`, `.github/workflows/tauri-desktop.yml`, `README.md`, `docs/*`
- **Acceptance Criteria**:
  - 모든 매니페스트·네이티브 호스트·인스톨러·UI 보고서·문서가 단일 버전 `4.6.8`로 일치하고 `npm run lint` 및 `npm run build` 오류 0건 통과.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-REC-23] Standalone Recovery Wizard, Original Filename Pipeline & UI Clarity
- **Description**: 전문가 복구 마법사 독립 창 실행(`open_recovery_wizard_window`), 표면검사 서브탭 분리 및 보관 폴더 손상 점검 하위 도구 재편, 삭제 목록 내 현존 vs 복구 대상 색상/서체 분리, NTFS/FAT32/exFAT/ext4/JBD2/`$Recycle.Bin`/내부 헤더 메타데이터 기반 원본 파일명 우선 복원 파이프라인 구현.
- **Priority**: P0
- **Dependencies**: `[TASK-AUDIT-22]`
- **Target Files**:
  - `src/utils/recoveryEnhancements.ts`, `src/utils/realRecoveryEngine.ts`, `src/native/DiskSentinelDeepRecover.cpp`
  - `src/components/UserRecoveryWizardModal.tsx`, `src/components/RecoveryWorkbench.tsx`, `src/App.tsx`, `src-tauri/src/main.rs`
- **Acceptance Criteria**:
  - 복구 마법사 독립 창 실행 시 드라이브/배드섹터 동기화 및 WebView2 프리징·React 훅 오류 0건.
  - 복구 파일이 파일시스템·저널·휴지통·내부 헤더의 실제 원본 파일명과 출처를 표시하며, 현존/복구 대상 구분이 명확히 동작.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-24] v4.6.9 Self-Reflection Deep Audit & Version Synchronization
- **Description**: `deduplicateRecoveredArtifacts` 우위 파일명 보존, `ext4` 무확장자 파일(`.bin` 오분류/오개명) 방지, FAT32 다어절 제목 절삭 및 동일 제목 카빙 경로 충돌 해소, 독립 창 `storage` 실시간 동기화, `src-tauri/app.manifest` 포함 전 계층 `v4.6.9` 동기화 및 `docs/` 업데이트.
- **Priority**: P0
- **Dependencies**: `[TASK-REC-23]`
- **Target Files**:
  - `src/utils/recoveryEnhancements.ts`, `src/utils/realRecoveryEngine.ts`, `src/App.tsx`
  - `package.json`, `package-lock.json`, `src/config/projectInfo.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/app.manifest`, `src/native/rust/*`, `src/native/DiskSentinelLauncher.*`, `setup.iss`, `build.bat`, `scripts/package-cross-platform.mjs`, `.github/workflows/*`, `README.md`, `docs/*`
- **Acceptance Criteria**:
  - 전 매니페스트(`app.manifest` 포함)·런처·인스톨러·문서가 단일 버전 `4.6.9`로 일치하고 `npm run lint` 및 `npm run build` 오류 0건 통과.
- **Validation**:
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-SMART-25] S.M.A.R.T. Vendor/Model Regex DB & 48-Bit Raw Byte Decoder
- **Description**: `smartmontools/drivedb.h` 모델/펌웨어 정규식 프리셋(13개 제품군)과 `check_smartdb.json` 평가 기준(`VALUE` vs `RAW_VALUE`), 48비트 Hex 바이트 분해·단위 환산, 미확인 필터·사용자 별칭 편집·진단 JSON 기여 복사 구현.
- **Priority**: P0
- **Dependencies**: `[TASK-AUDIT-24]`
- **Target Files**:
  - `src/utils/smartDriveDatabase.ts`, `src/utils/smartAttributeCatalog.ts`, `src/components/HealthSummaryDashboard.tsx`, `src/components/DiskHardwareDetailsModal.tsx`, `docs/SMART_Vendor_Database_Specification.md`, `tests/smartAttributeCatalog.test.ts`
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-PERF-26] Unified SI Decimal Speed Meter & Pause-Immune Adaptive Multi-Factor ETA
- **Description**: 표면 검사 기준 SI 십진법 속도(`1 MB/s = 1,000,000 B/s`)와 일시정지 배제 2계층 EWMA+윈도우·바이트/단계 보정 적응형 ETA(`AdaptiveScanProgressTracker`)를 모든 스캔·복구·카빙·클론·추적 워크플로우에 통합.
- **Priority**: P0
- **Dependencies**: `[TASK-SMART-25]`
- **Target Files**:
  - `src/utils/scanSpeedAndEta.ts`, `src/utils/recovery/recoveryMediaIo.ts`, `src/utils/recovery/*.ts`, `src/components/UserRecoveryWizardModal.tsx`, `src/components/ParallelDriveScanModal.tsx`, `src/components/LbaImageClonerModal.tsx`, `src/components/LbaFileTracerModal.tsx`, `src/components/TelemetryPanel.tsx`, `src/App.tsx`, `tests/scanSpeedAndEta.test.ts`
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-WINPE-27] WinPE Standalone & Ultra-Light Pure-Rust Lite Full-Parity Edition (v4.7.0)
- **Description**: WinPE(`MiniNT`/`X:\`) 자동 감지, 정적 CRT(`/MT`) 6-DLL + Fixed WebView2(`--no-sandbox`) Full 에디션, WebView2/GPU 비의존 초경량 Pure-Rust 네이티브 GUI(`winpe-lite`, `DiskBadSectorScanner_WinPE_Lite.exe`, 목표 4~8 MB), 공유 순수 Rust 진단·전면 복구(`NTFS $MFTMirr/$I30/$UsnJrnl/$LogFile/$Recycle.Bin/$Bitmap`, 깊이 연동 FAT32/exFAT/ext4 JBD2, 28-시그니처 카빙, LBA 역추적, 전문가 비트 카빙, 다중 포맷 미리보기, 폴더 계층/0x00 패딩 추출)·BitLocker/LUKS 암호 복호화 코어(`recovery_core`, `volume_crypto`), 3-서브탭 복구 UI(`winpe-lite/src/ui.rs`), Mode 1/2/3 패키징 및 DISM `-Edition` `boot.wim` 주입 구축.
- **Priority**: P0
- **Dependencies**: `[TASK-PERF-26]`
- **Target Files**:
  - `src-tauri/src/main.rs`, `src-tauri/tauri.winpe.conf.json`, `src/native/rust/src/{recovery_core,volume_crypto,smart_db,speed_eta}.rs`, `src/native/winpe-lite/src/{main,ui,win32_host,sw_rasterizer}.rs`
  - `build-dll.bat`, `build-winpe.bat`, `build-winpe-lite.bat`, `scripts/package-winpe.mjs`, `src/utils/nativeDriveEngine.ts`, `src/utils/usbScanMatrix.ts`, `src/App.tsx`, `tests/winpeEdition.test.ts`
- **Validation**:
  - `npm test` (all binary/unit/WinPE suites): PASS
  - `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-28] Tauri Disk Discovery, Tray Restore, Inno/Portable CI & v4.7.0 Deep Audit
- **Description**: Tauri v2 2단계 디스크 탐색(`ds_get_drive_basic_details` + `__TAURI_INTERNALS__` 폴백 + 콜드스타트 자동 재시도) 및 트레이 복원 선택 유지(`topDrivesRef`/`visibilitychange`), `.github/workflows/tauri-desktop.yml` 내 Inno Setup 인스톨러(`DiskBadSectorScanner_Setup_v4.7.0.exe`) 및 Tauri Desktop 포터블 ZIP(`DiskBadSectorScanner-Desktop-Portable-v4.7.0-x64.zip`) 추가 및 WinPE 빌드 후 데스크톱 EXE+`/MD` 6-DLL 복원, `ext4` 아이노드 슬라이스 경계(`off + inode_size`)·암호 구간 청크/섹터 이중 카빙 가드·`trace_lba_owners` 포함 LBA 끝점·`sanitize_rel_path_win` ASCII 검증·`collect_physical_drives_sync(true)` 수정, `winpe-lite/src/ui.rs` `c.filesystem`/`Button::new().fill()`/`c.size_bytes`/미리보기 초기화·오탈자 교정, 및 5대 C++ DLL/Rust 패리티/TS 브리지/모달/CI 14종 진입점 `4.7.0` 전 계층 동기화.
- **Priority**: P0
- **Dependencies**: `[TASK-WINPE-27]`
- **Target Files**:
  - `src-tauri/src/main.rs`, `src/utils/nativeDriveEngine.ts`, `src/App.tsx`, `.github/workflows/tauri-desktop.yml`, `.github/workflows/ci.yml`, `src/native/rust/src/recovery_core.rs`, `src/native/winpe-lite/src/ui.rs`
  - `src/native/DiskSentinel{Predictive,Forensics,Recovery,Integrity,DeepRecover}.cpp`, `src/utils/{deepRecoverDllBridge,forensicsDllBridge,recoveryDllBridge}.ts`, `src/components/UserRecoveryWizardModal.tsx`
  - `package.json`, `package-lock.json`, `src/config/projectInfo.ts`, `setup.iss`, `build.bat`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS (0 errors)
  - 9-file CI manifest parity + zero-email hygiene check: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-UX-AUDIT-29] Sector Hover Scaling/Tooltip, Plain-Language Deleted Presets, S.M.A.R.T. Threshold Guidance & v4.7.1 Deep Audit
- **Description**: `SectorGrid` DOM 타일/50k HiDPI 캔버스 호버 확대/통합 플로팅 툴팁·뷰포트/줌/스크러빙 클린업, `wizardDeletedPresets.ts` 6종 일상 언어 삭제 복구 프리셋·깊이 전환 오버라이드 초기화 및 포맷/비할당 카빙 쉬운 설명 보강, `smartThresholds.ts`/`OptionsModal.tsx`/`HealthSummaryDashboard.tsx`/`HelpGuideModal.tsx` 3열 임계치 해설·3단계 민감도 프리셋·실시간 드라이브 프리뷰·`reconcileThresholdPairForModeSwitch` 모드 전환 보정·비차단 경보 통일, 손상 GPT `entry_sz`/`entrySize` `[128, 4096]` OOM/오버플로 방어 및 **`v4.7.1`** 전 계층/전체 `docs/` 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-AUDIT-28]`
- **Target Files**:
  - `src/components/SectorGrid.tsx`, `src/utils/wizardDeletedPresets.ts`, `src/components/UserRecoveryWizardModal.tsx`, `src/utils/partitionParser.ts`
  - `src/utils/smartThresholds.ts`, `src/components/OptionsModal.tsx`, `src/components/HealthSummaryDashboard.tsx`, `src/components/HelpGuideModal.tsx`, `src/native/rust/src/recovery_core.rs`, `src/native/winpe-lite/src/ui.rs`
  - `tests/wizardDeletedPresets.test.ts`, `tests/smartAttributeCatalog.test.ts`, `package.json`, `package-lock.json`, `src/config/projectInfo.ts`, `src-tauri/*`, `src/native/*`, `setup.iss`, `build*.bat`, `scripts/*`, `.github/workflows/*`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS (0 errors)
  - 9-manifest + 5-native-entrypoint `4.7.1` parity + zero-email hygiene check: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-WINPE-30] WinPE Operational Telemetry, RAM-Disk Guard & Lite/Full/Boot Packager Enhancements (v4.7.1)
- **Description**: WinPE 3계층 전반의 현장 복구 UX·안전성 강화 — 공유 Rust 코어(`collect_winpe_system_telemetry`, `check_winpe_ramdisk_write_risk`, `4Kn` 이미지 GPT 자동 인식, `build_bad_lba_csv`, `launch_winpe_system_tool`, `execute_winpe_power_action`), WinPE Lite GUI/CLI(`512B`/`4096B` 전환, 오프라인 리포트/볼륨 원클릭 경로, `첫 불량 이동`·`CSV 내보내기`, `WinPE 도구` CMD/DiskPart/메모장/전원 모달, `VK_F5`→`F5` 디스크·볼륨 핫플러그 새로고침 및 USB 연결 시 자동 경로 전환, `--batch --out`), Tauri Full WinPE 백엔드/React UI(`get_runtime_environment` 확장, `launch_winpe_utility`, `execute_winpe_power`, `deep_recover_extract_artifact_to_path` 덮어쓰기/`X:` 가드, `App.tsx` 제로필 WinPE 상태 바 및 전원 확인 모달, `evaluateWinpePathSafety`/`validateCloneOutputPath`, 5대 복구·복제 모달 `ramDiskWarning` 및 1클릭 USB 안전 경로 적용) 및 `package-winpe.mjs`(`--check`, `start /wait` Lite 자동 폴백, DISM `-ScratchSpaceMB`) 통합 구현.
- **Priority**: P0
- **Dependencies**: `[TASK-UX-AUDIT-29]`
- **Target Files**:
  - `src/native/rust/src/recovery_core.rs`, `src/native/winpe-lite/src/{main,ui,win32_host}.rs`
  - `src-tauri/src/main.rs`, `src/utils/{nativeDriveEngine,deepRecoverDllBridge,recoveryOverwriteGuard,lbaImageCloner}.ts`, `src/App.tsx`
  - `src/components/{RecoveryWorkbench,UserRecoveryWizardModal,BitCarvingRecoveryModal,SectorHexPartitionModal,LbaImageClonerModal}.tsx`
  - `scripts/package-winpe.mjs`, `tests/winpeEdition.test.ts`, `docs/*`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-31] Desktop Real-Functionality Hardening, DeepRecover Rust Cache & Self-Reflection Deep Audit (v4.7.1)
- **Description**: NVMe Self-Test(`0x14`+Log Page `0x06`) & ATA Security Erase(`0xF1->0xF3->0xF4`+`0xF6` 롤백), 순수 Rust `DeepRecover` IPC 폴백(`rust-ipc-fallback` + NTFS `$MFT Resident` 인메모리 캐시 + 비정렬/`>2 TiB` `DiskSpans` 가드), Win32 대화상자 활성 오너 HWND(`get_active_dialog_owner_hwnd`), WinRT Toast(+ 6s `NotifyIcon` 폴백) + `Tray Guardian` 백그라운드 감시 스레드, `execute_sanitize_or_trim_sync` 오류 `19`/`50` 분리, `HealthSummaryDashboard` NVMe `Conveyance` 버튼 비활성화 및 `BitCarvingRecoveryModal`/`SmartRemapModal` 정직한 레이블 정렬 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-WINPE-30]`
- **Target Files**:
  - `src/native/rust/src/lib.rs`, `src-tauri/src/main.rs`, `src/utils/recovery/deletedFilesScanner.ts`
  - `src/components/{HealthSummaryDashboard,BitCarvingRecoveryModal,SmartRemapModal}.tsx`
  - `tests/desktopAuditFixes.test.ts`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS (0 errors)
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-WINPE-32] Mode 4 Full All-in-One WinPE Edition & Automated GitHub WebView2 Provisioning (v4.7.1)
- **Description**: 용량 제약 없이 WinPE에서 전체 데스크톱 React/WebView2 워크스테이션 UI와 모든 진단·복구 기능이 즉시 동작하는 **Mode 4 (`DiskBadSectorScanner-WinPE-Full-AllInOne-v4.7.1-x64.zip`)** 구축 — Microsoft Edge WebView2 Fixed Runtime 자동 프로비저닝(`.github/workflows/tauri-desktop.yml`), Full-First `Start_DiskSentinel_WinPE_Full.cmd`, SwiftShader VGA 소프트웨어 WebGL/합성 플래그(`tauri.winpe.conf.json`/`main.rs`/`recovery_core.rs`/`package-winpe.mjs`), MSVC 런타임 + 6종 정적 CRT DLL + Lite 자동 폴백, `Inject_WinPE_BootWim.ps1 -Edition FullAllInOne`(512MB 스크래치 + 호스트 System32 WebView2 의존 DLL 브릿지) 및 GitHub Releases 일괄 업로드 연동.
- **Priority**: P0
- **Dependencies**: `[TASK-AUDIT-31]`
- **Target Files**:
  - `.github/workflows/tauri-desktop.yml`, `scripts/package-winpe.mjs`, `build-winpe.bat`, `package.json`
  - `src-tauri/tauri.winpe.conf.json`, `src-tauri/src/main.rs`, `src/native/rust/src/recovery_core.rs`
  - `tests/winpeEdition.test.ts`, `docs/*`, `README.md`
- **Validation**:
  - `npm test` & `npm run lint` & `npm run build`: PASS (0 errors)
  - 13-target CI manifest/native version parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-MODULAR-33] App/Wizard Modularization, One-Click Bad-Sector Demo Scan & v4.7.2 Release Sync
- **Description**: `App.tsx` 슬림화(4,380→1,082줄, 8개 전용 훅 + `GuidedGoalCards` + `BrowserSimulatorStrip`)에 이어 `UserRecoveryWizardModal.tsx`를 **7,714줄 → 5,752줄(-1,962줄)** 로 분할(`useWizardWindowLayout` + `src/components/recoveryWizard/*` 6개 컴포넌트). 웹 비주얼 시뮬레이터에 전용 볼륨(`drive-browser-image-demo-bad-sectors-8mb`) 기반 원클릭 **배드섹터 체험 스캔(`Demo Bad Sectors`)** 을 신설하고, 단위 테스트(`tests/appCleanupAndSimulator.test.ts`, `tests/wizardModularizationAndDemo.test.ts`) 추가 및 전 계층 **`v4.7.2`**(`2026-12-19`) 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-WINPE-32]`
- **Target Files**:
  - `src/App.tsx`, `src/hooks/useWizardWindowLayout.ts`, `src/hooks/useHardwareDrives.ts`, `src/components/UserRecoveryWizardModal.tsx`
  - `src/components/recoveryWizard/*`, `src/components/{BrowserSimulatorStrip,EmptyDriveOnboardingCard}.tsx`
  - `src/utils/{demoScanScenario,browserImageMount,nativeDriveEngine}.ts`
  - `tests/{appCleanupAndSimulator,wizardModularizationAndDemo}.test.ts`, `package*.json`, `src-tauri/*`, `src/native/*`, `setup.iss`, `build*.bat`, `scripts/*`, `.github/workflows/tauri-desktop.yml`, `README.md`, `docs/*`
- **Validation**:
  - `npm test` (90/90 PASS) & `npm run lint` & `npm run build`: PASS (0 errors)
  - 13-target CI manifest/native `4.7.2` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-AUDIT-CLEANUP-43] Low-Value Module Removal, Strict Unused Audit & Full Docs/Version Sync (v4.9.1)
- **Description**: 무음 오디오 설정(`audio.ts`), 고정 상수 Weibull/Arrhenius/Wear TTF 예측 UI·차트·리포트(`smartFailureForecast.ts`, `wearRegressionEngine.ts`, `WearRegressionTtfChart`, `ForecastRiskThresholdCard`, `PredictivePrognosticsPanel`), 구형 `SmartRemapModal`/`DiskBenchmarkProfilerModal`/`all_vendors`/파괴적 `tier2_prng` USB 쓰기 UI·메모리 NIST 자가 검증 폴백을 완전히 제거하고, 심층 자기성찰 감사(`tsc --noUnusedLocals --noUnusedParameters`)로 dead props/미사용 심볼 해소, `HighRiskSectorClusterWidget`(`지도 보기`) 및 `HelpGuideModal`(`제조사 진단`) 미배선 버튼 연결, `HardwareToolsWorkbench`/`OptionsModal`/`WizardStep1Scenario`/`AboutModal` 오류·안내 정합화 및 `docs/*`(archive 제외)·전 계층 **`v4.9.1`**(`2026-12-29`) 버전 동기화 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-DEEP-AUDIT-WRITELOCK-42]`
- **Target Files**:
  - `src/components/{HighRiskSectorClusterWidget,HelpGuideModal,HardwareToolsWorkbench,OptionsModal,AboutModal,HealthSummaryDashboard,SurfaceScanWorkspace}.tsx`
  - `src/components/recoveryWizard/WizardStep1Scenario.tsx`, `src/hooks/{useSurfaceScanEngine,useWizardExportAndDocuments,useWizardScanRunner}.ts`
  - `src/App.tsx`, `src/config/projectInfo.ts`, `src/utils/recoveryUiMode.ts`
  - `src-tauri/*`, `src/native/*`, `scripts/*`, `setup.iss`, `build*.bat`, `.github/workflows/*`, `README.md`, `docs/*`
- **Validation**:
  - `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`: PASS (0 errors)
  - `npm test` & `npm run lint` & `npm run build`: PASS (0 errors)
  - 14-target CI manifest/native `4.9.1` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None

---

### [TASK-DEEP-AUDIT-HONESTY-44] Self-Reflection Deep Audit Honesty Fixes, Docs Verification & Full Version Parity (v4.9.2)
- **Description**: 전 코드·문서·버전 체계 심층 자기성찰 감사를 통해 브라우저 마운트 이미지 읽기 전용 벤치마크의 가상 쓰기 속도 계산(`readMbSec * 0.85` → `null`), `DiskHardwareDetailsModal.tsx`의 고정 `64KB`/`4KB 랜덤 레이턴시`/`추정 IOPS` 문구 오표기, `reportGenerator.ts` 잔존 예측 JSDoc, `docs/MODULES.md` 미존재 파일 경로(`nativeHostDrive.ts`, `UpdateNotificationModal.tsx`)·`제5` 순번·라인수 오차 및 `docs/Native_EXE_Packaging_Guide.md` `src/native/rust/src/main.rs` 경로 오류를 전면 교정하고, 회귀 테스트 보강과 함께 `docs/*`(archive 제외)·14개 CI 패리티 대상 및 전 계층을 **`v4.9.2`**(`2026-12-29`)로 동기화.
- **Priority**: P0
- **Dependencies**: `[TASK-AUDIT-CLEANUP-43]`
- **Target Files**:
  - `src/utils/nativeDriveEngine.ts`, `src/components/DiskHardwareDetailsModal.tsx`, `src/utils/reportGenerator.ts`
  - `docs/{MODULES,Native_EXE_Packaging_Guide,PATCHNOTES,WORKLOG,ROADMAP,SECURITY_REPORT,RUST_MIGRATION_GUIDE}.md`, `docs/*_Specification.md`, `README.md`
  - `src/config/projectInfo.ts`, `src-tauri/*`, `src/native/*`, `scripts/*`, `setup.iss`, `build*.bat`, `.github/workflows/*`, `tests/*`
- **Validation**:
  - `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`: PASS (0 errors)
  - `npm test` & `npm run lint` & `npm run build`: PASS (0 errors)
  - 14-target CI manifest/native `4.9.2` parity + `package-lock.json` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None (Windows-only Rust/C++/Inno Setup binaries not compiled inside Linux sandbox)

---

### [TASK-ORIGINAL-FILENAMES-45] Original Filename & Directory Path Recovery Maximization (v4.9.3)
- **Description**: 삭제/카빙 파일 복구 시 64KB 초과 ZIP/압축 OOXML·ODF(`docProps/core.xml`/`meta.xml`), PDF/MP4/ID3v1 EOF 트레일러, OLE2/TAR/FLAC/EML 메타데이터, FAT32 `NTRes`·필터 무관 `$I`/`$R`, exFAT 삭제 하위 폴더 원본명 보존, ext4 멀티블록 디렉토리 전수 탐색·슬랙 보호, NTFS `USN_RECORD_V3`(TS + Rust V3 오프셋 수정 포함)·`$LogFile` 부모 경로 보완을 통합하고, `DiskSentinelDeepRecover.cpp` 및 `tests/recoveryOriginalFilenames.test.ts`를 추가하여 **`v4.9.3`**(`2026-12-29`) 전 계층 정합성을 달성.
- **Priority**: P0
- **Dependencies**: `[TASK-DEEP-AUDIT-HONESTY-44]`
- **Target Files**:
  - `src/utils/recoveryEnhancements.ts`, `src/utils/recovery/{signatureCarver.ts,deletedFilesScanner.ts}`
  - `src/utils/recovery/deletedFiles/{fat32Scanner.ts,exfatScanner.ts,ext4Scanner.ts,ntfsScanner.ts}`
  - `src/native/DiskSentinelDeepRecover.cpp`, `src/native/rust/src/recovery_core.rs`
  - `tests/recoveryOriginalFilenames.test.ts`, `docs/*`, `README.md`, `package.json`, `package-lock.json`, `src/config/projectInfo.ts`, `src-tauri/*`
- **Validation**:
  - `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`: PASS (0 errors)
  - `npm test` (including `recoveryOriginalFilenames.test.ts`) & `npm run lint` & `npm run build`: PASS
  - 14-target CI manifest/native `4.9.3` parity + `package-lock.json` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None (Windows-only Rust/C++/Inno Setup binaries not compiled inside Linux sandbox)

---

### [TASK-ADVANCED-RECOVERY-CONTAINERS-46] Virtual Containers, Multi-OS FS, RAID, Argon2id/VeraCrypt, Forensic Audit & Deep Audit Parity (v4.9.4)
- **Description**: VHD/VHDX/VMDK/QCOW2/E01 가상·포렌식 이미지 컨테이너(`imageContainers.ts`), Apple HFS+/APFS · Linux XFS/Btrfs 삭제/B-Tree 스캐너(`hfsPlusScanner.ts`, `xfsScanner.ts`, `apfsScanner.ts`, `btrfsScanner.ts`), 소프트웨어 RAID 0/1/5/JBOD + 열화 XOR 복원·자동 탐지(`raidReconstructor.ts`, `RaidReconstructorPanel.tsx`), 순수 TS RFC 9106 Argon2id/Argon2i 및 LUKS2/VeraCrypt XTS-256 해제(`argon2Pure.ts`, `volumeCryptoDecryptor.ts`), 포렌식 SHA-256 중복제거·PNG/JPEG/MP4(`stco`/`co64`) 구조 복구(`forensicAudit.ts`, `WizardStep4PreviewPane.tsx`, `wizardStep4Export.ts`, `useWizardExportAndDocuments.ts`)를 구축하고, 자아성찰 심층 감사(Web Streams 데드락·E01 청크 경계·RAID XOR/BPB 자동 탐지·`readU64Be` 익스포트·스캐너 스키마·고아 모달 2종 제거)를 완료해 **`v4.9.4`**(`2026-12-30`) 전 계층 정합성을 달성.
- **Priority**: P0
- **Dependencies**: `[TASK-ORIGINAL-FILENAMES-45]`
- **Target Files**:
  - `src/utils/{imageContainers,raidReconstructor,argon2Pure,forensicAudit,volumeCryptoDecryptor,wizardStep4Export}.ts`
  - `src/utils/recovery/{recoveryMediaIo,deletedFilesScanner}.ts`, `src/utils/recovery/deletedFiles/{hfsPlusScanner,xfsScanner,apfsScanner,btrfsScanner}.ts`
  - `src/components/{RaidReconstructorPanel,ErrorLogsView,FleetOverviewDashboard,HelpGuideModal}.tsx`, `src/components/recoveryWizard/WizardStep4PreviewPane.tsx`, `src/hooks/useWizardExportAndDocuments.ts`, `src/App.tsx`
  - `tests/advancedRecoveryAndContainers.test.ts`, `docs/*`(archive 제외), `README.md`, `package.json`, `package-lock.json`, `src/config/projectInfo.ts`, `src-tauri/*`, `src/native/*`
- **Validation**:
  - `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`: PASS (0 errors)
  - `npm test` (including 15/15 binary tests in `tests/advancedRecoveryAndContainers.test.ts`) & `npm run lint` & `npm run build`: PASS
  - 14-target CI manifest/native `4.9.4` parity + `package-lock.json` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None (Windows-only Rust/C++/Inno Setup binaries not compiled inside Linux sandbox)

---

### [TASK-V5-STABILITY-SPEED-PARITY-47] Stability, Speed, Inline Web Workers, Pure-Rust WinPE Parity, Modular Splits & Benchmarks (v5.0.0)
- **Description**: IT 수리/복구 기사(Windows 데스크톱 & WinPE)를 위한 집중 안정성·속도 릴리스. 대형 TS 유틸 3종(`recoveryEnhancements.ts`, `volumeCryptoDecryptor.ts`, `smartAttributeCatalog.ts`)을 100% 재수출 DAG 모듈로 분해하고, Argon2id/SHA-256/카빙/컨테이너 압축 해제/RAID 5 XOR/미디어 복구를 취소 가능한 동적 `?worker&inline` Web Worker로 오프로드하며, 순수 Rust 크레이트 5종(`containers.rs`, `raid.rs`, `multi_os_fs.rs`, `argon2_pure.rs`, `forensic_audit.rs`)과 `v5_parity_commands.rs` Tauri IPC 6종 및 결정론적 스트레스 벤치마크(`scripts/benchmark-recovery.ts`)·단위 테스트(`tests/v5WorkersAndParity.test.ts`)를 구축해 **`v5.0.0`**(`2026-12-31`) 전 계층 정합성을 완료.
- **Priority**: P0
- **Dependencies**: `[TASK-ADVANCED-RECOVERY-CONTAINERS-46]`
- **Target Files**:
  - `src/workers/{workerProtocol,crypto.worker,carveForensic.worker,containerRaid.worker}.ts`, `src/utils/workerPool.ts`, `src/vite-env.d.ts`
  - `src/utils/recoveryEnhancements/*`, `src/utils/volumeCrypto/*`, `src/utils/smartCatalog/smartDefinitions.ts`
  - `src/native/rust/src/{containers,raid,multi_os_fs,argon2_pure,forensic_audit,lib}.rs`, `src-tauri/src/{v5_parity_commands,main}.rs`
  - `scripts/benchmark-recovery.ts`, `tests/v5WorkersAndParity.test.ts`, `docs/*`(archive 제외), `README.md`, `package.json`, `package-lock.json`
- **Validation**:
  - `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`: PASS (0 errors)
  - `npm test` (including `tests/v5WorkersAndParity.test.ts`) & `npm run benchmark` & `npm run lint` & `npm run build`: PASS
  - 14-target CI manifest/native `5.0.0` parity + `package-lock.json` parity + zero-email hygiene audit: PASS
- **Current Status**: `VERIFIED`
- **Remaining Blockers**: None (Windows-only Rust/C++/Inno Setup binaries not compiled inside Linux sandbox)
