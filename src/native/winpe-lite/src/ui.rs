//! Disk Bad Sector Scanner - Ultra-Lightweight WinPE Native Workbench UI (egui 0.29)
//! Slate + Cobalt Blue high-contrast industrial diagnostic UI with zero WebView2 dependencies.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::Arc;
use std::thread;

use egui::{Color32, RichText, Rounding, Stroke, Vec2};

use disksentinel_core::recovery_core::{
    backup_lba_0_33, build_bad_lba_csv, build_winpe_diagnostic_report_text,
    check_fat32_4gb_file_limit, check_winpe_ramdisk_write_risk, collect_winpe_system_telemetry,
    diff_lba_0_33_against_backup, enumerate_physical_drives, execute_hardware_sanitize,
    execute_nist_software_wipe, execute_winpe_power_action, extract_recovered_item_to_file_advanced,
    get_volume_mappings, inspect_bitlocker_at, inspect_carve_buffer_bytes,
    inspect_hardware_sanitize, inspect_luks_at, install_winpe_inf_driver,
    is_output_path_blocked_by_source, is_winpe_environment, launch_companion_winpe_executable,
    launch_winpe_system_tool, query_physical_disk_attributes, read_recovered_item_preview,
    repair_primary_gpt_crc, repair_soft_bad_sector, restore_lba_0_33_from_backup,
    run_ddrescue_clone, save_winpe_diagnostic_bundle, scan_deleted_files_advanced,
    scan_partitions_and_vbr, set_physical_disk_attributes, suggest_safe_winpe_output_root,
    trace_lba_owners, unlock_bitlocker_at, unlock_luks_at, write_mbr_from_selected_candidates,
    ArtifactCategory, ArtifactPreviewData, CarveInspectionHit, CollisionStatus, DdrescueMap,
    LbaTraceHit, MediaTarget, NativeDllAccelerator, PartitionAuditReport, PhysicalDriveInfo,
    RawMediaHandle, RecoveredArtifactItem, RecoveryProgressUpdate, RecoveryScanMode,
    RecoveryScanOptions, ScanDepthMode, ValidationStatus, WinpeSystemTelemetry, WipePattern,
};
use disksentinel_core::smart_db::format_human_bytes;
use disksentinel_core::speed_eta::{
    format_scan_duration, AdaptiveScanProgressInput, AdaptiveScanSnapshot, AdaptiveScanTracker,
};
use disksentinel_core::volume_crypto::{
    validate_bitlocker_recovery_password, wipe_bytes, BitLockerCredential, VolatileDecryptedOverlay,
    VolumeCryptoKind,
};
use disksentinel_core::DSSanitizeCapabilities;

use crate::win32_host::{Win32EguiApp, Win32HostServices};

const COL_BG: Color32 = Color32::from_rgb(9, 13, 22);
const COL_SURFACE: Color32 = Color32::from_rgb(15, 23, 42);
const COL_CARD: Color32 = Color32::from_rgb(30, 41, 59);
const COL_BORDER: Color32 = Color32::from_rgb(51, 65, 85);
const COL_ACCENT: Color32 = Color32::from_rgb(37, 99, 235);
const COL_TEXT: Color32 = Color32::from_rgb(241, 245, 249);
const COL_MUTED: Color32 = Color32::from_rgb(148, 163, 184);
const COL_GOOD: Color32 = Color32::from_rgb(16, 185, 129);
const COL_NORMAL: Color32 = Color32::from_rgb(34, 197, 94);
const COL_SLOW: Color32 = Color32::from_rgb(245, 158, 11);
const COL_CRITICAL: Color32 = Color32::from_rgb(249, 115, 22);
const COL_BAD: Color32 = Color32::from_rgb(239, 68, 68);
const COL_IDLE_CELL: Color32 = Color32::from_rgb(26, 36, 54);

const MAX_GRID_CELLS: usize = 50_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NavTab {
    Dashboard,
    SurfaceGrid,
    FileRecovery,
    PartitionRecovery,
    DdrescueClone,
    RepairSanitize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TargetSelection {
    Drive(usize),
    Image,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CryptoModalKind {
    BitLocker,
    Luks,
}

#[derive(Debug, Clone)]
enum PendingDangerAction {
    RepairSector { lba: u64, count: u32 },
    GptCrcRepair,
    WriteMbr { candidate_ids: Vec<usize> },
    RestoreLbaBackup { path: PathBuf },
    NistWipe { start_lba: u64, count: u64, pattern: WipePattern, verify: bool },
    HardwareSanitize { action_code: u32, label: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RecoverySubTab {
    DeletedAndCarve,
    LbaTracer,
    BitCarver,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CollisionFilter {
    All,
    IntactOnly,
    RiskyOnly,
}

enum WorkerEvent {
    DrivesRefreshed(Vec<PhysicalDriveInfo>, WinpeSystemTelemetry),
    ScanCell {
        cell_idx: usize,
        status: u32,
        latency_ms: f64,
        snapshot: AdaptiveScanSnapshot,
    },
    ScanFinished(String),
    RecoveryProgress(RecoveryProgressUpdate),
    FilesFound(Result<Vec<RecoveredArtifactItem>, String>),
    ExtractFinished(Result<String, String>),
    TraceComplete(Result<Vec<LbaTraceHit>, String>),
    BitCarveComplete(Result<(Vec<u8>, CarveInspectionHit), String>),
    PreviewLoaded(usize, ArtifactPreviewData),
    PartitionsScanned(Result<PartitionAuditReport, String>),
    DdrescueProgress(DdrescueMap, AdaptiveScanSnapshot),
    DdrescueFinished(Result<DdrescueMap, String>),
    WipeProgress(u64, u64, AdaptiveScanSnapshot),
    ActionComplete(Result<String, String>),
    UnlockedOverlay {
        overlay: Arc<VolatileDecryptedOverlay>,
        message: String,
    },
    UnlockFailed(String),
}

pub struct WinpeLiteApp {
    in_winpe: bool,
    dll_accel: NativeDllAccelerator,
    winpe_telemetry: WinpeSystemTelemetry,
    forensic_lock: bool,
    drives: Vec<PhysicalDriveInfo>,
    selection: TargetSelection,
    opened_image: Option<(PathBuf, u64)>,
    image_sector_size: u32,
    overlays: Vec<Arc<VolatileDecryptedOverlay>>,
    active_tab: NavTab,
    status_banner: (bool, String), // (is_error, msg)

    // Surface scan & interactive LBA heatmap
    scan_start_lba: String,
    scan_end_lba: String,
    scan_burst_sectors: u32,
    grid_cells: Vec<u8>, // 0=Untested, 1=Good, 2=Normal, 3=Slow, 4=Critical, 5=Bad
    grid_sectors_per_cell: u64,
    grid_zoom: f32,
    grid_pan_y: f32,
    selected_lba: Option<u64>,
    selected_sector_hex: String,
    scan_snapshot: Option<AdaptiveScanSnapshot>,
    scan_running: bool,
    scan_paused: Arc<AtomicBool>,
    scan_cancel: Arc<AtomicBool>,
    bad_lba_list: Vec<(u64, f64, u32)>,

    // File recovery, LBA tracer & Expert Bit Carver
    recovery_sub_tab: RecoverySubTab,
    recovery_depth: ScanDepthMode,
    recovery_mode: RecoveryScanMode,
    recovery_include_live: bool,
    recovery_partition_idx: Option<usize>,
    recovery_preserve_hierarchy: bool,
    recovery_category: ArtifactCategory,
    recovery_collision_filter: CollisionFilter,
    recovery_progress: Option<RecoveryProgressUpdate>,
    recovery_cancel: Arc<AtomicBool>,
    recovered_items: Vec<RecoveredArtifactItem>,
    selected_item_ids: BTreeSet<usize>,
    file_filter_text: String,
    file_ext_filter: String,
    carve_start_lba: String,
    carve_sector_count: String,
    extract_dest_dir: String,
    file_worker_busy: bool,
    preview_item_id: Option<usize>,
    preview_data: Option<ArtifactPreviewData>,
    lba_trace_input: String,
    lba_trace_hits: Vec<LbaTraceHit>,
    lba_trace_busy: bool,
    bit_carve_lba_input: String,
    bit_carve_byte_count: String,
    bit_carve_hex_input: String,
    bit_carve_result: Option<(Vec<u8>, CarveInspectionHit)>,
    bit_carve_busy: bool,

    // Partition & VBR recovery
    partition_report: Option<PartitionAuditReport>,
    selected_partition_ids: BTreeSet<usize>,
    lba_backup_path: String,
    part_worker_busy: bool,

    // ddrescue Cloning
    dd_dest_img: String,
    dd_map_file: String,
    dd_max_retries: u32,
    dd_map: Option<DdrescueMap>,
    dd_snapshot: Option<AdaptiveScanSnapshot>,
    dd_running: bool,
    dd_cancel: Arc<AtomicBool>,

    // Repair & NIST Sanitize
    repair_lba_input: String,
    repair_count_input: String,
    wipe_start_input: String,
    wipe_count_input: String,
    wipe_pattern: WipePattern,
    wipe_verify_readback: bool,
    wipe_running: bool,
    wipe_cancel: Arc<AtomicBool>,
    wipe_progress: Option<(u64, u64, AdaptiveScanSnapshot)>,
    hw_caps: Option<DSSanitizeCapabilities>,

    // Unlock BitLocker / LUKS Modal
    crypto_modal_open: bool,
    crypto_modal_kind: CryptoModalKind,
    crypto_offset_bytes: u64,
    crypto_secret_input: String,
    crypto_bek_path: Option<PathBuf>,
    crypto_info_note: String,
    crypto_busy: bool,

    // Dual Confirmation Danger Modal & WinPE Power Modal
    danger_action: Option<PendingDangerAction>,
    danger_confirm_text: String,
    winpe_power_confirm: Option<String>,

    // WinPE hot-plug auto-refresh & disk attribute cache
    last_device_change_epoch: u64,
    last_hotplug_refresh: Option<std::time::Instant>,
    active_disk_attrs: Option<(bool, bool)>,

    // Worker event channels
    rx: Option<Receiver<WorkerEvent>>,
    tx: Option<mpsc::Sender<WorkerEvent>>,
}

impl WinpeLiteApp {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        let in_winpe = is_winpe_environment();
        let dll_accel = NativeDllAccelerator::probe_and_load();
        let drives = enumerate_physical_drives();
        let first_target = drives.first().map(|d| MediaTarget::PhysicalDrive(d.drive_index));
        let winpe_telemetry = collect_winpe_system_telemetry(first_target.as_ref());
        let initial_dest = winpe_telemetry.recommended_output_root.clone().unwrap_or_default();
        let mut app = Self {
            in_winpe,
            dll_accel,
            winpe_telemetry,
            forensic_lock: true, // Forensic read-only ON by default!
            drives,
            selection: TargetSelection::Drive(0),
            opened_image: None,
            image_sector_size: 512,
            overlays: Vec::new(),
            active_tab: NavTab::Dashboard,
            status_banner: (
                false,
                if in_winpe {
                    "WinPE 오프라인 복구 준비 완료 — X: 부팅 보호 및 포렌식 잠금이 활성화되었습니다.".to_string()
                } else {
                    "준비 완료 — 포렌식 읽기 전용 잠금이 기본 활성화되어 있습니다.".to_string()
                },
            ),
            scan_start_lba: "0".to_string(),
            scan_end_lba: "0".to_string(),
            scan_burst_sectors: 256,
            grid_cells: vec![0u8; 2000],
            grid_sectors_per_cell: 1,
            grid_zoom: 1.0,
            grid_pan_y: 0.0,
            selected_lba: None,
            selected_sector_hex: String::new(),
            scan_snapshot: None,
            scan_running: false,
            scan_paused: Arc::new(AtomicBool::new(false)),
            scan_cancel: Arc::new(AtomicBool::new(false)),
            bad_lba_list: Vec::new(),

            recovery_sub_tab: RecoverySubTab::DeletedAndCarve,
            recovery_depth: ScanDepthMode::Standard,
            recovery_mode: RecoveryScanMode::Combined,
            recovery_include_live: false,
            recovery_partition_idx: None,
            recovery_preserve_hierarchy: true,
            recovery_category: ArtifactCategory::All,
            recovery_collision_filter: CollisionFilter::All,
            recovery_progress: None,
            recovery_cancel: Arc::new(AtomicBool::new(false)),
            recovered_items: Vec::new(),
            selected_item_ids: BTreeSet::new(),
            file_filter_text: String::new(),
            file_ext_filter: "ALL".to_string(),
            carve_start_lba: "2048".to_string(),
            carve_sector_count: "200000".to_string(),
            extract_dest_dir: initial_dest,
            file_worker_busy: false,
            preview_item_id: None,
            preview_data: None,
            lba_trace_input: "0".to_string(),
            lba_trace_hits: Vec::new(),
            lba_trace_busy: false,
            bit_carve_lba_input: "2048".to_string(),
            bit_carve_byte_count: "65536".to_string(),
            bit_carve_hex_input: String::new(),
            bit_carve_result: None,
            bit_carve_busy: false,

            partition_report: None,
            selected_partition_ids: BTreeSet::new(),
            lba_backup_path: String::new(),
            part_worker_busy: false,

            dd_dest_img: String::new(),
            dd_map_file: String::new(),
            dd_max_retries: 2,
            dd_map: None,
            dd_snapshot: None,
            dd_running: false,
            dd_cancel: Arc::new(AtomicBool::new(false)),

            repair_lba_input: "0".to_string(),
            repair_count_input: "1".to_string(),
            wipe_start_input: "0".to_string(),
            wipe_count_input: "2048".to_string(),
            wipe_pattern: WipePattern::ZeroFill,
            wipe_verify_readback: true,
            wipe_running: false,
            wipe_cancel: Arc::new(AtomicBool::new(false)),
            wipe_progress: None,
            hw_caps: None,

            crypto_modal_open: false,
            crypto_modal_kind: CryptoModalKind::BitLocker,
            crypto_offset_bytes: 0,
            crypto_secret_input: String::new(),
            crypto_bek_path: None,
            crypto_info_note: String::new(),
            crypto_busy: false,

            danger_action: None,
            danger_confirm_text: String::new(),
            winpe_power_confirm: None,

            last_device_change_epoch: 0,
            last_hotplug_refresh: None,
            active_disk_attrs: None,

            rx: Some(rx),
            tx: Some(tx),
        };
        app.sync_bounds_to_active_target();
        app
    }

    fn current_drive(&self) -> Option<&PhysicalDriveInfo> {
        match self.selection {
            TargetSelection::Drive(i) => self.drives.get(i),
            TargetSelection::Image => None,
        }
    }

    fn current_target(&self) -> Option<(MediaTarget, u32, u64)> {
        match self.selection {
            TargetSelection::Drive(i) => self.drives.get(i).map(|d| {
                (
                    MediaTarget::PhysicalDrive(d.drive_index),
                    d.sector_size.max(512),
                    d.total_capacity_bytes,
                )
            }),
            TargetSelection::Image => self
                .opened_image
                .as_ref()
                .map(|(p, sz)| (MediaTarget::ImageFile(p.clone()), self.image_sector_size.max(512), *sz)),
        }
    }

    fn current_target_write_locked(&self) -> (bool, String) {
        if self.forensic_lock {
            return (true, "포렌식 읽기 전용 잠금 ON".to_string());
        }
        if let Some(d) = self.current_drive() {
            if d.write_protected {
                return (true, d.write_protect_reason.clone());
            }
        }
        (false, String::new())
    }

    fn sync_bounds_to_active_target(&mut self) {
        if let Some((target, ss, bytes)) = self.current_target() {
            let secs = bytes / (ss as u64);
            self.scan_start_lba = "0".to_string();
            self.scan_end_lba = secs.saturating_sub(1).to_string();
            let spc = ((secs + MAX_GRID_CELLS as u64 - 1) / MAX_GRID_CELLS as u64).max(1);
            let cell_cnt = ((secs + spc - 1) / spc).clamp(1, MAX_GRID_CELLS as u64) as usize;
            self.grid_sectors_per_cell = spc;
            self.grid_cells = vec![0u8; cell_cnt];
            self.bad_lba_list.clear();
            self.selected_lba = None;
            self.selected_sector_hex.clear();
            self.preview_item_id = None;
            self.preview_data = None;
            self.lba_trace_hits.clear();
            self.bit_carve_result = None;
            self.hw_caps = None;
            self.active_disk_attrs = None;
            let active_idx = self.current_drive().map(|d| d.drive_index);
            if let Some(drive_index) = active_idx {
                if let Ok(caps) = inspect_hardware_sanitize(drive_index) {
                    self.hw_caps = Some(caps);
                }
                self.active_disk_attrs = Some(query_physical_disk_attributes(drive_index));
            }
            if let Some(rec) = suggest_safe_winpe_output_root(
                &self.winpe_telemetry.volumes,
                Some(&target),
                16 * 1024 * 1024,
            ) {
                self.winpe_telemetry.recommended_output_root = Some(rec.clone());
                let cur_trimmed = self.extract_dest_dir.trim();
                let sys_prefix = format!("{}\\", self.winpe_telemetry.system_drive.to_uppercase());
                let on_winpe_ram = self.in_winpe && cur_trimmed.to_uppercase().starts_with(&sys_prefix);
                let cur_blocked = if cur_trimmed.is_empty() || on_winpe_ram {
                    true
                } else {
                    let vols = get_volume_mappings();
                    is_output_path_blocked_by_source(
                        &target,
                        &PathBuf::from(cur_trimmed),
                        &vols,
                    )
                    .is_some()
                };
                if cur_blocked {
                    self.extract_dest_dir = rec.clone();
                    if self.dd_dest_img.trim().is_empty()
                        || (self.in_winpe
                            && self.dd_dest_img.trim().to_uppercase().starts_with(&sys_prefix))
                    {
                        if let MediaTarget::PhysicalDrive(idx) = target {
                            self.dd_dest_img = format!("{}\\disk{}_rescue.img", rec, idx);
                            self.dd_map_file = format!("{}.map.json", self.dd_dest_img);
                        }
                    }
                }
            }
        }
    }

    fn trigger_drive_refresh(&mut self) {
        if self.scan_running || self.dd_running || self.wipe_running {
            self.status_banner = (
                true,
                "스캔/복제/소거 작업 중에는 디스크 목록을 새로고침할 수 없습니다.".to_string(),
            );
            return;
        }
        let cur_t = self.current_target().map(|(t, _, _)| t);
        if let Some(tx) = self.tx.clone() {
            thread::spawn(move || {
                let list = enumerate_physical_drives();
                let tel = collect_winpe_system_telemetry(cur_t.as_ref());
                let _ = tx.send(WorkerEvent::DrivesRefreshed(list, tel));
            });
        }
    }

    fn attach_overlays(&self, mh: &mut RawMediaHandle) {
        mh.overlays = self.overlays.clone();
    }

    fn inspect_sector_hex(&mut self, lba: u64) {
        self.selected_lba = Some(lba);
        let Some((target, ss, _)) = self.current_target() else {
            return;
        };
        match RawMediaHandle::open_readonly(target) {
            Ok(mut mh) => {
                mh.set_sector_size(ss);
                self.attach_overlays(&mut mh);
                match mh.read_decrypted_bytes(lba.saturating_mul(ss as u64), ss.min(512) as usize) {
                    Ok(buf) => {
                        self.selected_sector_hex = format_hex_dump(lba, &buf);
                    }
                    Err(e) => {
                        self.selected_sector_hex = format!("[LBA {} 읽기 실패]\n{}", lba, e);
                    }
                }
            }
            Err(e) => {
                self.selected_sector_hex = format!("[핸들 열기 실패] {}", e);
            }
        }
    }

    fn poll_worker_events(&mut self, ctx: &egui::Context) {
        let mut received = Vec::new();
        if let Some(ref rx) = self.rx {
            while let Ok(ev) = rx.try_recv() {
                received.push(ev);
            }
        }
        if !received.is_empty() {
            ctx.request_repaint();
        }
        for ev in received {
            match ev {
                WorkerEvent::DrivesRefreshed(list, telemetry) => {
                    self.drives = list;
                    self.winpe_telemetry = telemetry;
                    if let TargetSelection::Drive(i) = self.selection {
                        if i >= self.drives.len() {
                            self.selection = TargetSelection::Drive(0);
                        }
                    }
                    self.sync_bounds_to_active_target();
                    self.status_banner = (
                        false,
                        format!(
                            "{}개 물리 디스크 · {}개 마운트 볼륨 새로고침 완료",
                            self.drives.len(),
                            self.winpe_telemetry.volumes.len()
                        ),
                    );
                }
                WorkerEvent::ScanCell {
                    cell_idx,
                    status,
                    latency_ms,
                    snapshot,
                } => {
                    if let Some(cell) = self.grid_cells.get_mut(cell_idx) {
                        let mapped = match status {
                            0 => 1,
                            1 => 2,
                            2 => 3,
                            3 => 4,
                            _ => 5,
                        };
                        if mapped > *cell {
                            *cell = mapped;
                        }
                        if mapped >= 4 && self.bad_lba_list.len() < 5000 {
                            let lba = (cell_idx as u64) * self.grid_sectors_per_cell
                                + self.scan_start_lba.parse::<u64>().unwrap_or(0);
                            self.bad_lba_list.push((lba, latency_ms, status));
                        }
                    }
                    self.scan_snapshot = Some(snapshot);
                }
                WorkerEvent::ScanFinished(msg) => {
                    self.scan_running = false;
                    self.status_banner = (false, msg);
                }
                WorkerEvent::RecoveryProgress(prog) => {
                    self.recovery_progress = Some(prog);
                }
                WorkerEvent::FilesFound(res) => {
                    self.file_worker_busy = false;
                    self.recovery_progress = None;
                    match res {
                        Ok(items) => {
                            self.selected_item_ids.clear();
                            self.preview_item_id = None;
                            self.preview_data = None;
                            let cnt = items.len();
                            self.recovered_items = items;
                            self.status_banner = (false, format!("정밀 복구 후보 {}개 탐지됨", cnt));
                        }
                        Err(e) => self.status_banner = (true, e),
                    }
                }
                WorkerEvent::ExtractFinished(res) => {
                    self.file_worker_busy = false;
                    match res {
                        Ok(m) => self.status_banner = (false, m),
                        Err(e) => self.status_banner = (true, e),
                    }
                }
                WorkerEvent::TraceComplete(res) => {
                    self.lba_trace_busy = false;
                    match res {
                        Ok(hits) => {
                            let cnt = hits.len();
                            self.lba_trace_hits = hits;
                            self.status_banner = (
                                false,
                                if cnt == 0 {
                                    "LBA 역추적 완료: 해당 섹터를 소유한 파일 메타데이터 없음".to_string()
                                } else {
                                    format!("LBA 역추적 완료: 연관 파일 {}건 탐지됨", cnt)
                                },
                            );
                        }
                        Err(e) => self.status_banner = (true, e),
                    }
                }
                WorkerEvent::BitCarveComplete(res) => {
                    self.bit_carve_busy = false;
                    match res {
                        Ok((bytes, hit)) => {
                            self.status_banner = (
                                false,
                                format!(
                                    "비트 카빙 판별: {} ({}, {} bytes, CRC32 {})",
                                    hit.signature_name, hit.extension, hit.estimated_size, hit.crc32_hex
                                ),
                            );
                            self.bit_carve_result = Some((bytes, hit));
                        }
                        Err(e) => self.status_banner = (true, e),
                    }
                }
                WorkerEvent::PreviewLoaded(id, data) => {
                    self.preview_item_id = Some(id);
                    self.preview_data = Some(data);
                }
                WorkerEvent::PartitionsScanned(res) => {
                    self.part_worker_busy = false;
                    match res {
                        Ok(rep) => {
                            self.selected_partition_ids.clear();
                            for id in &rep.optimal_dp_ids {
                                self.selected_partition_ids.insert(*id);
                            }
                            let c = rep.candidates.len();
                            self.partition_report = Some(rep);
                            self.status_banner = (
                                false,
                                format!("파티션 정밀 탐색 완료 ({}개 후보, DP 최적 레이아웃 자동 선택됨)", c),
                            );
                        }
                        Err(e) => self.status_banner = (true, e),
                    }
                }
                WorkerEvent::DdrescueProgress(map, snap) => {
                    self.dd_map = Some(map);
                    self.dd_snapshot = Some(snap);
                }
                WorkerEvent::DdrescueFinished(res) => {
                    self.dd_running = false;
                    match res {
                        Ok(map) => {
                            let (fin, _, _, _, bad) = map.stats_bytes();
                            self.dd_map = Some(map);
                            self.status_banner = (
                                false,
                                format!(
                                    "ddrescue 복제 종료 — 복구됨: {}, 불량 섹터: {}",
                                    format_human_bytes(fin),
                                    format_human_bytes(bad)
                                ),
                            );
                        }
                        Err(e) => self.status_banner = (true, e),
                    }
                }
                WorkerEvent::WipeProgress(done, total, snap) => {
                    self.wipe_progress = Some((done, total, snap));
                }
                WorkerEvent::ActionComplete(res) => {
                    self.wipe_running = false;
                    self.part_worker_busy = false;
                    match res {
                        Ok(m) => self.status_banner = (false, m),
                        Err(e) => self.status_banner = (true, e),
                    }
                }
                WorkerEvent::UnlockedOverlay { overlay, message } => {
                    self.crypto_busy = false;
                    self.crypto_modal_open = false;
                    wipe_bytes_from_string(&mut self.crypto_secret_input);
                    self.overlays
                        .retain(|o| o.volume_offset_bytes != overlay.volume_offset_bytes);
                    self.overlays.push(overlay);
                    self.status_banner = (false, message);
                }
                WorkerEvent::UnlockFailed(err) => {
                    self.crypto_busy = false;
                    self.crypto_info_note = err;
                }
            }
        }
    }

    fn start_surface_scan(&mut self) {
        let Some((target, ss, total_bytes)) = self.current_target() else {
            self.status_banner = (true, "선택된 드라이브 또는 이미지가 없습니다.".to_string());
            return;
        };
        let total_secs = total_bytes / (ss as u64);
        let start = self.scan_start_lba.trim().parse::<u64>().unwrap_or(0);
        let end = self
            .scan_end_lba
            .trim()
            .parse::<u64>()
            .unwrap_or(total_secs.saturating_sub(1))
            .min(total_secs.saturating_sub(1));
        if start >= end {
            self.status_banner = (true, "시작 LBA가 종료 LBA보다 크거나 같습니다.".to_string());
            return;
        }
        let span = end - start + 1;
        let spc = ((span + MAX_GRID_CELLS as u64 - 1) / MAX_GRID_CELLS as u64).max(1);
        let cells = ((span + spc - 1) / spc).clamp(1, MAX_GRID_CELLS as u64) as usize;
        self.grid_sectors_per_cell = spc;
        self.grid_cells = vec![0u8; cells];
        self.bad_lba_list.clear();
        self.scan_running = true;
        self.scan_paused.store(false, Ordering::Relaxed);
        self.scan_cancel.store(false, Ordering::Relaxed);
        self.status_banner = (false, format!("LBA {}..{} 표면 정밀 스캔 시작", start, end));

        let burst = self.scan_burst_sectors.max(1);
        let pause_flag = self.scan_paused.clone();
        let cancel_flag = self.scan_cancel.clone();
        let tx = self.tx.clone().unwrap();

        thread::spawn(move || {
            let mut mh = match RawMediaHandle::open_readonly(target) {
                Ok(mut h) => {
                    h.set_sector_size(ss);
                    h
                }
                Err(e) => {
                    let _ = tx.send(WorkerEvent::ScanFinished(format!("스캔 중단: {}", e)));
                    return;
                }
            };
            let total_scan_bytes = span * (ss as u64);
            let mut tracker = AdaptiveScanTracker::default();
            let mut cur = start;

            while cur <= end {
                if cancel_flag.load(Ordering::Relaxed) {
                    let _ = tx.send(WorkerEvent::ScanFinished("사용자에 의해 스캔이 중지되었습니다.".to_string()));
                    return;
                }
                let mut was_paused = false;
                while pause_flag.load(Ordering::Relaxed) {
                    if cancel_flag.load(Ordering::Relaxed) {
                        let _ = tx.send(WorkerEvent::ScanFinished("스캔이 중지되었습니다.".to_string()));
                        return;
                    }
                    if !was_paused {
                        tracker.set_paused(true, None);
                        was_paused = true;
                    }
                    let done_secs = cur - start;
                    let done_bytes = done_secs * (ss as u64);
                    let pct = if total_scan_bytes > 0 {
                        (done_bytes as f64 / total_scan_bytes as f64) * 100.0
                    } else {
                        0.0
                    };
                    let snap = tracker.update_progress(&AdaptiveScanProgressInput {
                        percent: Some(pct),
                        completed_units: Some(done_secs as f64),
                        total_units: Some(span as f64),
                        scanned_bytes: Some(done_bytes),
                        total_target_bytes: Some(total_scan_bytes),
                        stage_key: Some("surface_scan".to_string()),
                        byte_linear_stage: Some(true),
                        ..Default::default()
                    });
                    let cell_idx = ((done_secs / spc) as usize).min(cells - 1);
                    let _ = tx.send(WorkerEvent::ScanCell {
                        cell_idx,
                        status: 0,
                        latency_ms: 0.0,
                        snapshot: snap,
                    });
                    thread::sleep(std::time::Duration::from_millis(120));
                }
                if was_paused {
                    tracker.set_paused(false, None);
                }

                let take = ((end - cur + 1).min(burst as u64)) as u32;
                let res = mh.scan_lba_block(cur, take);
                tracker.record_io_sample((take as u64) * (ss as u64), res.latency_ms, None);
                cur += take as u64;
                let done_secs = (cur - start).min(span);
                let done_bytes = done_secs * (ss as u64);
                let pct = if total_scan_bytes > 0 {
                    (done_bytes as f64 / total_scan_bytes as f64) * 100.0
                } else {
                    100.0
                };
                let snap = tracker.update_progress(&AdaptiveScanProgressInput {
                    percent: Some(pct),
                    completed_units: Some(done_secs as f64),
                    total_units: Some(span as f64),
                    scanned_bytes: Some(done_bytes),
                    total_target_bytes: Some(total_scan_bytes),
                    stage_key: Some("surface_scan".to_string()),
                    byte_linear_stage: Some(true),
                    ..Default::default()
                });
                let cell_idx = ((((cur - take as u64) - start) / spc) as usize).min(cells - 1);
                let _ = tx.send(WorkerEvent::ScanCell {
                    cell_idx,
                    status: res.status_code,
                    latency_ms: res.latency_ms,
                    snapshot: snap,
                });
            }
            let _ = tx.send(WorkerEvent::ScanFinished(format!(
                "표면 스캔 완료 ({} 섹터 검사)",
                span
            )));
        });
    }

    fn open_crypto_modal(&mut self, kind: CryptoModalKind, offset: u64) {
        self.crypto_modal_kind = kind.clone();
        self.crypto_offset_bytes = offset;
        self.crypto_secret_input.clear();
        self.crypto_bek_path = None;
        self.crypto_info_note = "헤더 검사 중...".to_string();
        self.crypto_modal_open = true;

        if let Some((target, _, _)) = self.current_target() {
            if let Ok(mut mh) = RawMediaHandle::open_readonly(target) {
                self.crypto_info_note = match kind {
                    CryptoModalKind::BitLocker => match inspect_bitlocker_at(&mut mh, offset) {
                        Ok(s) => format!(
                            "{} | {} | VMK {}개",
                            s.encryption_method_label,
                            s.diagnostic_note,
                            s.vmks.len()
                        ),
                        Err(e) => e,
                    },
                    CryptoModalKind::Luks => match inspect_luks_at(&mut mh, offset) {
                        Ok(s) => format!(
                            "LUKS v{} {} | {}",
                            s.version, s.cipher_spec, s.diagnostic_note
                        ),
                        Err(e) => e,
                    },
                };
            }
        }
    }

    fn render_top_bar(&mut self, ctx: &egui::Context, host: &Win32HostServices) {
        egui::TopBottomPanel::top("top_bar")
            .frame(
                egui::Frame::none()
                    .fill(COL_SURFACE)
                    .inner_margin(egui::Margin::symmetric(12.0, 8.0))
                    .stroke(Stroke::new(1.0_f32, COL_BORDER)),
            )
            .show(ctx, |ui| {
                ui.horizontal_wrapped(|ui| {
                    ui.label(
                        RichText::new("DISK BAD SECTOR SCANNER · WinPE LITE")
                            .strong()
                            .size(14.5)
                            .color(COL_TEXT),
                    );
                    ui.separator();

                    let cur_label = match self.selection {
                        TargetSelection::Drive(i) => self
                            .drives
                            .get(i)
                            .map(|d| {
                                format!(
                                    "Disk #{} · {} ({})",
                                    d.drive_index,
                                    d.model,
                                    format_human_bytes(d.total_capacity_bytes)
                                )
                            })
                            .unwrap_or_else(|| "드라이브 없음".to_string()),
                        TargetSelection::Image => self
                            .opened_image
                            .as_ref()
                            .map(|(p, sz)| {
                                format!(
                                    "IMG · {} ({})",
                                    p.file_name().and_then(|n| n.to_str()).unwrap_or("image"),
                                    format_human_bytes(*sz)
                                )
                            })
                            .unwrap_or_else(|| "이미지 없음".to_string()),
                    };

                    let prev_sel = self.selection;
                    egui::ComboBox::from_id_salt("target_drive_combo")
                        .width(290.0)
                        .selected_text(cur_label)
                        .show_ui(ui, |ui| {
                            for (idx, d) in self.drives.iter().enumerate() {
                                let lock_tag = if d.write_protected { "🔒" } else { "⚡" };
                                let txt = format!(
                                    "{} Disk #{} · {} [{}] ({})",
                                    lock_tag,
                                    d.drive_index,
                                    d.model,
                                    d.bus_type,
                                    format_human_bytes(d.total_capacity_bytes)
                                );
                                ui.selectable_value(
                                    &mut self.selection,
                                    TargetSelection::Drive(idx),
                                    txt,
                                );
                            }
                            if let Some((ref p, sz)) = self.opened_image {
                                ui.selectable_value(
                                    &mut self.selection,
                                    TargetSelection::Image,
                                    format!("💿 Image: {} ({})", p.display(), format_human_bytes(sz)),
                                );
                            }
                        });
                    if self.selection != prev_sel {
                        self.sync_bounds_to_active_target();
                    }

                    if matches!(self.selection, TargetSelection::Image) {
                        let prev_ss = self.image_sector_size;
                        egui::ComboBox::from_id_salt("img_sector_sz_combo")
                            .width(86.0)
                            .selected_text(format!("{}B 섹터", self.image_sector_size))
                            .show_ui(ui, |ui| {
                                ui.selectable_value(&mut self.image_sector_size, 512, "512B 섹터");
                                ui.selectable_value(&mut self.image_sector_size, 4096, "4096B (4Kn)");
                            });
                        if self.image_sector_size != prev_ss {
                            self.sync_bounds_to_active_target();
                        }
                    }

                    if ui.button("📂 이미지 열기").clicked() {
                        if let Some(p) = host.pick_open_file(
                            "디스크 이미지 선택 (.img / .dd / .raw / .vhd)",
                            &[("Disk Images", "*.img;*.dd;*.raw;*.bin;*.vhd"), ("All Files", "*.*")],
                        ) {
                            if let Ok(meta) = std::fs::metadata(&p) {
                                let auto_ss = RawMediaHandle::open_readonly(MediaTarget::ImageFile(p.clone()))
                                    .map(|m| m.sector_size)
                                    .unwrap_or(512);
                                self.image_sector_size = auto_ss;
                                self.opened_image = Some((p, meta.len()));
                                self.selection = TargetSelection::Image;
                                self.sync_bounds_to_active_target();
                            }
                        }
                    }

                    if ui.button("🔄 새로고침 (F5)").clicked() {
                        self.trigger_drive_refresh();
                    }

                    ui.separator();

                    // WinPE / Desktop status tag + RAM/X: scratch readout
                    let (pe_txt, pe_col) = if self.in_winpe {
                        (
                            format!("WinPE ({} / {})", self.winpe_telemetry.system_drive, self.winpe_telemetry.firmware_mode),
                            COL_GOOD,
                        )
                    } else {
                        ("Windows 모드 (C: 쓰기 보호)".to_string(), COL_SLOW)
                    };
                    ui.label(RichText::new(pe_txt).size(11.5).color(pe_col));

                    if self.winpe_telemetry.total_ram_bytes > 0 {
                        ui.separator();
                        let ram_txt = format!(
                            "RAM {}/{}",
                            format_human_bytes(self.winpe_telemetry.avail_ram_bytes),
                            format_human_bytes(self.winpe_telemetry.total_ram_bytes)
                        );
                        ui.label(RichText::new(ram_txt).size(11.0).color(COL_MUTED));
                    }

                    if self.in_winpe {
                        ui.separator();
                        ui.menu_button("🧰 WinPE 도구", |ui| {
                            if ui.button("🔌 스토리지 드라이버 로드 (.inf / drvload)").clicked() {
                                if let Some(inf_p) = host.pick_open_file(
                                    "WinPE 런타임 로드할 드라이버 (.inf) 선택",
                                    &[("Windows Driver INF", "*.inf"), ("All Files", "*.*")],
                                ) {
                                    let tx = self.tx.clone().unwrap();
                                    let cur_t = self.current_target().map(|(t, _, _)| t);
                                    thread::spawn(move || {
                                        match install_winpe_inf_driver(&inf_p) {
                                            Ok(msg) => {
                                                let list = enumerate_physical_drives();
                                                let tel = collect_winpe_system_telemetry(cur_t.as_ref());
                                                let _ = tx.send(WorkerEvent::DrivesRefreshed(list, tel));
                                                let _ = tx.send(WorkerEvent::ActionComplete(Ok(msg)));
                                            }
                                            Err(e) => {
                                                let _ = tx.send(WorkerEvent::ActionComplete(Err(e)));
                                            }
                                        }
                                    });
                                }
                                ui.close_menu();
                            }
                            if ui.button("💾 진단/배드섹터 로그 USB 저장").clicked() {
                                let candidate_dir = {
                                    let d = self.extract_dest_dir.trim();
                                    if !d.is_empty() {
                                        Some(PathBuf::from(d))
                                    } else {
                                        self.winpe_telemetry.recommended_output_root.as_ref().map(PathBuf::from)
                                    }
                                };
                                let chosen_dir = candidate_dir.or_else(|| {
                                    host.pick_folder("WinPE 진단 로그(_logs)를 저장할 USB 폴더 선택")
                                });
                                if let Some(dir) = chosen_dir {
                                    let active_idx = self.current_drive().map(|d| d.drive_index);
                                    let ss = self.current_drive().map(|d| d.sector_size).unwrap_or(512);
                                    let txt = build_winpe_diagnostic_report_text(
                                        &self.drives,
                                        &self.winpe_telemetry,
                                        active_idx,
                                        &self.bad_lba_list,
                                    );
                                    let csv_opt = if self.bad_lba_list.is_empty() {
                                        None
                                    } else {
                                        Some(build_bad_lba_csv(&self.bad_lba_list, ss))
                                    };
                                    match save_winpe_diagnostic_bundle(&dir, &txt, csv_opt.as_deref()) {
                                        Ok(saved) => {
                                            self.status_banner = (
                                                false,
                                                format!("세션 진단 로그 USB 저장 완료 -> {}", saved.display()),
                                            );
                                        }
                                        Err(e) => self.status_banner = (true, e),
                                    }
                                }
                                ui.close_menu();
                            }
                            if ui.button("🌐 Full WebView2 UI 열기").clicked() {
                                match launch_companion_winpe_executable("DiskBadSectorScanner_WinPE.exe") {
                                    Ok(m) => self.status_banner = (false, m),
                                    Err(e) => self.status_banner = (true, e),
                                }
                                ui.close_menu();
                            }
                            ui.separator();
                            if ui.button("⌨ 명령 프롬프트 (cmd.exe)").clicked() {
                                match launch_winpe_system_tool("cmd") {
                                    Ok(m) => self.status_banner = (false, m),
                                    Err(e) => self.status_banner = (true, e),
                                }
                                ui.close_menu();
                            }
                            if ui.button("🖴 DiskPart 디스크 관리 CLI").clicked() {
                                match launch_winpe_system_tool("diskpart") {
                                    Ok(m) => self.status_banner = (false, m),
                                    Err(e) => self.status_banner = (true, e),
                                }
                                ui.close_menu();
                            }
                            if ui.button("📝 메모장 / 로그 뷰어 (notepad.exe)").clicked() {
                                match launch_winpe_system_tool("notepad") {
                                    Ok(m) => self.status_banner = (false, m),
                                    Err(e) => self.status_banner = (true, e),
                                }
                                ui.close_menu();
                            }
                            ui.separator();
                            if ui.button("🔄 WinPE 안전 재부팅 (wpeutil)").clicked() {
                                self.winpe_power_confirm = Some("reboot".to_string());
                                ui.close_menu();
                            }
                            if ui.button("⏻ WinPE 시스템 종료 (wpeutil)").clicked() {
                                self.winpe_power_confirm = Some("shutdown".to_string());
                                ui.close_menu();
                            }
                        });
                    }

                    if !host.has_cjk_font() {
                        ui.separator();
                        ui.label(
                            RichText::new("[Notice: Copy malgun.ttf into EXE\\Fonts if glyphs show boxes]")
                                .size(10.5)
                                .color(COL_SLOW),
                        );
                    }

                    ui.separator();
                    ui.label(
                        RichText::new(self.dll_accel.status.summary_badge())
                            .size(11.5)
                            .color(if self.dll_accel.status.is_accelerated() {
                                Color32::from_rgb(96, 165, 250)
                            } else {
                                COL_MUTED
                            }),
                    );

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let (lock_label, lock_fill) = if self.forensic_lock {
                            ("🔒 포렌식 잠금: ON (읽기 전용)", COL_GOOD)
                        } else {
                            ("⚠ 포렌식 잠금: OFF (쓰기 허용)", COL_BAD)
                        };
                        let btn = egui::Button::new(
                            RichText::new(lock_label).strong().color(Color32::WHITE).size(12.0),
                        )
                        .fill(lock_fill)
                        .rounding(Rounding::same(4.0));
                        if ui.add(btn).clicked() {
                            self.forensic_lock = !self.forensic_lock;
                        }

                        if !self.overlays.is_empty() {
                            if ui
                                .button(
                                    RichText::new(format!("🔓 RAM 복호화 {}개", self.overlays.len()))
                                        .color(COL_GOOD),
                                )
                                .clicked()
                            {
                                self.overlays.clear();
                                self.status_banner =
                                    (false, "모든 휘발성 복호화 세션 키가 RAM에서 즉시 소거되었습니다.".to_string());
                            }
                        }
                    });
                });
            });
    }

    fn render_nav_rail(&mut self, ctx: &egui::Context) {
        let rail_w = if ctx.screen_rect().width() < 980.0 {
            174.0
        } else {
            214.0
        };
        egui::SidePanel::left("nav_rail")
            .exact_width(rail_w)
            .resizable(false)
            .frame(
                egui::Frame::none()
                    .fill(COL_SURFACE)
                    .inner_margin(egui::Margin::same(10.0))
                    .stroke(Stroke::new(1.0_f32, COL_BORDER)),
            )
            .show(ctx, |ui| {
                ui.label(
                    RichText::new("진단 · 복구 워크벤치")
                        .size(11.5)
                        .color(COL_MUTED),
                );
                ui.add_space(6.0);

                let tabs = [
                    (NavTab::Dashboard, "1. 대시보드 · S.M.A.R.T."),
                    (NavTab::SurfaceGrid, "2. 표면 검사 · LBA 격자"),
                    (NavTab::FileRecovery, "3. 정밀 복구 · BitLocker/LUKS"),
                    (NavTab::PartitionRecovery, "4. 파티션 · MBR/GPT 복원"),
                    (NavTab::DdrescueClone, "5. ddrescue 디스크 복제"),
                    (NavTab::RepairSanitize, "6. 섹터 수복 · 보안 소거"),
                ];

                for (tab, label) in tabs {
                    let active = self.active_tab == tab;
                    let btn = egui::Button::new(
                        RichText::new(label)
                            .size(if rail_w < 190.0 { 11.5 } else { 12.5 })
                            .color(if active { Color32::WHITE } else { COL_TEXT }),
                    )
                    .min_size(Vec2::new((rail_w - 22.0).max(140.0), 32.0))
                    .fill(if active { COL_ACCENT } else { COL_CARD })
                    .rounding(Rounding::same(5.0));
                    if ui.add(btn).clicked() {
                        self.active_tab = tab;
                    }
                    ui.add_space(4.0);
                }

                ui.add_space(12.0);
                ui.separator();
                ui.add_space(8.0);
                if let Some(d) = self.current_drive() {
                    ui.label(
                        RichText::new(format!("PhysicalDrive{}", d.drive_index))
                            .strong()
                            .color(COL_TEXT),
                    );
                    ui.label(
                        RichText::new(format!(
                            "{} | {}",
                            d.bus_type,
                            if d.is_ssd { "SSD" } else { "HDD" }
                        ))
                        .size(11.5)
                        .color(COL_MUTED),
                    );
                    ui.label(
                        RichText::new(format!("온도: {}°C | 건강도: {:.0}%", d.temperature_celsius, d.health_score))
                            .size(11.5)
                            .color(if d.health_score >= 80.0 {
                                COL_GOOD
                            } else if d.health_score >= 50.0 {
                                COL_SLOW
                            } else {
                                COL_BAD
                            }),
                    );
                    let rul_txt = if d.estimated_remaining_days >= 365 {
                        format!(
                            "예상 수명: 약 {:.1}년 ({}일)",
                            (d.estimated_remaining_days as f64) / 365.25,
                            d.estimated_remaining_days
                        )
                    } else if d.estimated_remaining_days > 0 {
                        format!("예상 수명: {}일", d.estimated_remaining_days)
                    } else {
                        "예상 수명: N/A".to_string()
                    };
                    ui.label(
                        RichText::new(rul_txt)
                            .size(11.0)
                            .color(if d.estimated_remaining_days > 0 && d.estimated_remaining_days <= 120 {
                                COL_BAD
                            } else if d.estimated_remaining_days > 0 && d.estimated_remaining_days <= 365 {
                                COL_SLOW
                            } else {
                                COL_MUTED
                            }),
                    );
                    if !d.volume_letters.is_empty() {
                        ui.add_space(4.0);
                        ui.label(
                            RichText::new(format!("볼륨: {}", d.volume_letters.join(", ")))
                                .size(11.0)
                                .color(COL_MUTED),
                        );
                    }
                    if d.write_protected {
                        ui.add_space(4.0);
                        ui.label(
                            RichText::new("🛡 시스템/부팅 디스크 쓰기 잠금")
                                .size(11.0)
                                .color(COL_SLOW),
                        );
                    }
                }
                if !self.winpe_telemetry.offline_windows_letters.is_empty() {
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new(format!(
                            "🪟 오프라인 OS: {}",
                            self.winpe_telemetry.offline_windows_letters.join(", ")
                        ))
                        .size(11.0)
                        .color(Color32::from_rgb(96, 165, 250)),
                    );
                }
                if self.in_winpe && self.winpe_telemetry.x_drive_total_bytes > 0 {
                    let x_low = self.winpe_telemetry.x_drive_free_bytes < 64 * 1024 * 1024;
                    ui.label(
                        RichText::new(format!(
                            "X: 스크래치 여유 {}",
                            format_human_bytes(self.winpe_telemetry.x_drive_free_bytes)
                        ))
                        .size(11.0)
                        .color(if x_low { COL_BAD } else { COL_MUTED }),
                    );
                }
            });
    }

    fn render_dashboard(&mut self, ui: &mut egui::Ui, host: &Win32HostServices) {
        let Some(d) = self.current_drive().cloned() else {
            ui.label(
                RichText::new("물리 디스크가 선택되지 않았거나 이미지 파일이 열려 있습니다.")
                    .color(COL_MUTED),
            );
            return;
        };

        ui.horizontal_wrapped(|ui| {
            if ui.button("📄 오프라인 진단 리포트 저장 (.txt)").clicked() {
                let default_name = format!("DiskSentinel_WinPE_Report_Disk{}.txt", d.drive_index);
                if let Some(save_p) = host.pick_save_file(
                    "WinPE 오프라인 진단 리포트 저장",
                    &default_name,
                    &[("Text Report", "*.txt"), ("All Files", "*.*")],
                ) {
                    let target = MediaTarget::PhysicalDrive(d.drive_index);
                    let vols = get_volume_mappings();
                    if let Some(blk) = is_output_path_blocked_by_source(&target, &save_p, &vols) {
                        self.status_banner = (true, blk);
                    } else {
                        let txt = build_winpe_diagnostic_report_text(
                            &self.drives,
                            &self.winpe_telemetry,
                            Some(d.drive_index),
                            &self.bad_lba_list,
                        );
                        match std::fs::write(&save_p, txt.as_bytes()) {
                            Ok(_) => {
                                self.status_banner = (
                                    false,
                                    format!("오프라인 진단 리포트 저장 완료 -> {}", save_p.display()),
                                );
                            }
                            Err(e) => self.status_banner = (true, format!("리포트 저장 실패: {}", e)),
                        }
                    }
                }
            }
            if ui.button("📋 진단 요약 클립보드 복사").clicked() {
                let txt = build_winpe_diagnostic_report_text(
                    &self.drives,
                    &self.winpe_telemetry,
                    Some(d.drive_index),
                    &self.bad_lba_list,
                );
                host.set_clipboard_text(&txt);
                self.status_banner = (
                    false,
                    "선택 드라이브 S.M.A.R.T. 및 WinPE 환경 요약이 클립보드에 복사되었습니다.".to_string(),
                );
            }
            if let Some(ref rec) = self.winpe_telemetry.recommended_output_root {
                ui.separator();
                ui.label(
                    RichText::new(format!("권장 안전 저장 경로: {}", rec))
                        .size(11.5)
                        .color(COL_GOOD),
                );
            }
            if self.in_winpe {
                if let Some((is_offline, is_ro)) = self.active_disk_attrs {
                    ui.separator();
                    let attr_txt = format!(
                        "커널 속성: {} / {}",
                        if is_offline { "오프라인" } else { "온라인" },
                        if is_ro { "HW 읽기전용" } else { "쓰기허용" }
                    );
                    ui.label(RichText::new(attr_txt).size(11.0).color(if is_offline || is_ro { COL_SLOW } else { COL_MUTED }));
                    if is_offline {
                        if ui.button("⬆ 디스크 온라인 전환").clicked() {
                            match set_physical_disk_attributes(d.drive_index, Some(true), None) {
                                Ok(m) => {
                                    self.status_banner = (false, m);
                                    self.trigger_drive_refresh();
                                }
                                Err(e) => self.status_banner = (true, e),
                            }
                        }
                    }
                    let ro_btn_lbl = if is_ro { "🔓 HW 읽기전용 해제" } else { "🔒 HW 읽기전용 잠금" };
                    if ui.button(ro_btn_lbl).clicked() {
                        match set_physical_disk_attributes(d.drive_index, None, Some(!is_ro)) {
                            Ok(m) => {
                                self.status_banner = (false, m);
                                self.active_disk_attrs = Some(query_physical_disk_attributes(d.drive_index));
                            }
                            Err(e) => self.status_banner = (true, e),
                        }
                    }
                }
            }
        });
        ui.add_space(6.0);

        ui.horizontal(|ui| {
            let cards = [
                ("장치 모델", d.model.clone(), COL_TEXT),
                (
                    "총 용량 / 섹터",
                    format!(
                        "{} ({}B / {}B)",
                        format_human_bytes(d.total_capacity_bytes),
                        d.sector_size,
                        d.physical_sector_size
                    ),
                    COL_TEXT,
                ),
                (
                    "S.M.A.R.T. 건강도",
                    format!("{} ({:.1}%)", d.health_grade, d.health_score),
                    if d.health_score >= 80.0 {
                        COL_GOOD
                    } else if d.health_score >= 50.0 {
                        COL_SLOW
                    } else {
                        COL_BAD
                    },
                ),
                (
                    "예상 잔여 수명 / POH",
                    format!("{}일 / {}시간", d.estimated_remaining_days, d.power_on_hours),
                    COL_TEXT,
                ),
            ];
            for (k, v, col) in cards {
                egui::Frame::none()
                    .fill(COL_CARD)
                    .stroke(Stroke::new(1.0_f32, COL_BORDER))
                    .rounding(Rounding::same(6.0))
                    .inner_margin(egui::Margin::same(10.0))
                    .show(ui, |ui| {
                        ui.set_min_width(190.0);
                        ui.label(RichText::new(k).size(11.0).color(COL_MUTED));
                        ui.label(RichText::new(v).strong().size(13.0).color(col));
                    });
            }
        });

        ui.add_space(8.0);
        egui::Frame::none()
            .fill(COL_SURFACE)
            .stroke(Stroke::new(1.0_f32, COL_BORDER))
            .rounding(Rounding::same(6.0))
            .inner_margin(egui::Margin::same(10.0))
            .show(ui, |ui| {
                ui.horizontal_wrapped(|ui| {
                    ui.label(format!("시리얼: {}", d.serial_number));
                    ui.separator();
                    ui.label(format!("펌웨어: {}", d.firmware_rev));
                    ui.separator();
                    ui.label(format!("파티션: {} ({})", d.partition_style, d.alignment_status));
                    ui.separator();
                    ui.label(format!(
                        "재할당(05): {} | 보류(C5): {} | 복구불가(C6): {}",
                        d.reallocated_sectors, d.pending_sectors, d.uncorrectable_errors
                    ));
                    if let Some(ref fam) = d.matched_db_family {
                        ui.separator();
                        ui.label(RichText::new(format!("SmartDB: {}", fam)).color(Color32::from_rgb(96, 165, 250)));
                    }
                    if !d.usb_summary.is_empty() {
                        ui.separator();
                        ui.label(format!("USB: {}", d.usb_summary));
                    }
                });
            });

        if !d.encrypted_probes.is_empty() {
            ui.add_space(6.0);
            egui::Frame::none()
                .fill(Color32::from_rgb(40, 28, 12))
                .stroke(Stroke::new(1.0_f32, COL_SLOW))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(8.0))
                .show(ui, |ui| {
                    ui.horizontal_wrapped(|ui| {
                        ui.label(RichText::new("🔐 암호화 볼륨 감지됨:").strong().color(COL_SLOW));
                        for (off, kind, desc) in &d.encrypted_probes {
                            ui.label(format!("@{}MB: {}", off / (1024 * 1024), desc));
                            if ui.button("RAM 복호화 해제").clicked() {
                                let mk = match kind {
                                    VolumeCryptoKind::BitLocker => CryptoModalKind::BitLocker,
                                    VolumeCryptoKind::Luks => CryptoModalKind::Luks,
                                };
                                self.open_crypto_modal(mk, *off);
                            }
                        }
                    });
                });
        }

        if let Some(ref nl) = d.nvme_log {
            ui.add_space(8.0);
            ui.label(RichText::new("NVMe Health Log (02h) 텔레메트리").strong());
            egui::Frame::none()
                .fill(COL_CARD)
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(8.0))
                .show(ui, |ui| {
                    ui.horizontal_wrapped(|ui| {
                        ui.label(format!("가용 스페어: {}% (임계 {}%)", nl.available_spare, nl.available_spare_threshold));
                        ui.separator();
                        ui.label(format!("수명 소모율: {}%", nl.percentage_used));
                        ui.separator();
                        ui.label(format!("누적 읽기/쓰기: {:.2} TB / {:.2} TB", nl.data_units_read_tb, nl.data_units_written_tb));
                        ui.separator();
                        ui.label(format!("비정상 종료: {} | 미디어 오류: {}", nl.unsafe_shutdowns, nl.media_errors));
                    });
                });
        }

        if !self.winpe_telemetry.volumes.is_empty() {
            ui.add_space(8.0);
            ui.label(RichText::new("마운트 볼륨 · 오프라인 Windows 식별 · 안전 저장 대상").strong());
            egui::Frame::none()
                .fill(COL_SURFACE)
                .stroke(Stroke::new(1.0_f32, COL_BORDER))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(8.0))
                .show(ui, |ui| {
                    let mut picked_root: Option<String> = None;
                    let active_idx = d.drive_index;
                    egui::Grid::new("winpe_vol_map_grid")
                        .striped(true)
                        .min_col_width(58.0)
                        .show(ui, |ui| {
                            for h in ["문자", "라벨", "FS", "디스크", "여유 / 전체", "WinPE 판별", "저장 경로"] {
                                ui.label(RichText::new(h).strong().size(11.0).color(COL_MUTED));
                            }
                            ui.end_row();
                            for v in &self.winpe_telemetry.volumes {
                                let same_as_src = v.drive_index == Some(active_idx);
                                let role_label = if v.is_winpe_boot {
                                    "WinPE RAM (저장 금지)"
                                } else if v.is_offline_windows {
                                    "오프라인 Windows OS"
                                } else if v.drive_type == 2 {
                                    "이동식 USB (권장)"
                                } else if same_as_src {
                                    "원본 검사 디스크"
                                } else {
                                    "로컬 볼륨"
                                };
                                let role_col = if v.is_winpe_boot || same_as_src {
                                    COL_SLOW
                                } else if v.is_offline_windows {
                                    Color32::from_rgb(96, 165, 250)
                                } else {
                                    COL_GOOD
                                };
                                ui.label(RichText::new(&v.letter).strong().monospace());
                                ui.label(if v.label.is_empty() { "-" } else { &v.label });
                                ui.label(if v.filesystem.is_empty() { "RAW" } else { &v.filesystem });
                                ui.label(
                                    v.drive_index
                                        .map(|i| format!("#{}", i))
                                        .unwrap_or_else(|| "-".to_string()),
                                );
                                ui.label(format!(
                                    "{} / {}",
                                    format_human_bytes(v.free_bytes),
                                    format_human_bytes(v.total_bytes)
                                ));
                                ui.label(RichText::new(role_label).size(11.0).color(role_col));
                                let can_pick = v.is_writable_candidate && !same_as_src && v.free_bytes > 0;
                                if ui
                                    .add_enabled(can_pick, egui::Button::new("추출 대상으로 설정"))
                                    .clicked()
                                {
                                    picked_root = Some(format!("{}\\DiskSentinel_Recovery", v.letter));
                                }
                                ui.end_row();
                            }
                        });
                    if let Some(root) = picked_root {
                        self.extract_dest_dir = root.clone();
                        if self.dd_dest_img.trim().is_empty() {
                            self.dd_dest_img = format!("{}\\disk{}_rescue.img", root, active_idx);
                            self.dd_map_file = format!("{}.map.json", self.dd_dest_img);
                        }
                        self.status_banner = (false, format!("안전 복구 저장 경로 설정됨: {}", root));
                    }
                });
        }

        ui.add_space(8.0);
        ui.label(RichText::new(format!("S.M.A.R.T. 속성 테이블 ({}개)", d.smart_entries.len())).strong());
        egui::ScrollArea::vertical()
            .id_salt("smart_table_scroll")
            .show(ui, |ui| {
                egui::Grid::new("smart_attr_grid")
                    .striped(true)
                    .min_col_width(50.0)
                    .show(ui, |ui| {
                        for h in ["ID", "속성명", "현재", "최악", "임계", "원시 해석", "상태", "출처"] {
                            ui.label(RichText::new(h).strong().color(COL_MUTED));
                        }
                        ui.end_row();
                        for s in &d.smart_entries {
                            let st_col = match s.health_status {
                                2 => COL_BAD,
                                1 => COL_SLOW,
                                _ => COL_GOOD,
                            };
                            ui.label(&s.id_hex);
                            ui.label(&s.display_name).on_hover_text(&s.description);
                            ui.label(format!("{}", s.current));
                            ui.label(format!("{}", s.worst));
                            ui.label(format!("{}", s.threshold));
                            ui.label(RichText::new(&s.decoded_text).monospace());
                            ui.label(RichText::new(match s.health_status {
                                2 => "위험",
                                1 => "주의",
                                _ => "정상",
                            }).color(st_col));
                            ui.label(RichText::new(s.source_kind).size(11.0).color(COL_MUTED));
                            ui.end_row();
                        }
                    });
            });
    }

    fn render_surface_grid(&mut self, ui: &mut egui::Ui, host: &Win32HostServices) {
        ui.horizontal_wrapped(|ui| {
            ui.label("시작 LBA:");
            ui.add(egui::TextEdit::singleline(&mut self.scan_start_lba).desired_width(95.0));
            ui.label("종료 LBA:");
            ui.add(egui::TextEdit::singleline(&mut self.scan_end_lba).desired_width(110.0));
            ui.label("버스트(섹터):");
            egui::ComboBox::from_id_salt("burst_combo")
                .width(75.0)
                .selected_text(format!("{}", self.scan_burst_sectors))
                .show_ui(ui, |ui| {
                    for b in [64u32, 128, 256, 512, 1024] {
                        ui.selectable_value(&mut self.scan_burst_sectors, b, format!("{}", b));
                    }
                });

            if !self.scan_running {
                if ui
                    .add(egui::Button::new("▶ 정밀 표면 스캔 시작").fill(COL_ACCENT))
                    .clicked()
                {
                    self.start_surface_scan();
                }
            } else {
                let paused = self.scan_paused.load(Ordering::Relaxed);
                if ui
                    .button(if paused { "▶ 재개" } else { "⏸ 일시정지" })
                    .clicked()
                {
                    self.scan_paused.store(!paused, Ordering::Relaxed);
                }
                if ui.add(egui::Button::new("⏹ 중지").fill(COL_BAD)).clicked() {
                    self.scan_cancel.store(true, Ordering::Relaxed);
                }
            }

            ui.separator();
            ui.label(format!("확대: {:.1}x", self.grid_zoom));
            if ui.button("−").clicked() {
                self.grid_zoom = (self.grid_zoom * 0.75).max(1.0);
            }
            if ui.button("+").clicked() {
                self.grid_zoom = (self.grid_zoom * 1.35).min(16.0);
            }
            if ui.button("리셋").clicked() {
                self.grid_zoom = 1.0;
                self.grid_pan_y = 0.0;
            }
        });

        if let Some(ref snap) = self.scan_snapshot {
            ui.add_space(6.0);
            let ss = self
                .current_target()
                .map(|(_, s, _)| s as u64)
                .unwrap_or(512);
            let s_lba = self.scan_start_lba.trim().parse::<u64>().unwrap_or(0);
            let e_lba = self.scan_end_lba.trim().parse::<u64>().unwrap_or(s_lba);
            let span_bytes = e_lba.saturating_sub(s_lba).saturating_add(1).saturating_mul(ss);
            let pct = if span_bytes > 0 {
                ((snap.scanned_bytes as f64 / span_bytes as f64) * 100.0).clamp(0.0, 100.0)
            } else {
                0.0
            };
            let frac = (pct / 100.0) as f32;
            let eta_txt = snap
                .eta_seconds
                .map(|s| format_scan_duration(s as f64, true))
                .unwrap_or_else(|| "계산 중...".to_string());
            let bar_txt = format!(
                "{:.1}% | 속도: {:.1} MB/s (SI) | 경과: {} | 남은 시간(ETA): {}",
                pct,
                snap.speed_mb_sec,
                format_scan_duration(snap.active_elapsed_sec as f64, true),
                eta_txt
            );
            ui.add(egui::ProgressBar::new(frac).text(bar_txt));
        }

        ui.add_space(6.0);
        let avail = ui.available_size();
        let grid_w = (avail.x * 0.62).max(360.0);
        let grid_h = (avail.y - 12.0).max(260.0);

        ui.horizontal_top(|ui| {
            // Left: 50,000-cell LBA Heatmap Canvas
            let (rect, resp) =
                ui.allocate_exact_size(Vec2::new(grid_w, grid_h), egui::Sense::click_and_drag());
            let painter = ui.painter_at(rect);
            painter.rect_filled(rect, Rounding::same(4.0), COL_SURFACE);
            painter.rect_stroke(rect, Rounding::same(4.0), Stroke::new(1.0_f32, COL_BORDER));

            if resp.dragged() {
                self.grid_pan_y = (self.grid_pan_y - resp.drag_delta().y).max(0.0);
            }

            let cell_px = (6.0 * self.grid_zoom).clamp(4.0, 32.0);
            let cols = ((rect.width() - 8.0) / cell_px).floor().max(1.0) as usize;
            let total_rows = (self.grid_cells.len() + cols - 1) / cols;
            let max_pan = ((total_rows as f32 * cell_px) - rect.height() + 8.0).max(0.0);
            self.grid_pan_y = self.grid_pan_y.clamp(0.0, max_pan);

            let first_row = (self.grid_pan_y / cell_px).floor() as usize;
            let vis_rows = ((rect.height() / cell_px).ceil() as usize) + 2;
            let start_idx = first_row * cols;
            let end_idx = ((first_row + vis_rows) * cols).min(self.grid_cells.len());
            let base_lba = self.scan_start_lba.parse::<u64>().unwrap_or(0);

            for idx in start_idx..end_idx {
                let r = idx / cols;
                let c = idx % cols;
                let x = rect.left() + 4.0 + (c as f32) * cell_px;
                let y = rect.top() + 4.0 + (r as f32) * cell_px - self.grid_pan_y;
                if y + cell_px < rect.top() || y > rect.bottom() {
                    continue;
                }
                let color = match self.grid_cells[idx] {
                    1 => COL_GOOD,
                    2 => COL_NORMAL,
                    3 => COL_SLOW,
                    4 => COL_CRITICAL,
                    5 => COL_BAD,
                    _ => COL_IDLE_CELL,
                };
                let cell_rect = egui::Rect::from_min_size(
                    egui::pos2(x, y),
                    Vec2::splat((cell_px - 1.0).max(2.0)),
                );
                painter.rect_filled(cell_rect, Rounding::ZERO, color);
            }

            if resp.clicked() {
                if let Some(pos) = resp.interact_pointer_pos() {
                    let rx = ((pos.x - rect.left() - 4.0) / cell_px).floor() as isize;
                    let ry = ((pos.y - rect.top() - 4.0 + self.grid_pan_y) / cell_px).floor()
                        as isize;
                    if rx >= 0 && ry >= 0 && (rx as usize) < cols {
                        let idx = (ry as usize) * cols + (rx as usize);
                        if idx < self.grid_cells.len() {
                            let lba = base_lba + (idx as u64) * self.grid_sectors_per_cell;
                            self.inspect_sector_hex(lba);
                        }
                    }
                }
            }

            // Right: Sector Hex Dump + Bad Sector Quick Jump
            ui.vertical(|ui| {
                ui.set_min_width((avail.x - grid_w - 16.0).max(240.0));
                if let Some(lba) = self.selected_lba {
                    ui.label(RichText::new(format!("선택 섹터 LBA #{}", lba)).strong());
                    ui.horizontal_wrapped(|ui| {
                        if ui.button("🔧 이 LBA 수복 이동").clicked() {
                            self.repair_lba_input = lba.to_string();
                            self.active_tab = NavTab::RepairSanitize;
                        }
                        if ui.button("🔍 주변 카빙").clicked() {
                            self.carve_start_lba = lba.saturating_sub(64).to_string();
                            self.carve_sector_count = "65536".to_string();
                            self.recovery_mode = RecoveryScanMode::RawCarving;
                            self.recovery_sub_tab = RecoverySubTab::DeletedAndCarve;
                            self.active_tab = NavTab::FileRecovery;
                        }
                        if ui.button("🧬 LBA 파일 역추적").clicked() {
                            self.lba_trace_input = lba.to_string();
                            self.recovery_sub_tab = RecoverySubTab::LbaTracer;
                            self.active_tab = NavTab::FileRecovery;
                        }
                    });
                    egui::ScrollArea::vertical()
                        .id_salt("sector_hex_scroll")
                        .max_height((grid_h * 0.56).max(150.0))
                        .show(ui, |ui| {
                            ui.label(
                                RichText::new(&self.selected_sector_hex)
                                    .monospace()
                                    .size(11.0),
                            );
                        });
                } else {
                    ui.label(RichText::new("격자 셀을 클릭하면 섹터 512B Hex 덤프를 표시합니다.").color(COL_MUTED));
                }

                ui.add_space(6.0);
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new(format!("지연/불량 LBA 목록 ({}개)", self.bad_lba_list.len())).strong());
                    if !self.bad_lba_list.is_empty() {
                        if ui.button("⏭ 첫 불량 이동").clicked() {
                            if let Some(&(first_lba, _, _)) = self.bad_lba_list.first() {
                                self.inspect_sector_hex(first_lba);
                            }
                        }
                        if ui.button("💾 CSV 내보내기").clicked() {
                            let ss = self.current_target().map(|(_, s, _)| s).unwrap_or(512);
                            if let Some(save_p) = host.pick_save_file(
                                "지연/불량 LBA 목록 CSV 저장",
                                "bad_sectors_lba.csv",
                                &[("CSV File", "*.csv"), ("All Files", "*.*")],
                            ) {
                                let blocked = self.current_target().and_then(|(t, _, _)| {
                                    let vols = get_volume_mappings();
                                    is_output_path_blocked_by_source(&t, &save_p, &vols)
                                });
                                if let Some(b) = blocked {
                                    self.status_banner = (true, b);
                                } else {
                                    let csv = build_bad_lba_csv(&self.bad_lba_list, ss);
                                    match std::fs::write(&save_p, csv.as_bytes()) {
                                        Ok(_) => {
                                            self.status_banner = (
                                                false,
                                                format!("불량 LBA {}건 CSV 저장 완료 -> {}", self.bad_lba_list.len(), save_p.display()),
                                            );
                                        }
                                        Err(e) => self.status_banner = (true, format!("CSV 저장 실패: {}", e)),
                                    }
                                }
                            }
                        }
                    }
                });
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new("■ <10ms").size(10.5).color(COL_GOOD));
                    ui.label(RichText::new("■ <50ms").size(10.5).color(COL_NORMAL));
                    ui.label(RichText::new("■ <150ms").size(10.5).color(COL_SLOW));
                    ui.label(RichText::new("■ ≥150ms").size(10.5).color(COL_CRITICAL));
                    ui.label(RichText::new("■ 불량 I/O").size(10.5).color(COL_BAD));
                });
                let bad_preview: Vec<(u64, f64, u32)> =
                    self.bad_lba_list.iter().take(200).copied().collect();
                egui::ScrollArea::vertical()
                    .id_salt("bad_lba_list_scroll")
                    .show(ui, |ui| {
                        for (lba, lat, st) in bad_preview {
                            let col = if st >= 4 { COL_BAD } else { COL_SLOW };
                            if ui
                                .selectable_label(
                                    self.selected_lba == Some(lba),
                                    RichText::new(format!("LBA {} ({:.1}ms)", lba, lat)).color(col),
                                )
                                .clicked()
                            {
                                self.inspect_sector_hex(lba);
                            }
                        }
                    });
            });
        });
    }

    fn render_file_recovery(&mut self, ui: &mut egui::Ui, host: &Win32HostServices) {
        // Sub-tab switcher & Volume Crypto unlock bar
        ui.horizontal_wrapped(|ui| {
            let sub_tabs = [
                (RecoverySubTab::DeletedAndCarve, "🗂 통합 삭제/카빙 복구"),
                (RecoverySubTab::LbaTracer, "🧬 LBA 파일 역추적 (Tracer)"),
                (RecoverySubTab::BitCarver, "🔬 전문가 비트 카빙 (Hex/LBA)"),
            ];
            for (st, label) in sub_tabs {
                let active = self.recovery_sub_tab == st;
                let btn = egui::Button::new(
                    RichText::new(label)
                        .size(12.0)
                        .color(if active { Color32::WHITE } else { COL_TEXT }),
                )
                .fill(if active { COL_ACCENT } else { COL_CARD })
                .rounding(Rounding::same(4.0));
                if ui.add(btn).clicked() {
                    self.recovery_sub_tab = st;
                }
            }

            ui.separator();
            let probes = self
                .current_drive()
                .map(|d| d.encrypted_probes.clone())
                .unwrap_or_default();
            for (off, kind, _) in &probes {
                if ui
                    .button(format!("🔐 해제 @{}MB", off / (1024 * 1024)))
                    .clicked()
                {
                    let mk = match kind {
                        VolumeCryptoKind::BitLocker => CryptoModalKind::BitLocker,
                        VolumeCryptoKind::Luks => CryptoModalKind::Luks,
                    };
                    self.open_crypto_modal(mk, *off);
                }
            }
            if ui.button("🔑 BitLocker/LUKS 수동 해제").clicked() {
                self.open_crypto_modal(CryptoModalKind::BitLocker, 0);
            }
            if !self.overlays.is_empty() {
                ui.label(
                    RichText::new(format!("🔓 복호화 오버레이 {}개 활성", self.overlays.len()))
                        .size(11.5)
                        .color(COL_GOOD),
                );
            }
        });

        ui.add_space(6.0);
        ui.separator();
        ui.add_space(6.0);

        match self.recovery_sub_tab {
            RecoverySubTab::DeletedAndCarve => self.render_recovery_deleted_and_carve(ui, host),
            RecoverySubTab::LbaTracer => self.render_recovery_lba_tracer(ui),
            RecoverySubTab::BitCarver => self.render_recovery_bit_carver(ui, host),
        }
    }

    fn render_recovery_deleted_and_carve(&mut self, ui: &mut egui::Ui, host: &Win32HostServices) {
        // Scan configuration controls
        ui.horizontal_wrapped(|ui| {
            ui.label("탐색 깊이:");
            egui::ComboBox::from_id_salt("rec_depth_combo")
                .width(155.0)
                .selected_text(self.recovery_depth.label())
                .show_ui(ui, |ui| {
                    for d in [ScanDepthMode::Standard, ScanDepthMode::Deep, ScanDepthMode::Full] {
                        ui.selectable_value(&mut self.recovery_depth, d, d.label());
                    }
                });

            ui.label("스캔 모드:");
            let mode_label = |m: RecoveryScanMode| -> &'static str {
                match m {
                    RecoveryScanMode::FilesystemAndJournal => "FS + 저널 + 휴지통",
                    RecoveryScanMode::RawCarving => "RAW 28종 카빙만",
                    RecoveryScanMode::Combined => "통합 (FS+저널+28종 카빙)",
                }
            };
            egui::ComboBox::from_id_salt("rec_mode_combo")
                .width(175.0)
                .selected_text(mode_label(self.recovery_mode))
                .show_ui(ui, |ui| {
                    for m in [
                        RecoveryScanMode::Combined,
                        RecoveryScanMode::FilesystemAndJournal,
                        RecoveryScanMode::RawCarving,
                    ] {
                        ui.selectable_value(&mut self.recovery_mode, m, mode_label(m));
                    }
                });

            ui.checkbox(&mut self.recovery_include_live, "활성(정상) 파일 포함");

            if let Some(ref rep) = self.partition_report {
                let selected_part_lbl = match self.recovery_partition_idx {
                    None => format!("전체 파티션 ({}개)", rep.candidates.len()),
                    Some(idx) => rep
                        .candidates
                        .get(idx)
                        .map(|c| format!("P{}: {} @LBA {}", idx + 1, c.filesystem, c.start_lba))
                        .unwrap_or_else(|| "전체 파티션".to_string()),
                };
                egui::ComboBox::from_id_salt("rec_part_combo")
                    .width(175.0)
                    .selected_text(selected_part_lbl)
                    .show_ui(ui, |ui| {
                        ui.selectable_value(&mut self.recovery_partition_idx, None, "전체 파티션 스캔");
                        for (idx, c) in rep.candidates.iter().enumerate() {
                            ui.selectable_value(
                                &mut self.recovery_partition_idx,
                                Some(idx),
                                format!(
                                    "P{}: {} ({} @LBA {})",
                                    idx + 1,
                                    c.filesystem,
                                    format_human_bytes(c.size_bytes),
                                    c.start_lba
                                ),
                            );
                        }
                    });
            }

            ui.label("카빙 시작 LBA:");
            ui.add(egui::TextEdit::singleline(&mut self.carve_start_lba).desired_width(72.0));
            ui.label("섹터 수:");
            ui.add(egui::TextEdit::singleline(&mut self.carve_sector_count).desired_width(78.0));

            if ui
                .add_enabled(
                    !self.file_worker_busy,
                    egui::Button::new("🚀 통합 정밀 복구 스캔").fill(COL_ACCENT),
                )
                .clicked()
            {
                if let Some((target, ss, _)) = self.current_target() {
                    let part_off = self.recovery_partition_idx.and_then(|idx| {
                        self.partition_report
                            .as_ref()
                            .and_then(|r| r.candidates.get(idx))
                            .map(|c| c.start_lba.saturating_mul(ss as u64))
                    });
                    let opts = RecoveryScanOptions {
                        depth: self.recovery_depth,
                        mode: self.recovery_mode,
                        include_live_active: self.recovery_include_live,
                        partition_offset_bytes: part_off,
                        carve_start_lba: self.carve_start_lba.trim().parse::<u64>().unwrap_or(0),
                        carve_sector_count: self
                            .carve_sector_count
                            .trim()
                            .parse::<u64>()
                            .unwrap_or(0),
                        max_results: match self.recovery_depth {
                            ScanDepthMode::Standard => 4_000,
                            ScanDepthMode::Deep => 12_000,
                            ScanDepthMode::Full => 30_000,
                        },
                    };
                    self.file_worker_busy = true;
                    self.preview_item_id = None;
                    self.preview_data = None;
                    self.recovery_cancel.store(false, Ordering::Relaxed);
                    self.recovery_progress = Some(RecoveryProgressUpdate {
                        stage: "스캔 초기화 중...".to_string(),
                        percent: 1.0,
                        found_count: 0,
                    });
                    let overlays = self.overlays.clone();
                    let cancel = self.recovery_cancel.clone();
                    let tx = self.tx.clone().unwrap();
                    thread::spawn(move || {
                        let res = RawMediaHandle::open_readonly(target).and_then(|mut mh| {
                            mh.set_sector_size(ss);
                            mh.overlays = overlays;
                            scan_deleted_files_advanced(&mut mh, &opts, &cancel, |upd| {
                                let _ = tx.send(WorkerEvent::RecoveryProgress(upd));
                            })
                        });
                        let _ = tx.send(WorkerEvent::FilesFound(res));
                    });
                }
            }

            if self.file_worker_busy {
                if ui.button("⏹ 스캔 중단").clicked() {
                    self.recovery_cancel.store(true, Ordering::Relaxed);
                }
            }
        });

        if let Some(ref prog) = self.recovery_progress {
            ui.add_space(4.0);
            ui.add(
                egui::ProgressBar::new((prog.percent / 100.0).clamp(0.0, 1.0))
                    .show_percentage()
                    .text(format!("{} (탐지 {}개)", prog.stage, prog.found_count)),
            );
        }

        ui.add_space(6.0);
        // Filter & Extraction Controls
        ui.horizontal_wrapped(|ui| {
            ui.label("검색:");
            ui.add(egui::TextEdit::singleline(&mut self.file_filter_text).desired_width(135.0));

            ui.label("분류:");
            egui::ComboBox::from_id_salt("cat_filter_combo")
                .width(120.0)
                .selected_text(self.recovery_category.label())
                .show_ui(ui, |ui| {
                    for c in [
                        ArtifactCategory::All,
                        ArtifactCategory::Documents,
                        ArtifactCategory::Images,
                        ArtifactCategory::VideoAudio,
                        ArtifactCategory::Archives,
                        ArtifactCategory::DatabaseExec,
                        ArtifactCategory::SystemOther,
                    ] {
                        ui.selectable_value(&mut self.recovery_category, c, c.label());
                    }
                });

            ui.label("충돌 상태:");
            let col_lbl = |cf: CollisionFilter| -> &'static str {
                match cf {
                    CollisionFilter::All => "전체 상태",
                    CollisionFilter::IntactOnly => "완전 보존만",
                    CollisionFilter::RiskyOnly => "덮어쓰기/미상",
                }
            };
            egui::ComboBox::from_id_salt("collision_filter_combo")
                .width(105.0)
                .selected_text(col_lbl(self.recovery_collision_filter))
                .show_ui(ui, |ui| {
                    for cf in [
                        CollisionFilter::All,
                        CollisionFilter::IntactOnly,
                        CollisionFilter::RiskyOnly,
                    ] {
                        ui.selectable_value(&mut self.recovery_collision_filter, cf, col_lbl(cf));
                    }
                });

            ui.label("확장자:");
            egui::ComboBox::from_id_salt("ext_filter_combo")
                .width(78.0)
                .selected_text(&self.file_ext_filter)
                .show_ui(ui, |ui| {
                    for ext in [
                        "ALL", "JPG", "PNG", "PDF", "DOCX", "XLSX", "PPTX", "ZIP", "RAR", "7Z",
                        "MP4", "WAV", "SQLITE", "EXE", "CR2", "PSD", "BIN",
                    ] {
                        ui.selectable_value(&mut self.file_ext_filter, ext.to_string(), ext);
                    }
                });

            ui.separator();
            ui.checkbox(&mut self.recovery_preserve_hierarchy, "폴더 트리 복원");
            ui.label("추출 경로:");
            ui.add(egui::TextEdit::singleline(&mut self.extract_dest_dir).desired_width(175.0));
            if ui.button("📁 선택").clicked() {
                if let Some(dir) = host.pick_folder("복구 파일을 저장할 안전한 대상 드라이브/폴더 선택") {
                    self.extract_dest_dir = dir.display().to_string();
                }
            }
        });

        let q = self.file_filter_text.to_ascii_lowercase();
        let ext_f = self.file_ext_filter.clone();
        let cat_f = self.recovery_category;
        let col_f = self.recovery_collision_filter;

        let visible_ids: Vec<usize> = self
            .recovered_items
            .iter()
            .filter(|it| {
                if !q.is_empty()
                    && !it.filename.to_ascii_lowercase().contains(&q)
                    && !it.full_path.to_ascii_lowercase().contains(&q)
                {
                    return false;
                }
                if cat_f != ArtifactCategory::All && it.category != cat_f {
                    return false;
                }
                if ext_f != "ALL" && !it.extension.eq_ignore_ascii_case(&ext_f) {
                    return false;
                }
                match col_f {
                    CollisionFilter::All => true,
                    CollisionFilter::IntactOnly => matches!(
                        it.collision_status,
                        CollisionStatus::Intact | CollisionStatus::CarvedUnallocated
                    ),
                    CollisionFilter::RiskyOnly => matches!(
                        it.collision_status,
                        CollisionStatus::PartiallyOverwritten
                            | CollisionStatus::HeavilyOverwritten
                            | CollisionStatus::EncryptedLocked
                            | CollisionStatus::Unknown
                    ),
                }
            })
            .map(|it| it.id)
            .collect();

        ui.add_space(4.0);
        ui.horizontal_wrapped(|ui| {
            ui.label(
                RichText::new(format!(
                    "표시됨: {} / 총 {}개",
                    visible_ids.len(),
                    self.recovered_items.len()
                ))
                .size(11.5)
                .color(COL_MUTED),
            );
            if ui.button("표시 항목 전체 선택").clicked() {
                for id in &visible_ids {
                    self.selected_item_ids.insert(*id);
                }
            }
            if ui.button("선택 해제").clicked() {
                self.selected_item_ids.clear();
            }

            if ui
                .add_enabled(
                    !self.file_worker_busy && !self.selected_item_ids.is_empty(),
                    egui::Button::new(format!("💾 선택 {}개 복구 추출", self.selected_item_ids.len()))
                        .fill(COL_GOOD),
                )
                .clicked()
            {
                let dest = PathBuf::from(self.extract_dest_dir.trim());
                if self.extract_dest_dir.trim().is_empty() {
                    self.status_banner = (true, "복구 파일을 저장할 대상 폴더를 먼저 선택하세요.".to_string());
                } else if let Some((target, ss, _)) = self.current_target() {
                    let vols = get_volume_mappings();
                    let chosen: Vec<RecoveredArtifactItem> = self
                        .recovered_items
                        .iter()
                        .filter(|it| self.selected_item_ids.contains(&it.id))
                        .cloned()
                        .collect();
                    let est_bytes: u64 = chosen.iter().map(|i| i.size_bytes).sum();
                    let ram_risk = check_winpe_ramdisk_write_risk(
                        &dest,
                        self.in_winpe,
                        &self.winpe_telemetry.system_drive,
                        self.winpe_telemetry.x_drive_free_bytes,
                        est_bytes,
                    );
                    let fat_blk = chosen
                        .iter()
                        .find_map(|item| check_fat32_4gb_file_limit(&dest, &vols, item.size_bytes));
                    if let Some(blk) = is_output_path_blocked_by_source(&target, &dest, &vols) {
                        self.status_banner = (true, blk);
                    } else if let Some(fat_err) = fat_blk {
                        self.status_banner = (true, fat_err);
                    } else if let Some(ram_blk) = ram_risk.as_ref().filter(|m| m.contains("차단")) {
                        self.status_banner = (true, ram_blk.clone());
                    } else {
                        let overlays = self.overlays.clone();
                        let preserve = self.recovery_preserve_hierarchy;
                        let tx = self.tx.clone().unwrap();
                        let ram_caution = ram_risk;
                        self.file_worker_busy = true;
                        thread::spawn(move || {
                            let res = RawMediaHandle::open_readonly(target).and_then(|mut mh| {
                                mh.set_sector_size(ss);
                                mh.overlays = overlays;
                                let mut ok_cnt = 0usize;
                                let mut total_bytes = 0u64;
                                let mut padded_secs = 0u64;
                                let mut last_err = String::new();
                                for item in &chosen {
                                    match extract_recovered_item_to_file_advanced(
                                        &mut mh,
                                        item,
                                        &dest,
                                        preserve,
                                    ) {
                                        Ok(rep) => {
                                            ok_cnt += 1;
                                            total_bytes += rep.bytes_written;
                                            padded_secs += rep.zero_padded_sectors;
                                        }
                                        Err(e) => last_err = e,
                                    }
                                }
                                if ok_cnt == 0 && !last_err.is_empty() {
                                    Err(last_err)
                                } else {
                                    let base = format!(
                                        "{}/{}개 복구 완료 ({}, Zero-Pad 불량 섹터: {}개) -> {}",
                                        ok_cnt,
                                        chosen.len(),
                                        format_human_bytes(total_bytes),
                                        padded_secs,
                                        dest.display()
                                    );
                                    if let Some(warn) = ram_caution {
                                        Ok(format!("{} — ⚠ {}", base, warn))
                                    } else {
                                        Ok(base)
                                    }
                                }
                            });
                            let _ = tx.send(WorkerEvent::ExtractFinished(res));
                        });
                    }
                }
            }
        });

        ui.add_space(6.0);
        let visible_set: BTreeSet<usize> = visible_ids.into_iter().collect();
        let avail_h = ui.available_height();
        let table_h = if self.preview_data.is_some() {
            (avail_h - 220.0).max(150.0)
        } else {
            avail_h.max(180.0)
        };

        let mut inspect_req: Option<RecoveredArtifactItem> = None;
        let mut toggle_ids: Vec<(usize, bool)> = Vec::new();

        egui::ScrollArea::vertical()
            .id_salt("recovered_files_scroll")
            .max_height(table_h)
            .show(ui, |ui| {
                egui::Grid::new("recovered_files_grid")
                    .striped(true)
                    .show(ui, |ui| {
                        for h in [
                            "선택",
                            "검사",
                            "파일명 / 원래 경로",
                            "출처",
                            "충돌 상태",
                            "크기",
                            "시작 LBA",
                            "삭제 시각",
                            "검증 · 비고",
                        ] {
                            ui.label(RichText::new(h).strong().color(COL_MUTED));
                        }
                        ui.end_row();
                        for it in &self.recovered_items {
                            if !visible_set.contains(&it.id) {
                                continue;
                            }
                            let mut checked = self.selected_item_ids.contains(&it.id);
                            if ui.checkbox(&mut checked, "").changed() {
                                toggle_ids.push((it.id, checked));
                            }
                            let is_prev = self.preview_item_id == Some(it.id);
                            if ui.selectable_label(is_prev, "👁").clicked() {
                                inspect_req = Some(it.clone());
                            }
                            ui.vertical(|ui| {
                                ui.label(RichText::new(&it.filename).strong().color(COL_TEXT));
                                if it.full_path != it.filename && !it.full_path.is_empty() {
                                    ui.label(
                                        RichText::new(&it.full_path).size(10.5).color(COL_MUTED),
                                    );
                                }
                            });
                            ui.label(
                                RichText::new(format!("{} [{}]", it.filesystem, it.source_kind.short_label()))
                                    .size(11.0),
                            );
                            let col_color = match it.collision_status {
                                CollisionStatus::Intact | CollisionStatus::CarvedUnallocated => {
                                    COL_GOOD
                                }
                                CollisionStatus::PartiallyOverwritten => COL_SLOW,
                                CollisionStatus::HeavilyOverwritten
                                | CollisionStatus::EncryptedLocked => COL_BAD,
                                CollisionStatus::Unknown => COL_MUTED,
                            };
                            ui.label(
                                RichText::new(if it.collision_pct > 0 {
                                    format!("{} ({}%)", it.collision_status.label(), it.collision_pct)
                                } else {
                                    it.collision_status.label().to_string()
                                })
                                .size(11.0)
                                .color(col_color),
                            );
                            ui.label(format_human_bytes(it.size_bytes));
                            ui.label(format!("{}", it.start_lba));
                            ui.label(
                                RichText::new(if it.deleted_timestamp.is_empty() {
                                    "-"
                                } else {
                                    it.deleted_timestamp.as_str()
                                })
                                .size(11.0)
                                .color(COL_MUTED),
                            );
                            let val_txt = match it.validation_status {
                                ValidationStatus::VerifiedValid => {
                                    format!("[검증됨] {}", it.note)
                                }
                                _ => it.note.clone(),
                            };
                            ui.label(RichText::new(val_txt).size(11.0).color(COL_MUTED));
                            ui.end_row();
                        }
                    });
            });

        for (id, chk) in toggle_ids {
            if chk {
                self.selected_item_ids.insert(id);
            } else {
                self.selected_item_ids.remove(&id);
            }
        }

        if let Some(req_item) = inspect_req {
            if let Some((target, ss, _)) = self.current_target() {
                let overlays = self.overlays.clone();
                let tx = self.tx.clone().unwrap();
                let item_id = req_item.id;
                thread::spawn(move || {
                    if let Ok(mut mh) = RawMediaHandle::open_readonly(target) {
                        mh.set_sector_size(ss);
                        mh.overlays = overlays;
                        let pdata = read_recovered_item_preview(&mut mh, &req_item, 4096);
                        let _ = tx.send(WorkerEvent::PreviewLoaded(item_id, pdata));
                    }
                });
            }
        }

        if let Some(ref pdata) = self.preview_data.clone() {
            ui.add_space(6.0);
            egui::Frame::none()
                .fill(COL_SURFACE)
                .stroke(Stroke::new(1.0_f32, COL_BORDER))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(8.0))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new(format!(
                                "🔍 인스펙터 미리보기 (#{} | CRC32: {} | 엔트로피: {:.2} | {})",
                                self.preview_item_id.unwrap_or(0),
                                pdata.crc32_hex,
                                pdata.shannon_entropy,
                                pdata.validation_status.label()
                            ))
                            .strong()
                            .color(COL_TEXT),
                        );
                        if ui.button("✖ 닫기").clicked() {
                            self.preview_data = None;
                            self.preview_item_id = None;
                        }
                    });
                    ui.separator();
                    ui.columns(2, |cols| {
                        egui::ScrollArea::vertical()
                            .id_salt("preview_meta_scroll")
                            .max_height(145.0)
                            .show(&mut cols[0], |ui| {
                                ui.label(RichText::new(&pdata.metadata_summary).size(11.5).color(COL_TEXT));
                                ui.add_space(4.0);
                                ui.label(RichText::new("ASCII 텍스트 스니펫:").size(11.0).color(COL_MUTED));
                                ui.label(RichText::new(&pdata.text_snippet).monospace().size(10.5));
                            });
                        egui::ScrollArea::vertical()
                            .id_salt("preview_hex_scroll")
                            .max_height(145.0)
                            .show(&mut cols[1], |ui| {
                                ui.label(RichText::new(&pdata.hex_lines).monospace().size(10.5));
                            });
                    });
                });
        }
    }

    fn render_recovery_lba_tracer(&mut self, ui: &mut egui::Ui) {
        ui.label(
            RichText::new("LBA 역추적(Tracer) — 특정 불량 섹터 LBA가 현재 또는 삭제된 어떤 파일(MFT/FAT/exFAT/ext4)에 속하는지 역추적합니다.")
                .size(12.0)
                .color(COL_MUTED),
        );
        ui.add_space(6.0);
        ui.horizontal_wrapped(|ui| {
            ui.label("대상 LBA:");
            ui.add(egui::TextEdit::singleline(&mut self.lba_trace_input).desired_width(130.0));
            if ui
                .add_enabled(
                    !self.lba_trace_busy,
                    egui::Button::new("🔎 LBA 소유 파일 역추적 실행").fill(COL_ACCENT),
                )
                .clicked()
            {
                if let Ok(lba) = self.lba_trace_input.trim().parse::<u64>() {
                    if let Some((target, ss, _)) = self.current_target() {
                        self.lba_trace_busy = true;
                        let overlays = self.overlays.clone();
                        let tx = self.tx.clone().unwrap();
                        thread::spawn(move || {
                            let res = RawMediaHandle::open_readonly(target).and_then(|mut mh| {
                                mh.set_sector_size(ss);
                                mh.overlays = overlays;
                                trace_lba_owners(&mut mh, lba)
                            });
                            let _ = tx.send(WorkerEvent::TraceComplete(res));
                        });
                    }
                } else {
                    self.status_banner = (true, "올바른 LBA 숫자를 입력하세요.".to_string());
                }
            }
        });

        ui.add_space(8.0);
        egui::ScrollArea::vertical()
            .id_salt("lba_trace_scroll")
            .show(ui, |ui| {
                egui::Grid::new("lba_trace_grid")
                    .striped(true)
                    .show(ui, |ui| {
                        for h in [
                            "파일명",
                            "전체 경로",
                            "파일시스템",
                            "소유 상태",
                            "크기",
                            "시작 LBA",
                            "Extent 범위",
                        ] {
                            ui.label(RichText::new(h).strong().color(COL_MUTED));
                        }
                        ui.end_row();
                        for hit in &self.lba_trace_hits {
                            ui.label(RichText::new(&hit.filename).strong());
                            ui.label(&hit.full_path);
                            ui.label(&hit.filesystem);
                            ui.label(
                                RichText::new(&hit.status_label).color(
                                    if hit.status_label.contains("활성") {
                                        COL_GOOD
                                    } else {
                                        COL_SLOW
                                    },
                                ),
                            );
                            ui.label(format_human_bytes(hit.file_size));
                            ui.label(format!("{}", hit.start_lba));
                            ui.label(RichText::new(&hit.extent_summary).monospace().size(11.0));
                            ui.end_row();
                        }
                    });
            });
    }

    fn render_recovery_bit_carver(&mut self, ui: &mut egui::Ui, host: &Win32HostServices) {
        ui.label(
            RichText::new("전문가 비트 레벨 카버 — 디스크 특정 LBA 범위 또는 붙여넣은 Hex 바이트 스트림에서 28종 포맷 시그니처/컨테이너 길이/엔트로피/CRC32를 즉시 판별·추출합니다.")
                .size(12.0)
                .color(COL_MUTED),
        );
        ui.add_space(6.0);
        ui.horizontal_wrapped(|ui| {
            ui.label("디스크 시작 LBA:");
            ui.add(egui::TextEdit::singleline(&mut self.bit_carve_lba_input).desired_width(100.0));
            ui.label("읽기 크기(Bytes):");
            ui.add(egui::TextEdit::singleline(&mut self.bit_carve_byte_count).desired_width(100.0));
            if ui
                .add_enabled(
                    !self.bit_carve_busy,
                    egui::Button::new("📡 디스크 LBA 비트 카빙").fill(COL_ACCENT),
                )
                .clicked()
            {
                let lba = self.bit_carve_lba_input.trim().parse::<u64>().unwrap_or(0);
                let byte_len = self
                    .bit_carve_byte_count
                    .trim()
                    .parse::<usize>()
                    .unwrap_or(65536)
                    .clamp(512, 8 * 1024 * 1024);
                if let Some((target, ss, _)) = self.current_target() {
                    self.bit_carve_busy = true;
                    let overlays = self.overlays.clone();
                    let tx = self.tx.clone().unwrap();
                    thread::spawn(move || {
                        let res = RawMediaHandle::open_readonly(target).and_then(|mut mh| {
                            mh.set_sector_size(ss);
                            mh.overlays = overlays;
                            let buf = mh.read_decrypted_bytes(lba.saturating_mul(ss as u64), byte_len)?;
                            let hit = inspect_carve_buffer_bytes(&buf);
                            Ok((buf, hit))
                        });
                        let _ = tx.send(WorkerEvent::BitCarveComplete(res));
                    });
                }
            }

            if ui.button("🧪 입력 Hex 바이트 판별").clicked() {
                let bytes = parse_hex_stream(&self.bit_carve_hex_input);
                if bytes.is_empty() {
                    self.status_banner = (true, "유효한 Hex 바이트(예: 89 50 4E 47...)를 입력하세요.".to_string());
                } else {
                    let hit = inspect_carve_buffer_bytes(&bytes);
                    self.status_banner = (
                        false,
                        format!(
                            "Hex 분석 완료: {} ({}, {} bytes, CRC32 {})",
                            hit.signature_name, hit.extension, hit.estimated_size, hit.crc32_hex
                        ),
                    );
                    self.bit_carve_result = Some((bytes, hit));
                }
            }

            if let Some((ref bytes, ref hit)) = self.bit_carve_result {
                if ui
                    .add(egui::Button::new("💾 판별 데이터 파일로 저장").fill(COL_GOOD))
                    .clicked()
                {
                    let def_name = format!("carved_expert.{}", hit.extension.to_ascii_lowercase());
                    if let Some(save_p) = host.pick_save_file(
                        "비트 카빙 추출 파일 저장",
                        &def_name,
                        &[("Carved Output", "*.*")],
                    ) {
                        let blocked = self.current_target().and_then(|(t, _, _)| {
                            let vols = get_volume_mappings();
                            is_output_path_blocked_by_source(&t, &save_p, &vols)
                        });
                        if let Some(b) = blocked {
                            self.status_banner = (true, b);
                        } else {
                            let write_len = hit.estimated_size.min(bytes.len()).max(1);
                            match std::fs::write(&save_p, &bytes[..write_len]) {
                                Ok(_) => {
                                    self.status_banner = (
                                        false,
                                        format!("비트 카빙 저장 완료 ({} bytes -> {})", write_len, save_p.display()),
                                    );
                                }
                                Err(e) => {
                                    self.status_banner = (true, format!("저장 실패: {}", e));
                                }
                            }
                        }
                    }
                }
            }
        });

        ui.add_space(6.0);
        ui.label(RichText::new("직접 Hex 입력 (선택사항):").size(11.0).color(COL_MUTED));
        ui.add(
            egui::TextEdit::multiline(&mut self.bit_carve_hex_input)
                .desired_rows(3)
                .desired_width(f32::INFINITY)
                .font(egui::TextStyle::Monospace),
        );

        if let Some((ref bytes, ref hit)) = self.bit_carve_result {
            ui.add_space(8.0);
            egui::Frame::none()
                .fill(COL_SURFACE)
                .stroke(Stroke::new(1.0_f32, COL_BORDER))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(10.0))
                .show(ui, |ui| {
                    ui.label(
                        RichText::new(format!(
                            "판별 포맷: {} (.{}) | 신뢰도: {}% | 검증: {}",
                            hit.signature_name,
                            hit.extension,
                            hit.confidence,
                            hit.validation_status.label()
                        ))
                        .strong()
                        .color(COL_GOOD),
                    );
                    ui.label(format!(
                        "시그니처 오프셋: +{}B | 추정 크기: {} ({} bytes) | 푸터(EOF) 확인: {} | CRC32: {} | Shannon 엔트로피: {:.3} bits/B",
                        hit.offset_bytes,
                        format_human_bytes(hit.estimated_size as u64),
                        hit.estimated_size,
                        if hit.footer_detected { "예" } else { "아니오" },
                        hit.crc32_hex,
                        hit.shannon_entropy
                    ));
                    if !hit.embedded_title.is_empty() {
                        ui.label(format!("내부 제목/파일명: {}", hit.embedded_title));
                    }
                    ui.separator();
                    let dump = format_hex_dump(0, &bytes[..bytes.len().min(512)]);
                    egui::ScrollArea::vertical()
                        .id_salt("bit_carve_hex_scroll")
                        .show(ui, |ui| {
                            ui.label(RichText::new(dump).monospace().size(11.0));
                        });
                });
        }
    }

    fn render_partition_recovery(&mut self, ui: &mut egui::Ui, host: &Win32HostServices) {
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(!self.part_worker_busy, egui::Button::new("🔎 MBR / GPT / VBR 정밀 스캔").fill(COL_ACCENT))
                .clicked()
            {
                if let Some((target, ss, _)) = self.current_target() {
                    self.part_worker_busy = true;
                    let tx = self.tx.clone().unwrap();
                    thread::spawn(move || {
                        let res = RawMediaHandle::open_readonly(target).and_then(|mut mh| {
                            mh.set_sector_size(ss);
                            scan_partitions_and_vbr(&mut mh, true)
                        });
                        let _ = tx.send(WorkerEvent::PartitionsScanned(res));
                    });
                }
            }

            if ui.button("💾 LBA 0..33 백업 저장").clicked() {
                if let Some((target, _, _)) = self.current_target() {
                    if let Some(save_p) = host.pick_save_file(
                        "LBA 0..33 파티션 메타데이터 백업 저장",
                        "lba0_33_backup.bin",
                        &[("Binary Backup", "*.bin")],
                    ) {
                        let vols = get_volume_mappings();
                        if let Some(blk) = is_output_path_blocked_by_source(&target, &save_p, &vols)
                        {
                            self.status_banner = (true, blk);
                        } else if let Ok(mut mh) = RawMediaHandle::open_readonly(target) {
                            match backup_lba_0_33(&mut mh, &save_p) {
                                Ok(bytes) => {
                                    self.lba_backup_path = save_p.display().to_string();
                                    self.status_banner = (
                                        false,
                                        format!("LBA 0..33 백업 완료 ({} bytes -> {})", bytes, save_p.display()),
                                    );
                                }
                                Err(e) => self.status_banner = (true, e),
                            }
                        }
                    }
                }
            }

            if ui.button("⚖ 백업 대비 Diff 비교").clicked() {
                if let Some(bak) = host.pick_open_file(
                    "비교할 LBA 0..33 백업 파일 선택",
                    &[("Binary Backup", "*.bin"), ("All Files", "*.*")],
                ) {
                    self.lba_backup_path = bak.display().to_string();
                    if let Some((target, _, _)) = self.current_target() {
                        if let Ok(mut mh) = RawMediaHandle::open_readonly(target) {
                            match diff_lba_0_33_against_backup(&mut mh, &bak) {
                                Ok((diff_b, lines)) => {
                                    self.status_banner = (
                                        false,
                                        if diff_b == 0 {
                                            "Diff 결과: LBA 0..33 현재 상태와 백업이 100% 동일합니다.".to_string()
                                        } else {
                                            format!("Diff 결과 ({} bytes 차이): {}", diff_b, lines.join(", "))
                                        },
                                    );
                                }
                                Err(e) => self.status_banner = (true, e),
                            }
                        }
                    }
                }
            }
        });

        ui.add_space(6.0);
        let (write_locked, lock_reason) = self.current_target_write_locked();
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(!write_locked, egui::Button::new("🛠 Primary GPT CRC32 복구").fill(COL_SLOW))
                .clicked()
            {
                self.danger_action = Some(PendingDangerAction::GptCrcRepair);
                self.danger_confirm_text.clear();
            }
            if ui
                .add_enabled(
                    !write_locked && !self.selected_partition_ids.is_empty(),
                    egui::Button::new("✍ 선택 후보 MBR 테이블 쓰기").fill(COL_BAD),
                )
                .clicked()
            {
                self.danger_action = Some(PendingDangerAction::WriteMbr {
                    candidate_ids: self.selected_partition_ids.iter().copied().collect(),
                });
                self.danger_confirm_text.clear();
            }
            if ui
                .add_enabled(!write_locked, egui::Button::new("↩ LBA 0..33 백업 롤백 복원"))
                .clicked()
            {
                if let Some(bak) = host.pick_open_file(
                    "롤백 복원할 LBA 0..33 백업 파일 선택",
                    &[("Binary Backup", "*.bin")],
                ) {
                    self.danger_action = Some(PendingDangerAction::RestoreLbaBackup { path: bak });
                    self.danger_confirm_text.clear();
                }
            }
            if write_locked {
                ui.label(RichText::new(format!("🔒 쓰기 비활성: {}", lock_reason)).size(11.5).color(COL_SLOW));
            }
        });

        ui.add_space(8.0);
        if let Some(ref rep) = self.partition_report {
            ui.label(format!(
                "MBR: {} | Primary GPT: {} (Hdr CRC: {}, Ent CRC: {}) | Backup GPT: {} | Disk GUID: {}",
                if rep.mbr_valid { "유효" } else { "손상/없음" },
                if rep.gpt_primary_valid { "있음" } else { "없음" },
                rep.gpt_primary_header_crc_ok,
                rep.gpt_primary_entries_crc_ok,
                if rep.gpt_backup_valid { "유효" } else { "없음" },
                rep.disk_guid
            ));
            for d in &rep.diagnostics {
                ui.label(RichText::new(format!("• {}", d)).color(COL_SLOW).size(11.5));
            }
            ui.add_space(6.0);
            egui::ScrollArea::vertical()
                .id_salt("partition_candidates_scroll")
                .show(ui, |ui| {
                    egui::Grid::new("partition_candidates_grid")
                        .striped(true)
                        .show(ui, |ui| {
                            for h in ["선택", "출처", "파일시스템", "라벨", "시작 LBA", "섹터 수", "용량", "DP최적", "비고"] {
                                ui.label(RichText::new(h).strong().color(COL_MUTED));
                            }
                            ui.end_row();
                            for c in &rep.candidates {
                                let mut sel = self.selected_partition_ids.contains(&c.id);
                                if ui.checkbox(&mut sel, "").changed() {
                                    if sel {
                                        self.selected_partition_ids.insert(c.id);
                                    } else {
                                        self.selected_partition_ids.remove(&c.id);
                                    }
                                }
                                ui.label(&c.source_label);
                                ui.label(&c.filesystem);
                                ui.label(&c.label);
                                ui.label(format!("{}", c.start_lba));
                                ui.label(format!("{}", c.sector_count));
                                ui.label(format_human_bytes(c.size_bytes));
                                let is_dp = rep.optimal_dp_ids.contains(&c.id);
                                ui.label(RichText::new(if is_dp { "★ 추천" } else { "-" }).color(if is_dp { COL_GOOD } else { COL_MUTED }));
                                ui.label(&c.status_note);
                                ui.end_row();
                            }
                        });
                });
        } else {
            ui.label(RichText::new("파티션 스캔을 실행하면 MBR/GPT/VBR 후보와 DP 최적 레이아웃을 분석합니다.").color(COL_MUTED));
        }
    }

    fn render_ddrescue(&mut self, ui: &mut egui::Ui, host: &Win32HostServices) {
        ui.horizontal_wrapped(|ui| {
            ui.label("대상 이미지 (.img):");
            ui.add(egui::TextEdit::singleline(&mut self.dd_dest_img).desired_width(250.0));
            if ui.button("💾 저장 경로").clicked() {
                if let Some(p) = host.pick_save_file(
                    "ddrescue 복제 이미지 저장 위치",
                    "disk_rescue.img",
                    &[("Disk Image", "*.img;*.dd")],
                ) {
                    self.dd_map_file = format!("{}.map.json", p.display());
                    self.dd_dest_img = p.display().to_string();
                }
            }
        });
        ui.horizontal_wrapped(|ui| {
            ui.label("체크포인트 (.map.json):");
            ui.add(egui::TextEdit::singleline(&mut self.dd_map_file).desired_width(250.0));
            ui.label("최대 재시도:");
            egui::ComboBox::from_id_salt("dd_retry_combo")
                .width(65.0)
                .selected_text(format!("{}", self.dd_max_retries))
                .show_ui(ui, |ui| {
                    for r in [1u32, 2, 3, 5, 8] {
                        ui.selectable_value(&mut self.dd_max_retries, r, format!("{}", r));
                    }
                });

            if !self.dd_running {
                if ui
                    .add(egui::Button::new("▶ 멀티패스 ddrescue 시작 / 이어받기").fill(COL_ACCENT))
                    .clicked()
                {
                    if self.dd_dest_img.trim().is_empty() {
                        self.status_banner = (true, "대상 이미지 파일(.img) 경로를 지정하세요.".to_string());
                    } else if let Some((target, ss, bytes)) = self.current_target() {
                        let dest_p = PathBuf::from(self.dd_dest_img.trim());
                        let map_p = if self.dd_map_file.trim().is_empty() {
                            PathBuf::from(format!("{}.map.json", dest_p.display()))
                        } else {
                            PathBuf::from(self.dd_map_file.trim())
                        };
                        let vols = get_volume_mappings();
                        if let Some(blk) = is_output_path_blocked_by_source(&target, &dest_p, &vols)
                        {
                            self.status_banner = (true, blk);
                        } else if let Some(fat_blk) = check_fat32_4gb_file_limit(&dest_p, &vols, bytes) {
                            self.status_banner = (true, fat_blk);
                        } else if let Some(ram_blk) = check_winpe_ramdisk_write_risk(
                            &dest_p,
                            self.in_winpe,
                            &self.winpe_telemetry.system_drive,
                            self.winpe_telemetry.x_drive_free_bytes,
                            bytes,
                        ) {
                            self.status_banner = (true, ram_blk);
                        } else {
                            self.dd_running = true;
                            self.dd_cancel.store(false, Ordering::Relaxed);
                            let total_secs = bytes / (ss as u64);
                            let retries = self.dd_max_retries;
                            let cancel = self.dd_cancel.clone();
                            let tx = self.tx.clone().unwrap();
                            let overlays = self.overlays.clone();
                            thread::spawn(move || {
                                let res = RawMediaHandle::open_readonly(target).and_then(|mut mh| {
                                    mh.set_sector_size(ss);
                                    mh.overlays = overlays;
                                    run_ddrescue_clone(
                                        &mut mh,
                                        &dest_p,
                                        &map_p,
                                        0,
                                        total_secs,
                                        retries,
                                        &cancel,
                                        |m, s| {
                                            let _ = tx.send(WorkerEvent::DdrescueProgress(
                                                m.clone(),
                                                s.clone(),
                                            ));
                                        },
                                    )
                                });
                                let _ = tx.send(WorkerEvent::DdrescueFinished(res));
                            });
                        }
                    }
                }
            } else if ui.add(egui::Button::new("⏸ 체크포인트 저장 후 일시중지").fill(COL_SLOW)).clicked() {
                self.dd_cancel.store(true, Ordering::Relaxed);
            }
        });

        ui.add_space(10.0);
        if let Some(ref map) = self.dd_map {
            let (fin, nt, ntr, nsc, bad) = map.stats_bytes();
            ui.label(RichText::new(format!("현재 패스: {}", map.current_pass)).strong().size(14.0));
            ui.label(format!(
                "복구 완료(Finished): {} | 미시도: {} | Trim 대기: {} | 재시도 대기: {} | 영구 불량(Bad): {}",
                format_human_bytes(fin),
                format_human_bytes(nt),
                format_human_bytes(ntr),
                format_human_bytes(nsc),
                format_human_bytes(bad)
            ));
            if let Some(ref snap) = self.dd_snapshot {
                ui.add_space(6.0);
                let total_bytes = map.total_sectors.saturating_mul(map.sector_size.max(512) as u64);
                let done_bytes = fin.saturating_add(bad);
                let pct = if total_bytes > 0 {
                    ((done_bytes as f64 / total_bytes as f64) * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                };
                let eta_txt = snap
                    .eta_seconds
                    .map(|s| format_scan_duration(s as f64, true))
                    .unwrap_or_else(|| "계산 중...".to_string());
                ui.add(
                    egui::ProgressBar::new((pct / 100.0) as f32).text(format!(
                        "{:.1}% | {:.1} MB/s | ETA {}",
                        pct, snap.speed_mb_sec, eta_txt
                    )),
                );
            }
        }
    }

    fn render_repair_sanitize(&mut self, ui: &mut egui::Ui) {
        let (write_locked, lock_reason) = self.current_target_write_locked();
        if write_locked {
            egui::Frame::none()
                .fill(Color32::from_rgb(45, 22, 16))
                .stroke(Stroke::new(1.0_f32, COL_BAD))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(10.0))
                .show(ui, |ui| {
                    ui.label(
                        RichText::new(format!("🔒 쓰기 보호 활성: {}", lock_reason))
                            .strong()
                            .color(COL_SLOW),
                    );
                });
            ui.add_space(8.0);
        }

        // 1. Soft Bad-Sector Repair
        egui::Frame::none()
            .fill(COL_CARD)
            .stroke(Stroke::new(1.0_f32, COL_BORDER))
            .rounding(Rounding::same(6.0))
            .inner_margin(egui::Margin::same(10.0))
            .show(ui, |ui| {
                ui.label(RichText::new("1) 배드섹터 소프트 수복 (Zero-Fill 재할당 + Read-Back 검증)").strong());
                ui.horizontal_wrapped(|ui| {
                    ui.label("대상 시작 LBA:");
                    ui.add(egui::TextEdit::singleline(&mut self.repair_lba_input).desired_width(110.0));
                    ui.label("섹터 수:");
                    ui.add(egui::TextEdit::singleline(&mut self.repair_count_input).desired_width(70.0));
                    if ui
                        .add_enabled(!write_locked, egui::Button::new("🔧 소프트 수복 실행").fill(COL_ACCENT))
                        .clicked()
                    {
                        let lba = self.repair_lba_input.trim().parse::<u64>().unwrap_or(0);
                        let count = self.repair_count_input.trim().parse::<u32>().unwrap_or(1).max(1);
                        self.danger_action = Some(PendingDangerAction::RepairSector { lba, count });
                        self.danger_confirm_text.clear();
                    }
                });
            });

        ui.add_space(8.0);

        // 2. NIST SP 800-88 Software Wipe
        egui::Frame::none()
            .fill(COL_CARD)
            .stroke(Stroke::new(1.0_f32, COL_BORDER))
            .rounding(Rounding::same(6.0))
            .inner_margin(egui::Margin::same(10.0))
            .show(ui, |ui| {
                ui.label(RichText::new("2) NIST SP 800-88 저장장치 소프트웨어 보안 소거").strong());
                ui.horizontal_wrapped(|ui| {
                    ui.label("시작 LBA:");
                    ui.add(egui::TextEdit::singleline(&mut self.wipe_start_input).desired_width(100.0));
                    ui.label("섹터 수:");
                    ui.add(egui::TextEdit::singleline(&mut self.wipe_count_input).desired_width(110.0));
                    if ui.button("전체 디스크 범위 설정").clicked() {
                        if let Some((_, ss, bytes)) = self.current_target() {
                            self.wipe_start_input = "0".to_string();
                            self.wipe_count_input = (bytes / (ss as u64)).to_string();
                        }
                    }
                });
                ui.horizontal_wrapped(|ui| {
                    ui.label("패턴:");
                    egui::ComboBox::from_id_salt("wipe_pattern_combo")
                        .width(240.0)
                        .selected_text(self.wipe_pattern.label())
                        .show_ui(ui, |ui| {
                            for p in [WipePattern::ZeroFill, WipePattern::OnesFill, WipePattern::NistPrng] {
                                ui.selectable_value(&mut self.wipe_pattern, p, p.label());
                            }
                        });
                    ui.checkbox(&mut self.wipe_verify_readback, "쓰기 후 Read-Back 검증");

                    if !self.wipe_running {
                        if ui
                            .add_enabled(!write_locked, egui::Button::new("🧹 보안 소거 실행").fill(COL_BAD))
                            .clicked()
                        {
                            let s = self.wipe_start_input.trim().parse::<u64>().unwrap_or(0);
                            let c = self.wipe_count_input.trim().parse::<u64>().unwrap_or(0);
                            if c > 0 {
                                self.danger_action = Some(PendingDangerAction::NistWipe {
                                    start_lba: s,
                                    count: c,
                                    pattern: self.wipe_pattern,
                                    verify: self.wipe_verify_readback,
                                });
                                self.danger_confirm_text.clear();
                            }
                        }
                    } else if ui.button("⏹ 소거 중단").clicked() {
                        self.wipe_cancel.store(true, Ordering::Relaxed);
                    }
                });
                if let Some((done, total, ref snap)) = self.wipe_progress {
                    let pct = if total > 0 {
                        ((done as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
                    } else {
                        0.0
                    };
                    let eta_txt = snap
                        .eta_seconds
                        .map(|s| format_scan_duration(s as f64, true))
                        .unwrap_or_else(|| "계산 중...".to_string());
                    ui.add(
                        egui::ProgressBar::new((pct / 100.0) as f32).text(format!(
                            "{}/{} 섹터 ({:.1}%) | {:.1} MB/s | ETA {}",
                            done, total, pct, snap.speed_mb_sec, eta_txt
                        )),
                    );
                }
            });

        ui.add_space(8.0);

        // 3. Hardware Sanitize (ATA / NVMe)
        egui::Frame::none()
            .fill(COL_CARD)
            .stroke(Stroke::new(1.0_f32, COL_BORDER))
            .rounding(Rounding::same(6.0))
            .inner_margin(egui::Margin::same(10.0))
            .show(ui, |ui| {
                ui.label(RichText::new("3) NVMe Format NVM / ATA Security Erase 하드웨어 소거").strong());
                if let Some(ref caps) = self.hw_caps {
                    let proto = match caps.protocol_code {
                        2 => "NVMe Admin",
                        1 => "ATA Security",
                        _ => "미지원",
                    };
                    ui.label(format!(
                        "프로토콜: {} | TRIM: {} | NVMe Format: {} | Crypto Erase: {} | ATA Security Frozen: {}",
                        proto,
                        caps.trim_supported,
                        caps.nvme_format_supported,
                        caps.nvme_crypto_erase_supported,
                        caps.ata_security_frozen
                    ));
                    ui.horizontal_wrapped(|ui| {
                        if caps.protocol_code == 2 && caps.nvme_format_supported {
                            if ui
                                .add_enabled(!write_locked, egui::Button::new("NVMe User Data Erase").fill(COL_BAD))
                                .clicked()
                            {
                                self.danger_action = Some(PendingDangerAction::HardwareSanitize {
                                    action_code: 1,
                                    label: "NVMe Format NVM (User Data Erase)".to_string(),
                                });
                                self.danger_confirm_text.clear();
                            }
                            if caps.nvme_crypto_erase_supported
                                && ui
                                    .add_enabled(!write_locked, egui::Button::new("NVMe Crypto Erase").fill(COL_BAD))
                                    .clicked()
                            {
                                self.danger_action = Some(PendingDangerAction::HardwareSanitize {
                                    action_code: 2,
                                    label: "NVMe Format NVM (Cryptographic Erase)".to_string(),
                                });
                                self.danger_confirm_text.clear();
                            }
                        }
                        if caps.protocol_code == 1 && caps.ata_security_supported && !caps.ata_security_frozen {
                            if ui
                                .add_enabled(!write_locked, egui::Button::new("ATA Security Erase Unit").fill(COL_BAD))
                                .clicked()
                            {
                                self.danger_action = Some(PendingDangerAction::HardwareSanitize {
                                    action_code: 3,
                                    label: "ATA Security Erase Unit".to_string(),
                                });
                                self.danger_confirm_text.clear();
                            }
                        }
                    });
                } else {
                    ui.label(RichText::new("하드웨어 보안 소거 프로토콜 정보 없음 (USB 브리지 또는 이미지 대상).").color(COL_MUTED));
                }
            });
    }

    fn render_modals(&mut self, ctx: &egui::Context, host: &Win32HostServices) {
        if self.crypto_modal_open {
            let mut open = self.crypto_modal_open;
            egui::Window::new("🔐 BitLocker / LUKS 휘발성 RAM 복호화")
                .open(&mut open)
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, Vec2::ZERO)
                .show(ctx, |ui| {
                    ui.set_min_width(440.0);
                    ui.horizontal(|ui| {
                        ui.radio_value(&mut self.crypto_modal_kind, CryptoModalKind::BitLocker, "BitLocker (-FVE-FS-)");
                        ui.radio_value(&mut self.crypto_modal_kind, CryptoModalKind::Luks, "Linux LUKS v1/v2");
                    });
                    ui.label(RichText::new(&self.crypto_info_note).size(11.5).color(COL_MUTED));
                    ui.add_space(6.0);

                    if self.crypto_modal_kind == CryptoModalKind::BitLocker {
                        ui.label("48자리 복구 키 (XXXXXX-XXXXXX-...) 또는 비밀번호:");
                        ui.add(egui::TextEdit::singleline(&mut self.crypto_secret_input).desired_width(400.0));
                        let chk = validate_bitlocker_recovery_password(&self.crypto_secret_input);
                        if chk.valid {
                            ui.label(RichText::new("✓ 48자리 복구 키 Mod-11 체크섬 유효").color(COL_GOOD));
                        }
                        if ui.button("📄 .BEK 시작 키 파일 불러오기").clicked() {
                            if let Some(p) = host.pick_open_file("BitLocker .BEK 키 파일", &[("BEK Key", "*.bek;*.BEK"), ("All", "*.*")]) {
                                self.crypto_bek_path = Some(p);
                            }
                        }
                        if let Some(ref bp) = self.crypto_bek_path {
                            ui.label(format!("BEK 선택됨: {}", bp.display()));
                        }
                    } else {
                        ui.label("LUKS 암호 (Passphrase):");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.crypto_secret_input)
                                .password(true)
                                .desired_width(400.0),
                        );
                    }

                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        if ui
                            .add_enabled(!self.crypto_busy, egui::Button::new("🔓 RAM 전용 복호화 시작").fill(COL_ACCENT))
                            .clicked()
                        {
                            if let Some((target, _, _)) = self.current_target() {
                                self.crypto_busy = true;
                                self.crypto_info_note = "키 스트레칭/FVEK 언랩 진행 중 (잠시 기다려 주세요)...".to_string();
                                let kind = self.crypto_modal_kind.clone();
                                let off = self.crypto_offset_bytes;
                                let sec = self.crypto_secret_input.clone();
                                let bek_p = self.crypto_bek_path.clone();
                                let tx = self.tx.clone().unwrap();
                                thread::spawn(move || {
                                    let res = RawMediaHandle::open_readonly(target).and_then(|mut mh| {
                                        let msg = match kind {
                                            CryptoModalKind::BitLocker => {
                                                if let Some(bp) = bek_p {
                                                    let bek_bytes = std::fs::read(&bp)
                                                        .map_err(|e| format!("BEK 읽기 실패: {}", e))?;
                                                    unlock_bitlocker_at(&mut mh, off, BitLockerCredential::BekBytes(&bek_bytes))?
                                                } else if validate_bitlocker_recovery_password(&sec).valid {
                                                    unlock_bitlocker_at(&mut mh, off, BitLockerCredential::RecoveryPassword(&sec))?
                                                } else {
                                                    unlock_bitlocker_at(&mut mh, off, BitLockerCredential::Passphrase(&sec))?
                                                }
                                            }
                                            CryptoModalKind::Luks => {
                                                unlock_luks_at(&mut mh, off, Some(sec.as_str()), None)?
                                            }
                                        };
                                        let ov = mh.overlays.pop().ok_or_else(|| "오버레이 생성 실패".to_string())?;
                                        Ok((ov, msg))
                                    });
                                    match res {
                                        Ok((ov, msg)) => {
                                            let _ = tx.send(WorkerEvent::UnlockedOverlay { overlay: ov, message: msg });
                                        }
                                        Err(e) => {
                                            let _ = tx.send(WorkerEvent::UnlockFailed(e));
                                        }
                                    }
                                });
                            }
                        }
                        if ui.button("취소").clicked() {
                            self.crypto_modal_open = false;
                        }
                    });
                });
            if !open {
                self.crypto_modal_open = false;
            }
        }

        if let Some(pending) = self.danger_action.clone() {
            let mut close_modal = false;
            let mut execute_now = false;
            egui::Window::new("⚠ 영구 쓰기/수복/소거 이중 확인")
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, Vec2::ZERO)
                .show(ctx, |ui| {
                    ui.set_min_width(420.0);
                    let desc = match &pending {
                        PendingDangerAction::RepairSector { lba, count } => {
                            format!("LBA {}..{} ({}개 섹터) Zero-Fill 소프트 수복을 실행합니다.", lba, lba + *count as u64 - 1, count)
                        }
                        PendingDangerAction::GptCrcRepair => "LBA 1 Primary GPT 헤더/엔트리 CRC32 체크섬을 덮어씁니다.".to_string(),
                        PendingDangerAction::WriteMbr { candidate_ids } => {
                            format!("선택된 {}개 파티션으로 LBA 0 MBR 테이블을 덮어씁니다.", candidate_ids.len())
                        }
                        PendingDangerAction::RestoreLbaBackup { path } => {
                            format!("백업 파일({})로 LBA 0..33 섹터를 덮어씁니다.", path.display())
                        }
                        PendingDangerAction::NistWipe { start_lba, count, pattern, .. } => {
                            format!("LBA {} ({}개 섹터)를 {} 패턴으로 영구 소거합니다. 데이터 복구가 불가능해집니다!", start_lba, count, pattern.label())
                        }
                        PendingDangerAction::HardwareSanitize { label, .. } => {
                            format!("하드웨어 소거 명령({})을 실행합니다. 장치 전체 데이터가 즉시 영구 삭제됩니다!", label)
                        }
                    };
                    ui.label(RichText::new(desc).color(COL_SLOW));
                    ui.add_space(6.0);
                    ui.label("실행하려면 아래 입력란에 CONFIRM 을 정확히 입력하세요:");
                    ui.add(egui::TextEdit::singleline(&mut self.danger_confirm_text).desired_width(220.0));
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        let ready = self.danger_confirm_text.trim() == "CONFIRM";
                        if ui
                            .add_enabled(ready, egui::Button::new("실행 확인").fill(COL_BAD))
                            .clicked()
                        {
                            execute_now = true;
                            close_modal = true;
                        }
                        if ui.button("취소").clicked() {
                            close_modal = true;
                        }
                    });
                });

            if execute_now {
                self.dispatch_danger_action(pending);
            }
            if close_modal {
                self.danger_action = None;
                self.danger_confirm_text.clear();
            }
        }

        if let Some(power_act) = self.winpe_power_confirm.clone() {
            let mut close_pw = false;
            let any_write_busy = self.dd_running || self.wipe_running || self.part_worker_busy;
            let title_lbl = if power_act == "reboot" {
                "🔄 WinPE 안전 재부팅 확인"
            } else {
                "⏻ WinPE 시스템 종료 확인"
            };
            egui::Window::new(title_lbl)
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, Vec2::ZERO)
                .show(ctx, |ui| {
                    ui.set_min_width(380.0);
                    if any_write_busy {
                        ui.label(
                            RichText::new("⚠ 현재 복제/보안 소거/쓰기 작업이 진행 중입니다. 작업을 완료하거나 중지한 후 진행하세요.")
                                .color(COL_BAD),
                        );
                    } else {
                        ui.label(
                            RichText::new(if power_act == "reboot" {
                                "wpeutil reboot 명령을 실행하여 WinPE 세션을 종료하고 PC를 재부팅하시겠습니까?"
                            } else {
                                "wpeutil shutdown 명령을 실행하여 PC 전원을 완전히 종료하시겠습니까?"
                            })
                            .color(COL_TEXT),
                        );
                    }
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        if ui
                            .add_enabled(
                                !any_write_busy,
                                egui::Button::new("실행").fill(COL_BAD),
                            )
                            .clicked()
                        {
                            match execute_winpe_power_action(&power_act) {
                                Ok(m) => self.status_banner = (false, m),
                                Err(e) => self.status_banner = (true, e),
                            }
                            close_pw = true;
                        }
                        if ui.button("취소").clicked() {
                            close_pw = true;
                        }
                    });
                });
            if close_pw {
                self.winpe_power_confirm = None;
            }
        }
    }

    fn dispatch_danger_action(&mut self, action: PendingDangerAction) {
        let Some((target, ss, _)) = self.current_target() else {
            return;
        };
        let lock = self.forensic_lock;
        let tx = self.tx.clone().unwrap();

        match action {
            PendingDangerAction::RepairSector { lba, count } => {
                if let MediaTarget::PhysicalDrive(idx) = target {
                    self.part_worker_busy = true;
                    thread::spawn(move || {
                        let r = repair_soft_bad_sector(idx, lba, count, lock);
                        let _ = tx.send(WorkerEvent::ActionComplete(r));
                    });
                }
            }
            PendingDangerAction::GptCrcRepair => {
                self.part_worker_busy = true;
                thread::spawn(move || {
                    let r = RawMediaHandle::open_readonly(target)
                        .and_then(|mut mh| repair_primary_gpt_crc(&mut mh, lock));
                    let _ = tx.send(WorkerEvent::ActionComplete(r));
                });
            }
            PendingDangerAction::WriteMbr { candidate_ids } => {
                if let Some(ref rep) = self.partition_report {
                    let picked: Vec<_> = rep
                        .candidates
                        .iter()
                        .filter(|c| candidate_ids.contains(&c.id))
                        .cloned()
                        .collect();
                    self.part_worker_busy = true;
                    thread::spawn(move || {
                        let refs: Vec<_> = picked.iter().collect();
                        let r = RawMediaHandle::open_readonly(target.clone()).and_then(|mut mh| {
                            write_mbr_from_selected_candidates(&target, ss, &refs, &mut mh, lock)
                        });
                        let _ = tx.send(WorkerEvent::ActionComplete(r));
                    });
                }
            }
            PendingDangerAction::RestoreLbaBackup { path } => {
                self.part_worker_busy = true;
                thread::spawn(move || {
                    let r = restore_lba_0_33_from_backup(&target, ss, &path, lock)
                        .map(|n| format!("LBA 0..33 백업 롤백 완료 ({} bytes 복원됨)", n));
                    let _ = tx.send(WorkerEvent::ActionComplete(r));
                });
            }
            PendingDangerAction::NistWipe {
                start_lba,
                count,
                pattern,
                verify,
            } => {
                self.wipe_running = true;
                self.wipe_cancel.store(false, Ordering::Relaxed);
                let cancel = self.wipe_cancel.clone();
                thread::spawn(move || {
                    let r = execute_nist_software_wipe(
                        &target,
                        ss,
                        start_lba,
                        count,
                        pattern,
                        verify,
                        lock,
                        &cancel,
                        |d, t, s| {
                            let _ = tx.send(WorkerEvent::WipeProgress(d, t, s.clone()));
                        },
                    );
                    let _ = tx.send(WorkerEvent::ActionComplete(r));
                });
            }
            PendingDangerAction::HardwareSanitize { action_code, .. } => {
                if let MediaTarget::PhysicalDrive(idx) = target {
                    self.wipe_running = true;
                    thread::spawn(move || {
                        let r = execute_hardware_sanitize(idx, action_code, lock);
                        let _ = tx.send(WorkerEvent::ActionComplete(r));
                    });
                }
            }
        }
    }
}

impl Win32EguiApp for WinpeLiteApp {
    fn init(&mut self, ctx: &egui::Context) {
        let mut visuals = egui::Visuals::dark();
        visuals.panel_fill = COL_BG;
        visuals.window_fill = COL_SURFACE;
        visuals.extreme_bg_color = COL_CARD;
        ctx.set_visuals(visuals);
    }

    fn update(&mut self, ctx: &egui::Context, host: &Win32HostServices) {
        self.poll_worker_events(ctx);

        let cur_epoch = host.device_change_epoch();
        if cur_epoch != self.last_device_change_epoch {
            let cooldown_ok = self
                .last_hotplug_refresh
                .map(|t| t.elapsed().as_millis() >= 800)
                .unwrap_or(true);
            if cooldown_ok && !self.scan_running && !self.dd_running && !self.wipe_running {
                self.last_device_change_epoch = cur_epoch;
                self.last_hotplug_refresh = Some(std::time::Instant::now());
                self.trigger_drive_refresh();
            }
        }

        if ctx.input(|i| i.key_pressed(egui::Key::F5)) {
            self.trigger_drive_refresh();
        }

        if self.scan_running
            || self.dd_running
            || self.wipe_running
            || self.file_worker_busy
            || self.part_worker_busy
            || self.crypto_busy
            || self.lba_trace_busy
            || self.bit_carve_busy
        {
            ctx.request_repaint();
        }

        self.render_top_bar(ctx, host);
        self.render_nav_rail(ctx);

        egui::TopBottomPanel::bottom("status_bar")
            .frame(
                egui::Frame::none()
                    .fill(COL_SURFACE)
                    .inner_margin(egui::Margin::symmetric(12.0, 5.0))
                    .stroke(Stroke::new(1.0_f32, COL_BORDER)),
            )
            .show(ctx, |ui| {
                let (is_err, ref msg) = self.status_banner;
                ui.label(
                    RichText::new(msg)
                        .size(12.0)
                        .color(if is_err { COL_BAD } else { COL_GOOD }),
                );
            });

        egui::CentralPanel::default()
            .frame(
                egui::Frame::none()
                    .fill(COL_BG)
                    .inner_margin(egui::Margin::same(12.0)),
            )
            .show(ctx, |ui| match self.active_tab {
                NavTab::Dashboard => self.render_dashboard(ui, host),
                NavTab::SurfaceGrid => self.render_surface_grid(ui, host),
                NavTab::FileRecovery => self.render_file_recovery(ui, host),
                NavTab::PartitionRecovery => self.render_partition_recovery(ui, host),
                NavTab::DdrescueClone => self.render_ddrescue(ui, host),
                NavTab::RepairSanitize => self.render_repair_sanitize(ui),
            });

        self.render_modals(ctx, host);
    }
}

fn wipe_bytes_from_string(s: &mut String) {
    unsafe {
        let vec = s.as_mut_vec();
        wipe_bytes(vec);
        vec.clear();
    }
}

fn format_hex_dump(lba: u64, data: &[u8]) -> String {
    let mut out = format!("LBA {} ({} bytes):\n", lba, data.len());
    for (row, chunk) in data.chunks(16).enumerate() {
        out.push_str(&format!("{:04X}: ", row * 16));
        for i in 0..16 {
            if i < chunk.len() {
                out.push_str(&format!("{:02X} ", chunk[i]));
            } else {
                out.push_str("   ");
            }
        }
        out.push_str(" |");
        for &b in chunk {
            let ch = if (0x20..=0x7E).contains(&b) {
                b as char
            } else {
                '.'
            };
            out.push(ch);
        }
        out.push_str("|\n");
    }
    out
}

fn parse_hex_stream(input: &str) -> Vec<u8> {
    let cleaned: String = input
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect();
    let mut out = Vec::with_capacity(cleaned.len() / 2);
    let bytes = cleaned.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if let Ok(hex_str) = std::str::from_utf8(&bytes[i..i + 2]) {
            if let Ok(b) = u8::from_str_radix(hex_str, 16) {
                out.push(b);
            }
        }
        i += 2;
    }
    out
}
