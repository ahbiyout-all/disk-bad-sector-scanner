//! Pure-Rust RFC 7693 BLAKE2b & RFC 9106 Argon2 (Argon2d / Argon2i / Argon2id) KDF
//! plus VeraCrypt 512-byte header metadata helpers.
//!
//! Zero external crates required — compatible with offline/static WinPE builds.
//! Zeroizes working memory blocks before returning.
//! License: Apache-2.0

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Argon2Variant {
    Argon2d = 0,
    Argon2i = 1,
    Argon2id = 2,
}

const BLAKE2B_IV: [u64; 8] = [
    0x6a09e667f3bcc908,
    0xbb67ae8584caa73b,
    0x3c6ef372fe94f82b,
    0xa54ff53a5f1d36f1,
    0x510e527fade682d1,
    0x9b05688c2b3e6c1f,
    0x1f83d9abfb41bd6b,
    0x5be0cd19137e2179,
];

const BLAKE2B_SIGMA: [[usize; 16]; 12] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
    [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
    [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
    [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
    [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
];

#[inline]
fn blake2b_g(v: &mut [u64; 16], a: usize, b: usize, c: usize, d: usize, x: u64, y: u64) {
    v[a] = v[a].wrapping_add(v[b]).wrapping_add(x);
    v[d] = (v[d] ^ v[a]).rotate_right(32);
    v[c] = v[c].wrapping_add(v[d]);
    v[b] = (v[b] ^ v[c]).rotate_right(24);
    v[a] = v[a].wrapping_add(v[b]).wrapping_add(y);
    v[d] = (v[d] ^ v[a]).rotate_right(16);
    v[c] = v[c].wrapping_add(v[d]);
    v[b] = (v[b] ^ v[c]).rotate_right(63);
}

pub fn blake2b(input: &[u8], out_len: usize) -> Vec<u8> {
    let out_len = out_len.clamp(1, 64);
    let mut h = BLAKE2B_IV;
    h[0] ^= 0x0101_0000 ^ (out_len as u64);

    let mut pos = 0usize;
    let total = input.len();
    loop {
        let mut block = [0u8; 128];
        let rem = total.saturating_sub(pos);
        let take = rem.min(128);
        if take > 0 {
            block[..take].copy_from_slice(&input[pos..pos + take]);
        }
        let is_last = pos + take >= total;
        let t0 = (pos + take) as u64;

        let mut m = [0u64; 16];
        for i in 0..16 {
            let o = i * 8;
            m[i] = u64::from_le_bytes([
                block[o],
                block[o + 1],
                block[o + 2],
                block[o + 3],
                block[o + 4],
                block[o + 5],
                block[o + 6],
                block[o + 7],
            ]);
        }
        let mut v = [0u64; 16];
        v[..8].copy_from_slice(&h);
        v[8..].copy_from_slice(&BLAKE2B_IV);
        v[12] ^= t0;
        if is_last {
            v[14] = !v[14];
        }
        for s in &BLAKE2B_SIGMA {
            blake2b_g(&mut v, 0, 4, 8, 12, m[s[0]], m[s[1]]);
            blake2b_g(&mut v, 1, 5, 9, 13, m[s[2]], m[s[3]]);
            blake2b_g(&mut v, 2, 6, 10, 14, m[s[4]], m[s[5]]);
            blake2b_g(&mut v, 3, 7, 11, 15, m[s[6]], m[s[7]]);
            blake2b_g(&mut v, 0, 5, 10, 15, m[s[8]], m[s[9]]);
            blake2b_g(&mut v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
            blake2b_g(&mut v, 2, 7, 8, 13, m[s[12]], m[s[13]]);
            blake2b_g(&mut v, 3, 4, 9, 14, m[s[14]], m[s[15]]);
        }
        for i in 0..8 {
            h[i] ^= v[i] ^ v[i + 8];
        }
        pos += take;
        if is_last {
            break;
        }
    }

    let mut out = vec![0u8; out_len];
    let mut full = [0u8; 64];
    for i in 0..8 {
        full[i * 8..(i + 1) * 8].copy_from_slice(&h[i].to_le_bytes());
    }
    out.copy_from_slice(&full[..out_len]);
    out
}

pub fn blake2b_long(input: &[u8], out_len: usize) -> Vec<u8> {
    let mut buf = Vec::with_capacity(4 + input.len());
    buf.extend_from_slice(&(out_len as u32).to_le_bytes());
    buf.extend_from_slice(input);
    if out_len <= 64 {
        return blake2b(&buf, out_len);
    }
    let mut out = Vec::with_capacity(out_len);
    let mut prev = blake2b(&buf, 64);
    out.extend_from_slice(&prev[..32]);
    while out.len() + 64 < out_len {
        prev = blake2b(&prev, 64);
        out.extend_from_slice(&prev[..32]);
    }
    let rem = out_len - out.len();
    let tail = blake2b(&prev, rem);
    out.extend_from_slice(&tail);
    out
}

#[inline]
fn f_blamka(a: u64, b: u64) -> u64 {
    let al = (a & 0xffff_ffff) as u64;
    let bl = (b & 0xffff_ffff) as u64;
    a.wrapping_add(b).wrapping_add(2u64.wrapping_mul(al.wrapping_mul(bl)))
}

#[inline]
fn gb(a: &mut u64, b: &mut u64, c: &mut u64, d: &mut u64) {
    *a = f_blamka(*a, *b);
    *d = (*d ^ *a).rotate_right(32);
    *c = f_blamka(*c, *d);
    *b = (*b ^ *c).rotate_right(24);
    *a = f_blamka(*a, *b);
    *d = (*d ^ *a).rotate_right(16);
    *c = f_blamka(*c, *d);
    *b = (*b ^ *c).rotate_right(63);
}

#[inline]
fn g_step(z: &mut [u64; 128], a: usize, b: usize, c: usize, d: usize) {
    let (mut va, mut vb, mut vc, mut vd) = (z[a], z[b], z[c], z[d]);
    gb(&mut va, &mut vb, &mut vc, &mut vd);
    z[a] = va;
    z[b] = vb;
    z[c] = vc;
    z[d] = vd;
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn blamka_round(
    z: &mut [u64; 128],
    v0: usize, v1: usize, v2: usize, v3: usize,
    v4: usize, v5: usize, v6: usize, v7: usize,
    v8: usize, v9: usize, v10: usize, v11: usize,
    v12: usize, v13: usize, v14: usize, v15: usize,
) {
    g_step(z, v0, v4, v8, v12);
    g_step(z, v1, v5, v9, v13);
    g_step(z, v2, v6, v10, v14);
    g_step(z, v3, v7, v11, v15);
    g_step(z, v0, v5, v10, v15);
    g_step(z, v1, v6, v11, v12);
    g_step(z, v2, v7, v8, v13);
    g_step(z, v3, v4, v9, v14);
}

fn compress_block(x: &[u64; 128], y: &[u64; 128], out: &mut [u64; 128], xor_with_old: bool) {
    let mut r = [0u64; 128];
    let mut z = [0u64; 128];
    for i in 0..128 {
        r[i] = x[i] ^ y[i];
        z[i] = r[i];
    }
    // Rows (8 groups of 16 u64s) — matches RFC 9106 §3.5 / §3.6
    for row in 0..8 {
        let b = row * 16;
        blamka_round(
            &mut z,
            b, b + 1, b + 2, b + 3,
            b + 4, b + 5, b + 6, b + 7,
            b + 8, b + 9, b + 10, b + 11,
            b + 12, b + 13, b + 14, b + 15,
        );
    }
    // Columns (8 groups of 2x8 u64s across rows) — matches RFC 9106 §3.5 / §3.6
    for col in 0..8 {
        let c = col * 2;
        blamka_round(
            &mut z,
            c, c + 1, 16 + c, 17 + c,
            32 + c, 33 + c, 48 + c, 49 + c,
            64 + c, 65 + c, 80 + c, 81 + c,
            96 + c, 97 + c, 112 + c, 113 + c,
        );
    }
    for i in 0..128 {
        let val = z[i] ^ r[i];
        out[i] = if xor_with_old { out[i] ^ val } else { val };
    }
}

fn bytes_to_block(bytes: &[u8]) -> [u64; 128] {
    let mut blk = [0u64; 128];
    for i in 0..128 {
        let o = i * 8;
        if o + 8 <= bytes.len() {
            blk[i] = u64::from_le_bytes([
                bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3],
                bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7],
            ]);
        }
    }
    blk
}

fn block_to_bytes(blk: &[u64; 128]) -> Vec<u8> {
    let mut out = vec![0u8; 1024];
    for i in 0..128 {
        out[i * 8..(i + 1) * 8].copy_from_slice(&blk[i].to_le_bytes());
    }
    out
}

/// Computes RFC 9106 Argon2 (Argon2d/Argon2i/Argon2id) key derivation and wipes memory blocks.
/// Safe memory cap defaults to 512 MiB to protect low-RAM WinPE RAM-disk sessions.
pub fn argon2_hash(
    variant: Argon2Variant,
    password: &[u8],
    salt: &[u8],
    time_cost: u32,
    memory_kib: u32,
    parallelism: u32,
    tag_len: usize,
) -> Result<Vec<u8>, String> {
    if memory_kib > 524_288 {
        return Err(format!("Argon2 memory ({memory_kib} KiB) exceeds 512 MiB safety cap"));
    }
    let p = parallelism.max(1) as usize;
    let t = time_cost.max(1) as usize;
    let tag_len = tag_len.max(4);
    let m_blocks = (memory_kib as usize).max(8 * p);
    let q = (m_blocks / (4 * p)).max(2);
    let lane_len = q * 4;
    let mem_blocks = lane_len * p;

    let mut h0_in = Vec::with_capacity(64 + password.len() + salt.len());
    h0_in.extend_from_slice(&(p as u32).to_le_bytes());
    h0_in.extend_from_slice(&(tag_len as u32).to_le_bytes());
    h0_in.extend_from_slice(&(m_blocks as u32).to_le_bytes());
    h0_in.extend_from_slice(&(t as u32).to_le_bytes());
    h0_in.extend_from_slice(&0x13u32.to_le_bytes());
    h0_in.extend_from_slice(&(variant as u32).to_le_bytes());
    h0_in.extend_from_slice(&(password.len() as u32).to_le_bytes());
    h0_in.extend_from_slice(password);
    h0_in.extend_from_slice(&(salt.len() as u32).to_le_bytes());
    h0_in.extend_from_slice(salt);
    h0_in.extend_from_slice(&0u32.to_le_bytes()); // secret len
    h0_in.extend_from_slice(&0u32.to_le_bytes()); // ad len
    let h0 = blake2b(&h0_in, 64);

    let mut mem = vec![[0u64; 128]; mem_blocks];
    for lane in 0..p {
        for idx in 0..2 {
            let mut seed = Vec::with_capacity(72);
            seed.extend_from_slice(&h0);
            seed.extend_from_slice(&(idx as u32).to_le_bytes());
            seed.extend_from_slice(&(lane as u32).to_le_bytes());
            mem[lane * lane_len + idx] = bytes_to_block(&blake2b_long(&seed, 1024));
        }
    }

    let zero_blk = [0u64; 128];
    let mut addr_in = [0u64; 128];
    let mut addr_out = [0u64; 128];

    for pass in 0..t {
        for slice in 0..4 {
            for lane in 0..p {
                let data_indep = variant == Argon2Variant::Argon2i
                    || (variant == Argon2Variant::Argon2id && pass == 0 && slice < 2);
                let start = if pass == 0 && slice == 0 { 2 } else { 0 };
                let mut addr_counter = 1u64;
                let mut next_addr_slot = 128usize;
                for idx in start..q {
                    let cur_pos = slice * q + idx;
                    let prev_pos = if cur_pos == 0 { lane_len - 1 } else { cur_pos - 1 };
                    let (j1, j2) = if data_indep {
                        if next_addr_slot >= 128 {
                            addr_in = [0u64; 128];
                            addr_in[0] = pass as u64;
                            addr_in[1] = lane as u64;
                            addr_in[2] = slice as u64;
                            addr_in[3] = mem_blocks as u64;
                            addr_in[4] = t as u64;
                            addr_in[5] = variant as u64;
                            addr_in[6] = addr_counter;
                            addr_counter += 1;
                            let mut tmp = [0u64; 128];
                            compress_block(&zero_blk, &addr_in, &mut tmp, false);
                            compress_block(&zero_blk, &tmp, &mut addr_out, false);
                            next_addr_slot = 0;
                        }
                        let w = addr_out[next_addr_slot];
                        next_addr_slot += 1;
                        (w & 0xffff_ffff, w >> 32)
                    } else {
                        let w = mem[lane * lane_len + prev_pos][0];
                        (w & 0xffff_ffff, w >> 32)
                    };

                    let ref_lane = if pass == 0 && slice == 0 {
                        lane
                    } else {
                        (j2 as usize) % p
                    };
                    let ref_area = if pass == 0 {
                        if ref_lane == lane {
                            cur_pos.saturating_sub(1)
                        } else {
                            (slice * q).saturating_sub(if idx == 0 { 1 } else { 0 })
                        }
                    } else if ref_lane == lane {
                        (lane_len - q + idx).saturating_sub(1)
                    } else {
                        (lane_len - q).saturating_sub(if idx == 0 { 1 } else { 0 })
                    }
                    .max(1) as u64;
                    let rel = (j1.wrapping_mul(j1)) >> 32;
                    let mapped = ref_area.saturating_sub(1).saturating_sub((ref_area.wrapping_mul(rel)) >> 32);
                    let start_pos = if pass != 0 && slice != 3 { (slice + 1) * q } else { 0 };
                    let ref_pos = (start_pos + mapped as usize) % lane_len;

                    let prev_blk = mem[lane * lane_len + prev_pos];
                    let ref_blk = mem[ref_lane * lane_len + ref_pos];
                    compress_block(&prev_blk, &ref_blk, &mut mem[lane * lane_len + cur_pos], pass != 0);
                }
            }
        }
    }

    let mut final_blk = [0u64; 128];
    for lane in 0..p {
        let tail = mem[lane * lane_len + lane_len - 1];
        for i in 0..128 {
            final_blk[i] ^= tail[i];
        }
    }
    let tag = blake2b_long(&block_to_bytes(&final_blk), tag_len);

    // Zeroize sensitive working memory
    for blk in &mut mem {
        *blk = [0u64; 128];
    }
    final_blk = [0u64; 128];
    addr_in = [0u64; 128];
    addr_out = [0u64; 128];
    let _ = (final_blk, addr_in, addr_out);

    Ok(tag)
}

/// Checks whether a 512-byte buffer resembles an encrypted VeraCrypt/TrueCrypt volume header
/// (high Shannon entropy, no plaintext MBR/VBR boot signature).
pub fn is_likely_veracrypt_header(header_512: &[u8]) -> bool {
    if header_512.len() < 512 {
        return false;
    }
    if header_512[510] == 0x55 && header_512[511] == 0xaa {
        return false;
    }
    let mut counts = [0u32; 256];
    for &b in &header_512[..512] {
        counts[b as usize] += 1;
    }
    let mut entropy = 0.0f64;
    for c in counts {
        if c > 0 {
            let p = c as f64 / 512.0;
            entropy -= p * p.log2();
        }
    }
    entropy >= 7.1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blake2b_matches_known_abc_prefix() {
        let digest = blake2b(b"abc", 64);
        assert_eq!(digest[0], 0xba);
        assert_eq!(digest[1], 0x80);
        assert_eq!(digest[2], 0xa5);
        assert_eq!(digest[3], 0x3f);
    }

    #[test]
    fn argon2id_produces_deterministic_32byte_tag() {
        let tag = argon2_hash(Argon2Variant::Argon2id, b"password", b"somesalt", 2, 64, 1, 32).unwrap();
        assert_eq!(tag.len(), 32);
        let tag2 = argon2_hash(Argon2Variant::Argon2id, b"password", b"somesalt", 2, 64, 1, 32).unwrap();
        assert_eq!(tag, tag2);
    }
}
