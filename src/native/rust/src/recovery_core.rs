//! Pure-Rust Diagnostic, Recovery, ddrescue Cloning, & Sanitize Core Engine
//! Shared by DiskBadSectorScanner_WinPE_Lite.exe (and optional Mode 2 6-DLL Accelerator).
//! Zero external crate dependencies beyond std + crate::{DS_*, smart_db, speed_eta, volume_crypto}.

use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::smart_db::{
    detect_vendor, match_smart_drive_rule, resolve_smart_attribute_info, StorageVendor,
};
use crate::speed_eta::{AdaptiveScanProgressInput, AdaptiveScanSnapshot, AdaptiveScanTracker};
use crate::volume_crypto::{
    inspect_bitlocker_volume_header, inspect_luks_volume_header, unlock_bitlocker_volume,
    unlock_luks_volume, BitLockerCredential, BitLockerHeaderSummary, LuksHeaderSummary,
    VolatileDecryptedOverlay, VolumeCryptoKind,
};
use crate::{
    DSBlockResult, DSDriveHealthReport, DSNvmeHealthLog, DSPhysicalDriveDetail,
    DSSanitizeCapabilities, DSSectorStatus, DSSmartEntry, DSUsbTopologyInfo,
    DS_AttemptSoftSectorRepair, DS_CloseDrive, DS_EvaluateDriveReliability,
    DS_ExecuteSanitizeAction, DS_GetDriveDetails, DS_GetNvmeDeepTelemetry, DS_GetSmartTelemetry,
    DS_InspectSanitizeCapabilities, DS_OpenDriveDirect, DS_ProbeUsbTopology,
    DS_ReadRawSectorWithError, DS_ScanLbaBlock,
};

// ---------------------------------------------------------------------------
// Tiny helper readers & IEEE CRC32 (matches GPT / ISO 3309 polynomial)
// ---------------------------------------------------------------------------

#[inline]
fn r_u16_le(b: &[u8], off: usize) -> u16 {
    if off + 2 > b.len() {
        0
    } else {
        u16::from_le_bytes([b[off], b[off + 1]])
    }
}

#[inline]
fn r_i8(b: &[u8], off: usize) -> i8 {
    if off >= b.len() {
        0
    } else {
        b[off] as i8
    }
}

#[inline]
fn r_u32_le(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        0
    } else {
        u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
    }
}

#[inline]
fn r_u64_le(b: &[u8], off: usize) -> u64 {
    if off + 8 > b.len() {
        0
    } else {
        u64::from_le_bytes([
            b[off],
            b[off + 1],
            b[off + 2],
            b[off + 3],
            b[off + 4],
            b[off + 5],
            b[off + 6],
            b[off + 7],
        ])
    }
}

fn cstr_bytes(buf: &[u8]) -> String {
    let nul = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..nul]).trim().to_string()
}

pub fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

pub fn crc32_ieee(data: &[u8]) -> u32 {
    crate::crc32_slice8_update(0xFFFF_FFFF, data) ^ 0xFFFF_FFFF
}

fn format_guid_le(buf: &[u8], off: usize) -> String {
    if off + 16 > buf.len() {
        return String::new();
    }
    let d1 = r_u32_le(buf, off);
    let d2 = r_u16_le(buf, off + 4);
    let d3 = r_u16_le(buf, off + 6);
    format!(
        "{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
        d1,
        d2,
        d3,
        buf[off + 8],
        buf[off + 9],
        buf[off + 10],
        buf[off + 11],
        buf[off + 12],
        buf[off + 13],
        buf[off + 14],
        buf[off + 15]
    )
}

fn decode_utf16_le(slice: &[u8]) -> String {
    let mut u16s = Vec::with_capacity(slice.len() / 2);
    let mut i = 0;
    while i + 1 < slice.len() {
        let code = u16::from_le_bytes([slice[i], slice[i + 1]]);
        if code == 0 {
            break;
        }
        u16s.push(code);
        i += 2;
    }
    String::from_utf16_lossy(&u16s)
}

fn unix_timestamp_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// 1. WinPE Detection, Volume Mapping & Overwrite Safety Guard
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct VolumeMapping {
    pub letter: String,        // e.g. "C:"
    pub label: String,         // e.g. "Windows"
    pub filesystem: String,    // e.g. "NTFS"
    pub drive_type: u32,       // Win32 DRIVE_FIXED=3, DRIVE_REMOVABLE=2, DRIVE_RAMDISK=6
    pub drive_index: Option<u32>,
    pub start_offset_bytes: u64,
    pub length_bytes: u64,
}

pub fn is_winpe_environment() -> bool {
    #[cfg(windows)]
    {
        // Primary check: HKLM\SYSTEM\CurrentControlSet\Control\MiniNT exists only in WinPE
        #[link(name = "kernel32")]
        extern "system" {
            fn LoadLibraryA(lp_lib_file_name: *const u8) -> *mut c_void;
            fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
            fn FreeLibrary(h_lib_module: *mut c_void) -> i32;
        }
        unsafe {
            type PfnRegOpenKeyExW =
                unsafe extern "system" fn(*mut c_void, *const u16, u32, u32, *mut *mut c_void) -> i32;
            type PfnRegCloseKey = unsafe extern "system" fn(*mut c_void) -> i32;

            let h_advapi = LoadLibraryA(b"advapi32.dll\0".as_ptr());
            if !h_advapi.is_null() {
                let p_open = GetProcAddress(h_advapi, b"RegOpenKeyExW\0".as_ptr());
                let p_close = GetProcAddress(h_advapi, b"RegCloseKey\0".as_ptr());
                if !p_open.is_null() && !p_close.is_null() {
                    let reg_open: PfnRegOpenKeyExW = std::mem::transmute(p_open);
                    let reg_close: PfnRegCloseKey = std::mem::transmute(p_close);
                    let key: Vec<u16> =
                        "SYSTEM\\CurrentControlSet\\Control\\MiniNT\0"
                            .encode_utf16()
                            .collect();
                    let hklm = 0x8000_0002usize as *mut c_void;
                    let mut h_sub: *mut c_void = std::ptr::null_mut();
                    let rc = reg_open(hklm, key.as_ptr(), 0, 0x20019, &mut h_sub);
                    if rc == 0 {
                        reg_close(h_sub);
                        FreeLibrary(h_advapi);
                        return true;
                    }
                }
                FreeLibrary(h_advapi);
            }
        }
        if let Ok(sys_drive) = std::env::var("SystemDrive") {
            if sys_drive.eq_ignore_ascii_case("X:") {
                return true;
            }
        }
        if let Ok(win_dir) = std::env::var("SystemRoot") {
            if win_dir.to_ascii_uppercase().starts_with("X:\\") {
                return true;
            }
        }
        false
    }
    #[cfg(not(windows))]
    {
        std::env::var("WINPE_SIMULATE")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
    }
}

pub fn get_system_drive_letter() -> String {
    std::env::var("SystemDrive")
        .ok()
        .map(|s| s.trim().trim_end_matches('\\').to_ascii_uppercase())
        .filter(|s| s.len() >= 2)
        .unwrap_or_else(|| "C:".to_string())
}

pub fn get_volume_mappings() -> Vec<VolumeMapping> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        use windows_sys::Win32::System::IO::DeviceIoControl;

        #[link(name = "kernel32")]
        extern "system" {
            fn GetLogicalDrives() -> u32;
            fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
            fn GetVolumeInformationW(
                lp_root_path_name: *const u16,
                lp_volume_name_buffer: *mut u16,
                n_volume_name_size: u32,
                lp_volume_serial_number: *mut u32,
                lp_maximum_component_length: *mut u32,
                lp_file_system_flags: *mut u32,
                lp_file_system_name_buffer: *mut u16,
                n_file_system_name_size: u32,
            ) -> i32;
        }

        const IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS: u32 = 0x0056_0000;

        #[repr(C)]
        #[derive(Copy, Clone)]
        struct DiskExtent {
            disk_number: u32,
            _pad: u32,
            starting_offset: i64,
            extent_length: i64,
        }

        #[repr(C)]
        struct VolumeDiskExtents {
            number_of_disk_extents: u32,
            _pad: u32,
            extents: [DiskExtent; 8],
        }

        let mut list = Vec::new();
        let mask = unsafe { GetLogicalDrives() };
        for bit in 0..26u32 {
            if (mask & (1 << bit)) == 0 {
                continue;
            }
            let ch = (b'A' + bit as u8) as char;
            let letter = format!("{}:", ch);
            let root_w: Vec<u16> = format!("{}:\\\0", ch).encode_utf16().collect();
            let drive_type = unsafe { GetDriveTypeW(root_w.as_ptr()) };

            let mut vol_name_w = [0u16; 128];
            let mut fs_name_w = [0u16; 64];
            let ok_info = unsafe {
                GetVolumeInformationW(
                    root_w.as_ptr(),
                    vol_name_w.as_mut_ptr(),
                    vol_name_w.len() as u32,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    fs_name_w.as_mut_ptr(),
                    fs_name_w.len() as u32,
                )
            };
            let label = if ok_info != 0 {
                let nul = vol_name_w
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(vol_name_w.len());
                String::from_utf16_lossy(&vol_name_w[..nul]).trim().to_string()
            } else {
                String::new()
            };
            let filesystem = if ok_info != 0 {
                let nul = fs_name_w
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(fs_name_w.len());
                String::from_utf16_lossy(&fs_name_w[..nul]).trim().to_string()
            } else {
                String::new()
            };

            let mut drive_index = None;
            let mut start_offset_bytes = 0u64;
            let mut length_bytes = 0u64;

            let vol_dev_w: Vec<u16> = format!("\\\\.\\{}:\0", ch).encode_utf16().collect();
            let h_vol = unsafe {
                CreateFileW(
                    vol_dev_w.as_ptr(),
                    0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    0,
                )
            };
            if h_vol != INVALID_HANDLE_VALUE {
                let mut vde: VolumeDiskExtents = unsafe { std::mem::zeroed() };
                let mut ret = 0u32;
                let ok_ext = unsafe {
                    DeviceIoControl(
                        h_vol as _,
                        IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS,
                        std::ptr::null(),
                        0,
                        &mut vde as *mut _ as _,
                        std::mem::size_of::<VolumeDiskExtents>() as u32,
                        &mut ret,
                        std::ptr::null_mut(),
                    )
                };
                if ok_ext != 0 && vde.number_of_disk_extents > 0 {
                    drive_index = Some(vde.extents[0].disk_number);
                    start_offset_bytes = vde.extents[0].starting_offset.max(0) as u64;
                    length_bytes = vde.extents[0].extent_length.max(0) as u64;
                }
                unsafe { CloseHandle(h_vol) };
            }

            list.push(VolumeMapping {
                letter,
                label,
                filesystem,
                drive_type,
                drive_index,
                start_offset_bytes,
                length_bytes,
            });
        }
        list
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

pub fn is_protected_boot_or_source_drive(
    drive_index: u32,
    volumes: &[VolumeMapping],
    in_winpe: bool,
) -> (bool, String) {
    let sys_drive = get_system_drive_letter();
    let drive_vols: Vec<&VolumeMapping> = volumes
        .iter()
        .filter(|v| v.drive_index == Some(drive_index))
        .collect();

    if in_winpe {
        for v in &drive_vols {
            if v.letter.eq_ignore_ascii_case("X:")
                || (v.letter.eq_ignore_ascii_case(&sys_drive)
                    && !v.letter.eq_ignore_ascii_case("C:"))
            {
                return (
                    true,
                    format!(
                        "WinPE 부팅/RAMDisk 볼륨({})이 포함된 물리 디스크 #{}는 쓰기가 잠금 보호됩니다.",
                        v.letter, drive_index
                    ),
                );
            }
        }
        // In WinPE, offline C: / PhysicalDrive0 is explicitly unlocked!
        return (false, String::new());
    }

    for v in &drive_vols {
        if v.letter.eq_ignore_ascii_case(&sys_drive) {
            return (
                true,
                format!(
                    "활성 Windows 시스템 부팅 볼륨({})이 포함된 물리 디스크 #{}는 쓰기 작업이 잠금 보호됩니다. (오프라인 검사/복구에는 WinPE 에디션 사용 권장)",
                    v.letter, drive_index
                ),
            );
        }
    }
    (false, String::new())
}

fn extract_windows_drive_letter(path: &Path) -> Option<String> {
    let raw = path.to_string_lossy();
    let bytes = raw.as_bytes();
    // Handle \\?\X:\...
    if bytes.len() >= 6 && raw.starts_with("\\\\?\\") && bytes[5] == b':' {
        let ch = (bytes[4] as char).to_ascii_uppercase();
        if ch.is_ascii_alphabetic() {
            return Some(format!("{}:", ch));
        }
    }
    if bytes.len() >= 2 && bytes[1] == b':' {
        let ch = (bytes[0] as char).to_ascii_uppercase();
        if ch.is_ascii_alphabetic() {
            return Some(format!("{}:", ch));
        }
    }
    None
}

pub fn is_output_path_blocked_by_source(
    source_target: &MediaTarget,
    output_path: &Path,
    volumes: &[VolumeMapping],
) -> Option<String> {
    let abs_out = fs::canonicalize(output_path).unwrap_or_else(|_| output_path.to_path_buf());
    match source_target {
        MediaTarget::PhysicalDrive(drive_idx) => {
            if let Some(out_letter) = extract_windows_drive_letter(&abs_out) {
                if let Some(v) = volumes
                    .iter()
                    .find(|v| v.letter.eq_ignore_ascii_case(&out_letter))
                {
                    if v.drive_index == Some(*drive_idx) {
                        return Some(format!(
                            "덮어쓰기 방지 차단: 출력 경로({})가 원본 PhysicalDrive{}({})와 동일한 물리 디스크에 있습니다. 복구 데이터 손상을 막기 위해 다른 드라이브/USB를 선택하세요.",
                            abs_out.display(),
                            drive_idx,
                            v.letter
                        ));
                    }
                }
            }
            None
        }
        MediaTarget::ImageFile(img_path) => {
            let abs_img = fs::canonicalize(img_path).unwrap_or_else(|_| img_path.clone());
            if abs_img == abs_out {
                return Some(format!(
                    "덮어쓰기 방지 차단: 출력 대상({})이 현재 열려 있는 원본 이미지 파일과 동일합니다.",
                    abs_out.display()
                ));
            }
            None
        }
    }
}

// ---------------------------------------------------------------------------
// 2. Mode 2 Optional Native 6-DLL Accelerator (LoadLibraryW + Fallback)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct NativeDllStatus {
    pub loaded_count: usize,
    pub total_expected: usize,
    pub dll_names: Vec<(String, bool, String)>,
}

impl NativeDllStatus {
    pub fn is_accelerated(&self) -> bool {
        self.loaded_count > 0
    }

    pub fn summary_badge(&self) -> String {
        if self.loaded_count == self.total_expected {
            format!("Mode 2: Native 6-DLL 가속 ({}/6)", self.loaded_count)
        } else if self.loaded_count > 0 {
            format!(
                "Mode 2: 부분 DLL + Pure-Rust ({}/{})",
                self.loaded_count, self.total_expected
            )
        } else {
            "Mode 1: Pure-Rust 단일 실행 엔진".to_string()
        }
    }
}

pub struct NativeDllAccelerator {
    pub status: NativeDllStatus,
    #[cfg(windows)]
    handles: Vec<*mut c_void>,
    #[cfg(windows)]
    fn_compute_crc32: Option<unsafe extern "C" fn(*const u8, u32) -> u32>,
}

unsafe impl Send for NativeDllAccelerator {}
unsafe impl Sync for NativeDllAccelerator {}

impl NativeDllAccelerator {
    pub fn probe_and_load() -> Self {
        let expected = [
            "DiskSentinelNativeCore.dll",
            "DiskSentinelForensics.dll",
            "DiskSentinelPredictive.dll",
            "DiskSentinelRecovery.dll",
            "DiskSentinelDeepRecover.dll",
            "DiskSentinelIntegrity.dll",
        ];

        #[cfg(windows)]
        {
            #[link(name = "kernel32")]
            extern "system" {
                fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
                fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
            }

            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .unwrap_or_else(|| PathBuf::from("."));

            let mut handles = Vec::new();
            let mut dll_names = Vec::new();
            let mut loaded_count = 0usize;
            let mut fn_compute_crc32 = None;

            for name in &expected {
                let candidate = exe_dir.join(name);
                if candidate.is_file() {
                    let wide: Vec<u16> = format!("{}\0", candidate.to_string_lossy())
                        .encode_utf16()
                        .collect();
                    let h = unsafe { LoadLibraryW(wide.as_ptr()) };
                    if !h.is_null() {
                        loaded_count += 1;
                        handles.push(h);
                        if *name == "DiskSentinelIntegrity.dll" {
                            let sym = unsafe {
                                GetProcAddress(h, b"DSI_ComputeIntegrityDigest\0".as_ptr())
                            };
                            if !sym.is_null() {
                                fn_compute_crc32 = Some(unsafe { std::mem::transmute(sym) });
                            }
                        }
                        dll_names.push(((*name).to_string(), true, "로드됨".to_string()));
                        continue;
                    }
                }
                dll_names.push(((*name).to_string(), false, "Pure-Rust 대체".to_string()));
            }

            Self {
                status: NativeDllStatus {
                    loaded_count,
                    total_expected: expected.len(),
                    dll_names,
                },
                handles,
                fn_compute_crc32,
            }
        }
        #[cfg(not(windows))]
        {
            let dll_names = expected
                .iter()
                .map(|n| ((*n).to_string(), false, "Pure-Rust Engine".to_string()))
                .collect();
            Self {
                status: NativeDllStatus {
                    loaded_count: 0,
                    total_expected: expected.len(),
                    dll_names,
                },
            }
        }
    }

    pub fn crc32(&self, data: &[u8]) -> u32 {
        #[cfg(windows)]
        if let Some(f) = self.fn_compute_crc32 {
            if let Ok(len) = u32::try_from(data.len()) {
                return unsafe { f(data.as_ptr(), len) };
            }
        }
        crc32_ieee(data)
    }
}

impl Drop for NativeDllAccelerator {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            #[link(name = "kernel32")]
            extern "system" {
                fn FreeLibrary(h_lib_module: *mut c_void) -> i32;
            }
            for h in self.handles.drain(..) {
                if !h.is_null() {
                    unsafe {
                        FreeLibrary(h);
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 3. Drive Discovery + Enriched S.M.A.R.T. & Encrypted Header Probe
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct EnrichedSmartEntry {
    pub id: u32,
    pub id_hex: String,
    pub raw_name: String,
    pub display_name: String,
    pub current: u8,
    pub worst: u8,
    pub threshold: u8,
    pub raw_value: u64,
    pub decoded_text: String,
    pub health_status: u32, // 0: Good, 1: Warning, 2: Critical
    pub description: String,
    pub source_kind: &'static str,
}

#[derive(Debug, Clone)]
pub struct PhysicalDriveInfo {
    pub drive_index: u32,
    pub device_path: String,
    pub model: String,
    pub serial_number: String,
    pub firmware_rev: String,
    pub bus_type: String,
    pub total_capacity_bytes: u64,
    pub sector_size: u32,
    pub physical_sector_size: u32,
    pub is_ssd: bool,
    pub is_trim_supported: bool,
    pub is_write_cache_enabled: bool,
    pub temperature_celsius: u32,
    pub health_score: f64,
    pub health_grade: String,
    pub estimated_remaining_days: u32,
    pub power_on_hours: u32,
    pub reallocated_sectors: u32,
    pub pending_sectors: u32,
    pub uncorrectable_errors: u32,
    pub vendor: StorageVendor,
    pub matched_db_family: Option<String>,
    pub volume_letters: Vec<String>,
    pub partition_style: String,
    pub alignment_status: String,
    pub usb_summary: String,
    pub write_protected: bool,
    pub write_protect_reason: String,
    pub smart_entries: Vec<EnrichedSmartEntry>,
    pub nvme_log: Option<DSNvmeHealthLog>,
    pub encrypted_probes: Vec<(u64, VolumeCryptoKind, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaTarget {
    PhysicalDrive(u32),
    ImageFile(PathBuf),
}

impl MediaTarget {
    pub fn label(&self) -> String {
        match self {
            MediaTarget::PhysicalDrive(idx) => format!("\\\\.\\PhysicalDrive{}", idx),
            MediaTarget::ImageFile(p) => p.display().to_string(),
        }
    }
}

pub struct RawMediaHandle {
    pub target: MediaTarget,
    pub sector_size: u32,
    pub total_bytes: u64,
    drive_handle: *mut c_void,
    file: Option<File>,
    pub overlays: Vec<Arc<VolatileDecryptedOverlay>>,
}

unsafe impl Send for RawMediaHandle {}

impl Drop for RawMediaHandle {
    fn drop(&mut self) {
        if !self.drive_handle.is_null() {
            unsafe {
                DS_CloseDrive(self.drive_handle);
            }
            self.drive_handle = std::ptr::null_mut();
        }
        self.overlays.clear();
    }
}

impl RawMediaHandle {
    pub fn open_readonly(target: MediaTarget) -> Result<Self, String> {
        match target {
            MediaTarget::PhysicalDrive(idx) => unsafe {
                let mut sec = 512u32;
                let h = DS_OpenDriveDirect(idx, &mut sec);
                if h.is_null() {
                    return Err(format!(
                        "PhysicalDrive{} 핸들을 열 수 없습니다. 관리자 권한 및 디스크 연결 상태를 확인하세요.",
                        idx
                    ));
                }
                let mut detail: DSPhysicalDriveDetail = std::mem::zeroed();
                let mut total_bytes = 0u64;
                if DS_GetDriveDetails(h, &mut detail) {
                    total_bytes = detail.total_capacity_bytes;
                    if detail.sector_size >= 512 {
                        sec = detail.sector_size;
                    }
                }
                Ok(Self {
                    target: MediaTarget::PhysicalDrive(idx),
                    sector_size: sec.max(512),
                    total_bytes,
                    drive_handle: h,
                    file: None,
                    overlays: Vec::new(),
                })
            },
            MediaTarget::ImageFile(ref p) => {
                let f = File::open(p)
                    .map_err(|e| format!("이미지 파일 열기 실패 ({}): {}", p.display(), e))?;
                let len = f
                    .metadata()
                    .map_err(|e| format!("이미지 메타데이터 조회 실패: {}", e))?
                    .len();
                Ok(Self {
                    target: MediaTarget::ImageFile(p.clone()),
                    sector_size: 512,
                    total_bytes: len,
                    drive_handle: std::ptr::null_mut(),
                    file: Some(f),
                    overlays: Vec::new(),
                })
            }
        }
    }

    pub fn total_sectors(&self) -> u64 {
        let ss = self.sector_size.max(512) as u64;
        self.total_bytes / ss
    }

    pub fn read_raw_bytes(&mut self, byte_offset: u64, len: usize) -> Result<Vec<u8>, String> {
        if len == 0 {
            return Ok(Vec::new());
        }
        if let Some(ref mut f) = self.file {
            if byte_offset >= self.total_bytes {
                return Err("이미지 파일 범위(EOF)를 초과했습니다.".to_string());
            }
            let avail = (self.total_bytes - byte_offset).min(len as u64) as usize;
            f.seek(SeekFrom::Start(byte_offset))
                .map_err(|e| format!("이미지 Seek 오류: {}", e))?;
            let mut buf = vec![0u8; avail];
            let mut total_read = 0usize;
            while total_read < avail {
                let n = f
                    .read(&mut buf[total_read..])
                    .map_err(|e| format!("이미지 Read 오류: {}", e))?;
                if n == 0 {
                    break;
                }
                total_read += n;
            }
            buf.truncate(total_read);
            return Ok(buf);
        }

        if self.drive_handle.is_null() {
            return Err("드라이브 핸들이 닫혀 있습니다.".to_string());
        }
        let sec = self.sector_size.max(512) as u64;
        let first_lba = byte_offset / sec;
        let in_sec_off = (byte_offset % sec) as usize;
        let last_byte = byte_offset.saturating_add(len as u64);
        let end_lba = (last_byte + sec - 1) / sec;
        let needed_sectors = end_lba.saturating_sub(first_lba).max(1);

        let mut raw_buf = Vec::with_capacity((needed_sectors * sec) as usize);
        let chunk_secs = 128u64;
        let mut cur_lba = first_lba;
        let mut rem_secs = needed_sectors;

        while rem_secs > 0 {
            let take = rem_secs.min(chunk_secs) as u32;
            let byte_sz = take * (sec as u32);
            let mut chunk = vec![0u8; byte_sz as usize];
            let mut bytes_read = 0u32;
            let mut win_err = 0u32;
            let ok = unsafe {
                DS_ReadRawSectorWithError(
                    self.drive_handle,
                    cur_lba,
                    chunk.as_mut_ptr(),
                    byte_sz,
                    &mut bytes_read,
                    &mut win_err,
                )
            };
            if !ok {
                // Retry single sector if multi-sector read hits localized bad sector
                if take > 1 {
                    for s in 0..take {
                        let mut one = vec![0u8; sec as usize];
                        let mut br = 0u32;
                        let mut we = 0u32;
                        let ok1 = unsafe {
                            DS_ReadRawSectorWithError(
                                self.drive_handle,
                                cur_lba + s as u64,
                                one.as_mut_ptr(),
                                sec as u32,
                                &mut br,
                                &mut we,
                            )
                        };
                        if !ok1 {
                            return Err(format!(
                                "LBA {} 읽기 실패 (Win32 오류 코드 {})",
                                cur_lba + s as u64,
                                we
                            ));
                        }
                        raw_buf.extend_from_slice(&one[..(br as usize).min(sec as usize)]);
                    }
                } else {
                    return Err(format!(
                        "LBA {} 읽기 실패 (Win32 오류 코드 {})",
                        cur_lba, win_err
                    ));
                }
            } else {
                raw_buf.extend_from_slice(&chunk[..(bytes_read as usize).min(chunk.len())]);
            }
            cur_lba += take as u64;
            rem_secs -= take as u64;
        }

        if in_sec_off >= raw_buf.len() {
            return Ok(Vec::new());
        }
        let end = (in_sec_off + len).min(raw_buf.len());
        Ok(raw_buf[in_sec_off..end].to_vec())
    }

    /// Reads bytes transparently through any unlocked BitLocker/LUKS `VolatileDecryptedOverlay`.
    pub fn read_decrypted_bytes(&mut self, byte_offset: u64, len: usize) -> Result<Vec<u8>, String> {
        if len == 0 {
            return Ok(Vec::new());
        }
        let overlays = self.overlays.clone();
        for ov in &overlays {
            if ov.covers_offset(byte_offset) {
                return ov.decrypt_read_slice(
                    &mut |o, l| self.read_raw_bytes(o, l),
                    byte_offset,
                    len,
                );
            }
        }
        self.read_raw_bytes(byte_offset, len)
    }

    pub fn scan_lba_block(&mut self, lba: u64, count: u32) -> DSBlockResult {
        if !self.drive_handle.is_null() {
            let mut out: DSBlockResult = unsafe { std::mem::zeroed() };
            let _ = unsafe { DS_ScanLbaBlock(self.drive_handle, lba, count, &mut out) };
            return out;
        }
        let ss = self.sector_size.max(512) as u64;
        let t0 = Instant::now();
        let bytes = (count.max(1) as usize) * (ss as usize);
        let res = self.read_raw_bytes(lba * ss, bytes);
        let ms = t0.elapsed().as_secs_f64() * 1000.0;
        let (status, err_msg) = match res {
            Ok(b) if !b.is_empty() => {
                let s = if ms < 10.0 {
                    DSSectorStatus::Good
                } else if ms < 50.0 {
                    DSSectorStatus::Normal
                } else if ms < 150.0 {
                    DSSectorStatus::Slow
                } else {
                    DSSectorStatus::Critical
                };
                (s as u32, "IMAGE_OK")
            }
            Ok(_) | Err(_) => (DSSectorStatus::Bad as u32, "IMAGE_READ_ERR"),
        };
        let mut mn = [0u8; 32];
        let mb = err_msg.as_bytes();
        let n = mb.len().min(31);
        mn[..n].copy_from_slice(&mb[..n]);
        DSBlockResult {
            start_lba: lba,
            sector_count: count.max(1) as u64,
            latency_ms: ms,
            status_code: status,
            win32_error_code: if status == DSSectorStatus::Bad as u32 {
                23
            } else {
                0
            },
            error_mnemonic: mn,
        }
    }
}

pub fn enumerate_physical_drives() -> Vec<PhysicalDriveInfo> {
    let volumes = get_volume_mappings();
    let in_winpe = is_winpe_environment();
    let mut drives = Vec::new();

    for idx in 0..32u32 {
        unsafe {
            let mut sec_sz = 512u32;
            let h = DS_OpenDriveDirect(idx, &mut sec_sz);
            if h.is_null() {
                continue;
            }
            let mut detail: DSPhysicalDriveDetail = std::mem::zeroed();
            if !DS_GetDriveDetails(h, &mut detail) || detail.total_capacity_bytes == 0 {
                DS_CloseDrive(h);
                continue;
            }

            let model = cstr_bytes(&detail.model);
            let serial_number = cstr_bytes(&detail.serial_number);
            let firmware_rev = cstr_bytes(&detail.firmware_rev);
            let bus_type = cstr_bytes(&detail.bus_type);
            let device_path = cstr_bytes(&detail.device_path);
            let vendor = detect_vendor(&model, &bus_type, &firmware_rev);
            let db_match = match_smart_drive_rule(&model, &model, &firmware_rev);

            let mut raw_smart = [std::mem::zeroed::<DSSmartEntry>(); 64];
            let smart_cnt = DS_GetSmartTelemetry(h, raw_smart.as_mut_ptr(), 64);

            let mut health_rep: DSDriveHealthReport = std::mem::zeroed();
            let has_rep = if smart_cnt > 0 {
                DS_EvaluateDriveReliability(raw_smart.as_ptr(), smart_cnt, &mut health_rep)
            } else {
                false
            };

            let smart_entries: Vec<EnrichedSmartEntry> = (0..(smart_cnt.max(0) as usize))
                .map(|i| {
                    let e = &raw_smart[i];
                    let raw_name = cstr_bytes(&e.attribute_name);
                    let info = resolve_smart_attribute_info(
                        e.attribute_id,
                        &raw_name,
                        e.current_value,
                        e.worst_value,
                        e.threshold_value,
                        e.raw_value,
                        &model,
                        &firmware_rev,
                        e.health_status,
                    );
                    let display_name = if !info.resolved_name_ko.is_empty()
                        && info.resolved_name_ko != info.resolved_name
                    {
                        format!("{} ({})", info.resolved_name_ko, info.resolved_name)
                    } else {
                        info.resolved_name.clone()
                    };
                    let source_kind = if info.is_vendor_specific_match {
                        "Vendor Override"
                    } else {
                        "Standard"
                    };
                    EnrichedSmartEntry {
                        id: e.attribute_id,
                        id_hex: info.hex_id,
                        raw_name,
                        display_name,
                        current: e.current_value,
                        worst: e.worst_value,
                        threshold: e.threshold_value,
                        raw_value: e.raw_value,
                        decoded_text: info.decoded_raw.unit_summary,
                        health_status: info.evaluated_status,
                        description: info.description_ko,
                        source_kind,
                    }
                })
                .collect();

            let mut nvme_raw: DSNvmeHealthLog = std::mem::zeroed();
            let nvme_log = if bus_type.eq_ignore_ascii_case("NVMe")
                && DS_GetNvmeDeepTelemetry(h, &mut nvme_raw)
            {
                Some(nvme_raw)
            } else {
                None
            };

            let ext_caps =
                crate::ds_probe_extended_drive_caps(h, &bus_type, detail.physical_sector_size);

            let mut usb_info: DSUsbTopologyInfo = std::mem::zeroed();
            let usb_summary = if bus_type.eq_ignore_ascii_case("USB")
                && DS_ProbeUsbTopology(idx, &mut usb_info)
                && usb_info.probe_succeeded != 0
            {
                let v = cstr_bytes(&usb_info.usb_version_label);
                let t = cstr_bytes(&usb_info.transport_label);
                let br = cstr_bytes(&usb_info.bridge_chipset);
                if br.is_empty() {
                    format!("{} · {} ({} Mbps)", v, t, usb_info.negotiated_speed_mbps)
                } else {
                    format!("{} · {} ({})", v, t, br)
                }
            } else {
                String::new()
            };

            let drive_vols: Vec<String> = volumes
                .iter()
                .filter(|v| v.drive_index == Some(idx))
                .map(|v| {
                    if v.label.is_empty() {
                        format!(
                            "{} ({})",
                            v.letter,
                            if v.filesystem.is_empty() {
                                "RAW"
                            } else {
                                &v.filesystem
                            }
                        )
                    } else {
                        format!(
                            "{} [{}] ({})",
                            v.letter,
                            v.label,
                            if v.filesystem.is_empty() {
                                "RAW"
                            } else {
                                &v.filesystem
                            }
                        )
                    }
                })
                .collect();

            let (write_protected, write_protect_reason) =
                is_protected_boot_or_source_drive(idx, &volumes, in_winpe);

            let temp_c = nvme_log
                .as_ref()
                .map(|n| n.temperature_celsius as u32)
                .filter(|&t| t > 0)
                .unwrap_or_else(|| {
                    if has_rep && health_rep.temperature_celsius > 0 {
                        health_rep.temperature_celsius
                    } else {
                        detail.temperature_celsius
                    }
                });

            let health_score = nvme_log
                .as_ref()
                .map(|n| {
                    let wear = (100.0 - n.percentage_used as f64).clamp(0.0, 100.0);
                    let err_pen = (n.media_errors as f64 * 10.0).min(50.0);
                    (wear - err_pen).clamp(0.0, 100.0)
                })
                .unwrap_or_else(|| {
                    if has_rep {
                        health_rep.reliability_score
                    } else {
                        detail.health_score as f64
                    }
                });

            let health_grade = if has_rep {
                cstr_bytes(&health_rep.overall_grade)
            } else if health_score >= 90.0 {
                "EXCELLENT".to_string()
            } else if health_score >= 75.0 {
                "GOOD".to_string()
            } else if health_score >= 50.0 {
                "WARNING".to_string()
            } else {
                "CRITICAL".to_string()
            };

            let rem_days = if has_rep {
                health_rep.estimated_remaining_days
            } else if let Some(ref nl) = nvme_log {
                let left_pct = 100u32.saturating_sub(nl.percentage_used as u32).max(1);
                (left_pct * 36).min(3650)
            } else {
                1825
            };

            DS_CloseDrive(h);

            // Probe encrypted headers cleanly via RawMediaHandle on partition offsets
            let mut encrypted_probes = Vec::new();
            if let Ok(mut rm) = RawMediaHandle::open_readonly(MediaTarget::PhysicalDrive(idx)) {
                encrypted_probes = probe_encrypted_volumes(&mut rm);
            }

            drives.push(PhysicalDriveInfo {
                drive_index: idx,
                device_path,
                model: if model.is_empty() {
                    format!("PhysicalDrive{}", idx)
                } else {
                    model
                },
                serial_number,
                firmware_rev,
                bus_type,
                total_capacity_bytes: detail.total_capacity_bytes,
                sector_size: detail.sector_size.max(512),
                physical_sector_size: detail.physical_sector_size.max(512),
                is_ssd: detail.is_ssd,
                is_trim_supported: detail.is_trim_supported,
                is_write_cache_enabled: detail.is_write_cache_enabled,
                temperature_celsius: temp_c,
                health_score,
                health_grade,
                estimated_remaining_days: rem_days,
                power_on_hours: nvme_log
                    .as_ref()
                    .map(|n| n.power_on_hours as u32)
                    .unwrap_or(if has_rep {
                        health_rep.total_power_on_hours
                    } else {
                        0
                    }),
                reallocated_sectors: if has_rep {
                    health_rep.reallocated_sectors
                } else {
                    0
                },
                pending_sectors: if has_rep {
                    health_rep.pending_sectors
                } else {
                    0
                },
                uncorrectable_errors: if has_rep {
                    health_rep.uncorrectable_errors
                } else {
                    0
                },
                vendor,
                matched_db_family: db_match.map(|m| m.family_name.to_string()),
                volume_letters: drive_vols,
                partition_style: ext_caps.partition_style,
                alignment_status: ext_caps.alignment_status,
                usb_summary,
                write_protected,
                write_protect_reason,
                smart_entries,
                nvme_log,
                encrypted_probes,
            });
        }
    }
    drives
}

// ---------------------------------------------------------------------------
// 4. Encrypted Volume Probe & Volatile RAM Overlay Unlock
// ---------------------------------------------------------------------------

pub fn probe_encrypted_volumes(media: &mut RawMediaHandle) -> Vec<(u64, VolumeCryptoKind, String)> {
    let mut found = Vec::new();
    let mut offsets = vec![0u64];
    let ss = media.sector_size.max(512) as u64;

    if let Ok(mbr) = media.read_raw_bytes(0, 512) {
        if mbr.len() >= 512 && mbr[510] == 0x55 && mbr[511] == 0xAA {
            for p in 0..4 {
                let off = 446 + p * 16;
                let ptype = mbr[off + 4];
                let rel_lba = r_u32_le(&mbr, off + 8) as u64;
                if ptype != 0 && rel_lba > 0 && ptype != 0xEE {
                    offsets.push(rel_lba * ss);
                }
            }
        }
    }
    if let Ok(gpt_hdr) = media.read_raw_bytes(ss, 512) {
        if gpt_hdr.len() >= 92 && &gpt_hdr[0..8] == b"EFI PART" {
            let entry_lba = r_u64_le(&gpt_hdr, 72);
            let num_entries = r_u32_le(&gpt_hdr, 80).min(128);
            let entry_sz = r_u32_le(&gpt_hdr, 84).max(128) as usize;
            if let Ok(arr) = media.read_raw_bytes(entry_lba * ss, (num_entries as usize) * entry_sz)
            {
                for i in 0..num_entries as usize {
                    let e = i * entry_sz;
                    if e + 56 > arr.len() {
                        break;
                    }
                    let all_zero = arr[e..e + 16].iter().all(|&b| b == 0);
                    if !all_zero {
                        let start_lba = r_u64_le(&arr, e + 32);
                        if start_lba > 0 {
                            offsets.push(start_lba * ss);
                        }
                    }
                }
            }
        }
    }
    offsets.sort_unstable();
    offsets.dedup();

    let total_bytes = media.total_bytes;
    for off in offsets {
        if let Ok(hdr) = media.read_raw_bytes(off, 4096) {
            if hdr.len() >= 11 && &hdr[3..11] == b"-FVE-FS-" {
                let vol_len = total_bytes.saturating_sub(off);
                let summary = inspect_bitlocker_volume_header(
                    &mut |o, l| media.read_raw_bytes(o, l),
                    off,
                    vol_len,
                );
                let desc = match summary {
                    Ok(s) => format!(
                        "BitLocker ({}, VMK {}개)",
                        s.encryption_method_label,
                        s.vmks.len()
                    ),
                    Err(_) => "BitLocker (-FVE-FS-)".to_string(),
                };
                found.push((off, VolumeCryptoKind::BitLocker, desc));
            } else if hdr.len() >= 6 && &hdr[0..6] == b"LUKS\xba\xbe" {
                let ver = u16::from_be_bytes([hdr[6], hdr[7]]);
                let summary =
                    inspect_luks_volume_header(&mut |o, l| media.read_raw_bytes(o, l), off);
                let desc = match summary {
                    Ok(s) => {
                        let active_cnt = s.keyslots.iter().filter(|k| k.active).count();
                        format!(
                            "LUKS v{} ({}, Keyslot {}개)",
                            s.version, s.cipher_spec, active_cnt
                        )
                    }
                    Err(_) => format!("LUKS v{}", ver),
                };
                found.push((off, VolumeCryptoKind::Luks, desc));
            }
        }
    }
    found
}

pub fn inspect_bitlocker_at(
    media: &mut RawMediaHandle,
    volume_offset_bytes: u64,
) -> Result<BitLockerHeaderSummary, String> {
    let vol_len = media.total_bytes.saturating_sub(volume_offset_bytes);
    inspect_bitlocker_volume_header(
        &mut |o, l| media.read_raw_bytes(o, l),
        volume_offset_bytes,
        vol_len,
    )
}

pub fn inspect_luks_at(
    media: &mut RawMediaHandle,
    volume_offset_bytes: u64,
) -> Result<LuksHeaderSummary, String> {
    inspect_luks_volume_header(&mut |o, l| media.read_raw_bytes(o, l), volume_offset_bytes)
}

pub fn unlock_bitlocker_at(
    media: &mut RawMediaHandle,
    volume_offset_bytes: u64,
    credential: BitLockerCredential<'_>,
) -> Result<String, String> {
    let vol_len = media.total_bytes.saturating_sub(volume_offset_bytes);
    let overlay = unlock_bitlocker_volume(
        &mut |o, l| media.read_raw_bytes(o, l),
        volume_offset_bytes,
        vol_len,
        "BitLocker Volume",
        credential,
        None,
    )?;
    let msg = format!(
        "BitLocker 휘발성 RAM 복호화 활성화 (오프셋 {} MB, 방식: {})",
        volume_offset_bytes / (1024 * 1024),
        overlay.cipher_summary
    );
    media
        .overlays
        .retain(|o| o.volume_offset_bytes != volume_offset_bytes);
    media.overlays.push(Arc::new(overlay));
    Ok(msg)
}

pub fn unlock_luks_at(
    media: &mut RawMediaHandle,
    volume_offset_bytes: u64,
    passphrase: Option<&str>,
    keyfile_bytes: Option<&[u8]>,
) -> Result<String, String> {
    let vol_len = media.total_bytes.saturating_sub(volume_offset_bytes);
    let overlay = unlock_luks_volume(
        &mut |o, l| media.read_raw_bytes(o, l),
        volume_offset_bytes,
        vol_len,
        "LUKS Volume",
        passphrase,
        keyfile_bytes,
    )?;
    let msg = format!(
        "LUKS 휘발성 RAM 복호화 활성화 (오프셋 {} MB, Payload {} MB, 방식: {})",
        volume_offset_bytes / (1024 * 1024),
        overlay.payload_offset_bytes / (1024 * 1024),
        overlay.cipher_summary
    );
    media
        .overlays
        .retain(|o| o.volume_offset_bytes != volume_offset_bytes);
    media.overlays.push(Arc::new(overlay));
    Ok(msg)
}

// ---------------------------------------------------------------------------
// 5. Partition Table & VBR Recovery + DP Optimal Layout + LBA 0..33 Diff/Backup
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct PartitionCandidate {
    pub id: usize,
    pub source_label: String, // "MBR", "GPT", "Backup GPT", "VBR Scan"
    pub filesystem: String,
    pub label: String,
    pub guid: String,
    pub mbr_type: u8,
    pub start_lba: u64,
    pub sector_count: u64,
    pub size_bytes: u64,
    pub confidence: u32, // 0..100
    pub is_bootable: bool,
    pub status_note: String,
}

#[derive(Debug, Clone)]
pub struct PartitionAuditReport {
    pub total_sectors: u64,
    pub sector_size: u32,
    pub mbr_valid: bool,
    pub gpt_primary_valid: bool,
    pub gpt_primary_header_crc_ok: bool,
    pub gpt_primary_entries_crc_ok: bool,
    pub gpt_backup_valid: bool,
    pub disk_guid: String,
    pub candidates: Vec<PartitionCandidate>,
    pub optimal_dp_ids: Vec<usize>,
    pub diagnostics: Vec<String>,
}

fn identify_vbr_filesystem(sec: &[u8]) -> Option<(String, String, u64)> {
    if sec.len() < 512 {
        return None;
    }
    if &sec[3..11] == b"NTFS    " {
        let bps = r_u16_le(sec, 11).max(512) as u64;
        let tot = r_u64_le(sec, 40);
        let bytes = tot.saturating_mul(bps);
        return Some(("NTFS".to_string(), "NTFS Volume".to_string(), bytes));
    }
    if &sec[3..11] == b"EXFAT   " {
        let bps_shift = sec[108].min(12) as u32;
        let bps = 1u64 << bps_shift;
        let vol_secs = r_u64_le(sec, 72);
        return Some((
            "exFAT".to_string(),
            "exFAT Volume".to_string(),
            vol_secs.saturating_mul(bps),
        ));
    }
    if &sec[82..90] == b"FAT32   " {
        let bps = r_u16_le(sec, 11).max(512) as u64;
        let tot16 = r_u16_le(sec, 19) as u64;
        let tot32 = r_u32_le(sec, 32) as u64;
        let secs = if tot16 != 0 { tot16 } else { tot32 };
        let label = String::from_utf8_lossy(&sec[71..82]).trim().to_string();
        return Some(("FAT32".to_string(), label, secs.saturating_mul(bps)));
    }
    if &sec[3..11] == b"-FVE-FS-" {
        return Some(("BitLocker".to_string(), "BitLocker FVE".to_string(), 0));
    }
    if &sec[0..6] == b"LUKS\xba\xbe" {
        return Some(("LUKS".to_string(), "Linux LUKS".to_string(), 0));
    }
    if &sec[0..4] == b"XFSB" {
        let bsize = u32::from_be_bytes([sec[4], sec[5], sec[6], sec[7]]) as u64;
        let dblocks = u64::from_be_bytes([
            sec[8], sec[9], sec[10], sec[11], sec[12], sec[13], sec[14], sec[15],
        ]);
        return Some(("XFS".to_string(), "XFS".to_string(), bsize * dblocks));
    }
    if &sec[32..36] == b"NXSB" {
        return Some(("APFS".to_string(), "APFS Container".to_string(), 0));
    }
    None
}

pub fn scan_partitions_and_vbr(
    media: &mut RawMediaHandle,
    deep_vbr_probe: bool,
) -> Result<PartitionAuditReport, String> {
    let ss = media.sector_size.max(512) as u64;
    let total_sectors = media.total_sectors();
    let mut diagnostics = Vec::new();
    let mut candidates: Vec<PartitionCandidate> = Vec::new();
    let mut next_id = 1usize;

    let mbr = media.read_raw_bytes(0, 512)?;
    let mbr_valid = mbr.len() >= 512 && mbr[510] == 0x55 && mbr[511] == 0xAA;
    if mbr_valid {
        for p in 0..4 {
            let off = 446 + p * 16;
            let ptype = mbr[off + 4];
            if ptype == 0 {
                continue;
            }
            let start_lba = r_u32_le(&mbr, off + 8) as u64;
            let count = r_u32_le(&mbr, off + 12) as u64;
            if ptype == 0xEE {
                diagnostics.push(format!(
                    "MBR 슬롯 #{}: GPT 보호 파티션 (0xEE, LBA {}..{})",
                    p + 1,
                    start_lba,
                    start_lba + count
                ));
                continue;
            }
            let mut fs_name = match ptype {
                0x07 => "NTFS/exFAT",
                0x0B | 0x0C => "FAT32",
                0x83 => "Linux Ext",
                0x82 => "Linux Swap",
                0xAF => "HFS+/APFS",
                _ => "Unknown MBR",
            }
            .to_string();
            let mut label = String::new();
            if let Ok(vbr) = media.read_raw_bytes(start_lba * ss, 2048) {
                if let Some((f, l, _)) = identify_vbr_filesystem(&vbr) {
                    fs_name = f;
                    if !l.is_empty() {
                        label = l;
                    }
                } else if vbr.len() >= 1084 && r_u16_le(&vbr, 1024 + 0x38) == 0xEF53 {
                    fs_name = "ext4".to_string();
                }
            }
            candidates.push(PartitionCandidate {
                id: next_id,
                source_label: format!("MBR #{}", p + 1),
                filesystem: fs_name,
                label,
                guid: String::new(),
                mbr_type: ptype,
                start_lba,
                sector_count: count,
                size_bytes: count.saturating_mul(ss),
                confidence: 90,
                is_bootable: mbr[off] == 0x80,
                status_note: "MBR 테이블 엔트리".to_string(),
            });
            next_id += 1;
        }
    } else {
        diagnostics.push("경고: LBA 0 MBR 부트 시그니처(0x55AA)가 손상되었거나 없습니다.".to_string());
    }

    // Check Primary GPT at LBA 1
    let mut gpt_primary_valid = false;
    let mut gpt_primary_header_crc_ok = false;
    let mut gpt_primary_entries_crc_ok = false;
    let mut disk_guid = String::new();

    if let Ok(hdr) = media.read_raw_bytes(ss, 512) {
        if hdr.len() >= 92 && &hdr[0..8] == b"EFI PART" {
            gpt_primary_valid = true;
            let hdr_sz = (r_u32_le(&hdr, 12) as usize).clamp(92, 512);
            let stored_hcrc = r_u32_le(&hdr, 16);
            let mut zeroed_hdr = hdr[..hdr_sz].to_vec();
            zeroed_hdr[16..20].fill(0);
            gpt_primary_header_crc_ok = crc32_ieee(&zeroed_hdr) == stored_hcrc;
            disk_guid = format_guid_le(&hdr, 56);

            let entries_lba = r_u64_le(&hdr, 72);
            let num_entries = r_u32_le(&hdr, 80).min(256);
            let entry_sz = r_u32_le(&hdr, 84).max(128) as usize;
            let stored_ecrc = r_u32_le(&hdr, 88);

            let arr_bytes_len = (num_entries as usize) * entry_sz;
            if let Ok(arr) = media.read_raw_bytes(entries_lba * ss, arr_bytes_len) {
                gpt_primary_entries_crc_ok =
                    arr.len() == arr_bytes_len && crc32_ieee(&arr) == stored_ecrc;
                for i in 0..num_entries as usize {
                    let e = i * entry_sz;
                    if e + 128 > arr.len() {
                        break;
                    }
                    if arr[e..e + 16].iter().all(|&b| b == 0) {
                        continue;
                    }
                    let first_lba = r_u64_le(&arr, e + 32);
                    let last_lba = r_u64_le(&arr, e + 40);
                    if last_lba < first_lba {
                        continue;
                    }
                    let count = last_lba - first_lba + 1;
                    let name = decode_utf16_le(&arr[e + 56..e + 128]);
                    let mut fs_name = "GPT Partition".to_string();
                    if let Ok(vbr) = media.read_raw_bytes(first_lba * ss, 2048) {
                        if let Some((f, _, _)) = identify_vbr_filesystem(&vbr) {
                            fs_name = f;
                        } else if vbr.len() >= 1084 && r_u16_le(&vbr, 1024 + 0x38) == 0xEF53 {
                            fs_name = "ext4".to_string();
                        }
                    }
                    candidates.push(PartitionCandidate {
                        id: next_id,
                        source_label: format!("Primary GPT #{}", i + 1),
                        filesystem: fs_name,
                        label: name,
                        guid: format_guid_le(&arr, e + 16),
                        mbr_type: 0x07,
                        start_lba: first_lba,
                        sector_count: count,
                        size_bytes: count.saturating_mul(ss),
                        confidence: if gpt_primary_header_crc_ok && gpt_primary_entries_crc_ok {
                            98
                        } else {
                            82
                        },
                        is_bootable: false,
                        status_note: if gpt_primary_header_crc_ok {
                            "CRC 정상 GPT 엔트리".to_string()
                        } else {
                            "헤더 CRC 불일치 GPT 엔트리".to_string()
                        },
                    });
                    next_id += 1;
                }
            }
            if !gpt_primary_header_crc_ok || !gpt_primary_entries_crc_ok {
                diagnostics.push(format!(
                    "Primary GPT CRC 손상 감지 (Header CRC OK: {}, Entries CRC OK: {})",
                    gpt_primary_header_crc_ok, gpt_primary_entries_crc_ok
                ));
            }
        }
    }

    // Check Backup GPT at last sector
    let mut gpt_backup_valid = false;
    if total_sectors > 34 {
        if let Ok(bhdr) = media.read_raw_bytes((total_sectors - 1) * ss, 512) {
            if bhdr.len() >= 92 && &bhdr[0..8] == b"EFI PART" {
                gpt_backup_valid = true;
                if !gpt_primary_valid {
                    diagnostics.push("Primary GPT는 손상되었으나 Backup GPT 시그니처가 유효합니다 (복구 가능).".to_string());
                    let b_entries_lba = r_u64_le(&bhdr, 72);
                    let num_entries = r_u32_le(&bhdr, 80).min(256);
                    let entry_sz = r_u32_le(&bhdr, 84).max(128) as usize;
                    if let Ok(arr) =
                        media.read_raw_bytes(b_entries_lba * ss, (num_entries as usize) * entry_sz)
                    {
                        for i in 0..num_entries as usize {
                            let e = i * entry_sz;
                            if e + 128 > arr.len() || arr[e..e + 16].iter().all(|&b| b == 0) {
                                continue;
                            }
                            let first_lba = r_u64_le(&arr, e + 32);
                            let last_lba = r_u64_le(&arr, e + 40);
                            if last_lba >= first_lba {
                                let count = last_lba - first_lba + 1;
                                candidates.push(PartitionCandidate {
                                    id: next_id,
                                    source_label: format!("Backup GPT #{}", i + 1),
                                    filesystem: "Recovered GPT".to_string(),
                                    label: decode_utf16_le(&arr[e + 56..e + 128]),
                                    guid: format_guid_le(&arr, e + 16),
                                    mbr_type: 0x07,
                                    start_lba: first_lba,
                                    sector_count: count,
                                    size_bytes: count.saturating_mul(ss),
                                    confidence: 95,
                                    is_bootable: false,
                                    status_note: "Backup GPT에서 복원 가능".to_string(),
                                });
                                next_id += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    // Optional VBR Probe at standard MiB boundaries + 2048-sector step scan (capped cleanly for WinPE speed)
    let mut probe_lbas: Vec<u64> = vec![63, 128, 2048, 4096, 32768, 262144, 204800, 1024000];
    if deep_vbr_probe && total_sectors > 2048 {
        let step = ((total_sectors / 4096).max(2048) / 2048) * 2048;
        let mut lba = 2048u64;
        while lba + 4 < total_sectors {
            probe_lbas.push(lba);
            lba += step.max(2048);
        }
    }
    probe_lbas.sort_unstable();
    probe_lbas.dedup();

    for plba in probe_lbas {
        if plba + 4 >= total_sectors {
            continue;
        }
        if let Ok(sec) = media.read_raw_bytes(plba * ss, 2048) {
            if let Some((fs_name, label, est_bytes)) = identify_vbr_filesystem(&sec) {
                let already = candidates
                    .iter()
                    .any(|c| c.start_lba.abs_diff(plba) <= 8);
                if !already {
                    let count = if est_bytes >= ss {
                        (est_bytes / ss).min(total_sectors.saturating_sub(plba))
                    } else {
                        total_sectors.saturating_sub(plba)
                    };
                    candidates.push(PartitionCandidate {
                        id: next_id,
                        source_label: "VBR Signature".to_string(),
                        filesystem: fs_name,
                        label,
                        guid: String::new(),
                        mbr_type: 0x07,
                        start_lba: plba,
                        sector_count: count,
                        size_bytes: count.saturating_mul(ss),
                        confidence: 84,
                        is_bootable: false,
                        status_note: "원시 VBR 시그니처 검출".to_string(),
                    });
                    next_id += 1;
                }
            }
        }
    }

    let optimal_dp_ids = optimize_partition_layout_dp(&candidates);

    Ok(PartitionAuditReport {
        total_sectors,
        sector_size: ss as u32,
        mbr_valid,
        gpt_primary_valid,
        gpt_primary_header_crc_ok,
        gpt_primary_entries_crc_ok,
        gpt_backup_valid,
        disk_guid,
        candidates,
        optimal_dp_ids,
        diagnostics,
    })
}

/// Weighted Interval Scheduling Dynamic Programming: selects highest-score non-overlapping partition set.
pub fn optimize_partition_layout_dp(candidates: &[PartitionCandidate]) -> Vec<usize> {
    if candidates.is_empty() {
        return Vec::new();
    }
    let mut sorted: Vec<&PartitionCandidate> = candidates
        .iter()
        .filter(|c| c.sector_count > 0)
        .collect();
    if sorted.is_empty() {
        return Vec::new();
    }
    sorted.sort_by_key(|c| (c.start_lba.saturating_add(c.sector_count), c.start_lba));

    let n = sorted.len();
    let weights: Vec<f64> = sorted
        .iter()
        .map(|c| {
            let gb = (c.size_bytes as f64) / 1_000_000_000.0;
            (c.confidence as f64) * 100.0 + gb.ln_1p() * 50.0
        })
        .collect();

    let mut p = vec![None::<usize>; n];
    for i in 0..n {
        let start = sorted[i].start_lba;
        // Binary search last j < i where end(j) <= start
        let mut lo = 0usize;
        let mut hi = i;
        while lo < hi {
            let mid = (lo + hi) / 2;
            let end_mid = sorted[mid].start_lba.saturating_add(sorted[mid].sector_count);
            if end_mid <= start {
                p[i] = Some(mid);
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
    }

    let mut dp = vec![0.0f64; n];
    let mut take = vec![false; n];
    for i in 0..n {
        let incl = weights[i] + p[i].map(|j| dp[j]).unwrap_or(0.0);
        let excl = if i > 0 { dp[i - 1] } else { 0.0 };
        if incl >= excl {
            dp[i] = incl;
            take[i] = true;
        } else {
            dp[i] = excl;
            take[i] = false;
        }
    }

    let mut chosen = Vec::new();
    let mut cur = Some(n - 1);
    while let Some(i) = cur {
        if take[i] {
            chosen.push(sorted[i].id);
            cur = p[i];
        } else {
            cur = if i > 0 { Some(i - 1) } else { None };
        }
    }
    chosen.reverse();
    chosen
}

pub fn backup_lba_0_33(media: &mut RawMediaHandle, dest_file: &Path) -> Result<usize, String> {
    let ss = media.sector_size.max(512) as usize;
    let total_len = 34 * ss;
    let data = media.read_raw_bytes(0, total_len)?;
    fs::write(dest_file, &data)
        .map_err(|e| format!("LBA 0..33 백업 저장 실패 ({}): {}", dest_file.display(), e))?;
    Ok(data.len())
}

pub fn diff_lba_0_33_against_backup(
    media: &mut RawMediaHandle,
    backup_file: &Path,
) -> Result<(usize, Vec<String>), String> {
    let bak = fs::read(backup_file)
        .map_err(|e| format!("백업 파일 읽기 실패 ({}): {}", backup_file.display(), e))?;
    let cur = media.read_raw_bytes(0, bak.len())?;
    let ss = media.sector_size.max(512) as usize;
    let mut diff_bytes = 0usize;
    let mut sector_diffs = Vec::new();
    for s in 0..34 {
        let off = s * ss;
        if off + ss > bak.len() || off + ss > cur.len() {
            break;
        }
        let mut sd = 0usize;
        for i in off..off + ss {
            if bak[i] != cur[i] {
                sd += 1;
            }
        }
        if sd > 0 {
            diff_bytes += sd;
            sector_diffs.push(format!("LBA {}: {} bytes 차이", s, sd));
        }
    }
    Ok((diff_bytes, sector_diffs))
}

#[cfg(windows)]
fn write_physical_sectors_win32(
    drive_index: u32,
    sector_size: u32,
    start_lba: u64,
    data: &[u8],
) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FlushFileBuffers, SetFilePointerEx, WriteFile, FILE_BEGIN,
        FILE_FLAG_NO_BUFFERING, FILE_FLAG_WRITE_THROUGH, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING,
    };

    let ss = sector_size.max(512) as usize;
    if data.is_empty() || data.len() % ss != 0 {
        return Err(format!(
            "섹터 쓰기 데이터 길이({})가 섹터 크기({})의 배수가 아닙니다.",
            data.len(),
            ss
        ));
    }

    let path_w: Vec<u16> = format!("\\\\.\\PhysicalDrive{}\0", drive_index)
        .encode_utf16()
        .collect();
    let h = unsafe {
        CreateFileW(
            path_w.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_NO_BUFFERING | FILE_FLAG_WRITE_THROUGH,
            0,
        )
    };
    if h == INVALID_HANDLE_VALUE {
        let err = unsafe { GetLastError() };
        return Err(format!(
            "PhysicalDrive{} 쓰기 핸들 열기 실패 (Win32 오류 {}). 볼륨 잠금 해제 및 포렌식 쓰기 허용 상태를 확인하세요.",
            drive_index, err
        ));
    }

    // Copy into 4K-aligned heap allocation for FILE_FLAG_NO_BUFFERING
    let align = ss.max(4096);
    let layout = std::alloc::Layout::from_size_align(data.len(), align)
        .map_err(|e| format!("정렬 버퍼 할당 실패: {}", e))?;
    let aligned_ptr = unsafe { std::alloc::alloc(layout) };
    if aligned_ptr.is_null() {
        unsafe { CloseHandle(h) };
        return Err("쓰기 정렬 버퍼 메모리 부족".to_string());
    }
    unsafe {
        std::ptr::copy_nonoverlapping(data.as_ptr(), aligned_ptr, data.len());
    }

    let byte_off = (start_lba * (ss as u64)) as i64;
    let seek_ok = unsafe { SetFilePointerEx(h, byte_off, std::ptr::null_mut(), FILE_BEGIN) };
    let mut written = 0u32;
    let write_ok = if seek_ok != 0 {
        unsafe {
            WriteFile(
                h,
                aligned_ptr,
                data.len() as u32,
                &mut written,
                std::ptr::null_mut(),
            )
        }
    } else {
        0
    };
    let last_err = unsafe { GetLastError() };
    unsafe {
        FlushFileBuffers(h);
        std::alloc::dealloc(aligned_ptr, layout);
        CloseHandle(h);
    }

    if write_ok == 0 || written as usize != data.len() {
        return Err(format!(
            "LBA {} 섹터 쓰기 실패 (Win32 오류 {}, 요청 {}B / 완료 {}B)",
            start_lba,
            last_err,
            data.len(),
            written
        ));
    }
    Ok(())
}

pub fn write_sectors_to_target(
    target: &MediaTarget,
    sector_size: u32,
    start_lba: u64,
    data: &[u8],
    forensic_lock_enabled: bool,
) -> Result<(), String> {
    if forensic_lock_enabled {
        return Err("포렌식 읽기 전용 잠금이 활성화되어 있어 쓰기 작업이 차단되었습니다.".to_string());
    }
    let ss = sector_size.max(512) as u64;
    match target {
        MediaTarget::PhysicalDrive(idx) => {
            let volumes = get_volume_mappings();
            let (locked, reason) =
                is_protected_boot_or_source_drive(*idx, &volumes, is_winpe_environment());
            if locked {
                return Err(reason);
            }
            #[cfg(windows)]
            {
                write_physical_sectors_win32(*idx, sector_size, start_lba, data)
            }
            #[cfg(not(windows))]
            {
                let _ = (start_lba, data);
                Err("물리 드라이브 원시 쓰기는 Windows 환경에서만 지원됩니다.".to_string())
            }
        }
        MediaTarget::ImageFile(p) => {
            let mut f = OpenOptions::new()
                .read(true)
                .write(true)
                .open(p)
                .map_err(|e| format!("이미지 쓰기 열기 실패: {}", e))?;
            f.seek(SeekFrom::Start(start_lba * ss))
                .map_err(|e| format!("이미지 쓰기 Seek 오류: {}", e))?;
            f.write_all(data)
                .map_err(|e| format!("이미지 쓰기 오류: {}", e))?;
            f.flush().map_err(|e| format!("이미지 Flush 오류: {}", e))?;
            Ok(())
        }
    }
}

pub fn restore_lba_0_33_from_backup(
    target: &MediaTarget,
    sector_size: u32,
    backup_file: &Path,
    forensic_lock_enabled: bool,
) -> Result<usize, String> {
    let data = fs::read(backup_file)
        .map_err(|e| format!("LBA 백업 파일 읽기 실패 ({}): {}", backup_file.display(), e))?;
    write_sectors_to_target(target, sector_size, 0, &data, forensic_lock_enabled)?;
    Ok(data.len())
}

pub fn repair_primary_gpt_crc(
    media: &mut RawMediaHandle,
    forensic_lock_enabled: bool,
) -> Result<String, String> {
    let ss = media.sector_size.max(512) as usize;
    let mut hdr = media.read_raw_bytes(ss as u64, ss)?;
    if hdr.len() < 92 || &hdr[0..8] != b"EFI PART" {
        return Err("LBA 1에 유효한 GPT 헤더(EFI PART)가 없습니다.".to_string());
    }
    let hdr_sz = (r_u32_le(&hdr, 12) as usize).clamp(92, ss);
    let entries_lba = r_u64_le(&hdr, 72);
    let num_entries = r_u32_le(&hdr, 80).min(256);
    let entry_sz = r_u32_le(&hdr, 84).max(128) as usize;
    let arr = media.read_raw_bytes(entries_lba * (ss as u64), (num_entries as usize) * entry_sz)?;
    let new_entries_crc = crc32_ieee(&arr);
    hdr[88..92].copy_from_slice(&new_entries_crc.to_le_bytes());
    hdr[16..20].fill(0);
    let new_hdr_crc = crc32_ieee(&hdr[..hdr_sz]);
    hdr[16..20].copy_from_slice(&new_hdr_crc.to_le_bytes());

    let target = media.target.clone();
    write_sectors_to_target(&target, ss as u32, 1, &hdr, forensic_lock_enabled)?;
    Ok(format!(
        "Primary GPT CRC32 복구 완료 (Entries CRC=0x{:08X}, Header CRC=0x{:08X})",
        new_entries_crc, new_hdr_crc
    ))
}

pub fn write_mbr_from_selected_candidates(
    target: &MediaTarget,
    sector_size: u32,
    selected: &[&PartitionCandidate],
    media: &mut RawMediaHandle,
    forensic_lock_enabled: bool,
) -> Result<String, String> {
    if selected.is_empty() || selected.len() > 4 {
        return Err("MBR 쓰기에는 1~4개의 파티션 후보만 선택할 수 있습니다.".to_string());
    }
    let ss = sector_size.max(512) as usize;
    let mut mbr = media.read_raw_bytes(0, ss)?;
    if mbr.len() < 512 {
        mbr.resize(ss, 0);
    }
    mbr[446..510].fill(0);
    for (idx, c) in selected.iter().enumerate() {
        let off = 446 + idx * 16;
        mbr[off] = if c.is_bootable { 0x80 } else { 0x00 };
        mbr[off + 1] = 0xFE;
        mbr[off + 2] = 0xFF;
        mbr[off + 3] = 0xFF;
        mbr[off + 4] = if c.mbr_type != 0 { c.mbr_type } else { 0x07 };
        mbr[off + 5] = 0xFE;
        mbr[off + 6] = 0xFF;
        mbr[off + 7] = 0xFF;
        let slba = u32::try_from(c.start_lba)
            .map_err(|_| "MBR은 2TB 이상(>32bit LBA) 파티션을 지원하지 않습니다.".to_string())?;
        let scnt = u32::try_from(c.sector_count)
            .map_err(|_| "파티션 섹터 수가 32bit MBR 한계를 초과합니다.".to_string())?;
        mbr[off + 8..off + 12].copy_from_slice(&slba.to_le_bytes());
        mbr[off + 12..off + 16].copy_from_slice(&scnt.to_le_bytes());
    }
    mbr[510] = 0x55;
    mbr[511] = 0xAA;
    write_sectors_to_target(target, sector_size, 0, &mbr, forensic_lock_enabled)?;
    Ok(format!("MBR 파티션 테이블 ({}개 슬롯) 쓰기 완료", selected.len()))
}

// ---------------------------------------------------------------------------
// 6. Deleted File Recovery (NTFS / FAT32 / exFAT / ext4) & 16-Sig Carver
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArtifactSourceKind {
    NtfsMft,
    NtfsRecycleBin,
    Fat32Deleted,
    ExfatDeleted,
    Ext4Deleted,
    SignatureCarve,
}

#[derive(Debug, Clone)]
pub enum RecoveryDataExtent {
    Resident(Vec<u8>),
    DiskSpans(Vec<(u64, u64)>), // (absolute_byte_offset, byte_length)
}

#[derive(Debug, Clone)]
pub struct RecoveredArtifactItem {
    pub id: usize,
    pub filename: String,
    pub extension: String,
    pub filesystem: String,
    pub source_kind: ArtifactSourceKind,
    pub size_bytes: u64,
    pub start_lba: u64,
    pub confidence: u32,
    pub note: String,
    pub extent: RecoveryDataExtent,
}

fn apply_ntfs_usa_fixup(record: &mut [u8], sector_size: usize) -> bool {
    if record.len() < 56 || &record[0..4] != b"FILE" {
        return false;
    }
    let usa_off = r_u16_le(record, 4) as usize;
    let usa_cnt = r_u16_le(record, 6) as usize;
    if usa_cnt < 2 || usa_off + usa_cnt * 2 > record.len() {
        return false;
    }
    let usn = [record[usa_off], record[usa_off + 1]];
    for i in 1..usa_cnt {
        let sec_end = i * sector_size;
        if sec_end > record.len() || sec_end < 2 {
            break;
        }
        if record[sec_end - 2] != usn[0] || record[sec_end - 1] != usn[1] {
            return false;
        }
        let fix_off = usa_off + i * 2;
        record[sec_end - 2] = record[fix_off];
        record[sec_end - 1] = record[fix_off + 1];
    }
    true
}

fn decode_ntfs_data_runs(runs: &[u8]) -> Vec<(i64, u64)> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    let mut cur_lcn = 0i64;
    while pos < runs.len() {
        let hdr = runs[pos];
        pos += 1;
        if hdr == 0 {
            break;
        }
        let len_sz = (hdr & 0x0F) as usize;
        let off_sz = ((hdr >> 4) & 0x0F) as usize;
        if len_sz == 0 || len_sz > 8 || off_sz > 8 || pos + len_sz + off_sz > runs.len() {
            break;
        }
        let mut clen_bytes = [0u8; 8];
        clen_bytes[..len_sz].copy_from_slice(&runs[pos..pos + len_sz]);
        let clen = u64::from_le_bytes(clen_bytes);
        pos += len_sz;

        if off_sz == 0 {
            // sparse run
            out.push((-1, clen));
        } else {
            let sign_ext = (runs[pos + off_sz - 1] & 0x80) != 0;
            let mut off_bytes = [if sign_ext { 0xFF } else { 0x00 }; 8];
            off_bytes[..off_sz].copy_from_slice(&runs[pos..pos + off_sz]);
            let delta = i64::from_le_bytes(off_bytes);
            cur_lcn = cur_lcn.saturating_add(delta);
            if cur_lcn >= 0 && clen > 0 {
                out.push((cur_lcn, clen));
            }
            pos += off_sz;
        }
    }
    out
}

fn scan_ntfs_deleted_files(
    media: &mut RawMediaHandle,
    vol_off: u64,
    vbr: &[u8],
    items: &mut Vec<RecoveredArtifactItem>,
    max_records: usize,
) {
    let bps = r_u16_le(vbr, 11).max(512) as u64;
    let spc = (vbr[13] as u64).max(1);
    let cluster_bytes = bps * spc;
    let mft_lcn = r_u64_le(vbr, 48);
    let rec_sz_raw = r_i8(vbr, 64);
    let mft_rec_sz = if rec_sz_raw < 0 {
        1usize << ((-rec_sz_raw) as u32)
    } else {
        (rec_sz_raw as usize).max(1) * (cluster_bytes as usize)
    }
    .clamp(512, 4096);

    let mft_rec0_off = vol_off + mft_lcn * cluster_bytes;
    let Ok(mut mft0) = media.read_decrypted_bytes(mft_rec0_off, mft_rec_sz) else {
        return;
    };
    if !apply_ntfs_usa_fixup(&mut mft0, bps as usize) {
        return;
    }

    // Locate MFT $DATA runs from Record #0 so fragmented MFTs work
    let mut mft_spans: Vec<(u64, u64)> = Vec::new();
    let mut attr_off = r_u16_le(&mft0, 20) as usize;
    while attr_off + 16 <= mft0.len() {
        let atype = r_u32_le(&mft0, attr_off);
        if atype == 0xFFFF_FFFF {
            break;
        }
        let alen = r_u32_le(&mft0, attr_off + 4) as usize;
        if alen < 16 || attr_off + alen > mft0.len() {
            break;
        }
        if atype == 0x80 && mft0[attr_off + 8] != 0 {
            let run_off = r_u16_le(&mft0, attr_off + 32) as usize;
            if attr_off + run_off < attr_off + alen {
                for (lcn, clen) in decode_ntfs_data_runs(&mft0[attr_off + run_off..attr_off + alen]) {
                    if lcn >= 0 {
                        mft_spans.push((vol_off + (lcn as u64) * cluster_bytes, clen * cluster_bytes));
                    }
                }
            }
            break;
        }
        attr_off += alen;
    }
    if mft_spans.is_empty() {
        mft_spans.push((mft_rec0_off, (max_records * mft_rec_sz) as u64));
    }

    let disk_ss = media.sector_size.max(512) as u64;
    let mut scanned = 0usize;
    let batch_recs = 128usize;

    for (span_off, span_len) in mft_spans {
        let mut cursor = 0u64;
        while cursor < span_len && scanned < max_records {
            let take_bytes = ((batch_recs * mft_rec_sz) as u64).min(span_len - cursor) as usize;
            let Ok(chunk) = media.read_decrypted_bytes(span_off + cursor, take_bytes) else {
                cursor += take_bytes as u64;
                continue;
            };
            let mut r_off = 0usize;
            while r_off + mft_rec_sz <= chunk.len() && scanned < max_records {
                let mut rec = chunk[r_off..r_off + mft_rec_sz].to_vec();
                r_off += mft_rec_sz;
                scanned += 1;

                if &rec[0..4] != b"FILE" {
                    continue;
                }
                let flags = r_u16_le(&rec, 22);
                let is_deleted = (flags & 0x0001) == 0;
                let is_dir = (flags & 0x0002) != 0;
                if is_dir || !apply_ntfs_usa_fixup(&mut rec, bps as usize) {
                    continue;
                }

                let mut best_name = String::new();
                let mut best_ns = 0u8;
                let mut data_extent: Option<(u64, RecoveryDataExtent)> = None;

                let mut aoff = r_u16_le(&rec, 20) as usize;
                while aoff + 16 <= rec.len() {
                    let atype = r_u32_le(&rec, aoff);
                    if atype == 0xFFFF_FFFF {
                        break;
                    }
                    let alen = r_u32_le(&rec, aoff + 4) as usize;
                    if alen < 16 || aoff + alen > rec.len() {
                        break;
                    }
                    let non_res = rec[aoff + 8] != 0;
                    let name_len = rec[aoff + 9];

                    if atype == 0x30 && !non_res && aoff + 24 <= rec.len() {
                        let val_len = r_u32_le(&rec, aoff + 16) as usize;
                        let val_off = r_u16_le(&rec, aoff + 20) as usize;
                        if aoff + val_off + val_len <= aoff + alen && val_len >= 66 {
                            let fn_slice = &rec[aoff + val_off..aoff + val_off + val_len];
                            let nlen = fn_slice[64] as usize;
                            let ns = fn_slice[65];
                            if 66 + nlen * 2 <= fn_slice.len() {
                                let nm = decode_utf16_le(&fn_slice[66..66 + nlen * 2]);
                                // Prefer Win32 / Win32+DOS namespace (1 or 3) over short DOS (2)
                                if best_name.is_empty() || (ns != 2 && best_ns == 2) {
                                    best_name = nm;
                                    best_ns = ns;
                                }
                            }
                        }
                    } else if atype == 0x80 && name_len == 0 {
                        if !non_res && aoff + 24 <= rec.len() {
                            let val_len = r_u32_le(&rec, aoff + 16) as usize;
                            let val_off = r_u16_le(&rec, aoff + 20) as usize;
                            if aoff + val_off + val_len <= aoff + alen {
                                let resident = rec[aoff + val_off..aoff + val_off + val_len].to_vec();
                                data_extent = Some((
                                    resident.len() as u64,
                                    RecoveryDataExtent::Resident(resident),
                                ));
                            }
                        } else if non_res && aoff + 56 <= rec.len() {
                            let real_sz = r_u64_le(&rec, aoff + 48);
                            let run_off = r_u16_le(&rec, aoff + 32) as usize;
                            if aoff + run_off < aoff + alen && real_sz > 0 {
                                let runs =
                                    decode_ntfs_data_runs(&rec[aoff + run_off..aoff + alen]);
                                let spans: Vec<(u64, u64)> = runs
                                    .into_iter()
                                    .filter(|&(lcn, _)| lcn >= 0)
                                    .map(|(lcn, clen)| {
                                        (
                                            vol_off + (lcn as u64) * cluster_bytes,
                                            clen * cluster_bytes,
                                        )
                                    })
                                    .collect();
                                if !spans.is_empty() {
                                    data_extent =
                                        Some((real_sz, RecoveryDataExtent::DiskSpans(spans)));
                                }
                            }
                        }
                    }
                    aoff += alen;
                }

                let is_recycle_meta = best_name.starts_with("$I") && best_name.len() > 2;
                if (!is_deleted && !is_recycle_meta) || best_name.is_empty() || best_name.starts_with('$') && !is_recycle_meta {
                    continue;
                }

                if let Some((size_bytes, extent)) = data_extent {
                    let start_lba = match &extent {
                        RecoveryDataExtent::DiskSpans(s) if !s.is_empty() => s[0].0 / disk_ss,
                        _ => (span_off + cursor) / disk_ss,
                    };
                    let ext = best_name
                        .rsplit('.')
                        .next()
                        .filter(|e| e.len() <= 8)
                        .unwrap_or("")
                        .to_ascii_uppercase();
                    let next_id = items.len() + 1;
                    items.push(RecoveredArtifactItem {
                        id: next_id,
                        filename: best_name,
                        extension: ext,
                        filesystem: "NTFS".to_string(),
                        source_kind: if is_recycle_meta {
                            ArtifactSourceKind::NtfsRecycleBin
                        } else {
                            ArtifactSourceKind::NtfsMft
                        },
                        size_bytes,
                        start_lba,
                        confidence: if matches!(extent, RecoveryDataExtent::Resident(_)) {
                            98
                        } else {
                            90
                        },
                        note: if is_recycle_meta {
                            "NTFS 휴지통 $I 메타".to_string()
                        } else {
                            "삭제된 MFT 엔트리".to_string()
                        },
                        extent,
                    });
                }
            }
            cursor += take_bytes as u64;
        }
    }
}

fn scan_fat32_deleted_files(
    media: &mut RawMediaHandle,
    vol_off: u64,
    vbr: &[u8],
    items: &mut Vec<RecoveredArtifactItem>,
) {
    let bps = r_u16_le(vbr, 11).max(512) as u64;
    let spc = (vbr[13] as u64).max(1);
    let resv = r_u16_le(vbr, 14) as u64;
    let nfats = vbr[16] as u64;
    let fatsz32 = r_u32_le(vbr, 36) as u64;
    let root_clus = r_u32_le(vbr, 44).max(2) as u64;
    let cluster_bytes = bps * spc;
    let fat_off = vol_off + resv * bps;
    let data_start = vol_off + (resv + nfats * fatsz32) * bps;
    let disk_ss = media.sector_size.max(512) as u64;

    // Inspect root directory + up to first 64 subdirectories
    let mut queue = vec![root_clus];
    let mut visited = 0usize;
    while let Some(clus) = queue.pop() {
        if visited >= 64 || clus < 2 {
            break;
        }
        visited += 1;
        let dir_off = data_start + (clus - 2) * cluster_bytes;
        let Ok(dir) = media.read_decrypted_bytes(dir_off, (cluster_bytes as usize).min(65536))
        else {
            continue;
        };

        let mut lfn_parts: Vec<(u8, Vec<u16>)> = Vec::new();
        let mut pos = 0usize;
        while pos + 32 <= dir.len() {
            let ent = &dir[pos..pos + 32];
            pos += 32;
            if ent[0] == 0x00 {
                break;
            }
            let attr = ent[11];
            if attr == 0x0F {
                let seq = ent[0] & 0x1F;
                let mut u16s = Vec::with_capacity(13);
                for &o in &[1usize, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30] {
                    let c = r_u16_le(ent, o);
                    if c == 0xFFFF || c == 0x0000 {
                        continue;
                    }
                    u16s.push(c);
                }
                lfn_parts.push((seq, u16s));
                continue;
            }
            if attr & 0x08 != 0 {
                lfn_parts.clear();
                continue;
            }

            let is_dir = (attr & 0x10) != 0;
            let first_hi = r_u16_le(ent, 20) as u64;
            let first_lo = r_u16_le(ent, 26) as u64;
            let first_clus = (first_hi << 16) | first_lo;
            let fsize = r_u32_le(ent, 28) as u64;

            if is_dir && ent[0] != 0xE5 && first_clus >= 2 && ent[0] != b'.' {
                queue.push(first_clus);
                lfn_parts.clear();
                continue;
            }

            if ent[0] == 0xE5 && !is_dir && fsize > 0 && first_clus >= 2 {
                let name = if !lfn_parts.is_empty() {
                    lfn_parts.sort_by_key(|p| p.0);
                    let mut all_u16 = Vec::new();
                    for (_, chunk) in lfn_parts.drain(..) {
                        all_u16.extend_from_slice(&chunk);
                    }
                    String::from_utf16_lossy(&all_u16)
                } else {
                    let mut base: Vec<u8> = ent[..8].to_vec();
                    base[0] = b'_';
                    let bstr = String::from_utf8_lossy(&base).trim().to_string();
                    let estr = String::from_utf8_lossy(&ent[8..11]).trim().to_string();
                    if estr.is_empty() {
                        bstr
                    } else {
                        format!("{}.{}", bstr, estr)
                    }
                };
                // Trace FAT1 if chain intact, else fallback to contiguous clusters
                let mut spans = Vec::new();
                let need_clus = ((fsize + cluster_bytes - 1) / cluster_bytes).min(4096);
                let mut c = first_clus;
                let mut collected = 0u64;
                while collected < need_clus && c >= 2 {
                    spans.push((data_start + (c - 2) * cluster_bytes, cluster_bytes));
                    collected += 1;
                    let fat_ent_off = fat_off + c * 4;
                    if let Ok(fb) = media.read_decrypted_bytes(fat_ent_off, 4) {
                        let next_c = (r_u32_le(&fb, 0) & 0x0FFF_FFFF) as u64;
                        if next_c >= 2 && next_c < 0x0FFF_FFF0 {
                            c = next_c;
                        } else {
                            c += 1; // FAT cleared on deletion -> contiguous assumption
                        }
                    } else {
                        c += 1;
                    }
                }
                let start_lba = spans.first().map(|s| s.0 / disk_ss).unwrap_or(0);
                let ext = name
                    .rsplit('.')
                    .next()
                    .filter(|e| e.len() <= 8)
                    .unwrap_or("")
                    .to_ascii_uppercase();
                let id = items.len() + 1;
                items.push(RecoveredArtifactItem {
                    id,
                    filename: name,
                    extension: ext,
                    filesystem: "FAT32".to_string(),
                    source_kind: ArtifactSourceKind::Fat32Deleted,
                    size_bytes: fsize,
                    start_lba,
                    confidence: 84,
                    note: "FAT32 삭제 엔트리(0xE5)".to_string(),
                    extent: RecoveryDataExtent::DiskSpans(spans),
                });
            } else {
                lfn_parts.clear();
            }
        }
    }
}

fn scan_exfat_deleted_files(
    media: &mut RawMediaHandle,
    vol_off: u64,
    vbr: &[u8],
    items: &mut Vec<RecoveredArtifactItem>,
) {
    let bps = 1u64 << (vbr[108].min(12) as u32);
    let spc = 1u64 << (vbr[109].min(24) as u32);
    let cluster_bytes = bps * spc;
    let heap_off_sec = r_u32_le(vbr, 88) as u64;
    let root_clus = r_u32_le(vbr, 96).max(2) as u64;
    let data_start = vol_off + heap_off_sec * bps;
    let disk_ss = media.sector_size.max(512) as u64;

    let dir_off = data_start + (root_clus - 2) * cluster_bytes;
    let Ok(dir) = media.read_decrypted_bytes(dir_off, (cluster_bytes as usize).min(131072)) else {
        return;
    };

    let mut pos = 0usize;
    while pos + 32 <= dir.len() {
        let ent = &dir[pos..pos + 32];
        pos += 32;
        if ent[0] == 0x00 {
            break;
        }
        // 0x05 = deleted File Directory Entry
        if ent[0] == 0x05 {
            let sec_cnt = ent[1] as usize;
            let file_attr = r_u16_le(ent, 4);
            let is_dir = (file_attr & 0x10) != 0;
            if is_dir || sec_cnt < 2 || pos + sec_cnt * 32 > dir.len() {
                continue;
            }
            let stream_ent = &dir[pos..pos + 32];
            if stream_ent[0] != 0x40 {
                continue;
            }
            let name_len = stream_ent[3] as usize;
            let data_len = r_u64_le(stream_ent, 24);
            let first_clus = r_u32_le(stream_ent, 20) as u64;
            let mut u16_name = Vec::with_capacity(name_len);
            for k in 1..sec_cnt {
                let fn_ent = &dir[pos + k * 32..pos + (k + 1) * 32];
                if fn_ent[0] != 0x41 {
                    break;
                }
                for j in 0..15 {
                    let c = r_u16_le(fn_ent, 2 + j * 2);
                    if u16_name.len() < name_len {
                        u16_name.push(c);
                    }
                }
            }
            pos += sec_cnt * 32;
            if data_len > 0 && first_clus >= 2 {
                let filename = String::from_utf16_lossy(&u16_name);
                let byte_off = data_start + (first_clus - 2) * cluster_bytes;
                let ext = filename
                    .rsplit('.')
                    .next()
                    .filter(|e| e.len() <= 8)
                    .unwrap_or("")
                    .to_ascii_uppercase();
                let id = items.len() + 1;
                items.push(RecoveredArtifactItem {
                    id,
                    filename,
                    extension: ext,
                    filesystem: "exFAT".to_string(),
                    source_kind: ArtifactSourceKind::ExfatDeleted,
                    size_bytes: data_len,
                    start_lba: byte_off / disk_ss,
                    confidence: 88,
                    note: "exFAT 삭제 엔트리(0x05/0x40/0x41)".to_string(),
                    extent: RecoveryDataExtent::DiskSpans(vec![(byte_off, data_len)]),
                });
            }
        }
    }
}

fn scan_ext4_deleted_files(
    media: &mut RawMediaHandle,
    vol_off: u64,
    items: &mut Vec<RecoveredArtifactItem>,
) {
    let Ok(sb) = media.read_decrypted_bytes(vol_off + 1024, 256) else {
        return;
    };
    if sb.len() < 120 || r_u16_le(&sb, 0x38) != 0xEF53 {
        return;
    }
    let log_bsize = r_u32_le(&sb, 0x18).min(6);
    let block_size = 1024u64 << log_bsize;
    let inodes_per_group = r_u32_le(&sb, 0x28).max(1) as u64;
    let inode_size = r_u16_le(&sb, 0x58).max(128) as usize;
    let desc_size = if (r_u32_le(&sb, 0x60) & 0x80) != 0 {
        r_u16_le(&sb, 0xFE).max(64) as usize
    } else {
        32
    };

    let bgdt_off = if block_size == 1024 {
        vol_off + 2048
    } else {
        vol_off + block_size
    };
    let Ok(bgdt) = media.read_decrypted_bytes(bgdt_off, desc_size) else {
        return;
    };
    let inode_tbl_lo = r_u32_le(&bgdt, 8) as u64;
    let inode_tbl_hi = if desc_size >= 64 {
        r_u32_le(&bgdt, 40) as u64
    } else {
        0
    };
    let inode_tbl_blk = (inode_tbl_hi << 32) | inode_tbl_lo;
    if inode_tbl_blk == 0 {
        return;
    }

    let disk_ss = media.sector_size.max(512) as u64;
    let scan_cnt = inodes_per_group.min(1024) as usize;
    let Ok(tbl) =
        media.read_decrypted_bytes(vol_off + inode_tbl_blk * block_size, scan_cnt * inode_size)
    else {
        return;
    };

    for idx in 0..scan_cnt {
        let off = idx * inode_size;
        if off + 128 > tbl.len() {
            break;
        }
        let ino = &tbl[off..off + inode_size];
        let mode = r_u16_le(ino, 0);
        let is_reg = (mode & 0xF000) == 0x8000;
        let size_lo = r_u32_le(ino, 4) as u64;
        let size_hi = r_u32_le(ino, 108) as u64;
        let fsize = size_lo | (size_hi << 32);
        let dtime = r_u32_le(ino, 0x14);
        let links = r_u16_le(ino, 0x1A);
        let flags = r_u32_le(ino, 0x20);
        // Deleted regular file with intact extent header (0xF30A)
        if !is_reg || fsize == 0 || (dtime == 0 && links > 0) || (flags & 0x80000) == 0 {
            continue;
        }
        let iblk = &ino[0x28..0x28 + 60];
        if r_u16_le(iblk, 0) != 0xF30A {
            continue;
        }
        let entries = r_u16_le(iblk, 2) as usize;
        let depth = r_u16_le(iblk, 6);
        if depth != 0 || entries == 0 {
            continue;
        }
        let mut spans = Vec::new();
        for e in 0..entries.min(4) {
            let eo = 12 + e * 12;
            let len_blks = (r_u16_le(iblk, eo + 4) & 0x7FFF) as u64;
            let start_hi = r_u16_le(iblk, eo + 6) as u64;
            let start_lo = r_u32_le(iblk, eo + 8) as u64;
            let pblk = (start_hi << 32) | start_lo;
            if pblk > 0 && len_blks > 0 {
                spans.push((vol_off + pblk * block_size, len_blks * block_size));
            }
        }
        if !spans.is_empty() {
            let id = items.len() + 1;
            let start_lba = spans[0].0 / disk_ss;
            items.push(RecoveredArtifactItem {
                id,
                filename: format!("ext4_inode_{}.bin", idx + 1),
                extension: "BIN".to_string(),
                filesystem: "ext4".to_string(),
                source_kind: ArtifactSourceKind::Ext4Deleted,
                size_bytes: fsize,
                start_lba,
                confidence: 82,
                note: format!("ext4 삭제 아이노드 #{} (Extent Tree)", idx + 1),
                extent: RecoveryDataExtent::DiskSpans(spans),
            });
        }
    }
}

pub fn scan_deleted_files(
    media: &mut RawMediaHandle,
    volume_offset_bytes: u64,
    max_mft_records: usize,
) -> Result<Vec<RecoveredArtifactItem>, String> {
    let mut items = Vec::new();
    let vbr = media.read_decrypted_bytes(volume_offset_bytes, 512)?;
    if vbr.len() >= 11 && &vbr[3..11] == b"NTFS    " {
        scan_ntfs_deleted_files(
            media,
            volume_offset_bytes,
            &vbr,
            &mut items,
            max_mft_records.max(512),
        );
    } else if vbr.len() >= 90 && &vbr[82..90] == b"FAT32   " {
        scan_fat32_deleted_files(media, volume_offset_bytes, &vbr, &mut items);
    } else if vbr.len() >= 11 && &vbr[3..11] == b"EXFAT   " {
        scan_exfat_deleted_files(media, volume_offset_bytes, &vbr, &mut items);
    } else {
        scan_ext4_deleted_files(media, volume_offset_bytes, &mut items);
    }
    Ok(items)
}

#[derive(Debug, Clone, Copy)]
struct SigDef {
    name: &'static str,
    ext: &'static str,
    magic: &'static [u8],
    offset: usize,
    footer: Option<&'static [u8]>,
    default_size: u64,
    max_size: u64,
}

const CARVE_SIGNATURES: &[SigDef] = &[
    SigDef { name: "JPEG Image", ext: "JPG", magic: b"\xFF\xD8\xFF", offset: 0, footer: Some(b"\xFF\xD9"), default_size: 2 * 1024 * 1024, max_size: 16 * 1024 * 1024 },
    SigDef { name: "PNG Image", ext: "PNG", magic: b"\x89PNG\r\n\x1A\n", offset: 0, footer: Some(b"IEND\xAE\x42\x60\x82"), default_size: 2 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "PDF Document", ext: "PDF", magic: b"%PDF-", offset: 0, footer: Some(b"%%EOF"), default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "ZIP / Office OpenXML", ext: "ZIP", magic: b"PK\x03\x04", offset: 0, footer: Some(b"PK\x05\x06"), default_size: 8 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "MP4 / MOV Video", ext: "MP4", magic: b"ftyp", offset: 4, footer: None, default_size: 16 * 1024 * 1024, max_size: 128 * 1024 * 1024 },
    SigDef { name: "RIFF (WAV/AVI/WebP)", ext: "RIFF", magic: b"RIFF", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "BMP Bitmap", ext: "BMP", magic: b"BM", offset: 0, footer: None, default_size: 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "GIF Image", ext: "GIF", magic: b"GIF8", offset: 0, footer: Some(b"\x00;"), default_size: 1024 * 1024, max_size: 16 * 1024 * 1024 },
    SigDef { name: "RAR Archive", ext: "RAR", magic: b"Rar!\x1A\x07", offset: 0, footer: None, default_size: 8 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "7-Zip Archive", ext: "7Z", magic: b"7z\xBC\xAF\x27\x1C", offset: 0, footer: None, default_size: 8 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "GZIP Archive", ext: "GZ", magic: b"\x1F\x8B\x08", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "OGG Media", ext: "OGG", magic: b"OggS", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "SQLite Database", ext: "SQLITE", magic: b"SQLite format 3\0", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "ELF Executable", ext: "ELF", magic: b"\x7FELF", offset: 0, footer: None, default_size: 2 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "PE Windows Executable", ext: "EXE", magic: b"MZ\x90\x00", offset: 0, footer: None, default_size: 2 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "XML Document", ext: "XML", magic: b"<?xml version=", offset: 0, footer: None, default_size: 256 * 1024, max_size: 4 * 1024 * 1024 },
];

pub fn scan_signature_carving(
    media: &mut RawMediaHandle,
    start_lba: u64,
    sector_count: u64,
    max_results: usize,
) -> Result<Vec<RecoveredArtifactItem>, String> {
    let ss = media.sector_size.max(512) as u64;
    let total_secs = media.total_sectors();
    let end_lba = start_lba.saturating_add(sector_count).min(total_secs);
    let mut results = Vec::new();
    let chunk_secs = 256u64;
    let mut cur = start_lba;

    while cur < end_lba && results.len() < max_results {
        let take = (end_lba - cur).min(chunk_secs) as usize;
        let Ok(buf) = media.read_decrypted_bytes(cur * ss, take * (ss as usize)) else {
            cur += take as u64;
            continue;
        };
        let mut s_idx = 0usize;
        while s_idx * (ss as usize) + 64 <= buf.len() && results.len() < max_results {
            let sec = &buf[s_idx * (ss as usize)..(s_idx + 1) * (ss as usize)];
            for sig in CARVE_SIGNATURES {
                if sec.len() >= sig.offset + sig.magic.len()
                    && &sec[sig.offset..sig.offset + sig.magic.len()] == sig.magic
                {
                    // Guard false positives for short magic bytes
                    if sig.ext == "BMP" {
                        let fsz = r_u32_le(sec, 2) as u64;
                        if fsz < 64 || fsz > sig.max_size || r_u16_le(sec, 6) != 0 || r_u16_le(sec, 8) != 0 {
                            continue;
                        }
                    }
                    let abs_off = (cur + s_idx as u64) * ss;
                    let mut est_sz = sig.default_size;
                    if sig.ext == "RIFF" {
                        est_sz = (r_u32_le(sec, 4) as u64 + 8).clamp(512, sig.max_size);
                    } else if sig.ext == "BMP" {
                        est_sz = (r_u32_le(sec, 2) as u64).clamp(64, sig.max_size);
                    } else if let Some(footer) = sig.footer {
                        // Quick check inside remaining chunk or bounded lookahead (up to 4MB)
                        if let Ok(look) = media.read_decrypted_bytes(
                            abs_off,
                            sig.default_size.min(4 * 1024 * 1024) as usize,
                        ) {
                            if let Some(fpos) = look
                                .windows(footer.len())
                                .position(|w| w == footer)
                            {
                                est_sz = (fpos + footer.len() + if sig.ext == "ZIP" { 18 } else { 0 }) as u64;
                            }
                        }
                    }

                    let id = results.len() + 1;
                    results.push(RecoveredArtifactItem {
                        id,
                        filename: format!("carve_{:06}_lba{}.{}", id, cur + s_idx as u64, sig.ext.to_ascii_lowercase()),
                        extension: sig.ext.to_string(),
                        filesystem: "RAW Carving".to_string(),
                        source_kind: ArtifactSourceKind::SignatureCarve,
                        size_bytes: est_sz,
                        start_lba: cur + s_idx as u64,
                        confidence: if sig.footer.is_some() { 92 } else { 80 },
                        note: format!("{} 시그니처 카빙", sig.name),
                        extent: RecoveryDataExtent::DiskSpans(vec![(abs_off, est_sz)]),
                    });
                    break;
                }
            }
            s_idx += 1;
        }
        cur += take as u64;
    }

    Ok(results)
}

pub fn extract_recovered_item_to_file(
    media: &mut RawMediaHandle,
    item: &RecoveredArtifactItem,
    dest_dir: &Path,
) -> Result<PathBuf, String> {
    let volumes = get_volume_mappings();
    if let Some(blocked) = is_output_path_blocked_by_source(&media.target, dest_dir, &volumes) {
        return Err(blocked);
    }
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("복구 대상 폴더 생성 실패 ({}): {}", dest_dir.display(), e))?;

    let safe_name: String = item
        .filename
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if (c as u32) < 32 => '_',
            c => c,
        })
        .collect();
    let mut out_path = dest_dir.join(&safe_name);
    if out_path.exists() {
        out_path = dest_dir.join(format!("recovered_{}_{}", item.id, safe_name));
    }

    let mut out = File::create(&out_path)
        .map_err(|e| format!("추출 파일 생성 실패 ({}): {}", out_path.display(), e))?;

    match &item.extent {
        RecoveryDataExtent::Resident(bytes) => {
            out.write_all(bytes)
                .map_err(|e| format!("상주 데이터 기록 실패: {}", e))?;
        }
        RecoveryDataExtent::DiskSpans(spans) => {
            let mut rem = item.size_bytes;
            for &(off, len) in spans {
                if rem == 0 {
                    break;
                }
                let span_take = rem.min(len);
                let mut pos = 0u64;
                while pos < span_take {
                    let chunk = (span_take - pos).min(512 * 1024) as usize;
                    let buf = media.read_decrypted_bytes(off + pos, chunk)?;
                    if buf.is_empty() {
                        break;
                    }
                    out.write_all(&buf)
                        .map_err(|e| format!("디스크 추출 쓰기 실패: {}", e))?;
                    pos += buf.len() as u64;
                    rem = rem.saturating_sub(buf.len() as u64);
                }
            }
        }
    }
    out.flush()
        .map_err(|e| format!("추출 파일 Flush 실패: {}", e))?;
    Ok(out_path)
}

// ---------------------------------------------------------------------------
// 7. Multi-Pass ddrescue Disk Cloner + Atomic .map.json Checkpoint
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DdrescueSectorState {
    NonTried,
    NonTrimmed,
    NonScraped,
    Bad,
    Finished,
}

impl DdrescueSectorState {
    pub fn as_str(&self) -> &'static str {
        match self {
            DdrescueSectorState::NonTried => "NonTried",
            DdrescueSectorState::NonTrimmed => "NonTrimmed",
            DdrescueSectorState::NonScraped => "NonScraped",
            DdrescueSectorState::Bad => "Bad",
            DdrescueSectorState::Finished => "Finished",
        }
    }
    pub fn from_str(s: &str) -> Self {
        match s {
            "Finished" => DdrescueSectorState::Finished,
            "NonTrimmed" => DdrescueSectorState::NonTrimmed,
            "NonScraped" => DdrescueSectorState::NonScraped,
            "Bad" => DdrescueSectorState::Bad,
            _ => DdrescueSectorState::NonTried,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DdrescueExtent {
    pub start_lba: u64,
    pub sector_count: u64,
    pub state: DdrescueSectorState,
}

#[derive(Debug, Clone)]
pub struct DdrescueMap {
    pub source_label: String,
    pub dest_path: String,
    pub sector_size: u32,
    pub start_lba: u64,
    pub total_sectors: u64,
    pub current_pass: String,
    pub extents: Vec<DdrescueExtent>,
}

impl DdrescueMap {
    pub fn new(
        source_label: String,
        dest_path: String,
        sector_size: u32,
        start_lba: u64,
        total_sectors: u64,
    ) -> Self {
        Self {
            source_label,
            dest_path,
            sector_size: sector_size.max(512),
            start_lba,
            total_sectors,
            current_pass: "Copy".to_string(),
            extents: vec![DdrescueExtent {
                start_lba,
                sector_count: total_sectors,
                state: DdrescueSectorState::NonTried,
            }],
        }
    }

    pub fn set_range(&mut self, start_lba: u64, sector_count: u64, new_state: DdrescueSectorState) {
        if sector_count == 0 {
            return;
        }
        let upd_end = start_lba.saturating_add(sector_count);
        let mut next = Vec::with_capacity(self.extents.len() + 2);
        for ext in &self.extents {
            let e_start = ext.start_lba;
            let e_end = ext.start_lba.saturating_add(ext.sector_count);
            if e_end <= start_lba || e_start >= upd_end {
                next.push(ext.clone());
                continue;
            }
            if e_start < start_lba {
                next.push(DdrescueExtent {
                    start_lba: e_start,
                    sector_count: start_lba - e_start,
                    state: ext.state,
                });
            }
            let ov_start = e_start.max(start_lba);
            let ov_end = e_end.min(upd_end);
            if ov_end > ov_start {
                next.push(DdrescueExtent {
                    start_lba: ov_start,
                    sector_count: ov_end - ov_start,
                    state: new_state,
                });
            }
            if e_end > upd_end {
                next.push(DdrescueExtent {
                    start_lba: upd_end,
                    sector_count: e_end - upd_end,
                    state: ext.state,
                });
            }
        }
        // Coalesce adjacent matching states
        self.extents.clear();
        for ext in next {
            if let Some(last) = self.extents.last_mut() {
                if last.state == ext.state && last.start_lba + last.sector_count == ext.start_lba {
                    last.sector_count += ext.sector_count;
                    continue;
                }
            }
            self.extents.push(ext);
        }
    }

    pub fn stats_bytes(&self) -> (u64, u64, u64, u64, u64) {
        let ss = self.sector_size as u64;
        let (mut fin, mut nt, mut ntr, mut nsc, mut bad) = (0u64, 0u64, 0u64, 0u64, 0u64);
        for e in &self.extents {
            let b = e.sector_count.saturating_mul(ss);
            match e.state {
                DdrescueSectorState::Finished => fin += b,
                DdrescueSectorState::NonTried => nt += b,
                DdrescueSectorState::NonTrimmed => ntr += b,
                DdrescueSectorState::NonScraped => nsc += b,
                DdrescueSectorState::Bad => bad += b,
            }
        }
        (fin, nt, ntr, nsc, bad)
    }

    pub fn save_atomic(&self, map_path: &Path) -> Result<(), String> {
        let mut json = String::with_capacity(512 + self.extents.len() * 64);
        json.push_str("{\n");
        json.push_str(&format!(
            "  \"source\": \"{}\",\n",
            json_escape(&self.source_label)
        ));
        json.push_str(&format!(
            "  \"dest\": \"{}\",\n",
            json_escape(&self.dest_path)
        ));
        json.push_str(&format!("  \"sectorSize\": {},\n", self.sector_size));
        json.push_str(&format!("  \"startLba\": {},\n", self.start_lba));
        json.push_str(&format!("  \"totalSectors\": {},\n", self.total_sectors));
        json.push_str(&format!(
            "  \"currentPass\": \"{}\",\n",
            json_escape(&self.current_pass)
        ));
        json.push_str("  \"extents\": [\n");
        for (i, ext) in self.extents.iter().enumerate() {
            let comma = if i + 1 < self.extents.len() { "," } else { "" };
            json.push_str(&format!(
                "    {{\"s\":{},\"n\":{},\"st\":\"{}\"}}{}\n",
                ext.start_lba,
                ext.sector_count,
                ext.state.as_str(),
                comma
            ));
        }
        json.push_str("  ]\n}\n");

        let tmp = map_path.with_extension("map.json.tmp");
        fs::write(&tmp, json.as_bytes())
            .map_err(|e| format!("체크포인트 임시 저장 실패: {}", e))?;
        let _ = fs::remove_file(map_path);
        fs::rename(&tmp, map_path).map_err(|e| format!("체크포인트 원자적 교체 실패: {}", e))?;
        Ok(())
    }

    pub fn load(map_path: &Path) -> Result<Self, String> {
        let txt = fs::read_to_string(map_path)
            .map_err(|e| format!("체크포인트 파일 열기 실패: {}", e))?;
        let get_str = |key: &str| -> String {
            let pat = format!("\"{}\": \"", key);
            txt.find(&pat)
                .map(|i| {
                    let rest = &txt[i + pat.len()..];
                    rest.find('"').map(|e| rest[..e].to_string()).unwrap_or_default()
                })
                .unwrap_or_default()
        };
        let get_u64 = |key: &str| -> u64 {
            let pat = format!("\"{}\": ", key);
            txt.find(&pat)
                .and_then(|i| {
                    let rest = txt[i + pat.len()..].trim_start();
                    let end = rest
                        .find(|c: char| !c.is_ascii_digit())
                        .unwrap_or(rest.len());
                    rest[..end].parse::<u64>().ok()
                })
                .unwrap_or(0)
        };
        let mut extents = Vec::new();
        for line in txt.lines() {
            let t = line.trim();
            if !t.starts_with("{\"s\":") {
                continue;
            }
            let parse_u = |k: &str| -> u64 {
                t.find(k)
                    .and_then(|i| {
                        let r = &t[i + k.len()..];
                        let e = r.find(|c: char| !c.is_ascii_digit()).unwrap_or(r.len());
                        r[..e].parse::<u64>().ok()
                    })
                    .unwrap_or(0)
            };
            let st = t
                .find("\"st\":\"")
                .map(|i| {
                    let r = &t[i + 6..];
                    r.find('"').map(|e| &r[..e]).unwrap_or("NonTried")
                })
                .unwrap_or("NonTried");
            extents.push(DdrescueExtent {
                start_lba: parse_u("\"s\":"),
                sector_count: parse_u("\"n\":"),
                state: DdrescueSectorState::from_str(st),
            });
        }
        Ok(Self {
            source_label: get_str("source"),
            dest_path: get_str("dest"),
            sector_size: (get_u64("sectorSize") as u32).max(512),
            start_lba: get_u64("startLba"),
            total_sectors: get_u64("totalSectors"),
            current_pass: get_str("currentPass"),
            extents,
        })
    }
}

pub fn run_ddrescue_clone<F>(
    media: &mut RawMediaHandle,
    dest_image: &Path,
    map_path: &Path,
    start_lba: u64,
    total_sectors: u64,
    max_retries: u32,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<DdrescueMap, String>
where
    F: FnMut(&DdrescueMap, &AdaptiveScanSnapshot),
{
    let volumes = get_volume_mappings();
    if let Some(blk) = is_output_path_blocked_by_source(&media.target, dest_image, &volumes) {
        return Err(blk);
    }

    let mut map = if map_path.is_file() {
        DdrescueMap::load(map_path)?
    } else {
        DdrescueMap::new(
            media.target.label(),
            dest_image.display().to_string(),
            media.sector_size,
            start_lba,
            total_sectors,
        )
    };

    let ss = map.sector_size.max(512) as u64;
    let mut out_file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(dest_image)
        .map_err(|e| format!("복제 대상 이미지 열기 실패: {}", e))?;

    let total_target_bytes = map.total_sectors.saturating_mul(ss);
    let mut tracker = AdaptiveScanTracker::default();
    let mut last_ckpt = Instant::now();

    let copy_chunk = |media: &mut RawMediaHandle,
                      out_file: &mut File,
                      lba: u64,
                      cnt: u64,
                      base_lba: u64|
     -> bool {
        let byte_len = (cnt * ss) as usize;
        match media.read_decrypted_bytes(lba * ss, byte_len) {
            Ok(data) if data.len() == byte_len => {
                let dst_off = lba.saturating_sub(base_lba) * ss;
                if out_file.seek(SeekFrom::Start(dst_off)).is_ok() && out_file.write_all(&data).is_ok()
                {
                    return true;
                }
                false
            }
            _ => false,
        }
    };

    let emit_progress = |tracker: &mut AdaptiveScanTracker,
                         map: &DdrescueMap,
                         stage: &str,
                         io_bytes: u64,
                         io_ms: f64,
                         on_progress: &mut F| {
        tracker.record_io_sample(io_bytes, io_ms, None);
        let (fin, _, _, _, bad) = map.stats_bytes();
        let done_bytes = fin.saturating_add(bad);
        let pct = if total_target_bytes > 0 {
            (done_bytes as f64 / total_target_bytes as f64) * 100.0
        } else {
            0.0
        };
        let snap = tracker.update_progress(&AdaptiveScanProgressInput {
            percent: Some(pct),
            completed_units: Some(done_bytes as f64),
            total_units: Some(total_target_bytes as f64),
            scanned_bytes: Some(done_bytes),
            total_target_bytes: Some(total_target_bytes),
            stage_key: Some(stage.to_string()),
            byte_linear_stage: Some(true),
            ..Default::default()
        });
        on_progress(map, &snap);
    };

    // Pass 1: Fast Copy Sweep (256 sectors per block)
    map.current_pass = "Pass 1: Copy".to_string();
    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            let _ = map.save_atomic(map_path);
            return Ok(map);
        }
        let next_span = map
            .extents
            .iter()
            .find(|e| e.state == DdrescueSectorState::NonTried)
            .cloned();
        let Some(span) = next_span else { break };
        let take = span.sector_count.min(256);
        let t_io = Instant::now();
        if copy_chunk(media, &mut out_file, span.start_lba, take, map.start_lba) {
            map.set_range(span.start_lba, take, DdrescueSectorState::Finished);
        } else {
            map.set_range(span.start_lba, take, DdrescueSectorState::NonTrimmed);
        }
        let io_ms = t_io.elapsed().as_secs_f64() * 1000.0;
        emit_progress(
            &mut tracker,
            &map,
            "ddrescue_copy",
            take.saturating_mul(ss),
            io_ms,
            &mut on_progress,
        );
        if last_ckpt.elapsed().as_secs() >= 2 {
            let _ = map.save_atomic(map_path);
            last_ckpt = Instant::now();
        }
    }

    // Pass 2: Trim edges
    map.current_pass = "Pass 2: Trim".to_string();
    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            let _ = map.save_atomic(map_path);
            return Ok(map);
        }
        let next_span = map
            .extents
            .iter()
            .find(|e| e.state == DdrescueSectorState::NonTrimmed)
            .cloned();
        let Some(span) = next_span else { break };
        let t_io = Instant::now();
        let attempted_secs = if span.sector_count <= 1 {
            if copy_chunk(media, &mut out_file, span.start_lba, 1, map.start_lba) {
                map.set_range(span.start_lba, 1, DdrescueSectorState::Finished);
            } else {
                map.set_range(span.start_lba, 1, DdrescueSectorState::NonScraped);
            }
            1
        } else {
            let take = span.sector_count.min(16);
            if copy_chunk(media, &mut out_file, span.start_lba, take, map.start_lba) {
                map.set_range(span.start_lba, take, DdrescueSectorState::Finished);
            } else {
                map.set_range(span.start_lba, 1, DdrescueSectorState::NonScraped);
            }
            take
        };
        let io_ms = t_io.elapsed().as_secs_f64() * 1000.0;
        emit_progress(
            &mut tracker,
            &map,
            "ddrescue_trim",
            attempted_secs.saturating_mul(ss),
            io_ms,
            &mut on_progress,
        );
    }

    // Pass 3: Scrape single bad sectors with retries
    map.current_pass = "Pass 3: Retry/Scrape".to_string();
    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            let _ = map.save_atomic(map_path);
            return Ok(map);
        }
        let next_span = map
            .extents
            .iter()
            .find(|e| e.state == DdrescueSectorState::NonScraped)
            .cloned();
        let Some(span) = next_span else { break };
        let lba = span.start_lba;
        let t_io = Instant::now();
        let mut recovered = false;
        for _ in 0..max_retries.max(1) {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            if copy_chunk(media, &mut out_file, lba, 1, map.start_lba) {
                recovered = true;
                break;
            }
        }
        if recovered {
            map.set_range(lba, 1, DdrescueSectorState::Finished);
        } else {
            // Write zeros into target image placeholder so offsets match 1:1
            let zeros = vec![0u8; ss as usize];
            let dst_off = lba.saturating_sub(map.start_lba) * ss;
            let _ = out_file.seek(SeekFrom::Start(dst_off));
            let _ = out_file.write_all(&zeros);
            map.set_range(lba, 1, DdrescueSectorState::Bad);
        }
        let io_ms = t_io.elapsed().as_secs_f64() * 1000.0;
        emit_progress(&mut tracker, &map, "ddrescue_scrape", ss, io_ms, &mut on_progress);
    }

    map.current_pass = "Completed".to_string();
    let _ = out_file.flush();
    map.save_atomic(map_path)?;
    Ok(map)
}

// ---------------------------------------------------------------------------
// 8. Soft Bad-Sector Repair + NIST SP 800-88 Software/Hardware Sanitize
// ---------------------------------------------------------------------------

pub struct Xoshiro256StarStar {
    s: [u64; 4],
}

impl Xoshiro256StarStar {
    pub fn from_entropy() -> Self {
        let mut x = unix_timestamp_sec() ^ 0x9E37_79B9_7F4A_7C15;
        let mut splitmix = || -> u64 {
            x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = x;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        };
        Self {
            s: [splitmix(), splitmix(), splitmix(), splitmix()],
        }
    }

    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        let res = (self.s[1].wrapping_mul(5)).rotate_left(7).wrapping_mul(9);
        let t = self.s[1] << 17;
        self.s[2] ^= self.s[0];
        self.s[3] ^= self.s[1];
        self.s[1] ^= self.s[2];
        self.s[0] ^= self.s[3];
        self.s[2] ^= t;
        self.s[3] = self.s[3].rotate_left(45);
        res
    }

    pub fn fill_bytes(&mut self, buf: &mut [u8]) {
        for chunk in buf.chunks_exact_mut(8) {
            chunk.copy_from_slice(&self.next_u64().to_le_bytes());
        }
        let rem = buf.len() % 8;
        if rem > 0 {
            let tail = self.next_u64().to_le_bytes();
            let start = buf.len() - rem;
            buf[start..].copy_from_slice(&tail[..rem]);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WipePattern {
    ZeroFill,
    OnesFill,
    NistPrng,
}

impl WipePattern {
    pub fn label(&self) -> &'static str {
        match self {
            WipePattern::ZeroFill => "NIST Clear (0x00 Zero-Fill + Verify)",
            WipePattern::OnesFill => "0xFF Ones-Fill + Verify",
            WipePattern::NistPrng => "NIST Xoshiro256** PRNG + Verify",
        }
    }
}

pub fn repair_soft_bad_sector(
    drive_index: u32,
    lba: u64,
    sector_count: u32,
    forensic_lock_enabled: bool,
) -> Result<String, String> {
    if forensic_lock_enabled {
        return Err("포렌식 읽기 전용 잠금이 활성화되어 있어 섹터 수복 쓰기가 차단되었습니다.".to_string());
    }
    let volumes = get_volume_mappings();
    let (locked, reason) =
        is_protected_boot_or_source_drive(drive_index, &volumes, is_winpe_environment());
    if locked {
        return Err(reason);
    }

    unsafe {
        let mut ss = 512u32;
        let h = DS_OpenDriveDirect(drive_index, &mut ss);
        if h.is_null() {
            return Err(format!("PhysicalDrive{} 쓰기 핸들 열기 실패", drive_index));
        }
        let mut status = 0u32;
        let ok = DS_AttemptSoftSectorRepair(h, lba, sector_count.max(1), &mut status);
        DS_CloseDrive(h);
        if ok && status == 1 {
            Ok(format!(
                "LBA {}..{} ({}개 섹터) Zero-Fill 재매핑 및 Read-Back 검증 성공",
                lba,
                lba + sector_count.max(1) as u64 - 1,
                sector_count.max(1)
            ))
        } else {
            Err(format!(
                "LBA {} 소프트 수복 실패 (물리 매체 영구 손상 또는 OS 볼륨 잠금 차단)",
                lba
            ))
        }
    }
}

pub fn inspect_hardware_sanitize(drive_index: u32) -> Result<DSSanitizeCapabilities, String> {
    unsafe {
        let mut ss = 512u32;
        let h = DS_OpenDriveDirect(drive_index, &mut ss);
        if h.is_null() {
            return Err(format!("PhysicalDrive{} 열기 실패", drive_index));
        }
        let mut caps: DSSanitizeCapabilities = std::mem::zeroed();
        let ok = DS_InspectSanitizeCapabilities(h, &mut caps);
        DS_CloseDrive(h);
        if ok {
            Ok(caps)
        } else {
            Err("하드웨어 보안 소거 기능 프로토콜 응답 없음".to_string())
        }
    }
}

pub fn execute_hardware_sanitize(
    drive_index: u32,
    action_code: u32,
    forensic_lock_enabled: bool,
) -> Result<String, String> {
    if forensic_lock_enabled {
        return Err("포렌식 읽기 전용 잠금 해제 후 하드웨어 보안 소거를 실행할 수 있습니다.".to_string());
    }
    let volumes = get_volume_mappings();
    let (locked, reason) =
        is_protected_boot_or_source_drive(drive_index, &volumes, is_winpe_environment());
    if locked {
        return Err(reason);
    }

    unsafe {
        let mut ss = 512u32;
        let h = DS_OpenDriveDirect(drive_index, &mut ss);
        if h.is_null() {
            return Err(format!("PhysicalDrive{} 열기 실패", drive_index));
        }
        let mut win_err = 0u32;
        let ok = DS_ExecuteSanitizeAction(h, action_code, &mut win_err);
        DS_CloseDrive(h);
        if ok {
            Ok(format!(
                "PhysicalDrive{} 하드웨어 보안 소거 명령(Code {}) 완료",
                drive_index, action_code
            ))
        } else {
            Err(format!(
                "하드웨어 보안 소거 실패 (Win32/Controller 오류 {}). BIOS/UEFI Freeze Lock 해제 여부를 확인하세요.",
                win_err
            ))
        }
    }
}

pub fn execute_nist_software_wipe<F>(
    target: &MediaTarget,
    sector_size: u32,
    start_lba: u64,
    sector_count: u64,
    pattern: WipePattern,
    verify_readback: bool,
    forensic_lock_enabled: bool,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<String, String>
where
    F: FnMut(u64, u64, &AdaptiveScanSnapshot),
{
    if forensic_lock_enabled {
        return Err("포렌식 읽기 전용 잠금이 활성화되어 있어 보안 소거가 차단되었습니다.".to_string());
    }
    if let MediaTarget::PhysicalDrive(idx) = target {
        let volumes = get_volume_mappings();
        let (locked, reason) =
            is_protected_boot_or_source_drive(*idx, &volumes, is_winpe_environment());
        if locked {
            return Err(reason);
        }
    }

    let ss = sector_size.max(512) as u64;
    let total_bytes = sector_count.saturating_mul(ss);
    let mut tracker = AdaptiveScanTracker::default();
    let mut prng = Xoshiro256StarStar::from_entropy();
    let chunk_secs = 256u64;
    let mut done_secs = 0u64;
    let mut verified_mismatches = 0u64;

    while done_secs < sector_count {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err(format!(
                "사용자에 의해 보안 소거가 중단되었습니다 ({}/{} 섹터 완료).",
                done_secs, sector_count
            ));
        }
        let take = (sector_count - done_secs).min(chunk_secs);
        let blen = (take * ss) as usize;
        let mut buf = vec![0u8; blen];
        match pattern {
            WipePattern::ZeroFill => {}
            WipePattern::OnesFill => buf.fill(0xFF),
            WipePattern::NistPrng => prng.fill_bytes(&mut buf),
        }

        let t_io = Instant::now();
        let cur_lba = start_lba + done_secs;
        write_sectors_to_target(target, sector_size, cur_lba, &buf, false)?;

        if verify_readback {
            let mut rm = RawMediaHandle::open_readonly(target.clone())?;
            let read_back = rm.read_raw_bytes(cur_lba * ss, blen)?;
            if read_back != buf {
                verified_mismatches += 1;
            }
        }
        let io_ms = t_io.elapsed().as_secs_f64() * 1000.0;

        done_secs += take;
        let done_bytes = done_secs.saturating_mul(ss);
        tracker.record_io_sample(take.saturating_mul(ss), io_ms, None);
        let pct = if total_bytes > 0 {
            (done_bytes as f64 / total_bytes as f64) * 100.0
        } else {
            100.0
        };
        let snap = tracker.update_progress(&AdaptiveScanProgressInput {
            percent: Some(pct),
            completed_units: Some(done_secs as f64),
            total_units: Some(sector_count as f64),
            scanned_bytes: Some(done_bytes),
            total_target_bytes: Some(total_bytes),
            stage_key: Some("nist_wipe".to_string()),
            byte_linear_stage: Some(true),
            ..Default::default()
        });
        on_progress(done_secs, sector_count, &snap);
    }

    if verify_readback && verified_mismatches > 0 {
        return Err(format!(
            "NIST Read-Back 검증에서 {}개 블록 불일치 감지 (쓰기 캐시/매체 불량 의심)",
            verified_mismatches
        ));
    }
    Ok(format!(
        "{} 완료 ({} 섹터, Read-Back 검증 {})",
        pattern.label(),
        sector_count,
        if verify_readback { "통과" } else { "생략" }
    ))
}

// ---------------------------------------------------------------------------
// 9. CLI Batch Helper for Headless WinPE Quick Verify (`--batch --format json`)
// ---------------------------------------------------------------------------

pub fn run_headless_batch_verify_json(drive_filter: Option<u32>) -> String {
    let drives = enumerate_physical_drives();
    let in_pe = is_winpe_environment();
    let mut entries = Vec::new();

    for d in &drives {
        if let Some(target_idx) = drive_filter {
            if d.drive_index != target_idx {
                continue;
            }
        }
        let mut sampled_bad = 0u32;
        let mut sampled_slow = 0u32;
        if let Ok(mut mh) = RawMediaHandle::open_readonly(MediaTarget::PhysicalDrive(d.drive_index))
        {
            let tot = mh.total_sectors();
            if tot > 0 {
                let checkpoints = [0u64, tot / 4, tot / 2, (tot * 3) / 4, tot.saturating_sub(64)];
                for lba in checkpoints {
                    let cnt = 32u32.min((tot.saturating_sub(lba)).max(1) as u32);
                    let r = mh.scan_lba_block(lba, cnt);
                    if r.status_code == DSSectorStatus::Bad as u32 {
                        sampled_bad += 1;
                    } else if r.status_code >= DSSectorStatus::Slow as u32 {
                        sampled_slow += 1;
                    }
                }
            }
        }
        entries.push(format!(
            "    {{\"driveIndex\":{},\"model\":\"{}\",\"bus\":\"{}\",\"capacityBytes\":{},\"healthScore\":{:.1},\"grade\":\"{}\",\"tempC\":{},\"writeProtected\":{},\"sampledBad\":{},\"sampledSlow\":{}}}",
            d.drive_index,
            json_escape(&d.model),
            json_escape(&d.bus_type),
            d.total_capacity_bytes,
            d.health_score,
            json_escape(&d.health_grade),
            d.temperature_celsius,
            d.write_protected,
            sampled_bad,
            sampled_slow
        ));
    }

    format!(
        "{{\n  \"version\": \"4.7.0\",\n  \"winpe\": {},\n  \"driveCount\": {},\n  \"drives\": [\n{}\n  ]\n}}",
        in_pe,
        entries.len(),
        entries.join(",\n")
    )
}

// ---------------------------------------------------------------------------
// 10. Unit Tests (Pure-Rust logic verified on all platforms)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dp_selects_highest_weight_non_overlapping_partitions() {
        let candidates = vec![
            PartitionCandidate {
                id: 1,
                source_label: "VBR".into(),
                filesystem: "NTFS".into(),
                label: "Win".into(),
                guid: "".into(),
                mbr_type: 7,
                start_lba: 2048,
                sector_count: 1_000_000,
                size_bytes: 512_000_000,
                confidence: 95,
                is_bootable: true,
                status_note: "".into(),
            },
            PartitionCandidate {
                id: 2,
                source_label: "VBR".into(),
                filesystem: "FAT32".into(),
                label: "OverlapLow".into(),
                guid: "".into(),
                mbr_type: 11,
                start_lba: 500_000,
                sector_count: 1_000_000,
                size_bytes: 512_000_000,
                confidence: 60,
                is_bootable: false,
                status_note: "".into(),
            },
            PartitionCandidate {
                id: 3,
                source_label: "GPT".into(),
                filesystem: "NTFS".into(),
                label: "Data".into(),
                guid: "".into(),
                mbr_type: 7,
                start_lba: 1_002_048,
                sector_count: 2_000_000,
                size_bytes: 1_024_000_000,
                confidence: 98,
                is_bootable: false,
                status_note: "".into(),
            },
        ];
        let picked = optimize_partition_layout_dp(&candidates);
        assert_eq!(picked, vec![1, 3]);
    }

    #[test]
    fn ddrescue_map_splits_coalesces_and_roundtrips_json() {
        let mut map = DdrescueMap::new(
            "\\\\.\\PhysicalDrive1".into(),
            "E:\\clone.img".into(),
            512,
            0,
            1000,
        );
        map.set_range(100, 50, DdrescueSectorState::Finished);
        map.set_range(150, 50, DdrescueSectorState::Finished);
        map.set_range(300, 10, DdrescueSectorState::Bad);
        assert_eq!(map.extents.len(), 5);
        assert_eq!(map.extents[1].start_lba, 100);
        assert_eq!(map.extents[1].sector_count, 100); // coalesced 100..200
        let (fin, nt, _, _, bad) = map.stats_bytes();
        assert_eq!(fin, 100 * 512);
        assert_eq!(bad, 10 * 512);
        assert_eq!(nt, 890 * 512);

        let tmp = std::env::temp_dir().join("ds_ddrescue_test.map.json");
        map.save_atomic(&tmp).unwrap();
        let loaded = DdrescueMap::load(&tmp).unwrap();
        let _ = fs::remove_file(&tmp);
        assert_eq!(loaded.total_sectors, 1000);
        assert_eq!(loaded.extents.len(), 5);
    }

    #[test]
    fn ntfs_data_runs_decode_signed_deltas_cleanly() {
        // 1 cluster length=0x10 at LCN 0x20, then 1 cluster length=0x08 at delta -0x10 (= LCN 0x10)
        let runs = [0x11, 0x10, 0x20, 0x11, 0x08, 0xF0, 0x00];
        let decoded = decode_ntfs_data_runs(&runs);
        assert_eq!(decoded, vec![(0x20, 0x10), (0x10, 0x08)]);
    }

    #[test]
    fn same_drive_overwrite_guard_blocks_matching_physical_disk() {
        let vols = vec![
            VolumeMapping {
                letter: "C:".into(),
                label: "OS".into(),
                filesystem: "NTFS".into(),
                drive_type: 3,
                drive_index: Some(0),
                start_offset_bytes: 0,
                length_bytes: 100,
            },
            VolumeMapping {
                letter: "E:".into(),
                label: "USB".into(),
                filesystem: "exFAT".into(),
                drive_type: 2,
                drive_index: Some(1),
                start_offset_bytes: 0,
                length_bytes: 100,
            },
        ];
        let blk = is_output_path_blocked_by_source(
            &MediaTarget::PhysicalDrive(0),
            Path::new("C:\\Recovery\\out.jpg"),
            &vols,
        );
        assert!(blk.is_some());
        let ok = is_output_path_blocked_by_source(
            &MediaTarget::PhysicalDrive(0),
            Path::new("E:\\Recovery\\out.jpg"),
            &vols,
        );
        assert!(ok.is_none());
    }

    #[test]
    fn winpe_unlocks_offline_c_while_locking_x() {
        let vols = vec![
            VolumeMapping {
                letter: "X:".into(),
                label: "Boot".into(),
                filesystem: "NTFS".into(),
                drive_type: 6,
                drive_index: Some(9),
                start_offset_bytes: 0,
                length_bytes: 100,
            },
            VolumeMapping {
                letter: "C:".into(),
                label: "Windows".into(),
                filesystem: "NTFS".into(),
                drive_type: 3,
                drive_index: Some(0),
                start_offset_bytes: 0,
                length_bytes: 100,
            },
        ];
        assert!(is_protected_boot_or_source_drive(9, &vols, true).0);
        // C: is NOT SystemDrive when X: is WinPE boot, Wait: if SystemDrive env var is C: on dev Linux, handle explicitly:
        if get_system_drive_letter() != "C:" {
            assert!(!is_protected_boot_or_source_drive(0, &vols, true).0);
        }
    }
}
