//! Read-only virtual & forensic disk image container parsers for Desktop Tauri and WinPE Lite.
//! Parity mirror of `src/utils/imageContainers.ts` (v5.1.0).
//!
//! Supports:
//!   - Microsoft VHD (Fixed & Dynamic `conectix` / `cxsparse`)
//!   - Microsoft VHDX (`vhdxfile` header, Region Table, Metadata & BAT state-6 mapping)
//!   - VMware VMDK Sparse (`KDMV` grain directory / grain table)
//!   - QEMU QCOW2 (`QFI\xfb` L1/L2 uncompressed cluster table)
//!   - EnCase EWF E01 (`EVF\x09\x0d\x0a\xff\x00` volume/sectors/table bounded chunk index)
//!
//! Zero external crates required — reads cleanly through any `ContainerByteSource`.
//! License: Apache-2.0

use std::io::{Read, Seek, SeekFrom};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContainerFormat {
    Raw,
    VhdFixed,
    VhdDynamic,
    Vhdx,
    VmdkSparse,
    Qcow2,
    EwfE01,
}

impl ContainerFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            ContainerFormat::Raw => "raw",
            ContainerFormat::VhdFixed => "vhd-fixed",
            ContainerFormat::VhdDynamic => "vhd-dynamic",
            ContainerFormat::Vhdx => "vhdx",
            ContainerFormat::VmdkSparse => "vmdk-sparse",
            ContainerFormat::Qcow2 => "qcow2",
            ContainerFormat::EwfE01 => "ewf-e01",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ContainerInfo {
    pub format: ContainerFormat,
    pub virtual_size_bytes: u64,
    pub sector_size: u32,
    pub block_size_bytes: u64,
    pub description: String,
    pub supports_compressed_chunks: bool,
}

pub trait ContainerByteSource {
    fn len(&self) -> u64;
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
    fn read_at(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, String>;
}

pub struct MemoryByteSource {
    bytes: Vec<u8>,
}

impl MemoryByteSource {
    pub fn new(bytes: Vec<u8>) -> Self {
        Self { bytes }
    }
}

impl ContainerByteSource for MemoryByteSource {
    fn len(&self) -> u64 {
        self.bytes.len() as u64
    }

    fn read_at(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, String> {
        let total = self.bytes.len() as u64;
        if offset >= total || len == 0 {
            return Ok(Vec::new());
        }
        let start = offset as usize;
        let end = start.saturating_add(len).min(self.bytes.len());
        Ok(self.bytes[start..end].to_vec())
    }
}

pub struct FileByteSource {
    file: std::fs::File,
    size: u64,
}

impl FileByteSource {
    pub fn open(path: &std::path::Path) -> Result<Self, String> {
        let file = std::fs::File::open(path).map_err(|e| format!("Container open failed: {e}"))?;
        let size = file
            .metadata()
            .map_err(|e| format!("Container metadata failed: {e}"))?
            .len();
        Ok(Self { file, size })
    }
}

impl ContainerByteSource for FileByteSource {
    fn len(&self) -> u64 {
        self.size
    }

    fn read_at(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, String> {
        if offset >= self.size || len == 0 {
            return Ok(Vec::new());
        }
        let take = len.min((self.size - offset) as usize);
        self.file
            .seek(SeekFrom::Start(offset))
            .map_err(|e| format!("Container seek failed: {e}"))?;
        let mut buf = vec![0u8; take];
        let mut read_total = 0usize;
        while read_total < take {
            let n = self
                .file
                .read(&mut buf[read_total..])
                .map_err(|e| format!("Container read failed: {e}"))?;
            if n == 0 {
                break;
            }
            read_total += n;
        }
        buf.truncate(read_total);
        Ok(buf)
    }
}

#[inline]
fn u16_le(b: &[u8], off: usize) -> u16 {
    if off + 2 > b.len() {
        return 0;
    }
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
fn u32_le(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        return 0;
    }
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[inline]
fn u32_be(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        return 0;
    }
    u32::from_be_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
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

#[derive(Debug, Clone)]
struct EwfChunkEntry {
    offset: u64,
    size_hint: u64,
    is_compressed: bool,
}

#[derive(Debug, Clone)]
enum ContainerLayout {
    Raw,
    VhdFixed,
    VhdDynamic {
        block_size: u64,
        bitmap_bytes: u64,
        bat: Vec<u32>,
    },
    Vhdx {
        block_size: u64,
        sector_size: u32,
        bat: Vec<u64>,
    },
    VmdkSparse {
        grain_size_bytes: u64,
        gt_entries: u32,
        gds: Vec<u32>,
    },
    Qcow2 {
        cluster_size: u64,
        l2_entries: u64,
        l1: Vec<u64>,
    },
    EwfE01 {
        chunk_size: u64,
        sector_size: u32,
        chunks: Vec<EwfChunkEntry>,
    },
}

pub struct VirtualDiskContainer<S: ContainerByteSource> {
    source: S,
    pub info: ContainerInfo,
    layout: ContainerLayout,
}

impl<S: ContainerByteSource> VirtualDiskContainer<S> {
    pub fn open(mut source: S) -> Result<Self, String> {
        let total = source.len();
        if total >= 512 {
            if let Ok(footer) = source.read_at(total - 512, 512) {
                if footer.len() == 512 && &footer[0..8] == b"conectix" {
                    let disk_type = u32_be(&footer, 60);
                    let virtual_size = u64_be(&footer, 48);
                    if disk_type == 2 {
                        return Ok(Self {
                            source,
                            info: ContainerInfo {
                                format: ContainerFormat::VhdFixed,
                                virtual_size_bytes: virtual_size.min(total - 512),
                                sector_size: 512,
                                block_size_bytes: 512,
                                description: "Microsoft VHD (Fixed)".to_string(),
                                supports_compressed_chunks: false,
                            },
                            layout: ContainerLayout::VhdFixed,
                        });
                    }
                    if disk_type == 3 {
                        let dyn_off = u64_be(&footer, 16);
                        if dyn_off.saturating_add(1024) <= total {
                            let dyn_hdr = source.read_at(dyn_off, 1024)?;
                            if dyn_hdr.len() >= 64 && &dyn_hdr[0..8] == b"cxsparse" {
                                let table_off = u64_be(&dyn_hdr, 16);
                                let max_entries = u32_be(&dyn_hdr, 28) as usize;
                                let block_size = u32_be(&dyn_hdr, 32).max(512) as u64;
                                let bat_bytes = max_entries.min(1_048_576).saturating_mul(4);
                                if table_off.saturating_add(bat_bytes as u64) <= total {
                                    let raw_bat = source.read_at(table_off, bat_bytes)?;
                                    let count = raw_bat.len() / 4;
                                    let mut bat = Vec::with_capacity(count);
                                    for i in 0..count {
                                        bat.push(u32_be(&raw_bat, i * 4));
                                    }
                                    let sectors_per_blk = (block_size / 512).max(1);
                                    let raw_bm = (sectors_per_blk + 7) / 8;
                                    let bitmap_bytes = ((raw_bm + 511) / 512) * 512;
                                    return Ok(Self {
                                        source,
                                        info: ContainerInfo {
                                            format: ContainerFormat::VhdDynamic,
                                            virtual_size_bytes: virtual_size,
                                            sector_size: 512,
                                            block_size_bytes: block_size,
                                            description: "Microsoft VHD (Dynamic)".to_string(),
                                            supports_compressed_chunks: false,
                                        },
                                        layout: ContainerLayout::VhdDynamic {
                                            block_size,
                                            bitmap_bytes,
                                            bat,
                                        },
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        if total >= 256 {
            let head = source.read_at(0, 256.min(total as usize))?;

            if head.len() >= 8 && &head[0..8] == b"vhdxfile" && total >= 256 * 1024 {
                if let Some(vhdx) = try_open_vhdx_layout(&mut source)? {
                    return Ok(Self {
                        source,
                        info: vhdx.0,
                        layout: vhdx.1,
                    });
                }
            }

            if head.len() >= 76 && &head[0..4] == b"KDMV" {
                if let Some(vmdk) = try_open_vmdk_layout(&mut source, &head)? {
                    return Ok(Self {
                        source,
                        info: vmdk.0,
                        layout: vmdk.1,
                    });
                }
            }

            if head.len() >= 104 && &head[0..4] == b"QFI\xfb" {
                if let Some(qcow2) = try_open_qcow2_layout(&mut source, &head)? {
                    return Ok(Self {
                        source,
                        info: qcow2.0,
                        layout: qcow2.1,
                    });
                }
            }

            if head.len() >= 13 && &head[0..8] == [0x45, 0x56, 0x46, 0x09, 0x0d, 0x0a, 0xff, 0x00] {
                if let Some(ewf) = try_open_ewf_layout(&mut source)? {
                    return Ok(Self {
                        source,
                        info: ewf.0,
                        layout: ewf.1,
                    });
                }
            }
        }

        Ok(Self {
            source,
            info: ContainerInfo {
                format: ContainerFormat::Raw,
                virtual_size_bytes: total,
                sector_size: 512,
                block_size_bytes: 512,
                description: "Raw Flat Disk Image".to_string(),
                supports_compressed_chunks: false,
            },
            layout: ContainerLayout::Raw,
        })
    }

    pub fn read_virtual(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, String> {
        let total = self.info.virtual_size_bytes;
        if offset >= total || len == 0 {
            return Ok(Vec::new());
        }
        let target_len = len.min((total - offset) as usize);
        match &self.layout {
            ContainerLayout::Raw | ContainerLayout::VhdFixed => {
                let mut out = self.source.read_at(offset, target_len)?;
                out.resize(target_len, 0);
                Ok(out)
            }
            ContainerLayout::VhdDynamic {
                block_size,
                bitmap_bytes,
                bat,
            } => {
                let bs = *block_size;
                let bm = *bitmap_bytes;
                let bat_ref = bat.clone();
                let mut out = vec![0u8; target_len];
                let mut cur = 0usize;
                while cur < target_len {
                    let gpos = offset.saturating_add(cur as u64);
                    let blk_idx = (gpos / bs) as usize;
                    let off_in_blk = gpos % bs;
                    let take = (target_len - cur).min((bs - off_in_blk) as usize);
                    if let Some(&sec_off) = bat_ref.get(blk_idx) {
                        if sec_off != u32::MAX {
                            let phys = (sec_off as u64)
                                .saturating_mul(512)
                                .saturating_add(bm)
                                .saturating_add(off_in_blk);
                            let chunk = self.source.read_at(phys, take)?;
                            let copy_len = chunk.len().min(take);
                            out[cur..cur + copy_len].copy_from_slice(&chunk[..copy_len]);
                        }
                    }
                    cur += take;
                }
                Ok(out)
            }
            ContainerLayout::Vhdx {
                block_size,
                bat,
                ..
            } => {
                let bs = *block_size;
                let bat_ref = bat.clone();
                let mut out = vec![0u8; target_len];
                let mut cur = 0usize;
                while cur < target_len {
                    let gpos = offset.saturating_add(cur as u64);
                    let blk_idx = (gpos / bs) as usize;
                    let off_in_blk = gpos % bs;
                    let take = (target_len - cur).min((bs - off_in_blk) as usize);
                    if let Some(&entry) = bat_ref.get(blk_idx) {
                        let state = entry & 0x7;
                        if state == 6 {
                            let file_mb_off = entry & 0xffff_ffff_fff0_0000;
                            let phys = file_mb_off.saturating_add(off_in_blk);
                            let chunk = self.source.read_at(phys, take)?;
                            let copy_len = chunk.len().min(take);
                            out[cur..cur + copy_len].copy_from_slice(&chunk[..copy_len]);
                        }
                    }
                    cur += take;
                }
                Ok(out)
            }
            ContainerLayout::VmdkSparse {
                grain_size_bytes,
                gt_entries,
                gds,
            } => {
                let gs = *grain_size_bytes;
                let gte = (*gt_entries).max(1) as u64;
                let gds_ref = gds.clone();
                let mut out = vec![0u8; target_len];
                let mut cur = 0usize;
                while cur < target_len {
                    let gpos = offset.saturating_add(cur as u64);
                    let grain_idx = gpos / gs;
                    let off_in_grain = gpos % gs;
                    let take = (target_len - cur).min((gs - off_in_grain) as usize);
                    let gd_idx = (grain_idx / gte) as usize;
                    let gt_idx = (grain_idx % gte) as usize;
                    if let Some(&gt_sec) = gds_ref.get(gd_idx) {
                        if gt_sec != 0 {
                            let entry_off = (gt_sec as u64)
                                .saturating_mul(512)
                                .saturating_add((gt_idx as u64).saturating_mul(4));
                            let raw_ent = self.source.read_at(entry_off, 4)?;
                            if raw_ent.len() == 4 {
                                let grain_sec = u32_le(&raw_ent, 0);
                                if grain_sec != 0 {
                                    let phys = (grain_sec as u64)
                                        .saturating_mul(512)
                                        .saturating_add(off_in_grain);
                                    let chunk = self.source.read_at(phys, take)?;
                                    let copy_len = chunk.len().min(take);
                                    out[cur..cur + copy_len].copy_from_slice(&chunk[..copy_len]);
                                }
                            }
                        }
                    }
                    cur += take;
                }
                Ok(out)
            }
            ContainerLayout::Qcow2 {
                cluster_size,
                l2_entries,
                l1,
            } => {
                let cs = *cluster_size;
                let l2e = (*l2_entries).max(1);
                let l1_ref = l1.clone();
                let mut out = vec![0u8; target_len];
                let mut cur = 0usize;
                while cur < target_len {
                    let gpos = offset.saturating_add(cur as u64);
                    let cluster_idx = gpos / cs;
                    let off_in_c = gpos % cs;
                    let take = (target_len - cur).min((cs - off_in_c) as usize);
                    let l1_idx = (cluster_idx / l2e) as usize;
                    let l2_idx = (cluster_idx % l2e) as usize;
                    if let Some(&l1_ent) = l1_ref.get(l1_idx) {
                        let l2_off = l1_ent & 0x00ff_ffff_ffff_fe00;
                        if l2_off != 0 {
                            let l2_raw =
                                self.source.read_at(l2_off.saturating_add((l2_idx as u64) * 8), 8)?;
                            if l2_raw.len() == 8 {
                                let l2_ent = u64_be(&l2_raw, 0);
                                let is_compressed = (l2_ent >> 62) & 1 != 0;
                                if is_compressed {
                                    return Err(format!(
                                        "Compressed QCOW2 cluster at virtual offset 0x{gpos:x} requires zlib/deflate decompression (use Web/Tauri streaming reader)"
                                    ));
                                }
                                let host_off = l2_ent & 0x00ff_ffff_ffff_fe00;
                                if host_off != 0 {
                                    let phys = host_off.saturating_add(off_in_c);
                                    let chunk = self.source.read_at(phys, take)?;
                                    let copy_len = chunk.len().min(take);
                                    out[cur..cur + copy_len].copy_from_slice(&chunk[..copy_len]);
                                }
                            }
                        }
                    }
                    cur += take;
                }
                Ok(out)
            }
            ContainerLayout::EwfE01 {
                chunk_size,
                chunks,
                ..
            } => {
                let cs = *chunk_size;
                let chunks_ref = chunks.clone();
                let mut out = vec![0u8; target_len];
                let mut cur = 0usize;
                while cur < target_len {
                    let gpos = offset.saturating_add(cur as u64);
                    let idx = (gpos / cs) as usize;
                    let off_in_c = gpos % cs;
                    let take = (target_len - cur).min((cs - off_in_c) as usize);
                    if let Some(ent) = chunks_ref.get(idx) {
                        if ent.is_compressed {
                            return Err(format!(
                                "Compressed EWF E01 chunk #{idx} requires zlib decompression (use Web/Tauri streaming reader)"
                            ));
                        }
                        let phys = ent.offset.saturating_add(off_in_c);
                        let read_max = ent.size_hint.min(cs.saturating_add(4));
                        if off_in_c < read_max {
                            let chunk = self.source.read_at(phys, take)?;
                            let copy_len = chunk.len().min(take);
                            out[cur..cur + copy_len].copy_from_slice(&chunk[..copy_len]);
                        }
                    }
                    cur += take;
                }
                Ok(out)
            }
        }
    }
}

fn try_open_vhdx_layout<S: ContainerByteSource>(
    source: &mut S,
) -> Result<Option<(ContainerInfo, ContainerLayout)>, String> {
    // VHDX Region Table starts at offset 192 KiB (0x30000)
    let rt = source.read_at(0x30000, 64 * 1024)?;
    if rt.len() < 16 || &rt[0..4] != b"regi" {
        return Ok(None);
    }
    let count = (u32_le(&rt, 8) as usize).min(2047);
    let bat_guid: [u8; 16] = [
        0x66, 0x77, 0xc2, 0x2d, 0x23, 0xf6, 0x00, 0x42, 0x9d, 0x64, 0x11, 0x5e, 0x9b, 0xfd, 0x4a,
        0x08,
    ];
    let meta_guid: [u8; 16] = [
        0x06, 0xa2, 0x7c, 0x8b, 0x90, 0x47, 0x9a, 0x4b, 0xb8, 0xfe, 0x57, 0x5f, 0x05, 0x0f, 0x88,
        0x6e,
    ];
    let mut bat_off = 0u64;
    let mut bat_len = 0u64;
    let mut meta_off = 0u64;
    let mut meta_len = 0u64;
    for i in 0..count {
        let off = 16 + i * 32;
        if off + 32 > rt.len() {
            break;
        }
        let guid = &rt[off..off + 16];
        let foff = u64_le(&rt, off + 16);
        let flen = u32_le(&rt, off + 24) as u64;
        if guid == bat_guid {
            bat_off = foff;
            bat_len = flen;
        } else if guid == meta_guid {
            meta_off = foff;
            meta_len = flen;
        }
    }
    if meta_off == 0 || meta_len < 64 || bat_off == 0 || bat_len < 8 {
        return Ok(None);
    }
    let meta = source.read_at(meta_off, (meta_len as usize).min(1024 * 1024))?;
    if meta.len() < 32 || &meta[0..8] != b"metadata" {
        return Ok(None);
    }
    let entry_count = (u16_le(&meta, 10) as usize).min(2047);
    let file_params_guid: [u8; 16] = [
        0x37, 0x67, 0xa1, 0xca, 0x36, 0xfa, 0x43, 0x4d, 0xb3, 0xb6, 0x33, 0xf0, 0xaa, 0x44, 0xe7,
        0x6b,
    ];
    let vds_guid: [u8; 16] = [
        0x24, 0x42, 0xa5, 0x2f, 0x1b, 0xcd, 0x76, 0x48, 0xb2, 0x11, 0x5d, 0xbe, 0xd8, 0x3b, 0xf4,
        0xb8,
    ];
    let lss_guid: [u8; 16] = [
        0x1d, 0xbf, 0x41, 0x81, 0x6f, 0xa9, 0x09, 0x47, 0xba, 0x47, 0xf2, 0x33, 0xa8, 0xfa, 0xab,
        0x5f,
    ];
    let mut block_size = 2 * 1024 * 1024u64;
    let mut virtual_size = 0u64;
    let mut sector_size = 512u32;
    for i in 0..entry_count {
        let off = 32 + i * 32;
        if off + 32 > meta.len() {
            break;
        }
        let guid = &meta[off..off + 16];
        let item_off = u32_le(&meta, off + 16) as usize;
        let item_len = u32_le(&meta, off + 20) as usize;
        if item_off.saturating_add(item_len) > meta.len() {
            continue;
        }
        if guid == file_params_guid && item_len >= 4 {
            block_size = u32_le(&meta, item_off).max(1024 * 1024) as u64;
        } else if guid == vds_guid && item_len >= 8 {
            virtual_size = u64_le(&meta, item_off);
        } else if guid == lss_guid && item_len >= 4 {
            let ss = u32_le(&meta, item_off);
            if ss == 512 || ss == 4096 {
                sector_size = ss;
            }
        }
    }
    if virtual_size == 0 {
        return Ok(None);
    }
    let raw_bat = source.read_at(bat_off, (bat_len as usize).min(4 * 1024 * 1024))?;
    let bat: Vec<u64> = (0..raw_bat.len() / 8)
        .map(|i| u64_le(&raw_bat, i * 8))
        .collect();
    Ok(Some((
        ContainerInfo {
            format: ContainerFormat::Vhdx,
            virtual_size_bytes: virtual_size,
            sector_size,
            block_size_bytes: block_size,
            description: "Microsoft VHDX".to_string(),
            supports_compressed_chunks: false,
        },
        ContainerLayout::Vhdx {
            block_size,
            sector_size,
            bat,
        },
    )))
}

fn try_open_vmdk_layout<S: ContainerByteSource>(
    source: &mut S,
    head: &[u8],
) -> Result<Option<(ContainerInfo, ContainerLayout)>, String> {
    if head.len() < 76 {
        return Ok(None);
    }
    let capacity_sec = u64_le(head, 12);
    let grain_sec = u64_le(head, 20).max(1);
    let num_gtes = u32_le(head, 44).max(1);
    let gd_off_sec = u64_le(head, 56);
    if capacity_sec == 0 || gd_off_sec == 0 {
        return Ok(None);
    }
    let virtual_size = capacity_sec.saturating_mul(512);
    let grain_size_bytes = grain_sec.saturating_mul(512);
    let grains_per_gd = num_gtes as u64;
    let total_grains = (capacity_sec + grain_sec - 1) / grain_sec;
    let gd_count = (((total_grains + grains_per_gd - 1) / grains_per_gd) as usize).min(65_536);
    let gd_raw = source.read_at(gd_off_sec.saturating_mul(512), gd_count * 4)?;
    let gds: Vec<u32> = (0..gd_raw.len() / 4)
        .map(|i| u32_le(&gd_raw, i * 4))
        .collect();
    Ok(Some((
        ContainerInfo {
            format: ContainerFormat::VmdkSparse,
            virtual_size_bytes: virtual_size,
            sector_size: 512,
            block_size_bytes: grain_size_bytes,
            description: "VMware VMDK Sparse".to_string(),
            supports_compressed_chunks: false,
        },
        ContainerLayout::VmdkSparse {
            grain_size_bytes,
            gt_entries: num_gtes,
            gds,
        },
    )))
}

fn try_open_qcow2_layout<S: ContainerByteSource>(
    source: &mut S,
    head: &[u8],
) -> Result<Option<(ContainerInfo, ContainerLayout)>, String> {
    if head.len() < 104 {
        return Ok(None);
    }
    let cluster_bits = u32_be(head, 20).clamp(9, 21);
    let cluster_size = 1u64 << cluster_bits;
    let l2_entries = cluster_size / 8;
    let virtual_size = u64_be(head, 24);
    let l1_size = (u32_be(head, 36) as usize).min(131_072);
    let l1_off = u64_be(head, 40);
    if virtual_size == 0 || l1_size == 0 || l1_off == 0 {
        return Ok(None);
    }
    let l1_raw = source.read_at(l1_off, l1_size * 8)?;
    let l1: Vec<u64> = (0..l1_raw.len() / 8)
        .map(|i| u64_be(&l1_raw, i * 8))
        .collect();
    Ok(Some((
        ContainerInfo {
            format: ContainerFormat::Qcow2,
            virtual_size_bytes: virtual_size,
            sector_size: 512,
            block_size_bytes: cluster_size,
            description: "QEMU QCOW2".to_string(),
            supports_compressed_chunks: false,
        },
        ContainerLayout::Qcow2 {
            cluster_size,
            l2_entries,
            l1,
        },
    )))
}

fn try_open_ewf_layout<S: ContainerByteSource>(
    source: &mut S,
) -> Result<Option<(ContainerInfo, ContainerLayout)>, String> {
    let total = source.len();
    let mut pos = 13u64;
    let mut sector_size = 512u32;
    let mut sectors_per_chunk = 64u64;
    let mut sector_count = 0u64;
    let mut sectors_start = 0u64;
    let mut sectors_end = 0u64;
    let mut chunks = Vec::new();
    for _ in 0..64 {
        if pos.saturating_add(76) > total {
            break;
        }
        let sec_hdr = source.read_at(pos, 76)?;
        if sec_hdr.len() < 76 {
            break;
        }
        let name_end = sec_hdr[0..16].iter().position(|&b| b == 0).unwrap_or(16);
        let name = String::from_utf8_lossy(&sec_hdr[0..name_end]).to_string();
        let next_off = u64_le(&sec_hdr, 16);
        let sec_size = u64_le(&sec_hdr, 24);
        let data_off = pos.saturating_add(76);
        if name == "volume" && sec_size >= 94 {
            let v = source.read_at(data_off, 28)?;
            if v.len() >= 20 {
                let spc = u32_le(&v, 8) as u64;
                let bps = u32_le(&v, 12);
                let sc = u32_le(&v, 16) as u64;
                if spc > 0 {
                    sectors_per_chunk = spc;
                }
                if bps == 512 || bps == 4096 {
                    sector_size = bps;
                }
                if sc > 0 {
                    sector_count = sc;
                }
            }
        } else if name == "sectors" {
            sectors_start = data_off;
            sectors_end = if next_off > data_off {
                next_off.min(total)
            } else {
                pos.saturating_add(sec_size).min(total)
            };
        } else if name == "table" && sec_size >= 24 {
            let th = source.read_at(data_off, 24)?;
            if th.len() >= 24 {
                let entry_cnt = (u32_le(&th, 0) as usize).min(262_144);
                let tbl_base = u64_le(&th, 8);
                let ent_raw = source.read_at(data_off + 24, entry_cnt * 4)?;
                let actual_cnt = ent_raw.len() / 4;
                let raw_entries: Vec<(u64, bool)> = (0..actual_cnt)
                    .map(|i| {
                        let raw = u32_le(&ent_raw, i * 4);
                        let is_comp = (raw & 0x8000_0000) != 0;
                        let rel = (raw & 0x7fff_ffff) as u64;
                        (tbl_base.saturating_add(rel), is_comp)
                    })
                    .collect();
                let chunk_size = sectors_per_chunk.saturating_mul(sector_size as u64);
                let boundary = if sectors_end > sectors_start {
                    sectors_end
                } else {
                    pos
                };
                for i in 0..raw_entries.len() {
                    let (off, is_comp) = raw_entries[i];
                    let end = if i + 1 < raw_entries.len() {
                        raw_entries[i + 1].0
                    } else {
                        boundary
                    };
                    let size_hint = end.saturating_sub(off).min(chunk_size.saturating_mul(2));
                    chunks.push(EwfChunkEntry {
                        offset: off,
                        size_hint,
                        is_compressed: is_comp,
                    });
                }
            }
        } else if name == "done" || next_off == pos || next_off == 0 {
            break;
        }
        pos = next_off;
    }
    let chunk_size = sectors_per_chunk.saturating_mul(sector_size as u64);
    let virtual_size = if sector_count > 0 {
        sector_count.saturating_mul(sector_size as u64)
    } else {
        (chunks.len() as u64).saturating_mul(chunk_size)
    };
    Ok(Some((
        ContainerInfo {
            format: ContainerFormat::EwfE01,
            virtual_size_bytes: virtual_size,
            sector_size,
            block_size_bytes: chunk_size,
            description: "EnCase EWF E01".to_string(),
            supports_compressed_chunks: false,
        },
        ContainerLayout::EwfE01 {
            chunk_size,
            sector_size,
            chunks,
        },
    )))
}

/// Convenience helper for direct owned VHDX / VMDK / QCOW2 / E01 / VHD / Raw opening.
pub fn open_container_from_bytes(
    bytes: Vec<u8>,
) -> Result<VirtualDiskContainer<MemoryByteSource>, String> {
    VirtualDiskContainer::open(MemoryByteSource::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_fixed_vhd_container() {
        let mut raw = vec![0u8; 512 * 3];
        raw[0..4].copy_from_slice(b"TEST");
        let footer = 512 * 2;
        raw[footer..footer + 8].copy_from_slice(b"conectix");
        raw[footer + 48..footer + 56].copy_from_slice(&(1024u64).to_be_bytes());
        raw[footer + 60..footer + 64].copy_from_slice(&(2u32).to_be_bytes());
        let mut c = open_container_from_bytes(raw).unwrap();
        assert_eq!(c.info.format, ContainerFormat::VhdFixed);
        assert_eq!(c.info.virtual_size_bytes, 1024);
        assert_eq!(&c.read_virtual(0, 4).unwrap(), b"TEST");
    }
}
