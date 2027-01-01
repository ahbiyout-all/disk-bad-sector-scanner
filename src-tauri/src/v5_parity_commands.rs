//! Modular Tauri v2 IPC command handlers for Disk Bad Sector Scanner v5.0 parity engines:
//!   - Virtual & forensic containers (`VHD` / `VHDX` / `VMDK` / `QCOW2` / `E01`)
//!   - Software RAID 0/1/5/JBOD + degraded XOR reconstruction & geometry auto-detect
//!   - Multi-OS filesystem superblock/marker scanners (`HFS+` / `HFSX` / `XFS` / `APFS` / `Btrfs`)
//!   - Pure-Rust RFC 9106 `Argon2id` / `Argon2i` KDF & VeraCrypt header heuristic
//!   - Forensic container validation, JPEG/MP4 Fast-Start repair, and formula-safe CSV escaping
//!
//! Extracted cleanly into its own module (Phase 1 monolith decomposition pattern).
//! License: Apache-2.0

use disksentinel_core::{argon2_pure, containers, forensic_audit, multi_os_fs, raid};

#[tauri::command]
pub async fn v5_inspect_virtual_container(path: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = std::path::Path::new(&path);
        let src = containers::FileByteSource::open(p)?;
        let c = containers::VirtualDiskContainer::open(src)?;
        Ok(serde_json::json!({
            "format": c.info.format.as_str(),
            "virtualSizeBytes": c.info.virtual_size_bytes,
            "sectorSize": c.info.sector_size,
            "blockSizeBytes": c.info.block_size_bytes,
            "description": c.info.description,
            "supportsCompressedChunks": c.info.supports_compressed_chunks
        }))
    })
    .await
    .map_err(|e| format!("Container inspect task failed: {e}"))?
}

#[tauri::command]
pub async fn v5_inspect_multi_os_fs(bytes: Vec<u8>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sb = multi_os_fs::detect_multi_os_superblock(&bytes);
        let hits = multi_os_fs::scan_multi_os_volume_hits(&bytes, 128);
        Ok(serde_json::json!({
            "superblock": sb.map(|s| serde_json::json!({
                "kind": s.kind.as_str(),
                "blockSize": s.block_size,
                "totalBlocks": s.total_blocks,
                "totalBytes": s.total_bytes,
                "label": s.label,
                "isEncryptedHint": s.is_encrypted_hint,
                "detail": s.detail
            })),
            "hitCount": hits.len(),
            "hits": hits.into_iter().map(|h| serde_json::json!({
                "fsKind": h.fs_kind.as_str(),
                "name": h.name,
                "path": h.path,
                "byteOffset": h.byte_offset,
                "sizeBytes": h.size_bytes,
                "isDeleted": h.is_deleted
            })).collect::<Vec<_>>()
        }))
    })
    .await
    .map_err(|e| format!("Multi-OS FS inspect task failed: {e}"))?
}

#[tauri::command]
pub async fn v5_auto_detect_raid(
    members: Vec<serde_json::Value>,
    stripe_candidates: Option<Vec<usize>>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut parsed = Vec::with_capacity(members.len());
        for (idx, m) in members.into_iter().enumerate() {
            let id = m
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("disk{idx}"));
            let is_missing = m
                .get("isMissing")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let bytes: Vec<u8> = m
                .get("bytes")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_u64().map(|n| (n & 0xff) as u8))
                        .collect()
                })
                .unwrap_or_default();
            parsed.push(raid::RaidMemberBuffer {
                id,
                bytes,
                is_missing,
            });
        }
        let stripes = stripe_candidates.unwrap_or_else(|| vec![4096, 65536, 131072, 262144]);
        let candidates = raid::auto_detect_raid_geometry(&parsed, &stripes);
        Ok(serde_json::json!(candidates
            .into_iter()
            .map(|c| {
                let order_ids: Vec<String> = c
                    .disk_order
                    .iter()
                    .map(|&idx| {
                        parsed
                            .get(idx)
                            .map(|m| m.id.clone())
                            .unwrap_or_else(|| format!("disk{idx}"))
                    })
                    .collect();
                serde_json::json!({
                    "level": c.level.as_str(),
                    "stripeSizeBytes": c.stripe_size_bytes,
                    "diskOrder": order_ids,
                    "score": c.score,
                    "reason": c.reason
                })
            })
            .collect::<Vec<_>>()))
    })
    .await
    .map_err(|e| format!("RAID auto-detect task failed: {e}"))?
}

#[tauri::command]
pub async fn v5_validate_forensic_container(
    bytes: Vec<u8>,
    ext: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let rep = forensic_audit::validate_container_structure(&bytes, &ext);
        Ok(serde_json::json!({
            "format": rep.format,
            "isValid": rep.is_valid,
            "canAutoRepair": rep.can_auto_repair,
            "issues": rep.issues,
            "detail": rep.detail
        }))
    })
    .await
    .map_err(|e| format!("Forensic container validation failed: {e}"))?
}

#[tauri::command]
pub async fn v5_repair_media_container(
    bytes: Vec<u8>,
    ext: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
        let out = if lower == "jpg" || lower == "jpeg" {
            forensic_audit::repair_corrupt_jpeg_eoi(&bytes)
        } else if lower == "mp4" || lower == "mov" {
            forensic_audit::repair_fragmented_mp4_faststart(&bytes)
        } else {
            forensic_audit::RepairOutput {
                repaired: bytes,
                actions: vec!["No structural repair handler for extension".to_string()],
            }
        };
        Ok(serde_json::json!({
            "repairedBytes": out.repaired,
            "actions": out.actions
        }))
    })
    .await
    .map_err(|e| format!("Media container repair failed: {e}"))?
}

#[tauri::command]
pub async fn v5_argon2_derive_hex(
    variant: String,
    password: Vec<u8>,
    salt: Vec<u8>,
    time_cost: u32,
    memory_kib: u32,
    parallelism: u32,
    tag_len: usize,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let v = match variant.trim().to_ascii_lowercase().as_str() {
            "argon2d" => argon2_pure::Argon2Variant::Argon2d,
            "argon2i" => argon2_pure::Argon2Variant::Argon2i,
            _ => argon2_pure::Argon2Variant::Argon2id,
        };
        let mut pwd = password;
        let res = argon2_pure::argon2_hash(v, &pwd, &salt, time_cost, memory_kib, parallelism, tag_len);
        for b in &mut pwd {
            *b = 0;
        }
        let mut tag = res?;
        let hex: String = tag.iter().map(|b| format!("{b:02x}")).collect();
        for b in &mut tag {
            *b = 0;
        }
        Ok(hex)
    })
    .await
    .map_err(|e| format!("Argon2 derivation task failed: {e}"))?
}
