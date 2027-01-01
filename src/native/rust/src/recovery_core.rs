//! Pure-Rust Diagnostic, Recovery, ddrescue Cloning, & Sanitize Core Engine
//! Shared by DiskBadSectorScanner_WinPE_Lite.exe (and optional Mode 2 6-DLL Accelerator).
//! Zero external crate dependencies beyond std + crate::{DS_*, smart_db, speed_eta, volume_crypto}.

use std::collections::{HashMap, HashSet, VecDeque};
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

#[derive(Debug, Clone)]
pub struct WinpeVolumeDetail {
    pub letter: String,
    pub label: String,
    pub filesystem: String,
    pub drive_type: u32,
    pub drive_index: Option<u32>,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub is_winpe_boot: bool,
    pub is_offline_windows: bool,
    pub is_writable_candidate: bool,
}

#[derive(Debug, Clone)]
pub struct WinpeSystemTelemetry {
    pub in_winpe: bool,
    pub system_drive: String,
    pub firmware_mode: String,
    pub total_ram_bytes: u64,
    pub avail_ram_bytes: u64,
    pub memory_load_pct: u32,
    pub x_drive_total_bytes: u64,
    pub x_drive_free_bytes: u64,
    pub recommended_output_root: Option<String>,
    pub offline_windows_letters: Vec<String>,
    pub volumes: Vec<WinpeVolumeDetail>,
}

pub fn is_winpe_environment() -> bool {
    if std::env::var("DISK_SENTINEL_FORCE_WINPE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
        || std::env::var("WINPE_SIMULATE")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
    {
        return true;
    }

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
        false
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

pub fn check_winpe_ramdisk_write_risk(
    output_path: &Path,
    in_winpe: bool,
    sys_drive: &str,
    x_free_bytes: u64,
    estimated_bytes: u64,
) -> Option<String> {
    if !in_winpe {
        return None;
    }
    let out_letter = extract_windows_drive_letter(output_path)?;
    let is_boot_ram = out_letter.eq_ignore_ascii_case("X:")
        || (out_letter.eq_ignore_ascii_case(sys_drive) && !out_letter.eq_ignore_ascii_case("C:"));
    if !is_boot_ram {
        return None;
    }
    if estimated_bytes > x_free_bytes || x_free_bytes < 32 * 1024 * 1024 {
        return Some(format!(
            "WinPE RAM 디스크({}) 여유 공간({})이 부족하여 대용량 복구/이미징 저장을 차단했습니다. 외장 USB 또는 다른 정상 볼륨에 저장하세요.",
            out_letter,
            crate::smart_db::format_human_bytes(x_free_bytes)
        ));
    }
    Some(format!(
        "경고: 현재 출력 경로({})는 휘발성 WinPE RAM 디스크입니다. 재부팅 시 소실되므로 중요 파일은 외장 USB에 저장하세요.",
        out_letter
    ))
}

pub fn suggest_safe_winpe_output_root(
    volumes: &[WinpeVolumeDetail],
    source_target: Option<&MediaTarget>,
    min_free_bytes: u64,
) -> Option<String> {
    let src_idx = match source_target {
        Some(MediaTarget::PhysicalDrive(i)) => Some(*i),
        _ => None,
    };

    let mut ranked: Vec<&WinpeVolumeDetail> = volumes
        .iter()
        .filter(|v| {
            !v.is_winpe_boot
                && v.is_writable_candidate
                && v.free_bytes >= min_free_bytes
                && v.drive_index != src_idx
        })
        .collect();

    ranked.sort_by(|a, b| {
        // Prefer removable USB drives first, then non-OS data drives, then largest free space
        let score = |v: &WinpeVolumeDetail| -> (u8, u8, u64) {
            let rem_rank = if v.drive_type == 2 { 2 } else { 1 };
            let non_os_rank = if v.is_offline_windows { 0 } else { 1 };
            (rem_rank, non_os_rank, v.free_bytes)
        };
        score(b).cmp(&score(a))
    });

    ranked
        .first()
        .map(|v| format!("{}\\DiskSentinel_Recovery", v.letter))
}

fn query_volume_free_and_total(letter: &str) -> (u64, u64) {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(
                lp_directory_name: *const u16,
                lp_free_bytes_available_to_caller: *mut u64,
                lp_total_number_of_bytes: *mut u64,
                lp_total_number_of_free_bytes: *mut u64,
            ) -> i32;
        }
        let root_w: Vec<u16> = format!("{}\\\0", letter.trim_end_matches('\\'))
            .encode_utf16()
            .collect();
        let mut avail = 0u64;
        let mut total = 0u64;
        let mut total_free = 0u64;
        let ok = unsafe {
            GetDiskFreeSpaceExW(root_w.as_ptr(), &mut avail, &mut total, &mut total_free)
        };
        if ok != 0 {
            return (avail, total);
        }
        (0, 0)
    }
    #[cfg(not(windows))]
    {
        let _ = letter;
        (0, 0)
    }
}

fn query_physical_memory_status() -> (u64, u64, u32) {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct MemoryStatusEx {
            dw_length: u32,
            dw_memory_load: u32,
            ull_total_phys: u64,
            ull_avail_phys: u64,
            ull_total_page_file: u64,
            ull_avail_page_file: u64,
            ull_total_virtual: u64,
            ull_avail_virtual: u64,
            ull_avail_extended_virtual: u64,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
        }
        let mut ms = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        if unsafe { GlobalMemoryStatusEx(&mut ms) } != 0 {
            return (ms.ull_total_phys, ms.ull_avail_phys, ms.dw_memory_load);
        }
        (0, 0, 0)
    }
    #[cfg(not(windows))]
    {
        (0, 0, 0)
    }
}

fn detect_firmware_mode_label() -> String {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetModuleHandleA(lp_module_name: *const u8) -> *mut c_void;
            fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
        }
        unsafe {
            let h_k32 = GetModuleHandleA(b"kernel32.dll\0".as_ptr());
            if !h_k32.is_null() {
                let p_fw = GetProcAddress(h_k32, b"GetFirmwareType\0".as_ptr());
                if !p_fw.is_null() {
                    type PfnGetFirmwareType = unsafe extern "system" fn(*mut u32) -> i32;
                    let get_fw: PfnGetFirmwareType = std::mem::transmute(p_fw);
                    let mut fw_type = 0u32;
                    if get_fw(&mut fw_type) != 0 {
                        return match fw_type {
                            2 => "UEFI".to_string(),
                            1 => "Legacy BIOS".to_string(),
                            _ => "Unknown".to_string(),
                        };
                    }
                }
            }
        }
        if Path::new("X:\\Windows\\Boot\\EFI").exists() {
            return "UEFI".to_string();
        }
        "Unknown".to_string()
    }
    #[cfg(not(windows))]
    {
        "Unknown".to_string()
    }
}

pub fn collect_winpe_system_telemetry(source_target: Option<&MediaTarget>) -> WinpeSystemTelemetry {
    let in_winpe = is_winpe_environment();
    let sys_drive = get_system_drive_letter();
    let (total_ram_bytes, avail_ram_bytes, memory_load_pct) = query_physical_memory_status();
    let firmware_mode = detect_firmware_mode_label();
    let base_vols = get_volume_mappings();

    let mut volumes = Vec::with_capacity(base_vols.len());
    let mut offline_windows_letters = Vec::new();
    let mut x_drive_free_bytes = 0u64;
    let mut x_drive_total_bytes = 0u64;

    for v in &base_vols {
        let (free_bytes, polled_total) = query_volume_free_and_total(&v.letter);
        let total_bytes = if polled_total > 0 { polled_total } else { v.length_bytes };
        let is_winpe_boot = in_winpe
            && (v.letter.eq_ignore_ascii_case("X:")
                || (v.letter.eq_ignore_ascii_case(&sys_drive)
                    && !v.letter.eq_ignore_ascii_case("C:")));
        if v.letter.eq_ignore_ascii_case("X:") || (in_winpe && v.letter.eq_ignore_ascii_case(&sys_drive)) {
            x_drive_free_bytes = free_bytes;
            x_drive_total_bytes = total_bytes;
        }
        let is_offline_windows = if !is_winpe_boot {
            let ntos = format!("{}\\Windows\\System32\\ntoskrnl.exe", v.letter);
            let winload = format!("{}\\Windows\\System32\\winload.exe", v.letter);
            let winload_efi = format!("{}\\Windows\\System32\\winload.efi", v.letter);
            Path::new(&ntos).exists() || Path::new(&winload).exists() || Path::new(&winload_efi).exists()
        } else {
            false
        };
        if is_offline_windows {
            offline_windows_letters.push(v.letter.clone());
        }
        // DRIVE_REMOVABLE (2) or DRIVE_FIXED (3), excluding CDROM (5), RAMDISK (6) and boot drive
        let is_writable_candidate = !is_winpe_boot
            && (v.drive_type == 2 || v.drive_type == 3)
            && !v.filesystem.is_empty();

        volumes.push(WinpeVolumeDetail {
            letter: v.letter.clone(),
            label: v.label.clone(),
            filesystem: v.filesystem.clone(),
            drive_type: v.drive_type,
            drive_index: v.drive_index,
            free_bytes,
            total_bytes,
            is_winpe_boot,
            is_offline_windows,
            is_writable_candidate,
        });
    }

    let recommended_output_root = suggest_safe_winpe_output_root(&volumes, source_target, 16 * 1024 * 1024);

    WinpeSystemTelemetry {
        in_winpe,
        system_drive: sys_drive,
        firmware_mode,
        total_ram_bytes,
        avail_ram_bytes,
        memory_load_pct,
        x_drive_total_bytes,
        x_drive_free_bytes,
        recommended_output_root,
        offline_windows_letters,
        volumes,
    }
}

pub fn build_winpe_diagnostic_report_text(
    drives: &[PhysicalDriveInfo],
    telemetry: &WinpeSystemTelemetry,
    active_drive_idx: Option<u32>,
    bad_lbas: &[(u64, f64, u32)],
) -> String {
    let mut lines = Vec::new();
    lines.push("======================================================================".to_string());
    lines.push("  Disk Bad Sector Scanner v5.1.0 - WinPE Offline Diagnostic Report".to_string());
    lines.push("======================================================================".to_string());
    lines.push(format!(
        "Timestamp(Unix): {} | Mode: {} | SystemDrive: {} | Firmware: {}",
        unix_timestamp_sec(),
        if telemetry.in_winpe { "WinPE Offline" } else { "Windows Desktop" },
        telemetry.system_drive,
        telemetry.firmware_mode
    ));
    lines.push(format!(
        "Physical RAM: {} free / {} total ({}% load) | X: Scratch: {} free / {} total",
        crate::smart_db::format_human_bytes(telemetry.avail_ram_bytes),
        crate::smart_db::format_human_bytes(telemetry.total_ram_bytes),
        telemetry.memory_load_pct,
        crate::smart_db::format_human_bytes(telemetry.x_drive_free_bytes),
        crate::smart_db::format_human_bytes(telemetry.x_drive_total_bytes)
    ));
    if !telemetry.offline_windows_letters.is_empty() {
        lines.push(format!(
            "Offline Windows OS Detected: {}",
            telemetry.offline_windows_letters.join(", ")
        ));
    }
    if let Some(ref rec) = telemetry.recommended_output_root {
        lines.push(format!("Recommended Safe Recovery Output: {}", rec));
    }
    lines.push(String::new());
    lines.push("[Mounted Volumes]".to_string());
    for v in &telemetry.volumes {
        let mut flags = Vec::new();
        if v.is_winpe_boot {
            flags.push("WinPE_RAM_BOOT");
        }
        if v.is_offline_windows {
            flags.push("OFFLINE_WINDOWS_OS");
        }
        if v.drive_type == 2 {
            flags.push("REMOVABLE_USB");
        }
        lines.push(format!(
            "  {} [{}] FS={} Disk#={} Free={} / Total={} {}",
            v.letter,
            if v.label.is_empty() { "-" } else { &v.label },
            if v.filesystem.is_empty() { "RAW" } else { &v.filesystem },
            v.drive_index.map(|i| i.to_string()).unwrap_or_else(|| "?".to_string()),
            crate::smart_db::format_human_bytes(v.free_bytes),
            crate::smart_db::format_human_bytes(v.total_bytes),
            flags.join(",")
        ));
    }
    lines.push(String::new());
    lines.push(format!("[Physical Drives ({})]", drives.len()));
    for d in drives {
        if let Some(target_idx) = active_drive_idx {
            if d.drive_index != target_idx {
                continue;
            }
        }
        lines.push(format!(
            "- PhysicalDrive{} | {} | {} | SN:{} | FW:{} | Cap:{} | Sector:{}/{}B",
            d.drive_index,
            d.model,
            d.bus_type,
            d.serial_number,
            d.firmware_rev,
            crate::smart_db::format_human_bytes(d.total_capacity_bytes),
            d.sector_size,
            d.physical_sector_size
        ));
        lines.push(format!(
            "  Health: {} ({:.1}%) | Temp: {}C | POH: {}h | Realloc(05): {} | Pending(C5): {} | Uncorr(C6): {} | WriteLock: {} ({})",
            d.health_grade,
            d.health_score,
            d.temperature_celsius,
            d.power_on_hours,
            d.reallocated_sectors,
            d.pending_sectors,
            d.uncorrectable_errors,
            d.write_protected,
            d.write_protect_reason
        ));
        if !d.smart_entries.is_empty() {
            lines.push("  SMART Attributes:".to_string());
            for s in &d.smart_entries {
                lines.push(format!(
                    "    {} {} | Cur:{} Worst:{} Thr:{} | {} [Status:{}]",
                    s.id_hex, s.display_name, s.current, s.worst, s.threshold, s.decoded_text, s.health_status
                ));
            }
        }
    }
    if !bad_lbas.is_empty() {
        lines.push(String::new());
        lines.push(format!("[Slow / Bad LBA Findings ({})]", bad_lbas.len()));
        for (lba, lat, st) in bad_lbas.iter().take(500) {
            lines.push(format!("  LBA {} | {:.2} ms | status_code={}", lba, lat, st));
        }
    }
    lines.join("\r\n")
}

pub fn build_bad_lba_csv(bad_lbas: &[(u64, f64, u32)], sector_size: u32) -> String {
    let mut out = String::from("lba,byte_offset,latency_ms,status_code,severity\r\n");
    let ss = sector_size.max(512) as u64;
    for (lba, lat, st) in bad_lbas {
        let sev = match *st {
            4 | 5 => "BAD_CRITICAL",
            3 => "SLOW",
            _ => "WARN",
        };
        out.push_str(&format!(
            "{},{},{:.2},{},{}\r\n",
            lba,
            lba.saturating_mul(ss),
            lat,
            st,
            sev
        ));
    }
    out
}

pub fn launch_winpe_system_tool(tool: &str) -> Result<String, String> {
    if !is_winpe_environment() {
        return Err("WinPE 오프라인 복구 환경에서만 내장 유틸리티 실행이 허용됩니다.".to_string());
    }
    let normalized = tool.trim().to_ascii_lowercase();
    let exe = match normalized.as_str() {
        "cmd" => "cmd.exe",
        "diskpart" => "diskpart.exe",
        "notepad" => "notepad.exe",
        _ => return Err(format!("지원하지 않는 WinPE 유틸리티 요청입니다: {}", tool)),
    };
    #[cfg(windows)]
    {
        std::process::Command::new(exe)
            .spawn()
            .map_err(|e| format!("{} 실행 실패: {}", exe, e))?;
        Ok(format!("WinPE 도구 실행됨: {}", exe))
    }
    #[cfg(not(windows))]
    {
        let _ = exe;
        Err("Windows 환경에서만 실행 가능합니다.".to_string())
    }
}

pub fn execute_winpe_power_action(action: &str) -> Result<String, String> {
    if !is_winpe_environment() {
        return Err("WinPE 오프라인 복구 환경에서만 WinPE 전원 제어(wpeutil)가 허용됩니다.".to_string());
    }
    let arg = match action.trim().to_ascii_lowercase().as_str() {
        "reboot" => "reboot",
        "shutdown" => "shutdown",
        _ => return Err(format!("허용되지 않은 전원 동작: {}", action)),
    };
    #[cfg(windows)]
    {
        std::process::Command::new("wpeutil")
            .arg(arg)
            .spawn()
            .map_err(|e| format!("wpeutil {} 실행 실패: {}", arg, e))?;
        Ok(format!("WinPE 전원 동작 요청됨: wpeutil {}", arg))
    }
    #[cfg(not(windows))]
    {
        let _ = arg;
        Err("Windows PE 환경에서만 실행 가능합니다.".to_string())
    }
}

/// FAT32 single-file maximum size limit (4 GiB - 1 byte).
pub const FAT32_MAX_SINGLE_FILE_BYTES: u64 = 4_294_967_295;

pub fn find_volume_for_path<'a>(
    output_path: &Path,
    volumes: &'a [VolumeMapping],
) -> Option<&'a VolumeMapping> {
    let abs_out = fs::canonicalize(output_path).unwrap_or_else(|_| output_path.to_path_buf());
    let out_letter = extract_windows_drive_letter(&abs_out)?;
    volumes
        .iter()
        .find(|v| v.letter.eq_ignore_ascii_case(&out_letter))
}

/// Guards against FAT / FAT32 single-file 4 GiB - 1 limits before multi-hour cloning or large artifact extraction.
pub fn check_fat32_4gb_file_limit(
    output_path: &Path,
    volumes: &[VolumeMapping],
    estimated_bytes: u64,
) -> Option<String> {
    if estimated_bytes <= FAT32_MAX_SINGLE_FILE_BYTES {
        return None;
    }
    let vol = find_volume_for_path(output_path, volumes)?;
    let fs_upper = vol.filesystem.trim().to_ascii_uppercase();
    let is_fat32_family = matches!(fs_upper.as_str(), "FAT32" | "FAT" | "FAT16" | "FAT12");
    if !is_fat32_family {
        return None;
    }
    let est_gb = (estimated_bytes as f64) / (1024.0 * 1024.0 * 1024.0);
    Some(format!(
        "FAT32 4 GiB 한계 차단: 출력 대상 볼륨({} · {})은 단일 파일 최대 4 GiB(4,294,967,295 bytes)까지만 저장할 수 있습니다. 현재 예상 파일 크기({:.2} GiB)는 4 GiB 지점에서 실패하므로 대상 USB/디스크를 exFAT 또는 NTFS로 사용하거나 LBA 복제 구간을 4 GiB 미만(8,388,607 섹터 이하)으로 분할하세요.",
        vol.letter, fs_upper, est_gb
    ))
}

/// Loads a storage/RAID/VMD/network `.inf` driver dynamically inside WinPE via `drvload.exe`.
pub fn install_winpe_inf_driver(inf_path: &Path) -> Result<String, String> {
    if !is_winpe_environment() {
        return Err("WinPE 오프라인 복구 환경에서만 런타임 드라이버(drvload .inf) 로드가 허용됩니다.".to_string());
    }
    let ext_ok = inf_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("inf"))
        .unwrap_or(false);
    if !ext_ok {
        return Err(format!(
            "유효한 .inf 드라이버 파일이 아닙니다: {}",
            inf_path.display()
        ));
    }
    if !inf_path.is_file() {
        return Err(format!(
            "지정한 .inf 드라이버 파일을 찾을 수 없습니다: {}",
            inf_path.display()
        ));
    }
    #[cfg(windows)]
    {
        let out = std::process::Command::new("drvload")
            .arg(inf_path)
            .output()
            .map_err(|e| format!("drvload 실행 실패: {}", e))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if out.status.success() {
            let detail = if !stdout.is_empty() { stdout } else { "성공".to_string() };
            Ok(format!("드라이버 로드 완료 ({}): {}", inf_path.display(), detail))
        } else {
            let err_txt = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("exit code {:?}", out.status.code())
            };
            Err(format!("drvload 드라이버 로드 실패: {}", err_txt))
        }
    }
    #[cfg(not(windows))]
    {
        Err("Windows WinPE 환경에서만 drvload.exe를 실행할 수 있습니다.".to_string())
    }
}

/// Launches the sibling Full WebView2 UI or Ultra-Light WinPE Lite executable sitting beside current_exe.
pub fn launch_companion_winpe_executable(exe_filename: &str) -> Result<String, String> {
    let allowed = matches!(
        exe_filename,
        "DiskBadSectorScanner_WinPE.exe" | "DiskBadSectorScanner_WinPE_Lite.exe"
    );
    if !allowed {
        return Err(format!("허용되지 않은 동반 실행 파일입니다: {}", exe_filename));
    }
    let cur_exe = std::env::current_exe().map_err(|e| format!("현재 실행 경로 조회 실패: {}", e))?;
    let exe_dir = cur_exe
        .parent()
        .ok_or_else(|| "실행 디렉터리를 확인할 수 없습니다.".to_string())?;
    let target = exe_dir.join(exe_filename);
    if !target.is_file() {
        return Err(format!(
            "동일 폴더에 '{}' 파일이 없습니다 ({}).",
            exe_filename,
            exe_dir.display()
        ));
    }
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new(&target);
        cmd.env("DISK_SENTINEL_FORCE_WINPE", "1");
        if exe_filename == "DiskBadSectorScanner_WinPE.exe" {
            let rt_dir = exe_dir.join("WebView2Runtime");
            let rt_alt = exe_dir.join("WebView2FixedRuntime");
            if rt_dir.join("msedgewebview2.exe").is_file() {
                cmd.env("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", rt_dir);
            } else if rt_alt.join("msedgewebview2.exe").is_file() {
                cmd.env("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", rt_alt);
            } else {
                return Err("동반 WebView2Runtime 폴더(msedgewebview2.exe)가 없어 Full UI를 시작할 수 없습니다.".to_string());
            }
            let data_dir = exe_dir.join("WebView2Data");
            if fs::create_dir_all(&data_dir).is_ok() {
                cmd.env("WEBVIEW2_USER_DATA_FOLDER", data_dir);
            }
            cmd.env(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                "--no-sandbox --disable-gpu-sandbox --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --disable-dev-shm-usage --disable-background-networking --no-first-run --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
            );
        }
        cmd.spawn()
            .map_err(|e| format!("{} 실행 실패: {}", exe_filename, e))?;
        Ok(format!("동반 WinPE 앱 실행됨: {}", exe_filename))
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("Windows 환경에서만 실행 가능합니다.".to_string())
    }
}

/// Queries Win32 `IOCTL_DISK_GET_DISK_ATTRIBUTES` returning `(is_offline, is_readonly)`.
pub fn query_physical_disk_attributes(drive_index: u32) -> (bool, bool) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        use windows_sys::Win32::System::IO::DeviceIoControl;

        const IOCTL_DISK_GET_DISK_ATTRIBUTES_RAW: u32 = 0x0007_00F0;
        const DISK_ATTRIBUTE_OFFLINE: u64 = 0x1;
        const DISK_ATTRIBUTE_READ_ONLY: u64 = 0x2;
        #[repr(C)]
        struct GetDiskAttributes {
            version: u32,
            reserved1: u32,
            attributes: u64,
        }

        let dev_w: Vec<u16> = format!("\\\\.\\PhysicalDrive{}\0", drive_index)
            .encode_utf16()
            .collect();
        unsafe {
            let h = CreateFileW(
                dev_w.as_ptr(),
                0x8000_0000, // GENERIC_READ
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                0,
            );
            if h == INVALID_HANDLE_VALUE || h == 0 {
                return (false, false);
            }
            let mut out = GetDiskAttributes {
                version: std::mem::size_of::<GetDiskAttributes>() as u32,
                reserved1: 0,
                attributes: 0,
            };
            let mut ret: u32 = 0;
            let ok = DeviceIoControl(
                h,
                IOCTL_DISK_GET_DISK_ATTRIBUTES_RAW,
                std::ptr::null(),
                0,
                &mut out as *mut _ as _,
                std::mem::size_of::<GetDiskAttributes>() as u32,
                &mut ret,
                std::ptr::null_mut(),
            );
            CloseHandle(h);
            if ok != 0 {
                return (
                    (out.attributes & DISK_ATTRIBUTE_OFFLINE) != 0,
                    (out.attributes & DISK_ATTRIBUTE_READ_ONLY) != 0,
                );
            }
            (false, false)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = drive_index;
        (false, false)
    }
}

/// Safely adjusts Win32 `Offline` / `Read-Only` disk attributes in WinPE (`IOCTL_DISK_SET_DISK_ATTRIBUTES`).
pub fn set_physical_disk_attributes(
    drive_index: u32,
    set_online: Option<bool>,
    set_readonly: Option<bool>,
) -> Result<String, String> {
    if !is_winpe_environment() {
        return Err("물리 디스크 온라인/읽기전용 속성 제어는 WinPE 오프라인 환경에서만 허용됩니다.".to_string());
    }
    if set_online.is_none() && set_readonly.is_none() {
        return Err("변경할 디스크 속성이 지정되지 않았습니다.".to_string());
    }
    let volumes = get_volume_mappings();
    let (is_protected, protect_reason) =
        is_protected_boot_or_source_drive(drive_index, &volumes, true);
    if is_protected && set_online == Some(false) {
        return Err(format!(
            "안전 차단: PhysicalDrive{}는 현재 WinPE 부팅 볼륨을 포함하므로 오프라인 전환이 차단되었습니다. ({})",
            drive_index, protect_reason
        ));
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        use windows_sys::Win32::System::IO::DeviceIoControl;

        const IOCTL_DISK_SET_DISK_ATTRIBUTES_RAW: u32 = 0x0007_C0F4;
        const IOCTL_DISK_UPDATE_PROPERTIES_RAW: u32 = 0x0007_0140;
        const DISK_ATTRIBUTE_OFFLINE: u64 = 0x1;
        const DISK_ATTRIBUTE_READ_ONLY: u64 = 0x2;

        #[repr(C)]
        struct SetDiskAttributes {
            version: u32,
            persist: u8,
            reserved1: [u8; 3],
            attributes: u64,
            attributes_mask: u64,
            reserved2: [u32; 4],
        }

        let mut attrs = 0u64;
        let mut mask = 0u64;
        if let Some(online) = set_online {
            mask |= DISK_ATTRIBUTE_OFFLINE;
            if !online {
                attrs |= DISK_ATTRIBUTE_OFFLINE;
            }
        }
        if let Some(ro) = set_readonly {
            mask |= DISK_ATTRIBUTE_READ_ONLY;
            if ro {
                attrs |= DISK_ATTRIBUTE_READ_ONLY;
            }
        }

        let dev_w: Vec<u16> = format!("\\\\.\\PhysicalDrive{}\0", drive_index)
            .encode_utf16()
            .collect();
        unsafe {
            let h = CreateFileW(
                dev_w.as_ptr(),
                0xC000_0000, // GENERIC_READ | GENERIC_WRITE
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                0,
            );
            if h == INVALID_HANDLE_VALUE || h == 0 {
                return Err(format!(
                    "PhysicalDrive{} 제어 핸들 열기 실패 (Win32 Error {})",
                    drive_index,
                    GetLastError()
                ));
            }
            let req = SetDiskAttributes {
                version: std::mem::size_of::<SetDiskAttributes>() as u32,
                persist: 0,
                reserved1: [0; 3],
                attributes: attrs,
                attributes_mask: mask,
                reserved2: [0; 4],
            };
            let mut ret: u32 = 0;
            let ok = DeviceIoControl(
                h,
                IOCTL_DISK_SET_DISK_ATTRIBUTES_RAW,
                &req as *const _ as _,
                std::mem::size_of::<SetDiskAttributes>() as u32,
                std::ptr::null_mut(),
                0,
                &mut ret,
                std::ptr::null_mut(),
            );
            if ok != 0 {
                let _ = DeviceIoControl(
                    h,
                    IOCTL_DISK_UPDATE_PROPERTIES_RAW,
                    std::ptr::null(),
                    0,
                    std::ptr::null_mut(),
                    0,
                    &mut ret,
                    std::ptr::null_mut(),
                );
                CloseHandle(h);
                Ok(format!(
                    "PhysicalDrive{} 커널 속성 적용 완료 (Online={:?}, ReadOnly={:?})",
                    drive_index, set_online, set_readonly
                ))
            } else {
                let err = GetLastError();
                CloseHandle(h);
                Err(format!(
                    "PhysicalDrive{} 속성 변경 실패 (Win32 Error {})",
                    drive_index, err
                ))
            }
        }
    }
    #[cfg(not(windows))]
    {
        Err("Windows 환경에서만 물리 디스크 속성을 제어할 수 있습니다.".to_string())
    }
}

/// Persists diagnostic summary text + optional Bad LBA CSV into `<dest_dir>\_logs\` outside RAM-disk X:.
pub fn save_winpe_diagnostic_bundle(
    dest_dir: &Path,
    report_text: &str,
    bad_lba_csv: Option<&str>,
) -> Result<PathBuf, String> {
    if dest_dir.as_os_str().is_empty() {
        return Err("로그를 저장할 대상 폴더가 비어 있습니다.".to_string());
    }
    if is_winpe_environment() {
        let telemetry = collect_winpe_system_telemetry(None);
        let est = report_text.len() as u64 + bad_lba_csv.map(|s| s.len() as u64).unwrap_or(0);
        if let Some(warn_msg) = check_winpe_ramdisk_write_risk(
            dest_dir,
            true,
            &telemetry.system_drive,
            telemetry.x_drive_free_bytes,
            est,
        ) {
            if warn_msg.contains("차단") {
                return Err(warn_msg);
            }
        }
    }
    let log_dir = dest_dir.join("_logs");
    fs::create_dir_all(&log_dir).map_err(|e| format!("로그 폴더 생성 실패: {}", e))?;
    let ts = unix_timestamp_sec();
    let txt_path = log_dir.join(format!("winpe_diag_{}.txt", ts));
    fs::write(&txt_path, report_text.as_bytes())
        .map_err(|e| format!("진단 리포트 저장 실패: {}", e))?;
    if let Some(csv) = bad_lba_csv {
        if !csv.trim().is_empty() {
            let csv_path = log_dir.join(format!("bad_lbas_{}.csv", ts));
            fs::write(&csv_path, csv.as_bytes())
                .map_err(|e| format!("불량 LBA CSV 저장 실패: {}", e))?;
        }
    }
    Ok(txt_path)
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
                let mut f = File::open(p)
                    .map_err(|e| format!("이미지 파일 열기 실패 ({}): {}", p.display(), e))?;
                let len = f
                    .metadata()
                    .map_err(|e| format!("이미지 메타데이터 조회 실패: {}", e))?
                    .len();
                let mut detected_sec = 512u32;
                if len >= 4608 {
                    let mut sig512 = [0u8; 8];
                    let has_gpt_512 = f.seek(SeekFrom::Start(512)).is_ok()
                        && f.read_exact(&mut sig512).is_ok()
                        && &sig512 == b"EFI PART";
                    if !has_gpt_512 {
                        let mut sig4096 = [0u8; 8];
                        if f.seek(SeekFrom::Start(4096)).is_ok()
                            && f.read_exact(&mut sig4096).is_ok()
                            && &sig4096 == b"EFI PART"
                        {
                            detected_sec = 4096;
                        }
                    }
                    let _ = f.seek(SeekFrom::Start(0));
                }
                Ok(Self {
                    target: MediaTarget::ImageFile(p.clone()),
                    sector_size: detected_sec,
                    total_bytes: len,
                    drive_handle: std::ptr::null_mut(),
                    file: Some(f),
                    overlays: Vec::new(),
                })
            }
        }
    }

    pub fn set_sector_size(&mut self, ss: u32) {
        if matches!(self.target, MediaTarget::ImageFile(_)) && (ss == 512 || ss == 4096) {
            self.sector_size = ss;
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
                    offsets.push(rel_lba.saturating_mul(ss));
                }
            }
        }
    }
    if let Ok(gpt_hdr) = media.read_raw_bytes(ss, 512) {
        if gpt_hdr.len() >= 92 && &gpt_hdr[0..8] == b"EFI PART" {
            let entry_lba = r_u64_le(&gpt_hdr, 72);
            let num_entries = r_u32_le(&gpt_hdr, 80).min(128);
            let entry_sz = (r_u32_le(&gpt_hdr, 84) as usize).clamp(128, 4096);
            let arr_len = (num_entries as usize).saturating_mul(entry_sz);
            if let Ok(arr) = media.read_raw_bytes(entry_lba.saturating_mul(ss), arr_len)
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
                            offsets.push(start_lba.saturating_mul(ss));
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
        return Some(("XFS".to_string(), "XFS".to_string(), bsize.saturating_mul(dblocks)));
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
            if let Ok(vbr) = media.read_raw_bytes(start_lba.saturating_mul(ss), 2048) {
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
            let entry_sz = (r_u32_le(&hdr, 84) as usize).clamp(128, 4096);
            let stored_ecrc = r_u32_le(&hdr, 88);

            let arr_bytes_len = (num_entries as usize).saturating_mul(entry_sz);
            if let Ok(arr) = media.read_raw_bytes(entries_lba.saturating_mul(ss), arr_bytes_len) {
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
                    if let Ok(vbr) = media.read_raw_bytes(first_lba.saturating_mul(ss), 2048) {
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
                    let entry_sz = (r_u32_le(&bhdr, 84) as usize).clamp(128, 4096);
                    let b_arr_len = (num_entries as usize).saturating_mul(entry_sz);
                    if let Ok(arr) =
                        media.read_raw_bytes(b_entries_lba.saturating_mul(ss), b_arr_len)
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
        if let Ok(sec) = media.read_raw_bytes(plba.saturating_mul(ss), 2048) {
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
    let entry_sz = (r_u32_le(&hdr, 84) as usize).clamp(128, 4096);
    let arr_len = (num_entries as usize).saturating_mul(entry_sz);
    let arr = media.read_raw_bytes(entries_lba.saturating_mul(ss as u64), arr_len)?;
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
// 6. Full Deleted File Discovery (NTFS / FAT32 / exFAT / ext4 + Journals),
//    28-Signature Carver, LBA Reverse Tracer & Fault-Tolerant Extraction
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanDepthMode {
    Standard,
    Deep,
    Full,
}

impl ScanDepthMode {
    pub fn label(&self) -> &'static str {
        match self {
            ScanDepthMode::Standard => "Standard (빠른 정밀)",
            ScanDepthMode::Deep => "Deep (심층 저널/슬랙)",
            ScanDepthMode::Full => "Full (전체 MFT/섹터)",
        }
    }

    pub fn mft_limit(&self) -> usize {
        match self {
            ScanDepthMode::Standard => 16_384,
            ScanDepthMode::Deep => 131_072,
            ScanDepthMode::Full => 1_048_576,
        }
    }

    pub fn fat_dir_limit(&self) -> usize {
        match self {
            ScanDepthMode::Standard => 128,
            ScanDepthMode::Deep => 1_024,
            ScanDepthMode::Full => 8_192,
        }
    }

    pub fn ext4_group_limit(&self) -> usize {
        match self {
            ScanDepthMode::Standard => 4,
            ScanDepthMode::Deep => 16,
            ScanDepthMode::Full => 64,
        }
    }

    pub fn carve_max_results(&self) -> usize {
        match self {
            ScanDepthMode::Standard => 1_500,
            ScanDepthMode::Deep => 5_000,
            ScanDepthMode::Full => 20_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryScanMode {
    FilesystemAndJournal,
    RawCarving,
    Combined,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactSourceKind {
    NtfsMft,
    NtfsMftMirror,
    NtfsIndexSlack,
    NtfsJournal,
    NtfsRecycleBin,
    Fat32Deleted,
    ExfatDeleted,
    Ext4Deleted,
    Ext4Journal,
    ActiveFilesystem,
    SignatureCarve,
}

impl ArtifactSourceKind {
    pub fn short_label(&self) -> &'static str {
        match self {
            ArtifactSourceKind::NtfsMft => "MFT",
            ArtifactSourceKind::NtfsMftMirror => "MFTMirr",
            ArtifactSourceKind::NtfsIndexSlack => "$I30",
            ArtifactSourceKind::NtfsJournal => "$UsnJrnl",
            ArtifactSourceKind::NtfsRecycleBin => "RecycleBin",
            ArtifactSourceKind::Fat32Deleted => "FAT32-0xE5",
            ArtifactSourceKind::ExfatDeleted => "exFAT-Del",
            ArtifactSourceKind::Ext4Deleted => "ext4-Inode",
            ArtifactSourceKind::Ext4Journal => "JBD2",
            ArtifactSourceKind::ActiveFilesystem => "Active-FS",
            ArtifactSourceKind::SignatureCarve => "RAW-Carve",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CollisionStatus {
    Intact,
    PartiallyOverwritten,
    HeavilyOverwritten,
    CarvedUnallocated,
    EncryptedLocked,
    Unknown,
}

impl CollisionStatus {
    pub fn label(&self) -> &'static str {
        match self {
            CollisionStatus::Intact => "완전 보존 (충돌 없음)",
            CollisionStatus::PartiallyOverwritten => "부분 덮어쓰기 가능",
            CollisionStatus::HeavilyOverwritten => "높은 덮어쓰기 위험",
            CollisionStatus::CarvedUnallocated => "RAW 시그니처 추출",
            CollisionStatus::EncryptedLocked => "암호화 잠금 (해제 필요)",
            CollisionStatus::Unknown => "클러스터 상태 미상",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValidationStatus {
    VerifiedValid,
    PartialHeaderOnly,
    CorruptFooter,
    ZeroFilled,
    Unverified,
}

impl ValidationStatus {
    pub fn label(&self) -> &'static str {
        match self {
            ValidationStatus::VerifiedValid => "구조 검증 완료",
            ValidationStatus::PartialHeaderOnly => "헤더만 일치",
            ValidationStatus::CorruptFooter => "EOF/푸터 누락",
            ValidationStatus::ZeroFilled => "0x00 빈 블록",
            ValidationStatus::Unverified => "FS 메타 직독",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactCategory {
    All,
    Documents,
    Images,
    VideoAudio,
    Archives,
    DatabaseExec,
    SystemOther,
}

impl ArtifactCategory {
    pub fn label(&self) -> &'static str {
        match self {
            ArtifactCategory::All => "전체",
            ArtifactCategory::Documents => "문서 (PDF/Office)",
            ArtifactCategory::Images => "이미지/RAW",
            ArtifactCategory::VideoAudio => "영상/오디오",
            ArtifactCategory::Archives => "압축 (ZIP/RAR/7Z)",
            ArtifactCategory::DatabaseExec => "DB/실행 (SQLite/EXE)",
            ArtifactCategory::SystemOther => "시스템/기타",
        }
    }
}

pub fn classify_extension_category(ext: &str) -> ArtifactCategory {
    match ext.to_ascii_uppercase().as_str() {
        "PDF" | "DOC" | "DOCX" | "XLS" | "XLSX" | "PPT" | "PPTX" | "TXT" | "CSV" | "XML"
        | "HTML" | "HTM" | "RTF" | "HWP" | "HWPX" | "MD" | "JSON" => ArtifactCategory::Documents,
        "JPG" | "JPEG" | "PNG" | "GIF" | "BMP" | "WEBP" | "PSD" | "TIF" | "TIFF" | "CR2"
        | "NEF" | "ARW" | "DNG" | "SVG" | "ICO" => ArtifactCategory::Images,
        "MP4" | "MOV" | "AVI" | "MKV" | "WEBM" | "WAV" | "MP3" | "FLAC" | "OGG" | "M4A" => {
            ArtifactCategory::VideoAudio
        }
        "ZIP" | "RAR" | "7Z" | "GZ" | "XZ" | "TAR" | "ISO" | "CAB" => ArtifactCategory::Archives,
        "SQLITE" | "DB" | "MDB" | "EXE" | "DLL" | "ELF" | "SYS" => ArtifactCategory::DatabaseExec,
        _ => ArtifactCategory::SystemOther,
    }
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
    pub full_path: String,
    pub extension: String,
    pub category: ArtifactCategory,
    pub filesystem: String,
    pub source_kind: ArtifactSourceKind,
    pub size_bytes: u64,
    pub start_lba: u64,
    pub confidence: u32,
    pub collision_status: CollisionStatus,
    pub collision_pct: u8,
    pub conflict_hint: String,
    pub validation_status: ValidationStatus,
    pub deleted_timestamp: String,
    pub original_name_source: String,
    pub crc32_hex: String,
    pub entropy: f64,
    pub is_active: bool,
    pub note: String,
    pub extent: RecoveryDataExtent,
}

#[derive(Debug, Clone)]
pub struct RecoveryScanOptions {
    pub depth: ScanDepthMode,
    pub mode: RecoveryScanMode,
    pub include_live_active: bool,
    pub partition_offset_bytes: Option<u64>,
    pub carve_start_lba: u64,
    pub carve_sector_count: u64,
    pub max_results: usize,
}

impl Default for RecoveryScanOptions {
    fn default() -> Self {
        Self {
            depth: ScanDepthMode::Standard,
            mode: RecoveryScanMode::Combined,
            include_live_active: false,
            partition_offset_bytes: None,
            carve_start_lba: 0,
            carve_sector_count: 0,
            max_results: 4_000,
        }
    }
}

#[derive(Debug, Clone)]
pub struct RecoveryProgressUpdate {
    pub stage: String,
    pub percent: f32,
    pub found_count: usize,
}

#[derive(Debug, Clone)]
pub struct ExtractionReport {
    pub out_path: PathBuf,
    pub bytes_written: u64,
    pub zero_padded_sectors: u64,
    pub validation_status: ValidationStatus,
    pub crc32_hex: String,
}

#[derive(Debug, Clone)]
pub struct LbaTraceHit {
    pub filename: String,
    pub full_path: String,
    pub filesystem: String,
    pub status_label: String,
    pub file_size: u64,
    pub start_lba: u64,
    pub extent_summary: String,
    pub inode_or_record: u64,
}

#[derive(Debug, Clone)]
pub struct CarveInspectionHit {
    pub signature_name: String,
    pub extension: String,
    pub category: ArtifactCategory,
    pub offset_bytes: usize,
    pub estimated_size: usize,
    pub footer_detected: bool,
    pub is_zero_filled: bool,
    pub confidence: u32,
    pub shannon_entropy: f64,
    pub crc32_hex: String,
    pub embedded_title: String,
    pub validation_status: ValidationStatus,
}

#[derive(Debug, Clone)]
pub struct ArtifactPreviewData {
    pub hex_lines: String,
    pub text_snippet: String,
    pub metadata_summary: String,
    pub shannon_entropy: f64,
    pub crc32_hex: String,
    pub validation_status: ValidationStatus,
}

pub fn compute_shannon_entropy(data: &[u8]) -> f64 {
    if data.is_empty() {
        return 0.0;
    }
    let mut counts = [0u64; 256];
    for &b in data {
        counts[b as usize] += 1;
    }
    let n = data.len() as f64;
    let mut ent = 0.0f64;
    for &c in &counts {
        if c > 0 {
            let p = (c as f64) / n;
            ent -= p * p.log2();
        }
    }
    ent
}

fn days_to_ymd(days_since_1970: i64) -> (i32, u32, u32) {
    // Civil calendar conversion (Howard Hinnant algorithm)
    let z = days_since_1970 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    (y as i32, m as u32, d as u32)
}

fn format_unix_secs(unix_secs: i64) -> String {
    if unix_secs <= 0 || unix_secs > 4_102_444_800 {
        return String::new();
    }
    let days = unix_secs.div_euclid(86_400);
    let rem = unix_secs.rem_euclid(86_400);
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let (y, m, d) = days_to_ymd(days);
    format!("{:04}-{:02}-{:02} {:02}:{:02}", y, m, d, hour, min)
}

fn decode_ntfs_filetime_str(ft: u64) -> String {
    const WIN_TO_UNIX_100NS: u64 = 116_444_736_000_000_000;
    if ft <= WIN_TO_UNIX_100NS {
        return String::new();
    }
    let unix_secs = ((ft - WIN_TO_UNIX_100NS) / 10_000_000) as i64;
    format_unix_secs(unix_secs)
}

fn decode_fat_dos_datetime(date_u16: u16, time_u16: u16) -> String {
    if date_u16 == 0 {
        return String::new();
    }
    let year = 1980 + ((date_u16 >> 9) & 0x7F);
    let month = ((date_u16 >> 5) & 0x0F).clamp(1, 12);
    let day = (date_u16 & 0x1F).clamp(1, 31);
    let hour = ((time_u16 >> 11) & 0x1F).min(23);
    let min = ((time_u16 >> 5) & 0x3F).min(59);
    format!("{:04}-{:02}-{:02} {:02}:{:02}", year, month, day, hour, min)
}

fn decode_exfat_datetime(ts_u32: u32) -> String {
    if ts_u32 == 0 {
        return String::new();
    }
    let date_part = (ts_u32 >> 16) as u16;
    let time_part = (ts_u32 & 0xFFFF) as u16;
    decode_fat_dos_datetime(date_part, time_part)
}

pub fn sanitize_filename_win(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if (c as u32) < 32 => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    let base_name = if trimmed.is_empty() {
        "recovered_file"
    } else {
        trimmed
    };
    let stem = base_name.split('.').next().unwrap_or(base_name);
    let upper = stem.to_ascii_uppercase();
    let is_reserved = matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if is_reserved {
        format!("_{}", base_name)
    } else {
        base_name.to_string()
    }
}

pub fn sanitize_rel_path_win(full_path: &str, fallback_name: &str) -> PathBuf {
    let mut rel = PathBuf::new();
    let mut parts: Vec<String> = Vec::new();
    for raw_seg in full_path.split(|c| c == '\\' || c == '/') {
        let s = raw_seg.trim();
        if s.is_empty() || s == "." || s == ".." {
            continue;
        }
        if s.len() == 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.as_bytes()[1] == b':' {
            continue;
        }
        parts.push(sanitize_filename_win(s));
    }
    if parts.is_empty() {
        rel.push(sanitize_filename_win(fallback_name));
    } else {
        for p in parts {
            rel.push(p);
        }
    }
    rel
}

fn fat_sfn_checksum(sfn11: &[u8]) -> u8 {
    let mut sum = 0u8;
    for &b in sfn11.iter().take(11) {
        sum = sum.rotate_right(1).wrapping_add(b);
    }
    sum
}

fn extract_ext_upper(name: &str) -> String {
    name.rsplit('.')
        .next()
        .filter(|e| !e.is_empty() && e.len() <= 10 && *e != name)
        .unwrap_or("")
        .to_ascii_uppercase()
}

fn apply_ntfs_usa_fixup(record: &mut [u8], sector_size: usize) -> bool {
    apply_ntfs_usa_fixup_magic(record, sector_size, b"FILE")
}

fn apply_ntfs_usa_fixup_magic(record: &mut [u8], sector_size: usize, magic: &[u8; 4]) -> bool {
    if record.len() < 48 || &record[0..4] != magic {
        return false;
    }
    let usa_off = r_u16_le(record, 4) as usize;
    let usa_cnt = r_u16_le(record, 6) as usize;
    if usa_cnt < 2 || usa_off + usa_cnt * 2 > record.len() {
        return false;
    }
    let usn = [record[usa_off], record[usa_off + 1]];
    let sec = sector_size.max(512);
    for i in 1..usa_cnt {
        let sec_end = i * sec;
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

#[inline]
fn ntfs_bitmap_is_cluster_allocated(bitmap: &[u8], lcn: u64) -> Option<bool> {
    let byte_idx = (lcn / 8) as usize;
    if byte_idx >= bitmap.len() {
        return None;
    }
    let bit = (lcn % 8) as u8;
    Some((bitmap[byte_idx] & (1u8 << bit)) != 0)
}

fn evaluate_ntfs_collision(
    bitmap: &[u8],
    runs: &[(i64, u64)],
) -> (CollisionStatus, u8, String) {
    if bitmap.is_empty() {
        return (
            CollisionStatus::Unknown,
            0,
            "$Bitmap 미확인".to_string(),
        );
    }
    let mut total_clus = 0u64;
    let mut alloc_clus = 0u64;
    let mut checked_any = false;
    for &(lcn, clen) in runs {
        if lcn < 0 {
            continue;
        }
        let sample_cap = clen.min(4096);
        for c in 0..sample_cap {
            if let Some(used) = ntfs_bitmap_is_cluster_allocated(bitmap, (lcn as u64) + c) {
                checked_any = true;
                total_clus += 1;
                if used {
                    alloc_clus += 1;
                }
            } else {
                break;
            }
        }
    }
    if !checked_any || total_clus == 0 {
        return (
            CollisionStatus::Unknown,
            0,
            "클러스터 비트맵 범위 외".to_string(),
        );
    }
    let pct = ((alloc_clus * 100) / total_clus).min(100) as u8;
    if pct == 0 {
        (
            CollisionStatus::Intact,
            0,
            "비할당 클러스터 (100% 보존)".to_string(),
        )
    } else if pct < 50 {
        (
            CollisionStatus::PartiallyOverwritten,
            pct,
            format!("전체 클러스터 중 {}% 재할당 감지", pct),
        )
    } else {
        (
            CollisionStatus::HeavilyOverwritten,
            pct,
            format!("전체 클러스터 중 {}% 덮어쓰기됨", pct),
        )
    }
}

fn evaluate_cluster_set_collision(
    active_clusters: &HashSet<u64>,
    clusters: &[u64],
) -> (CollisionStatus, u8, String) {
    if active_clusters.is_empty() || clusters.is_empty() {
        return (CollisionStatus::Unknown, 0, String::new());
    }
    let mut hits = 0usize;
    for &c in clusters {
        if active_clusters.contains(&c) {
            hits += 1;
        }
    }
    let pct = ((hits * 100) / clusters.len()).min(100) as u8;
    if pct == 0 {
        (
            CollisionStatus::Intact,
            0,
            "비할당 클러스터 (충돌 없음)".to_string(),
        )
    } else if pct < 50 {
        (
            CollisionStatus::PartiallyOverwritten,
            pct,
            format!("활성 클러스터와 {}% 충돌", pct),
        )
    } else {
        (
            CollisionStatus::HeavilyOverwritten,
            pct,
            format!("활성 파일이 {}% 클러스터 점유", pct),
        )
    }
}

fn parse_ntfs_recycle_i_file(buf: &[u8]) -> Option<(u64, u64, String)> {
    // Windows Vista/7 (v1): ver=1, size@8(8), deleted_ft@16(8), UTF-16 path@24
    // Windows 10/11 (v2): ver=2, size@8(8), deleted_ft@16(8), path_chars@24(4), UTF-16 path@28
    if buf.len() < 32 {
        return None;
    }
    let ver = r_u64_le(buf, 0);
    let orig_size = r_u64_le(buf, 8);
    let del_ft = r_u64_le(buf, 16);
    let orig_path = if ver == 2 && buf.len() >= 30 {
        let chars = (r_u32_le(buf, 24) as usize).min((buf.len() - 28) / 2);
        decode_utf16_le(&buf[28..28 + chars * 2])
    } else if ver == 1 && buf.len() >= 28 {
        decode_utf16_le(&buf[24..])
    } else {
        return None;
    };
    let clean = orig_path.trim().to_string();
    if clean.is_empty() {
        return None;
    }
    Some((orig_size, del_ft, clean))
}

fn read_ntfs_attr_bytes(
    media: &mut RawMediaHandle,
    vol_off: u64,
    cluster_bytes: u64,
    rec: &[u8],
    target_attr: u32,
    cap_bytes: usize,
) -> Option<Vec<u8>> {
    let mut aoff = r_u16_le(rec, 20) as usize;
    while aoff + 16 <= rec.len() {
        let atype = r_u32_le(rec, aoff);
        if atype == 0xFFFF_FFFF {
            break;
        }
        let alen = r_u32_le(rec, aoff + 4) as usize;
        if alen < 16 || aoff + alen > rec.len() {
            break;
        }
        if atype == target_attr {
            let non_res = rec[aoff + 8] != 0;
            if !non_res && aoff + 24 <= rec.len() {
                let vlen = r_u32_le(rec, aoff + 16) as usize;
                let voff = r_u16_le(rec, aoff + 20) as usize;
                if aoff + voff + vlen <= aoff + alen {
                    return Some(rec[aoff + voff..aoff + voff + vlen.min(cap_bytes)].to_vec());
                }
            } else if non_res && aoff + 56 <= rec.len() {
                let real_sz = (r_u64_le(rec, aoff + 48) as usize).min(cap_bytes);
                let run_off = r_u16_le(rec, aoff + 32) as usize;
                if aoff + run_off < aoff + alen {
                    let runs = decode_ntfs_data_runs(&rec[aoff + run_off..aoff + alen]);
                    let mut out = Vec::with_capacity(real_sz);
                    for (lcn, clen) in runs {
                        if out.len() >= real_sz {
                            break;
                        }
                        if lcn < 0 {
                            let zeros = ((clen * cluster_bytes) as usize).min(real_sz - out.len());
                            out.resize(out.len() + zeros, 0);
                            continue;
                        }
                        let take = ((clen * cluster_bytes) as usize).min(real_sz - out.len());
                        if let Ok(chunk) = media.read_decrypted_bytes(
                            vol_off + (lcn as u64) * cluster_bytes,
                            take,
                        ) {
                            out.extend_from_slice(&chunk);
                        } else {
                            break;
                        }
                    }
                    if out.len() > real_sz {
                        out.truncate(real_sz);
                    }
                    return Some(out);
                }
            }
        }
        aoff += alen;
    }
    None
}

fn scan_ntfs_index_entries(
    entries_buf: &[u8],
    parent_rec: u64,
    dir_map: &HashMap<u64, (u64, String)>,
    seen_rec_ids: &HashSet<u64>,
    is_slack: bool,
    out_hints: &mut Vec<(u64, u64, String, u64, u64)>, // (mft_rec, parent, full_name, real_size, mtime_ft)
) {
    // Parse standard NTFS Index Entries (and optionally slack region)
    let mut pos = 0usize;
    while pos + 16 <= entries_buf.len() {
        let mft_ref_raw = r_u64_le(entries_buf, pos);
        let mft_rec = mft_ref_raw & 0x0000_FFFF_FFFF_FFFF;
        let ent_len = r_u16_le(entries_buf, pos + 8) as usize;
        let key_len = r_u16_le(entries_buf, pos + 10) as usize;
        let flags = r_u16_le(entries_buf, pos + 12);
        let is_last = (flags & 0x0002) != 0;

        if ent_len >= 16 + 66 && key_len >= 66 && pos + 16 + key_len <= entries_buf.len() {
            let fn_attr = &entries_buf[pos + 16..pos + 16 + key_len];
            let fn_parent = r_u64_le(fn_attr, 0) & 0x0000_FFFF_FFFF_FFFF;
            let fn_mtime = r_u64_le(fn_attr, 16);
            let fn_real_sz = r_u64_le(fn_attr, 48);
            let fn_flags = r_u32_le(fn_attr, 56);
            let nlen = fn_attr[64] as usize;
            let ns = fn_attr[65];
            let is_dir = (fn_flags & 0x1000_0000) != 0;

            if !is_dir && nlen > 0 && 66 + nlen * 2 <= fn_attr.len() && ns != 2 && mft_rec > 15 {
                let name = decode_utf16_le(&fn_attr[66..66 + nlen * 2]);
                if !name.is_empty() && !name.starts_with('$') && (is_slack || !seen_rec_ids.contains(&mft_rec)) {
                    let eff_parent = if fn_parent > 0 { fn_parent } else { parent_rec };
                    let _ = dir_map;
                    out_hints.push((mft_rec, eff_parent, name, fn_real_sz, fn_mtime));
                }
            }
        }

        if ent_len < 16 || pos + ent_len > entries_buf.len() {
            break;
        }
        pos += ent_len;
        if is_last && !is_slack {
            break;
        }
    }
}

fn resolve_ntfs_full_path(
    parent_rec: u64,
    leaf_name: &str,
    dir_map: &HashMap<u64, (u64, String)>,
) -> String {
    let mut chain = Vec::new();
    let mut cur = parent_rec;
    let mut guard = 0usize;
    let mut orphaned = false;
    let mut orphan_anchor = 0u64;
    while cur != 5 && cur != 0 && guard < 32 {
        guard += 1;
        if let Some((next_p, dir_name)) = dir_map.get(&cur) {
            chain.push(dir_name.clone());
            if *next_p == cur {
                break;
            }
            cur = *next_p;
        } else {
            orphaned = true;
            orphan_anchor = cur;
            break;
        }
    }
    chain.reverse();
    let mut full = String::new();
    if orphaned {
        full.push_str(&format!("\\__Orphaned_Dirs\\MFT_{}", orphan_anchor));
    }
    for seg in chain {
        if seg == "." || seg.is_empty() {
            continue;
        }
        full.push('\\');
        full.push_str(&seg);
    }
    full.push('\\');
    full.push_str(leaf_name);
    full
}

struct NtfsParsedEntry {
    rec_num: u64,
    parent_rec: u64,
    name: String,
    is_deleted: bool,
    is_dir: bool,
    mtime_ft: u64,
    size_bytes: u64,
    runs: Vec<(i64, u64)>,
    resident: Option<Vec<u8>>,
    index_root: Option<Vec<u8>>,
    index_alloc_runs: Vec<(i64, u64)>,
    used_mirror: bool,
}

fn scan_ntfs_recovery(
    media: &mut RawMediaHandle,
    vol_off: u64,
    vbr: &[u8],
    opts: &RecoveryScanOptions,
    cancel: &AtomicBool,
    items: &mut Vec<RecoveredArtifactItem>,
) {
    let bps = r_u16_le(vbr, 11).max(512) as u64;
    let raw_spc = vbr[13] as i8;
    let cluster_bytes = if raw_spc < 0 {
        let shift = -(raw_spc as i32);
        if (9..=24).contains(&shift) {
            1u64 << (shift as u32)
        } else {
            bps * 8
        }
    } else {
        bps * (vbr[13] as u64).max(1)
    };
    let mft_lcn = r_u64_le(vbr, 48);
    let mft_mirr_lcn = r_u64_le(vbr, 56);
    let rec_sz_raw = r_i8(vbr, 64);
    let mft_rec_sz = if rec_sz_raw < 0 {
        let shift = -(rec_sz_raw as i32);
        if (9..=16).contains(&shift) {
            1usize << (shift as u32)
        } else {
            1024usize
        }
    } else {
        (rec_sz_raw as usize).max(1) * (cluster_bytes as usize)
    }
    .clamp(512, 4096);

    let mft_rec0_off = vol_off + mft_lcn * cluster_bytes;
    let mut used_mirror = false;
    let mut mft0_opt = media.read_decrypted_bytes(mft_rec0_off, mft_rec_sz).ok();
    if let Some(ref mut buf) = mft0_opt {
        if !apply_ntfs_usa_fixup(buf, bps as usize) {
            mft0_opt = None;
        }
    }
    if mft0_opt.is_none() && mft_mirr_lcn > 0 {
        let mirr_off = vol_off + mft_mirr_lcn * cluster_bytes;
        if let Ok(mut buf) = media.read_decrypted_bytes(mirr_off, mft_rec_sz) {
            if apply_ntfs_usa_fixup(&mut buf, bps as usize) {
                mft0_opt = Some(buf);
                used_mirror = true;
            }
        }
    }
    let Some(mft0) = mft0_opt else {
        return;
    };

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
    let max_records = opts.depth.mft_limit();
    if mft_spans.is_empty() {
        mft_spans.push((mft_rec0_off, (max_records * mft_rec_sz) as u64));
    }

    // Read Record #6 ($Bitmap) if present in first span
    let mut ntfs_bitmap: Vec<u8> = Vec::new();
    if let Ok(mut rec6) = media.read_decrypted_bytes(mft_rec0_off + 6 * (mft_rec_sz as u64), mft_rec_sz) {
        if apply_ntfs_usa_fixup(&mut rec6, bps as usize) {
            if let Some(bm) = read_ntfs_attr_bytes(
                media,
                vol_off,
                cluster_bytes,
                &rec6,
                0x80,
                4 * 1024 * 1024,
            ) {
                ntfs_bitmap = bm;
            }
        }
    }

    // Read Record #2 ($LogFile) first 256KB in Deep/Full for RCRD journal filename correlation
    let mut logfile_names: Vec<String> = Vec::new();
    if !matches!(opts.depth, ScanDepthMode::Standard) {
        if let Ok(mut rec2) = media.read_decrypted_bytes(mft_rec0_off + 2 * (mft_rec_sz as u64), mft_rec_sz) {
            if apply_ntfs_usa_fixup(&mut rec2, bps as usize) {
                if let Some(lf) = read_ntfs_attr_bytes(media, vol_off, cluster_bytes, &rec2, 0x80, 256 * 1024) {
                    if lf.len() >= 4 && &lf[0..4] == b"RCRD" {
                        logfile_names.push("NTFS $LogFile (RCRD)".to_string());
                    }
                }
            }
        }
    }

    let disk_ss = media.sector_size.max(512) as u64;
    let mut scanned = 0u64;
    let batch_recs = 128usize;

    let mut dir_map: HashMap<u64, (u64, String)> = HashMap::new();
    let mut parsed_entries: Vec<NtfsParsedEntry> = Vec::new();
    let mut seen_rec_ids: HashSet<u64> = HashSet::new();

    // Recycle Bin $I / $R pairing keyed by (parent_rec, &I/&R 6-char suffix)
    let mut recycle_i_map: HashMap<(u64, String), (u64, u64, String)> = HashMap::new();
    let mut recycle_r_indices: HashMap<(u64, String), usize> = HashMap::new();
    let mut usn_jrnl_rec: Option<Vec<u8>> = None;

    for (span_off, span_len) in mft_spans {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let mut cursor = 0u64;
        while cursor < span_len && scanned < max_records as u64 {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let take_bytes = ((batch_recs * mft_rec_sz) as u64).min(span_len - cursor) as usize;
            let Ok(chunk) = media.read_decrypted_bytes(span_off + cursor, take_bytes) else {
                scanned += (take_bytes / mft_rec_sz) as u64;
                cursor += take_bytes as u64;
                continue;
            };
            let mut r_off = 0usize;
            while r_off + mft_rec_sz <= chunk.len() && scanned < max_records as u64 {
                let mut rec = chunk[r_off..r_off + mft_rec_sz].to_vec();
                let rec_num = scanned;
                r_off += mft_rec_sz;
                scanned += 1;

                if &rec[0..4] != b"FILE" || !apply_ntfs_usa_fixup(&mut rec, bps as usize) {
                    continue;
                }
                let flags = r_u16_le(&rec, 22);
                let is_deleted = (flags & 0x0001) == 0;
                let is_dir = (flags & 0x0002) != 0;

                let mut best_name = String::new();
                let mut best_ns = 0u8;
                let mut parent_rec = 5u64;
                let mut mtime_ft = 0u64;
                let mut std_mtime_ft = 0u64;
                let mut resident_opt: Option<Vec<u8>> = None;
                let mut runs_vec: Vec<(i64, u64)> = Vec::new();
                let mut real_sz = 0u64;
                let mut idx_root_opt: Option<Vec<u8>> = None;
                let mut idx_alloc_runs: Vec<(i64, u64)> = Vec::new();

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

                    if atype == 0x10 && !non_res && aoff + 24 <= rec.len() {
                        let vlen = r_u32_le(&rec, aoff + 16) as usize;
                        let voff = r_u16_le(&rec, aoff + 20) as usize;
                        if aoff + voff + vlen <= aoff + alen && vlen >= 24 {
                            std_mtime_ft = r_u64_le(&rec, aoff + voff + 8);
                        }
                    } else if atype == 0x30 && !non_res && aoff + 24 <= rec.len() {
                        let val_len = r_u32_le(&rec, aoff + 16) as usize;
                        let val_off = r_u16_le(&rec, aoff + 20) as usize;
                        if aoff + val_off + val_len <= aoff + alen && val_len >= 66 {
                            let fn_slice = &rec[aoff + val_off..aoff + val_off + val_len];
                            let p_ref = r_u64_le(fn_slice, 0) & 0x0000_FFFF_FFFF_FFFF;
                            let f_mt = r_u64_le(fn_slice, 16);
                            let nlen = fn_slice[64] as usize;
                            let ns = fn_slice[65];
                            if 66 + nlen * 2 <= fn_slice.len() {
                                let nm = decode_utf16_le(&fn_slice[66..66 + nlen * 2]);
                                if best_name.is_empty() || (ns != 2 && best_ns == 2) {
                                    best_name = nm;
                                    best_ns = ns;
                                    parent_rec = p_ref;
                                    mtime_ft = f_mt;
                                }
                            }
                        }
                    } else if atype == 0x80 && name_len == 0 {
                        if !non_res && aoff + 24 <= rec.len() {
                            let val_len = r_u32_le(&rec, aoff + 16) as usize;
                            let val_off = r_u16_le(&rec, aoff + 20) as usize;
                            if aoff + val_off + val_len <= aoff + alen {
                                let resident = rec[aoff + val_off..aoff + val_off + val_len].to_vec();
                                real_sz = resident.len() as u64;
                                resident_opt = Some(resident);
                            }
                        } else if non_res && aoff + 56 <= rec.len() {
                            real_sz = r_u64_le(&rec, aoff + 48);
                            let run_off = r_u16_le(&rec, aoff + 32) as usize;
                            if aoff + run_off < aoff + alen && real_sz > 0 {
                                runs_vec = decode_ntfs_data_runs(&rec[aoff + run_off..aoff + alen]);
                            }
                        }
                    } else if !matches!(opts.depth, ScanDepthMode::Standard) && atype == 0x90 && !non_res {
                        let vlen = r_u32_le(&rec, aoff + 16) as usize;
                        let voff = r_u16_le(&rec, aoff + 20) as usize;
                        if aoff + voff + vlen <= aoff + alen && vlen >= 32 {
                            idx_root_opt = Some(rec[aoff + voff..aoff + voff + vlen].to_vec());
                        }
                    } else if !matches!(opts.depth, ScanDepthMode::Standard) && atype == 0xA0 && non_res && aoff + 56 <= rec.len() {
                        let run_off = r_u16_le(&rec, aoff + 32) as usize;
                        if aoff + run_off < aoff + alen {
                            idx_alloc_runs = decode_ntfs_data_runs(&rec[aoff + run_off..aoff + alen]);
                        }
                    }
                    aoff += alen;
                }

                if best_name == "$UsnJrnl" && usn_jrnl_rec.is_none() {
                    usn_jrnl_rec = Some(rec);
                }
                if best_name.is_empty() {
                    continue;
                }
                if is_dir {
                    dir_map.insert(rec_num, (parent_rec, best_name.clone()));
                }
                if mtime_ft == 0 {
                    mtime_ft = std_mtime_ft;
                }

                // Check Recycle Bin $I / $R names
                if best_name.starts_with("$I") && best_name.len() > 2 {
                    let suffix = best_name[2..].to_ascii_uppercase();
                    if let Some(bytes) = resident_opt.as_ref() {
                        if let Some(parsed_i) = parse_ntfs_recycle_i_file(bytes) {
                            recycle_i_map.insert((parent_rec, suffix), parsed_i);
                        }
                    } else if let Some((lcn, clen)) = runs_vec.first().copied() {
                        if lcn >= 0 && clen > 0 {
                            if let Ok(buf) = media.read_decrypted_bytes(
                                vol_off + (lcn as u64) * cluster_bytes,
                                real_sz.min(4096) as usize,
                            ) {
                                if let Some(parsed_i) = parse_ntfs_recycle_i_file(&buf) {
                                    recycle_i_map.insert((parent_rec, suffix), parsed_i);
                                }
                            }
                        }
                    }
                    continue;
                }

                if best_name.starts_with('$') {
                    continue;
                }

                seen_rec_ids.insert(rec_num);

                if is_dir {
                    if idx_root_opt.is_some() || !idx_alloc_runs.is_empty() {
                        parsed_entries.push(NtfsParsedEntry {
                            rec_num,
                            parent_rec,
                            name: best_name,
                            is_deleted,
                            is_dir: true,
                            mtime_ft,
                            size_bytes: 0,
                            runs: Vec::new(),
                            resident: None,
                            index_root: idx_root_opt,
                            index_alloc_runs: idx_alloc_runs,
                            used_mirror,
                        });
                    }
                    continue;
                }

                if (!is_deleted && !opts.include_live_active && !best_name.starts_with("$R"))
                    || (resident_opt.is_none() && runs_vec.is_empty())
                {
                    continue;
                }

                if best_name.starts_with("$R") && best_name.len() > 2 {
                    let suffix = best_name[2..].to_ascii_uppercase();
                    recycle_r_indices.insert((parent_rec, suffix), parsed_entries.len());
                }

                parsed_entries.push(NtfsParsedEntry {
                    rec_num,
                    parent_rec,
                    name: best_name,
                    is_deleted,
                    is_dir: false,
                    mtime_ft,
                    size_bytes: real_sz,
                    runs: runs_vec,
                    resident: resident_opt,
                    index_root: None,
                    index_alloc_runs: Vec::new(),
                    used_mirror,
                });
            }
            cursor += take_bytes as u64;
        }
    }

    // Parse $UsnJrnl:$J tail records (last 2MB) for USN delete event notes
    let mut usn_deleted_map: HashMap<u64, String> = HashMap::new();
    if let Some(ref rec_usn) = usn_jrnl_rec {
        if !matches!(opts.depth, ScanDepthMode::Standard) {
            if let Some(jbytes) = read_ntfs_attr_bytes(media, vol_off, cluster_bytes, rec_usn, 0x80, 2 * 1024 * 1024) {
                let mut pos = 0usize;
                while pos + 60 <= jbytes.len() {
                    let rec_len = r_u32_le(&jbytes, pos) as usize;
                    if rec_len < 60 || pos + rec_len > jbytes.len() {
                        pos = (pos + 8) & !7;
                        if pos + 60 > jbytes.len() {
                            break;
                        }
                        continue;
                    }
                    let maj = r_u16_le(&jbytes, pos + 4);
                    if (maj == 2 && rec_len >= 60) || (maj == 3 && rec_len >= 76) {
                        let fref = r_u64_le(&jbytes, pos + 8) & 0x0000_FFFF_FFFF_FFFF;
                        let ts_ft = if maj == 3 {
                            r_u64_le(&jbytes, pos + 48)
                        } else {
                            r_u64_le(&jbytes, pos + 32)
                        };
                        let reason = if maj == 3 {
                            r_u32_le(&jbytes, pos + 56)
                        } else {
                            r_u32_le(&jbytes, pos + 40)
                        };
                        // USN_REASON_FILE_DELETE (0x200) or DATA_OVERWRITE/EXTEND
                        if (reason & 0x200) != 0 {
                            let (fn_len, fn_off, min_hdr) = if maj == 3 {
                                (r_u16_le(&jbytes, pos + 72) as usize, r_u16_le(&jbytes, pos + 74) as usize, 76usize)
                            } else {
                                (r_u16_le(&jbytes, pos + 56) as usize, r_u16_le(&jbytes, pos + 58) as usize, 60usize)
                            };
                            if fn_off >= min_hdr && fn_off + fn_len <= rec_len && fn_len >= 2 {
                                let nm = decode_utf16_le(&jbytes[pos + fn_off..pos + fn_off + fn_len]);
                                if !nm.is_empty() && !nm.starts_with('$') {
                                    let t_str = decode_ntfs_filetime_str(ts_ft);
                                    usn_deleted_map.insert(fref, format!("$UsnJrnl 삭제({}) {}", t_str, nm));
                                }
                            }
                        }
                    }
                    pos += (rec_len + 7) & !7;
                }
            }
        }
    }

    // Collect $I30 Index Root / Allocation slack hints
    let mut index_hints: Vec<(u64, u64, String, u64, u64)> = Vec::new();
    for pe in &parsed_entries {
        if !pe.is_dir {
            continue;
        }
        if let Some(ref ir) = pe.index_root {
            if ir.len() >= 32 {
                let list_off = 16usize + r_u32_le(ir, 16) as usize;
                let end_off = 16usize + r_u32_le(ir, 20) as usize;
                if list_off < end_off && end_off <= ir.len() {
                    scan_ntfs_index_entries(
                        &ir[list_off..end_off],
                        pe.rec_num,
                        &dir_map,
                        &seen_rec_ids,
                        false,
                        &mut index_hints,
                    );
                }
            }
        }
        if !pe.index_alloc_runs.is_empty() && index_hints.len() < 1500 {
            for &(lcn, clen) in pe.index_alloc_runs.iter().take(8) {
                if lcn < 0 {
                    continue;
                }
                let take = ((clen * cluster_bytes) as usize).min(131_072);
                if let Ok(mut buf) = media.read_decrypted_bytes(vol_off + (lcn as u64) * cluster_bytes, take) {
                    let block_sz = 4096usize.min(buf.len());
                    let mut off = 0usize;
                    while off + block_sz <= buf.len() {
                        let slice = &mut buf[off..off + block_sz];
                        if apply_ntfs_usa_fixup_magic(slice, bps as usize, b"INDX") && slice.len() >= 48 {
                            let hdr_off = 24usize + r_u32_le(slice, 24) as usize;
                            let end_off = 24usize + r_u32_le(slice, 28) as usize;
                            if hdr_off < slice.len() && end_off <= slice.len() && hdr_off < end_off {
                                scan_ntfs_index_entries(
                                    &slice[hdr_off..end_off],
                                    pe.rec_num,
                                    &dir_map,
                                    &seen_rec_ids,
                                    false,
                                    &mut index_hints,
                                );
                                // Also walk INDX slack bytes after active end_off
                                if end_off + 96 <= slice.len() {
                                    scan_ntfs_index_entries(
                                        &slice[end_off..],
                                        pe.rec_num,
                                        &dir_map,
                                        &seen_rec_ids,
                                        true,
                                        &mut index_hints,
                                    );
                                }
                            }
                        }
                        off += block_sz;
                    }
                }
            }
        }
    }

    // Emit matched file items (with Recycle Bin pairing, full path & $Bitmap collision check)
    let mut used_recycle_i: HashSet<(u64, String)> = HashSet::new();
    for (idx, pe) in parsed_entries.iter().enumerate() {
        if pe.is_dir || items.len() >= opts.max_results {
            continue;
        }
        let mut fname = pe.name.clone();
        let mut full_path = resolve_ntfs_full_path(pe.parent_rec, &fname, &dir_map);
        let mut src_kind = if pe.used_mirror {
            ArtifactSourceKind::NtfsMftMirror
        } else if !pe.is_deleted {
            ArtifactSourceKind::ActiveFilesystem
        } else {
            ArtifactSourceKind::NtfsMft
        };
        let mut del_time_str = decode_ntfs_filetime_str(pe.mtime_ft);
        let mut size_bytes = pe.size_bytes;
        let mut name_src = if pe.used_mirror {
            "$MFTMirr 백업 MFT".to_string()
        } else {
            "$FILE_NAME MFT".to_string()
        };
        let mut note = if let Some(usn_n) = usn_deleted_map.get(&pe.rec_num) {
            usn_n.clone()
        } else if !logfile_names.is_empty() && pe.is_deleted {
            "삭제된 MFT + $LogFile 연관".to_string()
        } else if !pe.is_deleted {
            "활성 파일 시스템 파일".to_string()
        } else {
            "삭제된 MFT 엔트리".to_string()
        };

        if pe.name.starts_with("$R") && pe.name.len() > 2 {
            let suffix = pe.name[2..].to_ascii_uppercase();
            if let Some((orig_sz, del_ft, orig_path)) = recycle_i_map.get(&(pe.parent_rec, suffix.clone())) {
                used_recycle_i.insert((pe.parent_rec, suffix));
                let leaf = orig_path
                    .rsplit(|c| c == '\\' || c == '/')
                    .next()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&pe.name)
                    .to_string();
                fname = leaf;
                full_path = orig_path.clone();
                if *orig_sz > 0 {
                    size_bytes = *orig_sz;
                }
                let dt = decode_ntfs_filetime_str(*del_ft);
                if !dt.is_empty() {
                    del_time_str = dt;
                }
                src_kind = ArtifactSourceKind::NtfsRecycleBin;
                name_src = "$Recycle.Bin ($I+$R 페어링)".to_string();
                note = format!("휴지통 원본 복원 매칭 (Record #{})", pe.rec_num);
            } else {
                src_kind = ArtifactSourceKind::NtfsRecycleBin;
                note = format!("휴지통 $R 페이로드 (Record #{})", pe.rec_num);
            }
        }
        let _ = idx;

        let (extent, start_lba, collision_status, collision_pct, conflict_hint, base_conf) =
            if let Some(ref res_bytes) = pe.resident {
                (
                    RecoveryDataExtent::Resident(res_bytes.clone()),
                    vol_off / disk_ss,
                    CollisionStatus::Intact,
                    0,
                    "MFT 상주 데이터 (100% 보존)".to_string(),
                    99,
                )
            } else {
                let spans: Vec<(u64, u64)> = pe
                    .runs
                    .iter()
                    .filter(|&&(lcn, _)| lcn >= 0)
                    .map(|&(lcn, clen)| (vol_off + (lcn as u64) * cluster_bytes, clen * cluster_bytes))
                    .collect();
                if spans.is_empty() {
                    continue;
                }
                let lba = spans[0].0 / disk_ss;
                let (c_st, c_pct, c_hint) = if !pe.is_deleted {
                    (CollisionStatus::Intact, 0, "활성 파일 정상 할당".to_string())
                } else {
                    evaluate_ntfs_collision(&ntfs_bitmap, &pe.runs)
                };
                let conf = match c_st {
                    CollisionStatus::Intact => 94,
                    CollisionStatus::PartiallyOverwritten => 68,
                    CollisionStatus::HeavilyOverwritten => 28,
                    _ => 84,
                };
                (RecoveryDataExtent::DiskSpans(spans), lba, c_st, c_pct, c_hint, conf)
            };

        let ext = extract_ext_upper(&fname);
        let id = items.len() + 1;
        items.push(RecoveredArtifactItem {
            id,
            filename: fname,
            full_path,
            extension: ext.clone(),
            category: classify_extension_category(&ext),
            filesystem: "NTFS".to_string(),
            source_kind: src_kind,
            size_bytes,
            start_lba,
            confidence: base_conf,
            collision_status,
            collision_pct,
            conflict_hint,
            validation_status: ValidationStatus::Unverified,
            deleted_timestamp: del_time_str,
            original_name_source: name_src,
            crc32_hex: String::new(),
            entropy: 0.0,
            is_active: !pe.is_deleted,
            note,
            extent,
        });
    }

    // Emit any remaining unpaired $I30 slack file entries as metadata references if MFT was reused
    let mut seen_i30_rec: HashSet<u64> = HashSet::new();
    for (mrec, p_rec, nm, fsz, ft) in index_hints {
        if items.len() >= opts.max_results {
            break;
        }
        if !seen_i30_rec.insert(mrec) || seen_rec_ids.contains(&mrec) {
            continue;
        }
        // Try reading the referenced MFT record directly by index
        let mrec_off = mft_rec0_off + mrec * (mft_rec_sz as u64);
        let mut ext_data: Option<RecoveryDataExtent> = None;
        let mut real_sz = fsz;
        if let Ok(mut rec_buf) = media.read_decrypted_bytes(mrec_off, mft_rec_sz) {
            if apply_ntfs_usa_fixup(&mut rec_buf, bps as usize) {
                if let Some(dbytes) = read_ntfs_attr_bytes(media, vol_off, cluster_bytes, &rec_buf, 0x80, 128 * 1024 * 1024) {
                    if !dbytes.is_empty() && dbytes.len() <= 512 {
                        real_sz = dbytes.len() as u64;
                        ext_data = Some(RecoveryDataExtent::Resident(dbytes));
                    }
                }
            }
        }
        let Some(extent) = ext_data else {
            continue;
        };
        let ext = extract_ext_upper(&nm);
        let full_path = resolve_ntfs_full_path(p_rec, &nm, &dir_map);
        let id = items.len() + 1;
        items.push(RecoveredArtifactItem {
            id,
            filename: nm,
            full_path,
            extension: ext.clone(),
            category: classify_extension_category(&ext),
            filesystem: "NTFS".to_string(),
            source_kind: ArtifactSourceKind::NtfsIndexSlack,
            size_bytes: real_sz,
            start_lba: mrec_off / disk_ss,
            confidence: 76,
            collision_status: CollisionStatus::Unknown,
            collision_pct: 0,
            conflict_hint: "$I30 인덱스 슬랙 복원".to_string(),
            validation_status: ValidationStatus::Unverified,
            deleted_timestamp: decode_ntfs_filetime_str(ft),
            original_name_source: "$I30 Index Allocation Slack".to_string(),
            crc32_hex: String::new(),
            entropy: 0.0,
            is_active: false,
            note: format!("NTFS $I30 인덱스 슬랙 (MFT #{})", mrec),
            extent,
        });
    }

    // Also include unpaired Recycle Bin $I descriptors as metadata items
    for ((p_rec, suffix), (orig_sz, del_ft, orig_path)) in recycle_i_map {
        if items.len() >= opts.max_results || used_recycle_i.contains(&(p_rec, suffix.clone())) {
            continue;
        }
        let _ = recycle_r_indices;
        let leaf = orig_path
            .rsplit(|c| c == '\\' || c == '/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("recycle_meta.txt")
            .to_string();
        let meta_txt = format!(
            "OriginalPath={}\nOriginalSize={}\nDeletedAt={}\nSuffix={}\n",
            orig_path,
            orig_sz,
            decode_ntfs_filetime_str(del_ft),
            suffix
        );
        let ext = extract_ext_upper(&leaf);
        let id = items.len() + 1;
        items.push(RecoveredArtifactItem {
            id,
            filename: format!("{} ($I 메타)", leaf),
            full_path: orig_path,
            extension: ext.clone(),
            category: classify_extension_category(&ext),
            filesystem: "NTFS".to_string(),
            source_kind: ArtifactSourceKind::NtfsRecycleBin,
            size_bytes: meta_txt.len() as u64,
            start_lba: vol_off / disk_ss,
            confidence: 65,
            collision_status: CollisionStatus::Unknown,
            collision_pct: 0,
            conflict_hint: "대응 $R 페이로드 미발견 ($I 메타 정보만 복구)".to_string(),
            validation_status: ValidationStatus::Unverified,
            deleted_timestamp: decode_ntfs_filetime_str(del_ft),
            original_name_source: "$Recycle.Bin $I Metadata".to_string(),
            crc32_hex: String::new(),
            entropy: 0.0,
            is_active: false,
            note: "휴지통 $I 메타데이터 전용".to_string(),
            extent: RecoveryDataExtent::Resident(meta_txt.into_bytes()),
        });
    }
}

fn scan_fat32_recovery(
    media: &mut RawMediaHandle,
    vol_off: u64,
    vbr: &[u8],
    opts: &RecoveryScanOptions,
    cancel: &AtomicBool,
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
    let max_dirs = opts.depth.fat_dir_limit();

    // Read up to 4MB of FAT1 for fast chain lookups without per-cluster disk reads
    let fat_bytes_cap = ((fatsz32 * bps) as usize).min(4 * 1024 * 1024);
    let fat_cache = media.read_decrypted_bytes(fat_off, fat_bytes_cap).unwrap_or_default();

    let next_fat_clus = |c: u64| -> Option<u64> {
        let off = (c as usize) * 4;
        if off + 4 <= fat_cache.len() {
            let nxt = (r_u32_le(&fat_cache, off) & 0x0FFF_FFFF) as u64;
            if nxt >= 2 && nxt < 0x0FFF_FFF0 {
                return Some(nxt);
            }
        }
        None
    };

    let mut active_clusters: HashSet<u64> = HashSet::new();
    struct PendingFatItem {
        fname: String,
        full_path: String,
        first_clus: u64,
        fsize: u64,
        is_deleted: bool,
        ts_str: String,
        lfn_verified: bool,
        clusters: Vec<u64>,
    }
    let mut raw_entries: Vec<PendingFatItem> = Vec::new();

    let mut queue: VecDeque<(u64, String, bool)> = VecDeque::new();
    let mut visited_dirs: HashSet<u64> = HashSet::new();
    queue.push_back((root_clus, String::new(), false));

    while let Some((dir_clus, dir_path, parent_deleted)) = queue.pop_front() {
        if cancel.load(Ordering::Relaxed) || visited_dirs.len() >= max_dirs || dir_clus < 2 {
            break;
        }
        if !visited_dirs.insert(dir_clus) {
            continue;
        }

        // Gather up to 32 chained clusters for this directory
        let mut dir_buf = Vec::new();
        let mut c = dir_clus;
        for _ in 0..32 {
            let off = data_start + (c - 2) * cluster_bytes;
            if let Ok(chunk) = media.read_decrypted_bytes(off, (cluster_bytes as usize).min(65536)) {
                dir_buf.extend_from_slice(&chunk);
            } else {
                break;
            }
            if !parent_deleted {
                if let Some(nxt) = next_fat_clus(c) {
                    if nxt == c {
                        break;
                    }
                    c = nxt;
                } else {
                    break;
                }
            } else {
                break;
            }
        }

        let mut lfn_parts: Vec<(u8, u8, Vec<u16>)> = Vec::new();
        let mut pos = 0usize;
        while pos + 32 <= dir_buf.len() {
            let ent = &dir_buf[pos..pos + 32];
            pos += 32;
            if ent[0] == 0x00 {
                break;
            }
            let attr = ent[11];
            if attr == 0x0F {
                let seq = ent[0] & 0x1F;
                let csum = ent[13];
                let mut u16s = Vec::with_capacity(13);
                for &o in &[1usize, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30] {
                    let ch = r_u16_le(ent, o);
                    if ch == 0xFFFF || ch == 0x0000 {
                        continue;
                    }
                    u16s.push(ch);
                }
                lfn_parts.push((seq, csum, u16s));
                continue;
            }
            if attr & 0x08 != 0 {
                lfn_parts.clear();
                continue;
            }

            let is_dir = (attr & 0x10) != 0;
            let is_deleted = ent[0] == 0xE5 || parent_deleted;
            let first_hi = r_u16_le(ent, 20) as u64;
            let first_lo = r_u16_le(ent, 26) as u64;
            let first_clus = (first_hi << 16) | first_lo;
            let fsize = r_u32_le(ent, 28) as u64;
            let mtime = r_u16_le(ent, 22);
            let mdate = r_u16_le(ent, 24);

            // Reconstruct name via checksum-verified LFN or 8.3 SFN
            let sfn_csum = fat_sfn_checksum(&ent[0..11]);
            let matching_lfn: Vec<(u8, Vec<u16>)> = lfn_parts
                .iter()
                .filter(|p| p.1 == sfn_csum || ent[0] == 0xE5)
                .map(|p| (p.0, p.2.clone()))
                .collect();
            let lfn_verified = !matching_lfn.is_empty() && lfn_parts.iter().all(|p| p.1 == sfn_csum);
            lfn_parts.clear();

            let name = if !matching_lfn.is_empty() {
                let mut sorted = matching_lfn;
                sorted.sort_by_key(|p| p.0);
                let mut all_u16 = Vec::new();
                for (_, chunk) in sorted {
                    all_u16.extend_from_slice(&chunk);
                }
                String::from_utf16_lossy(&all_u16).trim().to_string()
            } else {
                let nt_res = ent[12];
                let mut base: Vec<u8> = ent[..8].to_vec();
                if base[0] == 0xE5 {
                    base[0] = b'_';
                } else if base[0] == 0x05 {
                    base[0] = 0xE5;
                }
                let raw_b = String::from_utf8_lossy(&base).trim().to_string();
                let bstr = if (nt_res & 0x08) != 0 { raw_b.to_ascii_lowercase() } else { raw_b };
                let raw_e = String::from_utf8_lossy(&ent[8..11]).trim().to_string();
                let estr = if (nt_res & 0x10) != 0 { raw_e.to_ascii_lowercase() } else { raw_e };
                if estr.is_empty() {
                    bstr
                } else {
                    format!("{}.{}", bstr, estr)
                }
            };

            if name == "." || name == ".." || name.is_empty() {
                continue;
            }
            let full_path = if dir_path.is_empty() {
                format!("\\{}", name)
            } else {
                format!("{}\\{}", dir_path, name)
            };

            if is_dir && first_clus >= 2 {
                queue.push_back((first_clus, full_path, is_deleted));
                continue;
            }

            if !is_dir && fsize > 0 && first_clus >= 2 {
                let need_clus = ((fsize + cluster_bytes - 1) / cluster_bytes).min(8192);
                let mut clus_vec = Vec::with_capacity(need_clus as usize);
                let mut cur_c = first_clus;
                let mut chain_guard = HashSet::new();
                while (clus_vec.len() as u64) < need_clus && cur_c >= 2 && chain_guard.insert(cur_c) {
                    clus_vec.push(cur_c);
                    if !is_deleted {
                        active_clusters.insert(cur_c);
                    }
                    if let Some(nxt) = next_fat_clus(cur_c) {
                        cur_c = nxt;
                    } else {
                        cur_c += 1;
                    }
                }
                if is_deleted || opts.include_live_active {
                    raw_entries.push(PendingFatItem {
                        fname: name,
                        full_path,
                        first_clus,
                        fsize,
                        is_deleted,
                        ts_str: decode_fat_dos_datetime(mdate, mtime),
                        lfn_verified,
                        clusters: clus_vec,
                    });
                }
            }
        }
    }

    for p in raw_entries {
        if items.len() >= opts.max_results {
            break;
        }
        let spans: Vec<(u64, u64)> = p
            .clusters
            .iter()
            .map(|&c| (data_start + (c - 2) * cluster_bytes, cluster_bytes))
            .collect();
        if spans.is_empty() {
            continue;
        }
        let _ = p.first_clus;
        let (c_st, c_pct, c_hint) = if !p.is_deleted {
            (CollisionStatus::Intact, 0, "활성 FAT32 체인".to_string())
        } else {
            evaluate_cluster_set_collision(&active_clusters, &p.clusters)
        };
        let conf = if !p.is_deleted {
            95
        } else if p.lfn_verified && matches!(c_st, CollisionStatus::Intact) {
            88
        } else if matches!(c_st, CollisionStatus::HeavilyOverwritten) {
            32
        } else {
            78
        };
        let ext = extract_ext_upper(&p.fname);
        let id = items.len() + 1;
        items.push(RecoveredArtifactItem {
            id,
            filename: p.fname,
            full_path: p.full_path,
            extension: ext.clone(),
            category: classify_extension_category(&ext),
            filesystem: "FAT32".to_string(),
            source_kind: if p.is_deleted {
                ArtifactSourceKind::Fat32Deleted
            } else {
                ArtifactSourceKind::ActiveFilesystem
            },
            size_bytes: p.fsize,
            start_lba: spans[0].0 / disk_ss,
            confidence: conf,
            collision_status: c_st,
            collision_pct: c_pct,
            conflict_hint: c_hint,
            validation_status: ValidationStatus::Unverified,
            deleted_timestamp: p.ts_str,
            original_name_source: if p.lfn_verified {
                "FAT32 LFN (Checksum 검증)".to_string()
            } else {
                "FAT32 8.3 / 부분 LFN".to_string()
            },
            crc32_hex: String::new(),
            entropy: 0.0,
            is_active: !p.is_deleted,
            note: if p.is_deleted {
                "FAT32 삭제 엔트리(0xE5)".to_string()
            } else {
                "FAT32 활성 파일".to_string()
            },
            extent: RecoveryDataExtent::DiskSpans(spans),
        });
    }
}

fn scan_exfat_recovery(
    media: &mut RawMediaHandle,
    vol_off: u64,
    vbr: &[u8],
    opts: &RecoveryScanOptions,
    cancel: &AtomicBool,
    items: &mut Vec<RecoveredArtifactItem>,
) {
    let bps_shift = vbr[108].clamp(9, 12);
    let spc_shift = vbr[109].min(25 - bps_shift);
    let bps = 1u64 << (bps_shift as u32);
    let spc = 1u64 << (spc_shift as u32);
    let cluster_bytes = bps * spc;
    let fat_off_secs = r_u32_le(vbr, 80) as u64;
    let fat_len_secs = r_u32_le(vbr, 84) as u64;
    let heap_off_sec = r_u32_le(vbr, 88) as u64;
    let root_clus = r_u32_le(vbr, 96).max(2) as u64;
    let fat_off = vol_off + fat_off_secs * bps;
    let data_start = vol_off + heap_off_sec * bps;
    let disk_ss = media.sector_size.max(512) as u64;
    let max_dirs = opts.depth.fat_dir_limit();

    let fat_cache = media
        .read_decrypted_bytes(fat_off, ((fat_len_secs * bps) as usize).min(4 * 1024 * 1024))
        .unwrap_or_default();

    let next_exfat_clus = |c: u64| -> Option<u64> {
        let off = (c as usize) * 4;
        if off + 4 <= fat_cache.len() {
            let nxt = r_u32_le(&fat_cache, off) as u64;
            if nxt >= 2 && nxt < 0xFFFF_FFF6 {
                return Some(nxt);
            }
        }
        None
    };

    let mut alloc_bitmap: Vec<u8> = Vec::new();
    let mut active_clusters: HashSet<u64> = HashSet::new();
    struct PendingExfatItem {
        fname: String,
        full_path: String,
        data_len: u64,
        is_deleted: bool,
        no_fat_chain: bool,
        ts_str: String,
        clusters: Vec<u64>,
    }
    let mut raw_entries: Vec<PendingExfatItem> = Vec::new();

    let mut queue: VecDeque<(u64, String, bool)> = VecDeque::new();
    let mut visited: HashSet<u64> = HashSet::new();
    queue.push_back((root_clus, String::new(), false));

    while let Some((dir_clus, dir_path, parent_deleted)) = queue.pop_front() {
        if cancel.load(Ordering::Relaxed) || visited.len() >= max_dirs || dir_clus < 2 {
            break;
        }
        if !visited.insert(dir_clus) {
            continue;
        }

        let dir_off = data_start + (dir_clus - 2) * cluster_bytes;
        let Ok(dir) = media.read_decrypted_bytes(dir_off, (cluster_bytes as usize).min(262_144)) else {
            continue;
        };

        let mut pos = 0usize;
        while pos + 32 <= dir.len() {
            let ent = &dir[pos..pos + 32];
            pos += 32;
            if ent[0] == 0x00 {
                break;
            }
            // Allocation Bitmap entry (0x81)
            if ent[0] == 0x81 && alloc_bitmap.is_empty() {
                let bm_clus = r_u32_le(ent, 20) as u64;
                let bm_len = (r_u64_le(ent, 24) as usize).min(4 * 1024 * 1024);
                if bm_clus >= 2 && bm_len > 0 {
                    if let Ok(bm) = media.read_decrypted_bytes(data_start + (bm_clus - 2) * cluster_bytes, bm_len) {
                        alloc_bitmap = bm;
                    }
                }
                continue;
            }

            let is_deleted_file = ent[0] == 0x05;
            let is_active_file = ent[0] == 0x85;
            if !is_deleted_file && !is_active_file {
                continue;
            }

            let sec_cnt = ent[1] as usize;
            let file_attr = r_u16_le(ent, 4);
            let is_dir = (file_attr & 0x10) != 0;
            let ts_raw = r_u32_le(ent, 12);
            if sec_cnt < 2 || pos + sec_cnt * 32 > dir.len() {
                continue;
            }

            let stream_ent = &dir[pos..pos + 32];
            let exp_stream = if is_deleted_file { 0x40 } else { 0xC0 };
            if stream_ent[0] != exp_stream && stream_ent[0] != 0x40 && stream_ent[0] != 0xC0 {
                continue;
            }
            let sec_flags = stream_ent[1];
            let no_fat_chain = (sec_flags & 0x02) != 0;
            let name_len = stream_ent[3] as usize;
            let first_clus = r_u32_le(stream_ent, 20) as u64;
            let data_len = r_u64_le(stream_ent, 24);

            let mut u16_name = Vec::with_capacity(name_len);
            let exp_fn = if is_deleted_file { 0x41 } else { 0xC1 };
            for k in 1..sec_cnt {
                let fn_ent = &dir[pos + k * 32..pos + (k + 1) * 32];
                if fn_ent[0] != exp_fn && fn_ent[0] != 0x41 && fn_ent[0] != 0xC1 {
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
            let filename = String::from_utf16_lossy(&u16_name).trim().to_string();
            if filename.is_empty() {
                continue;
            }
            let full_path = if dir_path.is_empty() {
                format!("\\{}", filename)
            } else {
                format!("{}\\{}", dir_path, filename)
            };
            let eff_deleted = is_deleted_file || parent_deleted;

            if is_dir && first_clus >= 2 {
                queue.push_back((first_clus, full_path, eff_deleted));
                continue;
            }

            if !is_dir && data_len > 0 && first_clus >= 2 {
                let need_clus = ((data_len + cluster_bytes - 1) / cluster_bytes).min(8192);
                let mut clus_vec = Vec::with_capacity(need_clus as usize);
                let mut cur_c = first_clus;
                let mut guard = HashSet::new();
                while (clus_vec.len() as u64) < need_clus && cur_c >= 2 && guard.insert(cur_c) {
                    clus_vec.push(cur_c);
                    if !eff_deleted {
                        active_clusters.insert(cur_c);
                    }
                    if no_fat_chain {
                        cur_c += 1;
                    } else if let Some(nxt) = next_exfat_clus(cur_c) {
                        cur_c = nxt;
                    } else {
                        cur_c += 1;
                    }
                }
                if eff_deleted || opts.include_live_active {
                    raw_entries.push(PendingExfatItem {
                        fname: filename,
                        full_path,
                        data_len,
                        is_deleted: eff_deleted,
                        no_fat_chain,
                        ts_str: decode_exfat_datetime(ts_raw),
                        clusters: clus_vec,
                    });
                }
            }
        }
    }

    for p in raw_entries {
        if items.len() >= opts.max_results {
            break;
        }
        let spans: Vec<(u64, u64)> = if p.no_fat_chain && !p.clusters.is_empty() {
            vec![(
                data_start + (p.clusters[0] - 2) * cluster_bytes,
                p.data_len,
            )]
        } else {
            p.clusters
                .iter()
                .map(|&c| (data_start + (c - 2) * cluster_bytes, cluster_bytes))
                .collect()
        };
        if spans.is_empty() {
            continue;
        }
        let (c_st, c_pct, c_hint) = if !p.is_deleted {
            (CollisionStatus::Intact, 0, "exFAT 활성 할당".to_string())
        } else if !alloc_bitmap.is_empty() {
            let mut hits = 0usize;
            for &c in &p.clusters {
                if ntfs_bitmap_is_cluster_allocated(&alloc_bitmap, c - 2) == Some(true) {
                    hits += 1;
                }
            }
            let pct = ((hits * 100) / p.clusters.len().max(1)).min(100) as u8;
            if pct == 0 {
                (CollisionStatus::Intact, 0, "exFAT 비트맵 비할당 (보존)".to_string())
            } else if pct < 50 {
                (CollisionStatus::PartiallyOverwritten, pct, format!("exFAT 비트맵 {}% 재할당", pct))
            } else {
                (CollisionStatus::HeavilyOverwritten, pct, format!("exFAT 비트맵 {}% 덮어쓰기", pct))
            }
        } else {
            evaluate_cluster_set_collision(&active_clusters, &p.clusters)
        };
        let conf = if !p.is_deleted {
            95
        } else if matches!(c_st, CollisionStatus::Intact) {
            90
        } else if matches!(c_st, CollisionStatus::HeavilyOverwritten) {
            34
        } else {
            82
        };
        let ext = extract_ext_upper(&p.fname);
        let id = items.len() + 1;
        items.push(RecoveredArtifactItem {
            id,
            filename: p.fname,
            full_path: p.full_path,
            extension: ext.clone(),
            category: classify_extension_category(&ext),
            filesystem: "exFAT".to_string(),
            source_kind: if p.is_deleted {
                ArtifactSourceKind::ExfatDeleted
            } else {
                ArtifactSourceKind::ActiveFilesystem
            },
            size_bytes: p.data_len,
            start_lba: spans[0].0 / disk_ss,
            confidence: conf,
            collision_status: c_st,
            collision_pct: c_pct,
            conflict_hint: c_hint,
            validation_status: ValidationStatus::Unverified,
            deleted_timestamp: p.ts_str,
            original_name_source: if p.no_fat_chain {
                "exFAT NoFatChain 연속 할당".to_string()
            } else {
                "exFAT FAT 체인".to_string()
            },
            crc32_hex: String::new(),
            entropy: 0.0,
            is_active: !p.is_deleted,
            note: if p.is_deleted {
                "exFAT 삭제 엔트리(0x05/0x40/0x41)".to_string()
            } else {
                "exFAT 활성 파일".to_string()
            },
            extent: RecoveryDataExtent::DiskSpans(spans),
        });
    }
}

fn read_ext4_inode_at(
    media: &mut RawMediaHandle,
    vol_off: u64,
    block_size: u64,
    inodes_per_group: u64,
    inode_size: usize,
    inode_tables: &[u64],
    ino_num: u64,
) -> Option<Vec<u8>> {
    if ino_num == 0 {
        return None;
    }
    let grp = ((ino_num - 1) / inodes_per_group) as usize;
    let idx = ((ino_num - 1) % inodes_per_group) as usize;
    let tbl_blk = *inode_tables.get(grp)?;
    if tbl_blk == 0 {
        return None;
    }
    let off = vol_off + tbl_blk * block_size + (idx as u64) * (inode_size as u64);
    media.read_decrypted_bytes(off, inode_size).ok()
}

fn collect_ext4_extents(
    media: &mut RawMediaHandle,
    vol_off: u64,
    block_size: u64,
    hdr_buf: &[u8],
    max_depth_guard: u16,
    out_blks: &mut Vec<(u64, u64)>,
) {
    if hdr_buf.len() < 12 || r_u16_le(hdr_buf, 0) != 0xF30A {
        return;
    }
    let entries = r_u16_le(hdr_buf, 2) as usize;
    let depth = r_u16_le(hdr_buf, 6);
    if entries == 0 {
        return;
    }
    if depth == 0 {
        for e in 0..entries.min((hdr_buf.len() - 12) / 12) {
            let eo = 12 + e * 12;
            let len_blks = (r_u16_le(hdr_buf, eo + 4) & 0x7FFF) as u64;
            let start_hi = r_u16_le(hdr_buf, eo + 6) as u64;
            let start_lo = r_u32_le(hdr_buf, eo + 8) as u64;
            let pblk = (start_hi << 32) | start_lo;
            if pblk > 0 && len_blks > 0 {
                out_blks.push((pblk, len_blks));
            }
        }
    } else if depth <= max_depth_guard {
        for e in 0..entries.min((hdr_buf.len() - 12) / 12).min(16) {
            let eo = 12 + e * 12;
            let leaf_lo = r_u32_le(hdr_buf, eo + 4) as u64;
            let leaf_hi = r_u16_le(hdr_buf, eo + 8) as u64;
            let child_blk = (leaf_hi << 32) | leaf_lo;
            if child_blk > 0 {
                if let Ok(blk_data) = media.read_decrypted_bytes(vol_off + child_blk * block_size, block_size as usize) {
                    collect_ext4_extents(media, vol_off, block_size, &blk_data, depth - 1, out_blks);
                }
            }
        }
    }
}

fn scan_ext4_dir_block_for_names(
    dir_blk: &[u8],
    parent_path: &str,
    inode_to_path: &mut HashMap<u64, String>,
    subdir_queue: &mut VecDeque<(u64, String)>,
) {
    let mut pos = 0usize;
    while pos + 8 <= dir_blk.len() {
        let ino = r_u32_le(dir_blk, pos) as u64;
        let rec_len = r_u16_le(dir_blk, pos + 4) as usize;
        let name_len = dir_blk[pos + 6] as usize;
        let ftype = dir_blk[pos + 7];
        if rec_len < 8 || pos + rec_len > dir_blk.len() {
            break;
        }
        if ino > 0 && name_len > 0 && 8 + name_len <= rec_len {
            let nm = String::from_utf8_lossy(&dir_blk[pos + 8..pos + 8 + name_len]).trim().to_string();
            if !nm.is_empty() && nm != "." && nm != ".." {
                let fp = if parent_path.is_empty() {
                    format!("/{}", nm)
                } else {
                    format!("{}/{}", parent_path, nm)
                };
                inode_to_path.entry(ino).or_insert_with(|| fp.clone());
                if ftype == 2 {
                    subdir_queue.push_back((ino, fp));
                }
            }
        }
        // Check directory slack inside rec_len when rec_len exceeds actual_used
        let actual_used = (8 + name_len + 3) & !3;
        if actual_used + 12 <= rec_len {
            let mut sp = pos + actual_used;
            while sp + 8 <= pos + rec_len {
                let s_ino = r_u32_le(dir_blk, sp) as u64;
                let s_rec = r_u16_le(dir_blk, sp + 4) as usize;
                let s_nlen = dir_blk[sp + 6] as usize;
                if s_ino > 0 && s_nlen > 0 && 8 + s_nlen <= pos + rec_len - sp {
                    let s_nm = String::from_utf8_lossy(&dir_blk[sp + 8..sp + 8 + s_nlen]).trim().to_string();
                    if !s_nm.is_empty() && s_nm != "." && s_nm != ".." && s_nm.is_ascii() {
                        let fp = if parent_path.is_empty() {
                            format!("/{}", s_nm)
                        } else {
                            format!("{}/{}", parent_path, s_nm)
                        };
                        inode_to_path.entry(s_ino).or_insert(fp);
                    }
                }
                if s_rec >= 8 && sp + s_rec <= pos + rec_len {
                    sp += s_rec;
                } else {
                    break;
                }
            }
        }
        pos += rec_len;
    }
}

fn scan_ext4_recovery(
    media: &mut RawMediaHandle,
    vol_off: u64,
    opts: &RecoveryScanOptions,
    cancel: &AtomicBool,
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
    let blocks_count_lo = r_u32_le(&sb, 0x04) as u64;
    let blocks_per_group = r_u32_le(&sb, 0x20).max(1) as u64;
    let inodes_per_group = r_u32_le(&sb, 0x28).max(1) as u64;
    let inode_size = r_u16_le(&sb, 0x58).max(128) as usize;
    let desc_size = if (r_u32_le(&sb, 0x60) & 0x80) != 0 {
        r_u16_le(&sb, 0xFE).max(64) as usize
    } else {
        32
    };
    let total_groups = ((blocks_count_lo + blocks_per_group - 1) / blocks_per_group).max(1) as usize;
    let scan_groups = total_groups.min(opts.depth.ext4_group_limit());

    let bgdt_off = if block_size == 1024 {
        vol_off + 2048
    } else {
        vol_off + block_size
    };
    let Ok(bgdt) = media.read_decrypted_bytes(bgdt_off, scan_groups * desc_size) else {
        return;
    };

    let mut inode_tables: Vec<u64> = Vec::with_capacity(scan_groups);
    let mut blk_bitmaps: Vec<(u64, Vec<u8>)> = Vec::with_capacity(scan_groups);
    for g in 0..scan_groups {
        let doff = g * desc_size;
        if doff + 32 > bgdt.len() {
            break;
        }
        let bb_lo = r_u32_le(&bgdt, doff) as u64;
        let bb_hi = if desc_size >= 64 { r_u32_le(&bgdt, doff + 32) as u64 } else { 0 };
        let bb_blk = (bb_hi << 32) | bb_lo;
        let it_lo = r_u32_le(&bgdt, doff + 8) as u64;
        let it_hi = if desc_size >= 64 { r_u32_le(&bgdt, doff + 40) as u64 } else { 0 };
        let it_blk = (it_hi << 32) | it_lo;
        inode_tables.push(it_blk);
        let bm_data = if bb_blk > 0 {
            media.read_decrypted_bytes(vol_off + bb_blk * block_size, block_size as usize).unwrap_or_default()
        } else {
            Vec::new()
        };
        blk_bitmaps.push((bb_blk, bm_data));
    }

    // Check JBD2 Journal (inode 8) presence for forensic correlation
    let mut jbd2_active = false;
    if let Some(j_ino) = read_ext4_inode_at(media, vol_off, block_size, inodes_per_group, inode_size, &inode_tables, 8) {
        let mut j_blks = Vec::new();
        if r_u32_le(&j_ino, 0x20) & 0x80000 != 0 {
            collect_ext4_extents(media, vol_off, block_size, &j_ino[0x28..0x28 + 60], 2, &mut j_blks);
        }
        if let Some(&(pblk, _)) = j_blks.first() {
            if let Ok(hdr) = media.read_decrypted_bytes(vol_off + pblk * block_size, 16) {
                // JBD2 superblock v2 magic big-endian: 0xC0 0x3B 0x39 0x98
                if hdr.len() >= 4 && hdr[0..4] == [0xC0, 0x3B, 0x39, 0x98] {
                    jbd2_active = true;
                }
            }
        }
    }

    // Walk active directories starting at root inode #2 to map inode -> path + directory slack filenames
    let mut inode_to_path: HashMap<u64, String> = HashMap::new();
    let mut dqueue: VecDeque<(u64, String)> = VecDeque::new();
    let mut dseen: HashSet<u64> = HashSet::new();
    dqueue.push_back((2, String::new()));
    let max_dir_walk = if matches!(opts.depth, ScanDepthMode::Standard) { 64 } else { 256 };
    while let Some((ino_num, path_prefix)) = dqueue.pop_front() {
        if dseen.len() >= max_dir_walk || !dseen.insert(ino_num) {
            continue;
        }
        let Some(ino_buf) = read_ext4_inode_at(media, vol_off, block_size, inodes_per_group, inode_size, &inode_tables, ino_num) else {
            continue;
        };
        let mut blks: Vec<(u64, u64)> = Vec::new();
        if r_u32_le(&ino_buf, 0x20) & 0x80000 != 0 {
            collect_ext4_extents(media, vol_off, block_size, &ino_buf[0x28..0x28 + 60], 2, &mut blks);
        } else {
            for b in 0..12 {
                let pblk = r_u32_le(&ino_buf, 0x28 + b * 4) as u64;
                if pblk > 0 {
                    blks.push((pblk, 1));
                }
            }
        }
        for (pblk, cnt) in blks.into_iter().take(8) {
            for bi in 0..cnt.min(4) {
                if let Ok(ddata) = media.read_decrypted_bytes(vol_off + (pblk + bi) * block_size, block_size as usize) {
                    scan_ext4_dir_block_for_names(&ddata, &path_prefix, &mut inode_to_path, &mut dqueue);
                }
            }
        }
    }

    let disk_ss = media.sector_size.max(512) as u64;
    let first_data_blk = r_u32_le(&sb, 0x14) as u64;
    let max_inos_per_grp = match opts.depth {
        ScanDepthMode::Standard => inodes_per_group.min(1024) as usize,
        ScanDepthMode::Deep => inodes_per_group.min(4096) as usize,
        ScanDepthMode::Full => inodes_per_group.min(16384) as usize,
    };

    for (g, &inode_tbl_blk) in inode_tables.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) || items.len() >= opts.max_results || inode_tbl_blk == 0 {
            break;
        }
        let Ok(tbl) = media.read_decrypted_bytes(vol_off + inode_tbl_blk * block_size, max_inos_per_grp * inode_size) else {
            continue;
        };
        for idx in 0..max_inos_per_grp {
            if items.len() >= opts.max_results {
                break;
            }
            let off = idx * inode_size;
            if off + inode_size > tbl.len() {
                break;
            }
            let ino = &tbl[off..off + inode_size];
            let mode = r_u16_le(ino, 0);
            let is_reg = (mode & 0xF000) == 0x8000;
            if !is_reg {
                continue;
            }
            let size_lo = r_u32_le(ino, 4) as u64;
            let size_hi = r_u32_le(ino, 108) as u64;
            let fsize = size_lo | (size_hi << 32);
            if fsize == 0 {
                continue;
            }
            let mtime_sec = r_u32_le(ino, 0x10);
            let dtime_sec = r_u32_le(ino, 0x14);
            let links = r_u16_le(ino, 0x1A);
            let flags = r_u32_le(ino, 0x20);
            let is_deleted = dtime_sec != 0 || links == 0;
            if !is_deleted && !opts.include_live_active {
                continue;
            }

            let mut blks: Vec<(u64, u64)> = Vec::new();
            if (flags & 0x80000) != 0 {
                collect_ext4_extents(media, vol_off, block_size, &ino[0x28..0x28 + 60], 2, &mut blks);
            } else {
                for b in 0..12 {
                    let pblk = r_u32_le(ino, 0x28 + b * 4) as u64;
                    if pblk > 0 {
                        blks.push((pblk, 1));
                    }
                }
            }
            if blks.is_empty() {
                continue;
            }
            let spans: Vec<(u64, u64)> = blks
                .iter()
                .map(|&(pblk, len_blks)| (vol_off + pblk * block_size, len_blks * block_size))
                .collect();

            // Evaluate ext4 block bitmap collision
            let mut total_c = 0u64;
            let mut alloc_c = 0u64;
            for &(pblk, len_blks) in &blks {
                for b_off in 0..len_blks.min(512) {
                    let abs_b = pblk + b_off;
                    if abs_b < first_data_blk {
                        continue;
                    }
                    let rel = abs_b - first_data_blk;
                    let bg = (rel / blocks_per_group) as usize;
                    let b_idx = rel % blocks_per_group;
                    if let Some((_, bm)) = blk_bitmaps.get(bg) {
                        if let Some(used) = ntfs_bitmap_is_cluster_allocated(bm, b_idx) {
                            total_c += 1;
                            if used {
                                alloc_c += 1;
                            }
                        }
                    }
                }
            }
            let (c_st, c_pct, c_hint) = if !is_deleted {
                (CollisionStatus::Intact, 0, "ext4 활성 할당".to_string())
            } else if total_c == 0 {
                (CollisionStatus::Unknown, 0, "ext4 비트맵 미확인".to_string())
            } else {
                let pct = ((alloc_c * 100) / total_c).min(100) as u8;
                if pct == 0 {
                    (CollisionStatus::Intact, 0, "ext4 비할당 블록 (보존)".to_string())
                } else if pct < 50 {
                    (CollisionStatus::PartiallyOverwritten, pct, format!("ext4 블록 {}% 재할당", pct))
                } else {
                    (CollisionStatus::HeavilyOverwritten, pct, format!("ext4 블록 {}% 덮어쓰기", pct))
                }
            };

            let ino_num = (g as u64) * inodes_per_group + (idx as u64) + 1;
            let mapped_path = inode_to_path.get(&ino_num).cloned();
            let (fname, full_path, name_src) = if let Some(fp) = mapped_path {
                let leaf = fp.rsplit('/').next().unwrap_or(&fp).to_string();
                (leaf, fp, "ext4 Dir/Slack 복원".to_string())
            } else {
                let fallback = format!("ext4_inode_{}.bin", ino_num);
                (fallback.clone(), format!("/__Unlinked_Inodes/{}", fallback), "ext4 Inode 테이블".to_string())
            };

            let ext = extract_ext_upper(&fname);
            let id = items.len() + 1;
            let conf = if !is_deleted {
                95
            } else if matches!(c_st, CollisionStatus::Intact) {
                86
            } else if matches!(c_st, CollisionStatus::HeavilyOverwritten) {
                30
            } else {
                76
            };
            let ts = format_unix_secs(if dtime_sec != 0 { dtime_sec } else { mtime_sec } as i64);
            items.push(RecoveredArtifactItem {
                id,
                filename: fname,
                full_path,
                extension: ext.clone(),
                category: classify_extension_category(&ext),
                filesystem: "ext4".to_string(),
                source_kind: if !is_deleted {
                    ArtifactSourceKind::ActiveFilesystem
                } else if jbd2_active {
                    ArtifactSourceKind::Ext4Journal
                } else {
                    ArtifactSourceKind::Ext4Deleted
                },
                size_bytes: fsize,
                start_lba: spans[0].0 / disk_ss,
                confidence: conf,
                collision_status: c_st,
                collision_pct: c_pct,
                conflict_hint: c_hint,
                validation_status: ValidationStatus::Unverified,
                deleted_timestamp: ts,
                original_name_source: name_src,
                crc32_hex: String::new(),
                entropy: 0.0,
                is_active: !is_deleted,
                note: if !is_deleted {
                    format!("ext4 활성 아이노드 #{}", ino_num)
                } else if jbd2_active {
                    format!("ext4 삭제 아이노드 #{} (+JBD2 저널)", ino_num)
                } else {
                    format!("ext4 삭제 아이노드 #{}", ino_num)
                },
                extent: RecoveryDataExtent::DiskSpans(spans),
            });
        }
    }
}

pub fn scan_deleted_files_advanced<F>(
    media: &mut RawMediaHandle,
    opts: &RecoveryScanOptions,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<Vec<RecoveredArtifactItem>, String>
where
    F: FnMut(RecoveryProgressUpdate),
{
    let mut items = Vec::new();
    let ss = media.sector_size.max(512) as u64;
    let total_secs = media.total_sectors();

    let mut targets_offsets: Vec<u64> = Vec::new();
    if let Some(poff) = opts.partition_offset_bytes {
        targets_offsets.push(poff);
    } else if !matches!(opts.mode, RecoveryScanMode::RawCarving) {
        on_progress(RecoveryProgressUpdate {
            stage: "파티션 & VBR 구조 탐색 중...".to_string(),
            percent: 5.0,
            found_count: 0,
        });
        if let Ok(audit) = scan_partitions_and_vbr(media, false) {
            for c in audit.candidates {
                targets_offsets.push(c.start_lba.saturating_mul(ss));
            }
        }
        if targets_offsets.is_empty() {
            targets_offsets.push(0);
        }
    }

    // Check which partition ranges have BitLocker / LUKS signatures that aren't unlocked
    let mut encrypted_ranges: Vec<(u64, u64)> = Vec::new();
    for &voff in &targets_offsets {
        if let Ok(vbr) = media.read_decrypted_bytes(voff, 512) {
            let is_unlocked = media
                .overlays
                .iter()
                .any(|o| voff >= o.volume_offset_bytes && voff < o.volume_offset_bytes + o.volume_length_bytes);
            if !is_unlocked
                && ((vbr.len() >= 11 && &vbr[3..11] == b"-FVE-FS-")
                    || (vbr.len() >= 6 && &vbr[0..6] == b"LUKS\xBA\xBE"))
            {
                let span_bytes = 256u64 * 1024 * 1024;
                encrypted_ranges.push((voff, voff + span_bytes));
            }
        }
    }

    if !matches!(opts.mode, RecoveryScanMode::RawCarving) {
        let total_parts = targets_offsets.len().max(1);
        for (pi, &vol_off) in targets_offsets.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) || items.len() >= opts.max_results {
                break;
            }
            on_progress(RecoveryProgressUpdate {
                stage: format!(
                    "파일시스템/저널 분석 중 (파티션 {}/{}, @LBA {})...",
                    pi + 1,
                    total_parts,
                    vol_off / ss
                ),
                percent: 10.0 + (45.0 * (pi as f32) / (total_parts as f32)),
                found_count: items.len(),
            });

            if encrypted_ranges.iter().any(|&(s, e)| vol_off >= s && vol_off < e) {
                let id = items.len() + 1;
                items.push(RecoveredArtifactItem {
                    id,
                    filename: format!("Encrypted_Volume_LBA_{}.locked", vol_off / ss),
                    full_path: format!("\\Encrypted\\LBA_{}", vol_off / ss),
                    extension: "LOCKED".to_string(),
                    category: ArtifactCategory::SystemOther,
                    filesystem: "BitLocker / LUKS".to_string(),
                    source_kind: ArtifactSourceKind::ActiveFilesystem,
                    size_bytes: 0,
                    start_lba: vol_off / ss,
                    confidence: 100,
                    collision_status: CollisionStatus::EncryptedLocked,
                    collision_pct: 0,
                    conflict_hint: "BitLocker/LUKS 암호화 해제 후 스캔하세요".to_string(),
                    validation_status: ValidationStatus::Unverified,
                    deleted_timestamp: String::new(),
                    original_name_source: "Volume Header Signature".to_string(),
                    crc32_hex: String::new(),
                    entropy: 8.0,
                    is_active: false,
                    note: "상단 🔐 해제 버튼으로 복호화 후 재스캔".to_string(),
                    extent: RecoveryDataExtent::Resident(Vec::new()),
                });
                continue;
            }

            let Ok(vbr) = media.read_decrypted_bytes(vol_off, 512) else {
                continue;
            };
            if vbr.len() >= 11 && &vbr[3..11] == b"NTFS    " {
                scan_ntfs_recovery(media, vol_off, &vbr, opts, cancel, &mut items);
            } else if vbr.len() >= 90 && &vbr[82..90] == b"FAT32   " {
                scan_fat32_recovery(media, vol_off, &vbr, opts, cancel, &mut items);
            } else if vbr.len() >= 11 && &vbr[3..11] == b"EXFAT   " {
                scan_exfat_recovery(media, vol_off, &vbr, opts, cancel, &mut items);
            } else {
                scan_ext4_recovery(media, vol_off, opts, cancel, &mut items);
            }
        }
    }

    if !matches!(opts.mode, RecoveryScanMode::FilesystemAndJournal)
        && !cancel.load(Ordering::Relaxed)
        && items.len() < opts.max_results
    {
        let base_start = opts.partition_offset_bytes.map(|b| b / ss).unwrap_or(opts.carve_start_lba);
        let default_secs = match opts.depth {
            ScanDepthMode::Standard => 262_144,   // ~128MB
            ScanDepthMode::Deep => 2_097_152,     // ~1GB
            ScanDepthMode::Full => total_secs,    // full target
        };
        let sec_cnt = if opts.carve_sector_count > 0 {
            opts.carve_sector_count
        } else {
            default_secs.min(total_secs.saturating_sub(base_start))
        };
        let carve_limit = opts
            .depth
            .carve_max_results()
            .min(opts.max_results.saturating_sub(items.len()));

        let mut existing_offsets: HashSet<u64> = items
            .iter()
            .filter_map(|it| match &it.extent {
                RecoveryDataExtent::DiskSpans(sp) => sp.first().map(|s| s.0),
                _ => None,
            })
            .collect();

        let carved = scan_signature_carving_advanced(
            media,
            base_start,
            sec_cnt,
            carve_limit,
            &encrypted_ranges,
            cancel,
            |pct, found| {
                on_progress(RecoveryProgressUpdate {
                    stage: format!("28종 RAW 시그니처 카빙 ({:.0}%)...", pct),
                    percent: 55.0 + pct * 0.45,
                    found_count: items.len() + found,
                });
            },
        )?;
        for mut c in carved {
            if let RecoveryDataExtent::DiskSpans(ref sp) = c.extent {
                if let Some(&(off, _)) = sp.first() {
                    if !existing_offsets.insert(off) {
                        continue;
                    }
                }
            }
            c.id = items.len() + 1;
            items.push(c);
            if items.len() >= opts.max_results {
                break;
            }
        }
    }

    for (idx, it) in items.iter_mut().enumerate() {
        it.id = idx + 1;
    }
    on_progress(RecoveryProgressUpdate {
        stage: "완료".to_string(),
        percent: 100.0,
        found_count: items.len(),
    });
    Ok(items)
}

pub fn scan_deleted_files(
    media: &mut RawMediaHandle,
    volume_offset_bytes: u64,
    max_mft_records: usize,
) -> Result<Vec<RecoveredArtifactItem>, String> {
    let depth = if max_mft_records > 131_072 {
        ScanDepthMode::Full
    } else if max_mft_records > 16_384 {
        ScanDepthMode::Deep
    } else {
        ScanDepthMode::Standard
    };
    let opts = RecoveryScanOptions {
        depth,
        mode: RecoveryScanMode::FilesystemAndJournal,
        include_live_active: false,
        partition_offset_bytes: Some(volume_offset_bytes),
        carve_start_lba: 0,
        carve_sector_count: 0,
        max_results: 4_000,
    };
    let cancel = AtomicBool::new(false);
    scan_deleted_files_advanced(media, &opts, &cancel, |_| {})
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
    SigDef { name: "JPEG Image", ext: "JPG", magic: b"\xFF\xD8\xFF", offset: 0, footer: Some(b"\xFF\xD9"), default_size: 2 * 1024 * 1024, max_size: 24 * 1024 * 1024 },
    SigDef { name: "PNG Image", ext: "PNG", magic: b"\x89PNG\r\n\x1A\n", offset: 0, footer: Some(b"IEND\xAE\x42\x60\x82"), default_size: 2 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "PDF Document", ext: "PDF", magic: b"%PDF-", offset: 0, footer: Some(b"%%EOF"), default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "ZIP / Office OpenXML", ext: "ZIP", magic: b"PK\x03\x04", offset: 0, footer: Some(b"PK\x05\x06"), default_size: 8 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "OLE2 Office (DOC/XLS/PPT)", ext: "DOC", magic: b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1", offset: 0, footer: None, default_size: 2 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "MP4 / MOV Video", ext: "MP4", magic: b"ftyp", offset: 4, footer: None, default_size: 16 * 1024 * 1024, max_size: 128 * 1024 * 1024 },
    SigDef { name: "MKV / WebM Video", ext: "MKV", magic: b"\x1A\x45\xDF\xA3", offset: 0, footer: None, default_size: 16 * 1024 * 1024, max_size: 128 * 1024 * 1024 },
    SigDef { name: "RIFF (WAV/AVI/WebP)", ext: "RIFF", magic: b"RIFF", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 128 * 1024 * 1024 },
    SigDef { name: "FLAC Lossless Audio", ext: "FLAC", magic: b"fLaC", offset: 0, footer: None, default_size: 8 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "MP3 Audio (ID3v2)", ext: "MP3", magic: b"ID3\x03", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "MP3 Audio (ID3v2.4)", ext: "MP3", magic: b"ID3\x04", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "OGG Media", ext: "OGG", magic: b"OggS", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "Canon CR2 RAW", ext: "CR2", magic: b"II*\x00", offset: 0, footer: None, default_size: 16 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "TIFF / NEF / DNG RAW", ext: "TIF", magic: b"MM\x00*", offset: 0, footer: None, default_size: 16 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "Adobe Photoshop PSD", ext: "PSD", magic: b"8BPS\x00\x01", offset: 0, footer: None, default_size: 8 * 1024 * 1024, max_size: 128 * 1024 * 1024 },
    SigDef { name: "BMP Bitmap", ext: "BMP", magic: b"BM", offset: 0, footer: None, default_size: 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "GIF Image", ext: "GIF", magic: b"GIF8", offset: 0, footer: Some(b"\x00;"), default_size: 1024 * 1024, max_size: 16 * 1024 * 1024 },
    SigDef { name: "RAR Archive", ext: "RAR", magic: b"Rar!\x1A\x07", offset: 0, footer: None, default_size: 8 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "7-Zip Archive", ext: "7Z", magic: b"7z\xBC\xAF\x27\x1C", offset: 0, footer: None, default_size: 8 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "GZIP Archive", ext: "GZ", magic: b"\x1F\x8B\x08", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "XZ Archive", ext: "XZ", magic: b"\xFD7zXZ\x00", offset: 0, footer: Some(b"YZ"), default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "SQLite Database", ext: "SQLITE", magic: b"SQLite format 3\0", offset: 0, footer: None, default_size: 4 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "ELF Executable", ext: "ELF", magic: b"\x7FELF", offset: 0, footer: None, default_size: 2 * 1024 * 1024, max_size: 32 * 1024 * 1024 },
    SigDef { name: "PE Windows Executable", ext: "EXE", magic: b"MZ\x90\x00", offset: 0, footer: None, default_size: 2 * 1024 * 1024, max_size: 64 * 1024 * 1024 },
    SigDef { name: "HTML Document", ext: "HTML", magic: b"<!DOCTYPE html", offset: 0, footer: Some(b"</html>"), default_size: 128 * 1024, max_size: 4 * 1024 * 1024 },
    SigDef { name: "HTML Root Tag", ext: "HTML", magic: b"<html", offset: 0, footer: Some(b"</html>"), default_size: 128 * 1024, max_size: 4 * 1024 * 1024 },
    SigDef { name: "XML Document", ext: "XML", magic: b"<?xml version=", offset: 0, footer: None, default_size: 256 * 1024, max_size: 4 * 1024 * 1024 },
    SigDef { name: "SQLite/Generic Journal Header", ext: "DB", magic: b"SQLite format", offset: 0, footer: None, default_size: 1024 * 1024, max_size: 32 * 1024 * 1024 },
];

fn refine_carved_container(
    sig: &SigDef,
    buf: &[u8],
) -> (String, String, usize, bool, ValidationStatus, String) {
    let mut actual_ext = sig.ext.to_string();
    let mut actual_name = sig.name.to_string();
    let mut est_sz = (sig.default_size as usize).min(buf.len().max(512));
    let mut footer_ok = false;
    let mut vstatus = ValidationStatus::PartialHeaderOnly;
    let mut title = String::new();

    match sig.ext {
        "JPG" => {
            // Walk JPEG marker segments down to SOS (0xDA), then scan to EOI (0xFFD9)
            let mut pos = 2usize;
            while pos + 4 <= buf.len() {
                if buf[pos] != 0xFF {
                    break;
                }
                let marker = buf[pos + 1];
                if marker == 0xD9 {
                    est_sz = pos + 2;
                    footer_ok = true;
                    vstatus = ValidationStatus::VerifiedValid;
                    break;
                }
                if marker == 0xDA {
                    // Start of Scan: search forward for FFD9 EOI
                    if let Some(rel_eoi) = buf[pos + 2..].windows(2).position(|w| w == [0xFF, 0xD9]) {
                        est_sz = pos + 2 + rel_eoi + 2;
                        footer_ok = true;
                        vstatus = ValidationStatus::VerifiedValid;
                    }
                    break;
                }
                if marker == 0x00 || (0xD0..=0xD8).contains(&marker) {
                    pos += 2;
                    continue;
                }
                let seg_len = u16::from_be_bytes([buf[pos + 2], buf[pos + 3]]) as usize;
                if seg_len < 2 || pos + 2 + seg_len > buf.len() {
                    break;
                }
                pos += 2 + seg_len;
            }
            if !footer_ok {
                if let Some(rel) = buf.windows(2).position(|w| w == [0xFF, 0xD9]) {
                    est_sz = rel + 2;
                    footer_ok = true;
                    vstatus = ValidationStatus::VerifiedValid;
                }
            }
        }
        "PNG" => {
            let mut pos = 8usize;
            while pos + 12 <= buf.len() {
                let clen = u32::from_be_bytes([buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]]) as usize;
                let ctype = &buf[pos + 4..pos + 8];
                if ctype == b"IEND" {
                    est_sz = pos + 12;
                    footer_ok = true;
                    vstatus = ValidationStatus::VerifiedValid;
                    break;
                }
                let adv = 12usize.saturating_add(clen);
                if pos.saturating_add(adv) > buf.len() {
                    break;
                }
                pos += adv;
            }
        }
        "PDF" => {
            if let Some(pos) = buf.windows(5).rposition(|w| w == b"%%EOF") {
                est_sz = (pos + 5).min(buf.len());
                footer_ok = true;
                vstatus = ValidationStatus::VerifiedValid;
            }
            if let Some(tp) = buf[..buf.len().min(65536)].windows(7).position(|w| w == b"/Title(") {
                if let Some(end) = buf[tp + 7..buf.len().min(tp + 128)].iter().position(|&b| b == b')') {
                    title = String::from_utf8_lossy(&buf[tp + 7..tp + 7 + end]).trim().to_string();
                }
            }
        }
        "ZIP" => {
            let inspect_head = &buf[..buf.len().min(65536)];
            if inspect_head.windows(5).any(|w| w == b"word/") {
                actual_ext = "DOCX".to_string();
                actual_name = "Word OpenXML (DOCX)".to_string();
            } else if inspect_head.windows(3).any(|w| w == b"xl/") {
                actual_ext = "XLSX".to_string();
                actual_name = "Excel OpenXML (XLSX)".to_string();
            } else if inspect_head.windows(4).any(|w| w == b"ppt/") {
                actual_ext = "PPTX".to_string();
                actual_name = "PowerPoint OpenXML (PPTX)".to_string();
            }
            if let Some(pos) = buf.windows(4).rposition(|w| w == b"PK\x05\x06") {
                let cmt_len = if pos + 22 <= buf.len() {
                    r_u16_le(buf, pos + 20) as usize
                } else {
                    0
                };
                est_sz = (pos + 22 + cmt_len).min(buf.len());
                footer_ok = true;
                vstatus = ValidationStatus::VerifiedValid;
            }
        }
        "DOC" => {
            let head = &buf[..buf.len().min(32768)];
            if head.windows(24).any(|w| w == b"W\0o\0r\0d\0D\0o\0c\0u\0m\0e\0n\0t\0") {
                actual_ext = "DOC".to_string();
                actual_name = "Word 97-2003 (DOC)".to_string();
                vstatus = ValidationStatus::VerifiedValid;
            } else if head.windows(16).any(|w| w == b"W\0o\0r\0k\0b\0o\0o\0k\0") {
                actual_ext = "XLS".to_string();
                actual_name = "Excel 97-2003 (XLS)".to_string();
                vstatus = ValidationStatus::VerifiedValid;
            } else if head.windows(20).any(|w| w == b"P\0o\0w\0e\0r\0P\0o\0i\0n\0t\0") {
                actual_ext = "PPT".to_string();
                actual_name = "PowerPoint 97-2003 (PPT)".to_string();
                vstatus = ValidationStatus::VerifiedValid;
            }
        }
        "MP4" => {
            if buf.len() >= 12 && &buf[8..12] == b"qt  " {
                actual_ext = "MOV".to_string();
                actual_name = "QuickTime Movie (MOV)".to_string();
            }
            let mut pos = 0usize;
            let mut box_end = 0usize;
            while pos + 8 <= buf.len() {
                let bsz = u32::from_be_bytes([buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]]) as usize;
                let tag = &buf[pos + 4..pos + 8];
                let valid_tag = tag.iter().all(|&b| b.is_ascii_alphanumeric() || b == b' ');
                if bsz < 8 || !valid_tag {
                    break;
                }
                box_end = pos + bsz;
                if box_end > buf.len() {
                    break;
                }
                pos = box_end;
            }
            if box_end >= 24 {
                est_sz = box_end.min(sig.max_size as usize);
                footer_ok = true;
                vstatus = ValidationStatus::VerifiedValid;
            }
        }
        "RIFF" => {
            if buf.len() >= 12 {
                let rsz = (r_u32_le(buf, 4) as usize).saturating_add(8);
                est_sz = rsz.clamp(512, sig.max_size as usize);
                let sub = &buf[8..12];
                if sub == b"WAVE" {
                    actual_ext = "WAV".to_string();
                    actual_name = "RIFF WAVE Audio".to_string();
                } else if sub == b"AVI " {
                    actual_ext = "AVI".to_string();
                    actual_name = "RIFF AVI Video".to_string();
                } else if sub == b"WEBP" {
                    actual_ext = "WEBP".to_string();
                    actual_name = "RIFF WebP Image".to_string();
                }
                footer_ok = true;
                vstatus = ValidationStatus::VerifiedValid;
            }
        }
        "BMP" => {
            let fsz = r_u32_le(buf, 2) as usize;
            est_sz = fsz.clamp(64, sig.max_size as usize);
            footer_ok = true;
            vstatus = ValidationStatus::VerifiedValid;
        }
        "7Z" => {
            if buf.len() >= 32 {
                let nh_off = r_u64_le(buf, 12);
                let nh_sz = r_u64_le(buf, 20);
                let tot = 32u64.saturating_add(nh_off).saturating_add(nh_sz);
                if tot > 32 && tot <= sig.max_size {
                    est_sz = tot as usize;
                    footer_ok = true;
                    vstatus = ValidationStatus::VerifiedValid;
                }
            }
        }
        "GZ" => {
            if buf.len() >= 12 && (buf[3] & 0x08) != 0 {
                // FNAME flag set; original name follows 10-byte header
                let nul = buf[10..buf.len().min(266)]
                    .iter()
                    .position(|&b| b == 0)
                    .unwrap_or(0);
                if nul > 0 {
                    title = String::from_utf8_lossy(&buf[10..10 + nul]).trim().to_string();
                }
            }
        }
        "SQLITE" | "DB" => {
            if buf.len() >= 32 {
                let mut pg_sz = u16::from_be_bytes([buf[16], buf[17]]) as u64;
                if pg_sz == 1 {
                    pg_sz = 65536;
                }
                let pg_cnt = u32::from_be_bytes([buf[28], buf[29], buf[30], buf[31]]) as u64;
                let db_sz = pg_sz.saturating_mul(pg_cnt);
                if pg_sz >= 512 && pg_sz.is_power_of_two() && db_sz > 0 && db_sz <= sig.max_size {
                    est_sz = db_sz as usize;
                    footer_ok = true;
                    vstatus = ValidationStatus::VerifiedValid;
                }
            }
        }
        "EXE" => {
            if buf.len() >= 64 {
                let pe_off = r_u32_le(buf, 60) as usize;
                if pe_off + 24 <= buf.len() && &buf[pe_off..pe_off + 4] == b"PE\0\0" {
                    let chars = r_u16_le(buf, pe_off + 22);
                    if (chars & 0x2000) != 0 {
                        actual_ext = "DLL".to_string();
                        actual_name = "Windows Dynamic Library (DLL)".to_string();
                    }
                    let num_sec = r_u16_le(buf, pe_off + 6) as usize;
                    let opt_sz = r_u16_le(buf, pe_off + 20) as usize;
                    let sec_off = pe_off + 24 + opt_sz;
                    let mut max_raw = 0usize;
                    for s in 0..num_sec.min(32) {
                        let so = sec_off + s * 40;
                        if so + 40 > buf.len() {
                            break;
                        }
                        let raw_sz = r_u32_le(buf, so + 16) as usize;
                        let raw_ptr = r_u32_le(buf, so + 20) as usize;
                        max_raw = max_raw.max(raw_ptr.saturating_add(raw_sz));
                    }
                    if max_raw > 512 && max_raw <= sig.max_size as usize {
                        est_sz = max_raw;
                        footer_ok = true;
                        vstatus = ValidationStatus::VerifiedValid;
                    }
                }
            }
        }
        "CR2" => {
            if buf.len() >= 10 && &buf[8..10] == b"CR" {
                actual_ext = "CR2".to_string();
                actual_name = "Canon CR2 RAW".to_string();
                vstatus = ValidationStatus::VerifiedValid;
            } else {
                actual_ext = "TIF".to_string();
                actual_name = "TIFF / DNG Image".to_string();
            }
        }
        "HTML" => {
            if let Some(pos) = buf.windows(7).position(|w| w.eq_ignore_ascii_case(b"</html>")) {
                est_sz = pos + 7;
                footer_ok = true;
                vstatus = ValidationStatus::VerifiedValid;
            }
            if let Some(ts) = buf[..buf.len().min(8192)].windows(7).position(|w| w.eq_ignore_ascii_case(b"<title>")) {
                if let Some(te) = buf[ts + 7..buf.len().min(ts + 160)].windows(8).position(|w| w.eq_ignore_ascii_case(b"</title>")) {
                    title = String::from_utf8_lossy(&buf[ts + 7..ts + 7 + te]).trim().to_string();
                }
            }
        }
        _ => {
            if let Some(footer) = sig.footer {
                if let Some(fpos) = buf.windows(footer.len()).position(|w| w == footer) {
                    est_sz = fpos + footer.len();
                    footer_ok = true;
                    vstatus = ValidationStatus::VerifiedValid;
                }
            }
        }
    }

    (actual_ext, actual_name, est_sz, footer_ok, vstatus, title)
}

pub fn inspect_carve_buffer_bytes(buf: &[u8]) -> CarveInspectionHit {
    if buf.is_empty() || buf.iter().all(|&b| b == 0) {
        return CarveInspectionHit {
            signature_name: "Zero-Filled Empty Buffer".to_string(),
            extension: "BIN".to_string(),
            category: ArtifactCategory::SystemOther,
            offset_bytes: 0,
            estimated_size: buf.len(),
            footer_detected: false,
            is_zero_filled: true,
            confidence: 0,
            shannon_entropy: 0.0,
            crc32_hex: format!("0x{:08X}", crc32_ieee(buf)),
            embedded_title: String::new(),
            validation_status: ValidationStatus::ZeroFilled,
        };
    }

    let ent = compute_shannon_entropy(&buf[..buf.len().min(65536)]);
    let crc = format!("0x{:08X}", crc32_ieee(&buf[..buf.len().min(65536)]));

    for scan_off in 0..buf.len().min(512) {
        let sub = &buf[scan_off..];
        for sig in CARVE_SIGNATURES {
            if sub.len() >= sig.offset + sig.magic.len()
                && &sub[sig.offset..sig.offset + sig.magic.len()] == sig.magic
            {
                if sig.ext == "BMP" {
                    let fsz = r_u32_le(sub, 2) as u64;
                    if fsz < 64 || fsz > sig.max_size || r_u16_le(sub, 6) != 0 || r_u16_le(sub, 8) != 0 {
                        continue;
                    }
                }
                let (ext, name, est, foot, vstat, title) = refine_carved_container(sig, sub);
                return CarveInspectionHit {
                    signature_name: name,
                    extension: ext.clone(),
                    category: classify_extension_category(&ext),
                    offset_bytes: scan_off,
                    estimated_size: est,
                    footer_detected: foot,
                    is_zero_filled: false,
                    confidence: if foot { 95 } else { 82 },
                    shannon_entropy: ent,
                    crc32_hex: crc,
                    embedded_title: title,
                    validation_status: vstat,
                };
            }
        }
    }

    CarveInspectionHit {
        signature_name: "Unknown Raw Binary Stream".to_string(),
        extension: "BIN".to_string(),
        category: ArtifactCategory::SystemOther,
        offset_bytes: 0,
        estimated_size: buf.len(),
        footer_detected: false,
        is_zero_filled: false,
        confidence: 35,
        shannon_entropy: ent,
        crc32_hex: crc,
        embedded_title: String::new(),
        validation_status: ValidationStatus::Unverified,
    }
}

pub fn scan_signature_carving_advanced<F>(
    media: &mut RawMediaHandle,
    start_lba: u64,
    sector_count: u64,
    max_results: usize,
    encrypted_ranges: &[(u64, u64)],
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<Vec<RecoveredArtifactItem>, String>
where
    F: FnMut(f32, usize),
{
    let ss = media.sector_size.max(512) as u64;
    let total_secs = media.total_sectors();
    let end_lba = start_lba.saturating_add(sector_count).min(total_secs);
    let span_secs = end_lba.saturating_sub(start_lba).max(1);
    let mut results = Vec::new();
    let chunk_secs = 256u64;
    let mut cur = start_lba;

    while cur < end_lba && results.len() < max_results {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let chunk_byte_start = cur.saturating_mul(ss);
        let chunk_secs_avail = (end_lba - cur).min(chunk_secs);
        let chunk_byte_end = chunk_byte_start.saturating_add(chunk_secs_avail.saturating_mul(ss));
        if encrypted_ranges
            .iter()
            .any(|&(es, ee)| chunk_byte_start >= es && chunk_byte_end <= ee)
        {
            cur += chunk_secs_avail;
            continue;
        }

        let take = chunk_secs_avail as usize;
        let Ok(buf) = media.read_decrypted_bytes(chunk_byte_start, take * (ss as usize)) else {
            cur += take as u64;
            continue;
        };
        let mut s_idx = 0usize;
        while s_idx * (ss as usize) + 64 <= buf.len() && results.len() < max_results {
            let abs_off = cur.saturating_add(s_idx as u64).saturating_mul(ss);
            if encrypted_ranges.iter().any(|&(es, ee)| abs_off >= es && abs_off < ee) {
                s_idx += 1;
                continue;
            }
            let sec = &buf[s_idx * (ss as usize)..(s_idx + 1) * (ss as usize)];
            for sig in CARVE_SIGNATURES {
                if sec.len() >= sig.offset + sig.magic.len()
                    && &sec[sig.offset..sig.offset + sig.magic.len()] == sig.magic
                {
                    if sig.ext == "BMP" {
                        let fsz = r_u32_le(sec, 2) as u64;
                        if fsz < 64 || fsz > sig.max_size || r_u16_le(sec, 6) != 0 || r_u16_le(sec, 8) != 0 {
                            continue;
                        }
                    }
                    let look_cap = sig.default_size.min(4 * 1024 * 1024) as usize;
                    let look = media.read_decrypted_bytes(abs_off, look_cap).unwrap_or_else(|_| sec.to_vec());
                    let (actual_ext, actual_name, est_sz_usize, footer_ok, vstatus, title) =
                        refine_carved_container(sig, &look);
                    let est_sz = est_sz_usize.max(64) as u64;
                    let ent = compute_shannon_entropy(&look[..look.len().min(16384)]);
                    let crc_hex = format!("0x{:08X}", crc32_ieee(&look[..look.len().min(65536)]));

                    let id = results.len() + 1;
                    let base_name = if !title.is_empty() {
                        let clean_t = sanitize_filename_win(&title);
                        format!("{}_{:04}.{}", clean_t, id, actual_ext.to_ascii_lowercase())
                    } else {
                        format!(
                            "carve_{:06}_lba{}.{}",
                            id,
                            cur + s_idx as u64,
                            actual_ext.to_ascii_lowercase()
                        )
                    };
                    results.push(RecoveredArtifactItem {
                        id,
                        filename: base_name.clone(),
                        full_path: format!("\\__Carved_{}\\{}", actual_ext, base_name),
                        extension: actual_ext.clone(),
                        category: classify_extension_category(&actual_ext),
                        filesystem: "RAW Carving".to_string(),
                        source_kind: ArtifactSourceKind::SignatureCarve,
                        size_bytes: est_sz,
                        start_lba: cur + s_idx as u64,
                        confidence: if footer_ok { 94 } else { 78 },
                        collision_status: CollisionStatus::CarvedUnallocated,
                        collision_pct: 0,
                        conflict_hint: if footer_ok {
                            "EOF/컨테이너 길이 실측".to_string()
                        } else {
                            "기본 상한 크기 추출".to_string()
                        },
                        validation_status: vstatus,
                        deleted_timestamp: String::new(),
                        original_name_source: if title.is_empty() {
                            format!("{} Magic", actual_name)
                        } else {
                            format!("Embedded Title ({})", title)
                        },
                        crc32_hex: crc_hex,
                        entropy: ent,
                        is_active: false,
                        note: format!("{} ({})", actual_name, vstatus.label()),
                        extent: RecoveryDataExtent::DiskSpans(vec![(abs_off, est_sz)]),
                    });
                    break;
                }
            }
            s_idx += 1;
        }
        cur += take as u64;
        let pct = (((cur - start_lba) as f32 / span_secs as f32) * 100.0).clamp(0.0, 100.0);
        on_progress(pct, results.len());
    }

    Ok(results)
}

pub fn scan_signature_carving(
    media: &mut RawMediaHandle,
    start_lba: u64,
    sector_count: u64,
    max_results: usize,
) -> Result<Vec<RecoveredArtifactItem>, String> {
    let cancel = AtomicBool::new(false);
    scan_signature_carving_advanced(media, start_lba, sector_count, max_results, &[], &cancel, |_, _| {})
}

pub fn trace_lba_owners(
    media: &mut RawMediaHandle,
    target_lba: u64,
) -> Result<Vec<LbaTraceHit>, String> {
    let ss = media.sector_size.max(512) as u64;
    let target_byte = target_lba.saturating_mul(ss);

    // Find partition containing target_lba
    let audit = scan_partitions_and_vbr(media, false)?;
    let mut part_off = 0u64;
    for c in &audit.candidates {
        let pstart = c.start_lba.saturating_mul(ss);
        let pend = pstart.saturating_add(c.sector_count.saturating_mul(ss));
        if target_byte >= pstart && target_byte < pend {
            part_off = pstart;
            break;
        }
    }

    let opts = RecoveryScanOptions {
        depth: ScanDepthMode::Deep,
        mode: RecoveryScanMode::FilesystemAndJournal,
        include_live_active: true,
        partition_offset_bytes: Some(part_off),
        carve_start_lba: 0,
        carve_sector_count: 0,
        max_results: 20_000,
    };
    let cancel = AtomicBool::new(false);
    let artifacts = scan_deleted_files_advanced(media, &opts, &cancel, |_| {})?;

    let mut hits = Vec::new();
    for it in artifacts {
        if let RecoveryDataExtent::DiskSpans(ref spans) = it.extent {
            let mut matched_span = None;
            for &(off, len) in spans {
                if target_byte >= off && target_byte < off.saturating_add(len) {
                    let end_lba = off.saturating_add(len.max(1)).saturating_sub(1) / ss;
                    matched_span = Some((off / ss, end_lba));
                    break;
                }
            }
            if let Some((s_lba, e_lba)) = matched_span {
                hits.push(LbaTraceHit {
                    filename: it.filename,
                    full_path: it.full_path,
                    filesystem: it.filesystem,
                    status_label: if it.is_active {
                        "활성 파일 소유".to_string()
                    } else {
                        format!("삭제 파일 ({})", it.source_kind.short_label())
                    },
                    file_size: it.size_bytes,
                    start_lba: it.start_lba,
                    extent_summary: format!("LBA {}..{} ({} extents)", s_lba, e_lba, spans.len()),
                    inode_or_record: it.id as u64,
                });
            }
        }
    }
    Ok(hits)
}

pub fn read_recovered_item_preview(
    media: &mut RawMediaHandle,
    item: &RecoveredArtifactItem,
    max_bytes: usize,
) -> ArtifactPreviewData {
    let take = max_bytes.clamp(64, 8192);
    let bytes = match &item.extent {
        RecoveryDataExtent::Resident(b) => b[..b.len().min(take)].to_vec(),
        RecoveryDataExtent::DiskSpans(spans) => {
            if let Some(&(off, len)) = spans.first() {
                media
                    .read_decrypted_bytes(off, (len as usize).min(take))
                    .unwrap_or_default()
            } else {
                Vec::new()
            }
        }
    };

    let mut hex_out = String::new();
    for (row, chunk) in bytes[..bytes.len().min(512)].chunks(16).enumerate() {
        hex_out.push_str(&format!("{:04X}: ", row * 16));
        for i in 0..16 {
            if i < chunk.len() {
                hex_out.push_str(&format!("{:02X} ", chunk[i]));
            } else {
                hex_out.push_str("   ");
            }
        }
        hex_out.push('|');
        for &b in chunk {
            if b.is_ascii_graphic() || b == b' ' {
                hex_out.push(b as char);
            } else {
                hex_out.push('.');
            }
        }
        hex_out.push('\n');
    }

    let text_snippet: String = bytes[..bytes.len().min(1024)]
        .iter()
        .map(|&b| if b == b'\n' || b == b'\r' || b == b'\t' || (b >= 0x20 && b < 0x7F) { b as char } else { '.' })
        .collect();

    let inspect = inspect_carve_buffer_bytes(&bytes);
    let summary = format!(
        "경로: {}\n크기: {} bytes | 엔트로피: {:.2} bits/B | CRC32: {}\n출처: {} | 충돌 상태: {} ({}%)\n헤더 판별: {} ({})",
        item.full_path,
        item.size_bytes,
        inspect.shannon_entropy,
        inspect.crc32_hex,
        item.original_name_source,
        item.collision_status.label(),
        item.collision_pct,
        inspect.signature_name,
        inspect.validation_status.label()
    );

    ArtifactPreviewData {
        hex_lines: hex_out,
        text_snippet,
        metadata_summary: summary,
        shannon_entropy: inspect.shannon_entropy,
        crc32_hex: inspect.crc32_hex,
        validation_status: inspect.validation_status,
    }
}

pub fn extract_recovered_item_to_file_advanced(
    media: &mut RawMediaHandle,
    item: &RecoveredArtifactItem,
    dest_dir: &Path,
    preserve_hierarchy: bool,
) -> Result<ExtractionReport, String> {
    let volumes = get_volume_mappings();
    if let Some(blocked) = is_output_path_blocked_by_source(&media.target, dest_dir, &volumes) {
        return Err(blocked);
    }

    let rel_path = if preserve_hierarchy {
        sanitize_rel_path_win(&item.full_path, &item.filename)
    } else {
        PathBuf::from(sanitize_filename_win(&item.filename))
    };

    let mut out_path = dest_dir.join(&rel_path);
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("복구 대상 폴더 생성 실패 ({}): {}", parent.display(), e))?;
    }
    if out_path.exists() {
        let file_name = out_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("recovered.bin");
        let uniq = format!("recovered_{}_{}", item.id, file_name);
        out_path = out_path
            .parent()
            .unwrap_or(dest_dir)
            .join(uniq);
    }

    let mut out = File::create(&out_path)
        .map_err(|e| format!("추출 파일 생성 실패 ({}): {}", out_path.display(), e))?;

    let mut crc_acc = 0xFFFF_FFFFu32;
    let mut bytes_written = 0u64;
    let mut zero_padded_sectors = 0u64;
    let ss = media.sector_size.max(512) as usize;
    let mut first_block_sample: Vec<u8> = Vec::new();

    match &item.extent {
        RecoveryDataExtent::Resident(bytes) => {
            out.write_all(bytes)
                .map_err(|e| format!("상주 데이터 기록 실패: {}", e))?;
            crc_acc = crate::crc32_slice8_update(crc_acc, bytes);
            bytes_written = bytes.len() as u64;
            first_block_sample = bytes[..bytes.len().min(4096)].to_vec();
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
                    match media.read_decrypted_bytes(off + pos, chunk) {
                        Ok(buf) if !buf.is_empty() => {
                            if first_block_sample.is_empty() {
                                first_block_sample = buf[..buf.len().min(4096)].to_vec();
                            }
                            out.write_all(&buf)
                                .map_err(|e| format!("디스크 추출 쓰기 실패: {}", e))?;
                            crc_acc = crate::crc32_slice8_update(crc_acc, &buf);
                            bytes_written += buf.len() as u64;
                            pos += buf.len() as u64;
                            rem = rem.saturating_sub(buf.len() as u64);
                        }
                        _ => {
                            // Fault-tolerant sector-by-sector recovery fallback with 0x00 zero-padding on bad sectors
                            let mut sub_pos = 0usize;
                            while sub_pos < chunk {
                                let step = (chunk - sub_pos).min(ss);
                                let sec_buf = match media.read_decrypted_bytes(off + pos + (sub_pos as u64), step) {
                                    Ok(b) if b.len() == step => b,
                                    _ => {
                                        zero_padded_sectors += 1;
                                        vec![0u8; step]
                                    }
                                };
                                out.write_all(&sec_buf)
                                    .map_err(|e| format!("폴백 섹터 쓰기 실패: {}", e))?;
                                crc_acc = crate::crc32_slice8_update(crc_acc, &sec_buf);
                                bytes_written += step as u64;
                                sub_pos += step;
                            }
                            pos += chunk as u64;
                            rem = rem.saturating_sub(chunk as u64);
                        }
                    }
                }
            }
        }
    }
    out.flush()
        .map_err(|e| format!("추출 파일 Flush 실패: {}", e))?;

    let final_crc = crc_acc ^ 0xFFFF_FFFF;
    let vstatus = if bytes_written == 0 || zero_padded_sectors * (ss as u64) >= bytes_written {
        ValidationStatus::ZeroFilled
    } else if !first_block_sample.is_empty() {
        inspect_carve_buffer_bytes(&first_block_sample).validation_status
    } else {
        item.validation_status
    };

    Ok(ExtractionReport {
        out_path,
        bytes_written,
        zero_padded_sectors,
        validation_status: vstatus,
        crc32_hex: format!("0x{:08X}", final_crc),
    })
}

pub fn extract_recovered_item_to_file(
    media: &mut RawMediaHandle,
    item: &RecoveredArtifactItem,
    dest_dir: &Path,
) -> Result<PathBuf, String> {
    extract_recovered_item_to_file_advanced(media, item, dest_dir, false).map(|r| r.out_path)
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
    let est_clone_bytes = total_sectors.saturating_mul(media.sector_size.max(512) as u64);
    if let Some(fat_blk) = check_fat32_4gb_file_limit(dest_image, &volumes, est_clone_bytes) {
        return Err(fat_blk);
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
        "{{\n  \"version\": \"5.1.0\",\n  \"winpe\": {},\n  \"driveCount\": {},\n  \"drives\": [\n{}\n  ]\n}}",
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

    #[test]
    fn sanitize_rel_path_blocks_traversal_and_reserved_names() {
        let safe = sanitize_rel_path_win("C:\\Users\\..\\CON\\NUL.txt", "fallback.bin");
        assert_eq!(safe, PathBuf::from("Users").join("_CON").join("_NUL.txt"));
    }

    #[test]
    fn inspect_carve_recognizes_png_with_exact_iend() {
        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1A\n");
        // IHDR (len 4)
        png.extend_from_slice(&4u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&[0u8; 4]);
        png.extend_from_slice(&[0u8; 4]); // crc
        // IEND (len 0)
        png.extend_from_slice(&0u32.to_be_bytes());
        png.extend_from_slice(b"IEND");
        png.extend_from_slice(&[0xAE, 0x42, 0x60, 0x82]);
        png.extend_from_slice(&[0xFF; 32]); // trailing garbage

        let hit = inspect_carve_buffer_bytes(&png);
        assert_eq!(hit.extension, "PNG");
        assert!(hit.footer_detected);
        assert_eq!(hit.estimated_size, png.len() - 32);
        assert_eq!(hit.validation_status, ValidationStatus::VerifiedValid);
    }

    #[test]
    fn ntfs_collision_checks_bitmap_bits() {
        let bm = [0b0000_0101u8]; // clusters 0 and 2 allocated; 1, 3..7 free
        let (st_ok, pct_ok, _) = evaluate_ntfs_collision(&bm, &[(1, 1), (3, 3)]);
        assert_eq!(st_ok, CollisionStatus::Intact);
        assert_eq!(pct_ok, 0);

        let (st_part, pct_part, _) = evaluate_ntfs_collision(&bm, &[(0, 4)]);
        assert_eq!(st_part, CollisionStatus::HeavilyOverwritten);
        assert_eq!(pct_part, 50);
    }

    #[test]
    fn corrupted_gpt_entry_size_does_not_overflow_or_oom() {
        let tmp = std::env::temp_dir().join("ds_corrupt_gpt_test.img");
        let mut img = vec![0u8; 64 * 512];
        // Valid protective MBR at LBA 0
        img[510] = 0x55;
        img[511] = 0xAA;
        // Primary GPT header at LBA 1 with malicious u32::MAX entry size & huge entry LBA
        let gpt = &mut img[512..1024];
        gpt[0..8].copy_from_slice(b"EFI PART");
        gpt[12..16].copy_from_slice(&92u32.to_le_bytes());
        gpt[72..80].copy_from_slice(&2u64.to_le_bytes());
        gpt[80..84].copy_from_slice(&128u32.to_le_bytes());
        gpt[84..88].copy_from_slice(&u32::MAX.to_le_bytes());
        fs::write(&tmp, &img).unwrap();

        let mut mh = RawMediaHandle::open_readonly(MediaTarget::ImageFile(tmp.clone())).unwrap();
        let report = scan_partitions_and_vbr(&mut mh, false).unwrap();
        let _ = fs::remove_file(&tmp);
        assert!(report.gpt_primary_valid);
        assert!(!report.gpt_primary_header_crc_ok);
    }

    #[test]
    fn winpe_safe_output_picker_skips_boot_and_source_prefers_removable() {
        let vols = vec![
            WinpeVolumeDetail {
                letter: "X:".into(),
                label: "Boot".into(),
                filesystem: "NTFS".into(),
                drive_type: 6,
                drive_index: Some(9),
                free_bytes: 512 * 1024 * 1024,
                total_bytes: 512 * 1024 * 1024,
                is_winpe_boot: true,
                is_offline_windows: false,
                is_writable_candidate: false,
            },
            WinpeVolumeDetail {
                letter: "C:".into(),
                label: "Windows".into(),
                filesystem: "NTFS".into(),
                drive_type: 3,
                drive_index: Some(0),
                free_bytes: 200 * 1024 * 1024 * 1024,
                total_bytes: 500 * 1024 * 1024 * 1024,
                is_winpe_boot: false,
                is_offline_windows: true,
                is_writable_candidate: true,
            },
            WinpeVolumeDetail {
                letter: "D:".into(),
                label: "Data".into(),
                filesystem: "NTFS".into(),
                drive_type: 3,
                drive_index: Some(1),
                free_bytes: 100 * 1024 * 1024 * 1024,
                total_bytes: 500 * 1024 * 1024 * 1024,
                is_winpe_boot: false,
                is_offline_windows: false,
                is_writable_candidate: true,
            },
            WinpeVolumeDetail {
                letter: "E:".into(),
                label: "RescueUSB".into(),
                filesystem: "exFAT".into(),
                drive_type: 2,
                drive_index: Some(2),
                free_bytes: 64 * 1024 * 1024 * 1024,
                total_bytes: 64 * 1024 * 1024 * 1024,
                is_winpe_boot: false,
                is_offline_windows: false,
                is_writable_candidate: true,
            },
        ];

        // Scanning PhysicalDrive 0 (C:): recommends removable E:\DiskSentinel_Recovery
        let rec = suggest_safe_winpe_output_root(
            &vols,
            Some(&MediaTarget::PhysicalDrive(0)),
            16 * 1024 * 1024,
        );
        assert_eq!(rec.as_deref(), Some("E:\\DiskSentinel_Recovery"));

        // Scanning PhysicalDrive 2 (USB E:): skips E: and X:, falls back to D: (non-OS)
        let rec2 = suggest_safe_winpe_output_root(
            &vols,
            Some(&MediaTarget::PhysicalDrive(2)),
            16 * 1024 * 1024,
        );
        assert_eq!(rec2.as_deref(), Some("D:\\DiskSentinel_Recovery"));

        // RAM disk risk check catches X:\ large write in WinPE
        let risk = check_winpe_ramdisk_write_risk(
            Path::new("X:\\clone.img"),
            true,
            "X:",
            32 * 1024 * 1024,
            100 * 1024 * 1024,
        );
        assert!(risk.is_some());
    }

    #[test]
    fn bad_lba_csv_and_winpe_tool_gate_work() {
        let csv = build_bad_lba_csv(&[(100, 125.5, 3), (200, 999.0, 5)], 512);
        assert!(csv.contains("100,51200,125.50,3,SLOW"));
        assert!(csv.contains("200,102400,999.00,5,BAD_CRITICAL"));
        // Outside WinPE simulation, power/tool/driver/attr actions are rejected safely
        assert!(execute_winpe_power_action("reboot").is_err() || is_winpe_environment());
        assert!(install_winpe_inf_driver(Path::new("driver.inf")).is_err() || is_winpe_environment());
        assert!(set_physical_disk_attributes(0, Some(true), Some(true)).is_err() || is_winpe_environment());
    }

    #[test]
    fn fat32_4gb_limit_and_diagnostic_bundle_work() {
        let vols = vec![
            VolumeMapping {
                letter: "F:".into(),
                label: "FAT32USB".into(),
                filesystem: "FAT32".into(),
                drive_type: 2,
                drive_index: Some(4),
                start_offset_bytes: 0,
                length_bytes: 32 * 1024 * 1024 * 1024,
            },
            VolumeMapping {
                letter: "E:".into(),
                label: "EXFATUSB".into(),
                filesystem: "exFAT".into(),
                drive_type: 2,
                drive_index: Some(5),
                start_offset_bytes: 0,
                length_bytes: 64 * 1024 * 1024 * 1024,
            },
        ];

        assert!(check_fat32_4gb_file_limit(
            Path::new("F:\\DiskSentinel_Recovery\\disk0.img"),
            &vols,
            FAT32_MAX_SINGLE_FILE_BYTES + 1
        )
        .is_some());
        assert!(check_fat32_4gb_file_limit(
            Path::new("F:\\DiskSentinel_Recovery\\small.img"),
            &vols,
            1024 * 1024 * 1024
        )
        .is_none());
        assert!(check_fat32_4gb_file_limit(
            Path::new("E:\\DiskSentinel_Recovery\\disk0.img"),
            &vols,
            16 * 1024 * 1024 * 1024
        )
        .is_none());

        let tmp_dir = std::env::temp_dir().join("ds_winpe_diag_bundle_test");
        let _ = fs::remove_dir_all(&tmp_dir);
        let saved = save_winpe_diagnostic_bundle(&tmp_dir, "Test WinPE Log", Some("lba,byte_offset\r\n1,512\r\n")).unwrap();
        assert!(saved.is_file());
        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
