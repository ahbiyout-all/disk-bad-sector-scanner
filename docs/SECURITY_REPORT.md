# Disk Bad Sector Scanner - Security Clean Policy & Report

This document specifies the protocols used to ensure that no confidential data, API keys, personal credentials, or personal email addresses are leaked to the public repository.

### 🛡️ Core Rules & Policies

1. **No Personal Emails/Credentials in Git**:
   - All developer profiles are identified purely by their pseudonym (`AhBiYout` and `AhBiYout-all`).
   - No personal email addresses (e.g., Gmail, Naver, work emails) may ever be hardcoded in configuration files, comments, workflows, or scripts.

2. **Preventing Leakage of Unnecessary Files**:
   - Strict `.gitignore` filters out `node_modules/`, build outputs (`dist/`, `dist-packages/`, `Output/`, `bin/`, `target/`), local push automation scripts (`git-push-auto.bat`, `git-push.bat`), environment files (`.env*` except `.env.example`), IDE caches, and logs (`*.log`).
   - `git-push-auto.bat` runs an automated regex pre-commit audit blocking any personal emails before staging.

3. **Silent Firewall Rules & Installer Hygiene**:
   - During Inno Setup installation, firewall inbound and outbound rules are registered silently (`netsh advfirewall firewall add rule`) for both the base app name (`Disk Bad Sector Scanner`) and versioned name (`Disk Bad Sector Scanner v<version>`).
   - Installer staging strips documentation, portable archives, `.gitignore`, and internal staging artifacts so only runtime executables and web assets are installed.

4. **Native IPC, Win32 IOCTL, Process & Export Hardening (v4.6.2 Audit)**:
   - **Process Parameterization & Window Isolation**: `send_native_os_notification` passes notification icon, title, and body strictly through dedicated environment variables (`DS_NOTIF_ICON`, `DS_NOTIF_TITLE`, `DS_NOTIF_BODY`) to a static PowerShell script with `CREATE_NO_WINDOW (0x08000000)`, eliminating shell/script interpolation and stripping control characters.
   - **Kernel IOCTL Bounds & Handle Hygiene**: `get_file_physical_lba_extents` validates returned extent counts against `rp_buf` capacity before pointer arithmetic and explicitly closes file handles (`CloseHandle`) across all branches including `ERROR_HANDLE_EOF`.
   - **Symlink & NTFS Junction Loop Protection**: `collect_target_files` inspects entries via `symlink_metadata` to skip reparse points/symlinks and maintains a canonicalized visited directory set.
   - **Path Boundary & CSV Export Neutralization**: Watch-root matching normalizes directory separators and trailing slashes to prevent sibling-prefix collisions, while CSV reports neutralize leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`).
   - **Dependency Surface Minimization**: Unused runtime `express` / `@types/express` packages removed from `package.json`.
- **v4.6.4 Bridge, Symlink, Subprocess & Boundary Hardening**:
  - `DiskSentinelLauncher.cs` enforces a strict loopback Origin allowlist (`IsAllowedLocalOrigin`, rejecting non-local origins with HTTP `403` + `Vary: Origin`), probes physical sector size dynamically (`QueryHandleSectorSize`), and applies 64-bit LBA overflow checks.
  - `src-tauri/src/main.rs` adds `CREATE_NO_WINDOW (0x0800_0000)` to `fsutil`/`defrag` helper invocations, guards `sha256_file_streaming` against symlinks/reparse points via `symlink_metadata`, and validates slice lengths with `u32::try_from` prior to C ABI FFI calls.
  - `src/native/rust/src/lib.rs` zero-initializes `DS_GetDriveDetails` output structs before populating drive descriptors.
- **v4.6.5 Stepper Guide & Recovery Completion Modal Hardening**:
  - `RecoveryCompletionSummaryModal.tsx` and `UserRecoveryWizardModal.tsx` ensure secure handling of recovery completion metadata, strict validation of success percentage calculations, and explicit permission checks (`Notification.permission === 'granted'`) prior to dispatching system native notifications.
- **v4.6.6 Overwrite Protection, Filename Sanitization & IPC Audit Hardening**:
  - `recoveryOverwriteGuard.ts` (`isOverwriteSafe`) and Win32 `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS` (`check_recovery_dest_safety`, `write_recovered_file_to_dir`) enforce dual-layer validation blocking recovery writes onto active/scanning source partitions or physical disks.
  - `UserRecoveryWizardModal.tsx` null-guards `checkRecoveryDestSafetyNative` with client-side fallback, applies path-segment sanitization (`sanitizeExportSegment`) and `usedRelPaths` deduplication across both Tauri native folder export and browser exports, and guards backdrop dismissal during active scans.
  - `BitCarvingRecoveryModal.tsx` and `SectorHexPartitionModal.tsx` wrap native Tauri file write invocations in structured error handling to prevent unhandled promise rejections on blocked or denied paths.
- **v4.6.7 Recovery Streaming, Partition Safe Patching & Surface-Scan Integrity Audit**:
  - `writeRecoveryFileChunkToDirNative` streams chunked recovery payloads through validated destination paths while preserving same-drive overwrite guards (`check_recovery_dest_safety`).
  - `PartitionRecoveryWorkbench.tsx` and `partitionEnhancements.ts` enforce mandatory raw-LBA backup (`LBA 0..33` + Backup GPT), byte-level Diff preview verification, and one-click rollback before applying any MBR/GPT partition table patch.
  - `nativeDriveEngine.ts` and `App.tsx` guard `full_surface` pause/abort transitions (`abortedMidBlock`) so partially swept blocks cannot commit as 100% verified, and route `SectorGrid` forensic/repair actions to exact `pinpointedLba` addresses with strict numeric/bounds checks.

- **v4.6.8 Deep Audit: Path Confinement, ReDoS Guard, Safe JSON Parsing & Version Sync**:
  - `src-tauri/src/main.rs` (`resolve_confined_recovery_dest`) sanitizes Windows reserved DOS device filenames (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`) and trailing dots/spaces, and verifies via `std::fs::canonicalize` that resolved recovery destinations stay strictly confined inside the target directory.
  - `recoveryEnhancements.ts` bounds regex search pattern length (`<= 160`) and rejects nested-quantifier backtracking patterns; `scanResultDocument.ts` and `dataMigration.ts` strip `__proto__`/`constructor`/`prototype` keys during JSON parsing and validate artifact metadata fields.
  - `ci.yml` enforces cross-manifest version parity (`package.json`, `tauri.conf.json`, `Cargo.toml`, `projectInfo.ts`, `setup.iss`) alongside automated email/secret checks.
- **v4.6.9 Deep Audit: Standalone Window Async Isolation, Filename Integrity & Manifest Parity**:
  - `src-tauri/src/main.rs` (`open_recovery_wizard_window`) executes WebView2 window creation asynchronously (`async fn`) to eliminate UI-thread deadlocks, while `UserRecoveryWizardModal.tsx` fixes hook ordering strictly before early returns.
  - `recoveryEnhancements.ts` and `realRecoveryEngine.ts` sanitize embedded container metadata filenames (`sanitizeRecoveredFilenameBase`), prevent false `.bin`/magic renaming of genuine extensionless files, deduplicate colliding carved names (`_2`, `_3`), and enforce exact 8.3 LFN checksums and JBD2 64-bit bounds.
  - `ci.yml` extends cross-manifest parity checks to include `src-tauri/app.manifest` (`4.6.9.0`).
- **v4.7.0 Deep Audit: WinPE System-Drive Guard Parity, Pure-Rust Lite Safety Guards, ReDoS-Safe Vendor DB & Build Hardening**:
  - `src-tauri/src/main.rs` (`probe_fake_capacity_checkpoints_sync`), `src/native/rust/src/recovery_core.rs` (`is_protected_boot_or_source_drive`), `nativeDriveEngine.ts` (`isSafeEraseTarget`), and `usbScanMatrix.ts` (`isFakeCapacityTier2ProtectedOsDrive`) unify WinPE (`MiniNT` / `X:`) system-drive isolation with strict single-letter `A-Z` drive-letter validation so only active WinPE boot media is write-protected while offline `PhysicalDrive0` / `C:` targets remain inspectable.
  - `src/native/winpe-lite/` and `src/native/rust/src/recovery_core.rs` default **Forensic Read-Only Lock** to `ON`, block write/erase/partition-patch operations when locked or targeting boot/same-drive volumes, block raw signature carving over unencrypted/locked BitLocker/LUKS containers with both chunk-spanning and per-sector `abs_off` encrypted-range guards, require explicit typed `"CONFIRM"` verification for destructive Sanitize/MBR/GPT/Soft-Repair actions, zero `VolatileDecryptedOverlay` BitLocker/LUKS key material on `Drop`, enforce exact `off + inode_size > tbl.len()` slice bounds in `scan_ext4_recovery` plus strict `is_ascii_alphabetic()` drive-prefix checks in `sanitize_rel_path_win`, and drop `BIF_NEWDIALOGSTYLE` when Explorer COM shell extensions are absent in WinPE.
  - `pick_integrity_paths_sync` (`src-tauri/src/main.rs`) pairs `CoInitializeEx` (`S_OK` / `S_FALSE`) with `CoUninitialize()` to eliminate Win32 COM apartment leaks across repeated folder selections.
  - `smartDriveDatabase.ts` enforces ReDoS-safe regex patterns (zero nested quantifiers) for all S.M.A.R.T. vendor/controller rules, and `smartAttributeCatalog.ts` masks serial numbers by default when exporting contribution JSON bundles.
  - `build-winpe.bat`, `build-winpe-lite.bat`, `package-winpe.mjs`, `tauri-desktop.yml`, and `ci.yml` enforce static CRT (`/MT`) WinPE DLL linkage vs isolated Desktop `/MD` Portable & Inno Setup staging (with full Desktop EXE + `/MD` 6-DLL restoration after WinPE builds), 9-manifest + 5-native-entrypoint + 5-DLL/bridge `4.7.0` version parity, CLI argument forwarding (`--batch %*`), `robocopy` exit-code validation (`LASTEXITCODE >= 8`), and strict runtime scoping for `--no-sandbox` WebView2 inside isolated WinPE sessions only (standard desktop builds keep default sandbox protections intact).
- **v4.7.1 Deep Audit: Threshold State Integrity, GPT Header Bounds, Tooltip Cleanup & Cross-Layer Parity**:
  - `smartThresholds.ts` (`reconcileThresholdPairForModeSwitch`) and `OptionsModal.tsx` prevent invalid or inverted Warning/Critical pairs from persisting across `raw_above` ↔ `normalized_below` mode switches, syncing row drafts cleanly and keeping user-configured evaluation consistent with saved storage rules.
  - `src/native/rust/src/recovery_core.rs`, `src/native/winpe-lite/src/ui.rs`, and `src/utils/partitionParser.ts` clamp malformed GPT `SizeOfPartitionEntry` values to `[128, 4096]`, guard entry slice offsets, and use `.saturating_mul()` on LBA-to-byte conversions to eliminate integer overflow panics and multi-GB OOM allocations on corrupted disks.
  - `SectorGrid.tsx` clears active hover timers/tooltips deterministically on pan, minimap scrub, zoom, window shift, render-mode change, or block reset, and clamps floating tooltip coordinates strictly within viewport bounds.
  - `recovery_core.rs`, `winpe-lite`, and `src-tauri/src/main.rs` enforce WinPE `X:` RAM-disk overflow/volatility guards (`check_winpe_ramdisk_write_risk`) on recovery writes, LBA chunk dumps, and `ddrescue` imaging, while restricting `launch_winpe_utility` (`cmd`/`diskpart`/`notepad`) and `execute_winpe_power` (`wpeutil reboot`/`shutdown`, blocked when `ddrescue` is running) strictly to verified WinPE sessions with explicit UI confirmation modals.
  - `src/native/rust/src/lib.rs` validates ATA Security status via `IDENTIFY DEVICE (Word 128)` prior to issuing `0xF1 -> 0xF3 -> 0xF4` Security Erase and enforces automatic `SECURITY DISABLE PASSWORD (0xF6)` rollback using ephemeral `TEMP_ERASE_PW` on erase failure so drives are never left password-locked.
  - `src-tauri/src/main.rs` binds Win32 common file/folder/save dialogs to the foreground window (`get_active_dialog_owner_hwnd`), dispatches notifications cleanly without shell interpolation via WinRT Toast (`SecurityElement::Escape`) + 6s NotifyIcon fallback, isolates NTFS `$MFT Resident` payloads in a bounded `RUST_DEEP_RECOVER_RESIDENT_CACHE` (4,096 entries max), and guards `DiskSpans` against unaligned or `> 2 TiB` 32-bit LBA truncation.
  - `scripts/package-winpe.mjs` (`Inject_WinPE_BootWim.ps1 -Edition FullAllInOne`) bridges host System32 WebView2 support DLLs (`mf.dll`, `mfplat.dll`, `d3d11.dll`, etc.) strictly from the technician's local Windows host during offline `boot.wim` creation rather than redistributing OS binaries in public GitHub release archives.
  - All manifests, Rust crates, C++ DLLs, Win32 launchers, TS bridges, installer/packaging scripts, CI checks, and `docs/*` are verified at **`v4.7.1`** with zero exposed personal emails or credentials.
- **v4.7.2 Deep Audit: Simulator Fault Isolation, Modular Guard Retention & Full Cross-Layer Parity**:
  - `src/utils/demoScanScenario.ts` strictly gates deterministic simulated faults (`slow`/`critical`/`bad`) behind exact drive ID equality (`BAD_SECTOR_DEMO_DRIVE_ID = 'drive-browser-image-demo-bad-sectors-8mb'`), ensuring zero mutation or false-positive fault injection on physical drives, the healthy OPFS diagnostic image, or user-mounted `.img/.dd/.bin` dumps.
  - `verifyAndDrillSuspectBlock` short-circuits cleanly only for `isBadSectorDemoDriveId(drive.id)` so real retry/drilldown logic on physical hardware remains unchanged.
  - Extraction of `UserRecoveryWizardModal.tsx` into `useWizardWindowLayout` and 6 `recoveryWizard/*` components preserves all `checkRecoveryDestSafetyNative` / WinPE `X:` RAM-disk guards and BitLocker/LUKS volatile overlay controls (verified by `tests/wizardModularizationAndDemo.test.ts`).
  - All manifests, Rust crates, C++ DLLs, Win32 launchers, TS bridges, installer/packaging scripts, CI checks, `README.md`, and `docs/*` are synchronized at **`v4.7.2`** (`2026-12-19`) with zero exposed personal emails or credentials.
- **v4.7.3 Deep Audit: Step 4 Export Escaping, Demo Trace/Report Isolation & Full Cross-Layer Parity**:
  - `src/utils/wizardStep4Export.ts` keeps `buildArtifactCsv` properly RFC-4180 escaped with UTF-8 BOM, while `UserRecoveryWizardModal.tsx` preserves all `checkRecoveryDestSafetyNative` / WinPE `X:` RAM-disk write guards and canonical path confinement across the newly extracted Step 4 components.
  - `describeDemoFaultForLba` and `getDemoFaultSummary` (`src/utils/demoScanScenario.ts`) return `null` for all physical drives, the healthy 8 MB OPFS image, user-mounted `.img/.dd/.bin` dumps, and non-finite LBAs — ensuring simulated callouts in `LbaFileTracerModal`, `ScanCompletionSummaryModal`, and `ReportModal` never leak onto real hardware diagnostics.
  - All manifests, Rust crates, C++ DLLs, Win32 launchers, TS bridges, installer/packaging scripts, CI checks, `README.md`, and active `docs/*` are synchronized at **`v4.7.3`** (`2026-12-19`) with zero exposed personal emails or credentials.
- **v4.7.4 Deep Audit: Execution/Export Hook Isolation, CSV Export Safety & Full Cross-Layer Parity**:
  - `src/hooks/useWizardExportAndDocuments.ts` retains `checkSameDriveOverwriteRisk`, `checkRecoveryDestSafetyNative`, `ramDiskWarning`, and `.dsscan.json` prototype-safe parsing (`parseScanDocumentJson`), ensuring zero regression of WinPE `X:` RAM-disk and same-drive write blocks after extracting export logic out of `UserRecoveryWizardModal.tsx`.
  - Newly exposed CSV artifact export actions (`WizardStep4Toolbar.tsx`, `SimpleExplorerFileView.tsx`) route exclusively through RFC-4180 + UTF-8 BOM `buildArtifactCsv` and `buildArtifactCsvFilename`, and scan runner extraction (`src/hooks/useWizardScanRunner.ts`) preserves volatile key material cleanup (`wipeAllDecryptedOverlays`) and bounded LBA clamping.
  - All manifests, Rust crates, C++ DLLs, Win32 launchers, TS bridges, installer/packaging scripts, CI checks, `README.md`, and active `docs/*` are synchronized at **`v4.7.4`** (`2026-12-19`) with zero exposed personal emails or credentials.
- **v4.7.5 Deep Audit: Dependency Hygiene, Immutability & Cross-Layer Parity**:
  - Removed unused runtime dependencies (`dotenv`, `motion`) and duplicate `vite` entry from `package.json` `dependencies` to reduce supply-chain surface while preserving `devDependencies` build tooling.
  - Extracted `nativeEngine/*`, `deletedFiles/scannerHelpers.ts` (fixed `mergeNumericSpans` to clone initial span objects without mutating caller arrays), and `lbaTracer/tracerTreeHelpers.ts` with 100% re-export compatibility and zero relaxation of Erase/WinPE `X:` system-drive safety guards.
  - Archived pre-`v4.7.0` changelog/worklog entries verbatim under `docs/archive/` and synchronized all live manifests, Rust crates, C++ DLLs, launchers, TS bridges, packaging/CI scripts, `README.md`, and active `docs/*` at **`v4.7.5`** (`2026-12-21`) with zero exposed personal emails or credentials.
- **v4.7.6 Deep Audit: Filesystem Scanner Isolation, Notice Banner Consistency & Full Cross-Layer Parity**:
  - Split `deletedFilesScanner.ts` into `scannerTypes.ts`, `ext4Scanner.ts`, `ntfsScanner.ts`, `fat32Scanner.ts`, and `exfatScanner.ts` while preserving BitLocker/LUKS skip-on-encrypted guards, bounded caps, and WinPE/overwrite safety paths.
  - Standardized danger/warning/demo/success notices across 6 core modals/workbenches via `ModalNoticeBanner` and verified synthetic FS fixtures + React SSR rendering in `tests/deletedFilesFsModulesAndModalUx.test.ts`.
  - Synchronized all live manifests, Rust crates, C++ DLLs, launchers, TS bridges, packaging/CI scripts, `README.md`, and active `docs/*` at **`v4.7.6`** (`2026-12-21`) with zero exposed personal emails or credentials.
- **v4.7.7 Deep Audit: Standalone HTML Report XSS Escaping, Honest Forecast Summaries & Full Cross-Layer Parity**:
  - `src/utils/reportGenerator.ts` (`buildHtmlReportDocument`) escapes all interpolated device models, recommendations, error codes, S.M.A.R.T. rows, and forecast metadata via `escapeHtml` (`&`, `<`, `>`, `"`, `'`) to neutralize stored XSS inside exported standalone HTML certificates.
  - `src/utils/smartFailureForecast.ts` (`buildForecastSummaryFromScanRecord`) derives summaries strictly from matching drive telemetry and returns `null` when insufficient data exists, ensuring zero fabricated predictions across `FleetOverviewDashboard`, `ReportModal`, PDF, CSV, and HTML exports.
  - Split `HealthSummaryDashboard.tsx` (1,831→376 lines) into `src/components/health/{HealthOverviewCards,PredictivePrognosticsPanel,SmartAttributesTablePanel}.tsx` preserving NVMe Conveyance self-test disablement and synchronized all live manifests, native sources, bridges, scripts, CI, `README.md`, and active `docs/*` at **`v4.7.7`** (`2026-12-21`) with zero exposed personal emails or credentials.
- **v4.7.8 Deep Audit: Forecast Threshold Clamping, Retained Erase/WinPE Guards & Full Cross-Layer Parity**:
  - `src/utils/smartFailureForecast.ts` (`normalizeForecastRiskThresholds`, `validateForecastRiskThresholds`) strictly clamps persisted and user-entered forecast thresholds and guarantees monotonic probability ordering (`watch < warning < critical`) and ETA ordering (`criticalEtaDays <= warningEtaDays`), ignoring corrupted `localStorage` entries cleanly.
  - Extracted `tauriIoBridges.ts`, `sectorProbeAndRepair.ts`, and `precisionScanEngine.ts` from `nativeDriveEngine.ts` (4,091→1,240 lines) verbatim with 100% re-export identity, keeping `isSystemOrBootDrive` WinPE `X:` isolation, `isSafeEraseTarget`, and demo fault guards untouched.
  - Synchronized all live manifests, Rust crates, C++ DLLs, launchers, TS bridges, packaging/CI scripts, `README.md`, and active `docs/*` at **`v4.7.8`** (`2026-12-21`) with zero exposed personal emails or credentials.

5. **Security Scan Checklist**:
   - [x] No personal API keys or OAuth tokens in code.
   - [x] No personal email addresses exposed across source, docs, or workflows.
   - [x] Local push script (`git-push-auto.bat`) excluded from GitHub uploads.
   - [x] Release assets restricted strictly to verified Inno Setup Installer / Tauri Desktop Portable & NSIS/MSI / WinPE Standalone binaries.
   - [x] Native OS notifications and Win32 helper commands isolated from command-string interpolation and console popups.
   - [x] Local HTTP native bridge restricted to loopback Origin callers.
   - [x] Kernel retrieval-pointer reads and FFI buffer lengths bounds-checked; Win32 file handles and COM apartments closed/uninitialized on all paths.
   - [x] Directory traversal and file hashing guard against symlink/junction loops; recovery directory writes canonical-confined and CSV export fields sanitized against formula prefix injection.
   - [x] Same-drive overwrite protection and WinPE boot-media (`X:`) isolation protect active/boot volumes at both UI and Rust/Win32 layers.
   - [x] Partition table recovery requires pre-patch raw LBA backup and Diff verification with rollback support; full-surface scans reject partial aborted blocks on resume.
   - [x] Regex filters and S.M.A.R.T. vendor rules guard against nested quantifiers, and imported JSON documents strip prototype-pollution keys.
