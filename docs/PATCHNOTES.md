# Disk Bad Sector Scanner (디스크 배드섹터 검사기) - Patch Notes & Versions

All notable changes to this project will be documented in this file. This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (MAJOR.MINOR.PATCH).

---

## [v5.1.0] - 2026-12-31
### Native Tauri IPC Parity, Top TS UI Modal Splits, Recovery Flow Refinements & Audit Fixes
- **6종 v5 Tauri Rust IPC 브릿지 연결 (`src/utils/nativeEngine/v5ParityBridges.ts`, `src/utils/nativeDriveEngine.ts`)**:
  - `v5_inspect_virtual_container`, `v5_inspect_multi_os_fs`, `v5_auto_detect_raid`, `v5_validate_forensic_container`, `v5_repair_media_container`, `v5_argon2_derive_hex` 6종을 Tauri 데스크톱 환경에서 우선 호출하고, 비-Tauri/실패 시 인라인 Web Worker 및 순수 TS 패리티 엔진으로 자동 폴백하도록 배선.
  - `workerPool.ts`(`runArgon2InWorker`, `validateContainerInWorker`, `repairMediaInWorker`), `imageContainers.ts`(`inspectVirtualContainerNative`), `raidReconstructor.ts`(`autoDetectRaidGeometry`), `deletedFilesScanner.ts` 실사용 경로에 통합.
- **대형 TS UI 모달 2종 모듈 분할 (`< 2,000 lines`)**:
  - `UserRecoveryWizardModal.tsx` → `WizardModalHeader.tsx`, `WizardStep4Workbench.tsx`, `WizardSecondaryModals.tsx` 분리 (기존 `src-tauri/src/main.rs`는 범위 외로 미분할).
  - `LbaImageClonerModal.tsx` → `ClonerCheckpointBanner.tsx`, `ClonerPipelineDashboard.tsx`, `ClonerFooterControls.tsx` 분리.
- **복구 흐름 UX 개선 (레이아웃 유지)**:
  - `WizardModalHeader.tsx`에 실제 활성 엔진 배지(`Rust Native v5.1` / `Web Worker v5.1` / `TS Parity v5.1`) 표시.
  - `WizardStep4PreviewPane.tsx`의 정밀 컨테이너 검증을 비동기 `validateContainerInWorker`로 전환하고, 구조 복구 저장 시 진행 상태 및 인라인 결과 피드백(`repairFeedback`) 표시.
  - `RaidReconstructorPanel.tsx`에 자동 탐색 결과 엔진 안내(`[Rust Native v5.1]` / `[TS Parity v5.1]`) 추가.
- **Audit Pass 3 결함 수정 & 검증**:
  - 비-raw 가상 컨테이너/0바이트 RAID 백킹 파일 OPFS 플러시 가드(`browserImageMount.ts`), `tauriIoBridges.ts`의 `virtualSizeBytes` 우선 참조 및 zero-size/쓰기 실패 가드, 중단된 배드섹터 복구 `'partial'` 판정(`badSectorRepairEngine.ts`), 네이티브 스트리밍 내보내기 실패 시 즉시 `fileAbort.abort()`(`useWizardExportAndDocuments.ts`) 반영.
  - `tests/v51NativeParityAndSplit.test.ts` 신설 및 전체 매니페스트·네이티브 헤더·테스트·문서 **`v5.1.0`** 동기화. (Windows 전용 Rust/C++/Inno Setup 바이너리는 Linux 샌드박스 환경 제약으로 미컴파일)

## [v5.0.0] - 2026-12-31
### Stability, Speed, Inline Web Workers, Pure-Rust WinPE Parity, Modular Splits & Benchmarks
- **취소 가능한 인라인 Web Worker 오프로딩 (`src/workers/{workerProtocol,crypto.worker,carveForensic.worker,containerRaid.worker}.ts`, `src/utils/workerPool.ts`)**:
  - Argon2id/Argon2i, XTS 복호화, SHA-256 단일/배치 중복 제거, 시그니처 카빙, PNG/JPEG/MP4 구조 검증·복구, Deflate/Gzip 스트림 압축 해제, 열화 RAID 5 XOR 패리티 재구성을 동적 `?worker&inline` 기반 워커로 오프로딩 (Vite 단일 파일 번들 및 Node headless 테스트 자동 폴백 동시 호환).
  - `AbortSignal` + 60ms 강제 `terminate()` 지원 및 `VolumeUnlockModal` 복호화 진행 중 **즉시 취소** 버튼(`terminateAllWorkers`) 배선.
- **순수 Rust & Tauri IPC v5.0 엔진 패리티 (`src/native/rust/src/{containers,raid,multi_os_fs,argon2_pure,forensic_audit}.rs`, `src-tauri/src/v5_parity_commands.rs`)**:
  - VHD/VHDX/VMDK Sparse/QCOW2/EnCase E01 컨테이너 레이아웃 헬퍼(`try_open_*_layout`) 정리 및 중복 제거.
  - RAID 0/1/5(LS/LA/RS/RA)/JBOD + 열화 XOR 및 Row 0 XOR/BPB/Chunk 1 자동 탐지(`raid.rs`), XFS/APFS/HFS+/HFSX/Btrfs 슈퍼블록·마커 스캐너(`multi_os_fs.rs`), 순수 Rust RFC 7693 BLAKE2b & RFC 9106 Argon2d/i/id(512 MiB 캡, row/column BlaMka 라운드 및 주소 슬롯 인덱싱 정합성 교정, 메모리 제로화)(`argon2_pure.rs`), CRC32 IEEE/PNG/JPEG EOI/MP4 Fast-Start(`stco`/`co64`)/수식 안전 CSV(`forensic_audit.rs`) 추가.
  - `src-tauri/src/v5_parity_commands.rs`에 6종 비동기 `spawn_blocking` IPC 핸들러 분리 및 `E0716` 임시 참조 버로우 수정 후 `src-tauri/src/main.rs` 등록.
- **대형 TypeScript 모듈 DAG 분해 (100% 재수출 호환)**:
  - `src/utils/recoveryEnhancements.ts` → `recoveryEnhancements/{pauseAndRecycle,gradingAndDedup,previewAndDamage,originalNames}.ts`
  - `src/utils/volumeCryptoDecryptor.ts` → `volumeCrypto/{cryptoPrimitives,bitlockerEngine,luksEngine,veracryptAndScanner}.ts`
  - `src/utils/smartAttributeCatalog.ts` → `smartCatalog/smartDefinitions.ts` 분리 및 재수출.
- **결정론적 디스크 이미지 스트레스 벤치마크 (`scripts/benchmark-recovery.ts`, `npm run benchmark`) & 검증**:
  - 실측 기준(Linux sandbox, Node.js): VHD Fixed Read `167.5 MB/s` (p95 `0.60 ms`), RAID 5 XOR `292.2 MB/s`, Signature Carve(16 MiB) `431.9 MB/s` (`64/64`), Argon2id(`t=2, m=8 MiB`) `411 ms` (abort `0.16 ms`), SHA-256 Batch Dedup(4 MiB) `67.2 MB/s`, JPG+MP4 Repair `1.68 ms`, Peak RSS `233.41 MiB`.
  - `tests/v5WorkersAndParity.test.ts` 신설 및 14개 CI 패리티 대상·`package-lock.json`·6종 C++ DLL·Rust/WinPE Lite·빌드/패키징 스크립트·테스트·`README.md`·활성 `docs/*` **`v5.0.0`**(`2026-12-31`) 동기화. (Windows 전용 Rust/C++/Inno Setup 바이너리는 Linux 샌드박스 환경 제약으로 미컴파일)

## [v4.9.4] - 2026-12-30
### Added, Hardened & Audited (Virtual Containers, Multi-OS FS, Software RAID, Argon2id/VeraCrypt, Forensic Repair & Deep Self-Reflection Fixes)
- **5종 가상 디스크 · 포렌식 이미지 컨테이너 네이티브 마운트 (`src/utils/imageContainers.ts`, `src/utils/browserImageMount.ts`)**:
  - Fixed/Dynamic **Microsoft VHD**, **VHDX**(Region Table·Metadata·BAT State 6 매핑), **VMware VMDK Sparse**(비압축 + Deflate 스트림 최적화 그레인 마커), **QEMU QCOW2**(L1/L2 + Deflate 클러스터), **EnCase EWF E01**(`volume`/`sectors`/`table` zlib 청크) 지원.
  - 자아성찰 테스트 중 발견된 Web Streams `DecompressionStream` 백프레셔 데드락을 `Blob.stream().pipeThrough(...).arrayBuffer()` 병렬 드레인 패턴으로 해소하고, E01 마지막 압축 청크가 인접 `table` 헤더까지 초과 판독하던 경계 결함(`sectorsEndOffset`/`entry.sizeHint`)을 수정.
- **4종 멀티 OS 파일시스템 스캐너 확장 (`src/utils/recovery/deletedFiles/{hfsPlusScanner,xfsScanner,apfsScanner,btrfsScanner}.ts`, `recoveryMediaIo.ts`)**:
  - Apple **HFS+/HFSX**(`.Trashes` 및 Catalog B-Tree), **Linux XFS**(`XFSB`/삭제 inode BMBT 익스텐트), 비암호화 **Apple APFS**(`NXSB`/OMAP/Volume FS B-Tree 부모 경로 트리 추적), **Linux Btrfs**(`_BHRfS_M`/SysChunk/Root Tree 인라인·익스텐트) 구현 및 `readU64Be` 익스포트·`RecoveredFileArtifact` 스키마(`collisionState`, `entryStatus: 'existing' | 'deleted'`, `StreamingExtractionResult`) 정합성 교정.
- **소프트웨어 RAID 재구성 & 자동 순서/스트라이프 탐지 (`src/utils/raidReconstructor.ts`, `src/components/RaidReconstructorPanel.tsx`)**:
  - **RAID 0 / RAID 1 / RAID 5(LS·LA·RS·RA) + 단일 결손 디스크 실시간 XOR 패리티 복원 / JBOD** 가상 디스크 마운트(`{ kind: 'tauri_drive', drive }`) 및 워크벤치 연동.
  - `autoDetectRaidGeometry`에 Row 0 XOR 패리티 일관성 검증, NTFS/FAT32/exFAT BPB 점프·섹터 크기 점수화 및 `Chunk 1` 구조적 데이터·`0x55AA` XOR 블리드 감점을 추가해 디스크 순열과 스트라이프 크기를 정확히 판별.
- **순수 TS RFC 9106 Argon2id/Argon2i · LUKS2 Argon2id · VeraCrypt 복호화 (`src/utils/argon2Pure.ts`, `src/utils/volumeCryptoDecryptor.ts`)**:
  - RFC 9106 §5.1–§5.3 테스트 벡터와 비트 단위 일치하는 순수 TypeScript Blake2b + Argon2d/Argon2i/Argon2id 구현 및 LUKS2 JSON 키슬롯(Argon2id/Argon2i) + VeraCrypt 512B 헤더(PBKDF2-SHA256/SHA512, PIM, AES/Serpent/Twofish XTS-256) 휘발성 복호화 오버레이 통합.
- **포렌식 무결성 감사 · SHA-256 중복 제거 · 손상 미디어 원클릭 구조 복구 (`src/utils/forensicAudit.ts`, `WizardStep4PreviewPane.tsx`, `wizardStep4Export.ts`, `useWizardExportAndDocuments.ts`)**:
  - PNG 청크 CRC32 검증, 단편화/헤더 손상 **MP4/MOV(`moov` `stco` + 64비트 `co64` 정밀 `mdatDelta` 보정)** 및 **JPEG(DHT 테이블 삽입 + `0xFFD9` EOI 종단)** 구조 검증·복구 엔진을 Step 4 미리보기 창의 실시간 SHA-256 계산 및 **`구조 복구 저장`** 원클릭 다운로드 버튼과 ZIP 매니페스트 `sha256Hex` 필드에 직접 배선.
- **자아성찰 심층 감사 데드코드 제거 & 15종 바이너리 테스트 스위트 (`tests/advancedRecoveryAndContainers.test.ts`, `docs/*`, 전 계층 `v4.9.4`)**:
  - 고아 모달 `ParallelDriveScanModal.tsx`·`VendorDiagnosticsModal.tsx` 삭제, `ErrorLogsView.tsx`(`onOpenHardwareTool`)·`FleetOverviewDashboard.tsx`(`onOpenParallelScan`) dead props 제거 및 `HelpGuideModal.tsx` `'제조사 진단'` → `'하드웨어 정밀 스펙'` 라벨 정렬.
  - 15개 바이너리 픽스처 통합 테스트(`tests/advancedRecoveryAndContainers.test.ts`) 신설, `tsc --noUnusedLocals --noUnusedParameters` 0오류 및 전 매니페스트·6종 C++ DLL·Rust/WinPE Lite·스크립트·CI·테스트·`docs/*`(archive 제외)·`README.md` **`v4.9.4`**(`2026-12-30`) 동기화.

## [v4.9.3] - 2026-12-29
### Added & Improved (Original Filename & Directory Path Recovery Maximization)
- **컨테이너 · 저널 · 테일러 기반 원본 파일명/제목 복원 확장 (`src/utils/recoveryEnhancements.ts`, `signatureCarver.ts`, `deletedFilesScanner.ts`)**:
  - `enrichRecoveredArtifactOriginalNames`에 파일 끝(tail) 탐색 콜백(`readTailBytes`)·`byStartLba` 인덱스·`.bin`/무확장자/대문자 DOS 8.3(`isPureUpperDos83Name` → 동일 확장자·접두어 보존 롱네임 승격)·대소문자 무관 FAT32 `0xE5` 망글링(`_eport.pdf`) 정규화를 추가하고 바이너리 검사 한도를 `600`건으로 확대.
  - `parseZipCentralDirectoryPreview`의 끝단(`tailBytes`) EOCD/Central Directory(`PK\x01\x02`) 파싱 지원(64KB 이상 ZIP/OOXML 지원), Web Streams `DecompressionStream('deflate-raw')` 기반 OOXML `docProps/core.xml` / ODF `meta.xml` 압축 해제 추출(`extractAsyncContainerOriginalFilename`), PDF EOF 트레일러 & UTF-16BE Hex(`<FEFF...>`) & 8진 이스케이프, TAR `ustar` 루트 엔트리명, OLE2(`.doc`/`.xls`/`.ppt`/`.hwp`) `SummaryInformation` PID 2 제목, FLAC/OGG Vorbis `TITLE=`, EML MIME Base64 `Subject:`, MP3 ID3v1 tail `TAG`, MP4 `©nam` tail, JPEG/WEBP XMP `<dc:title>` 추출을 구현.
- **4대 파일시스템 & 네이티브 엔진 원본 파일명·경로 복원 강화 (`fat32Scanner.ts`, `exfatScanner.ts`, `ext4Scanner.ts`, `ntfsScanner.ts`, `DiskSentinelDeepRecover.cpp`, `recovery_core.rs`)**:
  - **FAT32**: Short 8.3 `NTRes`(`0x08` 파일명 / `0x10` 확장자 소문자 비트) 및 `0x05`→`0xE5` 리드 바이트 복원, 카테고리 필터(`photos`/`videos` 등) 무관 `$I*`/`_I*` 파싱 및 `$R*`/`_R*` 보존.
  - **exFAT**: 삭제된(`0x05`) 하위 폴더의 강제 `__Deleted_` 접두어 제거로 원본 폴더 경로 유지, 카테고리 필터 무관 `$I`/`$R` 상관 매칭 및 힌트 등록.
  - **ext4**: 멀티 블록 디렉토리 익스텐트 전체 블록(`runBlks`) 탐색으로 블록 0 이후 파일명 누락 해결, 슬랙 엔트리가 현존 파일명을 덮어쓰지 않도록 보호, JBD2 저널 내 삭제 디렉토리/`sizeHi`/직접 블록 지원 강화.
  - **NTFS**: `$UsnJrnl:$J` `USN_RECORD_V3` 디코딩 추가(TypeScript 및 Rust `recovery_core.rs` V3 오프셋 교정), `$LogFile` `RCRD` `pRefLo` 부모 폴더 경로 역추적, 고아 경로(`isOrphan`) 대상 `$I30`/`$UsnJrnl` 부모 경로 보완.
  - **테스트·문서·전 계층 `v4.9.3` 동기화**: `tests/recoveryOriginalFilenames.test.ts` 신설(7종 유닛/바이너리 디스크 이미지 통합 테스트) 및 전 매니페스트·6종 C++ DLL·Rust/WinPE Lite·빌드/패키징 스크립트·CI·테스트·`docs/*`(archive 제외)·`README.md` **`v4.9.3`** 동기화.

## [v4.9.2] - 2026-12-29
### Fixed & Synchronized (Self-Reflection Deep Audit, Docs Path Verification & Version Parity)
- **읽기 전용 벤치마크 정직화 & UI 레이블 교정**:
  - `src/utils/nativeDriveEngine.ts` (`measureNativeDriveIoBenchmark`): 브라우저 마운트 이미지(`File.slice()` / OPFS) 실측 시 읽기 속도로부터 쓰기 속도를 임의 추정(`readMbSec * 0.85`)하던 결함을 수정해 Tauri 물리 디스크 경로와 동일하게 `benchmarkWriteMbSec: null`을 반환하도록 정직화.
  - `src/components/DiskHardwareDetailsModal.tsx`: 실제 매체별 가변 버스트 읽기 동작에 맞춰 고정 `64KB` 표기 및 `4KB 랜덤 블록 레이턴시` / `추정 IOPS` 문구를 `실제 디스크 매체별 LBA 버스트 읽기` · `LBA 버스트 평균 레이턴시` · `버스트 기준 req/s`로 교정.
  - `src/utils/reportGenerator.ts`: `buildHtmlReportDocument`에 잔존하던 예측 S.M.A.R.T. 고장 확률 JSDoc 주석을 실제 펌웨어/표면 오류 요약 내용으로 정비.
- **문서 실경로 검증 및 전 계층 `v4.9.2` (`2026-12-29`) 버전 동기화**:
  - `docs/MODULES.md`: 미존재 파일 경로(`nativeHostDrive.ts`, `UpdateNotificationModal.tsx`)를 실제 파일(`nativeDriveEngine.ts` · `nativeEngine/*` · `browserImageMount.ts`, `UpdateModal.tsx`)로 교정하고, `DiskSentinelIntegrity.dll` 순번(`제6 순수 창작 라이브러리`) 및 모듈별 실제 라인 수를 최신화.
  - `docs/Native_EXE_Packaging_Guide.md`: Rust Host Binary 경로를 실제 `src/native/rust/src/main.rs`로 교정.
  - `README.md`, `docs/*`(archive 제외), 14개 CI 패리티 대상, `package-lock.json`, 6종 C++ DLL, `recovery_core.rs`, TS 브리지, 빌드/패키징 스크립트, CI 워크플로 및 회귀 테스트(`tests/*`)를 **`v4.9.2`**(`2026-12-29`)로 일괄 동기화.

## [v4.9.1] - 2026-12-29
### Cleanup & Self-Reflection Deep Audit Fixes
- **저가치·실제 미적용 기능 완전 제거**:
  - **고정 상수 수명 예측 UI/유틸/리포트 정리**: `smartFailureForecast.ts`, `wearRegressionEngine.ts`, `WearRegressionTtfChart.tsx`, `ForecastRiskThresholdCard.tsx`, `PredictivePrognosticsPanel.tsx` 및 리포트(PDF/HTML/CSV)·플릿 비교 컬럼에서 참고용 고정 상수 Weibull/Arrhenius/Wear TTF 예측을 제거. (`DiskSentinelPredictive.dll` C ABI는 하위 호환 보존)
  - **무음 오디오 설정 & 호환용 구형 모듈 제거**: `audio.ts`(`soundManager`) 및 `OptionsModal` 내 무동작 볼륨 슬라이더/테스트 버튼, 구형 `SmartRemapModal.tsx`, `DiskBenchmarkProfilerModal.tsx`, `VendorDiagnosticsModal` 미사용 `all_vendors` 탭, `ExternalDeviceModal` 파괴적 `tier2_prng` 쓰기 UI 트리거, `SanitizeTrimModal` 메모리 전용 NIST 자가 검증 폴백을 완전히 제거.
- **자아성찰(Self-Reflection) 심층 감사 오류 수정**:
  - **엄격 타입 체크(`tsc --noUnusedLocals --noUnusedParameters`) 0건 달성**: 전 컴포넌트/훅/복구 유틸에 잔존하던 미사용 import·지역 변수(`hasWarnInBatch` 등)·dead props(`HealthSummaryDashboard`, `SurfaceScanWorkspace`, `App.tsx`)를 전면 정리.
  - **미배선 UI 액션 & 잘못된 라우팅/툴팁 수정**:
    - `HighRiskSectorClusterWidget`: 미사용 `onSelectLba` prop을 각 클러스터 카드의 **`지도 보기`** 퀵점프 버튼으로 실제 배선.
    - `HelpGuideModal`: 미사용 `onOpenVendorDiagnostics` prop을 상단 **`제조사 진단`** 퀵점프 버튼으로 실제 배선.
    - `HardwareToolsWorkbench`: 삭제된 `'remap'` fallback 제거(`onOpenRemapModal` 직접 전달), `recoveryUiMode.ts` 목록 정리 및 Read-Only 잠금 툴팁 문구 교정.
    - `OptionsModal` · `WizardStep1Scenario` · `AboutModal`: 삭제된 오디오 문구 정리, 복구 vs 하드웨어 유지보수 워크벤치 위치 안내 교정, 릴리스 필수 4종 패키지 명시.
- **문서 및 전 계층 `v4.9.1` (`2026-12-29`) 버전 정합성 동기화**:
  - `README.md`, `docs/*`(archive 제외), 매니페스트, Rust/WinPE Lite 크레이트, 6종 C++ DLL, 런처, TS 브리지, 빌드 스크립트, CI 워크플로 및 단위 테스트를 `v4.9.1`로 일괄 정렬.

## [v4.9.0] - 2026-12-28
### Added & Improved (Everyday UX Clarity & Guided Safety Workflows)
- **전 앱 사용자 친화적 디스크명 일관 적용 (`src/utils/recoveryDisplayLabels.ts`)**:
  - `DriveActionVerdictCard`, `ScanCompletionSummaryModal`, `LbaImageClonerModal`, `LbaFileTracerModal`, `BadSectorRepairPanel`, `FleetOverviewDashboard`, `HistoryAndComparison`, `ReportModal` 전반에 `formatFriendlyDiskLabel` 기반의 읽기 쉬운 디스크명과 기술 경로(`detail`) 툴팁을 통일 적용.
- **검사 완료 후 원클릭 권장 다음 단계 안내 (`src/utils/postScanGuidance.ts`, `src/components/ScanCompletionSummaryModal.tsx`, `src/components/AppModals.tsx`, `src/App.tsx`)**:
  - `buildPostScanNextSteps` 순수 헬퍼로 배드섹터 발견·지연 구간 주의·정상 완료 3단계를 구분하고, 배드섹터 발견 시 **1. 안전 복제·백업 먼저 하기**(`onOpenClonerFromSummary`)를 최우선 원클릭 액션으로 배치(LBA 역추적 `badLbaList` 연결 포함).
- **수복 전 복제·백업 3단계 안전 가이드 (`src/components/shared/CloneBeforeRepairGate.tsx`, `src/components/BadSectorRepairPanel.tsx`)**:
  - `evaluateCloneBeforeRepairReadiness` 및 `describeStorageReallocCaveat`를 신설해 파괴적 제로필/2패스 재할당 선택 시 **1단계 복제기 바로 실행**, **2단계 저장장치 유형별(CMR HDD/SMR/SSD/NVMe/USB 브릿지) 재할당 한계 확인**, **3단계 쓰기 잠금 해제·확인 문구** 체크리스트를 제공.
- **복구 결과 스마트 중복·잡파일 필터링 (`src/utils/recoveryEnhancements.ts`, `src/utils/wizardStep4Export.ts`, `SimpleExplorerFileView.tsx`, `WizardStep4Toolbar.tsx`, `UserRecoveryWizardModal.tsx`)**:
  - `identifyDuplicateArtifactIds`(CRC32+크기 · `startLba`+크기 · 비일반 파일명+크기 Union-Find 클러스터링 후 최고 등급·비카빙·무결 원본 보존) 및 `isLowValueSystemNoise`(`pagefile.sys`/`hiberfil.sys`/`swapfile.sys`/`._*`/`*.tmp`/`__macosx`) 확장을 추가.
  - 간편 모드 원클릭 **`중복·잡파일 숨김 (N)`** 버튼과 전문가 모드 **`중복 파일 숨김 (N)`** 체크박스를 연동.
- **전 계층 **`v4.9.0`** 버전 동기화 & 테스트 확장**:
  - 매니페스트(`package.json`, `package-lock.json`, Tauri/Cargo/`app.manifest`), 6종 C++ DLL, Rust/WinPE Lite 크레이트, 런처, TS 브리지, 스크립트, CI 워크플로, `README.md`, 활성 `docs/*`를 **`v4.9.0`**(`2026-12-28`)으로 동기화하고 `tests/v490GuidedUxAndDedup.test.ts`를 신설.

---

## [v4.8.1] - 2026-12-28
### Added & Fixed (Self-Reflection Deep Audit & Version Parity)
- **2026-12-28 삭제파일 복구 결과 사용자 친화적 원본 디스크명 표시 & 심층 감사 오류 수정**:
  - **공용 디스크명 포맷터 (`src/utils/recoveryDisplayLabels.ts`)**: `formatFriendlyDiskLabel`로 내장 드라이브(`D: · Samsung SSD 980 PRO (931GB)`), 외장 USB/SD(`USB · ...`), 로컬 이미지(`backup.img (50MB)`), 오프라인 `.dsscan.json` 대상명을 일관된 읽기 쉬운 이름으로 변환하고 `\\.\PhysicalDriveN` 등 기술 경로는 툴팁(`detail`)으로 분리. 중복 드라이브 문자·중복 용량 표기·원시 `PhysicalDriveN` 폴백·괄호 용량 보존 엣지 케이스까지 정규화.
  - **전 복구 결과 화면·완료 요약·CSV 일괄 적용**: 간편 모드(`SimpleExplorerFileView`), 전문가 모드(`WizardStep4Toolbar`, `WizardStep4FolderTree`, `WizardStep4ArtifactTable`, `WizardStep4PreviewPane`), 복구 완료 요약(`RecoveryCompletionSummaryModal`, 헤더 툴팁 포함), CSV 내보내기(`buildArtifactCsv` `SourceDisk` 열 및 `useWizardExportAndDocuments.sourceDiskName` 단일 원천 연동).
  - **CSV 수식 주입 방어 & 버전 단일화**: `src/utils/wizardStep4Export.ts` `escapeCsvCell`에 `=`, `+`, `-`(비수치), `@`, `\t`, `\r` 접두사 중화 로직을 구현하여 보안 체크리스트와 실제 코드를 일치시킴. `UserRecoveryWizardModal.tsx`의 하드코딩 `fallbackVersion` 2곳을 `PROJECT_INFO.versionNumber`로 단일화하고 `projectInfo.ts` `buildDate`를 `'2026-12-28'`로 갱신.
  - **문서 정합성 & 테스트**: `docs/ROADMAP.md` 내 삭제된 `DllDocsModal.tsx` 이력 주석 보완, `docs/SECURITY_REPORT.md` 4종 릴리스 정책 및 CSV 방어 반영, `tests/recoveryFriendlyDiskLabel.test.ts` 신설·확장.
- **2026-12-28 배포 경량화·저가치 기능 정리·3계층 정합성 정비**:
  - **GitHub Releases 필수 4종 패키지 축소**: `.github/workflows/tauri-desktop.yml`에 `--no-bundle`을 적용하고 중복 WinPE ZIP/개별 EXE 업로드를 제거해 `Setup_v*.exe`, `Desktop-Portable-*-x64.zip`, `WinPE-Full-AllInOne-*-x64.zip`, `WinPE-Lite-v*-x64.zip` 4종만 배포.
  - **Inno Setup 실제 Tauri v2 실행 파일 패치**: `setup.iss` 스테이징 단계에서 레거시 C# 런처 스텁(`DiskSentinelLauncher.cs`) 대신 실제 Tauri v2 `src-tauri/target/release/DiskBadSectorScanner.exe`를 패키징하도록 수정.
  - **저가치/중복 기능 제거**: `DllDocsModal`, `SupportedProductsCatalogModal`, `supportedProductsData`, 단발성 OTel/Prometheus `.prom` 내보내기, 폐기된 레거시 **AAM 음향 제어 UI**를 제거(`aam*` 스키마 필드는 Rust JSON 호환성을 위해 유지).
  - **현실 물리/예측 문구 & C++/Rust/TS 3계층 패리티 정비**: `128KB Erase Block 정렬`·`FTL 우회` 과장 문구, 음향/공진 표현(`DiskSentinelPredictive.cpp`·`src-tauri/src/main.rs`·`predictiveAnalyticsBridge.ts` 3계층 문구 동기화), Weibull/Arrhenius 고정 상수 휴리스틱 안내(UI/차트/플릿/보고서 CSV·PDF·HTML), SMR·SSD·NVMe·USB 브릿지 제로필 물리 재할당 미보장 안내 및 DLL 명세서·`Native_EXE_Packaging_Guide.md`(`Hexa-DLL`, `v4.8.1`) 동기화.
- **USB 쓰기 금지 5계층 진단 및 안전 복구 도구 (`src/utils/usbWriteLockManager.ts`, `src/components/UsbWriteLockPanel.tsx`, `src/components/ExternalDeviceModal.tsx`)**:
  - 샌드박스 환경, OS 디스크 읽기 전용 속성, 레지스트리 `WriteProtect`, 볼륨 dirty 비트, 하드웨어 EOL/물리 스위치의 5계층 원인을 정밀 분류하고 OS/부팅 드라이브 차단 가드와 함께 복구 액션·수동 명령어(`diskpart`/`reg`/`chkdsk`) 가이드를 제공.
- **표면 검사·클론·보고서·마법사·하드웨어 상세 심층 감사 오류 수정**:
  - `src/hooks/useSurfaceScanEngine.ts`: `handleRepairSectors` 수복 후 `buckets` 재계산 및 `selectedBlock` 동기화, 스캔 배치 루프 `catch` 기반 자동 일시정지/체크포인트 저장/경고음/알림(무한 재시도 루프 차단), `handleReprobeBlockPrecision` 드라이브·작업·프로파일 변경 stale 가드 및 `DRILL_ERROR` 예외 처리.
  - `src/components/LbaImageClonerModal.tsx`: 브라우저 이미지 클론 루프 `try/catch/finally`(일시정지/오류 체크포인트 저장 및 실행 상태 복원), Tauri `ddrescue` 시작/일시정지 `try/catch` 및 실패 안내, 제로필 후 `session.updatedAt` 갱신 및 OPFS 영속화.
  - `src/components/ReportModal.tsx`: PDF/HTML/CSV/JSON 내보내기 `try/catch` 및 해제 가능한 `ModalNoticeBanner` 오류 배너 추가.
  - `src/hooks/useWizardExportAndDocuments.ts`: 네이티브 청크/단일 파일 쓰기 및 `recovery_manifest.json`/`damage_audit_report.txt` 반환값 검증으로 실패 파일 목록을 사용자 오류 배너로 명시.
  - `src/hooks/useWizardScanRunner.ts`: `handleProbeScopePartitions` 언마운트/닫힘/대상 전환 stale 응답 차단 가드 추가.
  - `src/components/HistoryAndComparison.tsx`: `computeScanSmartDiffWithVelocity` 비동기 예외 처리(`.catch()`) 추가.
  - `src/components/DiskHardwareDetailsModal.tsx` & `src/utils/nativeEngine/identifyAndFeatures.ts`: 재스캔 성공/실패 배너 톤 분리(`rescanNotice`), `loadIdentifyData` 및 브라우저 마운트 이미지 IDENTIFY 경로 `try/catch` 구조화 오류 반환.
  - `src/hooks/useSectorGridInteractions.ts`: 드래그 직후 클릭 억제 타이머(`suppressClickTimerRef`) 언마운트·재드래그 시 정리.
  - `src/components/VendorDiagnosticsModal.tsx`: `"전제 제조사 DB 탐색"` → `"전체 제조사 DB 탐색"` 오탈자 수정.
- **문서·버전 정합성 완전 동기화 (`v4.8.1`, `2026-12-28`)**:
  - `docs/MODULES.md` 내 잔존하던 과거 버전 표기(`4.7.1`/`4.7.2`)를 현행화하고 USB 쓰기 금지 진단 모듈 및 감사 내역(#23, #24)을 기록.
  - `package.json`, `package-lock.json`, `src/config/projectInfo.ts`(`buildDate: '2026-12-28'`), Tauri/Cargo/app.manifest, 6종 C++ DLL, Rust/WinPE Lite 크레이트, Win32/C# 런처, TS 브리지, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, `.github/workflows/tauri-desktop.yml`, `README.md`, 테스트 및 활성 `docs/*` 전 계층을 **`v4.8.1`** 로 동기화(Zero-Email 검증 통과).

---

## [v4.8.0] - 2026-12-24
### Added & Enhanced
- **`SectorGrid.tsx` 캔버스·휠/팬·미니맵 훅 분리 (`src/hooks/useSectorGridCanvas.ts`, `src/hooks/useSectorGridInteractions.ts`)**:
  - `src/components/SectorGrid.tsx`(**1,977줄 → 1,513줄**)에서 HiDPI `<canvas>` 크기 계산·프레임 렌더링·좌표 히트 테스트(`useSectorGridCanvas`, 267줄)와 포인터 LBA 기준 비수동 휠 줌·2D 드래그 팬·스텝 제어·미니맵 스크러빙(`useSectorGridInteractions`, 367줄)을 독립 훅으로 추출.
- **진단 보고서 Wear TTF 수명 예측 및 펌웨어 오류 요약 통합 (`src/utils/reportDiagnosticsSummary.ts`, `src/components/ReportModal.tsx`, `src/utils/reportGenerator.ts`)**:
  - `buildReportDiagnosticsSummary` 순수 헬퍼를 신설해 저장된 검사 기록·동일 드라이브 S.M.A.R.T. 이력·검출 배드섹터로부터 **마모도 기반 OLS 회귀 수명 예측(Wear TTF)** 과 **펌웨어/표면 오류 코드 집계**를 산출(허위 데이터 미생성).
  - `ReportModal`, A4 **PDF**(Section 7), 독립 **HTML**(전체 `escapeHtml` XSS 방어), UTF-8 BOM **CSV** 4종 보고서에 Wear TTF KPI(현재 마모도·임계치 도달 예상·기울기·R²) 및 펌웨어 심각도별 건수·상위 오류 코드 목록을 일관 표시.
- **`App.tsx` 오케스트레이션 전담 훅 분리 (`src/hooks/useDiskScannerController.ts`) & 심층 감사 수정**:
  - `src/App.tsx`(**1,098줄 → 603줄**, 직접 `useState`/`useEffect`/`useRef` 0건)의 상태·브리지·워크벤치 라우팅·핸들러를 `useDiskScannerController` 훅으로 추출하고 순수 헬퍼(`resolveActiveSessionScanMeta`, `resolveBadBlocksForScanRecord`, `buildCurrentSessionRecord`)를 분리.
  - 심층 감사 결과 `package-lock.json` 루트 버전(`4.7.4` → `4.8.0`), `projectInfo.ts` `buildDate`(`2026-12-24`), `BadSectorRepairPanel.tsx`·`LbaFileTracerModal.tsx`·`nativeDriveEngine.ts` 미사용 임포트(`TS6133`) 및 문서 내 과거 버전 라벨 불일치를 일괄 교정.
- **단위·SSR 테스트 확장 (`tests/sectorGridHooksAndReportSummary.test.ts`, `tests/diskScannerController.test.ts`)**:
  - 보고서 Wear TTF/펌웨어 요약·HTML XSS 이스케이프, `ReportModal`/`SectorGrid` React SSR 스모크, `useDiskScannerController` 순수 헬퍼, `SectorGrid.tsx`/`App.tsx` 라인 상한 및 전 계층 **`v4.8.0`** 동기화·Zero-Email 검증 완료.

---

## [v4.7.9] - 2026-12-22
### Added & Enhanced
- **펌웨어 진단 로그 ↔ 표면검사/복구/수복 원클릭 크로스링크 (`src/components/health/FirmwareDiagnosticLogStream.tsx`, `src/utils/sectorGridViewport.ts`, `src/App.tsx`)**:
  - LBA가 포함된 펌웨어 로그 행에 `Grid`, `Hex`, `Trace`, `Repair` 4종 인스펙터 버튼을 추가해 `SurfaceScanWorkspace`(`focusLbaSignal`), Hex 뷰어, LBA 파일 역추적기, `BadSectorRepairPanel` bounded LBA 범위(`buildRepairRangeForLba`)로 즉시 점프하도록 연동.
- **`LbaFileTracerModal.tsx` 서브패널 3분할 (`src/components/lbaTracer/*`)**:
  - `src/components/LbaFileTracerModal.tsx`(**2,276줄 → 1,800줄**)에서 `LbaFileHeatmapPanel.tsx`, `LbaTraceBulkRepairBanner.tsx`, `LbaTraceExtentTable.tsx`를 추출하고 `tests/firmwareCrossLinksAndLbaTracerSplit.test.ts` 및 **`v4.7.9`** 버전 동기화를 적용.

---

## [v4.7.8] - 2026-12-21
### Added & Enhanced
- **`nativeDriveEngine.ts` 프로브·스캔·IPC 모듈 3분할 (`src/utils/nativeEngine/*`)**:
  - `src/utils/nativeDriveEngine.ts`(**4,091줄 → 1,240줄, -69.7%**)에서 도메인별 3개 모듈(`tauriIoBridges.ts`, `sectorProbeAndRepair.ts`, `precisionScanEngine.ts`)을 분리하고 100% 재수출(re-export)로 기존 호출부·테스트 호환성을 유지.
- **예측 고장 확률 자동 위험 임계치 설정 (`src/utils/smartFailureForecast.ts`, `src/components/settings/ForecastRiskThresholdCard.tsx`, `src/components/OptionsModal.tsx`)**:
  - `ForecastRiskThresholds`(관찰/주의/위험 %, 기울기 경보 %/일, 주의/위험 도달 ETA 일수), 3단계 프리셋(`strict`/`balanced`/`relaxed`), 단조 증가 검증/정규화 및 `localStorage` 영속화를 `OptionsModal` S.M.A.R.T. 임계치 탭과 차트·플릿·보고서 전 경로에 반영.
- **배드섹터 수복/제로필 · 마법사 안전 가이드 · 줌/팬 슬라이더 · 펌웨어 로그 뷰어 · Wear TTF 회귀 차트**:
  - `BadSectorRepairPanel.tsx`(판독 불가 LBA 범위 제로필/재판독 검증), `WizardSafetyGuidePanel.tsx`(단계별 안전 리매핑/파티션 복구 가이드), `sectorGridViewport.ts`·`SectorGridViewportBar.tsx`(연속 로그 줌/팬 슬라이더 및 서브블록 정밀 스트립), `firmwareDiagnosticLogEngine.ts`·`FirmwareDiagnosticLogStream.tsx`(벤더별 펌웨어 오류 로그 스트림 디코더), `wearRegressionEngine.ts`·`WearRegressionTtfChart.tsx`(마모도 OLS 회귀 TTF 차트) 구축 및 단위/SSR 테스트 검증 완료.

---

## [v4.7.7] - 2026-12-21
### Added & Enhanced
- **예측 고장 확률(S.M.A.R.T. Failure Forecast) 플릿·보고서 전면 확장 (`src/utils/smartFailureForecast.ts`, `src/components/FleetOverviewDashboard.tsx`, `src/components/ReportModal.tsx`, `src/utils/reportGenerator.ts`, `src/App.tsx`, `src/components/AppModals.tsx`)**:
  - `buildForecastSummaryFromScanRecord` 공용 헬퍼를 추가해 저장된 검사 기록과 동일 드라이브의 스냅샷/이력만으로 결정론적 예측 요약(`ForecastReportSummary`)을 산출(데이터 부족 시 `null`, 허위 이력 미생성).
  - `FleetOverviewDashboard`에 **`90일 고장 고위험`** KPI 카드와 정렬 가능한 **`90일 예측 위험`** 컬럼(예측 확률, `회귀` 기울기 / `Weibull` 기준선 라벨, 표본·R²·임계치 ETA 툴팁)을 추가하고 고위험 드라이브를 경보 필터(`alerts`)에 포함.
  - `ReportModal`에 **예측 고장 확률 요약** 카드 및 독립 **HTML** 진단서 다운로드 버튼을 추가하고, `exportPdfReport`(Section 6)·`exportCsvReport`·신규 `buildHtmlReportDocument`/`exportHtmlReport`(전체 HTML 이스케이프 적용)에 예측 요약 섹션을 통합.
- **`HealthSummaryDashboard` 패널 모듈 분리 (`src/components/health/*`)**:
  - `src/components/HealthSummaryDashboard.tsx`(**1,831줄 → 376줄, -79.5%**)를 `HealthOverviewCards.tsx`(건강도 게이지·지연 요약·하드웨어 사양), `PredictivePrognosticsPanel.tsx`(Weibull RUL·Arrhenius 열 스트레스·예측 고장 확률 차트), `SmartAttributesTablePanel.tsx`(임계치 알림·자가 진단 러너·48비트 원시 바이트 분해 테이블·별칭 편집) 3개 패널로 분리.
- **단위·XSS·SSR 테스트 확장 & 전 계층 버전(`v4.7.7`) 동기화**:
  - `tests/forecastFleetReportAndHealthSplit.test.ts` 신설: `buildForecastSummaryFromScanRecord` 경계 검증, `buildHtmlReportDocument` 예측 요약 및 XSS 이스케이프 검증, `FleetOverviewDashboard`·`ReportModal`·`HealthSummaryDashboard` React SSR 스모크 테스트, `HealthSummaryDashboard.tsx < 600줄` 모듈화 검사.
  - `tests/desktopAuditFixes.test.ts`의 NVMe Conveyance 가드 검증 경로를 `SmartAttributesTablePanel.tsx`까지 확장.
  - 매니페스트, Rust 크레이트, C++ DLL, Win32/C# 런처, TS 브리지, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, 워크플로(`tauri-desktop.yml`), `README.md` 및 활성 `docs/*`를 **`v4.7.7`**(`2026-12-21`)으로 완전 동기화.

---

## [v4.7.6] - 2026-12-21
### Added & Enhanced
- **삭제 파일 스캐너 파일시스템별 모듈 분리 (`src/utils/recovery/deletedFiles/*`)**:
  - `src/utils/recovery/deletedFilesScanner.ts`(**3,447줄 → 887줄, -74.3%**)를 공용 컨텍스트(`scannerTypes.ts`)와 4개 독립 파일시스템 스캐너로 분할:
    - `ext4Scanner.ts`: Linux ext4 슈퍼블록(`0xEF53`)·아이노드·디렉토리 슬랙·JBD2 저널 스캔.
    - `ntfsScanner.ts`: NTFS `$MFT`·`$I30`·`$UsnJrnl`·`$LogFile`·`$Bitmap` 및 현존 파일 매핑.
    - `fat32Scanner.ts`: FAT32 `0xE5` 삭제 엔트리·LFN 복원 및 클러스터 체인 추적.
    - `exfatScanner.ts`: exFAT `0x85`/`0x05` 엔트리 및 FAT 체인 추적.
- **공용 모달 UX 확대 적용 (`ModalNoticeBanner`, `ModalEmptyState`)**:
  - `ModalNoticeBanner`에 `success` 톤을 추가해 5종(`info`/`warning`/`danger`/`demo`/`success`) 전체 알림 스타일을 단일화.
  - `PartitionRecoveryWorkbench`, `DiskHardwareDetailsModal`, `ReportModal`, `SectorHexPartitionModal`에 일괄 적용해 총 6개 주요 모달/워크벤치의 안내 배너와 빈 상태 디자인을 통일.
- **단위·SSR 테스트 확장 & 전 계층 버전(`v4.7.6`) 동기화**:
  - `tests/deletedFilesFsModulesAndModalUx.test.ts` 신설: 합성 `hex_buffer` 기반 4종 파일시스템 스캐너 실행 검증(FAT32 `0xE5` 복구 확인 포함), 줄 수 상한 검증, 5종 배너 톤 및 `ReportModal`·`PartitionRecoveryWorkbench` React SSR 스모크 테스트.
  - 매니페스트, Rust 크레이트, C++ DLL, Win32/C# 런처, TS 브리지, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, 워크플로(`tauri-desktop.yml`), `README.md` 및 활성 `docs/*`를 **`v4.7.6`**(`2026-12-21`)으로 완전 동기화.

---

## [v4.7.5] - 2026-12-21
### Added & Enhanced
- **핵심 프론트엔드 엔진·트레이서 모듈화 (`src/utils/nativeEngine/*`, `src/utils/recovery/deletedFiles/scannerHelpers.ts`, `src/components/lbaTracer/tracerTreeHelpers.ts`)**:
  - `src/utils/nativeDriveEngine.ts`(**5,286줄 → 4,090줄, -1,196줄**)를 도메인별 4개 모듈로 분리하고 100% 재수출(re-export)로 기존 호출부·테스트 호환성을 유지:
    - `usbVendors.ts`: `KNOWN_USB_STORAGE_VENDORS` USB 브리지/컨트롤러 벤더 테이블.
    - `scanBucketsAndMath.ts`: 7단계 응답 버킷, 순차/버터플라이 시퀀서, SI MB/s 처리량·가중 조화 평균, 지연 임계치, IEEE CRC32, 표면 커버리지 추정기.
    - `identifyAndFeatures.ts`: ATA/NVMe 512바이트 Identify 디코더, AAM/APM/캐시/스핀다운 제어 명령, SMART 확장 로그 조회.
    - `winpeRuntime.ts`: WinPE 런타임 감지 캐시, 안전한 복구 출력 볼륨 선택기, WinPE 유틸리티/전원/드라이버/로그 IPC 브리지.
  - `src/utils/recovery/deletedFilesScanner.ts`(**3,536줄 → 3,446줄**)의 순수 스팬 병합(원본 비변이)·배드섹터 중첩 판정·FAT32/exFAT 디렉토리 클러스터 휴리스틱·네이티브 코드 매핑을 `deletedFiles/scannerHelpers.ts`로 분리·재수출.
  - `src/components/LbaFileTracerModal.tsx`(**2,387줄 → 2,275줄**)의 디렉토리 계층 트리 및 히트맵 심각도 스타일/라벨 헬퍼를 `lbaTracer/tracerTreeHelpers.ts`로 분리.
- **일상·전문가 모달 UX 통일 (`src/components/shared/ModalNoticeBanner.tsx`, `src/components/shared/ModalEmptyState.tsx`)**:
  - 톤(`info`/`warning`/`danger`/`demo`)과 아이콘·액션 배치를 통일한 공용 `ModalNoticeBanner` 및 `ModalEmptyState`를 신설하고 `LbaFileTracerModal.tsx`, `LbaImageClonerModal.tsx`에 우선 적용.
- **미사용 의존성 정리 & 테스트 확장 (`package.json`, `tests/nativeEngineAndTracerModular.test.ts`)**:
  - 미참조 런타임 패키지(`dotenv`, `motion`) 및 `dependencies` 내 중복 `vite` 항목을 제거(`devDependencies`의 `vite` 유지).
  - 신규 모듈, 합성 512B ATA/NVMe Identify 버퍼, 합성 FAT32/exFAT 클러스터 픽스처, React SSR 스모크 렌더링(`ModalNoticeBanner`, `ModalEmptyState`, `GuidedGoalCards`), 의존성 위생·줄 수 상한 검증을 담은 `tests/nativeEngineAndTracerModular.test.ts` 신설.
- **문서 아카이빙 · Rust 분할 청사진 · 전 계층 버전(`v4.7.5`) 동기화**:
  - `v4.6.9` 이하 과거 패치 노트/작업 일지 원문을 `docs/archive/`로 무손실 분리 보관하고 `docs/RUST_MIGRATION_GUIDE.md`에 대형 Rust 파일 모듈 분할 청사진을 추가.
  - 매니페스트, Rust 크레이트, C++ DLL, Win32/C# 런처, TS 브리지, `setup.iss`, `build*.bat`, `scripts/package-*.mjs`, 워크플로(`tauri-desktop.yml`), `README.md` 및 활성 `docs/*`를 **`v4.7.5`**(`2026-12-21`)로 완전 동기화.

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

---

> `v4.6.9` 이하 과거 패치 노트는 [archive/PATCHNOTES_v4.6_and_earlier.md](archive/PATCHNOTES_v4.6_and_earlier.md)에 원문 그대로 보관되어 있습니다.
