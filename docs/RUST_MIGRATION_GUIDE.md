# Disk Bad Sector Scanner - Rust 마이그레이션 및 네이티브 코어 구축 가이드

- **문서 버전**: v4.8.0 (현재 Rust · Tauri v2 · WinPE Lite 통합 구현 기준)
- **저작자**: AhBiYout (GitHub: [AhBiYout-all](https://github.com/AhBiYout-all))
- **소속**: CISNet (http://www.cisnet.co.kr)
- **라이선스**: Apache-2.0

---

## 1. Rust 전환 가능 여부 (결론)

**네, 100% 완벽하게 변경 가능하며 강력히 권장됩니다.**

디스크 로우 레벨 I/O(Direct I/O, S.M.A.R.T. 패스스루, 배드섹터 복구) 영역은 **잘못된 포인터 참조나 메모리 오버런 발생 시 치명적인 BSOD(블루스크린)나 데이터 유실 위험**이 있는 분야입니다.
Rust는 컴파일 타임에 **메모리 안전성(Memory Safety)**과 **데이터 레이스 방지(Data Race Prevention)**를 보장하므로 C++보다 시스템 스토리지 진단 도구에 훨씬 안전하고 현대적입니다.

---

## 2. 두 가지 Rust 전환 방식

### 전략 A. C++ 네이티브 DLL을 Rust `cdylib`으로 1:1 드롭인 교체 (27종 API 완전 구현 완료)
- **대상**: `src/native/DiskSentinelEngine.cpp` -> `src/native/rust/` (`DiskSentinelNativeCore.dll`)
- **방식**: Rust에서 `extern "system"` (C ABI)으로 `#1`~`#27` 전체 NativeCore API + Memory-Mapped Zero-Copy + USB 토폴로지/동적 정책 함수를 노출
- **장점**:
  - 프론트엔드(React 19 / TypeScript) 및 C#/Python FFI와 100% 바이너리 호환.
  - 버퍼 오버플로우·비정렬 역참조 및 미정의 동작(Undefined Behavior) 원천 차단.
  - Slicing-by-8 CRC32 및 안전한 슬라이스/포화 산술(`saturating_mul`, `checked_mul`) 처리.

### 전략 B. Tauri v2 데스크톱 통합 + WinPE Pure-Rust 초경량 GUI (`winpe-lite`) 구축 완료
- **백엔드 (`src-tauri/src/main.rs`)**: Tauri v2 WebView2 + `spawn_blocking` 기반 물리 디스크 Direct I/O, 2단계 빠른 탐색, 시스템 트레이 Watchdog, 6-DLL 동적 로드.
- **공유 순수 Rust 복구/암호 코어 (`src/native/rust/src/`)**: `lib.rs` (27종 NativeCore) · `recovery_core.rs` (NTFS/FAT32/exFAT/ext4 복구, 28-시그니처 카빙, LBA 역추적, MBR/GPT DP 복원, ddrescue 클론, NIST 소거) · `volume_crypto.rs` (BitLocker/LUKS AES-XTS-256 복호화) · `smart_db.rs` · `speed_eta.rs`.
- **초경량 WinPE Lite GUI (`src/native/winpe-lite/`)**: WebView2/GPU 없이 `egui 0.29` 순수 CPU 래스터라이저 + Win32 GDI 호스트로 단독 실행되는 복구 에디션(`DiskBadSectorScanner_WinPE_Lite.exe`).

---

## 3. Rust 네이티브 코어 구현 현황 (`src/native/rust/`)

```
src/native/rust/
├── Cargo.toml             # crate-type = ["cdylib", "rlib"] (v4.8.0)
└── src/
    ├── lib.rs             # 27대 Win32 Direct I/O · Zero-Copy · USB 정책 C ABI 구현
    ├── recovery_core.rs   # 순수 Rust 삭제/파티션/카빙/LBA추적/클론/소거 코어
    ├── volume_crypto.rs   # BitLocker(-FVE-FS-) · LUKS v1/v2 휘발성 복호화
    ├── smart_db.rs        # S.M.A.R.T. 75+ ID & 모델 정규식 매칭
    ├── speed_eta.rs       # SI 십진법 속도 & 적응형 ETA 트래커
    └── main.rs            # CLI / Native Messaging 호스트 (`APP_VERSION = "4.8.0"`)
```

### 주요 익스포트/코어 함수군 (`#1` ~ `#27`):
1. `#1~#8` 기본 Direct I/O & 적응형 스캔 (`DS_OpenDriveDirect`, `DS_ScanLbaBlock`, `DS_AdaptiveScanChunk`, `DS_GetSmartTelemetry`, `DS_EvaluateDriveReliability`, `DS_CalculateParityChecksum`, `DS_AttemptSoftSectorRepair`, `DS_CloseDrive`)
2. `#9~#19` NVMe 딥 텔레메트리(`Log Page 02h`), AVX2/CRC32, 다중 드라이브 병렬 스캔, 트레이 가디언, 비트 카빙, `DS_EnumeratePhysicalDrives`, `DS_VerifyLbaBlock`, SMART Self-Test, `DS_GetDriveDetails`
3. `#20~#25` Memory-Mapped Zero-Copy & Direct DMA 파일 매핑 (`DS_OpenMappedTarget`, `DS_MapSectorWindow`, `DS_UnmapSectorWindow`, `DS_CloseMappedTarget`, `DS_ScanMappedLbaRange`, `DS_CopyLbaRangeToMappedFile`)
4. `#26~#27` Win32 USB 토폴로지 실측(`DS_ProbeUsbTopology`) 및 적응형 USB 정책 스캔(`DS_ScanLbaBlockWithPolicy`)

---

## 4. Rust DLL 빌드 방법 (Windows)

Windows 환경에 Rust(`cargo`)가 설치되어 있다면 원클릭으로 빌드할 수 있습니다:

```cmd
# 1. 원클릭 빌드 스크립트 실행
build-rust.bat

# 또는 수동 Cargo 명령 실행
cd src\native\rust
cargo build --release
```

컴파일이 완료되면 `bin\native\DiskSentinelNativeCore.dll` 및 `dist\DiskSentinelNativeCore.dll`로 자동 배치됩니다.

---

## 5. Rust 확장으로 추가 가능한 추천 핵심 기능 (Top 5)

Rust의 무비용 추상화(Zero-Cost Abstractions), 고성능 동시성(Fearless Concurrency), SIMD 벡터 가속, 메모리 안전성을 극대화하여 추가할 수 있는 5가지 차세대 기능입니다:

### 1) Rayon 기반 다중 디스크 병렬 동시 스캔 (Multi-Drive Concurrent Scanner)
- **개념**: 시스템에 연결된 4~8개의 SATA/NVMe/USB 드라이브를 스레드 안전성(Data Race 걱정 없음) 하에 동시 병렬 스캔.
- **기술**: Rust의 `rayon` 또는 `crossbeam` 채널을 활용해 각 물리 드라이브별로 독립된 Direct I/O 파이프라인을 운영하고 집계.
- **효과**: 디스크가 여러 개 있는 서버/워크스테이션 환경에서 검사 시간을 1/N로 대폭 단축.

### 2) NVMe 전용 네이티브 심층 텔레메트리 (NVMe Health Log 02h & Wear Leveling)
- **개념**: SATA S.M.A.R.T.를 넘어 최신 PCIe NVMe SSD 전용 벤더 프로토콜 직접 통신.
- **기술**: Windows `IOCTL_STORAGE_PROTOCOL_COMMAND`를 통해 NVMe 컨트롤러에 직접 Admin Command 전송.
- **제공 정보**:
  - `Available Spare` (가용 예비 블록 백분율)
  - `Percentage Used` (수명 소모율 및 잔여 TBW 테라바이트)
  - `Data Units Read/Written` (총 누적 입출력량)
  - `Media and Data Integrity Errors` (미디어 무결성 에러 카운터)

### 3) SIMD / AVX2 하드웨어 가속 기반 블록 해시 및 무결성 제로 검증 (Zero-Check)
- **개념**: 초당 수 GB/s 속도로 디스크 섹터가 단순 0(Zero-fill) 상태인지, 유효 데이터인지 나노초 단위로 판별.
- **기술**: Rust의 `std::arch::x86_64` (AVX2/SSE4.2) 인트린직(Intrinsics)을 활용한 256비트 벡터 레지스터 병렬 비교.
- **효과**: 빈 섹터는 초고속 스킵 처리하여 전체 스캔 성능 극대화 및 변조된 비트(Bit-rot) 즉시 감지.

### 4) 손상 섹터 주변 긴급 데이터 카빙 (Data Carving & File Recovery Engine)
- **개념**: 배드섹터가 발생하여 접근이 불가능해지기 직전, 인접 섹터에서 중요 문서/사진 파일의 헤더 시그니처를 스캔하여 긴급 복구.
- **기술**: JPEG, PNG, PDF, ZIP, SQLite 등의 매직 넘버(Magic Bytes)를 메모리 안전한 Rust 파서(`nom` 등)로 파싱하여 유실 전 자동 추출.

### 5) 5MB 미만의 초경량 백그라운드 상주 가디언 데몬 (Disk Guardian Daemon)
- **개념**: 메인 GUI를 닫아도 시스템 트레이에서 상주하며 1초 간격으로 디스크 온도 및 위험 S.M.A.R.T. 속성을 실시간 감시.
- **기술**: Rust 네이티브 백그라운드 서비스 또는 트레이 프로세스 구축 (RAM 점유율 약 3~5MB 수준).
- **효과**: 위험 온도(55°C 이상) 도달 또는 `Reallocated / Pending Sector` 증가 즉시 Windows Native Toast 알림 및 경보 발령.

---

## 6. 대형 Rust 모듈 분할 청사진 (Recommended Rust Module-Split Blueprint)

현재 CI/로컬 Windows 환경(`cargo` + MSVC 툴체인 설치 환경)에서 리팩토링을 수행할 때 적용할 권장 모듈 경계입니다. `cargo check` / `cargo test`로 컴파일을 검증하며 한 파일씩 단계적으로 분리합니다.

| 대상 파일 | 현재 규모 | 권장 분리 모듈 구조 |
| --- | --- | --- |
| `src-tauri/src/main.rs` | ~12,069줄 | `commands/{drives,smart,surface_scan,recovery,cloner,winpe}.rs`, `win32/{ioctl,volume_guard,elevation}.rs`, `state.rs` |
| `src/native/rust/src/recovery_core.rs` | ~7,393줄 | `fs/{ntfs,fat32,exfat,ext4}.rs`, `carving.rs`, `collision.rs`, `report.rs`, `tests.rs` |
| `src/native/rust/src/lib.rs` | ~6,690줄 | `ffi/{exports,structs,errors}.rs`, `probe/{ata,nvme,usb}.rs`, `simd_zero.rs` |
| `src/native/winpe-lite/src/ui.rs` | ~3,583줄 | `ui/{layout,drive_list,scan_view,recovery_view,dialogs,theme}.rs` |

- **원칙**: 공개 Tauri 커맨드 이름·JSON 스키마·C ABI(`#[repr(C)]`) 시그니처는 변경하지 않고, 기존 파일에서 `pub use`로 재수출해 프론트엔드 브리지(`src/utils/*Bridge.ts`, `nativeDriveEngine.ts`) 무중단 호환성을 유지합니다.
- **안전 게이트**: 분리 단계마다 `cargo test --workspace`와 Windows `tauri:build` 및 `build-winpe-lite.bat` 실행 검증을 통과해야 합니다.
