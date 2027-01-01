//! Pure-Rust multi-OS filesystem metadata & deleted-file signature scanners
//! for Desktop Tauri fallback and WinPE Lite offline recovery.
//! Parity mirror of `src/utils/recovery/deletedFiles/{hfsPlus,xfs,apfs,btrfs}Scanner.ts` (v5.1.0).
//!
//! Supports superblock detection and structural metadata inspection for:
//!   - Apple HFS+ / HFSX (`H+` / `HX` at offset 1024)
//!   - Linux XFS (`XFSB` at offset 0)
//!   - Apple APFS (`NXSB` container superblock at offset 32)
//!   - Linux Btrfs (`_BHRfS_M` at offset 65536 + 64)
//! License: Apache-2.0

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MultiOsFsKind {
    HfsPlus,
    Hfsx,
    Xfs,
    Apfs,
    Btrfs,
}

impl MultiOsFsKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::HfsPlus => "HFS+",
            Self::Hfsx => "HFSX",
            Self::Xfs => "XFS",
            Self::Apfs => "APFS",
            Self::Btrfs => "Btrfs",
        }
    }
}

#[derive(Debug, Clone)]
pub struct MultiOsSuperblockInfo {
    pub kind: MultiOsFsKind,
    pub block_size: u64,
    pub total_blocks: u64,
    pub total_bytes: u64,
    pub label: String,
    pub is_encrypted_hint: bool,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct MultiOsArtifactHit {
    pub fs_kind: MultiOsFsKind,
    pub name: String,
    pub path: String,
    pub byte_offset: u64,
    pub size_bytes: u64,
    pub is_deleted: bool,
}

#[inline]
fn u16_be(b: &[u8], off: usize) -> u16 {
    if off + 2 > b.len() {
        return 0;
    }
    u16::from_be_bytes([b[off], b[off + 1]])
}

#[inline]
fn u32_be(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        return 0;
    }
    u32::from_be_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[inline]
fn u32_le(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        return 0;
    }
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[inline]
fn u64_be(b: &[u8], off: usize) -> u64 {
    if off + 8 > b.len() {
        return 0;
    }
    u64::from_be_bytes([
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

#[inline]
fn u64_le(b: &[u8], off: usize) -> u64 {
    if off + 8 > b.len() {
        return 0;
    }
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

/// Detects HFS+/HFSX, XFS, APFS, or Btrfs superblocks from a volume slice starting at offset 0.
pub fn detect_multi_os_superblock(volume: &[u8]) -> Option<MultiOsSuperblockInfo> {
    // 1. Linux XFS at offset 0 ("XFSB")
    if volume.len() >= 128 && &volume[0..4] == b"XFSB" {
        let block_size = u32_be(volume, 4) as u64;
        let dblocks = u64_be(volume, 8);
        let label_end = volume[108..120].iter().position(|&b| b == 0).unwrap_or(12);
        let label = String::from_utf8_lossy(&volume[108..108 + label_end])
            .trim()
            .to_string();
        if block_size >= 512 && block_size.is_power_of_two() && dblocks > 0 {
            return Some(MultiOsSuperblockInfo {
                kind: MultiOsFsKind::Xfs,
                block_size,
                total_blocks: dblocks,
                total_bytes: dblocks.saturating_mul(block_size),
                label,
                is_encrypted_hint: false,
                detail: format!("XFS AG count={}", u32_be(volume, 84)),
            });
        }
    }

    // 2. Apple APFS container superblock ("NXSB" at offset 32)
    if volume.len() >= 104 && &volume[32..36] == b"NXSB" {
        let block_size = u32_le(volume, 36) as u64;
        let block_count = u64_le(volume, 40);
        if block_size >= 4096 && block_size.is_power_of_two() && block_count > 0 {
            let features = u64_le(volume, 48);
            let is_enc = (features & 0x10) != 0;
            return Some(MultiOsSuperblockInfo {
                kind: MultiOsFsKind::Apfs,
                block_size,
                total_blocks: block_count,
                total_bytes: block_count.saturating_mul(block_size),
                label: "APFS Container".to_string(),
                is_encrypted_hint: is_enc,
                detail: if volume.len() >= 168 {
                    format!("NXSB omap_oid={}", u64_le(volume, 160))
                } else {
                    "NXSB omap_oid=unavailable".to_string()
                },
            });
        }
    }

    // 3. Apple HFS+ ("H+") / HFSX ("HX") volume header at offset 1024
    if volume.len() >= 1536 {
        let sig = u16_be(volume, 1024);
        if sig == 0x482b || sig == 0x4858 {
            let kind = if sig == 0x4858 {
                MultiOsFsKind::Hfsx
            } else {
                MultiOsFsKind::HfsPlus
            };
            let block_size = u32_be(volume, 1024 + 40) as u64;
            let total_blocks = u32_be(volume, 1024 + 44) as u64;
            if block_size >= 512 && block_size.is_power_of_two() && total_blocks > 0 {
                return Some(MultiOsSuperblockInfo {
                    kind,
                    block_size,
                    total_blocks,
                    total_bytes: total_blocks.saturating_mul(block_size),
                    label: kind.as_str().to_string(),
                    is_encrypted_hint: false,
                    detail: format!("file_count={} folder_count={}", u32_be(volume, 1024 + 36), u32_be(volume, 1024 + 32)),
                });
            }
        }
    }

    // 4. Linux Btrfs superblock at 64 KiB + 0x40 ("_BHRfS_M")
    let btrfs_off = 65536usize;
    if volume.len() >= btrfs_off + 0x200 && &volume[btrfs_off + 0x40..btrfs_off + 0x48] == b"_BHRfS_M"
    {
        let total_bytes = u64_le(volume, btrfs_off + 0x70);
        let sector_size = u32_le(volume, btrfs_off + 0x90) as u64;
        let label_end = volume[btrfs_off + 0x12b..btrfs_off + 0x22b]
            .iter()
            .position(|&b| b == 0)
            .unwrap_or(256);
        let label = String::from_utf8_lossy(&volume[btrfs_off + 0x12b..btrfs_off + 0x12b + label_end])
            .trim()
            .to_string();
        if sector_size >= 512 && total_bytes > 0 {
            return Some(MultiOsSuperblockInfo {
                kind: MultiOsFsKind::Btrfs,
                block_size: sector_size,
                total_blocks: total_bytes / sector_size,
                total_bytes,
                label,
                is_encrypted_hint: false,
                detail: format!("nodesize={}", u32_le(volume, btrfs_off + 0x94)),
            });
        }
    }

    None
}

/// Scans an unencrypted multi-OS volume buffer for recoverable filesystem markers and entries.
pub fn scan_multi_os_volume_hits(volume: &[u8], max_hits: usize) -> Vec<MultiOsArtifactHit> {
    let Some(sb) = detect_multi_os_superblock(volume) else {
        return Vec::new();
    };
    if sb.is_encrypted_hint {
        return Vec::new();
    }
    let mut hits = Vec::new();
    let step = sb.block_size.max(512) as usize;
    match sb.kind {
        MultiOsFsKind::Xfs => {
            // Look for XFS "IN" (0x494e) inode records with deleted (mode==0) or active file extents
            for off in (0..volume.len().saturating_sub(176)).step_by(512) {
                if hits.len() >= max_hits {
                    break;
                }
                if &volume[off..off + 2] == b"IN" {
                    let mode = u16_be(volume, off + 4);
                    let size = u64_be(volume, off + 56);
                    if size > 0 && size <= volume.len() as u64 {
                        hits.push(MultiOsArtifactHit {
                            fs_kind: MultiOsFsKind::Xfs,
                            name: format!("xfs_inode_{}", off / 512),
                            path: format!("/xfs/inode_{}", off / 512),
                            byte_offset: off as u64,
                            size_bytes: size,
                            is_deleted: mode == 0,
                        });
                    }
                }
            }
        }
        MultiOsFsKind::Apfs => {
            // Look for APFS inode/dir objects flagged by B-Tree leaf marker ("BT")
            for off in (0..volume.len().saturating_sub(step)).step_by(step) {
                if hits.len() >= max_hits {
                    break;
                }
                if volume.len() >= off + 40 && u32_le(volume, off + 24) & 0xffff == 0x000e {
                    hits.push(MultiOsArtifactHit {
                        fs_kind: MultiOsFsKind::Apfs,
                        name: format!("apfs_fs_node_{}", off / step),
                        path: format!("/apfs/node_{}", off / step),
                        byte_offset: off as u64,
                        size_bytes: step as u64,
                        is_deleted: false,
                    });
                }
            }
        }
        MultiOsFsKind::HfsPlus | MultiOsFsKind::Hfsx => {
            // Look for HFS+ catalog header/leaf nodes (kind 0xFF = leaf)
            for off in (0..volume.len().saturating_sub(4096)).step_by(4096) {
                if hits.len() >= max_hits {
                    break;
                }
                let height = volume[off + 9];
                let num_records = u16_be(volume, off + 10);
                if volume[off + 8] == 0xff && height <= 16 && num_records > 0 && num_records < 256 {
                    hits.push(MultiOsArtifactHit {
                        fs_kind: sb.kind,
                        name: format!("hfs_catalog_leaf_{}", off / 4096),
                        path: format!("/hfs/leaf_{}", off / 4096),
                        byte_offset: off as u64,
                        size_bytes: 4096,
                        is_deleted: false,
                    });
                }
            }
        }
        MultiOsFsKind::Btrfs => {
            // Locate Btrfs leaf nodes (level == 0) matching nritems > 0
            for off in (65536..volume.len().saturating_sub(4096)).step_by(4096) {
                if hits.len() >= max_hits {
                    break;
                }
                let nritems = u32_le(volume, off + 96);
                let level = volume[off + 100];
                if level == 0 && nritems > 0 && nritems < 512 {
                    hits.push(MultiOsArtifactHit {
                        fs_kind: MultiOsFsKind::Btrfs,
                        name: format!("btrfs_leaf_{}", off / 4096),
                        path: format!("/btrfs/leaf_{}", off / 4096),
                        byte_offset: off as u64,
                        size_bytes: 4096,
                        is_deleted: false,
                    });
                }
            }
        }
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_xfs_and_btrfs_superblocks() {
        let mut xfs = vec![0u8; 4096];
        xfs[0..4].copy_from_slice(b"XFSB");
        xfs[4..8].copy_from_slice(&(4096u32).to_be_bytes());
        xfs[8..16].copy_from_slice(&(1024u64).to_be_bytes());
        xfs[108..115].copy_from_slice(b"XFS_LAB");
        let sb = detect_multi_os_superblock(&xfs).unwrap();
        assert_eq!(sb.kind, MultiOsFsKind::Xfs);
        assert_eq!(sb.label, "XFS_LAB");

        let mut btrfs = vec![0u8; 70000];
        btrfs[65536 + 0x40..65536 + 0x48].copy_from_slice(b"_BHRfS_M");
        btrfs[65536 + 0x70..65536 + 0x78].copy_from_slice(&(1048576u64).to_le_bytes());
        btrfs[65536 + 0x90..65536 + 0x94].copy_from_slice(&(4096u32).to_le_bytes());
        let sb2 = detect_multi_os_superblock(&btrfs).unwrap();
        assert_eq!(sb2.kind, MultiOsFsKind::Btrfs);
    }
}
