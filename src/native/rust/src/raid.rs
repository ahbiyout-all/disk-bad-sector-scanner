//! Software RAID 0 / RAID 1 / RAID 5 (LS, LA, RS, RA) + Degraded XOR Parity Reconstruction & JBOD.
//! Parity mirror of `src/utils/raidReconstructor.ts` (v5.1.0).
//!
//! Includes Row 0 XOR parity verification, NTFS/FAT32/exFAT BPB validation, and
//! Chunk 1 coherence scoring (`0x55AA` parity-bleed penalty) for automatic disk order detection.
//! License: Apache-2.0

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RaidLevel {
    Raid0,
    Raid1,
    Raid5Ls,
    Raid5La,
    Raid5Rs,
    Raid5Ra,
    Jbod,
}

impl RaidLevel {
    pub fn from_str_id(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "raid0" => Some(Self::Raid0),
            "raid1" => Some(Self::Raid1),
            "raid5_ls" | "raid5" => Some(Self::Raid5Ls),
            "raid5_la" => Some(Self::Raid5La),
            "raid5_rs" => Some(Self::Raid5Rs),
            "raid5_ra" => Some(Self::Raid5Ra),
            "jbod" => Some(Self::Jbod),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Raid0 => "raid0",
            Self::Raid1 => "raid1",
            Self::Raid5Ls => "raid5_ls",
            Self::Raid5La => "raid5_la",
            Self::Raid5Rs => "raid5_rs",
            Self::Raid5Ra => "raid5_ra",
            Self::Jbod => "jbod",
        }
    }
}

#[derive(Debug, Clone)]
pub struct RaidMemberBuffer {
    pub id: String,
    pub bytes: Vec<u8>,
    pub is_missing: bool,
}

#[derive(Debug, Clone)]
pub struct RaidGeometryCandidate {
    pub level: RaidLevel,
    pub stripe_size_bytes: usize,
    pub disk_order: Vec<usize>,
    pub score: i32,
    pub reason: String,
}

/// Maps a logical `(stripe_row, data_col)` on a RAID 5 array of `disk_count` drives
/// to `(data_disk_idx, parity_disk_idx)` matching TS `mapRaid5StripeMember`.
pub fn map_raid5_stripe_member(
    level: RaidLevel,
    stripe_row: usize,
    data_col: usize,
    disk_count: usize,
) -> (usize, usize) {
    let n = disk_count.max(3);
    let parity_disk = match level {
        RaidLevel::Raid5Ls | RaidLevel::Raid5La => (n - 1).wrapping_sub(stripe_row % n) % n,
        _ => stripe_row % n,
    };
    let data_disk = match level {
        RaidLevel::Raid5Ls | RaidLevel::Raid5Rs => (parity_disk + 1 + data_col) % n,
        _ => {
            if data_col < parity_disk {
                data_col
            } else {
                data_col + 1
            }
        }
    };
    (data_disk, parity_disk)
}

pub fn compute_raid_virtual_capacity(
    level: RaidLevel,
    members: &[RaidMemberBuffer],
    stripe_size_bytes: usize,
    data_offset_bytes: usize,
) -> usize {
    if members.is_empty() {
        return 0;
    }
    let stripe = stripe_size_bytes.max(512);
    let min_cap = members
        .iter()
        .map(|m| m.bytes.len().saturating_sub(data_offset_bytes))
        .min()
        .unwrap_or(0);
    let healthy_min_cap = members
        .iter()
        .filter(|m| !m.is_missing)
        .map(|m| m.bytes.len().saturating_sub(data_offset_bytes))
        .min()
        .unwrap_or(0);
    match level {
        RaidLevel::Raid1 => healthy_min_cap,
        RaidLevel::Jbod => members
            .iter()
            .map(|m| m.bytes.len().saturating_sub(data_offset_bytes))
            .sum(),
        RaidLevel::Raid0 => {
            let rows = min_cap / stripe;
            rows.saturating_mul(stripe).saturating_mul(members.len())
        }
        _ => {
            if members.len() < 3 || healthy_min_cap == 0 {
                0
            } else {
                let rows = healthy_min_cap / stripe;
                rows.saturating_mul(stripe)
                    .saturating_mul(members.len() - 1)
            }
        }
    }
}

fn read_member_slice(member: Option<&RaidMemberBuffer>, phys_off: usize, len: usize) -> Vec<u8> {
    let mut out = vec![0u8; len];
    if let Some(m) = member {
        if !m.is_missing && phys_off < m.bytes.len() {
            let take = len.min(m.bytes.len() - phys_off);
            out[..take].copy_from_slice(&m.bytes[phys_off..phys_off + take]);
        }
    }
    out
}

/// Reads bytes from a reconstructed virtual RAID array (with degraded single-missing RAID 5 XOR).
pub fn read_raid_virtual(
    level: RaidLevel,
    members: &[RaidMemberBuffer],
    stripe_size_bytes: usize,
    data_offset_bytes: usize,
    byte_offset: usize,
    byte_length: usize,
) -> Vec<u8> {
    let n = members.len();
    let vcap = compute_raid_virtual_capacity(level, members, stripe_size_bytes, data_offset_bytes);
    if n == 0 || byte_offset >= vcap || byte_length == 0 {
        return Vec::new();
    }
    let stripe = stripe_size_bytes.max(512);
    let total_out = byte_length.min(vcap - byte_offset);
    let missing_count = members.iter().filter(|m| m.is_missing).count();

    if level == RaidLevel::Raid1 {
        if let Some(healthy) = members.iter().find(|m| !m.is_missing) {
            return read_member_slice(Some(healthy), data_offset_bytes + byte_offset, total_out);
        }
        return vec![0u8; total_out];
    }

    let mut out = vec![0u8; total_out];
    let mut cursor = 0usize;

    if level == RaidLevel::Jbod {
        while cursor < total_out {
            let mut rem = byte_offset + cursor;
            let mut matched = false;
            for m in members {
                let cap = m.bytes.len().saturating_sub(data_offset_bytes);
                if rem < cap {
                    let take = (total_out - cursor).min(cap - rem);
                    let chunk = read_member_slice(Some(m), data_offset_bytes + rem, take);
                    out[cursor..cursor + take].copy_from_slice(&chunk);
                    cursor += take;
                    matched = true;
                    break;
                }
                rem -= cap;
            }
            if !matched {
                break;
            }
        }
        return out;
    }

    if level == RaidLevel::Raid0 {
        while cursor < total_out {
            let gpos = byte_offset + cursor;
            let global_chunk = gpos / stripe;
            let off_in_stripe = gpos % stripe;
            let take = (total_out - cursor).min(stripe - off_in_stripe);
            let disk_idx = global_chunk % n;
            let stripe_row = global_chunk / n;
            let phys_off = data_offset_bytes + stripe_row * stripe + off_in_stripe;
            let chunk = read_member_slice(members.get(disk_idx), phys_off, take);
            out[cursor..cursor + take].copy_from_slice(&chunk);
            cursor += take;
        }
        return out;
    }

    // RAID 5 variants (n >= 3)
    if n < 3 {
        return out;
    }
    let data_cols = n - 1;
    while cursor < total_out {
        let gpos = byte_offset + cursor;
        let global_data_chunk = gpos / stripe;
        let off_in_stripe = gpos % stripe;
        let take = (total_out - cursor).min(stripe - off_in_stripe);
        let stripe_row = global_data_chunk / data_cols;
        let data_col = global_data_chunk % data_cols;
        let (data_disk, _) = map_raid5_stripe_member(level, stripe_row, data_col, n);
        let phys_off = data_offset_bytes + stripe_row * stripe + off_in_stripe;

        let chunk = match members.get(data_disk) {
            Some(m) if !m.is_missing => read_member_slice(Some(m), phys_off, take),
            _ if missing_count == 1 => {
                let mut xor_buf = vec![0u8; take];
                for (d, member) in members.iter().enumerate() {
                    if d == data_disk {
                        continue;
                    }
                    let sib = read_member_slice(Some(member), phys_off, take);
                    for i in 0..take {
                        xor_buf[i] ^= sib[i];
                    }
                }
                xor_buf
            }
            _ => vec![0u8; take],
        };
        out[cursor..cursor + take].copy_from_slice(&chunk);
        cursor += take;
    }
    out
}

fn score_boot_signature(head: &[u8]) -> i32 {
    let mut score = 0i32;
    if head.len() >= 512 && head[510] == 0x55 && head[511] == 0xaa {
        score += 35;
        let jump_ok = head[0] == 0xeb || head[0] == 0xe9;
        let bps = u16::from_le_bytes([head[11], head[12]]);
        let valid_bps = matches!(bps, 512 | 1024 | 2048 | 4096);
        if jump_ok && valid_bps {
            score += 20;
        }
        if head.len() >= 11 && &head[3..11] == b"NTFS    " {
            score += 45;
        } else if head.len() >= 11 && &head[3..11] == b"EXFAT   " {
            score += 45;
        } else if head.len() >= 90 && &head[82..90] == b"FAT32   " {
            score += 40;
        }
    }
    if head.len() >= 520 && &head[512..520] == b"EFI PART" {
        score += 55;
    }
    score
}

fn score_chunk1_coherence(chunk1: &[u8], head: &[u8]) -> i32 {
    if chunk1.is_empty() {
        return 0;
    }
    let mut score = 0i32;
    if chunk1.len() >= 512 && chunk1[510] == 0x55 && chunk1[511] == 0xaa {
        // Likely XOR parity bleed of MBR/VBR boot signature
        score -= 15;
    }
    let zeros = chunk1.iter().filter(|&&b| b == 0).count();
    let ratio = zeros as f64 / chunk1.len() as f64;
    if (0.05..=0.95).contains(&ratio) && chunk1 != head {
        score += 10;
    }
    score
}

fn generate_permutations(n: usize, limit: usize) -> Vec<Vec<usize>> {
    fn dfs(n: usize, limit: usize, used: &mut [bool], cur: &mut Vec<usize>, out: &mut Vec<Vec<usize>>) {
        if out.len() >= limit {
            return;
        }
        if cur.len() == n {
            out.push(cur.clone());
            return;
        }
        for i in 0..n {
            if !used[i] {
                used[i] = true;
                cur.push(i);
                dfs(n, limit, used, cur, out);
                cur.pop();
                used[i] = false;
            }
        }
    }
    let mut out = Vec::new();
    let mut used = vec![false; n];
    let mut cur = Vec::with_capacity(n);
    dfs(n, limit, &mut used, &mut cur, &mut out);
    out
}

/// Evaluates candidate RAID levels, stripe sizes, and member disk permutations.
pub fn auto_detect_raid_geometry(
    members: &[RaidMemberBuffer],
    stripe_candidates: &[usize],
) -> Vec<RaidGeometryCandidate> {
    let n = members.len();
    if n < 2 {
        return Vec::new();
    }
    let perms = generate_permutations(n, 24);
    let levels: &[RaidLevel] = if n >= 3 {
        &[
            RaidLevel::Raid5Ls,
            RaidLevel::Raid5La,
            RaidLevel::Raid5Rs,
            RaidLevel::Raid5Ra,
            RaidLevel::Raid0,
        ]
    } else {
        &[RaidLevel::Raid0, RaidLevel::Raid1]
    };

    let mut results = Vec::new();
    for &stripe in stripe_candidates {
        let s = stripe.max(512);
        // Check Row 0 XOR parity across all present members (invariant to permutation)
        let row0_xor_bonus = if n >= 3 && members.iter().all(|m| !m.is_missing && m.bytes.len() >= s)
        {
            let mut non_empty = false;
            let mut all_zero = true;
            let sample = s.min(4096);
            for i in 0..sample {
                let mut acc = 0u8;
                for m in members {
                    if m.bytes[i] != 0 {
                        non_empty = true;
                    }
                    acc ^= m.bytes[i];
                }
                if acc != 0 {
                    all_zero = false;
                    break;
                }
            }
            if non_empty && all_zero {
                35
            } else {
                0
            }
        } else {
            0
        };

        for perm in &perms {
            let ordered: Vec<RaidMemberBuffer> = perm.iter().map(|&i| members[i].clone()).collect();
            for &level in levels {
                let head = read_raid_virtual(level, &ordered, s, 0, 0, s.min(1024));
                let chunk1 = read_raid_virtual(level, &ordered, s, 0, s, s.min(1024));
                let mut score = score_boot_signature(&head) + score_chunk1_coherence(&chunk1, &head);
                if matches!(
                    level,
                    RaidLevel::Raid5Ls | RaidLevel::Raid5La | RaidLevel::Raid5Rs | RaidLevel::Raid5Ra
                ) {
                    score += row0_xor_bonus;
                }
                if score > 0 {
                    results.push(RaidGeometryCandidate {
                        level,
                        stripe_size_bytes: s,
                        disk_order: perm.clone(),
                        score,
                        reason: format!(
                            "level={} stripe={}B xor_bonus={}",
                            level.as_str(),
                            s,
                            if matches!(level, RaidLevel::Raid0 | RaidLevel::Raid1) {
                                0
                            } else {
                                row0_xor_bonus
                            }
                        ),
                    });
                }
            }
        }
    }
    results.sort_by(|a, b| b.score.cmp(&a.score));
    results.truncate(12);
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raid5_degraded_xor_reconstructs_missing_disk() {
        let stripe = 4096usize;
        let mut d0 = vec![0x11u8; stripe];
        let mut d1 = vec![0x22u8; stripe];
        let mut d2 = vec![0u8; stripe];
        d0[0..8].copy_from_slice(b"CHUNK000");
        d1[0..8].copy_from_slice(b"CHUNK111");
        for i in 0..stripe {
            d2[i] = d0[i] ^ d1[i];
        }
        let members = vec![
            RaidMemberBuffer { id: "d0".into(), bytes: d0, is_missing: false },
            RaidMemberBuffer { id: "d1".into(), bytes: d1, is_missing: true },
            RaidMemberBuffer { id: "d2".into(), bytes: d2, is_missing: false },
        ];
        // Row 0 on 3-disk RAID5-LS: P=2, D0=0, D1=1
        let got = read_raid_virtual(RaidLevel::Raid5Ls, &members, stripe, 0, stripe, 8);
        assert_eq!(&got, b"CHUNK111");
    }

    #[test]
    fn raid5_degraded_handles_empty_missing_buffer() {
        let stripe = 4096usize;
        let mut d0 = vec![0x33u8; stripe];
        let mut d1 = vec![0x44u8; stripe];
        let mut d2 = vec![0u8; stripe];
        d0[0..4].copy_from_slice(b"AAAA");
        d1[0..4].copy_from_slice(b"BBBB");
        for i in 0..stripe {
            d2[i] = d0[i] ^ d1[i];
        }
        let members = vec![
            RaidMemberBuffer { id: "d0".into(), bytes: d0, is_missing: false },
            RaidMemberBuffer { id: "d1".into(), bytes: Vec::new(), is_missing: true },
            RaidMemberBuffer { id: "d2".into(), bytes: d2, is_missing: false },
        ];
        assert_eq!(
            compute_raid_virtual_capacity(RaidLevel::Raid5Ls, &members, stripe, 0),
            stripe * 2
        );
        let got = read_raid_virtual(RaidLevel::Raid5Ls, &members, stripe, 0, stripe, 4);
        assert_eq!(&got, b"BBBB");
    }
}
