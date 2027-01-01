# Disk Bad Sector Scanner 모듈 및 순수 창작 DLL 시스템 명세서 (MODULES.md)

- **프로젝트명**: Disk Bad Sector Scanner (디스크 배드섹터 정밀 검사기)
- **개발자**: AhBiYout (GitHub: [AhBiYout-all](https://github.com/AhBiYout-all))
- **소속**: [CISNet](https://www.cisnet.co.kr)
- **공식 기술 블로그**: [ahbiyoutvibe.blogspot.com](https://ahbiyoutvibe.blogspot.com/)
- **라이선스**: Apache-2.0
- **버전**: v5.0.0 (인라인 Web Worker · 순수 Rust/WinPE 패리티 · 대형 TS 분해 · 스트레스 벤치마크 & 전 계층 버전 정합성 완료)

---

## 1. 개요 (Overview)

Disk Bad Sector Scanner는 고성능 하드웨어 표면 정밀 진단 시스템으로, 웹 프론트엔드 UI 계층과 저수준 하드웨어 다이렉트 I/O를 제어하는 **순수 독자 창작 C++ 네이티브 엔진(`DiskSentinelNativeCore.dll`)**, OS 핸들 의존 없이 고속 통계·엔트로피·파티션 무결성을 연산하는 **순수 창작 포렌식 엔진(`DiskSentinelForensics.dll`)**, 읽기 지연 RMSSD 변동성과 S.M.A.R.T. OLS 추세 회귀를 연산하는(고정 상수 기반 Weibull/Arrhenius 익스포트는 C ABI 하위 호환 보존, 프론트엔드 UI/리포트는 `v4.9.1`에서 제거) **순수 창작 예지 진단 엔진(`DiskSentinelPredictive.dll`)**, 16-시그니처 파일 카빙·NTFS `$MFT` USA/Runlist 디코더·NIST SP 800-88 `Xoshiro256**` 소거 검증·ddrescue 도메인 구간 플래너를 제공하는 **순수 창작 데이터 복구 엔진(`DiskSentinelRecovery.dll`)**, 대용량 Raw/파티션 심층 스캔과 다중 FS(NTFS/FAT32/exFAT/ext4) 파일 추출·보고서를 수행하는 **순수 창작 심층 복구 엔진(`DiskSentinelDeepRecover.dll`)**, 그리고 스트리밍 FIPS 180-4 SHA-256·Slicing-by-8 CRC32·$O((E+B)\log B)$ 익스텐트 Bit-Rot/배드섹터 생존성 평가·시점 간 S.M.A.R.T. 열화 속도(Diff)·플릿 Watchdog SLA 매트릭스를 연산하는 **순수 창작 무결성·Watchdog 엔진(`DiskSentinelIntegrity.dll`)**의 **6-DLL(Hexa-DLL) 순수 창작 아키텍처**로 구성되어 있습니다.

본 문서는 프로젝트 내 모든 핵심 모듈의 역할, 아키텍처, 기존 네이티브 코드 감사 결과(버그 및 개선 사항), 그리고 **순수 창작 DLL들의 동작 원리와 세부 인터페이스**를 상세히 기록합니다.

### 1.1 프론트엔드 모듈화 및 시뮬레이터 구성 (v4.7.2 ~ v4.8.0)
- **메인 셸 오케스트레이션 훅 분리 (`src/App.tsx`, 4,380줄 → 619줄)**: `src/hooks/useDiskScannerController.ts` 중앙 컨트롤러 훅(`resolveActiveSessionScanMeta`, `resolveBadBlocksForScanRecord`, `buildCurrentSessionRecord`)을 중심으로 `useHardwareDrives`, `useWinpeSession`, `useSurfaceScanEngine`, `useWatchdogAndHistory`, `useAppPreferences`, `useRecoveryWizardController`, `useCommandPaletteAndShortcuts`, `useHardwareSafetyEffects`를 통합 조합.
- **표면 LBA 지도 · 훅 · 수복 · 트레이서 · 건강도/보고서 분할 (v4.7.5 ~ v4.9.4)**:
  - `src/components/SectorGrid.tsx` (1,977줄 → 1,512줄, v4.8.0): `src/hooks/useSectorGridCanvas.ts`(HiDPI 렌더링·레이아웃·좌표 히트테스트), `src/hooks/useSectorGridInteractions.ts`(커서 LBA 휠 확대·2D 드래그 팬·미니맵 스크럽), `src/utils/sectorGridViewport.ts`(연속 로그 줌/팬 수학 및 `findBlockContainingLba`/`buildRepairRangeForLba`), `src/components/SectorGridViewportBar.tsx`(줌/팬 슬라이더 및 서브블록 정밀 스트립).
  - `src/utils/nativeDriveEngine.ts` (5,286줄 → 1,218줄, -77.0%, 100% 재수출): `src/utils/nativeEngine/{usbVendors,scanBucketsAndMath,identifyAndFeatures,winpeRuntime,tauriIoBridges,sectorProbeAndRepair,precisionScanEngine}.ts`.
  - `src/utils/recovery/deletedFilesScanner.ts` (3,536줄 → 989줄, 재수출): `src/utils/recovery/deletedFiles/{scannerHelpers,scannerTypes,ntfsScanner,fat32Scanner,exfatScanner,ext4Scanner,hfsPlusScanner,xfsScanner,apfsScanner,btrfsScanner}.ts` (v4.9.4 Apple HFS+/APFS · Linux XFS/Btrfs 확장).
  - `src/components/LbaFileTracerModal.tsx` (2,387줄 → 1,840줄, v4.7.9): `src/components/lbaTracer/{tracerTreeHelpers.ts,LbaFileHeatmapPanel.tsx,LbaTraceBulkRepairBanner.tsx,LbaTraceExtentTable.tsx}`.
  - `src/components/BadSectorRepairPanel.tsx` & `src/components/recoveryWizard/WizardSafetyGuidePanel.tsx`: 판독 불가 LBA 범위 제로필/재판독 검증 수복 도구 및 복구 마법사 단계별 안전 리매핑/파티션 복구 가이드.
  - `src/components/HealthSummaryDashboard.tsx` & `src/components/health/*`: `HealthOverviewCards.tsx`, `SmartAttributesTablePanel.tsx`, `FirmwareDiagnosticLogStream.tsx`(벤더별 오류 로그 스트림 + Grid/Hex/Trace/Repair 크로스링크), `src/utils/firmwareDiagnosticLogEngine.ts`. (고정 상수 기반 예측 UI/유틸 5종은 v4.9.1에서 제거, 고아 모달 `ParallelDriveScanModal.tsx`·`VendorDiagnosticsModal.tsx`는 v4.9.4에서 제거)
  - `src/utils/reportDiagnosticsSummary.ts` & `src/utils/reportGenerator.ts` (v4.8.0 ~ v4.9.2): `buildReportDiagnosticsSummary` 펌웨어/표면 오류 요약 집계를 `ReportModal`, A4 PDF, 독립 HTML(`escapeHtml` XSS 방어), UTF-8 BOM CSV에 실시간 연동.
  - `src/components/shared/{ModalNoticeBanner,ModalEmptyState}.tsx`: 5종 톤(`info`/`warning`/`danger`/`demo`/`success`) 공용 안내 배너 및 빈 상태 컴포넌트(`LbaFileTracerModal`, `LbaImageClonerModal`, `PartitionRecoveryWorkbench`, `DiskHardwareDetailsModal`, `ReportModal`, `SectorHexPartitionModal` 적용).
  - `src/utils/usbWriteLockManager.ts` & `src/components/UsbWriteLockPanel.tsx` (`ExternalDeviceModal` 통합, v4.8.1): 샌드박스·디스크 읽기 전용·레지스트리 `WriteProtect`·볼륨 dirty 비트·하드웨어 EOL/물리 스위치 5계층 쓰기 금지 원인 분류, OS/부팅 드라이브 차단 가드 및 복구 명령어(`diskpart`/`reg`/`chkdsk`) 가이드 제공.
  - `src/utils/imageContainers.ts` (737줄, v4.9.4): Fixed/Dynamic VHD, VHDX(Region/Metadata/BAT), VMware VMDK Sparse(Deflate 포함), QEMU QCOW2(L1/L2 + Web Streams 비동기 병렬 드레인), EnCase EWF E01(정밀 청크 경계) 가상 디스크 마운트·섹터 읽기 엔진.
  - `src/utils/raidReconstructor.ts` (441줄) & `src/components/RaidReconstructorPanel.tsx` (456줄, v4.9.4): 소프트웨어 RAID 0/1/5(LS/LA/RS/RA) + 열화 XOR 패리티 재조립 / JBOD 가상 볼륨 마운트(`{ kind: 'tauri_drive', drive }`) 및 Row 0 XOR/BPB/Chunk 1 기반 자동 디스크 순서·스트라이프 탐지기.
  - `src/utils/argon2Pure.ts` (669줄) & `src/utils/volumeCryptoDecryptor.ts` (44줄 barrel → `volumeCrypto/{cryptoPrimitives,bitlockerEngine,luksEngine,veracryptAndScanner}.ts`, v5.0.0): RFC 9106 §5.1–§5.3 비트 일치 Blake2b/Argon2id/Argon2i KDF(워커 오프로딩) + BitLocker/LUKS v1·v2/VeraCrypt(512B AES·Serpent·Twofish XTS-256) 휘발성 복호화 오버레이.
  - `src/utils/forensicAudit.ts` (663줄, v4.9.4): SHA-256 해시 중복 제거·Chain-of-Custody CSV(수식 주입 차단)/JSON 매니페스트, PNG 청크 CRC32 검증, JPEG DHT/EOI 복구, 단편화 MP4/MOV(`moov` `stco` + 64비트 `co64` `mdatDelta` 보정) Fast-Start 복구.
  - `src/workers/{workerProtocol,crypto.worker,carveForensic.worker,containerRaid.worker}.ts` & `src/utils/workerPool.ts` (v5.0.0): 동적 `?worker&inline` 단일 파일 번들 워커 풀(Argon2id, SHA-256 배치, 카빙, 컨테이너 검증/복구, Deflate 압축 해제, RAID 5 XOR) 및 `AbortSignal`/60ms 강제 종료, Node headless 자동 폴백.
  - `src/utils/recoveryEnhancements.ts` (52줄 barrel → `recoveryEnhancements/{pauseAndRecycle,gradingAndDedup,previewAndDamage,originalNames}.ts`) & `src/utils/smartAttributeCatalog.ts` (`smartCatalog/smartDefinitions.ts` 분리, v5.0.0).
  - `src/native/rust/src/{containers,raid,multi_os_fs,argon2_pure,forensic_audit}.rs` & `src-tauri/src/v5_parity_commands.rs` (v5.0.0): 순수 Rust 가상 컨테이너/RAID/멀티 OS FS/RFC 9106 Argon2/포렌식 수복 모듈 및 6종 비동기 Tauri IPC 핸들러.
  - `scripts/benchmark-recovery.ts` (`npm run benchmark`, v5.0.0): 결정론적 디스크 이미지 스트레스/처리량(MB/s)·p95 지연·Peak RSS 벤치마크 스위트.
- **복구 마법사 서브모듈 (`src/components/UserRecoveryWizardModal.tsx`, 7,714줄 → 2,187줄)**:
  - `src/hooks/useWizardWindowLayout.ts`: 모달 창 리사이즈/최대화/로컬 크기 영속화 및 워크벤치 패널 높이 계산.
  - `src/hooks/useWizardScanRunner.ts`: 스캔 실행, 깊이 상향, LBA 범위 파티션 탐색, 파티션 내부 파일 탐색·복귀, 일시정지/중단·로그 버퍼링 및 순수 범위/선택/요약 헬퍼.
  - `src/hooks/useWizardExportAndDocuments.ts` (1,113줄): 스트리밍 폴더/ZIP/CSV/JSON(파일별 SHA-256 포함) 내보내기, WinPE `X:` 램디스크·동일 드라이브 덮어쓰기 가드 및 `.dsscan.json` 저장/불러오기.
  - `src/components/recoveryWizard/WizardStepIndicator.tsx`: 리사이즈 핸들, 클릭형 4단계 진행 바, 보존 결과 배너.
  - `src/components/recoveryWizard/WizardStep1Scenario.tsx`: `.dsscan.json` 불러오기, 간편/전문가 전환, 일상 시나리오 및 전문가 워크벤치 런처.
  - `src/components/recoveryWizard/WizardStep2Target.tsx`: 물리/마운트 드라이브 선택, 로컬 `.img/.dd/.bin` 드래그앤드롭, 8MB 샘플 로드, BitLocker/LUKS 잠금 해제 안내.
  - `src/components/recoveryWizard/WizardStep3Config.tsx`: 삭제 복구 6종 프리셋, 용량·속도 깊이 권장기, 세부 수치 조정 서랍, LBA 범위 지정, 파티션 복구 옵션.
  - `src/components/recoveryWizard/WizardStep4ProgressBanner.tsx`: Step 4 초기 전체 진행 HUD 및 고정 2단 실시간/완료 상태 배너.
  - `src/components/recoveryWizard/WizardStep4ScenarioBanners.tsx`: `WizardStep4ScenarioBanners`(상태/깊이 상향/내보내기 진행/파티션 복구 워크벤치·`ddrescue`·카빙·MFT·소거 결과/BitLocker·LUKS 안내) 및 `WizardStep4ExecutionLog`.
  - `src/components/recoveryWizard/WizardStep4Toolbar.tsx`: 등급 트리아지 프리셋, 직접 복구/ZIP/CSV 내보내기, 정규식/Glob 검색, 다중 패싯 필터, 원클릭 필터 초기화 및 현존/삭제/카빙 범례.
  - `src/components/recoveryWizard/WizardStep4FolderTree.tsx`: 접기형 복원 디렉토리 트리 사이드바.
  - `src/components/recoveryWizard/WizardStep4ArtifactTable.tsx`: 정렬 가능 아티팩트 테이블, 체크박스 선택, 상태 배지, 빈 필터 초기화 버튼, 행 액션 및 200건 페이지네이션.
  - `src/components/recoveryWizard/WizardStep4PreviewPane.tsx` (526줄): 이미지(EXIF)/미디어/ZIP/PDF/텍스트(`EUC-KR`/`UTF-8`)/`0x00` 강조 Hex 미리보기, **실시간 SHA-256·컨테이너 구조 검증·손상 JPEG/MP4 원클릭 `구조 복구 저장`** 및 4축 복구 가능성 점수 푸터.
  - `src/components/recoveryWizard/WizardFooterNav.tsx`: 이전/다음/실행/일시정지/중단/초기화/완료 푸터 액션 바.
  - `src/utils/wizardStep4Export.ts` (393줄): 순수 요약 집계(`computeGradeSummaryCounts`), 확장자 통계, 필터/정렬 엔진, 매니페스트 JSON(`sha256Hex` 포함), UTF-8 BOM RFC-4180 CSV(`buildArtifactCsv`, `buildArtifactCsvFilename`) 및 파일명 생성기.
- **웹 비주얼 시뮬레이터 (`src/utils/demoScanScenario.ts`, `BrowserSimulatorStrip.tsx`, `EmptyDriveOnboardingCard.tsx`, `LbaFileTracerModal.tsx`, `ScanCompletionSummaryModal.tsx`, `ReportModal.tsx`)**: 전용 데모 볼륨(`drive-browser-image-demo-bad-sectors-8mb`)에 결정론적 `slow`/`critical`/`bad` 구간을 주입하고, `getPrimaryDemoBadLba()`·`describeDemoFaultForLba()`·`getDemoFaultSummary()`로 LBA 파일 역추적 및 진단 보고서 미리보기까지 일관 연동.

---

## 2. 순수 창작 DLL (`DiskSentinelNativeCore.dll`)

### 2.1 개발 목적 및 특징
- **OS 캐시 바이패스 Direct I/O**: Windows 파일 시스템 캐시(`FILE_FLAG_NO_BUFFERING`) 및 선행 읽기 버퍼를 우회하여 플래터/NAND 셀의 순수 하드웨어 응답 지연시간(Raw Latency)을 마이크로초(µs) 단위로 정밀 측정.
- **순수 독자 창작 알고리즘**: 타사 상용 도구를 모방하거나 후킹하지 않고 독자적으로 연구 개발한 3대 핵심 알고리즘 내장.
- **표준 C ABI 호환**: C++, C# (.NET P/Invoke), Python (`ctypes`), Rust (`extern "C"`), Node-API / Electron과 100% 호환.

### 2.2 기존 네이티브 DLL 코드의 오류 및 개선 내역 (Audit Findings & Resolutions)

| 결함 항목 | 기존 상태 및 위험성 | 개선 및 해결 내역 |
| :--- | :--- | :--- |
| **1. 스텁(Stub) 방치 함수** | `DS_GetSmartTelemetry`, `DS_AttemptSoftSectorRepair`가 `return 0` 더미 상태로 방치되어 실제 텔레메트리 획득 및 수복 불가능 | Windows `IOCTL_STORAGE_PREDICT_FAILURE` 실제 호출 및 원자적 Read-Write-Verify 수복 시퀀스 완벽 구현 |
| **2. 컴파일러 이식성 결함** | MSVC 전용인 `strcpy_s`, `_aligned_malloc` 직결 호출로 MinGW, GCC, Clang에서 빌드 에러 발생 | 크로스 플랫폼 `safe_strncpy` 및 매크로 기반 정렬 할당자(`DS_ALIGNED_ALLOC`) 도입 |
| **3. 64비트 LBA 오버플로** | `offset = lba * sectorSize` 계산 시 32비트 연산으로 처리되어 4TB 이상 대용량 드라이브에서 주소 래핑 발생 | `((LONGLONG)lba) * ((LONGLONG)sectorSize)`로 64비트 정수 연산 강제 적용 |
| **4. 적응형 알고리즘 부재** | 고속 검사를 위한 청크 점핑 로직이 없어 대용량 디스크 전수 검사 시 과도한 시간 소요 | `DS_AdaptiveScanChunk` (가변 버스트 + 결함 시 1섹터 이진 분해 탐색) 알고리즘 신규 구현 |
| **5. 무결성 검증 도구 부재** | 읽어온 섹터의 소프트 체크섬 손상 여부를 판단하는 저수준 연산기 부재 | `DS_CalculateParityChecksum` (256-엔트리 IEEE 802.3 CRC32 LUT + 64비트 다중 레인 XOR 패리티) 구현 및 v4.6.0 고속 언롤링 최적화 |
| **6. 종합 신뢰도 산출기 부재** | 개별 SMART 값만 존재하고 종합 수명 예측 지표 산출 불가 | `DS_EvaluateDriveReliability` (5대 핵심 결함 속성 가중치 기반 수명 및 신뢰도 산출) 및 NULL 포인터 방어 적용 |
| **7. 누락된 `DS_GetDriveDetails` 익스포트 & NVMe 경계 검사 (v4.6.0)** | 런처 P/Invoke에서 호출하는 `DS_GetDriveDetails` 미구현으로 진입점 오류 가능, NVMe 오프셋 포인터 사전 경계 검증 및 4Kn/쓰기 캐시 실측 누락 | `DS_GetDriveDetails` 정식 익스포트 구현, `StorageAccessAlignmentProperty`/`StorageDeviceWriteCacheProperty` 실측, NVMe 오프셋 사전 경계 검증 및 `DS_VerifyLbaBlock` 64MB 분할 처리 |
| **8. Memory-Mapped Zero-Copy & Direct DMA 대용량 I/O 최적화 (v4.6.1)** | 매 I/O마다 버퍼 재할당/제로초기화·중복 시크 시스템 콜 발생, 결함 시 선형 섹터 탐색($O(K)$), 이미지 스캔/복제 시 커널-유저 이중 복사 발생 | `VirtualAlloc` 64KB 페이지 정렬 DMA 재사용 버퍼 + `StorageAdapterProperty`(`MaximumTransferLength`) 동적 스케일링 + 순차 오프셋 추적으로 `SetFilePointerEx` 생략 + $O(\log K)$ 반복 이진 분할 + `CreateFileMappingW`/`MapViewOfFile`(`mmap`) 영속 매핑 및 Direct DMA 직접 기록 API(#20~#25) C++/Rust 동시 적용 |
| **9. v4.6.2 전수 안전성·메모리·Slicing-by-8 가속·포렌식 UTF-8·Rust 패리티 감사 수정 (v4.6.2)** | C++ 코어 및 Rust 미러(`src/native/rust/src/lib.rs`)의 미사용 `VirtualAlloc` 선할당 낭비, LBA/수복 `checked_mul` 경계, `physical_sector_size=4096` 고정 및 쓰기 캐시·길이 IOCTL 누락, 치명 Win32 오류 시 불필요한 이진 분할, 소프트 수복 `0xA5` 센티넬 포이즈닝 부재, 1바이트 CRC32 병목, Forensics VBR exFAT/FAT32 시프트 오탐 및 UTF-16LE 서로게이트 손실 | C++/Rust 동시 지연 DMA 할당, `checked_mul`/`INT64_MAX` 가드, `StorageAccessAlignmentProperty(6)`·`StorageDeviceWriteCacheProperty(4)`·`GET_LENGTH_INFO` 실측, 치명 핸들 오류(`5,6,21,55,433,1167`) 즉시 중단, `0xA5` 센티넬 포이즈닝+청크 수복, **Slicing-by-8 CRC32**, Forensics VBR 엄격 시프트/BPB 차단 및 완전 UTF-16LE→UTF-8 디코더 적용 |
| **10. Quad-DLL 감사 패치 & Tauri 번들 리소스 통합 (v4.6.0)** | `DS_AdaptiveScanChunk`에서 `DS_ScanLbaBlock`이 `DS_STATUS_BAD`에도 `true`를 반환해 치명 핸들 중단(`isFatalHandleError`)이 도달 불가 데드코드였던 결함, `DS_VerifyLbaBlock`/`DS_CopyLbaRangeToMappedFile` 핸들 읽기 권한 및 QPF 주파수 미검증, `DSP_ComputeWeibullRul`의 `availableSparePct == 0` 누락, TypeScript 브리지 1바이트 비트 CRC32, MFT/PE 헤더 32비트 정수 래핑 가능성, `tauri.conf.json`/`tauri-desktop.yml` DLL 번들 누락 | `DS_AdaptiveScanChunk` 반환값/win32Err 직결 검사 수정, 핸들·`QueryPerformanceFrequency` 가드 추가, NVMe 예비 블록 완전 고갈(`availableSparePct == 0`) 감점 수정, `DS_CRC32_LUT` 테이블 가속 통일, Recovery MFT/PE 64비트 감산·오버플로 경계 하드닝, `tauri.conf.json` `bundle.resources` 및 GitHub Actions 선행 DLL 스테이징 통합 |
| **11. MSVC `C3861` 빌드 수정 및 v4.6.2 심층 자기성찰 감사 패치 (v4.6.2)** | `DiskSentinelEngine.cpp`의 `<math.h>`/`<cmath>` 누락으로 인한 MSVC `C3861 ('pow', 'fmax')` 실패, USB Hub IOCTL 비정렬 역참조 UB, `main.rs`의 `DEVPKEY_PciDevice_*` PID `10`/`11` 교차 오류, `ERROR_HANDLE_EOF` 시 `CloseHandle` 누락, `extent_count` 미검증 버퍼 오프셋 접근, NTFS 정션/심볼릭 링크 순환 탐색, PowerShell 알림 보간 | `<math.h>`+`<cmath>` 추가 및 USB Hub `memcpy` 교체, PCIe PID `10(Width)/11(Speed)` 교정 및 부모 DevNode `0..6` 확장, `ERROR_HANDLE_EOF` `CloseHandle`·`rp_buf` 경계 클램핑, `symlink_metadata` + 방문 `HashSet` 차단, 환경 변수 전달 + `CREATE_NO_WINDOW` 격리 적용 |
| **12. Penta-DLL 전수 감사 & Rust/TS 수리 패리티 보정 (v4.6.3)** | `Forensics` 512B 미만 입력에서 92B GPT 헤더 CRC32(LBA1) 검증 누락, `Predictive` 1시간 미만 초단기 샘플(`spanDays < 1/24`)의 OLS 일 기울기 과대 외삽(C++·Rust·TS 불일치), `Recovery` UTF-8 다중바이트(한글·일본어 등) 로그의 바이너리 오분류 및 `targetLba == 0` 시 `$MFT` 상주 오탐(Rust 미러·TS 포함), `NativeCore` 1차 읽기 실패(`ERROR_CRC`) 후 비정렬 재할당 버퍼 정렬 보증 및 `Rust` 미러 포렌식/카빙 패리티 격차 | `Forensics`에 `bufLen >= 92` GPT CRC32 직접 검증 추가, `Predictive`/`main.rs`/`predictiveAnalyticsBridge.ts` 전 계층 `< 1h` 기울기 0 가드 통일, `Recovery`/`main.rs`/`recoveryDllBridge.ts`에 2/3/4바이트 UTF-8 유효 시퀀스 인쇄율 가산 및 `targetLba > 0 && != UINT64_MAX` 가드 적용, `NativeCore` USB 토폴로지·Slicing-by-8·지연 DMA 정렬 경계 하드닝 |
| **13. 전 스택 심층 감사·Win32/IPC 경계 하드닝 & Cobalt Blue 테마 일원화 (v4.6.4)** | C# 런처 비로컬 Origin 허용 가능성·512B 고정 섹터 가정·LBA 곱셈 64비트 경계, Rust 미러 `DS_GetDriveDetails` 미초기화 필드 및 SMART/NVMe health/온도 폴백 격차, Tauri `fsutil`/`defrag` 콘솔 노출·`sha256_file_streaming` 심볼릭 링크 추적·FFI `u32` 길이 캐스트 경계, UI 스캔 비교 1→2건 자동 선택 잠금·과거 기록 배드섹터 보고서 LBA 복원 누락·폴더 LBA `DSI` 미연동·잔여 `indigo`/`purple` 색조 혼재 | `DiskSentinelLauncher.cs` `IsAllowedLocalOrigin`(403 차단)·`QueryHandleSectorSize`(4Kn 실측)·64비트 LBA 오버플로 가드·`integrityDllLoaded` 적용, Rust `DS_GetDriveDetails` 제로초기화 및 health/온도 폴백 C++ 동등화, `main.rs` `CREATE_NO_WINDOW`·`symlink_metadata` 리파스 스킵·`u32::try_from` FFI 길이 검증, `HistoryAndComparison` 자동 선택 해제·`FolderLbaIntegrityPanel` `DSI` 실연동·Watchdog 중복 스캔 가드·`resolveBadBlocksForRecord` 및 전 UI **Slate + Cobalt Blue** 테마 통일 |
| **14. 외장 장치 프리징 해소 · 복구 안전 가드 · 마법사 타이머/Null/중복 덮어쓰기 감사 수정 (v4.6.6)** | 외장 USB/SD/MMC 연결·재검색 시 동기 Tauri 프로브 및 패스스루 지연으로 인한 UI 프리징, 동일 드라이브 복구 덮어쓰기 위험, `checkRecoveryDestSafetyNative` null 역참조 가능성 및 Tauri 폴더 저장 시 동일 파일명 덮어쓰기, 복구 마법사 `progressPct` 의존 ETA 타이머 리셋, 헤더 미사용 `onOpenCommandPalette` 및 중복 CTA | Tauri `spawn_blocking` 비동기화·Singleflight/TTL 캐시·`is_external_or_flash` 고속 스킵·온도 폴링 분리, `isOverwriteSafe` + Win32 `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS` 이중 차단, `UserRecoveryWizardModal` null-safety·`usedRelPaths` 중복 회피·`scanStartTimeRef` 타이머 고정·동적 섹터 크기 적용·배경 클릭 가드, `Navbar` 단일 Primary CTA 및 KO/EN 통일 |
| **15. 삭제/파티션 복구 고도화 및 전면 100% 표면 검사 심층 감사 수정 (v4.6.7)** | `full_surface` 일시정지 후 즉시 재개 시 절반만 스위프된 블록 커밋 레이스 컨디션, `%` 부분 범위 검사 시 전체 디스크 모수로 인한 커버리지 `%` 왜곡, 블록 재검사 후 텔레메트리 누적치 미동기화 및 기존 `pinpointedLba` 미포함, `SectorGrid` falsy `0` 렌더 및 블록 시작점 LBA 전달 | `PrecisionBlockProbeResult.aborted` + `abortedMidBlock` 가드로 미완료 블록 커밋 차단, `precisionAggregate` 및 `createScanRecordFromSession` 구간 범위(`startBlock..endBlock`) 모수 정렬, 단건 재검사 `sectorsSwept`/누적 통계 재계산 및 `pinpointedLba` 우선 프로빙, `SectorGrid` `typeof === 'number'` 가드·핀포인트 LBA 라우팅 및 `ScanCompletionSummaryModal`/`ReportModal` 정밀 지표 통합 |
| **16. 50k LBA 지도 휠·드래그 팬, 스토리지·ReDoS/경로 격리 & 버전 동기화 (v4.6.8)** | 4k→1k 해상도 축소 시 `viewCenterIndex` 범위 이탈·DOM 타일 키 재생성·`blur` 패닝 고착, `safeStorage.setItem` 예외 삼킴으로 인한 `writeAllCheckpoints` 쿼터 Eviction 데드코드, 정규식 ReDoS·JSON 프로토타입 키·Tauri 복구 폴더 Windows 예약명/심볼릭 링크 탈출 위험, `package.json`·Tauri·Cargo·런처·인스톨러 버전(`4.6.0` vs `4.6.7`) 불일치 | `SectorGrid` 비수동 커서 휠 확대·2D 팬·`blur`/경계 클램핑·`block.id` 키 최적화, `safeStorage.setItem` boolean 반환 기반 체크포인트 회수 복구, 정규식 길이/중첩 제한·안전 JSON `reviver`·Tauri `resolve_confined_recovery_dest`(`canonicalize` 격리+예약명 무해화), 전 계층 **`v4.6.8`** 동기화 및 `ci.yml` 교차 검증 강화 |
| **17. 독립 창 복구 마법사, 원본 파일명 복원 & 훅/확장자/중복 감사 수정 (v4.6.9)** | `UserRecoveryWizardModal` 조건부 조기 반환 이후 훅 순서 불일치 크래시 및 Tauri 동기 창 생성 시 WebView2 UI 스레드 데드락, 중복 병합(`deduplicateRecoveredArtifacts`) 시 저품질 파일명 덮어쓰기, 확장자 없는 정상 `ext4` 파일의 `.bin`/컨테이너 오개명 및 FAT32 제목 첫 단어 절삭, `src-tauri/app.manifest` 버전(`4.6.0.0`) 누락 | 모든 React 훅 상단 고정 및 `open_recovery_wizard_window` `async fn` 분리·`storage` 이벤트 실시간 동기화, NTFS/FAT32/ext4/JBD2/`$Recycle.Bin`/내부 헤더 기반 원본 파일명 복원 및 출처 표시, 무확장자 파일·다어절 제목·동일 제목 카빙 충돌 교정, 전 계층 + `app.manifest` **`v4.6.9`** 동기화 및 CI 검증 편입 |
| **18. WinPE 보호 경계 일원화, 미디어 EWMA·COM 누수 & CRT 빌드 감사 수정 (v4.7.0)** | `probe_fake_capacity_checkpoints_sync`·`isSafeEraseTarget`·`isFakeCapacityTier2ProtectedOsDrive`가 WinPE에서도 `PhysicalDrive0`/`C:`를 차단하던 오탐 및 `checkNativeEngineConnection` 비동기 레이스, `pick_integrity_paths_sync` `CoUninitialize()` 누락, `snapshotMediaIoStats` 단발성 EWMA Carryover 왜곡, `build-winpe.bat` `RUSTFLAGS=+crt-static` vs `webview2-com-sys` `LNK2038` 위험 및 `package-winpe.mjs` CLI 인자/복사 오류 미검증 | 전 계층 WinPE(`MiniNT`/`X:`) 부팅 매체 전용 보호·`A-Z` 단일 문자 검증·런타임 선행 프로브(`await`) 통일, `CoUninitialize()` 정리 추가, `snapshotMediaIoStats` 순수 윈도우 실측 환원, `build-winpe.bat` 정적/동적 CRT 충돌 제거(`--winpe` `/MT` 6-DLL 유지), `Start_DiskSentinel_WinPE.cmd` 인자 전달(`%*`) 및 `robocopy` 종료코드 검증 적용 |
| **19. Tauri 2단계 탐색·트레이 복원, WinPE 완전 복구 UI & `ext4`/CI/전 계층 `4.7.0` 감사 수정 (v4.7.0)** | Tauri 초기/백그라운드 드라이브 탐색 실패 및 트레이 복원 시 드라이브 선택 유실, WinPE Lite 삭제·LBA 추적·비트 카빙·미리보기 기능 격차 및 `ui.rs` `fs_type`/`Button::fill`/`4Kn` 512B 가정·오탈자, `scan_ext4_recovery` `off + 128` 고정 슬라이스 경계, `scan_signature_carving_advanced` 부분 청크 암호문 경계, `sanitize_rel_path_win` 비ASCII 콜론 스킵, `main.rs` 헤드리스 `collect_physical_drives_sync(true)` 누락, `tauri-desktop.yml` WinPE 후 `/MD` 6-DLL 미복원, C++ DLL·Rust 패리티·TS 브리지 버전 불일치 | 2단계 `ds_get_drive_basic_details` + `__TAURI_INTERNALS__` 폴백 + 콜드스타트 자동 재시도 + `topDrivesRef`/`visibilitychange` 트레이 복원 구현, WinPE Lite 3-서브탭 복구 UI·`c.filesystem`/`Button::new().fill()`/`c.size_bytes` 교정·스캔 전 미리보기 초기화, `off + inode_size`·청크/섹터 이중 암호문 경계·포함 LBA 범위·`is_ascii_alphabetic()` 가드 적용, `tauri-desktop.yml` `/MD` 6-DLL 복원 및 `ci.yml` 네이티브 진입점 포함 **`4.7.0`** 전 계층 정렬 |
| **20. 섹터 호버 툴팁·GPT 손상 방어, 삭제 프리셋 & S.M.A.R.T. 모드 전환 감사 수정 (v4.7.1)** | `OptionsModal` `raw_above` ↔ `normalized_below` 전환 시 무효 임계치 쌍 커밋, `HealthSummaryDashboard` 잔여 `'위험'` 혼용 문구, `SectorGrid` 줌/스크러빙/전환 시 잔존 툴팁 & 하단 클리핑, `UserRecoveryWizardModal` 깊이 드롭다운 변경 시 프리셋 오버라이드 잔존, 손상 GPT `SizeOfPartitionEntry` OOM/오버플로 | `reconcileThresholdPairForModeSwitch` 자동 보정, `'조기 백업 권고'`/`'주의 관찰'`/`'제조사 한계 초과'` 통일, `SectorGrid` 뷰포트 변경 즉시 해제·높이/폭 클램핑, 스캔 깊이 변경 시 오버라이드 초기화, Rust/TS GPT `entry_sz` `[128, 4096]` 클램핑·`saturating_mul` 및 **`4.7.1`** 전 계층/문서 동기화 |
| **21. WinPE 오프라인 복구 운영 텔레메트리, `X:` 램디스크 가드 & 런처 폴백 (v4.7.1)** | WinPE 환경에서 휘발성 `X:` 램디스크 대용량 복구/이미지 저장 시 오버플로·재부팅 유실 위험, `4Kn` 이미지 `4096B` GPT 수동 대응 부재, Full WinPE WebView2 비정상 종료 시 Lite 무폴백 및 오프라인 볼륨/`CMD`/`DiskPart`/`wpeutil` 운영 UX 부재 | `recovery_core`·`src-tauri` 동시 `X:` 쓰기 가드(`check_winpe_ramdisk_write_risk`), `collect_winpe_system_telemetry` 및 안전 저장 볼륨 추천, WinPE Lite `4Kn` 자동 감지/CSV/도구/`--out`, Full WinPE 운영 상태 바·전원 확인 모달, `Start_DiskSentinel_WinPE.cmd` `start /wait` 자동 폴백 및 DISM `-ScratchSpaceMB` 구현 |
| **22. 데스크톱 실기능 보강 · DeepRecover Rust 폴백/상주 캐시 & Mode 4 Full All-in-One WinPE 감사 수정 (v4.7.1)** | NVMe `0x14` Device Self-Test 및 ATA `0xF1->0xF3->0xF4` 보안 소거 미구현(`lib.rs`), `DiskSentinelDeepRecover.dll` 미존재 시 IPC 폴백 공백 및 Rust 폴백 내 NTFS 상주(`Resident`) 파일 VBR 오독/`>2 TiB` 비정렬 `DiskSpans` 절단, Win32 파일/폴더 다이얼로그 오너 HWND 누락·Short Toast·Tray Guardian 미가동, Sanitize 오류 `50` vs `19` 오안내·NVMe Conveyance 버튼 활성·BitCarve/SmartRemap 과장 문구, `Windows` CI WebView2 런타임 미포함 위험 및 `X:` Lite-First 전용 런처 한계 | `lib.rs` NVMe Self-Test(`0x14`+Log Page `0x06`) 및 ATA Security Erase(`0xF6` 롤백 포함) 구현, `main.rs` 순수 Rust DeepRecover IPC 폴백 + `RUST_DEEP_RECOVER_RESIDENT_CACHE` + 정렬/`>2 TiB` `DiskSpans` 가드·오류코드 분기(`19`/`50`), `get_active_dialog_owner_hwnd`·WinRT Toast(+6s NotifyIcon)·`spawn_background_tray_guardian_monitor` 적용, `HealthSummaryDashboard`/`BitCarvingRecoveryModal`/`SmartRemapModal` 문구·버튼 정합화, **Mode 4 Full All-in-One WinPE(`DiskBadSectorScanner-WinPE-Full-AllInOne-v4.7.1-x64.zip`)** 및 GitHub Actions WebView2 자동 프로비저닝 추가 |
| **23. USB 쓰기 금지 진단/복구 · 오류 경로 페일세이프 & 문서/버전 정합성 심층 감사 (v4.8.1)** | 표면 검사 배치 루프 예외 시 무한 재시도·수복 후 버킷/선택 블록 미동기화·재검사 stale 드라이브 덮어쓰기, 클론(`LbaImageClonerModal`) 브라우저/Tauri 예외 누락 및 OPFS 미영속화, 보고서 내보내기 무응답 실패, 마법사 네이티브 쓰기 실패 은닉, 파티션 탐색 stale 응답, 하드웨어 상세 재스캔 실패 초록 배너/IDENTIFY 예외 미포착, 클릭 억제 타이머 미정리, `VendorDiagnosticsModal` 오탈자 및 `MODULES.md` 과거 버전 라벨 잔존 | `useSurfaceScanEngine` 배치 `catch` 자동 일시정지·수복 버킷 재계산·재검사 stale 가드, `LbaImageClonerModal` `try/catch/finally`·OPFS 갱신, `ReportModal` 오류 배너, `useWizardExportAndDocuments` 실패 파일 집계, `useWizardScanRunner` 탐색 가드, `HistoryAndComparison` `.catch()`, `DiskHardwareDetailsModal`/`identifyAndFeatures` 오류 배너·구조화 반환, `useSectorGridInteractions` 타이머 정리, `VendorDiagnosticsModal` 오탈자 교정 및 전 계층 **`v4.8.1`**(`2026-12-27`) 동기화 |
| **24. 삭제파일 복구 결과 친화적 디스크명 표시 · CSV 수식 주입 방어 & 버전 단일화 감사 (v4.8.1)** | 복구 결과 UI/CSV에서 원시 `\\.\PhysicalDriveN` 경로가 노출되거나 소스 디스크 맥락이 부족함, `useWizardExportAndDocuments` `loadedScanDocMeta` 타입 불일치, `formatFriendlyDiskLabel`의 중복 드라이브 문자/용량·원시 `PhysicalDriveN` 폴백, `wizardStep4Export.ts` `escapeCsvCell`의 수식 주입(`=`,`+`,`-`,`@`) 미중화, `UserRecoveryWizardModal` 하드코딩 `fallbackVersion` 및 `projectInfo.ts` 날짜 불일치(`2026-12-27`) | `formatFriendlyDiskLabel` 정규화 및 간편/전문가 모드·완료 요약(툴팁)·CSV `SourceDisk` 열(`sourceDiskName` 단일 원천) 적용, `escapeCsvCell` 수식 접두사 중화 구현, `PROJECT_INFO.versionNumber`/`buildDate`(`2026-12-28`) 단일화, `docs/*` 정합성 동기화 및 `tests/recoveryFriendlyDiskLabel.test.ts` 검증 |
| **25. 일상 UX 명확화 · 원클릭 권장 단계 · 수복 전 복제 가이드 · 중복/잡파일 필터링 & `v4.9.0` 도약 (v4.9.0)** | 검사 완료 후 사용자가 복제·추적·보고서·수복 중 무엇을 먼저 해야 할지 직관성이 낮음, 제로필 수복 전 백업 유도 UI 부재, 복구 결과 내 중복 카빙/MFT 항목과 임시 잡파일 누적, 메인/플릿/이력/복제/추적/보고서 화면 간 디스크명 포맷 불일치 | `postScanGuidance.ts`·`ScanCompletionSummaryModal` 원클릭 복제 우선 안내, `CloneBeforeRepairGate`·`BadSectorRepairPanel` 3단계 가이드, `identifyDuplicateArtifactIds` + 간편/전문가 모드 중복·잡파일 숨김, 전 앱 `formatFriendlyDiskLabel` 통일 및 전 계층 **`v4.9.0`** 동기화 |
| **26. 저가치/미적용 모듈 완전 정리 · 자아성찰 심층 감사 오류 수정 & `v4.9.1` 정합성 완료 (v4.9.1)** | 무음 오디오 설정(`audio.ts`/`OptionsModal`), 고정 상수 기반 수명 예측 UI/리포트(`smartFailureForecast`/`wearRegressionEngine`/`WearRegressionTtfChart`/`ForecastRiskThresholdCard`/`PredictivePrognosticsPanel`), 호환용 잔존 `SmartRemapModal`/벤치마크/`all_vendors`/파괴적 Tier 2 USB 쓰기 UI, 미배선 UI props(`HighRiskSectorClusterWidget` `onSelectLba`·`HelpGuideModal` `onOpenVendorDiagnostics`), `HardwareToolsWorkbench` dead `'remap'` 폴백, 전역 미사용 import/변수 잔존 | 저가치·미적용 UI/유틸 10종 완전 제거, `HighRiskSectorClusterWidget` `지도 보기` 및 `HelpGuideModal` `제조사 진단` 실배선, `HardwareToolsWorkbench`·`OptionsModal`·`WizardStep1Scenario`·`AboutModal` 수정, 엄격 타입 체크(`noUnusedLocals`/`noUnusedParameters`) 0건 해소 및 문서·전 계층 **`v4.9.1`** 동기화 |
| **27. 자아성찰 심층 감사 정직화 · 문서 경로 교정 & `v4.9.2` 버전 정합성 완료 (v4.9.2)** | 브라우저 마운트 이미지 실측 벤치마크에서 쓰기 대역폭을 `readMbSec * 0.85`로 가상 추정하던 결함(`nativeDriveEngine.ts`), `DiskHardwareDetailsModal`의 고정 `64KB`/`4KB 랜덤 레이턴시`/`추정 IOPS` 오표기, `reportGenerator.ts` 잔존 JSDoc, `docs/MODULES.md` 미존재 경로(`nativeHostDrive.ts`/`UpdateNotificationModal.tsx`)·`제5` 오기재 및 `Native_EXE_Packaging_Guide.md` 경로 오류 | 읽기 전용 벤치마크 `benchmarkWriteMbSec: null` 정직화, LBA 버스트 실제 동작 기준 UI 문구 교정, `reportGenerator.ts` JSDoc 정비, `MODULES.md` 실제 경로(`nativeDriveEngine.ts`/`browserImageMount.ts`/`UpdateModal.tsx`)·라인수·`제6` 및 `Native_EXE_Packaging_Guide.md`(`src/native/rust/src/main.rs`) 수정, 전 계층 **`v4.9.2`**(`2026-12-29`) 동기화 |
| **28. 원본 파일명·디렉토리 경로 복원 극대화 & `USN_RECORD_V3`/네이티브 동기화 (v4.9.3)** | 64KB 초과 ZIP/압축 OOXML·ODF, PDF/MP4/ID3v1 EOF 트레일러, OLE2/TAR/FLAC/EML 메타데이터 추출 한계, FAT32 `NTRes` 소문자 비트·필터 무관 `$I`/`$R` 미파싱, exFAT 삭제 폴더 `__Deleted_` 왜곡, ext4 2블록 이상 디렉토리 누락·슬랙 덮어쓰기, NTFS `USN_RECORD_V3` 미지원(`recovery_core.rs` V3 오프셋 오류 포함) | `recoveryEnhancements.ts`(`readTailBytes`, `DecompressionStream` Deflate OOXML/ODF, DOS 8.3 → 롱네임 승격), FAT32 `NTRes`/필터 우회 `$I`/`$R`, exFAT 원본 폴더명 보존, ext4 멀티블록 디렉토리 전수 탐색·슬랙 가드, NTFS/Rust `USN_RECORD_V3` 및 `$LogFile` 경로 보완, `DiskSentinelDeepRecover.cpp` 동기화 및 전 계층 **`v4.9.3`** 적용 |
| **29. 가상 컨테이너·멀티 OS FS·RAID·Argon2id/VeraCrypt·포렌식 복구 & 자아성찰 심층 감사 (v4.9.4)** | Web Streams `DecompressionStream` 쓰기-읽기 백프레셔 데드락 및 E01 마지막 압축 청크 초과 읽기(`imageContainers.ts`), RAID 5 자동 탐지 시 Row 0 XOR/BPB/Chunk 1 미검증(`raidReconstructor.ts`), `recoveryMediaIo.ts` `readU64Be` 미익스포트, HFS+/XFS/APFS/Btrfs 스캐너 스키마 불일치(`collisionState`/`existing`/`StreamingExtractionResult`), `forensicAudit.ts` MP4 `co64`·`mdatDelta` 미반영, 고아 모달 `ParallelDriveScanModal`/`VendorDiagnosticsModal` 잔존 | `Blob.stream().pipeThrough(...).arrayBuffer()` 병렬 드레인 + E01 `sectorsEndOffset` 경계 수정, RAID 5 Row 0 XOR·NTFS/FAT/exFAT BPB·`0x55AA` 블리드 판별 추가, `readU64Be` 익스포트 및 4대 멀티 OS FS 스캐너 스키마·APFS 부모 경로 해소, `co64`/`mdatDelta` 및 Step 4 미리보기 원클릭 `구조 복구 저장`·ZIP `sha256Hex` 배선, 고아 모달 2종·dead props 삭제 및 **`tests/advancedRecoveryAndContainers.test.ts`**(15종)·전 계층 **`v4.9.4`**(`2026-12-30`) 동기화 |

### 2.3 3대 순수 창작 알고리즘 및 Zero-Copy I/O 동작 원리

#### 알고리즘 1: 적응형 버스트 점핑 & $O(\log K)$ 이진 분할 스캔 (`DS_AdaptiveScanChunk`)
- **원리**: 
  - 정상 블록(Latency < 50ms) 구간에서는 `StorageAdapterProperty` 기반 하드웨어 최적 전송 크기(1~4MB)로 묶어 고속 버스트 읽기를 수행하고, 순차 LBA 읽기 시 `SetFilePointerEx` 시스템 콜을 생략합니다.
  - 지연시간 임계치 초과 또는 I/O 오류(`ERROR_CRC`, `ERROR_SECTOR_NOT_FOUND`)가 감지되면 선형 탐색 대신 **스택 기반 반복 이진 분할(Iterative Binary Subdivision)**을 수행하여 정상 구간 절반을 1회 I/O로 건너뛰고 $O(\log K)$ 시스템 콜만으로 1섹터 결함 LBA를 핀포인트 식별합니다.

#### 알고리즘 2: 단일 패스 퓨즈드 ECC 패리티·제로 체크·LUT CRC32 검증기 (`DS_CalculateParityChecksum` / `DS_CalculateAvx2ChecksumAndZeroCheck`)
- **원리**:
  - `0xEDB88320` 256-엔트리 룩업 테이블 기반 8바이트 언롤 CRC32 연산, 64비트 누적 XOR 갈루아 필드 패리티, All-Zero 감지를 **단일 메모리 순회(Single Pass)**로 융합해 L1/L2 캐시 재적재 병목을 제거했습니다.

#### 알고리즘 3: 다차원 가중치 기반 신뢰도 지수 및 잔여 수명 평가기 (`DS_EvaluateDriveReliability`)
- **원리**:
  - 하드웨어 고장과 가장 직결되는 5대 S.M.A.R.T. 속성(재할당 섹터 `0x05`, 보류 섹터 `0xC5`, 오프라인 회복 불가 `0xBB`/`0xC6`, 가동 시간 `0x09`, 온도 `0xC2`)을 다변량 감점 모델로 분석.
  - 100점 만점 신뢰도 점수와 Weibull 위험 모델 기반 잔여 수명 일수(`estimatedRemainingDays`), 최종 등급(`EXCELLENT`, `GOOD`, `WARNING`, `CRITICAL`)을 도출.

#### 아키텍처 4: Memory-Mapped File Zero-Copy & Direct DMA 파이프라인 (`DS_OpenMappedTarget` ~ `DS_CopyLbaRangeToMappedFile`)
- **원리**:
  - 물리 드라이브(`\\.\PhysicalDriveN`)는 Windows NT 아키텍처상 섹션 매핑(`CreateFileMappingW`)과 `FILE_FLAG_NO_BUFFERING` 페이지 캐시 우회가 상호 배타적이므로 **이중 경로(Dual-Path)**로 설계했습니다.
  - 이미지/복제 대상 파일은 `CreateFileMappingW`/`MapViewOfFile`(POSIX는 `mmap`)의 OS 할당 단위(64KB) 정렬 슬라이딩 뷰로 직접 매핑해 `ReadFile`/`WriteFile` 복사 없이 사용자 공간 포인터(`DSMappedSectorWindow.viewPtr`)로 스캔(`DS_ScanMappedLbaRange`)하고, 물리 드라이브 복제(`DS_CopyLbaRangeToMappedFile`, Rust `DS_CopyLbaRangeChunk`)는 `ReadFile` DMA 데이터를 매핑된 목적지 페이지에 직접 전송합니다.

### 2.4 신규 순수 창작 포렌식·수리연산 DLL (`DiskSentinelForensics.dll`)
- **개발 목적**: Windows 디바이스 핸들에 의존하지 않고 원시 바이트 버퍼와 텔레메트리 배열만으로 고성능 통계·포렌식·파티션 무결성 검증을 수행하는 독립 C ABI 라이브러리 (`docs/DiskSentinel_Forensics_DLL_Specification.md` 참조).
- **탑재 6대 익스포트 API**:
  1. `DSF_GetForensicsEngineInfo`: 엔진 버전(`4.9.4`), 기능 비트마스크 및 `"123456789"` 표준 CRC32(`0xCBF43926`) 자체 테스트 검증.
  2. `DSF_AnalyzeSectorTelemetryZScore`: **Welford 단일 패스 분산** 기반 Z-Score 밴딩 및 `maxBlockIdGap`을 반영한 물리적 연속 열화 클러스터 탐지.
  3. `DSF_ComputeExtentBadDensityHeatmap`: **$O(N \log M)$ 이진 탐색** 기반 단편화 파일 익스텐트 배드섹터 밀도 히트맵 매핑.
  4. `DSF_ComputeSectorEntropyAndPattern`: **256-bin 섀넌 엔트로피($H = -\sum p \log_2 p$)**, All-0x00/0xFF 소거 NAND, 32비트 반복 패턴 및 IEEE CRC32 분석.
  5. `DSF_InspectBootAndPartitionTable`: MBR/보호 MBR 및 GPT `"EFI PART"` 헤더(92B)·파티션 배열 IEEE 802.3 CRC32 실검증 및 UTF-16LE→UTF-8 라벨·4K 정렬 점검.
  6. `DSF_InspectVbrBootSector`: NTFS(`$MFT` LCN), FAT32, exFAT 볼륨 부트 레코드(VBR) 2의 거듭제곱 BPB/시프트 검증 및 기하 구조 디코딩.
- **Tauri 통합**: `src-tauri/src/main.rs`가 Windows에서 `LoadLibraryW`로 `DiskSentinelForensics.dll`을 동적 로드(비Windows·미배치 시 Rust 패리티 자동 폴백)하고, `src/utils/forensicsDllBridge.ts`를 통해 `SectorHexPartitionModal`(섀넌 엔트로피·CRC32·VBR·GPT 헤더/배열 무결성)과 `LatencyHistogramDashboard`(Z-Score 열화 밴드)에 실시간 연동합니다.

### 2.5 순수 창작 위험 지표·지연 변동성 DLL (`DiskSentinelPredictive.dll`)
- **개발 목적**: 커널 핸들 비의존 환경에서 S.M.A.R.T.·NVMe 마모·온도·연속 LBA 지연 샘플을 결합해 참고용 위험 지수(고정 상수 휴리스틱 RUL/열화 지표)와 읽기 지연 변동성을 연산하는 독립 C ABI 라이브러리 (`docs/DiskSentinel_Predictive_DLL_Specification.md` 참조).
- **탑재 5대 익스포트 API & Tauri IPC 연동**:
  1. `DSP_GetPredictiveEngineInfo`: 엔진 버전(`4.9.4`), 기능 마스크(`0x0F`) 및 Weibull($1 - e^{-1}$)·OLS($R^2 = 1.0$) 결정적 수학 자가 테스트 검증.
  2. `DSP_ComputeWeibullRul`: 매체별(HDD/SATA SSD/NVMe/USB) 고정 기준 상수($\beta, \eta$) 기반 참고용 Weibull 조건부 위험 지수·중앙값 RUL(일) 산출. *(C ABI 호환 유지용; TS UI/리포트 카드는 v4.9.1에서 제거)*
  3. `DSP_AnalyzeAcousticSeekProfile`: 연속 읽기 지연 **RMSSD 변동성 지터**, 순차 vs 스트라이드 지터 분리, FTL GC/헤드 재시도 마이크로 스톨 버스트 및 변동비 연산. (마이크/물리 음향 센서 계측이 아닌 I/O 지연 기반 지표)
  4. `DSP_EvaluateThermalWearStress`: Arrhenius 열가속 방정식($E_a=0.7\text{eV}, T_{\text{ref}}=35^\circ\text{C}$) 기반 참고용 등가 노화 시간, 일일 TBW 쓰기율 및 잔여 연수 추정. *(C ABI 호환 유지용)*
  5. `DSP_ProjectSmartDegradationTrend`: 중심화 2-Pass OLS 선형 회귀로 일 변화율, $R^2$, 30일 전망치 및 주의/위험 임계치 도달 예상 일수 산출.
- **Tauri 통합**: `src-tauri/src/main.rs`가 Windows에서 `LoadLibraryW`로 `DiskSentinelPredictive.dll`을 동적 로드하고, Rust/TypeScript 동일 수리 패리티 fallback과 함께 `LatencyHistogramDashboard`와 `SmartAttributeTrendChart`에 실시간 반영합니다.

### 2.6 신규 순수 창작 데이터 복구·MFT·보안 소거 검증 DLL (`DiskSentinelRecovery.dll`)
- **개발 목적**: 커널 디바이스 핸들 없이 순수 원시 섹터/MFT 버퍼와 ddrescue 도메인 구간을 고속 복구·해독·검증하는 독립 C ABI 라이브러리 (`docs/DiskSentinel_Recovery_DLL_Specification.md` 참조).
- **탑재 7대 익스포트 API & Tauri IPC 연동**:
  1. `DSR_GetRecoveryEngineInfo`: 엔진 버전(`4.9.4`), 기능 마스크(`0x0F`), 16-시그니처 규칙 수 및 CRC32(`0xCBF43926`)·`Xoshiro256**` 결정적 자가 테스트 검증.
  2. `DSR_InspectRecoveryCarveBuffer`: JPEG/PNG/PDF/ZIP/MP4/RIFF/GIF/BMP/7z/RAR/GZIP/SQLite3/ELF/PE/NTFS `$Boot`/Text 16+ 포맷 헤더·푸터 EOF 판별 및 **Hamming Distance(1~2bit 반전)** 손상 헤더 복원.
  3. `DSR_ParseNtfsMftRecord`: 512B 섹터 말미 **USA Fixup** 인플레이스 복원, `$STANDARD_INFORMATION`/`$FILE_NAME`(Win32>POSIX>DOS 우선 UTF-16LE→UTF-8)·비거주 `$DATA` 가변 VarInt Runlist 디코딩.
  4. `DSR_ScanMftBufferForCluster`: 대용량 `$MFT` 배치 버퍼에서 특정 `targetLcn` 클러스터 및 `$MFT` 상주 `targetLba` 영향 파일 일괄 고속 스캔.
  5. `DSR_GenerateWipePatternBuffer`: NIST SP 800-88 / DoD 5220.22-M 호환 `0x00`/`0xFF`/상수/LBA-바인딩 SplitMix64+`Xoshiro256**` 소거 버퍼 및 IEEE CRC32 생성.
  6. `DSR_VerifyWipedBuffer`: Read-Back 섹터에서 기대 소거 패턴 대비 잔존 바이트 수(`residualNonMatchingBytes`) 및 최초 불일치 오프셋(`firstMismatchOffset`) 무결성 감사.
  7. `DSR_CoalesceAndPlanDdrescueIntervals`: ddrescue 도메인 구간 병합(Coalescing) 및 다음 Pass(`copying` / `trimming` / `retrying` / `completed`) LBA 작업 단위 스케줄링.
- **Tauri & UI 통합**: `src-tauri/src/main.rs`가 `LoadLibraryW`로 `DiskSentinelRecovery.dll`을 로드해 6대 IPC 커맨드를 제공하며, `src/utils/recoveryDllBridge.ts`를 통해 `BitCarvingRecoveryModal`, `lbaFileTracer.ts`, `SanitizeTrimModal`, `LbaImageClonerModal`에 실시간 연동됩니다.

### 2.7 신규 순수 창작 무결성·Bit-Rot·Diff·Watchdog DLL (`DiskSentinelIntegrity.dll`)
- **개발 목적**: 커널 디바이스 핸들 없이 스트리밍 FIPS 180-4 SHA-256 다이제스트·IEEE CRC32·FNV-1a64, 물리 익스텐트 Bit-Rot/배드섹터 생존성 평가, 시점 간 S.M.A.R.T. 열화 속도(Diff), 플릿 Watchdog SLA 규칙 매트릭스를 단일 네이티브 C ABI 엔진으로 통합 연산하는 제6 순수 창작 라이브러리 (`docs/DiskSentinel_Integrity_DLL_Specification.md` 참조).
- **탑재 8대 익스포트 API & 동작 원리**:
  1. `DSI_GetIntegrityEngineInfo`: 엔진 버전(`4.9.4-integrity`), 기능 마스크(`0x0F`), 8개 익스포트 수 및 **4종 KAT 자가진단**(FIPS 180-4 SHA-256(`"abc"`), Slicing-by-8 CRC32(`"123456789"` == `0xCBF43926`), 익스텐트 이진 탐색 중첩 KAT, 스캔 Diff 열화 KAT) 즉시 검증.
  2. `DSI_Sha256Init` / `DSI_Sha256Update` / `DSI_Sha256Final`: 112B `#pragma pack(push, 8)` 컨텍스트 기반 대용량 파일 64KB 청크 무제한 스트리밍 SHA-256 연산(Tauri `sha256_file_streaming`에서 Win32 DLL 직접 가속).
  3. `DSI_ComputeIntegrityDigest`: 단일 패스 메모리 버퍼에서 SHA-256 + Slicing-by-8 IEEE 802.3 CRC32 + FNV-1a64 다이제스트를 동시 산출.
  4. `DSI_EvaluateExtentIntegrity`: 배드섹터/고지연 LBA 배열 정렬·중복 제거 후 $O((E+B)\log B)$ `std::lower_bound` 구간 교차로 익스텐트 피해율, Bit-Rot 불일치 가중 위험도 및 최종 **생존성 점수(`survivabilityScore`, 0~100)** 산출.
  5. `DSI_ComputeScanSmartDiff`: 두 스냅샷 간 경과 시간(`>= 1h` 가드) 기반 일일 배드섹터 증가율(`badSectorsPerDay`), 건강도 손실율(`healthLossPerDay`), S.M.A.R.T. 속성별 델타 및 4단계 퇴행 등급(`regressionGrade` 0~3) 계산.
  6. `DSI_EvaluateWatchdogMatrix`: 전 플릿 드라이브 × Watchdog SLA 규칙(온도·`0x05` 재할당 증가·`0xC5` 보류 섹터·건강도·주기적 Quick Scan·링크 다운그레이드) 및 쿨다운을 교차 평가해 경보 트리거 목록과 플릿 종합 건강 지수(`fleetHealthIndex`) 반환.
- **Tauri, Launcher & UI 통합**: `src-tauri/src/main.rs`가 Windows에서 `LoadLibraryW`로 `DiskSentinelIntegrity.dll`을 로드(미로드/비Windows 시 Rust `Sha256` 및 동일 수식 폴백)해 5대 IPC 커맨드(`inspect_integrity_dll_status`, `compute_integrity_digest`, `evaluate_extent_integrity`, `compute_scan_smart_diff`, `evaluate_fleet_watchdog`)와 `sha256_file_streaming` 가속을 제공하고, `DiskSentinelLauncher.cs` `/api/native/status`(`integrityDllLoaded`), `src/utils/integrityDllBridge.ts`, `FolderLbaIntegrityPanel.tsx`, `HistoryAndComparison.tsx`, `TrayGuardianModal.tsx`에 실시간 연동됩니다.

---

## 3. 프론트엔드 및 서비스 모듈 구조

### 3.1 하드웨어 다이렉트 및 브라우저 마운트 계층 (`src/utils/nativeDriveEngine.ts`, `src/utils/nativeEngine/*`, `src/utils/browserImageMount.ts`)
- Tauri Win32 Direct IOCTL 물리 디스크 탐지·표면 읽기·S.M.A.R.T. 수동/배치 브리지 및 브라우저 환경 로컬 이미지/OPFS 볼륨(`mountLocalDiskImageFile`, `provisionOpfsDiagnosticVolume`) 마운트를 통합 처리하며, 읽기 전용 벤치마크 시 쓰기 대역폭을 임의 추정하지 않고 `null`(`N/A`)을 반환합니다.

### 3.2 수복 워크플로우 엔진 (`src/components/BadSectorRepairPanel.tsx`)
- LBA 블록 대상 직접 Win32 제로필(`0x00`) 덮어쓰기, Read-Back 무결성 재판독 검증 및 전통적 CMR HDD 보류 섹터 재할당 요청 (SMR/SSD/NVMe/USB 브릿지에서는 물리 재할당 미보장 안내 및 수복 전 `CloneBeforeRepairGate` 3단계 가이드 명시).
- 매체별(NVMe, SATA SSD, HDD, USB) 속도 프로필 기반 복구 예상 완료 시간 및 파일 시스템 손상·쓰기 잠금 해제 안전 절차를 제공합니다. *(레거시 독립 모달 `SmartRemapModal.tsx`는 v4.9.1에서 제거되어 복구 워크벤치 `배드섹터 수복` 탭으로 단일화되었습니다.)*

### 3.3 실시간 자동 업데이트 모듈 (`src/components/UpdateModal.tsx`)
- GitHub Releases 최신 태그(`https://api.github.com/repos/AhBiYout-all/disk-bad-sector-scanner/releases/latest`)를 비동기 폴링하여 새 릴리스 감지 시 원클릭 업데이트 모달 표시.

### 3.4 네이티브 기술 백서 뷰어 (제거됨 — v4.8.1)
- 인앱 중복 기술 문서 뷰어(`DllDocsModal.tsx`)와 제품 카탈로그(`SupportedProductsCatalogModal.tsx`)는 유지보수 효율화를 위해 제거되었으며, 기술 명세는 `docs/` 마크다운 문서로 단일화되었습니다.

### 3.5 D3 실시간 레이턴시 분포 히스토그램 (`src/components/LatencyHistogramDashboard.tsx`)
- 실시간 섹터 검사 레이턴시(`ms`) 및 읽기 속도(`MB/s`) 분포를 D3 빈(Bin)·로그/선형 스케일로 시각화.
- 선택된 검사 방식(`Quick` 8-Bin/0.1ms vs `Full` 20-Bin/0.01ms) 연동 통계 정밀도 동적 제어 및 표본 오차한계(`±ms`) 산출.
- `>= 100ms` 지연 섹터 오렌지/레드 그라데이션 하이라이트, 차트 상단 실시간 `Slow/Critical` 카운터, 클릭 시 LBA 상세 드릴다운 인스펙터 지원.

### 3.6 S.M.A.R.T. 건강 요약 및 임계치 경고 (`src/components/HealthSummaryDashboard.tsx`)
- 제조사 임계치(Threshold) 초과·위험 근접 속성 감지 시 행 하이라이트, 경고 배지 및 상세 진단 툴팁 제공.
- `TemperatureLineChart` 및 `LatencyHistogramDashboard` 통합 렌더링.

### 3.7 USB 버전·장치별 적응형 표면검사 매트릭스 & 위조 용량 가드 (`src/utils/usbScanMatrix.ts`)
- **네이티브 USB 토폴로지 & 동적 정책 API (`#26 DS_ProbeUsbTopology`, `#27 DS_ScanLbaBlockWithPolicy`)**:
  - Windows 레지스트리·PnP 트리(`cfgmgr32.dll`)·USB Hub IOCTL(`setupapi.dll`)을 통해 `bcdUSB`, 포트 Negotiated Speed(USB 1.1~USB4), 전송 드라이버(`USBSTOR` BOT / `UASPStor` UASP / `stornvme` PCIe 터널), 브릿지 칩셋 VID/PID를 실측해 C++·Rust·TypeScript 전 계층에 반영.
  - USB 버전(1.1 / 2.0 / 3.0 / 3.2 Gen2 / Gen2x2 / USB4) × 장치 클래스(Flash / SD UHS / External HDD / External SATA·NVMe SSD) 매트릭스에 따라 `chunkSectors`, `slowThresholdMs`, `criticalThresholdMs`, `maxRetries`, `cooldownEveryNBlocks`를 실시간 동적 튜닝하여 오탐(False Positive) 제거 및 과열/전압강하 방지.
- **위조 용량 가드 (`probe_fake_capacity_checkpoints`, `runFakeCapacityGuardScan`)**:
  - `ExternalDeviceModal` UI에서는 데이터 무손상 원칙에 따라 **Tier 1 읽기 전용** 2의 거듭제곱 LBA CRC32 앨리어싱·균일 패턴 점검(`tier1_readonly_alias`)을 수행합니다. *(파괴적 `tier2_prng` 쓰기 UI 트리거는 v4.9.1에서 제거되었으며, Rust/C++ 백엔드 가드는 하위 호환으로 유지됩니다)* ([상세 명세서](USB_Surface_Scan_Matrix_Specification.md)).

### 3.8 전체 디스크 플릿 비교 대시보드 (`src/components/FleetOverviewDashboard.tsx`)
- 시스템에 장착된 모든 내·외장 물리 디스크의 건강 점수, 온도, 가동 시간, 링크 상태(`isLinkDowngraded`), 재할당/보류 섹터 카운트를 일목요연하게 비교하고 CSV/JSON 일괄 리포트를 생성합니다.

### 3.9 중요 폴더 LBA 매핑 & SHA-256 Bit-Rot 무결성 감시 (`src/components/FolderLbaIntegrityPanel.tsx`, `src/utils/lbaIntegrityStore.ts`)
- Tauri Win32 백엔드(`probe_paths_lba_integrity`, `FSCTL_GET_RETRIEVAL_POINTERS`)로 중요 폴더/파일의 물리 디스크 번호·LBA 익스텐트 구간을 추적해 표면 검사 결함 LBA와 교차 대조하고, SHA-256 기준 해시 변조(Bit-Rot)를 탐지합니다.

### 3.10 체크포인트 중단/재개 & S.M.A.R.T. 시점 비교 Diff (`src/utils/scanCheckpoint.ts`, `src/utils/scanDiff.ts`, `src/components/HistoryAndComparison.tsx`)
- 장시간 표면 검사 중단·종료 시 진행률 및 블록 상태를 체크포인트로 보존해 이어하기를 제공하며, 검사 이력 두 시점 간 S.M.A.R.T. 속성 변화량(`rawDelta`, `worsened`, `improved`)과 CSV/인쇄용 진단서를 생성합니다.

### 3.11 OS 네이티브 Watchdog 규칙 엔진 (`src/utils/watchdogEngine.ts`, `src/components/TrayGuardianModal.tsx`)
- 온도 임계 초과, 배드섹터 신규 발생, PCIe/USB 링크 다운그레이드, Bit-Rot 변조를 사용자 정의 규칙으로 상시 감시하고, Windows 네이티브 알림(`send_native_os_notification`) 및 웹 알림을 발송합니다.

### 3.12 통합 커맨드 팔레트 & 다국어 UI (`src/components/CommandPaletteModal.tsx`, `src/utils/i18n.ts`, `src/components/Navbar.tsx`)
- `Ctrl+K` 단축키로 모달·진단 도구·탭·드라이브 액션을 즉시 검색·실행하며 한국어(`ko`) / 영어(`en`) UI 언어 전환을 지원합니다. (상단 헤더의 명령 팔레트 검색 버튼은 제거되어 드라이브 선택, 이미지 마운트, 보고서/내보내기, 유틸리티 토글 및 단일 Primary CTA `장치 재검색` 구조로 정리되었습니다.)

### 3.13 동일 드라이브 덮어쓰기 보호 엔진 (`src/utils/recoveryOverwriteGuard.ts`, `src/components/RecoveryWorkbench.tsx`)
- `isOverwriteSafe(driveId, targetPath)` 및 `evaluateRecoveryOverwriteRisk` 유틸리티를 통해 현재 스캔 중이거나 복구 대상인 물리 디스크·파티션과 동일한 드라이브 경로로의 저장 시도를 즉시 탐지합니다.
- Tauri 환경의 `check_recovery_dest_safety` (`IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS`)와 결합해 복구 작업 전 경고 모달을 표시하고 쓰기를 차단합니다.

### 3.14 통합 복구 마법사·스캔 결과 문서(`.dsscan.json`) & 다중 FS 엔진 (`src/components/UserRecoveryWizardModal.tsx`, `src/utils/scanResultDocument.ts`, `src/utils/realRecoveryEngine.ts`)
- 4변/4모서리 드래그 리사이즈, 단계 간 결과 보존, 경과시간/ETA/진행률 HUD를 지원하며 NTFS `$MFT`/`$I30`/`$UsnJrnl`/`$LogFile`, Linux `ext4`/JBD2, FAT32/exFAT 및 24+ 시그니처 카빙과 결함 허용 `0x00` 패딩 복구를 수행합니다.
- `scanResultDocument.ts`로 스캔 결과를 `.dsscan.json` 문서로 직렬화·역직렬화해 추후 디스크 재스캔 없이 즉시 복구 작업을 이어갈 수 있습니다.

### 3.15 표면 검사 서브탭 & 외장 저장장치 논블로킹 파이프라인 (`src/App.tsx`, `src-tauri/src/main.rs`)
- 표면 검사 UI를 `실시간 검사 진행 및 텔레메트리` / `검사 설정 및 세부 옵션` 서브탭으로 분리해 실시간 진행 상태와 섹터 맵의 즉시 가시성을 확보했습니다.
- 백엔드 드라이브 열거 및 텔레메트리 커맨드를 `spawn_blocking`·Singleflight·TTL 캐시·외장 버스 고속 스킵(`is_external_or_flash`)으로 전환해 외장 저장장치 인식 시 프리징을 제거했습니다.

### 3.16 삭제 파일·파티션 복구 고도화 엔진 (`src/utils/recoveryEnhancements.ts`, `src/utils/partitionEnhancements.ts`, `src/components/PartitionRecoveryWorkbench.tsx`)
- `recoveryEnhancements.ts`: `ScanPauseController` 협력형 일시정지/재개/부분 완료, 스트리밍 직접 추출(`writeRecoveryFileChunkToDirNative`/`showSaveFilePicker`), 정규식·크기·시각 필터 및 중복 제거, `$Recycle.Bin` `$I/$R` 상관 분석, 4축 A~F 복구 확률 등급·안전 프리셋, 다중 포맷(ZIP CD/EXIF/PDF/텍스트) 미리보기 및 `0x00` 손상 패딩 감사.
- `partitionEnhancements.ts` & `PartitionRecoveryWorkbench.tsx`: 전체 디스크 VBR·백업 GPT 스캔, 손상 GPT 헤더·배열 IEEE 802.3 CRC32 자동 복원, `NTFS`/`ext4`/`exFAT`/`FAT32`/`XFS` 슈퍼블록 탐지, 가중 구간 최적 DP(`solveOptimalPartitionLayout`)·LBA 충돌 바·A~F 등급 산정, 원시 LBA 백업/Diff/안전 패치/롤백 및 파티션 내부 파일 즉시 탐색 연동을 제공합니다.

### 3.17 정밀 표면 검사 & 전면 100% 순차 스위프 엔진 (`src/utils/nativeDriveEngine.ts`, `src/utils/drivePresets.ts`, `src/components/LbaGraphView.tsx`, `src/components/SectorGrid.tsx`)
- `표준 1점`·`정밀 3점 교차`·`초정밀 5점+CRC32` 표본 샘플링과 Zero-Skip **`전면 100% 순차 (full_surface)`** 연속 스위프(2MB 윈도우)를 제공하며, 실제 물리 판독 커버리지(`%`) 및 예상 소요시간(`estimateSurfaceCoverageMetrics`)을 실시간 산출합니다.
- 매체별/사용자 지정 지연 임계치, 이상 섹터 다중 재시도(`confirmed`/`transient_spike`/`crc_mismatch`), Double-Read CRC32 검증, 5단계 이진 분할 LBA 드릴다운(`pinpointedLba`), 블록 온디맨드 정밀 재검사, 최대 20,000 블록 해상도/`1x` 매크로 셀 집계 및 정밀 LBA·MBR/GPT 파티션 경계 지정을 지원합니다.

### 3.18 S.M.A.R.T. 제조사·모델 정규식 DB & 48비트 Raw 디코더 (`src/utils/smartDriveDatabase.ts`, `src/utils/smartAttributeCatalog.ts`)
- 공개 **`smartmontools/drivedb.h`** 모델/펌웨어 정규식 프리셋(Samsung DC/Consumer/SpinPoint, SandForce SF-2281, Kingston Phison, Silicon Motion SM225x, Crucial/Micron, Intel/Solidigm, Toshiba HK4R `32MiB`, SK hynix, Seagate HDD/SSD, WD/SanDisk)과 **`check_smartdb.json`** 평가 기준(`VALUE` vs `RAW_VALUE`)을 통합했습니다.
- `사용자 지정 별칭` → `모델 정규식 규칙` → `제조사 기본 오버라이드` → `표준 ATA DB(75+ ID)` 순으로 속성을 판별하며, 48비트 Hex 바이트 분해, 단위 환산(`°C`, `GiB/TiB`, `32MiB`, `512B LBA`, Seagate `Hi16/Lo32`), 시리얼 마스킹 JSON 기여 내보내기를 제공합니다 ([상세 명세서](SMART_Vendor_Database_Specification.md)).

### 3.19 통합 SI 십진법 속도 & 적응형 다중요소 ETA 엔진 (`src/utils/scanSpeedAndEta.ts`, `src/utils/recovery/*`)
- 표면 검사 텔레메트리와 동일한 **SI 십진법(`1 MB/s = 1,000,000 B/s`)** 기반 `computeSiThroughputMbSec` 및 가중 조화/실측 바이트-시간 합산기 `computeWeightedThroughputMbSec`를 삭제·파티션·카빙·LBA 추적·ddrescue 클론·병렬 드라이브 스캔·복구 마법사에 일괄 적용했습니다.
- `AdaptiveScanProgressTracker`는 일시정지/대기 시간(`pauseGapThresholdMs`)을 자동 제외하고 단기 EWMA + 중기 슬라이딩 윈도우·바이트/단계 보정 ETA를 결합해 진행률·속도 변동이 큰 작업에서도 안정적인 남은 시간을 제공합니다.

### 3.20 WinPE 스탠드얼론 · Full All-in-One 에디션 · 초경량 Lite & 데스크톱 실기능 보강 (`src-tauri/src/main.rs`, `src/native/rust/`, `src/native/winpe-lite/`, `build-winpe-lite.bat`, `scripts/package-winpe.mjs`)
- **Full WinPE WebView2 & Full All-in-One 에디션(Mode 4)**: `HKLM\SYSTEM\CurrentControlSet\Control\MiniNT` 및 `X:\` 감지로 WinPE를 식별하고 Fixed Version WebView2(`--no-sandbox --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`)·쓰기 가능한 `WebView2Data`·Explorer 미실행 트레이 바이패스를 적용합니다. `DiskBadSectorScanner-WinPE-Full-AllInOne-v4.9.4-x64.zip`은 Full WebView2-First 런처(`Start_DiskSentinel_WinPE_Full.cmd`), 번들 `WebView2Runtime`, MSVC 런타임, 6종 정적 CRT DLL, `WinPE_Lite` 자동 폴백 및 `Inject_WinPE_BootWim.ps1 -Edition FullAllInOne`(512MB scratch + 호스트 `mfplat.dll`/`d3d11.dll` System32 브릿지)을 통합해 WinPE에서도 데스크톱 전체 기능을 실행합니다.
- **데스크톱 실기능 및 순수 Rust 폴백 완결성**: `src/native/rust/src/lib.rs`에 NVMe Admin Self-Test(`0x14` + Log Page `0x06`)와 ATA Security Erase(`0xF1->0xF3->0xF4` + `0xF6` 롤백)를 내장하고, `src-tauri/src/main.rs`는 `DiskSentinelDeepRecover.dll` 미배치 시 순수 Rust `DeepRecover` IPC 폴백(`rust-ipc-fallback`, NTFS `$MFT Resident` 인메모리 캐시 + 비정렬/`>2 TiB` `DiskSpans` 가드), Win32 대화상자 활성 오너 HWND(`get_active_dialog_owner_hwnd`), WinRT Toast + 6s NotifyIcon 폴백 및 백그라운드 `Tray Guardian` 상시 감시 스레드(`spawn_background_tray_guardian_monitor`)를 제공합니다.
- **초경량 Pure-Rust WinPE Lite GUI (`DiskBadSectorScanner_WinPE_Lite.exe`, 목표 4~8 MB)**: WebView2 및 GPU 드라이버(OpenGL/DirectX) 없이 동작하도록 `src/native/winpe-lite/`에 `egui 0.29` 순수 CPU 소프트웨어 래스터라이저(`sw_rasterizer.rs`)와 Win32 `HWND` + `StretchDIBits` 호스트(`win32_host.rs`)를 구현했으며, `ui.rs`에 3종 복구 서브탭(`삭제/카빙 복구` · `LBA 파일 역추적` · `전문가 비트 카빙`), 취소 가능한 진행률 바, 필터/9컬럼 테이블, 2열 미리보기 서랍, BitLocker/LUKS 상태 연동 및 표면검사 지도 LBA 추적 바로가기를 탑재했습니다.
- **공유 순수 Rust 코어(`src/native/rust/src/`)**: `speed_eta.rs`(SI 속도/일시정지 배제 ETA), `smart_db.rs`(13-계열 제조사 정규식 & 48비트 디코더), `volume_crypto.rs`(FIPS 197 AES/XTS/CBC/CCM BitLocker & LUKS v1/v2 휘발성 오버레이), `recovery_core.rs`(32-드라이브 탐색·50k LBA 검사·NTFS `$MFTMirr`/`$I30`/`$UsnJrnl`/`$LogFile`/`$Recycle.Bin`/`$Bitmap`·FAT32/exFAT/ext4 JBD2 깊이별 삭제 복구·28-시그니처 카빙·`trace_lba_owners`·`parse_hex_stream`/`inspect_carve_buffer_bytes`·`read_recovered_item_preview`·`0x00` 패딩/계층 추출·MBR/GPT 복원·3-Pass `ddrescue`·소프트 수복·NIST 소거 + 선택적 6-DLL 가속기)를 내장하며, WinPE 모드에서는 부팅 매체(`X:`)만 쓰기/소거/Tier-2 보호하고 오프라인 OS 디스크(`PhysicalDrive0`/`C:`)를 정상 해제합니다.

---

## 4. 빌드 및 배포 자동화 파이프라인

- **`build-dll.bat`**: MSVC (`cl.exe`) 및 MinGW (`g++.exe`)를 자동 감지하여 `DiskSentinelNativeCore.dll`, `DiskSentinelForensics.dll`, `DiskSentinelPredictive.dll`, `DiskSentinelRecovery.dll`, `DiskSentinelDeepRecover.dll`, `DiskSentinelIntegrity.dll` 6종을 원클릭 동시 빌드(`--winpe` 정적 CRT `/MT`·`-static` 지원).
- **`build.bat`**: Vite 기반 웹 애플리케이션 프로덕션 패키징 및 Inno Setup 공식 인스톨러(`Output\DiskBadSectorScanner_Setup_v4.9.4.exe`) 자동 생성.
- **`build-winpe-lite.bat` & `build-winpe.bat` & `scripts/package-winpe.mjs`**: Mode 1(단일 무의존 Lite EXE), Mode 2(Lite EXE + 정적 CRT 6-DLL), Mode 3(Dual Lite-First + Full 공존), **Mode 4(Full All-in-One WinPE: `DiskBadSectorScanner_WinPE.exe` Full-First + Fixed `WebView2Runtime` + MSVC CRT + 6종 정적 CRT DLL + Lite 폴백)**, 통합 런처 및 DISM `-Edition Full|LiteSingle|LiteDll|Both|FullAllInOne` `boot.wim` 주입 스크립트(`Inject_WinPE_BootWim.ps1`) 일괄 스테이징.
- **`setup.iss`**: Inno Setup 전용 무인 설치(`/VERYSILENT`), 폴더 풀림 개별 파일 설치, 기존 설치본 감지/덮어쓰기 질의, 6종 네이티브 바이너리 배포 및 Windows 방화벽 규칙 자동 등록.
- **`.github/workflows/tauri-desktop.yml`**: Windows MSVC x64 환경에서 Microsoft Edge WebView2 Fixed Runtime을 자동 확보·검증하고 6종 `/MD` 및 `/MT` 순수 창작 DLL을 컴파일·스테이징한 뒤 Tauri v2 데스크톱 실행 파일(`--no-bundle`)과 필수 **4종 릴리스 패키지**만 생성·배포합니다: **공식 Inno Setup 인스톨러(`DiskBadSectorScanner_Setup_v4.9.4.exe`)**, **데스크톱 포터블 ZIP(`DiskBadSectorScanner-Desktop-Portable-v4.9.4-x64.zip`)**, **WinPE 전체 기능 올인원(`DiskBadSectorScanner-WinPE-Full-AllInOne-v4.9.4-x64.zip`)**, **WinPE 초경량(`DiskBadSectorScanner-WinPE-Lite-v4.9.4-x64.zip`)**.
- **`git-push-auto.bat`**: 민감 정보 및 임시 파일을 자동 필터링하고 필수 소스만 GitHub에 안전 반영.
