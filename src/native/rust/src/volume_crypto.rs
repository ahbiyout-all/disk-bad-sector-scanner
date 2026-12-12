//! Pure-Rust Zero-Dependency Volume Cryptography Engine for BitLocker (-FVE-FS-) & Linux LUKS v1/v2.
//! Implements FIPS 197 AES-128/192/256, IEEE 1619 XTS-AES, AES-CBC (ESSIV/Plain64),
//! RFC 3610 AES-CCM, SHA-1/SHA-256/SHA-512, HMAC, PBKDF2, AF-merge, BitLocker 1M stretcher,
//! and volatile RAM-only `VolatileDecryptedOverlay` (keys wiped automatically on Drop).

use std::collections::BTreeMap;

pub fn wipe_bytes(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

pub fn constant_time_equal(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn read_u16_le(b: &[u8], off: usize) -> u16 {
    if off + 2 > b.len() {
        return 0;
    }
    u16::from_le_bytes([b[off], b[off + 1]])
}

fn read_u32_le(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        return 0;
    }
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_u64_le(b: &[u8], off: usize) -> u64 {
    if off + 8 > b.len() {
        return 0;
    }
    u64::from_le_bytes([
        b[off], b[off + 1], b[off + 2], b[off + 3], b[off + 4], b[off + 5], b[off + 6], b[off + 7],
    ])
}

fn read_u16_be(b: &[u8], off: usize) -> u16 {
    if off + 2 > b.len() {
        return 0;
    }
    u16::from_be_bytes([b[off], b[off + 1]])
}

fn read_u32_be(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        return 0;
    }
    u32::from_be_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn read_u64_be(b: &[u8], off: usize) -> u64 {
    if off + 8 > b.len() {
        return 0;
    }
    u64::from_be_bytes([
        b[off], b[off + 1], b[off + 2], b[off + 3], b[off + 4], b[off + 5], b[off + 6], b[off + 7],
    ])
}

fn decode_null_term_ascii(buf: &[u8], start: usize, max_len: usize) -> String {
    let end = buf.len().min(start + max_len);
    if start >= end {
        return String::new();
    }
    let slice = &buf[start..end];
    let nul = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    String::from_utf8_lossy(&slice[..nul]).trim().to_string()
}

fn format_guid_le(buf: &[u8], off: usize) -> String {
    if off + 16 > buf.len() {
        return String::new();
    }
    let d1 = read_u32_le(buf, off);
    let d2 = read_u16_le(buf, off + 4);
    let d3 = read_u16_le(buf, off + 6);
    format!(
        "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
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

fn base64_decode(s: &str) -> Vec<u8> {
    fn val(b: u8) -> i8 {
        match b {
            b'A'..=b'Z' => (b - b'A') as i8,
            b'a'..=b'z' => (b - b'a' + 26) as i8,
            b'0'..=b'9' => (b - b'0' + 52) as i8,
            b'+' => 62,
            b'/' => 63,
            _ => -1,
        }
    }
    let mut out = Vec::with_capacity((s.len() * 3) / 4);
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    for &b in s.as_bytes() {
        if b == b'=' {
            break;
        }
        let v = val(b);
        if v < 0 {
            continue;
        }
        acc = (acc << 6) | (v as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xFF) as u8);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Pure-Rust FIPS 180-4 SHA-256, SHA-1, SHA-512, HMAC, PBKDF2
// ---------------------------------------------------------------------------

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const SHA256_IV: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

#[inline(always)]
fn sha256_compress_block(state: &mut [u32; 8], block: &[u8]) {
    let mut w = [0u32; 64];
    for i in 0..16 {
        let p = i * 4;
        w[i] = u32::from_be_bytes([block[p], block[p + 1], block[p + 2], block[p + 3]]);
    }
    for i in 16..64 {
        let w15 = w[i - 15];
        let w2 = w[i - 2];
        let s0 = w15.rotate_right(7) ^ w15.rotate_right(18) ^ (w15 >> 3);
        let s1 = w2.rotate_right(17) ^ w2.rotate_right(19) ^ (w2 >> 10);
        w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }
    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut state = SHA256_IV;
    let full = data.len() / 64;
    for i in 0..full {
        sha256_compress_block(&mut state, &data[i * 64..(i + 1) * 64]);
    }
    let rem = data.len() - full * 64;
    let pad_blocks = if rem >= 56 { 128 } else { 64 };
    let mut tail = [0u8; 128];
    tail[..rem].copy_from_slice(&data[full * 64..]);
    tail[rem] = 0x80;
    let bit_len = (data.len() as u64) * 8;
    tail[pad_blocks - 8..pad_blocks].copy_from_slice(&bit_len.to_be_bytes());
    for i in (0..pad_blocks).step_by(64) {
        sha256_compress_block(&mut state, &tail[i..i + 64]);
    }
    let mut out = [0u8; 32];
    for (i, v) in state.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&v.to_be_bytes());
    }
    wipe_bytes(&mut tail);
    out
}

pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let rem = data.len() % 64;
    let pad_len = if rem >= 56 { 128 } else { 64 };
    let mut msg = Vec::with_capacity(data.len() - rem + pad_len);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());

    let mut w = [0u32; 80];
    for chunk in msg.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = if i < 20 {
                ((b & c) | ((!b) & d), 0x5A827999u32)
            } else if i < 40 {
                (b ^ c ^ d, 0x6ED9EBA1u32)
            } else if i < 60 {
                ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32)
            } else {
                (b ^ c ^ d, 0xCA62C1D6u32)
            };
            let temp = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    wipe_bytes(&mut msg);
    let mut out = [0u8; 20];
    for (i, v) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&v.to_be_bytes());
    }
    out
}

const SHA512_K: [u64; 80] = [
    0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc,
    0x3956c25bf348b538, 0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118,
    0xd807aa98a3030242, 0x12835b0145706fbe, 0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2,
    0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235, 0xc19bf174cf692694,
    0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65,
    0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5,
    0x983e5152ee66dfab, 0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4,
    0xc6e00bf33da88fc2, 0xd5a79147930aa725, 0x06ca6351e003826f, 0x142929670a0e6e70,
    0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed, 0x53380d139d95b3df,
    0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
    0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30,
    0xd192e819d6ef5218, 0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8,
    0x19a4c116b8d2d0c8, 0x1e376c085141ab53, 0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8,
    0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373, 0x682e6ff3d6b2b8a3,
    0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec,
    0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b,
    0xca273eceea26619c, 0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178,
    0x06f067aa72176fba, 0x0a637dc5a2c898a6, 0x113f9804bef90dae, 0x1b710b35131c471b,
    0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc, 0x431d67c49c100d4c,
    0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817,
];

pub fn sha512(data: &[u8]) -> [u8; 64] {
    let mut h: [u64; 8] = [
        0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
        0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
    ];
    let rem = data.len() % 128;
    let pad_len = if rem >= 112 { 256 } else { 128 };
    let mut msg = Vec::with_capacity(data.len() - rem + pad_len);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 128) != 112 {
        msg.push(0);
    }
    let bit_len: u128 = (data.len() as u128) * 8;
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u64; 80];
    for chunk in msg.chunks_exact(128) {
        for i in 0..16 {
            w[i] = read_u64_be(chunk, i * 8);
        }
        for i in 16..80 {
            let s0 = w[i - 15].rotate_right(1) ^ w[i - 15].rotate_right(8) ^ (w[i - 15] >> 7);
            let s1 = w[i - 2].rotate_right(19) ^ w[i - 2].rotate_right(61) ^ (w[i - 2] >> 6);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..80 {
            let s1 = e.rotate_right(14) ^ e.rotate_right(18) ^ e.rotate_right(41);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(SHA512_K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(28) ^ a.rotate_right(34) ^ a.rotate_right(39);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    wipe_bytes(&mut msg);
    let mut out = [0u8; 64];
    for (i, v) in h.iter().enumerate() {
        out[i * 8..i * 8 + 8].copy_from_slice(&v.to_be_bytes());
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HashAlg {
    Sha1,
    Sha256,
    Sha512,
}

impl HashAlg {
    pub fn from_spec(spec: &str) -> Self {
        let low: String = spec.chars().filter(|c| c.is_ascii_alphanumeric()).flat_map(|c| c.to_lowercase()).collect();
        if low.contains("512") {
            Self::Sha512
        } else if low == "sha1" {
            Self::Sha1
        } else {
            Self::Sha256
        }
    }

    pub fn digest_len(self) -> usize {
        match self {
            Self::Sha1 => 20,
            Self::Sha256 => 32,
            Self::Sha512 => 64,
        }
    }

    pub fn block_len(self) -> usize {
        match self {
            Self::Sha1 | Self::Sha256 => 64,
            Self::Sha512 => 128,
        }
    }

    pub fn digest(self, data: &[u8]) -> Vec<u8> {
        match self {
            Self::Sha1 => sha1(data).to_vec(),
            Self::Sha256 => sha256(data).to_vec(),
            Self::Sha512 => sha512(data).to_vec(),
        }
    }
}

fn hmac_digest(alg: HashAlg, key: &[u8], data: &[u8]) -> Vec<u8> {
    let b_len = alg.block_len();
    let mut k_block = vec![0u8; b_len];
    if key.len() > b_len {
        let hashed = alg.digest(key);
        k_block[..hashed.len()].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = vec![0x36u8; b_len + data.len()];
    let mut opad = vec![0x5Cu8; b_len + alg.digest_len()];
    for i in 0..b_len {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    ipad[b_len..].copy_from_slice(data);
    let inner = alg.digest(&ipad);
    opad[b_len..].copy_from_slice(&inner);
    let res = alg.digest(&opad);
    wipe_bytes(&mut k_block);
    wipe_bytes(&mut ipad);
    wipe_bytes(&mut opad);
    res
}

pub fn pbkdf2_derive(
    secret: &[u8],
    salt: &[u8],
    iterations: u32,
    out_bytes: usize,
    hash_spec: &str,
) -> Vec<u8> {
    let alg = HashAlg::from_spec(hash_spec);
    let h_len = alg.digest_len();
    let iters = iterations.max(1);
    let blocks = out_bytes.div_ceil(h_len);
    let mut dk = Vec::with_capacity(blocks * h_len);

    for blk_idx in 1..=(blocks as u32) {
        let mut msg = Vec::with_capacity(salt.len() + 4);
        msg.extend_from_slice(salt);
        msg.extend_from_slice(&blk_idx.to_be_bytes());
        let mut u = hmac_digest(alg, secret, &msg);
        let mut t = u.clone();
        for _ in 1..iters {
            u = hmac_digest(alg, secret, &u);
            for (ti, &ui) in t.iter_mut().zip(u.iter()) {
                *ti ^= ui;
            }
        }
        dk.extend_from_slice(&t);
        wipe_bytes(&mut u);
        wipe_bytes(&mut t);
    }
    dk.truncate(out_bytes);
    dk
}

// ---------------------------------------------------------------------------
// FIPS 197 AES-128 / AES-192 / AES-256 Block Cipher
// ---------------------------------------------------------------------------

const AES_SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const AES_INV_SBOX: [u8; 256] = [
    0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
    0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
    0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
    0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
    0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
    0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
    0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
    0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
    0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
    0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
    0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
    0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
    0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
    0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
    0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
];

const AES_RCON: [u8; 10] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

#[inline(always)]
const fn xtime(x: u8) -> u8 {
    ((x as u16) << 1 ^ if (x & 0x80) != 0 { 0x1b } else { 0 }) as u8
}

#[inline(always)]
fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            p ^= a;
        }
        a = xtime(a);
        b >>= 1;
    }
    p
}

#[derive(Clone)]
pub struct AesCipher {
    nr: usize,
    rk: Vec<u8>,
}

impl Drop for AesCipher {
    fn drop(&mut self) {
        wipe_bytes(&mut self.rk);
    }
}

impl AesCipher {
    pub fn new(key: &[u8]) -> Result<Self, String> {
        if key.len() != 16 && key.len() != 24 && key.len() != 32 {
            return Err(format!("Unsupported AES key length: {} bytes", key.len()));
        }
        let nk = key.len() / 4;
        let nr = nk + 6;
        let total_words = 4 * (nr + 1);
        let mut rk = vec![0u8; total_words * 4];
        rk[..key.len()].copy_from_slice(key);

        for i in nk..total_words {
            let prev = (i - 1) * 4;
            let mut t0 = rk[prev];
            let mut t1 = rk[prev + 1];
            let mut t2 = rk[prev + 2];
            let mut t3 = rk[prev + 3];

            if i % nk == 0 {
                let tmp = t0;
                t0 = AES_SBOX[t1 as usize] ^ AES_RCON[(i / nk) - 1];
                t1 = AES_SBOX[t2 as usize];
                t2 = AES_SBOX[t3 as usize];
                t3 = AES_SBOX[tmp as usize];
            } else if nk > 6 && i % nk == 4 {
                t0 = AES_SBOX[t0 as usize];
                t1 = AES_SBOX[t1 as usize];
                t2 = AES_SBOX[t2 as usize];
                t3 = AES_SBOX[t3 as usize];
            }

            let back = (i - nk) * 4;
            let cur = i * 4;
            rk[cur] = rk[back] ^ t0;
            rk[cur + 1] = rk[back + 1] ^ t1;
            rk[cur + 2] = rk[back + 2] ^ t2;
            rk[cur + 3] = rk[back + 3] ^ t3;
        }

        Ok(Self { nr, rk })
    }

    pub fn encrypt_block(&self, input: &[u8; 16], output: &mut [u8; 16]) {
        let mut s = [0u8; 16];
        for i in 0..16 {
            s[i] = input[i] ^ self.rk[i];
        }
        for round in 1..self.nr {
            let b0 = AES_SBOX[s[0] as usize];
            let b1 = AES_SBOX[s[5] as usize];
            let b2 = AES_SBOX[s[10] as usize];
            let b3 = AES_SBOX[s[15] as usize];
            let b4 = AES_SBOX[s[4] as usize];
            let b5 = AES_SBOX[s[9] as usize];
            let b6 = AES_SBOX[s[14] as usize];
            let b7 = AES_SBOX[s[3] as usize];
            let b8 = AES_SBOX[s[8] as usize];
            let b9 = AES_SBOX[s[13] as usize];
            let b10 = AES_SBOX[s[2] as usize];
            let b11 = AES_SBOX[s[7] as usize];
            let b12 = AES_SBOX[s[12] as usize];
            let b13 = AES_SBOX[s[1] as usize];
            let b14 = AES_SBOX[s[6] as usize];
            let b15 = AES_SBOX[s[11] as usize];

            let ro = round * 16;
            let t = b0 ^ b1 ^ b2 ^ b3;
            s[0] = b0 ^ xtime(b0 ^ b1) ^ t ^ self.rk[ro];
            s[1] = b1 ^ xtime(b1 ^ b2) ^ t ^ self.rk[ro + 1];
            s[2] = b2 ^ xtime(b2 ^ b3) ^ t ^ self.rk[ro + 2];
            s[3] = b3 ^ xtime(b3 ^ b0) ^ t ^ self.rk[ro + 3];

            let t = b4 ^ b5 ^ b6 ^ b7;
            s[4] = b4 ^ xtime(b4 ^ b5) ^ t ^ self.rk[ro + 4];
            s[5] = b5 ^ xtime(b5 ^ b6) ^ t ^ self.rk[ro + 5];
            s[6] = b6 ^ xtime(b6 ^ b7) ^ t ^ self.rk[ro + 6];
            s[7] = b7 ^ xtime(b7 ^ b4) ^ t ^ self.rk[ro + 7];

            let t = b8 ^ b9 ^ b10 ^ b11;
            s[8] = b8 ^ xtime(b8 ^ b9) ^ t ^ self.rk[ro + 8];
            s[9] = b9 ^ xtime(b9 ^ b10) ^ t ^ self.rk[ro + 9];
            s[10] = b10 ^ xtime(b10 ^ b11) ^ t ^ self.rk[ro + 10];
            s[11] = b11 ^ xtime(b11 ^ b8) ^ t ^ self.rk[ro + 11];

            let t = b12 ^ b13 ^ b14 ^ b15;
            s[12] = b12 ^ xtime(b12 ^ b13) ^ t ^ self.rk[ro + 12];
            s[13] = b13 ^ xtime(b13 ^ b14) ^ t ^ self.rk[ro + 13];
            s[14] = b14 ^ xtime(b14 ^ b15) ^ t ^ self.rk[ro + 14];
            s[15] = b15 ^ xtime(b15 ^ b12) ^ t ^ self.rk[ro + 15];
        }
        let last = self.nr * 16;
        output[0] = AES_SBOX[s[0] as usize] ^ self.rk[last];
        output[1] = AES_SBOX[s[5] as usize] ^ self.rk[last + 1];
        output[2] = AES_SBOX[s[10] as usize] ^ self.rk[last + 2];
        output[3] = AES_SBOX[s[15] as usize] ^ self.rk[last + 3];
        output[4] = AES_SBOX[s[4] as usize] ^ self.rk[last + 4];
        output[5] = AES_SBOX[s[9] as usize] ^ self.rk[last + 5];
        output[6] = AES_SBOX[s[14] as usize] ^ self.rk[last + 6];
        output[7] = AES_SBOX[s[3] as usize] ^ self.rk[last + 7];
        output[8] = AES_SBOX[s[8] as usize] ^ self.rk[last + 8];
        output[9] = AES_SBOX[s[13] as usize] ^ self.rk[last + 9];
        output[10] = AES_SBOX[s[2] as usize] ^ self.rk[last + 10];
        output[11] = AES_SBOX[s[7] as usize] ^ self.rk[last + 11];
        output[12] = AES_SBOX[s[12] as usize] ^ self.rk[last + 12];
        output[13] = AES_SBOX[s[1] as usize] ^ self.rk[last + 13];
        output[14] = AES_SBOX[s[6] as usize] ^ self.rk[last + 14];
        output[15] = AES_SBOX[s[11] as usize] ^ self.rk[last + 15];
    }

    pub fn decrypt_block(&self, input: &[u8; 16], output: &mut [u8; 16]) {
        let mut s = [0u8; 16];
        let last = self.nr * 16;
        for i in 0..16 {
            s[i] = input[i] ^ self.rk[last + i];
        }
        for round in (1..self.nr).rev() {
            let b0 = AES_INV_SBOX[s[0] as usize];
            let b1 = AES_INV_SBOX[s[13] as usize];
            let b2 = AES_INV_SBOX[s[10] as usize];
            let b3 = AES_INV_SBOX[s[7] as usize];
            let b4 = AES_INV_SBOX[s[4] as usize];
            let b5 = AES_INV_SBOX[s[1] as usize];
            let b6 = AES_INV_SBOX[s[14] as usize];
            let b7 = AES_INV_SBOX[s[11] as usize];
            let b8 = AES_INV_SBOX[s[8] as usize];
            let b9 = AES_INV_SBOX[s[5] as usize];
            let b10 = AES_INV_SBOX[s[2] as usize];
            let b11 = AES_INV_SBOX[s[15] as usize];
            let b12 = AES_INV_SBOX[s[12] as usize];
            let b13 = AES_INV_SBOX[s[9] as usize];
            let b14 = AES_INV_SBOX[s[6] as usize];
            let b15 = AES_INV_SBOX[s[3] as usize];

            let ro = round * 16;
            let (u0, u1, u2, u3) = (b0 ^ self.rk[ro], b1 ^ self.rk[ro + 1], b2 ^ self.rk[ro + 2], b3 ^ self.rk[ro + 3]);
            s[0] = gf_mul(u0, 14) ^ gf_mul(u1, 11) ^ gf_mul(u2, 13) ^ gf_mul(u3, 9);
            s[1] = gf_mul(u0, 9) ^ gf_mul(u1, 14) ^ gf_mul(u2, 11) ^ gf_mul(u3, 13);
            s[2] = gf_mul(u0, 13) ^ gf_mul(u1, 9) ^ gf_mul(u2, 14) ^ gf_mul(u3, 11);
            s[3] = gf_mul(u0, 11) ^ gf_mul(u1, 13) ^ gf_mul(u2, 9) ^ gf_mul(u3, 14);

            let (u4, u5, u6, u7) = (b4 ^ self.rk[ro + 4], b5 ^ self.rk[ro + 5], b6 ^ self.rk[ro + 6], b7 ^ self.rk[ro + 7]);
            s[4] = gf_mul(u4, 14) ^ gf_mul(u5, 11) ^ gf_mul(u6, 13) ^ gf_mul(u7, 9);
            s[5] = gf_mul(u4, 9) ^ gf_mul(u5, 14) ^ gf_mul(u6, 11) ^ gf_mul(u7, 13);
            s[6] = gf_mul(u4, 13) ^ gf_mul(u5, 9) ^ gf_mul(u6, 14) ^ gf_mul(u7, 11);
            s[7] = gf_mul(u4, 11) ^ gf_mul(u5, 13) ^ gf_mul(u6, 9) ^ gf_mul(u7, 14);

            let (u8, u9, u10, u11) = (b8 ^ self.rk[ro + 8], b9 ^ self.rk[ro + 9], b10 ^ self.rk[ro + 10], b11 ^ self.rk[ro + 11]);
            s[8] = gf_mul(u8, 14) ^ gf_mul(u9, 11) ^ gf_mul(u10, 13) ^ gf_mul(u11, 9);
            s[9] = gf_mul(u8, 9) ^ gf_mul(u9, 14) ^ gf_mul(u10, 11) ^ gf_mul(u11, 13);
            s[10] = gf_mul(u8, 13) ^ gf_mul(u9, 9) ^ gf_mul(u10, 14) ^ gf_mul(u11, 11);
            s[11] = gf_mul(u8, 11) ^ gf_mul(u9, 13) ^ gf_mul(u10, 9) ^ gf_mul(u11, 14);

            let (u12, u13, u14, u15) = (b12 ^ self.rk[ro + 12], b13 ^ self.rk[ro + 13], b14 ^ self.rk[ro + 14], b15 ^ self.rk[ro + 15]);
            s[12] = gf_mul(u12, 14) ^ gf_mul(u13, 11) ^ gf_mul(u14, 13) ^ gf_mul(u15, 9);
            s[13] = gf_mul(u12, 9) ^ gf_mul(u13, 14) ^ gf_mul(u14, 11) ^ gf_mul(u15, 13);
            s[14] = gf_mul(u12, 13) ^ gf_mul(u13, 9) ^ gf_mul(u14, 14) ^ gf_mul(u15, 11);
            s[15] = gf_mul(u12, 11) ^ gf_mul(u13, 13) ^ gf_mul(u14, 9) ^ gf_mul(u15, 14);
        }
        output[0] = AES_INV_SBOX[s[0] as usize] ^ self.rk[0];
        output[1] = AES_INV_SBOX[s[13] as usize] ^ self.rk[1];
        output[2] = AES_INV_SBOX[s[10] as usize] ^ self.rk[2];
        output[3] = AES_INV_SBOX[s[7] as usize] ^ self.rk[3];
        output[4] = AES_INV_SBOX[s[4] as usize] ^ self.rk[4];
        output[5] = AES_INV_SBOX[s[1] as usize] ^ self.rk[5];
        output[6] = AES_INV_SBOX[s[14] as usize] ^ self.rk[6];
        output[7] = AES_INV_SBOX[s[11] as usize] ^ self.rk[7];
        output[8] = AES_INV_SBOX[s[8] as usize] ^ self.rk[8];
        output[9] = AES_INV_SBOX[s[5] as usize] ^ self.rk[9];
        output[10] = AES_INV_SBOX[s[2] as usize] ^ self.rk[10];
        output[11] = AES_INV_SBOX[s[15] as usize] ^ self.rk[11];
        output[12] = AES_INV_SBOX[s[12] as usize] ^ self.rk[12];
        output[13] = AES_INV_SBOX[s[9] as usize] ^ self.rk[13];
        output[14] = AES_INV_SBOX[s[6] as usize] ^ self.rk[14];
        output[15] = AES_INV_SBOX[s[3] as usize] ^ self.rk[15];
    }
}

#[inline(always)]
fn gf128_mul_x(tweak: &mut [u8; 16]) {
    let mut carry = 0u8;
    for byte in tweak.iter_mut() {
        let next = (*byte >> 7) & 1;
        *byte = (*byte << 1) | carry;
        carry = next;
    }
    if carry != 0 {
        tweak[0] ^= 0x87;
    }
}

pub fn xts_encrypt_sector(
    cipher_data: &AesCipher,
    cipher_tweak: &AesCipher,
    tweak_number: u64,
    plaintext: &[u8],
) -> Vec<u8> {
    let mut tweak_in = [0u8; 16];
    tweak_in[..8].copy_from_slice(&tweak_number.to_le_bytes());
    let mut tweak = [0u8; 16];
    cipher_tweak.encrypt_block(&tweak_in, &mut tweak);

    let mut out = vec![0u8; plaintext.len()];
    let blocks = plaintext.len() / 16;
    let mut tmp = [0u8; 16];
    let mut enc = [0u8; 16];
    for b in 0..blocks {
        let off = b * 16;
        for i in 0..16 {
            tmp[i] = plaintext[off + i] ^ tweak[i];
        }
        cipher_data.encrypt_block(&tmp, &mut enc);
        for i in 0..16 {
            out[off + i] = enc[i] ^ tweak[i];
        }
        gf128_mul_x(&mut tweak);
    }
    out
}

pub fn xts_decrypt_sector(
    cipher_data: &AesCipher,
    cipher_tweak: &AesCipher,
    tweak_number: u64,
    ciphertext: &[u8],
) -> Vec<u8> {
    let mut tweak_in = [0u8; 16];
    tweak_in[..8].copy_from_slice(&tweak_number.to_le_bytes());
    let mut tweak = [0u8; 16];
    cipher_tweak.encrypt_block(&tweak_in, &mut tweak);

    let mut out = vec![0u8; ciphertext.len()];
    let blocks = ciphertext.len() / 16;
    let mut tmp = [0u8; 16];
    let mut dec = [0u8; 16];
    for b in 0..blocks {
        let off = b * 16;
        for i in 0..16 {
            tmp[i] = ciphertext[off + i] ^ tweak[i];
        }
        cipher_data.decrypt_block(&tmp, &mut dec);
        for i in 0..16 {
            out[off + i] = dec[i] ^ tweak[i];
        }
        gf128_mul_x(&mut tweak);
    }
    out
}

pub fn aes_cbc_decrypt_sector(cipher: &AesCipher, iv16: &[u8; 16], ciphertext: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; ciphertext.len()];
    let mut prev = *iv16;
    let mut tmp = [0u8; 16];
    let mut blk = [0u8; 16];
    for off in (0..ciphertext.len()).step_by(16) {
        if off + 16 > ciphertext.len() {
            break;
        }
        blk.copy_from_slice(&ciphertext[off..off + 16]);
        cipher.decrypt_block(&blk, &mut tmp);
        for i in 0..16 {
            out[off + i] = tmp[i] ^ prev[i];
        }
        prev.copy_from_slice(&blk);
    }
    out
}

fn ccm_compute_ctr_and_tag(
    key: &[u8],
    nonce: &[u8],
    input: &[u8],
    mac_len: usize,
    encrypt: bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    if nonce.len() < 7 || nonce.len() > 13 {
        return Err(format!("Invalid AES-CCM nonce length: {}", nonce.len()));
    }
    let l_param = 15 - nonce.len();
    let cipher = AesCipher::new(key)?;

    let mut s0 = [0u8; 16];
    let mut ctr_blk = [0u8; 16];
    ctr_blk[0] = (l_param - 1) as u8;
    ctr_blk[1..1 + nonce.len()].copy_from_slice(nonce);
    cipher.encrypt_block(&ctr_blk, &mut s0);

    let mut payload = vec![0u8; input.len()];
    let mut keystream = [0u8; 16];
    let mut counter: u32 = 1;
    for off in (0..input.len()).step_by(16) {
        let mut c = counter;
        counter += 1;
        for i in (16 - l_param..16).rev() {
            ctr_blk[i] = (c & 0xff) as u8;
            c >>= 8;
        }
        cipher.encrypt_block(&ctr_blk, &mut keystream);
        let take = (input.len() - off).min(16);
        for i in 0..take {
            payload[off + i] = input[off + i] ^ keystream[i];
        }
    }

    let pt = if encrypt { input } else { &payload };
    let mut mac_blk = [0u8; 16];
    mac_blk[0] = ((((mac_len - 2) / 2) as u8) << 3) | ((l_param - 1) as u8);
    mac_blk[1..1 + nonce.len()].copy_from_slice(nonce);
    let mut p_len = pt.len();
    for i in (16 - l_param..16).rev() {
        mac_blk[i] = (p_len & 0xff) as u8;
        p_len >>= 8;
    }

    let mut cbc = [0u8; 16];
    cipher.encrypt_block(&mac_blk, &mut cbc);

    let mut padded = [0u8; 16];
    for off in (0..pt.len()).step_by(16) {
        padded.fill(0);
        let take = (pt.len() - off).min(16);
        padded[..take].copy_from_slice(&pt[off..off + take]);
        for i in 0..16 {
            padded[i] ^= cbc[i];
        }
        cipher.encrypt_block(&padded, &mut cbc);
    }

    let mut mac = vec![0u8; mac_len];
    for i in 0..mac_len {
        mac[i] = cbc[i] ^ s0[i];
    }
    Ok((payload, mac))
}

pub fn aes_ccm_encrypt(key: &[u8], nonce: &[u8], plaintext: &[u8], mac_len: usize) -> Result<(Vec<u8>, Vec<u8>), String> {
    ccm_compute_ctr_and_tag(key, nonce, plaintext, mac_len, true)
}

pub fn aes_ccm_decrypt_and_verify(
    key: &[u8],
    nonce: &[u8],
    ciphertext: &[u8],
    expected_mac: &[u8],
) -> Result<Vec<u8>, String> {
    let (mut payload, mut mac) = ccm_compute_ctr_and_tag(key, nonce, ciphertext, expected_mac.len(), false)?;
    if !constant_time_equal(&mac, expected_mac) {
        wipe_bytes(&mut payload);
        wipe_bytes(&mut mac);
        return Err("AES-CCM 인증 태그(MAC) 불일치: 올바른 복구 키 또는 암호가 아닙니다.".to_string());
    }
    wipe_bytes(&mut mac);
    Ok(payload)
}

// ---------------------------------------------------------------------------
// BitLocker (-FVE-FS-) Recovery Key Validator, Stretcher, Parser & Unlocker
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct BitLockerRecoveryKeyValidation {
    pub valid: bool,
    pub formatted: String,
    pub intermediate_key: [u8; 16],
    pub invalid_groups: Vec<usize>,
    pub error_message: Option<String>,
}

pub fn validate_bitlocker_recovery_password(input: &str) -> BitLockerRecoveryKeyValidation {
    let digits: String = input.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() != 48 {
        return BitLockerRecoveryKeyValidation {
            valid: false,
            formatted: digits.clone(),
            intermediate_key: [0u8; 16],
            invalid_groups: vec![],
            error_message: Some(format!(
                "BitLocker 복구 키는 정확히 48자리 숫자여야 합니다 (현재 {}자리).",
                digits.len()
            )),
        };
    }

    let mut intermediate_key = [0u8; 16];
    let mut groups = Vec::with_capacity(8);
    let mut invalid_groups = Vec::new();
    for g in 0..8 {
        let grp = &digits[g * 6..(g + 1) * 6];
        groups.push(grp.to_string());
        let val = grp.parse::<u32>().unwrap_or(u32::MAX);
        if val >= 720896 || (val % 11) != 0 {
            invalid_groups.push(g);
        } else {
            let word = (val / 11) as u16;
            intermediate_key[g * 2] = (word & 0xff) as u8;
            intermediate_key[g * 2 + 1] = (word >> 8) as u8;
        }
    }

    if !invalid_groups.is_empty() {
        wipe_bytes(&mut intermediate_key);
        let grp_list = invalid_groups
            .iter()
            .map(|i| format!("{}번째", i + 1))
            .collect::<Vec<_>>()
            .join(", ");
        return BitLockerRecoveryKeyValidation {
            valid: false,
            formatted: groups.join("-"),
            intermediate_key: [0u8; 16],
            invalid_groups,
            error_message: Some(format!(
                "복구 키 체크섬 오류: {} 6자리 그룹이 BitLocker Mod-11 검증 규칙을 통과하지 못했습니다.",
                grp_list
            )),
        };
    }

    BitLockerRecoveryKeyValidation {
        valid: true,
        formatted: groups.join("-"),
        intermediate_key,
        invalid_groups: vec![],
        error_message: None,
    }
}

pub fn encode_bitlocker_recovery_password_from_key(key16: &[u8; 16]) -> String {
    (0..8)
        .map(|g| {
            let w = u16::from_le_bytes([key16[g * 2], key16[g * 2 + 1]]) as u32;
            format!("{:06}", w * 11)
        })
        .collect::<Vec<_>>()
        .join("-")
}

pub fn derive_bitlocker_passphrase_base_hash(passphrase: &str) -> [u8; 32] {
    let mut utf16 = Vec::with_capacity(passphrase.len() * 2);
    for u in passphrase.encode_utf16() {
        utf16.extend_from_slice(&u.to_le_bytes());
    }
    let mut h1 = sha256(&utf16);
    let h2 = sha256(&h1);
    wipe_bytes(&mut utf16);
    wipe_bytes(&mut h1);
    h2
}

pub fn stretch_bitlocker_key(base_hash: &[u8; 32], salt16: &[u8], rounds: u32) -> Result<[u8; 32], String> {
    if salt16.len() != 16 {
        return Err("BitLocker key stretching requires 16-byte salt.".to_string());
    }
    let mut b1 = [0u8; 64];
    let mut b2 = [0u8; 64];
    b1[32..64].copy_from_slice(base_hash);
    b2[..16].copy_from_slice(salt16);
    b2[24] = 0x80;
    b2[62] = 0x02;
    b2[63] = 0xc0;

    let mut state: [u32; 8];
    for i in 0..rounds {
        b2[16..20].copy_from_slice(&i.to_le_bytes());
        state = SHA256_IV;
        sha256_compress_block(&mut state, &b1);
        sha256_compress_block(&mut state, &b2);
        for (s, v) in state.iter().enumerate() {
            b1[s * 4..s * 4 + 4].copy_from_slice(&v.to_be_bytes());
        }
    }

    let mut out = [0u8; 32];
    out.copy_from_slice(&b1[..32]);
    wipe_bytes(&mut b1);
    wipe_bytes(&mut b2);
    Ok(out)
}

#[derive(Debug, Clone)]
pub struct BitLockerVmkInfo {
    pub guid: String,
    pub protection_type: u16,
    pub protection_label: String,
    pub stretch_salt: Option<Vec<u8>>,
    pub ccm_nonce: Option<Vec<u8>>,
    pub ccm_mac: Option<Vec<u8>>,
    pub ccm_ciphertext: Option<Vec<u8>>,
    pub clear_key_raw: Option<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub struct BitLockerHeaderSummary {
    pub volume_guid: String,
    pub bytes_per_sector: u32,
    pub encrypted_volume_size: u64,
    pub encryption_method_code: u32,
    pub encryption_method_label: String,
    pub vmks: Vec<BitLockerVmkInfo>,
    pub has_recovery_password: bool,
    pub has_passphrase: bool,
    pub has_clear_key: bool,
    pub has_fvek: bool,
    pub fvek_nonce: Option<Vec<u8>>,
    pub fvek_mac: Option<Vec<u8>>,
    pub fvek_ciphertext: Option<Vec<u8>>,
    pub volume_header_offset: Option<u64>,
    pub volume_header_size: Option<u64>,
    pub diagnostic_note: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BlCipherMode {
    Xts,
    Cbc,
    Diffuser,
    Unknown,
}

fn bitlocker_method_info(code: u32) -> (String, BlCipherMode) {
    match code & 0xffff {
        0x8005 => ("AES-XTS-256".to_string(), BlCipherMode::Xts),
        0x8004 => ("AES-XTS-128".to_string(), BlCipherMode::Xts),
        0x8003 => ("AES-CBC-256".to_string(), BlCipherMode::Cbc),
        0x8002 => ("AES-CBC-128".to_string(), BlCipherMode::Cbc),
        0x8001 => ("AES-CBC-256 + Elephant Diffuser".to_string(), BlCipherMode::Diffuser),
        0x8000 => ("AES-CBC-128 + Elephant Diffuser".to_string(), BlCipherMode::Diffuser),
        other => (format!("BitLocker Method (0x{:04X})", other), BlCipherMode::Unknown),
    }
}

fn bitlocker_protection_label(pt: u16) -> String {
    match pt {
        0x0000 => "Clear Key".to_string(),
        0x0100 => "TPM".to_string(),
        0x0200 => "Smartcard / Certificate".to_string(),
        0x0500 => "External Startup Key (.BEK)".to_string(),
        0x0800 => "Recovery Password (48-Digit)".to_string(),
        0x2000 => "Passphrase".to_string(),
        _ => format!("Protector (0x{:04x})", pt),
    }
}

pub fn inspect_bitlocker_volume_header<F>(
    read_range: &mut F,
    volume_offset_bytes: u64,
    volume_length_bytes: u64,
) -> Result<BitLockerHeaderSummary, String>
where
    F: FnMut(u64, usize) -> Result<Vec<u8>, String>,
{
    let vbr = read_range(volume_offset_bytes, 512)?;
    if vbr.len() < 512 || &vbr[3..11] != b"-FVE-FS-" {
        return Err("유효한 BitLocker(-FVE-FS-) 볼륨 부트 섹터가 아닙니다.".to_string());
    }
    let bytes_per_sector = (read_u16_le(&vbr, 11) as u32).max(512);
    let candidates = [
        read_u64_le(&vbr, 0xb0),
        read_u64_le(&vbr, 0xb8),
        read_u64_le(&vbr, 0xc0),
    ];

    for meta_rel in candidates {
        if meta_rel < 512 || meta_rel + 112 > volume_length_bytes {
            continue;
        }
        let meta_len = (volume_length_bytes - meta_rel).min(65536) as usize;
        let meta = read_range(volume_offset_bytes + meta_rel, meta_len)?;
        if meta.len() < 112 || &meta[0..8] != b"-FVE-FS-" {
            continue;
        }
        let encrypted_volume_size = read_u64_le(&meta, 0x10).max(volume_length_bytes);
        let metadata_size = read_u32_le(&meta, 0x40) as usize;
        let fve_header_size = (read_u32_le(&meta, 0x48) as usize).max(48);
        let volume_guid = format_guid_le(&meta, 0x50);
        let enc_code = {
            let c = read_u32_le(&meta, 0x64);
            if c == 0 { 0x8005 } else { c }
        };
        let (method_label, _) = bitlocker_method_info(enc_code);

        let entries_start = 0x40 + fve_header_size;
        let entries_end = if metadata_size > entries_start && 0x40 + metadata_size <= meta.len() {
            0x40 + metadata_size
        } else {
            meta.len()
        };

        let mut vmks = Vec::new();
        let mut fvek_nonce = None;
        let mut fvek_mac = None;
        let mut fvek_ciphertext = None;
        let mut volume_header_offset = None;
        let mut volume_header_size = None;

        let mut pos = entries_start;
        while pos + 8 <= entries_end {
            let datum_size = read_u16_le(&meta, pos) as usize;
            let entry_type = read_u16_le(&meta, pos + 2);
            let value_type = read_u16_le(&meta, pos + 4);
            if datum_size < 8 || pos + datum_size > entries_end {
                break;
            }
            if (entry_type == 0x0002 || value_type == 0x0008) && datum_size >= 36 {
                let guid = format_guid_le(&meta, pos + 8);
                let pt = read_u16_le(&meta, pos + 32);
                let mut vmk = BitLockerVmkInfo {
                    guid,
                    protection_type: pt,
                    protection_label: bitlocker_protection_label(pt),
                    stretch_salt: None,
                    ccm_nonce: None,
                    ccm_mac: None,
                    ccm_ciphertext: None,
                    clear_key_raw: None,
                };
                let mut sub = pos + 36;
                let sub_end = pos + datum_size;
                while sub + 8 <= sub_end {
                    let sub_sz = read_u16_le(&meta, sub) as usize;
                    let sub_vt = read_u16_le(&meta, sub + 4);
                    if sub_sz < 8 || sub + sub_sz > sub_end {
                        break;
                    }
                    if sub_vt == 0x0003 && sub_sz >= 28 {
                        vmk.stretch_salt = Some(meta[sub + 12..sub + 28].to_vec());
                    } else if sub_vt == 0x0005 && sub_sz > 36 {
                        vmk.ccm_nonce = Some(meta[sub + 8..sub + 20].to_vec());
                        vmk.ccm_mac = Some(meta[sub + 20..sub + 36].to_vec());
                        vmk.ccm_ciphertext = Some(meta[sub + 36..sub + sub_sz].to_vec());
                    } else if sub_vt == 0x0001 && sub_sz >= 12 {
                        vmk.clear_key_raw = Some(meta[sub + 12..sub + sub_sz].to_vec());
                    }
                    sub += sub_sz;
                }
                vmks.push(vmk);
            } else if entry_type == 0x0003 && value_type == 0x0005 && datum_size > 36 {
                fvek_nonce = Some(meta[pos + 8..pos + 20].to_vec());
                fvek_mac = Some(meta[pos + 20..pos + 36].to_vec());
                fvek_ciphertext = Some(meta[pos + 36..pos + datum_size].to_vec());
            } else if (entry_type == 0x000f || value_type == 0x000f) && datum_size >= 24 {
                volume_header_offset = Some(read_u64_le(&meta, pos + 8));
                volume_header_size = Some(read_u64_le(&meta, pos + 16));
            }
            pos += datum_size;
        }

        let has_recovery = vmks.iter().any(|v| v.protection_type == 0x0800);
        let has_pass = vmks.iter().any(|v| v.protection_type == 0x2000);
        let has_clear = vmks.iter().any(|v| v.protection_type == 0x0000);
        let has_fvek = fvek_nonce.is_some() && fvek_mac.is_some() && fvek_ciphertext.is_some();
        let labels = vmks.iter().map(|v| v.protection_label.as_str()).collect::<Vec<_>>().join(", ");

        return Ok(BitLockerHeaderSummary {
            volume_guid,
            bytes_per_sector,
            encrypted_volume_size,
            encryption_method_code: enc_code,
            encryption_method_label: method_label.clone(),
            vmks,
            has_recovery_password: has_recovery,
            has_passphrase: has_pass,
            has_clear_key: has_clear,
            has_fvek,
            fvek_nonce,
            fvek_mac,
            fvek_ciphertext,
            volume_header_offset,
            volume_header_size,
            diagnostic_note: format!("BitLocker {} · VMK 보호기 ({})", method_label, labels),
        });
    }

    Err("유효한 BitLocker FVE 메타데이터 블록(-FVE-FS-)을 판독하지 못했습니다.".to_string())
}

fn unwrap_key_datum(plain: &[u8]) -> (u32, Vec<u8>) {
    if plain.len() >= 12 {
        let d_size = read_u16_le(plain, 0) as usize;
        let v_type = read_u16_le(plain, 4);
        if v_type == 0x0001 && d_size >= 12 && d_size <= plain.len() {
            return (read_u32_le(plain, 8), plain[12..d_size].to_vec());
        }
    }
    (0, plain.to_vec())
}

// ---------------------------------------------------------------------------
// Linux LUKS v1 & v2 Parser, AF-Merge & Volatile Decryption Overlay
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LuksKdfType {
    Pbkdf2,
    Argon2id,
    Argon2i,
    Unknown,
}

#[derive(Debug, Clone)]
pub struct LuksKeyslotInfo {
    pub index: usize,
    pub active: bool,
    pub kdf_type: LuksKdfType,
    pub iterations: u32,
    pub salt: Vec<u8>,
    pub area_offset_bytes: u64,
    pub area_size_bytes: u64,
    pub stripes: u32,
    pub hash_alg: String,
    pub encryption_spec: String,
    pub key_size_bytes: usize,
}

#[derive(Debug, Clone)]
pub struct LuksHeaderSummary {
    pub version: u16,
    pub uuid: String,
    pub label: String,
    pub cipher_spec: String,
    pub hash_spec: String,
    pub key_bytes: usize,
    pub payload_offset_bytes: u64,
    pub crypto_sector_size: u32,
    pub mk_digest: Vec<u8>,
    pub mk_digest_salt: Vec<u8>,
    pub mk_digest_iterations: u32,
    pub mk_digest_hash: String,
    pub keyslots: Vec<LuksKeyslotInfo>,
    pub has_pbkdf2_slot: bool,
    pub has_argon2_only: bool,
    pub diagnostic_note: String,
}

/// Minimal zero-dependency JSON parser for LUKS2 metadata headers.
#[derive(Debug, Clone)]
#[allow(dead_code)]
enum JsonVal {
    Str(String),
    Num(f64),
    Bool(bool),
    Null,
    Obj(BTreeMap<String, JsonVal>),
    Arr(Vec<JsonVal>),
}

impl JsonVal {
    fn as_obj(&self) -> Option<&BTreeMap<String, JsonVal>> {
        match self {
            JsonVal::Obj(m) => Some(m),
            _ => None,
        }
    }
    fn as_str(&self) -> Option<&str> {
        match self {
            JsonVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
    fn as_u64(&self) -> Option<u64> {
        match self {
            JsonVal::Num(n) => Some((*n).max(0.0) as u64),
            JsonVal::Str(s) => s.parse::<u64>().ok(),
            _ => None,
        }
    }
    fn get(&self, key: &str) -> Option<&JsonVal> {
        self.as_obj().and_then(|m| m.get(key))
    }
}

struct JsonParser<'a> {
    s: &'a [u8],
    i: usize,
}

impl<'a> JsonParser<'a> {
    fn skip_ws(&mut self) {
        while self.i < self.s.len() && self.s[self.i].is_ascii_whitespace() {
            self.i += 1;
        }
    }
    fn parse_val(&mut self) -> Result<JsonVal, String> {
        self.skip_ws();
        if self.i >= self.s.len() {
            return Err("Unexpected JSON EOF".to_string());
        }
        match self.s[self.i] {
            b'{' => self.parse_obj(),
            b'[' => self.parse_arr(),
            b'"' => Ok(JsonVal::Str(self.parse_str()?)),
            b't' => {
                self.i += 4;
                Ok(JsonVal::Bool(true))
            }
            b'f' => {
                self.i += 5;
                Ok(JsonVal::Bool(false))
            }
            b'n' => {
                self.i += 4;
                Ok(JsonVal::Null)
            }
            _ => self.parse_num(),
        }
    }
    fn parse_str(&mut self) -> Result<String, String> {
        if self.s.get(self.i) != Some(&b'"') {
            return Err("Expected string quote".to_string());
        }
        self.i += 1;
        let mut out = String::new();
        while self.i < self.s.len() {
            let b = self.s[self.i];
            self.i += 1;
            if b == b'"' {
                return Ok(out);
            }
            if b == b'\\' && self.i < self.s.len() {
                let esc = self.s[self.i];
                self.i += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    _ => out.push(esc as char),
                }
            } else {
                out.push(b as char);
            }
        }
        Err("Unterminated string".to_string())
    }
    fn parse_num(&mut self) -> Result<JsonVal, String> {
        let start = self.i;
        while self.i < self.s.len()
            && (self.s[self.i].is_ascii_digit() || matches!(self.s[self.i], b'-' | b'+' | b'.' | b'e' | b'E'))
        {
            self.i += 1;
        }
        let txt = std::str::from_utf8(&self.s[start..self.i]).unwrap_or("0");
        let v = txt.parse::<f64>().unwrap_or(0.0);
        Ok(JsonVal::Num(v))
    }
    fn parse_obj(&mut self) -> Result<JsonVal, String> {
        self.i += 1; // '{'
        let mut map = BTreeMap::new();
        loop {
            self.skip_ws();
            if self.i >= self.s.len() || self.s[self.i] == b'}' {
                self.i += 1;
                return Ok(JsonVal::Obj(map));
            }
            let key = self.parse_str()?;
            self.skip_ws();
            if self.s.get(self.i) == Some(&b':') {
                self.i += 1;
            }
            let val = self.parse_val()?;
            map.insert(key, val);
            self.skip_ws();
            if self.s.get(self.i) == Some(&b',') {
                self.i += 1;
            }
        }
    }
    fn parse_arr(&mut self) -> Result<JsonVal, String> {
        self.i += 1; // '['
        let mut arr = Vec::new();
        loop {
            self.skip_ws();
            if self.i >= self.s.len() || self.s[self.i] == b']' {
                self.i += 1;
                return Ok(JsonVal::Arr(arr));
            }
            arr.push(self.parse_val()?);
            self.skip_ws();
            if self.s.get(self.i) == Some(&b',') {
                self.i += 1;
            }
        }
    }
}

pub fn af_diffuse(data: &[u8], hash_spec: &str) -> Vec<u8> {
    let alg = HashAlg::from_spec(hash_spec);
    let dlen = alg.digest_len();
    let full = data.len() / dlen;
    let rem = data.len() % dlen;
    let mut out = vec![0u8; data.len()];

    for i in 0..full {
        let mut in_buf = Vec::with_capacity(4 + dlen);
        in_buf.extend_from_slice(&(i as u32).to_be_bytes());
        in_buf.extend_from_slice(&data[i * dlen..(i + 1) * dlen]);
        let dig = alg.digest(&in_buf);
        out[i * dlen..(i + 1) * dlen].copy_from_slice(&dig[..dlen]);
    }
    if rem > 0 {
        let mut in_buf = Vec::with_capacity(4 + rem);
        in_buf.extend_from_slice(&(full as u32).to_be_bytes());
        in_buf.extend_from_slice(&data[full * dlen..]);
        let dig = alg.digest(&in_buf);
        out[full * dlen..].copy_from_slice(&dig[..rem]);
    }
    out
}

pub fn af_merge(split_key: &[u8], block_bytes: usize, stripes: usize, hash_spec: &str) -> Result<Vec<u8>, String> {
    if split_key.len() < block_bytes * stripes || stripes == 0 {
        return Err("LUKS split key buffer too small".to_string());
    }
    let mut buf = vec![0u8; block_bytes];
    for i in 0..(stripes - 1) {
        let off = i * block_bytes;
        for j in 0..block_bytes {
            buf[j] ^= split_key[off + j];
        }
        let next = af_diffuse(&buf, hash_spec);
        wipe_bytes(&mut buf);
        buf = next;
    }
    let last_off = (stripes - 1) * block_bytes;
    for j in 0..block_bytes {
        buf[j] ^= split_key[last_off + j];
    }
    Ok(buf)
}

pub fn inspect_luks_volume_header<F>(
    read_range: &mut F,
    volume_offset_bytes: u64,
) -> Result<LuksHeaderSummary, String>
where
    F: FnMut(u64, usize) -> Result<Vec<u8>, String>,
{
    let hdr = read_range(volume_offset_bytes, 4096)?;
    if hdr.len() < 592 || &hdr[0..6] != b"LUKS\xBA\xBE" {
        return Err("유효한 LUKS 컨테이너 시그니처(LUKS\\xBA\\xBE)가 아닙니다.".to_string());
    }
    let version = read_u16_be(&hdr, 6);
    if version == 1 {
        let cipher_name = {
            let s = decode_null_term_ascii(&hdr, 0x08, 32);
            if s.is_empty() { "aes".to_string() } else { s }
        };
        let cipher_mode = {
            let s = decode_null_term_ascii(&hdr, 0x28, 32);
            if s.is_empty() { "xts-plain64".to_string() } else { s }
        };
        let hash_spec = {
            let s = decode_null_term_ascii(&hdr, 0x48, 32);
            if s.is_empty() { "sha256".to_string() } else { s }
        };
        let payload_offset_sec = read_u32_be(&hdr, 0x68) as u64;
        let key_bytes = read_u32_be(&hdr, 0x6c) as usize;
        let mk_digest = hdr[0x70..0x84].to_vec();
        let mk_digest_salt = hdr[0x84..0xa4].to_vec();
        let mk_digest_iterations = read_u32_be(&hdr, 0xa4).max(1000);
        let uuid = decode_null_term_ascii(&hdr, 0xa8, 40);

        let mut keyslots = Vec::with_capacity(8);
        for i in 0..8 {
            let slot_off = 0xd0 + i * 48;
            let active = read_u32_be(&hdr, slot_off) == 0x00ac71f3;
            let iterations = read_u32_be(&hdr, slot_off + 4);
            let salt = hdr[slot_off + 8..slot_off + 40].to_vec();
            let area_off = (read_u32_be(&hdr, slot_off + 40) as u64) * 512;
            let stripes = read_u32_be(&hdr, slot_off + 44).max(4000);
            keyslots.push(LuksKeyslotInfo {
                index: i,
                active,
                kdf_type: LuksKdfType::Pbkdf2,
                iterations,
                salt,
                area_offset_bytes: area_off,
                area_size_bytes: (key_bytes as u64) * (stripes as u64),
                stripes,
                hash_alg: hash_spec.clone(),
                encryption_spec: format!("{}-{}", cipher_name, cipher_mode),
                key_size_bytes: key_bytes,
            });
        }
        let active_cnt = keyslots.iter().filter(|k| k.active).count();
        let short_id = if uuid.len() >= 8 { &uuid[..8] } else { &uuid };
        return Ok(LuksHeaderSummary {
            version: 1,
            uuid: uuid.clone(),
            label: format!("LUKS v1 ({})", short_id),
            cipher_spec: format!("{}-{}", cipher_name, cipher_mode),
            hash_spec: hash_spec.clone(),
            key_bytes,
            payload_offset_bytes: payload_offset_sec * 512,
            crypto_sector_size: 512,
            mk_digest,
            mk_digest_salt,
            mk_digest_iterations,
            mk_digest_hash: hash_spec,
            keyslots,
            has_pbkdf2_slot: active_cnt > 0,
            has_argon2_only: false,
            diagnostic_note: format!("LUKS1 {}-{} ({}-bit) · 활성 키슬롯 {}개", cipher_name, cipher_mode, key_bytes * 8, active_cnt),
        });
    }

    if version == 2 {
        if hdr.len() < 4096 {
            return Err("LUKS2 바이너리 헤더가 4096B 미만입니다.".to_string());
        }
        let hdr_size = read_u64_be(&hdr, 0x08).clamp(8192, 2 * 1024 * 1024) as usize;
        let label = decode_null_term_ascii(&hdr, 0x18, 48);
        let uuid = decode_null_term_ascii(&hdr, 0xa8, 40);
        let json_bytes = read_range(volume_offset_bytes + 4096, hdr_size - 4096)?;
        let end = json_bytes.iter().position(|&b| b == 0).unwrap_or(json_bytes.len());
        let root = JsonParser { s: &json_bytes[..end], i: 0 }.parse_val()?;

        let first_seg = root.get("segments").and_then(|s| s.as_obj()).and_then(|m| m.values().next());
        let first_dig = root.get("digests").and_then(|s| s.as_obj()).and_then(|m| m.values().next());
        let payload_offset_bytes = first_seg.and_then(|s| s.get("offset")).and_then(|v| v.as_u64()).unwrap_or(0);
        let crypto_sector_size = first_seg.and_then(|s| s.get("sector_size")).and_then(|v| v.as_u64()).unwrap_or(512) as u32;
        let cipher_spec = first_seg.and_then(|s| s.get("encryption")).and_then(|v| v.as_str()).unwrap_or("aes-xts-plain64").to_string();

        let mut keyslots = Vec::new();
        if let Some(ks_map) = root.get("keyslots").and_then(|v| v.as_obj()) {
            for (k_idx, ks) in ks_map {
                let kdf_raw = ks.get("kdf").and_then(|k| k.get("type")).and_then(|v| v.as_str()).unwrap_or("");
                let kdf_type = match kdf_raw.to_ascii_lowercase().as_str() {
                    "pbkdf2" => LuksKdfType::Pbkdf2,
                    "argon2id" => LuksKdfType::Argon2id,
                    "argon2i" => LuksKdfType::Argon2i,
                    _ => LuksKdfType::Unknown,
                };
                let salt_b64 = ks.get("kdf").and_then(|k| k.get("salt")).and_then(|v| v.as_str()).unwrap_or("");
                keyslots.push(LuksKeyslotInfo {
                    index: k_idx.parse::<usize>().unwrap_or(0),
                    active: true,
                    kdf_type,
                    iterations: ks.get("kdf").and_then(|k| k.get("iterations")).and_then(|v| v.as_u64()).unwrap_or(100_000) as u32,
                    salt: base64_decode(salt_b64),
                    area_offset_bytes: ks.get("area").and_then(|a| a.get("offset")).and_then(|v| v.as_u64()).unwrap_or(0),
                    area_size_bytes: ks.get("area").and_then(|a| a.get("size")).and_then(|v| v.as_u64()).unwrap_or(0),
                    stripes: ks.get("af").and_then(|a| a.get("stripes")).and_then(|v| v.as_u64()).unwrap_or(4000) as u32,
                    hash_alg: ks.get("kdf").and_then(|k| k.get("hash")).and_then(|v| v.as_str())
                        .or_else(|| ks.get("af").and_then(|a| a.get("hash")).and_then(|v| v.as_str()))
                        .unwrap_or("sha256")
                        .to_string(),
                    encryption_spec: ks.get("area").and_then(|a| a.get("encryption")).and_then(|v| v.as_str())
                        .unwrap_or(&cipher_spec).to_string(),
                    key_size_bytes: ks.get("key_size").and_then(|v| v.as_u64()).unwrap_or(64) as usize,
                });
            }
        }
        let has_pbkdf2 = keyslots.iter().any(|k| k.kdf_type == LuksKdfType::Pbkdf2);
        let has_argon2_only = !keyslots.is_empty() && !has_pbkdf2 && keyslots.iter().all(|k| matches!(k.kdf_type, LuksKdfType::Argon2id | LuksKdfType::Argon2i));
        let short_id = if uuid.len() >= 8 { &uuid[..8] } else { &uuid };
        return Ok(LuksHeaderSummary {
            version: 2,
            uuid: uuid.clone(),
            label: if label.is_empty() { format!("LUKS v2 ({})", short_id) } else { label },
            cipher_spec: cipher_spec.clone(),
            hash_spec: first_dig.and_then(|d| d.get("hash")).and_then(|v| v.as_str()).unwrap_or("sha256").to_string(),
            key_bytes: keyslots.first().map(|k| k.key_size_bytes).unwrap_or(64),
            payload_offset_bytes,
            crypto_sector_size,
            mk_digest: first_dig.and_then(|d| d.get("digest")).and_then(|v| v.as_str()).map(base64_decode).unwrap_or_default(),
            mk_digest_salt: first_dig.and_then(|d| d.get("salt")).and_then(|v| v.as_str()).map(base64_decode).unwrap_or_default(),
            mk_digest_iterations: first_dig.and_then(|d| d.get("iterations")).and_then(|v| v.as_u64()).unwrap_or(100_000) as u32,
            mk_digest_hash: first_dig.and_then(|d| d.get("hash")).and_then(|v| v.as_str()).unwrap_or("sha256").to_string(),
            keyslots: keyslots.clone(),
            has_pbkdf2_slot: has_pbkdf2,
            has_argon2_only,
            diagnostic_note: if has_argon2_only {
                format!("LUKS2 {} · Argon2 전용 슬롯 (PBKDF2 슬롯 필요)", cipher_spec)
            } else {
                format!("LUKS2 {} · 키슬롯 {}개", cipher_spec, keyslots.len())
            },
        });
    }

    Err(format!("지원되지 않는 LUKS 버전입니다: v{}", version))
}

// ---------------------------------------------------------------------------
// Volatile Decrypted Overlay (RAM-only FVEK / LUKS Master Key, Zeroized on Drop)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum VolumeCryptoKind {
    BitLocker,
    Luks,
}

enum SectorCipherMode {
    BitLockerXts { data: AesCipher, tweak: AesCipher },
    BitLockerCbc { data: AesCipher },
    LuksXts { data: AesCipher, tweak: AesCipher },
    LuksCbc { data: AesCipher, essiv: Option<AesCipher> },
}

pub struct VolatileDecryptedOverlay {
    pub id: String,
    pub kind: VolumeCryptoKind,
    pub label: String,
    pub volume_offset_bytes: u64,
    pub volume_length_bytes: u64,
    pub payload_offset_bytes: u64,
    pub payload_length_bytes: u64,
    pub crypto_sector_size: u32,
    pub cipher_summary: String,
    pub protector_summary: String,
    cipher: SectorCipherMode,
    plaintext_prefix_bytes: Vec<u8>,
}

impl Drop for VolatileDecryptedOverlay {
    fn drop(&mut self) {
        wipe_bytes(&mut self.plaintext_prefix_bytes);
    }
}

impl VolatileDecryptedOverlay {
    pub fn decrypt_sector(&self, sector_index: u64, ciphertext: &[u8]) -> Vec<u8> {
        let sec_size = self.crypto_sector_size.max(512) as u64;
        match &self.cipher {
            SectorCipherMode::BitLockerXts { data, tweak } => {
                xts_decrypt_sector(data, tweak, sector_index * sec_size, ciphertext)
            }
            SectorCipherMode::BitLockerCbc { data } => {
                let mut iv_in = [0u8; 16];
                iv_in[..8].copy_from_slice(&(sector_index * sec_size).to_le_bytes());
                let mut iv = [0u8; 16];
                data.encrypt_block(&iv_in, &mut iv);
                aes_cbc_decrypt_sector(data, &iv, ciphertext)
            }
            SectorCipherMode::LuksXts { data, tweak } => {
                xts_decrypt_sector(data, tweak, sector_index, ciphertext)
            }
            SectorCipherMode::LuksCbc { data, essiv } => {
                let mut iv = [0u8; 16];
                iv[..8].copy_from_slice(&sector_index.to_le_bytes());
                if let Some(ess) = essiv {
                    let mut enc_iv = [0u8; 16];
                    ess.encrypt_block(&iv, &mut enc_iv);
                    aes_cbc_decrypt_sector(data, &enc_iv, ciphertext)
                } else {
                    aes_cbc_decrypt_sector(data, &iv, ciphertext)
                }
            }
        }
    }

    pub fn covers_offset(&self, abs_byte: u64) -> bool {
        abs_byte >= self.volume_offset_bytes && abs_byte < self.volume_offset_bytes + self.volume_length_bytes
    }

    pub fn decrypt_read_slice<F>(
        &self,
        raw_read: &mut F,
        abs_offset: u64,
        len: usize,
    ) -> Result<Vec<u8>, String>
    where
        F: FnMut(u64, usize) -> Result<Vec<u8>, String>,
    {
        if len == 0 {
            return Ok(Vec::new());
        }
        let sec = self.crypto_sector_size.max(512) as u64;
        let payload_abs_start = self.volume_offset_bytes + self.payload_offset_bytes;
        let payload_abs_end = self.volume_offset_bytes + self.volume_length_bytes;
        let out = raw_read(abs_offset, len)?;
        if abs_offset + (out.len() as u64) <= payload_abs_start || abs_offset >= payload_abs_end {
            return Ok(out);
        }

        let mut decrypted = out.clone();
        let req_end = abs_offset + (out.len() as u64);

        if self.kind == VolumeCryptoKind::BitLocker {
            // Map virtual payload bytes -> either plaintext_prefix_bytes (recovered NTFS VBR) or sector decrypt
            let rel_start = abs_offset.saturating_sub(self.volume_offset_bytes);
            if !self.plaintext_prefix_bytes.is_empty() && rel_start < self.plaintext_prefix_bytes.len() as u64 {
                let copy_len = ((self.plaintext_prefix_bytes.len() as u64) - rel_start).min(decrypted.len() as u64) as usize;
                decrypted[..copy_len].copy_from_slice(&self.plaintext_prefix_bytes[rel_start as usize..rel_start as usize + copy_len]);
                if copy_len == decrypted.len() {
                    return Ok(decrypted);
                }
            }
        }

        let start_in_payload = abs_offset.max(payload_abs_start);
        let end_in_payload = req_end.min(payload_abs_end);
        if end_in_payload <= start_in_payload {
            return Ok(decrypted);
        }

        let first_sec = (start_in_payload - payload_abs_start) / sec;
        let last_sec = (end_in_payload - 1 - payload_abs_start) / sec;
        let aligned_read_abs = payload_abs_start + first_sec * sec;
        let aligned_bytes = ((last_sec - first_sec + 1) * sec) as usize;
        let raw_cipher = raw_read(aligned_read_abs, aligned_bytes)?;

        for s_idx in first_sec..=last_sec {
            let local_off = ((s_idx - first_sec) * sec) as usize;
            if local_off + (sec as usize) > raw_cipher.len() {
                break;
            }
            let plain_sec = if self.kind == VolumeCryptoKind::BitLocker
                && !self.plaintext_prefix_bytes.is_empty()
                && ((s_idx * sec) as usize + (sec as usize)) <= self.plaintext_prefix_bytes.len()
            {
                let p_off = (s_idx * sec) as usize;
                self.plaintext_prefix_bytes[p_off..p_off + (sec as usize)].to_vec()
            } else {
                self.decrypt_sector(s_idx, &raw_cipher[local_off..local_off + (sec as usize)])
            };

            let sec_abs_start = payload_abs_start + s_idx * sec;
            let sec_abs_end = sec_abs_start + sec;
            let ov_start = abs_offset.max(sec_abs_start);
            let ov_end = req_end.min(sec_abs_end);
            if ov_end > ov_start {
                let dst_off = (ov_start - abs_offset) as usize;
                let src_off = (ov_start - sec_abs_start) as usize;
                let cp = (ov_end - ov_start) as usize;
                decrypted[dst_off..dst_off + cp].copy_from_slice(&plain_sec[src_off..src_off + cp]);
            }
        }

        Ok(decrypted)
    }
}

pub enum BitLockerCredential<'a> {
    RecoveryPassword(&'a str),
    Passphrase(&'a str),
    BekBytes(&'a [u8]),
    ClearKey,
}

pub fn unlock_bitlocker_volume<F>(
    read_range: &mut F,
    volume_offset_bytes: u64,
    volume_length_bytes: u64,
    label: &str,
    credential: BitLockerCredential<'_>,
    stretch_rounds_override: Option<u32>,
) -> Result<VolatileDecryptedOverlay, String>
where
    F: FnMut(u64, usize) -> Result<Vec<u8>, String>,
{
    let summary = inspect_bitlocker_volume_header(read_range, volume_offset_bytes, volume_length_bytes)?;
    let (fvek_nonce, fvek_mac, fvek_ct) = match (&summary.fvek_nonce, &summary.fvek_mac, &summary.fvek_ciphertext) {
        (Some(n), Some(m), Some(c)) => (n, m, c),
        _ => return Err("BitLocker FVEK(볼륨 암호화 키) 엔트리를 찾을 수 없습니다.".to_string()),
    };

    let rounds = stretch_rounds_override.unwrap_or(1_048_576);
    let mut vmk_bytes: Option<Vec<u8>> = None;
    let protector_used: String;

    match credential {
        BitLockerCredential::RecoveryPassword(rec_pw) => {
            let mut val = validate_bitlocker_recovery_password(rec_pw);
            if !val.valid {
                return Err(val.error_message.unwrap_or_else(|| "올바르지 않은 48자리 복구 키입니다.".to_string()));
            }
            let mut base_hash = sha256(&val.intermediate_key);
            wipe_bytes(&mut val.intermediate_key);
            let mut cands: Vec<&BitLockerVmkInfo> = summary
                .vmks
                .iter()
                .filter(|v| v.protection_type == 0x0800 && v.ccm_nonce.is_some())
                .collect();
            if cands.is_empty() {
                cands = summary.vmks.iter().filter(|v| v.ccm_nonce.is_some()).collect();
            }
            if cands.is_empty() {
                wipe_bytes(&mut base_hash);
                return Err("복구 암호(48자리)로 잠금 해제 가능한 VMK 보호기가 없습니다.".to_string());
            }
            let mut last_err = String::new();
            for vmk in cands {
                let mut stretched = match &vmk.stretch_salt {
                    Some(salt) => stretch_bitlocker_key(&base_hash, salt, rounds)?,
                    None => base_hash,
                };
                match aes_ccm_decrypt_and_verify(
                    &stretched,
                    vmk.ccm_nonce.as_ref().unwrap(),
                    vmk.ccm_ciphertext.as_ref().unwrap(),
                    vmk.ccm_mac.as_ref().unwrap(),
                ) {
                    Ok(mut plain) => {
                        let (_, key) = unwrap_key_datum(&plain);
                        wipe_bytes(&mut plain);
                        wipe_bytes(&mut stretched);
                        vmk_bytes = Some(key);
                        break;
                    }
                    Err(e) => {
                        wipe_bytes(&mut stretched);
                        last_err = e;
                    }
                }
            }
            wipe_bytes(&mut base_hash);
            if vmk_bytes.is_none() {
                return Err(if last_err.is_empty() { "48자리 복구 키 불일치".to_string() } else { last_err });
            }
            protector_used = "Recovery Password (48-Digit)".to_string();
        }
        BitLockerCredential::Passphrase(pass) => {
            let mut base_hash = derive_bitlocker_passphrase_base_hash(pass);
            let mut cands: Vec<&BitLockerVmkInfo> = summary
                .vmks
                .iter()
                .filter(|v| v.protection_type == 0x2000 && v.ccm_nonce.is_some())
                .collect();
            if cands.is_empty() {
                cands = summary.vmks.iter().filter(|v| v.ccm_nonce.is_some()).collect();
            }
            if cands.is_empty() {
                wipe_bytes(&mut base_hash);
                return Err("암호(Passphrase)로 잠금 해제 가능한 VMK 보호기가 없습니다.".to_string());
            }
            let mut last_err = String::new();
            for vmk in cands {
                let mut stretched = match &vmk.stretch_salt {
                    Some(salt) => stretch_bitlocker_key(&base_hash, salt, rounds)?,
                    None => base_hash,
                };
                match aes_ccm_decrypt_and_verify(
                    &stretched,
                    vmk.ccm_nonce.as_ref().unwrap(),
                    vmk.ccm_ciphertext.as_ref().unwrap(),
                    vmk.ccm_mac.as_ref().unwrap(),
                ) {
                    Ok(mut plain) => {
                        let (_, key) = unwrap_key_datum(&plain);
                        wipe_bytes(&mut plain);
                        wipe_bytes(&mut stretched);
                        vmk_bytes = Some(key);
                        break;
                    }
                    Err(e) => {
                        wipe_bytes(&mut stretched);
                        last_err = e;
                    }
                }
            }
            wipe_bytes(&mut base_hash);
            if vmk_bytes.is_none() {
                return Err(if last_err.is_empty() { "암호 불일치".to_string() } else { last_err });
            }
            protector_used = "BitLocker Passphrase".to_string();
        }
        BitLockerCredential::BekBytes(bek) => {
            if bek.len() < 32 {
                return Err("BEK 키 파일 크기가 32바이트 미만입니다.".to_string());
            }
            let mut key_norm = if bek.len() == 32 {
                bek.to_vec()
            } else {
                sha256(bek).to_vec()
            };
            for vmk in summary.vmks.iter().filter(|v| v.ccm_nonce.is_some()) {
                if let Ok(mut plain) = aes_ccm_decrypt_and_verify(
                    &key_norm,
                    vmk.ccm_nonce.as_ref().unwrap(),
                    vmk.ccm_ciphertext.as_ref().unwrap(),
                    vmk.ccm_mac.as_ref().unwrap(),
                ) {
                    let (_, key) = unwrap_key_datum(&plain);
                    wipe_bytes(&mut plain);
                    vmk_bytes = Some(key);
                    break;
                }
            }
            wipe_bytes(&mut key_norm);
            if vmk_bytes.is_none() {
                return Err("제공된 BEK 키 파일로 VMK를 복호화할 수 없습니다.".to_string());
            }
            protector_used = "Startup Key (.BEK)".to_string();
        }
        BitLockerCredential::ClearKey => {
            if let Some(ck) = summary.vmks.iter().find(|v| v.protection_type == 0x0000 && v.clear_key_raw.is_some()) {
                vmk_bytes = ck.clear_key_raw.clone();
                protector_used = "Clear Key".to_string();
            } else {
                return Err("BitLocker 잠금 해제를 위해 48자리 복구 키, 암호 또는 BEK 키 파일을 입력해 주세요.".to_string());
            }
        }
    }

    let mut vmk = vmk_bytes.unwrap();
    let mut plain_fvek = aes_ccm_decrypt_and_verify(&vmk, fvek_nonce, fvek_ct, fvek_mac)?;
    wipe_bytes(&mut vmk);
    let (algo_code, mut fvek) = unwrap_key_datum(&plain_fvek);
    wipe_bytes(&mut plain_fvek);

    let eff_code = if algo_code != 0 { algo_code } else { summary.encryption_method_code };
    let (cipher_label, cipher_mode) = bitlocker_method_info(eff_code);
    if cipher_mode == BlCipherMode::Diffuser {
        wipe_bytes(&mut fvek);
        return Err(format!("레거시 {} (Elephant Diffuser) 모드는 지원되지 않습니다.", cipher_label));
    }
    if cipher_mode == BlCipherMode::Unknown {
        wipe_bytes(&mut fvek);
        return Err(format!("지원되지 않는 BitLocker 암호화 방식입니다: {}", cipher_label));
    }

    let sec_size = summary.bytes_per_sector.max(512);
    let cipher = if cipher_mode == BlCipherMode::Xts {
        let half = fvek.len() / 2;
        if half != 16 && half != 32 {
            wipe_bytes(&mut fvek);
            return Err(format!("Invalid BitLocker XTS FVEK length: {}", fvek.len()));
        }
        let d = AesCipher::new(&fvek[..half])?;
        let t = AesCipher::new(&fvek[half..half * 2])?;
        SectorCipherMode::BitLockerXts { data: d, tweak: t }
    } else {
        let d = AesCipher::new(&fvek[..fvek.len().min(32)])?;
        SectorCipherMode::BitLockerCbc { data: d }
    };
    wipe_bytes(&mut fvek);

    let mut overlay = VolatileDecryptedOverlay {
        id: format!("bitlocker-{}-{}", volume_offset_bytes, summary.volume_guid),
        kind: VolumeCryptoKind::BitLocker,
        label: if label.is_empty() {
            format!("BitLocker ({})", &summary.volume_guid[..8.min(summary.volume_guid.len())])
        } else {
            label.to_string()
        },
        volume_offset_bytes,
        volume_length_bytes,
        payload_offset_bytes: 0,
        payload_length_bytes: volume_length_bytes,
        crypto_sector_size: sec_size,
        cipher_summary: cipher_label,
        protector_summary: protector_used,
        cipher,
        plaintext_prefix_bytes: Vec::new(),
    };

    // Recover original Volume Header / NTFS VBR if backed up inside FVE metadata
    if let (Some(vh_off), Some(vh_size)) = (summary.volume_header_offset, summary.volume_header_size) {
        if vh_size >= sec_size as u64 && vh_off + vh_size <= volume_length_bytes {
            let cap = vh_size.min(65536) as usize;
            if let Ok(enc_hdr) = read_range(volume_offset_bytes + vh_off, cap) {
                if enc_hdr.len() >= sec_size as usize {
                    let s0 = match &overlay.cipher {
                        SectorCipherMode::BitLockerXts { data, tweak } => {
                            xts_decrypt_sector(data, tweak, vh_off, &enc_hdr[..sec_size as usize])
                        }
                        SectorCipherMode::BitLockerCbc { data } => {
                            let mut iv_in = [0u8; 16];
                            iv_in[..8].copy_from_slice(&vh_off.to_le_bytes());
                            let mut iv = [0u8; 16];
                            data.encrypt_block(&iv_in, &mut iv);
                            aes_cbc_decrypt_sector(data, &iv, &enc_hdr[..sec_size as usize])
                        }
                        _ => Vec::new(),
                    };
                    let has_valid_vbr = s0.len() >= 512 && s0[510] == 0x55 && s0[511] == 0xAA && &s0[3..11] != b"-FVE-FS-";
                    let base_tweak = if has_valid_vbr { vh_off } else { 0 };
                    let mut rec = vec![0u8; enc_hdr.len()];
                    for off in (0..enc_hdr.len()).step_by(sec_size as usize) {
                        if off + (sec_size as usize) > enc_hdr.len() {
                            break;
                        }
                        let twk = base_tweak + (off as u64);
                        let dec = match &overlay.cipher {
                            SectorCipherMode::BitLockerXts { data, tweak } => {
                                xts_decrypt_sector(data, tweak, twk, &enc_hdr[off..off + (sec_size as usize)])
                            }
                            SectorCipherMode::BitLockerCbc { data } => {
                                let mut iv_in = [0u8; 16];
                                iv_in[..8].copy_from_slice(&twk.to_le_bytes());
                                let mut iv = [0u8; 16];
                                data.encrypt_block(&iv_in, &mut iv);
                                aes_cbc_decrypt_sector(data, &iv, &enc_hdr[off..off + (sec_size as usize)])
                            }
                            _ => Vec::new(),
                        };
                        rec[off..off + (sec_size as usize)].copy_from_slice(&dec);
                    }
                    if rec.len() >= 512 && rec[510] == 0x55 && rec[511] == 0xAA && &rec[3..11] != b"-FVE-FS-" {
                        overlay.plaintext_prefix_bytes = rec;
                    }
                }
            }
        }
    }

    Ok(overlay)
}

fn build_luks_cipher(cipher_spec: &str, key: &[u8], sector_size: u32) -> Result<(SectorCipherMode, String), String> {
    let spec = cipher_spec.trim().to_ascii_lowercase();
    let is_cbc = spec.contains("cbc");
    let is_xts = spec.contains("xts") || !is_cbc;
    let is_essiv = spec.contains("essiv");

    if is_xts {
        let half = key.len() / 2;
        if half != 16 && half != 32 {
            return Err(format!("지원되지 않는 LUKS XTS 키 길이: {}B", key.len()));
        }
        let d = AesCipher::new(&key[..half])?;
        let t = AesCipher::new(&key[half..half * 2])?;
        Ok((
            SectorCipherMode::LuksXts { data: d, tweak: t },
            format!("AES-XTS-{} ({}B)", half * 8, sector_size),
        ))
    } else {
        let d = AesCipher::new(key)?;
        let e = if is_essiv {
            Some(AesCipher::new(&sha256(key))?)
        } else {
            None
        };
        Ok((
            SectorCipherMode::LuksCbc { data: d, essiv: e },
            format!("AES-CBC-{}{} ({}B)", key.len() * 8, if is_essiv { "-ESSIV" } else { "-Plain64" }, sector_size),
        ))
    }
}

pub fn unlock_luks_volume<F>(
    read_range: &mut F,
    volume_offset_bytes: u64,
    volume_length_bytes: u64,
    label: &str,
    passphrase: Option<&str>,
    keyfile_bytes: Option<&[u8]>,
) -> Result<VolatileDecryptedOverlay, String>
where
    F: FnMut(u64, usize) -> Result<Vec<u8>, String>,
{
    let summary = inspect_luks_volume_header(read_range, volume_offset_bytes)?;
    let mut secret: Vec<u8> = match keyfile_bytes {
        Some(kf) if !kf.is_empty() => kf.to_vec(),
        _ => passphrase.unwrap_or("").as_bytes().to_vec(),
    };
    if secret.is_empty() {
        return Err("LUKS 암호(Passphrase) 또는 키 파일을 입력해 주세요.".to_string());
    }

    let pbkdf2_slots: Vec<&LuksKeyslotInfo> = summary
        .keyslots
        .iter()
        .filter(|s| s.active && s.kdf_type == LuksKdfType::Pbkdf2)
        .collect();
    if pbkdf2_slots.is_empty() {
        wipe_bytes(&mut secret);
        if summary.has_argon2_only {
            return Err("이 LUKS2 볼륨의 모든 키슬롯이 Argon2id/Argon2i KDF를 사용합니다 (PBKDF2 키슬롯 필요).".to_string());
        }
        return Err("활성화된 PBKDF2 LUKS 키슬롯이 없습니다.".to_string());
    }

    let mut master_key: Option<Vec<u8>> = None;
    let mut unlocked_slot = 0usize;

    for slot in pbkdf2_slots {
        let mut slot_key = pbkdf2_derive(&secret, &slot.salt, slot.iterations, slot.key_size_bytes, &slot.hash_alg);
        let read_len = slot.key_size_bytes * (slot.stripes as usize);
        if let Ok(enc_split) = read_range(volume_offset_bytes + slot.area_offset_bytes, read_len) {
            if enc_split.len() >= read_len {
                if let Ok((slot_mode, _)) = build_luks_cipher(&slot.encryption_spec, &slot_key, 512) {
                    let mut split_plain = vec![0u8; read_len];
                    for (s_idx, chunk) in enc_split[..read_len].chunks_exact(512).enumerate() {
                        let dec = match &slot_mode {
                            SectorCipherMode::LuksXts { data, tweak } => xts_decrypt_sector(data, tweak, s_idx as u64, chunk),
                            SectorCipherMode::LuksCbc { data, essiv } => {
                                let mut iv = [0u8; 16];
                                iv[..8].copy_from_slice(&(s_idx as u64).to_le_bytes());
                                if let Some(ess) = essiv {
                                    let mut enc_iv = [0u8; 16];
                                    ess.encrypt_block(&iv, &mut enc_iv);
                                    aes_cbc_decrypt_sector(data, &enc_iv, chunk)
                                } else {
                                    aes_cbc_decrypt_sector(data, &iv, chunk)
                                }
                            }
                            _ => unreachable!(),
                        };
                        split_plain[s_idx * 512..(s_idx + 1) * 512].copy_from_slice(&dec);
                    }
                    if let Ok(mut cand_mk) = af_merge(&split_plain, slot.key_size_bytes, slot.stripes as usize, &summary.hash_spec) {
                        let mut dig = pbkdf2_derive(
                            &cand_mk,
                            &summary.mk_digest_salt,
                            summary.mk_digest_iterations,
                            summary.mk_digest.len(),
                            &summary.mk_digest_hash,
                        );
                        let matched = constant_time_equal(&dig, &summary.mk_digest);
                        wipe_bytes(&mut dig);
                        wipe_bytes(&mut split_plain);
                        if matched {
                            master_key = Some(cand_mk);
                            unlocked_slot = slot.index;
                            wipe_bytes(&mut slot_key);
                            break;
                        }
                        wipe_bytes(&mut cand_mk);
                    } else {
                        wipe_bytes(&mut split_plain);
                    }
                }
            }
        }
        wipe_bytes(&mut slot_key);
    }

    wipe_bytes(&mut secret);
    let mut mk = match master_key {
        Some(m) => m,
        None => return Err("입력한 LUKS 암호 또는 키 파일이 어느 활성 키슬롯과도 일치하지 않습니다.".to_string()),
    };

    let (data_mode, cipher_label) = build_luks_cipher(&summary.cipher_spec, &mk, summary.crypto_sector_size)?;
    wipe_bytes(&mut mk);

    let payload_len = volume_length_bytes.saturating_sub(summary.payload_offset_bytes);
    Ok(VolatileDecryptedOverlay {
        id: format!("luks-{}-{}", volume_offset_bytes, summary.uuid),
        kind: VolumeCryptoKind::Luks,
        label: if label.is_empty() { summary.label.clone() } else { label.to_string() },
        volume_offset_bytes,
        volume_length_bytes,
        payload_offset_bytes: summary.payload_offset_bytes,
        payload_length_bytes: payload_len,
        crypto_sector_size: summary.crypto_sector_size,
        cipher_summary: cipher_label,
        protector_summary: format!("LUKS v{} Keyslot #{}", summary.version, unlocked_slot),
        cipher: data_mode,
        plaintext_prefix_bytes: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_and_aes_ccm_roundtrip() {
        // FIPS 180-4 KAT for "abc"
        let h = sha256(b"abc");
        let hex: String = h.iter().map(|b| format!("{:02x}", b)).collect();
        assert_eq!(hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

        let key = [0x42u8; 32];
        let nonce = [0x11u8; 12];
        let pt = b"BitLocker FVEK Key Material 1234";
        let (ct, mac) = aes_ccm_encrypt(&key, &nonce, pt, 16).unwrap();
        let dec = aes_ccm_decrypt_and_verify(&key, &nonce, &ct, &mac).unwrap();
        assert_eq!(&dec, pt);

        let mut bad_mac = mac.clone();
        bad_mac[0] ^= 0xff;
        assert!(aes_ccm_decrypt_and_verify(&key, &nonce, &ct, &bad_mac).is_err());
    }

    #[test]
    fn bitlocker_48digit_recovery_password_mod11_validation() {
        let ik = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
        let pw = encode_bitlocker_recovery_password_from_key(&ik);
        let val = validate_bitlocker_recovery_password(&pw);
        assert!(val.valid);
        assert_eq!(val.intermediate_key, ik);

        let broken = format!("999999{}", &pw[6..]);
        let bad = validate_bitlocker_recovery_password(&broken);
        assert!(!bad.valid);
    }

    #[test]
    fn xts_sector_encrypt_decrypt_roundtrip() {
        let kd = AesCipher::new(&[0x55u8; 32]).unwrap();
        let kt = AesCipher::new(&[0x77u8; 32]).unwrap();
        let pt = vec![0xABu8; 512];
        let ct = xts_encrypt_sector(&kd, &kt, 4096, &pt);
        assert_ne!(ct, pt);
        let dec = xts_decrypt_sector(&kd, &kt, 4096, &ct);
        assert_eq!(dec, pt);
    }
}
