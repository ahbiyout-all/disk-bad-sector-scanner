# Disk Bad Sector Scanner (디스크 배드섹터 정밀 검사기 v5.1.0)

> **고성능 물리 스토리지 정밀 진단 · HDDScan 방식 4종 표면 검사 · D3 레이턴시 히스토그램 · 자동 수복 엔진**  
> **Official Repository**: [https://github.com/AhBiYout-all/disk-bad-sector-scanner](https://github.com/AhBiYout-all/disk-bad-sector-scanner)  
> **Developer**: AhBiYout (`AhBiYout-all`) · **Affiliation**: [CISNet](https://www.cisnet.co.kr)  
> **Official Google Blog**: [https://ahbiyoutvibe.blogspot.com/](https://ahbiyoutvibe.blogspot.com/)  
> **License**: Apache-2.0

---

## 📌 프로젝트 소개 (Introduction)

**Disk Bad Sector Scanner**는 물리 하드 드라이브(HDD), 솔리드 스테이트 드라이브(SSD, NVMe), 외장 USB 스토리지의 표면 결함과 배드섹터(Bad Sector)를 실시간으로 스캔·진단·수복하는 **Windows 데스크톱 특화 물리 스토리지 진단 애플리케이션**입니다.

- **HDDScan 아키텍처 기반 4종 표면 검사 및 실시간 텔레메트리**:
  - **Verify / Read / Butterfly / Erase** 4종 표면 검사 프로브 및 7단계 응답 지연 버킷(`<5ms` ~ `>500ms`) 실시간 추적
  - 다중 테스트 작업 큐(Task Manager) 및 실시간 디스크 온도/전력/RPM 모니터
- **D3.js 실시간 섹터 읽기 속도 및 I/O 레이턴시 분포 히스토그램 (`LatencyHistogramDashboard`)**:
  - 실시간 P50/P95/P99, 표준편차(σ), 꼬리 왜도(Tail Ratio), Z-Score 기반 **예측 장애 분석(Predictive Failure Analysis)**
  - 선택된 검사 방식(`Quick` 8-Bin/0.1ms vs `Full` 20-Bin/0.01ms) 연동 통계 정밀도 동적 제어
  - **100ms 이상 지연(Slow/Critical) 섹터 오렌지/레드 컬러 하이라이트** 및 차트 상단 실시간 요약 카운터, 클릭 시 LBA 상세 드릴다운 지원
- **6대(Hexa-DLL) 순수 창작 C++ DLL 네이티브 엔진 스위트 (`src/native/`)**:
  - **`DiskSentinelNativeCore.dll`**: Direct DMA (`VirtualAlloc` 64KB 정렬 + `StorageAdapterProperty`), Memory-Mapped Zero-Copy I/O, $O(\log K)$ 이진 분할 탐색, Slicing-by-8 CRC32 및 ATA/NVMe 패스ส루
  - **`DiskSentinelForensics.dll`**: 무의존성 Welford Z-Score 군집 탐지, $O(N \log M)$ 익스텐트 히트맵, 256-bin 섀넌 엔트로피·소거 NAND 판별, GPT IEEE 802.3 CRC32(UTF-16LE→UTF-8) & VBR 디코더
  - **`DiskSentinelPredictive.dll`**: **읽기 지연 RMSSD 변동성·FTL 스톨 프로파일링** 및 **중심화 OLS S.M.A.R.T. 추세 회귀** (C ABI 하위 호환용 `DSP_ComputeWeibullRul`/`DSP_EvaluateThermalWearStress` 익스포트 보존, 프론트엔드 UI/리포트의 고정 상수 Weibull·Arrhenius·Wear TTF 카드는 v4.9.1에서 제거) ([기술 명세서](docs/DiskSentinel_Predictive_DLL_Specification.md))
  - **`DiskSentinelRecovery.dll`**: **16+ 시그니처 카빙·Hamming 비트 반전 복원**, **NTFS `$MFT` USA/Runlist 디코더**, **NIST SP 800-88 `Xoshiro256**` 소거 패턴 생성·검증**, **ddrescue 도메인 구간 병합 플래너** ([기술 명세서](docs/DiskSentinel_Recovery_DLL_Specification.md))
  - **`DiskSentinelDeepRecover.dll`**: **대용량 물리/이미지 파일 심층 스캔**, **NTFS/FAT32/exFAT/ext4 Runlist·상주 파일 정밀 추출**, **원본 파일명/경로 복원 및 제로패드 손상 보고서 생성** (미배치 시 순수 Rust `rust-ipc-fallback` 완전 지원)
  - **`DiskSentinelIntegrity.dll`**: **스트리밍 FIPS 180-4 SHA-256 + Slicing-by-8 CRC32 + FNV-1a64**, **$O((E+B)\log B)$ 익스텐트 Bit-Rot/생존성 평가**, **시점 간 S.M.A.R.T. 열화 속도(Diff)**, **플릿 Watchdog SLA 매트릭스** ([기술 명세서](docs/DiskSentinel_Integrity_DLL_Specification.md) · [모듈 레지스트리](docs/MODULES.md))
- **Windows IOCTL/WMI 네이티브 32-드라이브 전수 탐색 & 제로 더미(Zero-Dummy) 실측 엔진**:
  - `\\.\PhysicalDrive0`~`31` 물리 장치 및 논리 볼륨 매핑 정밀 인식 (SSD/HDD/NVMe/USB 자동 분류)
  - C++, Rust, Tauri, TypeScript 전 계층의 가짜/더미 폴백을 완전 제거하고 커널 Direct I/O 및 실측 텔레메트리 전면 적용 (미지원 항목 `N/A` 표기)
- **USB 버전·장치별 적응형 표면검사 매트릭스 & 위조 용량 가드**:
  - Win32 USB Hub IOCTL/PnP(`DS_ProbeUsbTopology`)로 USB 1.1~USB4, BOT/UASP/PCIe 터널, 브릿지 칩셋을 실측하고 C++/Rust I/O 엔진(`DS_ScanLbaBlockWithPolicy`) 청크·임계치·재시도·쿨다운을 동적 튜닝
  - 읽기 전용 Tier 1 위조 용량 가드(2의 거듭제곱 경계 CRC32 앨리어싱·균일 패턴 점검)를 기본 제공해 데이터 손상 없이 용량 위조 의심 USB/SD를 판별합니다 (파괴적 Tier 2 UI 트리거는 v4.9.1에서 제거) ([상세 명세서](docs/USB_Surface_Scan_Matrix_Specification.md))
- **PCIe / SATA / NVMe 링크 속도 실측·컨트롤러 매트릭스 & 플릿(Fleet) 일괄 진단**:
  - `DEVPKEY_PciDevice_*` 기반 실제 PCIe 현재/최대 레인 폭·링크 세대, SATA/NVMe 컨트롤러 규격 실측 및 대역폭 병목(Link Downgrade) 자동 경보
  - 장착된 모든 물리 디스크를 한눈에 비교하는 **전체 디스크 플릿 대시보드(`FleetOverviewDashboard`)** 및 일괄 CSV/JSON 리포트 내보내기
- **중요 폴더 LBA 익스텐트 매핑 · SHA-256 Bit-Rot 무결성 감시 & 스캔 체크포인트 재개**:
  - Win32 `FSCTL_GET_RETRIEVAL_POINTERS`로 중요 폴더/파일의 실제 물리 LBA 익스텐트 구간을 추출해 배드섹터/지연 LBA와의 중첩을 즉시 교차 추적하고 SHA-256 해시로 비트 부패(Bit-Rot) 감지
  - `scanCheckpoint` 기반 실시간 스캔 중단·재개 복구, OS 네이티브 토스트 기반 백그라운드 **Watchdog 규칙 엔진**, `Ctrl+K` 커맨드 팔레트, **S.M.A.R.T. 스냅샷 Diff & 인쇄용 진단서**, 한국어/영어(`KO/EN`) 다국어 UI 지원
- **인터랙티브 단계별 가이드, 자동 마법사 & 복구 완료 결과 모달 (`v4.6.5`)**:
  - 6대 복구 도구별 4단계 상세 가이드와 힌트를 정형화된 JSON 데이터셋(`RECOVERY_SCENARIO_GUIDES_JSON`)으로 정의하고 상단에 세련된 **Stepper UI** 및 **[자동 마법사 실행]** 버튼 제공.
  - 데이터 복구 최종 완료 시 브라우저/OS **시스템 네이티브 데스크톱 알림(`window.Notification`)** 연동이 가능한 **복구 완료 결과 요약 모달 (`RecoveryCompletionSummaryModal`)** 탑재.
- **동일 드라이브 덮어쓰기 보호, 리사이즈 복구 마법사·스캔 문서(`.dsscan.json`) & 외장 프리징 해소 (`v4.6.6`)**:
  - `isOverwriteSafe` 및 Win32 `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS` 이중 검증으로 스캔/원본 드라이브 동일 파티션 저장 차단.
  - 창 크기 자유 조절이 가능한 통합 복구 마법사, 단계 이동 결과 보존, 경과시간/ETA 진행 HUD 및 디스크 재스캔 없이 즉시 복구가 가능한 포터블 스캔 문서(`.dsscan.json`) 저장/불러오기 지원.
  - 비동기 `spawn_blocking`·드라이브 캐시·외장 버스 고속 스킵(`is_external_or_flash`)으로 외장 저장장치 인식 프리징 제거 및 표면 검사 진행/설정 서브탭·상단 헤더 계층 정리.
- **삭제/파티션 복구 고도화 & 전면 100% 순차 표면 검사 엔진 (`v4.6.7`)**:
  - **전문가 복구 마법사 고도화**: 스캔 일시정지/재개 및 대용량 스트리밍 직접 저장, 정규식·크기·삭제 시각 필터 및 중복 제거, `$Recycle.Bin` `$I/$R` 상관 매칭·고아/단편화 재조립, 4축 A~F 등급·안전 프리셋, 다중 포맷(ZIP CD/EXIF/PDF/텍스트) 미리보기, 배드섹터 `0x00` 패딩 손상 감사 지원.
  - **파티션 복구 워크벤치 고도화**: 전체 VBR/백업 GPT 스캔, 손상 GPT CRC32 자동 복원, `NTFS`/`ext4`/`exFAT`/`FAT32`/`XFS` 슈퍼블록 탐지, 최적 DP 충돌 해소·LBA 바·A~F 등급, 원시 백업/Diff/안전 패치/롤백 및 파티션 내부 파일 즉시 탐색 연동.
  - **표면 검사 정밀 깊이 & 전면 100% 순차 스위프**: 표본 샘플링(`표준/정밀/초정밀`)과 Zero-Skip **`전면 100% 순차`**(2MB 연속 윈도우 전수 검증, 실시간 커버리지 `%`·ETA 예측) 분리 제공, 이상 재검증·CRC32·5단계 이진 LBA 드릴다운(`pinpointedLba`)·온디맨드 재검사·1k~50k 해상도·MBR/GPT 경계 1클릭 감지 탑재.
- **50,000셀 고밀도 LBA 지도(Zoom/Pan), 쉬운 용어 사전 & v4.6.8 심층 감사 (`v4.6.8`)**:
  - 검사 깊이에 맞춰 LBA 지도 셀을 `1,000 ~ 50,000셀`로 자동 확장하고 1배율 전체 보기에서도 HiDPI `<canvas>`로 1:1 직접 렌더링.
  - 마우스 휠로 커서 위치 LBA 구간을 연속 확대/축소하고 확대 상태에서 2D 드래그 이동(Pan) 및 상단 미니맵 드래그 스크러빙 지원.
  - 일반 사용자 눈높이에 맞춘 쉬운 한국어 용어 정비 및 검색·분류 필터를 지원하는 **16개 항목 `쉬운 용어 사전`** 탑재, 전 계층 버전(`4.6.8`) 및 보안·안정성 경계 일괄 동기화.
- **독립 창 복구 마법사 · 원본 파일명 복원 · 현존/복구 대상 시각 구분 & 표면검사 서브탭 (`v4.6.9`)**:
  - **전문가 복구 마법사 독립 OS 창 실행**: Tauri `WebviewWindow` 비동기 창 분리(`recovery-wizard`), 메인 창 드라이브/결함 LBA 실시간 동기화 및 React 훅 순서/WebView2 데드락 차단.
  - **원본 파일명 우선 복원 파이프라인 (`recoveryEnhancements.ts`, `realRecoveryEngine.ts`, `DiskSentinelDeepRecover.cpp`)**: NTFS `$MFT`/`$I30`/`$UsnJrnl`(Win32 롱네임 > DOS 8.3 `~1`), FAT32/exFAT `0xE5` 삭제 LFN(체크섬·클러스터 체인 추적·EUC-KR 폴백), Linux `ext4`/JBD2 디스크립터, `$Recycle.Bin`(`$I`/`$R` + 크기·형식 매칭), 파일 내부 헤더 메타데이터(GZIP `FNAME`, PE `OriginalFilename`, PDF `/Title`·XMP, OOXML `core.xml`, ID3v2 `TOFN`/`TIT2`, EXIF, PNG `tEXt`, RIFF `INAM`, MP4 `©nam`, HTML `<title>`) 추출 및 출처 표시.
  - **현존 파일 vs 복구 대상 파일 구분 & 도구 구조 개선**: 삭제 복구 목록에서 현재 폴더 현존 파일(`현존`, 에메랄드 산세리프)과 삭제/카빙 복구 대상(`복구·삭제`/`복구·카빙`, 로즈·앰버 고정폭 이탤릭)을 구분 표시하고, 표면검사 화면을 서브탭으로 분리하며 보관 폴더 손상 점검을 복구 하위 도구로 정돈.
- **S.M.A.R.T. 제조사·모델 정규식 DB · SI 통합 속도/적응형 ETA & WinPE 전용 스탠드얼론 에디션 (`v4.7.0`)**:
  - **S.M.A.R.T. 제조사·컨트롤러 DB & 48비트 Raw 디코더 (`smartDriveDatabase.ts`, `smartAttributeCatalog.ts`)**: `smartmontools/drivedb.h`·`check_smartdb.json` 패턴을 반영한 13종 제조사/컨트롤러 모델 정규식 매칭(Samsung DC/Consumer, SandForce, Phison, SMI, Crucial/Micron, Intel/Solidigm, Toshiba HK4R `32MiB`, SK hynix, Seagate HDD/SSD, WD/SanDisk), `VALUE`/`RAW_VALUE` 평가 기준, 48비트 Hex 바이트 분해·단위 환산, 미확인 속성 필터, 사용자 지정 별칭·메모 편집 및 시리얼 마스킹 진단 JSON 기여 복사를 제공 ([상세 명세서](docs/SMART_Vendor_Database_Specification.md)).
  - **전 워크플로우 SI 십진법 속도 & 적응형 다중요소 ETA (`scanSpeedAndEta.ts`)**: 표면검사 기준(`1 MB/s = 1,000,000 B/s`)의 실측 속도 측정과 일시정지/사용자 대기시간 자동 배제(2계층 단기 EWMA + 중기 슬라이딩 윈도우 · 단계별/바이트 보정 ETA)를 삭제파일·파티션·카빙·LBA 추적·ddrescue 클론·복구 마법사·표면검사 전반에 통합.
  - **WinPE 전용 스탠드얼론 · 초경량 Lite 완전 복구 에디션 & Tauri 2단계 디스크 탐색 (`build-winpe.bat`, `build-winpe-lite.bat`, `package-winpe.mjs`, `src-tauri/src/main.rs`)**: Windows PE(`MiniNT`/`X:\`) 환경용 **Full WinPE(`DiskBadSectorScanner_WinPE.exe`)**와 CPU 소프트웨어 래스터라이저 기반 **초경량 Pure-Rust 네이티브 GUI(`DiskBadSectorScanner_WinPE_Lite.exe`, 4~8 MB)**를 Mode 1/2/3으로 제공합니다. WinPE Lite는 S.M.A.R.T.·표면 검사(50k LBA)·파티션 복구·BitLocker/LUKS 해제·`ddrescue`·보안 소거뿐 아니라 NTFS(`$MFTMirr`/`$I30`/`$UsnJrnl`/`$LogFile`/`$Recycle.Bin`/`$Bitmap`)·FAT32/exFAT·`ext4`/JBD2 깊이별 삭제 복구, 28-시그니처 카빙, LBA 파일 역추적, Hex/섹터 전문가 비트 카빙, 다중 포맷 미리보기 및 배드섹터 `0x00` 패딩 일괄 추출까지 완전 패리티를 지원하며, Tauri 데스크톱은 2단계 디스크 탐색(`ds_get_drive_basic_details` + `__TAURI_INTERNALS__` 폴백 + 콜드스타트 자동 재시도)과 트레이 최소화/복원 시 선택 상태 유지를 보장합니다.
- **LBA 지도 호버 확대/툴팁 · 삭제 복구 일상 프리셋 & S.M.A.R.T. 임계치 안내 고도화 (`v4.7.1`)**:
  - **LBA 섹터 지도 애니메이션 (`SectorGrid.tsx`)**: DOM 그리드 타일 및 50k HiDPI 캔버스 모두에서 부드러운 호버 확대 효과와 상하·좌우 뷰포트 자동 클램핑 통합 플로팅 툴팁(`prefers-reduced-motion` 존중)을 제공합니다.
  - **삭제 복구 6종 일상 프리셋 (`wizardDeletedPresets.ts`, `UserRecoveryWizardModal.tsx`)**: `'방금 지운 파일 빠르게 찾기'` 등 일상 언어 중심 프리셋과 탐색 깊이 옵션·'비할당 시그니처 카빙' 쉬운 설명을 연동하고, 포맷/초기화 복구와의 역할 차이를 명확히 안내합니다.
  - **S.M.A.R.T. 임계치 기준 가이드 & 비차단 경고 (`smartThresholds.ts`, `OptionsModal.tsx`, `HealthSummaryDashboard.tsx`, `HelpGuideModal.tsx`)**: `원시값 ≥`/`점수 ≤` 기준 해설, 3단계 민감도 프리셋(`엄격`/`표준`/`완화`), 실시간 디스크 프리뷰, 모드 전환 시 임계치 자동 보정 및 '조기 백업 권고(정상 사용 가능)' vs '제조사 안전 한계 초과' 구분 안내를 적용했습니다.
  - **데스크톱 실기능·자아성찰 심층 감사 & Full All-in-One WinPE 에디션 (`lib.rs`, `src-tauri/src/main.rs`, `scripts/package-winpe.mjs`, `.github/workflows/tauri-desktop.yml`)**: NVMe Self-Test(`0x14`+`0x06`), ATA Security Erase(`0xF1->0xF3->0xF4` + `0xF6` 롤백), 순수 Rust `DeepRecover` IPC 폴백(`$MFT Resident` 캐시·비정렬/`>2 TiB` `DiskSpans` 가드), WinRT Toast(+ 6s NotifyIcon) + 백그라운드 Tray Guardian 스레드, 그리고 용량 제약 없이 WinPE에서 데스크톱 전체 기능이 동작하는 **Mode 4 `DiskBadSectorScanner-WinPE-Full-AllInOne-v4.7.1-x64.zip`** 을 신설했습니다.
- **메인 셸/복구 마법사 모듈화 · 원클릭 배드섹터 체험 스캔 & 전 계층 버전 동기화 (`v4.7.2`)**:
  - **코드 슬림화 & 가이드형 UX (`src/App.tsx`, `src/hooks/*`, `src/components/recoveryWizard/*`)**: `App.tsx`(4,380줄 → 1,082줄, 8개 전용 훅 + `GuidedGoalCards`)와 `UserRecoveryWizardModal.tsx`(7,714줄 → 5,752줄, `useWizardWindowLayout` + 6개 전용 단계/미리보기/푸터 컴포넌트)를 모듈화하고, 고급 기술자 도구를 토글 뒤로 정돈했습니다.
  - **원클릭 배드섹터 체험 스캔 (`src/utils/demoScanScenario.ts`, `BrowserSimulatorStrip.tsx`, `EmptyDriveOnboardingCard.tsx`)**: 웹 비주얼 시뮬레이터에서 **Demo Bad Sectors / 배드섹터 체험 스캔** 버튼으로 전용 8 MB 데모 볼륨의 `slow`/`critical`/`bad` 구간을 즉시 체험할 수 있으며(실제 디스크 및 일반 로컬 이미지 무간섭), 전체 **90개 단위 테스트**를 통과했습니다.
- **복구 마법사 Step 4 전면 모듈화 · 배드섹터 체험-LBA 추적/리포트 미리보기 연동 (`v4.7.3`)**:
  - **Step 4 UI/내보내기 분리 (`UserRecoveryWizardModal.tsx`, `src/components/recoveryWizard/WizardStep4*.tsx`, `src/utils/wizardStep4Export.ts`)**: `UserRecoveryWizardModal.tsx`(5,753줄 → 4,437줄)에서 진행 배너, 다중 필터 툴바, 폴더 트리, 정렬 테이블, 순수 필터/정렬·매니페스트 JSON·RFC-4180 CSV/파일명 유틸을 분리했습니다.
  - **체험 볼륨 LBA 추적·진단 리포트 직접 연결 (`demoScanScenario.ts`, `BrowserSimulatorStrip.tsx`, `LbaFileTracerModal.tsx`, `ScanCompletionSummaryModal.tsx`, `ReportModal.tsx`)**: 배드섹터 체험 볼륨(`BAD_SECTOR_DEMO_DRIVE_ID`) 전용 4구간 결함 요약/LBA 역추적 퀵점프/리포트 미리보기 연동을 추가(실제 물리 디스크·일반 로컬 이미지 완전 분리)했으며, 전체 **96개 단위 테스트**를 통과했습니다.
- **복구 마법사 실행·내보내기 훅 분리 · CSV/필터 초기화 UX (`v4.7.4`)**:
  - **실행·내보내기/저장·Step 4 결과 배너 분리 (`src/hooks/useWizardScanRunner.ts`, `src/hooks/useWizardExportAndDocuments.ts`, `src/components/recoveryWizard/WizardStep4ScenarioBanners.tsx`)**: `UserRecoveryWizardModal.tsx`를 **4,453줄 → 2,128줄(누적 7,714줄 대비 -72.4%)** 로 슬림화하고 스캔 파이프라인·깊이 상향·일시정지/중단·스트리밍 폴더/ZIP/CSV 내보내기·`.dsscan.json` 저장/불러오기 및 시나리오별 결과 배너/실행 로그를 독립 훅·모듈로 분리했습니다.
  - **CSV 목록 내보내기 연결 & Step 4 필터 초기화 (`WizardStep4Toolbar.tsx`, `WizardStep4ArtifactTable.tsx`, `SimpleExplorerFileView.tsx`, `wizardStep4Export.ts`)**: 선택/필터링된 아티팩트를 UTF-8 BOM RFC-4180 CSV(`DiskSentinel-Artifacts-*.csv`)로 즉시 저장하는 버튼과 활성 필터·빈 결과 상태의 원클릭 `필터 초기화 / Reset Filters` 액션을 추가했습니다.
- **고도화 예지 진단 · 배드섹터 수복 · 서브블록 줌/팬 · 훅/컨트롤러 아키텍처 (`v4.7.5 ~ v4.8.0`)**:
  - **모듈화 완성 & 컨트롤러 분리 (`v4.7.5 ~ v4.8.0`)**: `nativeDriveEngine.ts`(3분할), `deletedFilesScanner.ts`(4종 FS 분할), `HealthSummaryDashboard.tsx`(3패널 분할), `LbaFileTracerModal.tsx`(3서브패널 분할), `SectorGrid.tsx`(`useSectorGridCanvas`, `useSectorGridInteractions`), `App.tsx`(`useDiskScannerController`, 603줄)까지 핵심 대형 모듈을 계층 분리했습니다.
  - **배드섹터 제로필 수복 · 마법사 안전 가이드 · 로그 줌/팬 · 펌웨어 로그 크로스링크 (`v4.7.8 ~ v4.8.0`)**: `BadSectorRepairPanel`(LBA 범위 제로필/재판독), `WizardSafetyGuidePanel`(안전 수복/파티션 가이드), `SectorGridViewportBar`(연속 로그 줌/팬 슬라이더·서브블록 스트립), `FirmwareDiagnosticLogStream`(벤더 오류 디코더 + `Grid`/`Hex`/`Trace`/`Repair` 점프), 그리고 `ReportModal` PDF/HTML/CSV 펌웨어 오류 요약을 완비했습니다.
- **USB 쓰기 금지 5계층 진단/복구 · 전 계층 심층 감사 안정화 (`v4.8.1`)**:
  - **USB 쓰기 금지 진단/복구 (`usbWriteLockManager.ts`, `UsbWriteLockPanel.tsx`)**: 샌드박스, OS 디스크 읽기 전용 속성, 레지스트리 `WriteProtect`, 볼륨 dirty 비트, 하드웨어 EOL/물리 스위치 5계층을 분류하고 안전 복구 액션 및 수동 명령어 가이드를 제공합니다(`ExternalDeviceModal` 내장).
  - **자아성찰 심층 감사 오류 수정 (`2026-12-27 ~ 2026-12-28`)**: `useSurfaceScanEngine` 배치 오류 중단·재검사 stale 가드·수복 후 버킷/선택 블록 동기화, `LbaImageClonerModal` 브라우저/Tauri 클론 예외·체크포인트 복구, `ReportModal` 내보내기 오류 배너, `useWizardExportAndDocuments` 네이티브 쓰기 실패 집계, `useWizardScanRunner` 파티션 탐색 stale 응답 차단, `DiskHardwareDetailsModal`/`identifyAndFeatures` 오류 배너·예외 방어, `useSectorGridInteractions` 타이머 정리, `VendorDiagnosticsModal` 오탈자 교정, CSV 수식 주입 방어(`escapeCsvCell`), `UserRecoveryWizardModal` 버전 단일화(`PROJECT_INFO.versionNumber`) 및 전 계층 `v4.8.1`(`buildDate: 2026-12-28`) 문서 정합성을 완료했습니다.
  - **삭제파일 복구 결과 친화적 원본 디스크명 표시 (`recoveryDisplayLabels.ts`)**: 간편 모드·전문가 모드·복구 완료 요약 창·CSV 내보내기(`SourceDisk` 열) 전반에 `D: · Samsung SSD 980 PRO (931GB)` 같은 읽기 쉬운 디스크명을 일괄 표시하고 원시 장치 경로는 툴팁으로 분리했습니다.
- **일상 UX 명확화 · 안전 안내 가이드 · 중복/잡파일 스마트 필터링 (`v4.9.0`)**:
  - **전 앱 친화적 디스크명 일관 표시**: 복구 결과뿐 아니라 메인 상태 판정 카드(`DriveActionVerdictCard`), 검사 완료 요약(`ScanCompletionSummaryModal`), 이미지 복제기(`LbaImageClonerModal`), LBA 파일 추적기(`LbaFileTracerModal`), 플릿 대시보드(`FleetOverviewDashboard`), 검사 이력(`HistoryAndComparison`), 진단 보고서(`ReportModal`) 전반에 `D: · Samsung SSD 980 PRO (931GB)` 형식과 기술 상세 툴팁을 통일 적용했습니다.
  - **검사 완료 후 원클릭 권장 다음 단계 안내 (`postScanGuidance.ts`, `ScanCompletionSummaryModal`)**: 불량 구역 발견 시 **1. 안전 복제·백업 먼저 하기**를 최우선 버튼으로 안내하고, 영향 파일 추적·진단서 저장·백업 후 수복 순서로 동선을 명확화했습니다.
  - **수복 전 복제·백업 3단계 안전 가이드 (`CloneBeforeRepairGate`, `BadSectorRepairPanel`)**: 파괴적 제로필/2패스 재할당 모드에서 **1단계 복제기 바로가기**, **2단계 매체별(CMR/SMR/SSD/NVMe/USB) 재할당 한계 안내**, **3단계 잠금 해제·확인 문구** 체크리스트를 한눈에 표시합니다.
  - **복구 결과 스마트 중복·잡파일 숨김 (`identifyDuplicateArtifactIds`, `isLowValueSystemNoise`)**: 같은 CRC32·시작 LBA·이름+크기 중복 항목 중 가장 복구 가능성이 높은 원본만 남기고 저품질 중복 및 OS 임시 잡파일(`pagefile.sys`/`._*`/`*.tmp` 등)을 간편 모드·전문가 모드에서 원클릭으로 숨길 수 있습니다.
- **저가치/실제 미적용 모듈 완전 정리 · 자아성찰 심층 감사 오류 수정 (`v4.9.1`)**:
  - **불필요·고정 상수 추정 모듈 제거**: 무음 처리된 Web Audio 유틸(`audio.ts`)·설정 슬라이더, 고정 상수 기반 수명 예측 유틸/차트(`smartFailureForecast.ts`, `wearRegressionEngine.ts`, `WearRegressionTtfChart`, `ForecastRiskThresholdCard`, `PredictivePrognosticsPanel`), 구형 `SmartRemapModal`·`DiskBenchmarkProfilerModal`·`all_vendors` 미사용 탭·파괴적 `tier2_prng` USB 쓰기 UI·메모리 자체 NIST 검증 폴백을 완전히 제거했습니다.
  - **자아성찰 심층 감사 & 엄격 타입 검증 (`tsc --noUnusedLocals --noUnusedParameters`)**: `HighRiskSectorClusterWidget` `지도 보기` 점프 버튼·`HelpGuideModal` `제조사 진단` 퀵점프 연결, `HardwareToolsWorkbench` dead `'remap'` 폴백 및 툴팁 정정, `OptionsModal`/`WizardStep1Scenario`/`AboutModal` 문구 정확도 보정, 전 프로젝트 미사용 import/변수/dead props 0건 정비를 완료했습니다.
- **자아성찰 심층 감사 정직화 · 문서 경로 교정 & `v4.9.2` 버전 정합성 완료 (`v4.9.2`)**:
  - **읽기 전용 벤치마크 정직화 & UI 레이블 교정 (`nativeDriveEngine.ts`, `DiskHardwareDetailsModal.tsx`, `reportGenerator.ts`)**: 브라우저 마운트 이미지 실측 벤치마크에서 쓰기 속도를 가짜 추정(`readMbSec * 0.85`)하던 결함을 제거해 실제 `N/A`(`null`)를 반환하도록 수정하고, `DiskHardwareDetailsModal`의 고정 `64KB`/`4KB 랜덤 레이턴시`/`추정 IOPS` 문구를 실제 미디어 맞춤 LBA 버스트 읽기 지표에 맞게 교정했습니다.
  - **문서·코드 경로 검증 및 전 계층 `v4.9.2` 동기화**: `docs/MODULES.md`(실제 파일 경로 `nativeDriveEngine.ts`·`browserImageMount.ts`·`UpdateModal.tsx`, 라인 수, `제6 순수 창작 라이브러리`)와 `docs/Native_EXE_Packaging_Guide.md`(`src/native/rust/src/main.rs`)의 오기재를 교정하고, 전 매니페스트·6종 C++ DLL·Rust/WinPE Lite·런처·스크립트·CI·테스트·문서를 **`v4.9.2`**(`2026-12-29`)로 정렬했습니다.
- **삭제파일 복구 원본 파일명·디렉토리 경로 복원 극대화 (`v4.9.3`)**:
  - **컨테이너·트레일러·압축 메타데이터 복원 확장 (`recoveryEnhancements.ts`, `signatureCarver.ts`, `deletedFilesScanner.ts`)**: 파일 끝(`readTailBytes`) 탐색으로 64KB 초과 ZIP EOCD/CD 및 `DecompressionStream` 압축 OOXML(`docProps/core.xml`)/ODF(`meta.xml`), PDF EOF·UTF-16BE Hex, OLE2(`.doc`/`.xls`/`.ppt`/`.hwp`), TAR `ustar`, FLAC/OGG Vorbis `TITLE=`, EML MIME Base64 `Subject:`, MP3 ID3v1, MP4 `©nam`, 대문자 DOS 8.3 → 롱네임 승격을 지원합니다.
  - **4대 FS·네이티브 엔진 복원 강화 (`fat32Scanner.ts`, `exfatScanner.ts`, `ext4Scanner.ts`, `ntfsScanner.ts`, `DiskSentinelDeepRecover.cpp`, `recovery_core.rs`)**: FAT32 `NTRes` 소문자 비트·필터 무관 `$I`/`$R` 매칭, exFAT 삭제 폴더 원본명 유지(`__Deleted_` 제거), ext4 멀티블록 디렉토리 전수 탐색·슬랙 비덮어쓰기, NTFS/Rust `$UsnJrnl:$J` `USN_RECORD_V3` 디코딩·`$LogFile` 부모 경로 보완 및 전 계층 **`v4.9.3`**(`2026-12-29`) 동기화를 완료했습니다.
- **가상 디스크 컨테이너 · 멀티 OS FS · 소프트웨어 RAID · Argon2id/VeraCrypt · 포렌식 감사 & 심층 감사 (`v4.9.4`)**:
  - **5종 가상/포렌식 디스크 이미지 마운트 (`imageContainers.ts`)**: Fixed/Dynamic **VHD**, **VHDX**(Region/Metadata/BAT), VMware **VMDK Sparse**(Deflate 스트림 최적화 포함), QEMU **QCOW2**(L1/L2 + Deflate/Zlib 백프레셔 데드락 해소), EnCase **EWF E01**(청크 경계 정밀 읽기)을 무설치 브라우저에서 직접 마운트·탐색합니다.
  - **4종 멀티 OS 파일시스템·RAID 0/1/5 복구 (`hfsPlusScanner.ts`, `xfsScanner.ts`, `apfsScanner.ts`, `btrfsScanner.ts`, `raidReconstructor.ts`, `RaidReconstructorPanel.tsx`)**: Apple HFS+/HFSX(`.Trashes`)·비암호화 APFS(Container/OMAP/FS B-Tree)·Linux XFS(`XFSB`/BMBT)·Btrfs(`_BHRfS_M`/SysChunk) 스캐너와 **RAID 0/1/5/JBOD + 열화 XOR 패리티 재구성·XOR/BPB 자동 디스크 순서 탐지** 워크벤치를 탑재했습니다.
  - **순수 TS RFC 9106 Argon2id/LUKS2 · VeraCrypt & 포렌식 무결성·구조 복구 (`argon2Pure.ts`, `volumeCryptoDecryptor.ts`, `forensicAudit.ts`)**: RFC 9106 벡터 일치 Argon2id 기반 **LUKS2** 및 **VeraCrypt(AES/Serpent/Twofish XTS-256)** 복호화, **SHA-256 중복 제거 + Chain-of-Custody JSON/CSV**(`WizardStep4PreviewPane`·`wizardStep4Export`), **PNG CRC32 검증·JPEG DHT/EOI 복구·단편화 MP4 `moov`/`stco`/`co64` Fast-Start 원클릭 복구 저장**을 지원하며, 고아 모달(`ParallelDriveScanModal`, `VendorDiagnosticsModal`) 정리 및 **`tests/advancedRecoveryAndContainers.test.ts`**(15종 바이너리 테스트) 포함 전 계층 **`v4.9.4`**(`2026-12-30`) 정합성을 완료했습니다.
- **안정성 · 속도 · WinPE 네이티브 패리티 (`v5.1.0`)**:
  - **취소 가능한 인라인 Web Worker 오프로딩 (`src/workers/*`, `src/utils/workerPool.ts`)**: Argon2id/Argon2i, SHA-256 단일/일괄 중복제거, 시그니처 카빙, 컨테이너 검증/복구(JPEG/MP4), 컨테이너 압축 해제, RAID 5 XOR 패리티 재조립을 Vite `?worker&inline` 기반 워커로 오프로드해 UI 프리징을 제거하고 `VolumeUnlockModal` 즉시 취소(`terminateAllWorkers`)를 지원합니다.
  - **순수 Rust & Tauri IPC v5.0 패리티 (`src/native/rust/src/{containers,raid,multi_os_fs,argon2_pure,forensic_audit}.rs`, `src-tauri/src/v5_parity_commands.rs`)**: VHD/VHDX/VMDK/QCOW2/E01, RAID 0/1/5/JBOD, HFS+/XFS/APFS/Btrfs, 순수 Rust RFC 9106 Argon2id/i(메모리 제로화), 포렌식 CRC32/JPEG/MP4 수복을 Rust 크레이트 및 6종 비동기 Tauri IPC 핸들러로 이식했습니다.
  - **대형 TS 모듈 분리 & 실측 스트레스 벤치마크 (`npm run benchmark`)**: `recoveryEnhancements.ts`, `volumeCryptoDecryptor.ts`, `smartAttributeCatalog.ts`를 100% 재수출(barrel) DAG 구조로 분해하고, `scripts/benchmark-recovery.ts` 및 `tests/v5WorkersAndParity.test.ts`로 처리량(MB/s)·p95 지연·Peak RSS·취소 지연시간·무결성을 자동 검증합니다.

---

## 📂 핵심 소스 및 파일 구조 (Repository Architecture)

저장소에는 빌드 및 배포에 꼭 필요한 핵심 소스 코드, 공식 문서, 설정 파일 및 빌드 스크립트만 포함되며, 모든 임시 캐시, 빌드 산출물, 푸시 스크립트(`git-push-auto.bat`), 개인정보는 `.gitignore`에 의해 원천 차단됩니다.

```
.
├── .github/workflows/           # GitHub Actions CI/CD (ci.yml, tauri-desktop.yml - Tauri v2 Desktop Only)
├── docs/                        # 기술 아키텍처, 네이티브 DLL 명세서, 보안 보고서, 작업로그, 패치노트
├── public/                      # 정적 웹 자산
├── scripts/                     # Unpacked 스테이징 감사 및 WinPE 패키징 스크립트 (package-cross-platform.mjs, package-winpe.mjs)
├── src/                         # React/TypeScript UI 컴포넌트, 진단 엔진, 상태 관리
│   ├── components/              # D3 히스토그램, 섹터 그리드, 플릿 대시보드, LBA 무결성 감시, 커맨드 팔레트, S.M.A.R.T. 비교 뷰
│   ├── config/                  # 프로젝트 버전 및 GitHub 저장소 메타데이터 (projectInfo.ts)
│   ├── native/                  # C++/C#/Rust 네이티브 런처, 6대 순수 창작 DLL 및 초경량 WinPE Lite GUI (`rust/`, `winpe-lite/`)
│   └── utils/                   # 진단 엔진, 예측 분석, S.M.A.R.T. 제조사 DB, SI 속도/ETA, LBA 무결성·체크포인트·i18n
├── src-tauri/                   # Tauri v2 / Rust 데스크톱 및 WinPE 빌드 구성 (tauri.conf.json, tauri.winpe.conf.json)
├── .env.example                 # 개발 환경 변수 템플릿
├── .gitignore                   # 빌드 산출물, 바이너리, 푸시 스크립트 및 비밀정보 제외 규칙
├── build.bat                    # Windows 원클릭 프로덕션 빌드 & Inno Setup 인스톨러 파이프라인
├── build-dll.bat                # C/C++ 네이티브 DLL & Host EXE 컴파일 배치 스크립트 (--winpe 정적 CRT 지원)
├── build-rust.bat               # Rust 네이티브 코어 컴파일 배치 스크립트
├── build-winpe.bat              # WinPE Full + Lite 듀얼 스탠드얼론 에디션 빌드 & Fixed WebView2 스테이징 스크립트
├── build-winpe-lite.bat         # 초경량 Pure-Rust WinPE Lite (Mode 1 단일 EXE / Mode 2 Lite+6DLL) 원클릭 빌드 스크립트
├── index.html                   # HTML 진입점 및 메타데이터
├── metadata.json                # 앱 메타데이터 및 권한 정의
├── package.json                 # npm 패키지 의존성 및 스크립트 정의
├── setup.iss                    # Inno Setup 6 윈도우 인스톨러 스크립트 (Unpacked Multi-File)
├── tsconfig.json                # TypeScript 컴파일러 설정
└── vite.config.ts               # Vite 번들러 및 단일 파일 인라인 최적화 설정
```

---

## 🛠️ 빌드 및 인스톨러 패키징 가이드 (Build & Installer Packaging)

### 1. 개발 환경 요구사항
- **Node.js**: **v22 LTS / v24 권장** (Node.js 20 EOL 공식 지원 종료 대응)
- **npm**: v10.0.0 이상
- **Windows OS**: Windows 10 / 11 (네이티브 런처 컴파일 시 .NET Framework 4.0+ `csc.exe` 내장)
- *(인스톨러 컴파일 시)* **Inno Setup 6**: `setup.iss`를 통해 `Output\DiskBadSectorScanner_Setup_v5.1.0.exe` 생성

### 2. 의존성 설치 및 검증
```bash
npm install
npm run lint
npm test
npm run benchmark
npm run build
```

### 3. Windows 원클릭 인스톨러 빌드 파이프라인 (`build.bat`)
프로젝트 루트에서 `build.bat`을 실행하면 다음 단계가 전자동으로 실행됩니다:
1. `package.json`에서 최신 버전(`5.1.0`) 동적 파싱 및 Node.js 점검
2. `npm run lint` TypeScript 정적 타입 검증 & `npm run build`
3. 네이티브 엔진 6종(`DiskSentinelNativeCore.dll`, `DiskSentinelForensics.dll`, `DiskSentinelPredictive.dll`, `DiskSentinelRecovery.dll`, `DiskSentinelDeepRecover.dll`, `DiskSentinelIntegrity.dll`) 및 데스크톱 실행 파일(`DiskBadSectorScanner.exe`) 컴파일
4. `package-cross-platform.mjs`로 불필요한 문서·포터블 파일·임시 파일 제거 감사 및 Unpacked 스테이징 검증
5. `ISCC.exe /DAppVersion=%APP_VERSION% setup.iss` 컴파일 → **`Output\DiskBadSectorScanner_Setup_v5.1.0.exe`** 단일 공식 인스톨러 생성

### 4. WinPE 스탠드얼론 · Full All-in-One & 초경량 Lite 에디션 빌드 (`build-winpe-lite.bat`, `build-winpe.bat`)
Windows PE 복구 USB / `boot.wim` 환경에서 MSVC 재배포 패키지나 시스템 Edge WebView2 없이 단독 실행 가능한 **4가지 WinPE 패키지(Mode 1 ~ Mode 4)** 를 생성합니다:
```cmd
:: 초경량 Pure-Rust Native GUI (Mode 1 단일 EXE / Mode 2 Lite+6DLL)
build-winpe-lite.bat

:: Dual (Mode 3) + Full All-in-One (Mode 4) 및 전체(Mode 1~4) 동시 스테이징
build-winpe.bat
npm run package:winpe-full
```
- **Mode 1 (`DiskBadSectorScanner-WinPE-Lite-Single-v5.1.0/`)**: WebView2·외부 DLL 의존성이 전혀 없는 단일 `DiskBadSectorScanner_WinPE_Lite.exe`(4~8 MB 목표) + `Inject_WinPE_BootWim.ps1` (`-Edition LiteSingle`).
- **Mode 2 (`DiskBadSectorScanner-WinPE-Lite-v5.1.0/`)**: `DiskBadSectorScanner_WinPE_Lite.exe` + 정적 CRT(`/MT`, `-static`) 6종 네이티브 C++ DLL + `Start_DiskSentinel_WinPE.cmd` + `Inject_WinPE_BootWim.ps1` (`-Edition LiteDll`).
- **Mode 3 (`DiskBadSectorScanner-WinPE-v5.1.0/`)**: `DiskBadSectorScanner_WinPE.exe` + `DiskBadSectorScanner_WinPE_Lite.exe` + 6종 정적 CRT DLL + `WebView2Runtime` Fixed Runtime + `Start_DiskSentinel_WinPE.cmd`(`Lite-First`, `--full`/`--lite`/`--cli` 지원) + `Inject_WinPE_BootWim.ps1` (`-Edition Both`).
- **Mode 4 (`DiskBadSectorScanner-WinPE-Full-AllInOne-v5.1.0/` — 전체 기능 탑재 풀 버전)**: **용량 제한 없이 WinPE에서도 모든 데스크톱 기능을 바로 사용할 수 있는 완전 일체형 패키지**입니다. `Start_DiskSentinel_WinPE_Full.cmd`(Full WebView2-First 기본 실행 + SwiftShader VGA 소프트웨어 렌더링), 동봉 `WebView2Runtime` 전체 런타임, MSVC C++ 런타임(`vcruntime140*`/`msvcp140`/`concrt140`), 6종 정적 CRT C++ DLL, 비상용 `DiskBadSectorScanner_WinPE_Lite.exe` 자동 폴백 및 `Inject_WinPE_BootWim.ps1 -Edition FullAllInOne`(512MB 스크래치 + 호스트 `mfplat.dll`/`d3d11.dll` 브릿지)을 포함합니다.

> **GitHub Actions 릴리스 정책**: GitHub Releases에는 중복 빌드(NSIS/MSI, 개별 EXE, Lite-Single, 중복 Dual 544MB)를 제외하고 꼭 필요한 **4종 패키지**만 생성·첨부합니다: **공식 Inno Setup 인스톨러(`DiskBadSectorScanner_Setup_v5.1.0.exe`)**, **데스크톱 포터블(`DiskBadSectorScanner-Desktop-Portable-v5.1.0-x64.zip`, EXE + 6-DLL)**, **WinPE 전체 기능 올인원(`DiskBadSectorScanner-WinPE-Full-AllInOne-v5.1.0-x64.zip`)**, **WinPE 초경량(`DiskBadSectorScanner-WinPE-Lite-v5.1.0-x64.zip`, Lite + 6-DLL)**. CI 워크플로우가 Edge WebView2 Fixed Runtime 프로비저닝과 6종 순수 창작 DLL MSVC x64 컴파일을 함께 수행합니다.

---

## 🚀 GitHub 안전 자동 푸시 (로컬 전용)

로컬 환경에서는 루트 경로의 `git-push-auto.bat`을 실행하여 타입 검사(`npm run lint`), 개인 이메일/비밀정보 스캔, `.gitignore` 검증 후 필수 파일만 원격 저장소에 푸시할 수 있습니다. (`git-push-auto.bat` 자체는 `.gitignore`에 등록되어 저장소에 업로드되지 않습니다.)

---

## 📄 라이선스 및 고지 (License & Legal Notice)

- **라이선스**: [Apache License, Version 2.0](LICENSE) (`SPDX-License-Identifier: Apache-2.0`)
  - 영문 원문: [`LICENSE`](LICENSE) · [`docs/LICENSE_EN.md`](docs/LICENSE_EN.md)
  - 한국어 참고 번역: [`docs/LICENSE_KR.md`](docs/LICENSE_KR.md)
- **저작권**: Copyright © 2026-2027 AhBiYout (`AhBiYout-all`)
- **서드파티 오픈소스**: 본 애플리케이션은 React, Vite, Tailwind CSS, jsPDF(MIT), D3, Lucide(ISC), Tauri, egui, serde, rayon, windows-sys(MIT OR Apache-2.0) 등 공개 오픈소스 라이브러리를 포함하며 각 원저작자의 라이선스를 준수합니다.
- **무보증 고지 (AS IS)**: 본 소프트웨어는 Apache-2.0 제7조·제8조에 따라 어떠한 보증 없이 "있는 그대로" 제공됩니다. 중요한 데이터가 저장된 드라이브에 쓰기·수복·소거 작업을 수행하기 전 반드시 정상 드라이브로 복제·백업하시기 바랍니다.
