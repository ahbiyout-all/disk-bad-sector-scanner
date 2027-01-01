//! Pure-Rust forensic container validation, JPEG/MP4 structural repair,
//! and CSV formula-safe Chain-of-Custody manifest builders.
//! Parity mirror of `src/utils/forensicAudit.ts` (v5.1.0).
//!
//! Zero external crates required.
//! License: Apache-2.0

#[derive(Debug, Clone)]
pub struct ContainerAuditReport {
    pub format: String,
    pub is_valid: bool,
    pub can_auto_repair: bool,
    pub issues: Vec<String>,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct RepairOutput {
    pub repaired: Vec<u8>,
    pub actions: Vec<String>,
}

/// IEEE 802.3 CRC32 (matches PNG chunk CRC32 and `recovery_core::crc32_ieee`).
pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

/// Validates PNG chunk CRC32s, JPEG SOI/DHT/EOI markers, and MP4/MOV `ftyp`/`moov`/`mdat` boxes.
pub fn validate_container_structure(bytes: &[u8], ext: &str) -> ContainerAuditReport {
    let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let mut issues = Vec::new();

    if lower == "png" {
        if bytes.len() < 8 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
            return ContainerAuditReport {
                format: "png".into(),
                is_valid: false,
                can_auto_repair: false,
                issues: vec!["Invalid PNG signature".into()],
                detail: "Missing 8-byte PNG magic header".into(),
            };
        }
        let mut off = 8usize;
        let mut saw_iend = false;
        let mut chunks = 0usize;
        while off + 12 <= bytes.len() {
            let len = u32::from_be_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]) as usize;
            let ctype = String::from_utf8_lossy(&bytes[off + 4..off + 8]).to_string();
            let end = off.saturating_add(12).saturating_add(len);
            if end > bytes.len() {
                issues.push(format!("Truncated PNG chunk '{ctype}' at offset {off}"));
                break;
            }
            let expected_crc = u32::from_be_bytes([bytes[end - 4], bytes[end - 3], bytes[end - 2], bytes[end - 1]]);
            let actual_crc = crc32_ieee(&bytes[off + 4..end - 4]);
            if actual_crc != expected_crc {
                issues.push(format!("CRC32 mismatch in chunk '{ctype}'"));
            }
            chunks += 1;
            if ctype == "IEND" {
                saw_iend = true;
                break;
            }
            off = end;
        }
        if !saw_iend {
            issues.push("Missing IEND terminator chunk".into());
        }
        return ContainerAuditReport {
            format: "png".into(),
            is_valid: issues.is_empty(),
            can_auto_repair: false,
            issues,
            detail: format!("Checked {chunks} PNG chunk(s)"),
        };
    }

    if lower == "jpg" || lower == "jpeg" {
        let has_soi = bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] == 0xd8;
        let has_eoi = bytes.len() >= 4 && bytes[bytes.len() - 2] == 0xff && bytes[bytes.len() - 1] == 0xd9;
        let mut has_dht = false;
        let mut i = 2usize;
        while i + 1 < bytes.len() {
            if bytes[i] == 0xff && bytes[i + 1] == 0xc4 {
                has_dht = true;
                break;
            }
            i += 1;
        }
        if !has_soi {
            issues.push("Missing JPEG SOI marker (FF D8)".into());
        }
        if !has_dht {
            issues.push("Missing JPEG Huffman DHT marker (FF C4)".into());
        }
        if !has_eoi {
            issues.push("Missing JPEG EOI terminator (FF D9)".into());
        }
        return ContainerAuditReport {
            format: "jpeg".into(),
            is_valid: issues.is_empty(),
            can_auto_repair: has_soi && (!has_dht || !has_eoi),
            issues,
            detail: format!("SOI={has_soi} DHT={has_dht} EOI={has_eoi}"),
        };
    }

    if lower == "mp4" || lower == "mov" {
        let mut off = 0usize;
        let mut has_ftyp = false;
        let mut has_moov = false;
        let mut has_mdat = false;
        while off + 8 <= bytes.len() {
            let sz32 = u32::from_be_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]) as u64;
            let btype = &bytes[off + 4..off + 8];
            let sz = if sz32 == 1 && off + 16 <= bytes.len() {
                u64::from_be_bytes([
                    bytes[off + 8], bytes[off + 9], bytes[off + 10], bytes[off + 11],
                    bytes[off + 12], bytes[off + 13], bytes[off + 14], bytes[off + 15],
                ])
            } else if sz32 == 0 {
                (bytes.len() - off) as u64
            } else {
                sz32
            };
            if sz < 8 || (off as u64).saturating_add(sz) > bytes.len() as u64 {
                issues.push(format!("Truncated MP4 box at offset {off}"));
                break;
            }
            if btype == b"ftyp" { has_ftyp = true; }
            if btype == b"moov" { has_moov = true; }
            if btype == b"mdat" { has_mdat = true; }
            off += sz as usize;
        }
        if !has_ftyp { issues.push("Missing ftyp box".into()); }
        if !has_moov { issues.push("Missing moov atom".into()); }
        if !has_mdat { issues.push("Missing mdat payload atom".into()); }
        return ContainerAuditReport {
            format: lower,
            is_valid: issues.is_empty(),
            can_auto_repair: has_ftyp && has_moov && has_mdat,
            issues,
            detail: format!("ftyp={has_ftyp} moov={has_moov} mdat={has_mdat}"),
        };
    }

    ContainerAuditReport {
        format: lower,
        is_valid: true,
        can_auto_repair: false,
        issues,
        detail: "No deep structural rule for extension".into(),
    }
}

/// Repairs missing JPEG EOI terminator (and flags SOI requirement).
pub fn repair_corrupt_jpeg_eoi(bytes: &[u8]) -> RepairOutput {
    if bytes.len() < 2 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return RepairOutput {
            repaired: bytes.to_vec(),
            actions: vec!["Missing SOI; cannot auto-repair".into()],
        };
    }
    let mut out = bytes.to_vec();
    let mut actions = Vec::new();
    if out.len() < 4 || out[out.len() - 2] != 0xff || out[out.len() - 1] != 0xd9 {
        out.extend_from_slice(&[0xff, 0xd9]);
        actions.push("Appended missing JPEG EOI marker (FF D9)".into());
    }
    if actions.is_empty() {
        actions.push("JPEG header/terminator already intact".into());
    }
    RepairOutput { repaired: out, actions }
}

/// Moves `moov` atom ahead of `mdat` (Fast-Start) and shifts `stco`/`co64` chunk offsets by `moov.len()`.
pub fn repair_fragmented_mp4_faststart(bytes: &[u8]) -> RepairOutput {
    let mut boxes: Vec<(Vec<u8>, [u8; 4])> = Vec::new();
    let mut off = 0usize;
    while off + 8 <= bytes.len() {
        let sz = u32::from_be_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]) as usize;
        if sz < 8 || off + sz > bytes.len() {
            break;
        }
        let tag = [bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]];
        boxes.push((bytes[off..off + sz].to_vec(), tag));
        off += sz;
    }
    let moov_pos = boxes.iter().position(|(_, t)| t == b"moov");
    let mdat_pos = boxes.iter().position(|(_, t)| t == b"mdat");
    if let (Some(mp), Some(dp)) = (moov_pos, mdat_pos) {
        if mp > dp {
            let mut moov = boxes.remove(mp).0;
            let delta = moov.len() as u64;
            patch_mp4_chunk_offsets(&mut moov, delta);
            boxes.insert(dp, (moov, *b"moov"));
            let mut out = Vec::with_capacity(bytes.len());
            for (b, _) in boxes {
                out.extend_from_slice(&b);
            }
            return RepairOutput {
                repaired: out,
                actions: vec![format!("Moved moov before mdat and shifted stco/co64 by +{delta} bytes")],
            };
        }
    }
    RepairOutput {
        repaired: bytes.to_vec(),
        actions: vec!["MP4 already Fast-Start ordered or missing atoms".into()],
    }
}

fn patch_mp4_chunk_offsets(buf: &mut [u8], delta: u64) {
    let mut off = 0usize;
    while off + 8 <= buf.len() {
        let sz = u32::from_be_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]) as usize;
        if sz < 8 || off + sz > buf.len() {
            break;
        }
        let tag = [buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]];
        if matches!(&tag, b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl") {
            patch_mp4_chunk_offsets(&mut buf[off + 8..off + sz], delta);
        } else if &tag == b"stco" && sz >= 16 {
            let count = u32::from_be_bytes([buf[off + 12], buf[off + 13], buf[off + 14], buf[off + 15]]) as usize;
            for i in 0..count {
                let eo = off + 16 + i * 4;
                if eo + 4 > off + sz {
                    break;
                }
                let old_v = u32::from_be_bytes([buf[eo], buf[eo + 1], buf[eo + 2], buf[eo + 3]]);
                let new_v = (old_v as u64).saturating_add(delta).min(u32::MAX as u64) as u32;
                buf[eo..eo + 4].copy_from_slice(&new_v.to_be_bytes());
            }
        } else if &tag == b"co64" && sz >= 16 {
            let count = u32::from_be_bytes([buf[off + 12], buf[off + 13], buf[off + 14], buf[off + 15]]) as usize;
            for i in 0..count {
                let eo = off + 16 + i * 8;
                if eo + 8 > off + sz {
                    break;
                }
                let old_v = u64::from_be_bytes([
                    buf[eo], buf[eo + 1], buf[eo + 2], buf[eo + 3],
                    buf[eo + 4], buf[eo + 5], buf[eo + 6], buf[eo + 7],
                ]);
                let new_v = old_v.saturating_add(delta);
                buf[eo..eo + 8].copy_from_slice(&new_v.to_be_bytes());
            }
        }
        off += sz;
    }
}

/// RFC-4180 CSV cell escaping with formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`).
pub fn escape_forensic_csv_cell(value: &str) -> String {
    let trimmed = value.trim_start();
    let needs_prefix = matches!(
        trimmed.chars().next(),
        Some('=' | '+' | '@' | '\t' | '\r')
    ) || (trimmed.starts_with('-') && trimmed.parse::<f64>().is_err());
    let safe = if needs_prefix {
        format!("'{value}")
    } else {
        value.to_string()
    };
    if safe.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", safe.replace('"', "\"\""))
    } else {
        safe
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_png_crc_and_escapes_csv_formulas() {
        assert_eq!(crc32_ieee(b"123456789"), 0xcbf4_3926);
        assert_eq!(escape_forensic_csv_cell("=CMD|'/C calc'!A0"), "'=CMD|'/C calc'!A0");
        assert_eq!(escape_forensic_csv_cell("-42.5"), "-42.5");
    }
}
